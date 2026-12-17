"""User Stories (section id ``use_cases``) subgraph."""

from __future__ import annotations

import json
import re
from pathlib import Path

from google.adk.agents import LlmAgent
from google.adk.agents.callback_context import CallbackContext
from google.adk.models.llm_request import LlmRequest
from google.adk.models.llm_response import LlmResponse
from google.adk.workflow import Workflow
from google.genai import types

from agents.ba_agent.constants import INTERNAL_START_TOKEN
from agents.sub_graph.shared.constants import PENDING_SEMANTIC
from agents.sub_graph.shared.context_trim import (
    empty_extractor_response,
    extract_latest_user_text,
    should_skip_extractor_for_question,
)
from agents.sub_graph.shared.discussion_tools import discussion_tools
from agents.sub_graph.shared.choices_prompt import (
    USER_CHOICES_INSTRUCTION,
    build_section_guidance_block,
    ensure_choice_card_after_model,
)
from agents.sub_graph.shared.semantic_flags import (
    SemanticFlagsEvaluation,
    apply_semantic_flag_evaluations,
    empty_evaluation_response,
)
from agents.sub_graph.shared.wiki_context import format_approved_wiki_context
from agents.sub_graph.use_cases.merge import (
    check_uc_flags_logic,
    is_user_story_row_complete,
    merge_use_cases,
    resolve_active_user_story_id,
)
from agents.sub_graph.use_cases.schemas import UseCasesData
from callbacks.filter_history import create_history_filter
from callbacks.inject_context import insert_context
from config.model_config import base_model, fast_model
from utils.utils import parse_str_to_dict


async def uc_merge(
    callback_context: CallbackContext, llm_response: LlmResponse
) -> None:
    parsed_dict = parse_str_to_dict(llm_response.content.parts[0].text)
    if not parsed_dict:
        return
    try:
        parsed = UseCasesData.model_validate(parsed_dict)
    except Exception:
        return
    artifacts = dict(callback_context.state.get("artifacts", {}))
    current = artifacts.get("use_cases", [])
    active = callback_context.state.get("active_user_story_id")
    fd_actors = (artifacts.get("feature_definition") or {}).get("actors") or []
    merged, new_active = merge_use_cases(
        current,
        parsed,
        active_user_story_id=active,
        fd_actors=fd_actors,
    )
    artifacts["use_cases"] = merged
    callback_context.state["artifacts"] = artifacts
    callback_context.state["active_user_story_id"] = new_active


async def uc_extractor_inject(
    callback_context: CallbackContext, llm_request: LlmRequest
) -> LlmResponse | None:
    user_text = extract_latest_user_text(callback_context, llm_request)
    if user_text.lstrip().startswith(INTERNAL_START_TOKEN):
        return empty_extractor_response(UseCasesData().model_dump_json())
    if should_skip_extractor_for_question(user_text):
        return empty_extractor_response(UseCasesData().model_dump_json())
    cases = callback_context.state.get("artifacts", {}).get("use_cases", [])
    wf = callback_context.state.get("artifacts", {}).get("workflow", {})
    fd = callback_context.state.get("artifacts", {}).get("feature_definition", {})
    br = callback_context.state.get("artifacts", {}).get("business_rules", [])
    active = resolve_active_user_story_id(
        cases if isinstance(cases, list) else [],
        callback_context.state.get("active_user_story_id"),
    )
    active_row = next(
        (c for c in (cases or []) if isinstance(c, dict) and c.get("id") == active),
        None,
    )
    lock_note = {
        "active_user_story_id": active,
        "active_complete": is_user_story_row_complete(active_row),
        "rule": (
            "Extract and update ALL User Stories explicitly provided or modified by the user in this turn "
            "(batch input of multiple US-xx is supported). "
            "Never invent extra User Stories that the user did not state."
        ),
    }
    bad_statement_ids = [
        str(c.get("id"))
        for c in (cases or [])
        if isinstance(c, dict) and not re.search(r"muốn.+để", str(c.get("statement") or ""), re.I)
    ]
    uc_flags = callback_context.state.get("flags", {}).get("uc", {})
    failed_flags = {
        k: v
        for k, v in uc_flags.items()
        if isinstance(v, dict) and v.get("status") in {"FAIL", "NOT_YET_REASONABLE"}
    }
    insert_context(
        llm_request,
        f"=== FEATURE DEFINITION ===\n{json.dumps(fd, ensure_ascii=False)}\n\n"
        f"=== BUSINESS RULES ===\n{json.dumps(br, ensure_ascii=False)}\n\n"
        f"=== WORKFLOW ===\n{json.dumps(wf, ensure_ascii=False)}\n\n"
        f"=== USER STORIES (use_cases) ===\n{json.dumps(cases, ensure_ascii=False)}\n\n"
        f"=== FAILED UC FLAGS ===\n{json.dumps({'failed_flags': failed_flags, 'bad_statement_ids': bad_statement_ids}, ensure_ascii=False)}\n\n"
        f"=== ACTIVE STORY LOCK ===\n{json.dumps(lock_note, ensure_ascii=False)}",
    )


