"""Self-healing loop detector and auto-reconcile guard for BA sections."""

from __future__ import annotations

import hashlib
import json
import re
from typing import Any

from agents.ba_agent.constants import (
    SECTION_BUSINESS_RULES,
    SECTION_FEATURE_DEFINITION,
    SECTION_USE_CASES,
    SECTION_WORKFLOW,
    STATE_ACTIVE_SECTION,
)
from agents.ba_agent.section_gate import (
    REQUIRED_BLOCKERS,
    SECTION_FLAG_KEYS,
    record_package_change_review,
    sync_sections_status_from_flags,
)
from agents.sub_graph.shared.context_trim import (
    trim_business_rules,
    trim_feature_definition,
    trim_open_items,
    trim_workflow,
)

_ACTION_OR_CONFIRM_RE = re.compile(
    r"(?:\b(?:đồng ý|xác nhận|ok|oke|okay|duyệt|chốt|lưu|cập nhật|áp dụng|đồng bộ|thêm|bổ sung|sửa|confirm|approve|save)\b)",
    re.IGNORECASE,
)


def _current_failure_signature(state: dict[str, Any], section_id: str) -> str:
    """Compute a deterministic fingerprint of open blockers/sync/review errors."""
    flag_key = SECTION_FLAG_KEYS.get(section_id)
    sec_flags = (state.get("flags") or {}).get(flag_key or "", {}) if flag_key else {}
    required = REQUIRED_BLOCKERS.get(flag_key or "", frozenset())
    open_blockers = sorted(
        f"{fid}:{str((sec_flags.get(fid) or {}).get('status') or 'MISSING').upper()}"
        for fid in required
        if str((sec_flags.get(fid) or {}).get("status") or "MISSING").upper() != "PASS"
    )
    oq_pending = sorted(
        str(oq.get("id") or "").upper()
        for oq in (state.get("open_questions") or [])
        if isinstance(oq, dict)
        and oq.get("status") == "resolved"
        and oq.get("sync_status") in {"pending", "failed"}
    )
    review_failed = sorted(
        str(item.get("check_id") or "")
        for item in ((state.get("_ba_change_review") or {}).get("failed_checks") or [])
        if isinstance(item, dict)
    )
    if not open_blockers and not oq_pending and not review_failed:
        return ""
    raw = json.dumps(
        {
            "blockers": open_blockers,
            "oq_pending": oq_pending,
            "review_failed": review_failed,
        },
        sort_keys=True,
    )
    return hashlib.sha1(raw.encode("utf-8")).hexdigest()[:12]


def _re_evaluate_all_deterministic_flags(state: dict[str, Any]) -> None:
    """Re-run deterministic flag checkers on latest artifacts to clear stale flags."""
    from types import SimpleNamespace

    from agents.sub_graph.business_rules.nodes.flags_checker.logic import check_br_flags_logic
    from agents.sub_graph.feature_definition.nodes.flags_checker.logic import check_fd_flags_logic
    from agents.sub_graph.use_cases.agent import check_uc_flags_logic
    from agents.sub_graph.workflow.nodes.flags_checker.logic import check_wf_flags_logic

    artifacts = state.get("artifacts") or {}
    ctx = SimpleNamespace(state=state)
    if artifacts.get("feature_definition"):
        check_fd_flags_logic(ctx)
    if artifacts.get("business_rules"):
        check_br_flags_logic(ctx)
    if (artifacts.get("workflow") or {}).get("workflow_md_content"):
        check_wf_flags_logic(ctx)
    if artifacts.get("use_cases"):
        check_uc_flags_logic(ctx)
    sync_sections_status_from_flags(state)


