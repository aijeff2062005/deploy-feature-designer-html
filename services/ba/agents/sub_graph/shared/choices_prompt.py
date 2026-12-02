"""Shared prompt instruction and post-processor for emitting interactive user choice cards."""

from __future__ import annotations

import json
import re

USER_CHOICES_INSTRUCTION = (
    "KHUNG LỰA CHỌN TƯƠNG TÁC (CHỈ dùng cho quyết định **nghiệp vụ chính** hoặc **xác nhận cập nhật artifact** cần người dùng chốt):\n"
    "- CHỈ gắn `<!-- AGENT_CHOICES_JSON:... -->` khi:\n"
    "  * Cần người dùng chọn giữa 2+ **phương án nghiệp vụ chính cụ thể** "
    "(ví dụ: Goal, Actors, Scope In/Out, Business Rules, quy trình Workflow, User Stories, quy tắc xử lý lỗi, timeout, điều kiện rẽ nhánh), HOẶC\n"
    "  * Đặt câu hỏi **xác nhận lưu / cập nhật / đồng bộ / bổ sung một nội dung artifact cụ thể** vừa đề xuất (ví dụ: *\"Bạn có muốn tôi lưu bản cập nhật WORKFLOW và đồng bộ Actor ở FEATURE DEFINITION không?\"*).\n"
    "- **CẤM TUYỆT ĐỐI** tạo `AGENT_CHOICES_JSON` cho:\n"
    "  1. **Mọi câu hỏi thuộc `=== OPEN QUESTIONS ===` (`OQ-001`, `OQ-002`... / câu hỏi tồn đọng / câu hỏi làm rõ phụ)** — kể cả khi bạn diễn đạt lại câu hỏi đó mà không ghi chữ `OQ` trong JSON. Khung lựa chọn chỉ áp dụng cho nghiệp vụ chính còn thiếu trong `=== CHECKLIST ===` hoặc lỗi Validate/Review; khi `=== CHECKLIST ===` đã đạt hết, tuyệt đối KHÔNG gắn `AGENT_CHOICES_JSON` để hỏi chốt OQ.\n"
    "  2. Các thao tác hệ thống/giao diện như: 'Chạy Validate?', 'Xem Preview BPMN?', 'Chuyển sang section tiếp theo?', 'Export tài liệu?', hoặc câu hỏi chung chung không nêu hành động cụ thể như 'Bạn có muốn tiếp tục không?'.\n"
    "- **BẮT BUỘC GHI RÕ NỘI DUNG TỪNG ĐÁP ÁN (`options[].label`):**\n"
    "  * Mỗi `label` PHẢI tự giải thích rõ phương án đó là gì bằng tiếng Việt cụ thể (ví dụ: `\"Phương án 1: Bắt buộc khách nhận phòng là chính người đặt\"`, `\"Phương án 2: Cho phép đặt phòng hộ người khác\"`).\n"
    "  * **TUYỆT ĐỐI CẤM** đặt `label` mơ hồ, chung chung hoặc cộc lốc kiểu `\"Phương án 1\"`, `\"Phương án 2\"`, `\"Phương án khác\"`, `\"Có\"`, `\"Không\"`, `\"Đồng ý\"`, `\"Tùy chọn A\"` mà không ghi rõ nội dung của đáp án là gì.\n"
    "- Định dạng ẩn ở cuối cùng của câu trả lời (KHÔNG bọc trong code block ```) — BẮT BUỘC khai báo đúng `\"kind\"` (`\"clarify_field\"` | `\"confirm_update\"`) và `\"section\"` (`\"feature_definition\"` | `\"business_rules\"` | `\"workflow\"` | `\"use_cases\"`) khớp đúng section đang làm việc:\n"
    "  * 1 câu hỏi:\n"
    '    <!-- AGENT_CHOICES_JSON:{"kind":"clarify_field","section":"feature_definition","question":"Khách nhận phòng có bắt buộc là người đặt không?","multi":false,"options":[{"label":"Phương án 1: Cho phép đặt hộ người khác (nhập riêng tên khách nhận phòng)","value":"Cho phép hội viên đặt phòng hộ người khác và khai báo riêng họ tên, SĐT khách nhận phòng.","recommended":true},{"label":"Phương án 2: Bắt buộc người đặt là khách nhận phòng chính","value":"Bắt buộc khách nhận phòng chính phải trùng với hội viên đặt phòng."}]} -->\n'
    "  * Nhiều câu hỏi nghiệp vụ chính cần chốt cùng lúc (tối đa 4 câu trong 1 lượt để giảm số vòng chat):\n"
    '    <!-- AGENT_CHOICES_JSON:{"kind":"clarify_field","section":"business_rules","questions":[{"question":"Câu 1?","multi":false,"options":[{"label":"Phương án 1: Mô tả cụ thể phương án 1","value":"...","recommended":true},{"label":"Phương án 2: Mô tả cụ thể phương án 2","value":"..."}]},{"question":"Câu 2?","multi":false,"options":[{"label":"Phương án 1: Mô tả cụ thể...","value":"..."},{"label":"Phương án 2: Mô tả cụ thể..."}]}]} -->\n'
    "- Nếu phương án yêu cầu sửa/đồng bộ artifact của section khác (vd đang ở `workflow` nhưng cần sửa Actor của `feature_definition`), gắn thêm `\"target_section\": \"feature_definition\"` (hoặc `\"business_rules\"` / `\"workflow\"` / `\"use_cases\"`) vào option đó để giao diện tự chuyển về đúng section xử lý.\n"
    "- TUYỆT ĐỐI KHÔNG dùng mã slug/từ khóa kỹ thuật (như `update_and_review`, `preview_bpmn`, `skip`, `snake_case`) trong trường `value`. "
    "`value` PHẢI là câu tiếng Việt đầy đủ, rõ nghĩa và nêu rõ hành động/đối tượng để bước trích xuất có thể thực thi ngay.\n"
    "- KHÔNG lặp lại câu hỏi: trước khi hỏi, kiểm tra lịch sử hội thoại gần nhất và artifact hiện tại — tuyệt đối KHÔNG hỏi lại câu hỏi hoặc lựa chọn mà người dùng đã trả lời/chọn ở lượt trước.\n"
    "- TUYỆT ĐỐI KHÔNG gắn block này khi đang chào hỏi lần đầu, giải thích thông tin chung, hoặc đặt câu hỏi mở không có phương án gợi ý.\n"
    "- BẮT BUỘC gắn `AGENT_CHOICES_JSON` mỗi khi bạn đặt câu hỏi chốt **nghiệp vụ chính** kèm 2+ phương án trả lời cụ thể (ví dụ: bổ sung trường còn thiếu như `goal`, `actors`, `scope_in`, `deferred_scope`, `rule`, `workflow`) hoặc câu hỏi **xác nhận lưu/cập nhật artifact cụ thể** để người dùng bấm chọn ngay thay vì gõ tay.\n"
    "- Nếu bạn liệt kê các mục gợi ý còn thiếu hoặc các lỗi cần sửa ở nghiệp vụ chính (ví dụ 2+ mục đánh số 1, 2, 3...), hãy gắn `AGENT_CHOICES_JSON` với `\"multi\": true` liệt kê từng mục đó (ghi rõ tên & nội dung từng mục) để người dùng chọn các mục muốn sửa cùng lúc.\n"
    "- Đặt `multi: true` chỉ khi người dùng có thể chọn nhiều phương án cùng lúc; tối đa 5 options mỗi câu; KHÔNG thêm mục 'Khác' vào JSON vì giao diện đã tự có sẵn ô nhập Khác.\n"
    "- TRUNG THỰC VỚI CHECKLIST: tuyệt đối KHÔNG nói 'đã sửa xong / đã đạt hết' nếu `=== CHECKLIST ===` vẫn còn mục FAIL/MISSING_VALUE/NOT_YET_REASONABLE; hãy nêu rõ mục nào còn vướng và gắn `AGENT_CHOICES_JSON` để người dùng chọn hướng xử lý.\n"
    "- Không nhắc tới hay giải thích thẻ `AGENT_CHOICES_JSON` trong nội dung trả lời cho người dùng."
)