async def uc_flags_before(
    callback_context: CallbackContext, llm_request: LlmRequest
) -> LlmResponse | None:
    flags = check_uc_flags_logic(callback_context)
    pending = {k: v for k, v in flags.items() if v.get("status") == PENDING_SEMANTIC}
    if not pending:
        return empty_evaluation_response()
    artifacts = callback_context.state.get("artifacts", {})
    cases = artifacts.get("use_cases", [])
    fd = artifacts.get("feature_definition", {}) or {}
    scope_in = fd.get("scope_in", []) if isinstance(fd, dict) else []
    continuity = fd.get("continuity", {}) if isinstance(fd, dict) else {}
    compact_cases = []
    for case in cases if isinstance(cases, list) else []:
        if not isinstance(case, dict):
            continue
        compact = {key: case.get(key) for key in ("id", "actor_id", "statement")}
        if "UC-F8" in pending:
            compact["acceptance_criteria"] = [
                {
                    key: criterion.get(key)
                    for key in ("id", "actor_ids", "given", "when", "then")
                }
                for criterion in case.get("acceptance_criteria", [])
                if isinstance(criterion, dict)
            ]
        compact_cases.append(compact)
    semantic_context = {
        "pending_flags": list(pending),
        "stories": compact_cases,
    }
    if "UC-F8" in pending:
        semantic_context["scope_in"] = scope_in
        if isinstance(continuity, dict) and continuity.get("incoming_handoffs"):
            semantic_context["incoming_handoffs"] = continuity["incoming_handoffs"]
    insert_context(
        llm_request,
        f"=== SEMANTIC EVALUATION INPUT ===\n"
        f"{json.dumps(semantic_context, ensure_ascii=False, separators=(',', ':'))}",
    )
    return None


async def uc_flags_after(
    callback_context: CallbackContext, llm_response: LlmResponse
) -> None:
    text = ""
    if llm_response.content and llm_response.content.parts:
        text = llm_response.content.parts[0].text or ""
    apply_semantic_flag_evaluations(callback_context.state, "uc", text)


async def uc_discussion_inject(
    callback_context: CallbackContext, llm_request: LlmRequest
) -> None:
    from agents.sub_graph.shared.constants import (
        FAIL,
        MISSING_VALUE,
        NOT_YET_REASONABLE,
        PENDING_SEMANTIC,
        WARNING,
    )

    cases = callback_context.state.get("artifacts", {}).get("use_cases", [])
    fd = callback_context.state.get("artifacts", {}).get("feature_definition", {})
    br = callback_context.state.get("artifacts", {}).get("business_rules", [])
    flags = callback_context.state.get("flags", {}).get("uc", {})
    active = resolve_active_user_story_id(
        cases if isinstance(cases, list) else [],
        callback_context.state.get("active_user_story_id"),
    )
    active_row = next(
        (c for c in (cases or []) if isinstance(c, dict) and c.get("id") == active),
        None,
    )
    actionable = {MISSING_VALUE, FAIL, PENDING_SEMANTIC, NOT_YET_REASONABLE, WARNING}
    checklist = [
        {
            "priority": i + 1,
            "flag_id": fid,
            "status": info.get("status"),
            "required": fid
            in {"UC-F1", "UC-F2", "UC-F3", "UC-F5", "UC-F6", "UC-F7", "UC-F8"},
            "message": info.get("detail") or info.get("name"),
        }
        for i, (fid, info) in enumerate(flags.items())
        if str(info.get("status", "")).upper() in actionable
    ]
    completion_note = ""
    if not checklist and (callback_context.state.get("sections_status") or {}).get("use_cases") == "completed":
        completion_note = (
            "\n\n=== SECTION STATUS ===\n"
            "SEC-04 (User Stories) đã đạt toàn bộ tiêu chí (tất cả flags đều PASS). "
            "TUYỆT ĐỐI KHÔNG lặp lại các cảnh báo cũ (UC-F3, UC-F6, thiếu actor...) hay câu hỏi cũ từ lịch sử chat; "
            "hãy xác nhận hoàn tất ngắn gọn và hướng dẫn người dùng xem SEC-05 (BPMN) hoặc bấm Validate trên thanh công cụ."
        )
    wiki_block = format_approved_wiki_context(callback_context.state)
    insert_context(
        llm_request,
        f"{wiki_block}\n"
        f"=== FEATURE DEFINITION ===\n{json.dumps(fd, ensure_ascii=False, indent=2)}\n\n"
        f"=== BUSINESS RULES ===\n{json.dumps(br, ensure_ascii=False, indent=2)}\n\n"
        f"=== USER STORIES (use_cases) ===\n{json.dumps(cases, ensure_ascii=False, indent=2)}\n\n"
        f"=== ACTIVE USER STORY ===\n{json.dumps({'id': active, 'complete': is_user_story_row_complete(active_row), 'row': active_row}, ensure_ascii=False, indent=2)}\n\n"
        f"=== CHECKLIST ===\n{json.dumps(checklist, ensure_ascii=False, indent=2)}\n\n"
        f"{build_section_guidance_block(callback_context.state, 'use_cases', checklist)}\n\n"
        f"=== OPEN QUESTIONS (tham khảo — chốt ở SEC-07, KHÔNG tạo Choice Card) ===\n{json.dumps(callback_context.state.get('open_questions', []), ensure_ascii=False)}\n\n"
        f"=== ASSUMPTIONS ===\n{json.dumps(callback_context.state.get('assumptions', []), ensure_ascii=False)}"
        f"{completion_note}",
    )
    from agents.sub_graph.shared.loop_guard import inject_reconcile_context_if_needed

    inject_reconcile_context_if_needed(callback_context, llm_request)