def check_and_reconcile_loop(
    state: dict[str, Any],
    active_section: str | None,
    user_input: str,
) -> dict[str, Any]:
    """Detect repeated same-error or ping-pong loops and run auto-reconcile."""
    section_id = str(active_section or state.get(STATE_ACTIVE_SECTION) or "")
    current_turn = int(state.get("current_turn") or 0)
    guard = dict(state.get("_loop_guard") or {})
    history: list[dict[str, Any]] = list(guard.get("history") or [])

    fail_sig = _current_failure_signature(state, section_id)
    is_action_turn = bool(_ACTION_OR_CONFIRM_RE.search(user_input or ""))

    prev = history[-1] if history else None
    same_error_streak = int(guard.get("same_error_streak") or 0)
    if (
        prev
        and prev.get("section") == section_id
        and fail_sig
        and prev.get("fail_sig") == fail_sig
        and is_action_turn
    ):
        same_error_streak += 1
    elif not fail_sig or (prev and prev.get("fail_sig") != fail_sig):
        same_error_streak = 0

    history.append({"section": section_id, "fail_sig": fail_sig, "turn": current_turn})
    history = history[-6:]

    sections_seq = [item.get("section") for item in history[-4:]]
    ping_pong = (
        len(sections_seq) == 4
        and sections_seq[0] == sections_seq[2]
        and sections_seq[1] == sections_seq[3]
        and sections_seq[0] != sections_seq[1]
        and any(item.get("fail_sig") for item in history[-2:])
    )

    loop_detected = same_error_streak >= 2 or ping_pong
    guard["history"] = history
    guard["same_error_streak"] = same_error_streak
    guard["last_loop_turn"] = current_turn if loop_detected else guard.get("last_loop_turn")
    state["_loop_guard"] = guard

    if not loop_detected:
        state["_loop_reconcile"] = {"active": False, "turn": current_turn}
        return state["_loop_reconcile"]

    # Auto-reconcile: refresh all deterministic flags + cross-section review on real data.
    _re_evaluate_all_deterministic_flags(state)
    record_package_change_review(state, section_id)
    new_sig = _current_failure_signature(state, section_id)
    review = state.get("_ba_change_review") or {}
    remaining_failed = list(review.get("failed_checks") or [])
    reconcile = {
        "active": True,
        "turn": current_turn,
        "reason": "ping_pong" if ping_pong else "same_error_streak",
        "resolved_by_reconcile": not bool(new_sig) and not remaining_failed,
        "remaining_failed_checks": remaining_failed,
        "sections_status": dict(state.get("sections_status") or {}),
    }
    state["_loop_reconcile"] = reconcile
    # Reset streak after reconcile so we don't stay permanently stuck in reconcile mode.
    guard["same_error_streak"] = 0
    state["_loop_guard"] = guard
    return reconcile


def inject_reconcile_context_if_needed(
    callback_context: Any,
    llm_request: Any,
) -> bool:
    """When loop reconcile is active for this turn, isolate old error prose and inject fresh truth."""
    from callbacks.inject_context import insert_context

    state = getattr(callback_context, "state", None) or {}
    reconcile = state.get("_loop_reconcile") or {}
    if not reconcile.get("active") or reconcile.get("turn") != state.get("current_turn"):
        return False

    # Mitigation: preserve the latest user message, strip prior assistant error turns
    # from llm_request.contents so the LLM doesn't echo stale failure messages.
    contents = getattr(llm_request, "contents", None)
    if isinstance(contents, list) and contents:
        latest_user = next(
            (c for c in reversed(contents) if getattr(c, "role", None) == "user"),
            None,
        )
        if latest_user is not None:
            llm_request.contents = [latest_user]

    artifacts = state.get("artifacts") or {}
    snapshot = {
        "feature_definition": trim_feature_definition(artifacts.get(SECTION_FEATURE_DEFINITION) or {}),
        "business_rules": trim_business_rules(artifacts.get(SECTION_BUSINESS_RULES) or []),
        "workflow": trim_workflow(artifacts.get(SECTION_WORKFLOW) or {}),
        "use_cases_count": len(artifacts.get(SECTION_USE_CASES) or []),
    }
    block = (
        "=== AUTO-RECONCILE MODE (LOOP BREAKER) ===\n"
        "Hệ thống phát hiện hội thoại có dấu hiệu lặp lại lỗi cũ. "
        "TUYỆT ĐỐI bỏ qua các thông báo lỗi kỹ thuật cũ trong lịch sử chat; "
        "chỉ dựa vào dữ liệu thật (Source of Truth) vừa rà soát lại dưới đây:\n"
        f"- Trạng thái đồng bộ: {json.dumps(reconcile, ensure_ascii=False)}\n"
        f"- Open Questions: {json.dumps(trim_open_items(state.get('open_questions') or []), ensure_ascii=False)}\n"
        f"- Snapshot Artifacts hiện tại: {json.dumps(snapshot, ensure_ascii=False)}\n\n"
        "Hướng dẫn trả lời:\n"
        "- Nếu `resolved_by_reconcile` là `true` và `remaining_failed_checks` rỗng: xác nhận ngắn gọn rằng dữ liệu thật đã khớp/đồng bộ xong, KHÔNG hỏi lại xác nhận cũ.\n"
        "- Nếu `remaining_failed_checks` còn lỗi: chỉ rõ chính xác trường/section đang lệch và đề xuất 1 phương án xử lý dứt điểm."
    )
    insert_context(llm_request, block)
    return True