_EXISTING_CHOICE_TAG_RE = re.compile(r"<!--\s*AGENT[\s_-]+CHOICES[\s_-]+JSON\s*:", re.I)
_CHOICE_BLOCK_RE = re.compile(r"\s*<!--\s*AGENT[\s_-]+CHOICES[\s_-]+JSON\s*:([\s\S]*?)-->", re.I)
_CONFIRM_FRAMING_RE = re.compile(
    r"(bạn có muốn|bạn xác nhận|tôi có thể|mình có thể|có cần tôi|có muốn tôi|áp dụng ngay)",
    re.I,
)
_ARTIFACT_ACTION_RE = re.compile(
    r"(lưu|cập nhật|bổ sung|áp dụng|đồng bộ|chỉnh sửa|sửa|tạo|chốt|thêm|xóa|tách|gộp|nhất quán)",
    re.I,
)
_FORBIDDEN_CHOICE_TOPIC_RE = re.compile(
    r"(\boq-\d+\b|open question|câu hỏi tồn đọng|validate|export|xuất tài liệu|preview bpmn|sơ đồ bpmn|chuyển sang section|sang sec-)",
    re.I,
)
_LEADING_CONFIRM_RE = re.compile(
    r"^(?:vậy\s+|như vậy\s+|nếu đồng ý[,:\s]+)?(?:bạn có muốn(?:\s+(?:tôi|mình|em|agent))?|bạn xác nhận(?:\s+(?:muốn|cho))?|tôi có thể|mình có thể|có cần(?:\s+(?:tôi|mình))?)\s+",
    re.I,
)
_TRAILING_CONFIRM_RE = re.compile(r"(?:\s+(?:không|chưa|nhé|nha|chứ|ạ))*\s*\?+\s*$", re.I)