_uc_prompt = Path(__file__).resolve().parent / "nodes/flags_checker/prompt.md"
_uc_flags_instruction = (
    _uc_prompt.read_text(encoding="utf-8")
    if _uc_prompt.exists()
    else "Đánh giá UC-F5/UC-F8. Trả SemanticFlagsEvaluation JSON. KHÔNG gọi tool."
)
_uc_flags_instruction += (
    "\n\nIf SEMANTIC EVALUATION INPUT.incoming_handoffs contains approved predecessor branches, verify that every applicable branch is represented by a happy-path AC Given. Each Given must match its recorded entry_state and cite its predecessor feature ID, approved version and End State ID. Return NOT_YET_REASONABLE for UC-F8 if any branch is missing, ambiguous or contradictory. Do not require incoming references when the feature has no predecessor."
)

_uc_extractor = LlmAgent(
    name="uc_extractor",
    model=fast_model,
    instruction=(
        "Trích xuất User Stories (user story + acceptance criteria) theo chế độ DELTA: "
        "CHỈ trả về các User Story được người dùng thêm mới hoặc chỉnh sửa trong lượt này; KHÔNG lặp lại các US cũ không thay đổi (backend tự merge theo id). "
        "Nếu người dùng không thêm/sửa US nào (chỉ xác nhận hoặc hỏi), trả `{\"use_cases\": []}`. "
        "statement BẮT BUỘC đúng mẫu: 'Là ..., tôi muốn ... để ...' (luôn có cả 'muốn' và 'để'). "
        "Khi người dùng yêu cầu sửa Statement format / sửa lỗi cờ (hoặc FAILED UC FLAGS có bad_statement_ids), "
        "BẮT BUỘC viết lại statement của TẤT CẢ các US trong bad_statement_ids theo đúng mẫu 'Là ..., tôi muốn ... để ...' và trả chúng trong `use_cases`. "
        "Một actor, một goal; AC cite BR-XX đã có. "
        "actor_id phải khớp ACT-ID từ Feature Definition. "
        "Trong mỗi AC, actor_ids là danh sách ACT-ID của các tác nhân tham gia trực tiếp đã được người dùng hoặc yêu cầu nguồn xác định rõ; "
        "không suy diễn actor_ids từ Given/When/Then và không tự thêm actor không có trong Feature Definition. "
        "KHÔNG tự bịa thêm US mà người dùng chưa nêu. Không ghi đè artifact từ wiki."
    ),
    output_schema=UseCasesData,
    before_model_callback=[
        create_history_filter(visible_authors=["uc_discussion"], max_turns=2),
        uc_extractor_inject,
    ],
    after_model_callback=uc_merge,
)

_uc_flags = LlmAgent(
    name="uc_flags_checker",
    model=fast_model,
    instruction=_uc_flags_instruction,
    output_schema=SemanticFlagsEvaluation,
    generate_content_config=types.GenerateContentConfig(max_output_tokens=512),
    before_model_callback=uc_flags_before,
    after_model_callback=uc_flags_after,
)

async def uc_discussion_after(
    callback_context: CallbackContext, llm_response: LlmResponse
) -> None:
    """Guard against stale-error echo when SEC-04 is already completed, then ensure choice card."""
    if llm_response.content and llm_response.content.parts:
        raw_text = llm_response.content.parts[0].text or ""
        state = getattr(callback_context, "state", None) or {}
        uc_flags = (state.get("flags") or {}).get("uc") or {}
        sections_status = state.get("sections_status") or {}
        has_open_uc_issue = any(
            str((info or {}).get("status") or "").upper()
            in {"FAIL", "MISSING_VALUE", "NOT_YET_REASONABLE", "PENDING_SEMANTIC"}
            for info in uc_flags.values()
            if isinstance(info, dict)
        )
        uc_completed = (
            str(sections_status.get("use_cases") or "").lower() == "completed"
            and not has_open_uc_issue
        )
        prev_prose = str(state.get("_last_uc_discussion_prose") or "").strip()
        cur_prose = re.sub(
            r"\s*<!--\s*AGENT[\s_-]+CHOICES[\s_-]+JSON\s*:[\s\S]*?-->",
            "",
            raw_text,
            flags=re.IGNORECASE,
        ).strip() if raw_text else ""
        is_stale_echo = bool(
            uc_completed
            and cur_prose
            and (
                (prev_prose and cur_prose == prev_prose)
                or any(
                    marker in raw_text
                    for marker in (
                        "UC-F6 (WARNING)",
                        "UC-F3",
                        "chưa được gán cho bất kỳ User Story nào",
                        "Actor không hợp lệ",
                    )
                )
            )
        )
        if is_stale_echo:
            cases = (state.get("artifacts") or {}).get("use_cases") or []
            uc_ids = [
                str(c.get("id"))
                for c in cases
                if isinstance(c, dict) and str(c.get("id") or "").strip()
            ]
            summary_list = ", ".join(uc_ids) if uc_ids else f"{len(cases)} User Story"
            llm_response.content.parts[0].text = (
                f"**SEC-04 (User Stories)** hiện đã hoàn thành toàn bộ kiểm tra với **{len(cases)} User Story** ({summary_list}).\n\n"
                "- Tất cả Actor và Acceptance Criteria đều đã hợp lệ và khớp với Feature Definition / Business Rules.\n"
                "- Bạn có thể xem sơ đồ **SEC-05 (BPMN Reference)** hoặc bấm **Validate** trên thanh công cụ để kiểm tra chéo toàn bộ gói tài liệu."
            )
        else:
            state["_last_uc_discussion_prose"] = cur_prose

    await ensure_choice_card_after_model(callback_context, llm_response)


_uc_discussion = LlmAgent(
    name="uc_discussion",
    model=base_model,
    instruction=(
        "Bạn là BA Agent section **User Stories** (id nội bộ vẫn use_cases). "
        "Acknowledge APPROVED WIKI trước; chỉ brainstorm ý MỚI cùng topic — "
        "không auto-overwrite artifacts từ wiki; agents không approve wiki. "
        "Có thể làm việc trên một hoặc nhiều User Story cùng lúc nếu người dùng gửi nhiều US trong một lượt. "
        "Ưu tiên xử lý các mục còn `FAIL` hoặc thiếu trong CHECKLIST (Statement, AC, Actor ID, liên kết BR, mapping đầu vào nếu có) trước tiên. "
        "Không dùng mã flag (UC-F1…) với User. "
        "Chỉ nhắc ngắn gọn Open Questions (`OQ`) hoặc Assumptions ở dạng thông tin tham khảo nếu cần, TUYỆT ĐỐI KHÔNG đặt câu hỏi chốt/làm rõ OQ hoặc đề nghị chuyển section/chạy Validate trong `AGENT_CHOICES_JSON`. "
        "Không yêu cầu N stories để Validate — tối thiểu 1 là đủ. "
        "When FEATURE DEFINITION.continuity has incoming_handoffs, search/fetch each approved source and map every applicable End State to a happy-path Given/AC. Include predecessor feature ID, approved version and End State ID for each mapping. If branches have different starting conditions, preserve them as separate ACs or stories; ask the user to resolve missing/conflicting mappings and never guess. "
        "You have tools: `wiki.search_pages` / `wiki.fetch_page` before inventing; "
        "do NOT `web_search` for FD scope_out / non-goals / unrelated browsing; "
        "`web_search` only after wiki miss for in-package clarification "
        "(if not configured, say so — do not hallucinate). Never approve/ingest/propose wiki.\n\n"
        + USER_CHOICES_INSTRUCTION
    ),
    tools=discussion_tools(include_preview_bpmn=False),
    before_model_callback=[
        create_history_filter(visible_authors=["uc_discussion"], max_turns=3),
        uc_discussion_inject,
    ],
    after_model_callback=uc_discussion_after,
)

uc_subgraph = Workflow(
    name="use_cases_workflow",
    edges=[
        ("START", _uc_extractor),
        (_uc_extractor, _uc_flags),
        (_uc_flags, _uc_discussion),
    ],
)