def _extract_last_question_sentence(text: str) -> str:
    cleaned = re.sub(r"[*_`]+", "", text or "")
    lines = [line.strip() for line in cleaned.splitlines() if line.strip()]
    for line in reversed(lines):
        if "?" not in line:
            continue
        # Take the last sentence ending with '?' on that line.
        segments = [seg.strip() for seg in re.split(r"(?<=[.!?])\s+", line) if "?" in seg]
        if segments:
            candidate = segments[-1].strip()
            idx = candidate.rfind("?")
            if idx != -1:
                return candidate[: idx + 1].strip()
    return ""


ALLOWED_CHOICE_KINDS = {"clarify_field", "confirm_update"}
_AGENT_TO_SECTION = {
    "fd_discussion": "feature_definition",
    "br_discussion": "business_rules",
    "wf_discussion": "workflow",
    "uc_discussion": "use_cases",
}


def _is_forbidden_choice_block(
    raw_json: str,
    *,
    active_section: str | None = None,
    section_completed: bool = False,
) -> bool:
    try:
        data = json.loads(raw_json.strip())
    except Exception:
        return True if section_completed else bool(_FORBIDDEN_CHOICE_TOPIC_RE.search(raw_json))
    if not isinstance(data, dict):
        return True if section_completed else bool(_FORBIDDEN_CHOICE_TOPIC_RE.search(raw_json))
    root_kind = str(data.get("kind") or "").strip().lower()
    root_section = str(data.get("section") or "").strip().lower()
    questions = data.get("questions") if isinstance(data.get("questions"), list) else [data]
    valid_questions = [q for q in questions if isinstance(q, dict)]
    if not valid_questions:
        return True if section_completed else bool(_FORBIDDEN_CHOICE_TOPIC_RE.search(raw_json))
    for q in valid_questions:
        kind = str(q.get("kind") or root_kind).strip().lower()
        section = str(q.get("section") or root_section).strip().lower()
        if kind and kind not in ALLOWED_CHOICE_KINDS:
            return True
        if section and active_section and section != active_section.strip().lower():
            return True
        if section_completed and kind != "confirm_update":
            return True
        if _FORBIDDEN_CHOICE_TOPIC_RE.search(str(q.get("question") or "")):
            return True
        opts = [o for o in (q.get("options") or []) if isinstance(o, dict)]
        if opts and all(
            _FORBIDDEN_CHOICE_TOPIC_RE.search(f"{o.get('label', '')} {o.get('value', '')}")
            for o in opts
        ):
            return True
    return False


def sanitize_agent_choice_cards(
    text: str,
    *,
    active_section: str | None = None,
    section_completed: bool = False,
) -> str:
    """Read-time filter: strip forbidden or out-of-scope AGENT_CHOICES_JSON blocks without altering prose."""
    raw = str(text or "")
    if not raw.strip():
        return raw
    existing = _CHOICE_BLOCK_RE.search(raw)
    if existing and _is_forbidden_choice_block(
        existing.group(1),
        active_section=active_section,
        section_completed=section_completed,
    ):
        return _CHOICE_BLOCK_RE.sub("", raw).rstrip()
    return raw


_CROSS_SECTION_PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("feature_definition", re.compile(r"(?:cập nhật|đồng bộ|sửa|bổ sung|chỉnh)\b[^.?!]{0,80}\b(?:feature\s*definition|sec[-\s]?0?1|định nghĩa tính năng)\b", re.I)),
    ("business_rules", re.compile(r"(?:cập nhật|đồng bộ|sửa|bổ sung|chỉnh)\b[^.?!]{0,80}\b(?:business\s*rules?|sec[-\s]?0?2|quy tắc nghiệp vụ)\b", re.I)),
    ("workflow", re.compile(r"(?:cập nhật|đồng bộ|sửa|bổ sung|chỉnh)\b[^.?!]{0,80}\b(?:workflow|sec[-\s]?0?3|quy trình luồng)\b", re.I)),
    ("use_cases", re.compile(r"(?:cập nhật|đồng bộ|sửa|bổ sung|chỉnh)\b[^.?!]{0,80}\b(?:user\s*stor(?:y|ies)|use\s*cases?|sec[-\s]?0?4)\b", re.I)),
)


def _infer_cross_section_target(text: str, active_section: str | None) -> str | None:
    if not active_section:
        return None
    current = active_section.strip().lower()
    for sec_id, pattern in _CROSS_SECTION_PATTERNS:
        if sec_id != current and pattern.search(text or ""):
            return sec_id
    return None


def ensure_confirmation_choice_card(
    text: str,
    *,
    active_section: str | None = None,
    section_completed: bool = False,
) -> str:
    """Strip forbidden choice cards and append confirmation cards for concrete artifact updates."""
    raw = sanitize_agent_choice_cards(
        text,
        active_section=active_section,
        section_completed=section_completed,
    )
    if not raw.strip() or _EXISTING_CHOICE_TAG_RE.search(raw):
        return raw

    question = _extract_last_question_sentence(raw)
    if not question:
        return raw
    if not (_CONFIRM_FRAMING_RE.search(question) and _ARTIFACT_ACTION_RE.search(question)):
        return raw
    if _FORBIDDEN_CHOICE_TOPIC_RE.search(question):
        return raw

    action = _LEADING_CONFIRM_RE.sub("", question).strip()
    action = _TRAILING_CONFIRM_RE.sub("", action).strip(" .,:;")
    if len(action) < 6:
        return raw

    label_action = action[0].upper() + action[1:] if len(action) > 1 else action.upper()
    value_action = action if action.split()[0].isupper() else (action[0].lower() + action[1:])
    cross_target = _infer_cross_section_target(question, active_section)
    agree_option: dict[str, object] = {
        "label": f"Đồng ý: {label_action}",
        "value": f"Đồng ý, hãy {value_action}.",
        "recommended": True,
    }
    if cross_target:
        agree_option["target_section"] = cross_target

    payload_obj: dict[str, object] = {
        "kind": "confirm_update",
        "question": question,
        "multi": False,
        "options": [
            agree_option,
            {
                "label": "Chưa áp dụng: Tôi muốn chỉnh sửa thêm trước khi lưu",
                "value": "Chưa lưu vội, tôi muốn chỉnh sửa thêm nội dung trước khi áp dụng.",
            },
        ],
    }
    if active_section:
        payload_obj["section"] = active_section
    payload = json.dumps(payload_obj, ensure_ascii=False)
    return f"{raw.rstrip()}\n\n<!-- AGENT_CHOICES_JSON:{payload} -->"


async def ensure_choice_card_after_model(callback_context, llm_response) -> None:
    """ADK after_model_callback ensuring artifact confirmation questions always render a choice card."""
    if not llm_response.content or not llm_response.content.parts:
        return
    text = llm_response.content.parts[0].text
    if not isinstance(text, str) or not text.strip():
        return
    state = getattr(callback_context, "state", None) or {}
    agent_name = str(getattr(callback_context, "agent_name", "") or "")
    active_section = str(
        state.get("active_section") or _AGENT_TO_SECTION.get(agent_name) or ""
    ).strip() or None
    sections_status = state.get("sections_status") or {}
    last_validation = state.get("last_validation") or {}
    has_failed_val = str(last_validation.get("status") or "").lower() == "failed"
    section_completed = bool(
        active_section
        and str(sections_status.get(active_section) or "").lower() == "completed"
        and not has_failed_val
    )
    llm_response.content.parts[0].text = ensure_confirmation_choice_card(
        text,
        active_section=active_section,
        section_completed=section_completed,
    )
