"""Shared prompt instruction and post-processor for emitting interactive user choice cards."""

from __future__ import annotations

import json
import logging
import os
import re
from typing import Literal

from pydantic import BaseModel, Field

_logger = logging.getLogger(__name__)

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
    "  * Mỗi `label` PHẢI tự giải thích rõ phương án đó là gì bằng tiếng Việt cụ thể (ví dụ: `\"Phương án 1: Bắt buộc người thực hiện phải là chủ sở hữu tài khoản\"`, `\"Phương án 2: Cho phép người được ủy quyền thao tác thay\"`).\n"
    "  * **TUYỆT ĐỐI CẤM** đặt `label` mơ hồ, chung chung hoặc cộc lốc kiểu `\"Phương án 1\"`, `\"Phương án 2\"`, `\"Phương án khác\"`, `\"Có\"`, `\"Không\"`, `\"Đồng ý\"`, `\"Tùy chọn A\"` mà không ghi rõ nội dung của đáp án là gì.\n"
    "- Định dạng ẩn ở cuối cùng của câu trả lời (KHÔNG bọc trong code block ```) — BẮT BUỘC khai báo đúng `\"kind\"` (`\"clarify_field\"` | `\"confirm_update\"`) và `\"section\"` (`\"feature_definition\"` | `\"business_rules\"` | `\"workflow\"` | `\"use_cases\"`) khớp đúng section đang làm việc (khi đề xuất bổ sung/cập nhật/thêm các mục cụ thể vào artifact hiện tại, đặc biệt nếu section đã có nội dung hoặc đã hoàn thành, BẮT BUỘC dùng `\"kind\": \"confirm_update\"`):\n"
    "  * 1 câu hỏi:\n"
    '    <!-- AGENT_CHOICES_JSON:{"kind":"clarify_field","section":"feature_definition","question":"Người thực hiện thao tác có bắt buộc là chủ tài khoản chính không?","multi":false,"options":[{"label":"Phương án 1: Cho phép người được ủy quyền thực hiện (có xác thực bổ sung)","value":"Cho phép người được ủy quyền thực hiện giao dịch kèm bước xác thực bổ sung.","recommended":true},{"label":"Phương án 2: Bắt buộc phải là chủ sở hữu tài khoản chính","value":"Bắt buộc người thực hiện thao tác phải là chủ sở hữu tài khoản chính."}]} -->\n'
    "  * Nhiều câu hỏi nghiệp vụ chính cần chốt cùng lúc (tối đa 4 câu trong 1 lượt để giảm số vòng chat):\n"
    '    <!-- AGENT_CHOICES_JSON:{"kind":"clarify_field","section":"business_rules","questions":[{"question":"Câu 1?","multi":false,"options":[{"label":"Phương án 1: Mô tả cụ thể phương án 1","value":"...","recommended":true},{"label":"Phương án 2: Mô tả cụ thể phương án 2","value":"..."}]},{"question":"Câu 2?","multi":false,"options":[{"label":"Phương án 1: Mô tả cụ thể...","value":"..."},{"label":"Phương án 2: Mô tả cụ thể..."}]}]} -->\n'
    "- Nếu phương án yêu cầu sửa/đồng bộ artifact của section khác (vd đang ở `workflow` nhưng cần sửa Actor của `feature_definition`), gắn thêm `\"target_section\": \"feature_definition\"` (hoặc `\"business_rules\"` / `\"workflow\"` / `\"use_cases\"`) vào option đó để giao diện tự chuyển về đúng section xử lý.\n"
    "- TUYỆT ĐỐI KHÔNG dùng mã slug/từ khóa kỹ thuật (như `update_and_review`, `preview_bpmn`, `skip`, `snake_case`) trong trường `value`. "
    "`value` PHẢI là câu tiếng Việt đầy đủ, rõ nghĩa và nêu rõ hành động/đối tượng để bước trích xuất có thể thực thi ngay.\n"
    "- KHÔNG lặp lại câu hỏi: trước khi hỏi, kiểm tra lịch sử hội thoại gần nhất và artifact hiện tại — tuyệt đối KHÔNG hỏi lại câu hỏi hoặc lựa chọn mà người dùng đã trả lời/chọn ở lượt trước.\n"
    "- TUYỆT ĐỐI KHÔNG gắn block này khi đang chào hỏi lần đầu, giải thích thông tin chung, hoặc đặt câu hỏi mở mà không kèm bất kỳ đề xuất/ví dụ/phương án gợi ý nào.\n"
    "- Khi `=== CHECKLIST ===` còn mục thiếu/chưa đạt và bạn đã có đủ ngữ cảnh để đề xuất sẵn nội dung mẫu, ví dụ cụ thể hoặc danh sách dự đoán: HÃY đặt câu hỏi theo hướng **xác nhận/chọn phương án trực tiếp** (thay vì hỏi mở kiểu 'bạn hãy mô tả lại...'), đồng thời **BẮT BUỘC** gắn `AGENT_CHOICES_JSON` lấy chính đề xuất/ví dụ đó làm phương án cụ thể (`recommended: true`, kèm phương án điều chỉnh/thu gọn hoặc `multi: true` nếu là danh sách nhiều mục để người dùng tích chọn).\n"
    "- BẮT BUỘC gắn `AGENT_CHOICES_JSON` mỗi khi bạn đặt câu hỏi chốt **nghiệp vụ chính** kèm 2+ phương án trả lời cụ thể (ví dụ: bổ sung trường còn thiếu như `goal`, `actors`, `scope_in`, `deferred_scope`, `rule`, `workflow`) hoặc câu hỏi **xác nhận lưu/cập nhật artifact cụ thể** để người dùng bấm chọn ngay thay vì gõ tay.\n"
    "- Nếu bạn liệt kê các mục gợi ý còn thiếu hoặc các lỗi cần sửa ở nghiệp vụ chính (ví dụ 2+ mục đánh số 1, 2, 3...), hãy gắn `AGENT_CHOICES_JSON` với `\"multi\": true` liệt kê từng mục đó (ghi rõ tên & nội dung từng mục) để người dùng chọn các mục muốn sửa cùng lúc.\n"
    "- Đặt `multi: true` chỉ khi người dùng có thể chọn nhiều phương án cùng lúc; tối đa 5 options mỗi câu; KHÔNG thêm mục 'Khác' vào JSON vì giao diện đã tự có sẵn ô nhập Khác.\n"
    "- TRUNG THỰC VỚI CHECKLIST: tuyệt đối KHÔNG nói 'đã sửa xong / đã đạt hết' nếu `=== CHECKLIST ===` vẫn còn mục FAIL/MISSING_VALUE/NOT_YET_REASONABLE; hãy nêu rõ mục nào còn vướng và gắn `AGENT_CHOICES_JSON` để người dùng chọn hướng xử lý.\n"
    "- **DỮ LIỆU ĐÃ TỰ LƯU & CÂU HỎI `(Optional)` KHI SECTION ĐÃ PASS:**\n"
    "  * `CURRENT ARTIFACT DATA` của section hiện tại đã được hệ thống tự động trích xuất và lưu trước lượt phản hồi của bạn. Khi `=== CHECKLIST ===` rỗng (section đã đạt/hoàn tất) và bạn chỉ tóm tắt dữ liệu đã có (không đề xuất chỉnh sửa/bổ sung cụ thể mới), **TUYỆT ĐỐI KHÔNG** hỏi lại *\"Bạn có muốn tôi lưu bản này vào hệ thống không?\"* và không gắn `confirm_update`.\n"
    "  * Khi `=== CHECKLIST ===` rỗng (section đã đạt/hoàn tất), mọi câu hỏi gợi ý thêm (bao gồm Open Questions hoặc gợi ý tinh chỉnh thêm) đều **BẮT BUỘC** gắn nhãn `(Optional)` (ví dụ tiêu đề `### ❓ Các câu hỏi mở (Optional — không bắt buộc)` hoặc tiền tố `(Optional)` trước câu hỏi) và nêu rõ người dùng có thể bỏ qua để chuyển thẳng sang section tiếp theo.\n"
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
    r"(\boq(?:-\d+)?\b|open questions?|câu hỏi tồn đọng|câu hỏi mở|\bvalidate\b|export|xuất tài liệu|preview bpmn|sơ đồ bpmn|(?:chuyển|tiếp\s+tục)(?:\s+(?:sang|qua|về))?\s+(?:section|sec[-\s]?\d+|user\s*stor(?:y|ies)|workflow|business\s*rules?|feature\s*definition)|sang\s+(?:sec[-\s]?\d+|user\s*stor(?:y|ies))|(?:chuyển|tiếp\s+tục)(?:\s+(?:sang|qua))?\s+(?:phần|bước|mục)\s+(?:tiếp\s+theo|kế\s+tiếp)|sinh\s+danh\s+sách\s+user\s*stor(?:y|ies))",
    re.I,
)
_LEADING_CONFIRM_RE = re.compile(
    r"^(?:(?:hoặc|hay|vậy|như vậy|nếu đồng ý)[,:\s]+)*(?:bạn có muốn(?:\s+(?:tôi|mình|em|agent))?|bạn xác nhận(?:\s+(?:muốn|cho))?|tôi có thể|mình có thể|có cần(?:\s+(?:tôi|mình))?)\s+",
    re.I,
)
_OPEN_EDIT_INVITATION_RE = re.compile(
    r"(?:có muốn|muốn)\s+(?:điều\s+chỉnh|chỉnh\s+sửa|sửa|thay\s+đổi|bổ\s+sung(?:\s+thêm)?|thêm|bớt)\b[^?]{0,120}(?:nào|gì|không|trước khi)",
    re.I,
)
_SAVE_APPLY_ACTION_RE = re.compile(
    r"\b(?:lưu|áp dụng|cập nhật|đồng bộ|ghi nhận)\b",
    re.I,
)
_PROPOSAL_CONFIRM_RE = re.compile(
    r"(?:bạn thấy|bản đề xuất|đề xuất trên|nội dung trên|phương án trên).{0,60}(?:đã ổn|ổn chưa|phù hợp chưa|hợp lý chưa|đồng ý chưa)",
    re.I,
)
_TRAILING_CONFIRM_RE = re.compile(r"(?:\s+(?:không|chưa|nhé|nha|chứ|ạ))*\s*\?+\s*$", re.I)
_REDUNDANT_SAVE_RE = re.compile(
    r"(?:\blưu(?:\s+ngay)?\s+(?:bản|nội\s+dung|dữ\s+liệu|artifact|section|sec[-\s]?0?[1-4])?[^?]{0,80}(?:này|hiện\s+tại|vào\s+(?:hệ\s+thống|artifact))|(?:ghi\s+nhận|xác\s+nhận\s+lưu)(?:\s+(?:bản|nội\s+dung|dữ\s+liệu|artifact|section|sec[-\s]?0?[1-4]))?[^?]{0,60}(?:này|hiện\s+tại|vào\s+(?:hệ\s+thống|artifact))?)",
    re.I,
)
_CONCRETE_CHANGE_RE = re.compile(
    r"\b(?:cập\s+nhật|chỉnh\s+sửa|sửa|bổ\s+sung|thêm|xóa|đồng\s+bộ|thay\s+đổi|đề\s+xuất|tách|gộp)\b",
    re.I,
)
_QUESTION_HEADING_RE = re.compile(
    r"^(\s*#{1,6}\s+[^\n]*(?:câu\s+hỏi|open\s+questions?)[^\n]*)$",
    re.I | re.M,
)
_LIST_QUESTION_LINE_RE = re.compile(
    r"^(\s*(?:\d+\.|[-*+])\s+)(.+?\?.*)$",
    re.M,
)
_OPTIONAL_LABEL_RE = re.compile(r"\boptional\b|tùy\s*chọn|không\s*bắt\s*buộc", re.I)
_INTERROGATIVE_ACTION_RE = re.compile(r"\b(?:gì|nào|đâu|thế\s+nào|ra\s+sao)\b", re.I)
_BARE_GENERIC_OPTION_RE = re.compile(
    r"^(?:phương\s*án\s*\d+|tùy\s*chọn\s*[a-z0-9]+|option\s*\d+|có|không|đồng\s*ý|chấp\s*nhận|từ\s*chối|bỏ\s*qua|khác)$",
    re.I,
)
_COMPARISON_CUE_RE = re.compile(r"\b(?:khớp(?:\s+với)?|theo|từ|so\s+với|như)\b", re.I)
_SECTION_DISPLAY_LABELS: dict[str, str] = {
    "feature_definition": "SEC-01 (Feature Definition)",
    "business_rules": "SEC-02 (Business Rules)",
    "workflow": "SEC-03 (Workflow)",
    "use_cases": "SEC-04 (User Stories)",
}


def build_section_guidance_block(
    state: dict | None,
    section_id: str,
    checklist: list[dict] | None,
) -> str:
    """Build explicit per-turn status and question-policy guidance for discussion agents."""
    st = state or {}
    sections_status = st.get("sections_status") or {}
    last_validation = st.get("last_validation") or {}
    has_failed_val = str(last_validation.get("status") or "").lower() == "failed"
    section_completed = (
        str(sections_status.get(section_id) or "").lower() == "completed"
        and not has_failed_val
    )
    items = [item for item in (checklist or []) if isinstance(item, dict)]
    required_items = [item for item in items if item.get("required")]
    optional_warnings = [item for item in items if not item.get("required")]
    label = _SECTION_DISPLAY_LABELS.get(section_id, section_id)

    lines = [
        "=== SECTION STATUS & QUESTION POLICY ===",
        (
            f"- Section: {label} | status: {'completed' if section_completed else 'in_progress'} "
            f"| required_open: {len(required_items)} | optional_warnings: {len(optional_warnings)}"
        ),
    ]
    if section_completed and not required_items:
        lines.extend([
            "- Chính sách lượt này: Dữ liệu bắt buộc đã ĐẠT và ĐÃ TỰ ĐỘNG LƯU vào artifact.",
            "- KHÔNG hỏi lại xác nhận lưu vào hệ thống; KHÔNG coi optional_warnings là lỗi chặn.",
            "- Mọi câu hỏi mở rộng hoặc góp ý thêm đều là tùy chọn: BẮT BUỘC gắn nhãn `(Optional)` và nêu rõ người dùng có thể bỏ qua để sang bước tiếp theo.",
            "- CHỈ gắn `AGENT_CHOICES_JSON` (`kind=\"confirm_update\"`) nếu người dùng vừa yêu cầu sửa hoặc bạn đề xuất một thay đổi/bổ sung cụ thể mới trong lượt này; KHÔNG lặp lại lỗi cũ đã sửa xong.",
        ])
    else:
        lines.extend([
            "- Chính sách lượt này: Ưu tiên xử lý các mục `required=true` trong CHECKLIST (hoặc lỗi Validate nếu có) trước.",
            "- Khi đề xuất phương án/nội dung mẫu cụ thể cho các mục còn thiếu hoặc cần sửa, hãy gắn `AGENT_CHOICES_JSON` (`clarify_field` hoặc `confirm_update`, tối đa 4 câu hỏi, mỗi phương án viết tiếng Việt rõ nghĩa).",
        ])
    lines.append(
        "- Lưu ý `OPEN QUESTIONS`: CHỈ dùng để tham khảo (người dùng tự chốt ở SEC-07) — TUYỆT ĐỐI KHÔNG biến OQ thành câu hỏi chốt hay `AGENT_CHOICES_JSON`."
    )
    return "\n".join(lines)


def _is_redundant_save_question(question: str) -> bool:
    q = str(question or "")
    return bool(_REDUNDANT_SAVE_RE.search(q) and not _CONCRETE_CHANGE_RE.search(q))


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
        q_text = str(q.get("question") or "")
        if section_completed and _is_redundant_save_question(q_text):
            return True
        if _FORBIDDEN_CHOICE_TOPIC_RE.search(q_text):
            return True
        if _OPEN_EDIT_INVITATION_RE.search(q_text) and not _SAVE_APPLY_ACTION_RE.search(q_text):
            return True
        opts = [o for o in (q.get("options") or []) if isinstance(o, dict)]
        if opts and all(_BARE_GENERIC_OPTION_RE.match(str(o.get("label") or "").strip()) for o in opts):
            return True
        if opts and any(
            _FORBIDDEN_CHOICE_TOPIC_RE.search(f"{o.get('label', '')} {o.get('value', '')}")
            or (
                str(o.get("label") or "").startswith("Đồng ý:")
                and (
                    _CONFIRM_FRAMING_RE.search(str(o.get("label") or ""))
                    or _INTERROGATIVE_ACTION_RE.search(str(o.get("label") or ""))
                )
            )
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

    def _filter_match(match: re.Match[str]) -> str:
        if _is_forbidden_choice_block(
            match.group(1),
            active_section=active_section,
            section_completed=section_completed,
        ):
            return ""
        return match.group(0)

    cleaned = _CHOICE_BLOCK_RE.sub(_filter_match, raw)
    return cleaned.rstrip() if cleaned != raw else raw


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
        if sec_id == current:
            continue
        match = pattern.search(text or "")
        if match and not _COMPARISON_CUE_RE.search(match.group(0)):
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
    if not raw.strip() or _EXISTING_CHOICE_TAG_RE.search(raw) or section_completed:
        return raw

    question = _extract_last_question_sentence(raw)
    if not question:
        return raw
    if _FORBIDDEN_CHOICE_TOPIC_RE.search(question):
        return raw
    if _OPEN_EDIT_INVITATION_RE.search(question) and not _SAVE_APPLY_ACTION_RE.search(question):
        return raw

    if _CONFIRM_FRAMING_RE.search(question) and _ARTIFACT_ACTION_RE.search(question):
        action = _LEADING_CONFIRM_RE.sub("", question).strip()
        action = _TRAILING_CONFIRM_RE.sub("", action).strip(" .,:;")
        if (
            len(action) < 6
            or _CONFIRM_FRAMING_RE.match(action)
            or _INTERROGATIVE_ACTION_RE.search(action)
        ):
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
    else:
        tail_lines = [line.strip() for line in raw.splitlines() if line.strip()][-3:]
        tail_text = " ".join(tail_lines)
        if not (_PROPOSAL_CONFIRM_RE.search(question) and _SAVE_APPLY_ACTION_RE.search(tail_text)):
            return raw
        agree_option = {
            "label": "Đồng ý: Lưu bản đề xuất này và tiếp tục",
            "value": "Đồng ý với bản đề xuất trên, hãy lưu vào artifact và tiếp tục.",
            "recommended": True,
        }

    payload_obj: dict[str, object] = {
        "kind": "confirm_update",
        "question": question,
        "multi": False,
        "options": [
            agree_option,
            {
                "label": "Chưa áp dụng: Tôi muốn chỉnh sửa thêm trước khi lưu",
                "value": "Không, để tôi tự chỉnh sửa thêm trước khi áp dụng.",
            },
        ],
    }
    if active_section:
        payload_obj["section"] = active_section
    payload = json.dumps(payload_obj, ensure_ascii=False)
    return f"{raw.rstrip()}\n\n<!-- AGENT_CHOICES_JSON:{payload} -->"


_SectionLiteral = Literal["feature_definition", "business_rules", "workflow", "use_cases"]


class ChoiceOptionSchema(BaseModel):
    label: str = Field(description="Nhãn tiếng Việt rõ nghĩa giải thích phương án này là gì.")
    value: str = Field(description="Câu trả lời tiếng Việt đầy đủ để gửi cho agent khi người dùng chọn.")
    recommended: bool = Field(default=False, description="Đánh dấu true nếu đây là phương án được đề xuất.")
    target_section: _SectionLiteral | None = Field(
        default=None,
        description="Section đích cần chuyển tới nếu phương án yêu cầu sửa artifact ở section khác.",
    )


class ChoiceQuestionSchema(BaseModel):
    question: str = Field(description="Câu hỏi ngắn gọn, rõ ràng hiển thị ở đầu khung lựa chọn.")
    multi: bool = Field(default=False, description="true nếu người dùng có thể chọn nhiều đáp án cùng lúc.")
    options: list[ChoiceOptionSchema] = Field(
        default_factory=list,
        description="Danh sách 2 đến 5 phương án cụ thể (không thêm mục Khác).",
    )


class StructuredChoicesOutput(BaseModel):
    should_show: bool = Field(
        default=False,
        description="true chỉ khi câu trả lời đang hỏi chốt nghiệp vụ chính hoặc xác nhận cập nhật artifact kèm đề xuất/phương án cụ thể.",
    )
    kind: Literal["clarify_field", "confirm_update"] = Field(
        default="clarify_field",
        description="Loại thẻ: clarify_field (hỏi chốt trường/quy tắc còn thiếu) hoặc confirm_update (xác nhận lưu/cập nhật).",
    )
    questions: list[ChoiceQuestionSchema] = Field(
        default_factory=list,
        description="Tối đa 4 câu hỏi tương tác trích xuất từ câu trả lời.",
    )


_STRUCTURED_CHOICES_SYSTEM_PROMPT = (
    "Bạn là bộ trích xuất Structured Output để tạo khung lựa chọn tương tác (UI Choice Card) cho trợ lý BA.\n"
    "Phân tích câu trả lời markdown của assistant và quyết định có nên hiển thị khung lựa chọn hay không:\n"
    "- Đặt `should_show=true` khi assistant đặt câu hỏi chốt nghiệp vụ chính (Goal, Actors, Scope, Business Rules, Workflow, User Stories) "
    "HOẶC đã đề xuất sẵn nội dung mẫu, ví dụ cụ thể, danh sách dự đoán, hoặc đề xuất lưu/cập nhật artifact để người dùng chọn/xác nhận ngay.\n"
    "- Với câu hỏi có sẵn đề xuất/ví dụ trong bài (kể cả khi diễn đạt kiểu 'Bạn có thể mô tả lại... Ví dụ: ...'), "
    "hãy chuyển đề xuất/ví dụ đó thành phương án 1 (`recommended=true`, label: 'Dùng đề xuất ở trên: ...' hoặc nội dung đề xuất tóm tắt rõ nghĩa) "
    "và thêm 1-2 phương án điều chỉnh/thu hẹp hợp lý từ ngữ cảnh bài trả lời. Nếu câu hỏi xác nhận danh sách nhiều mục dự đoán, dùng `multi=true` và liệt kê từng mục.\n"
    "- Đặt `should_show=false` khi:\n"
    "  1. Câu hỏi hoàn toàn mở mà không có bất kỳ đề xuất/ví dụ/phương án nào;\n"
    "  2. Chỉ chào hỏi hoặc giải thích chung;\n"
    "  3. Chủ đề bị cấm: Open Questions (`OQ`, `OQ-xxx`, câu hỏi tồn đọng, câu hỏi mở), chạy Validate, Preview/xem sơ đồ BPMN, Export tài liệu, hoặc chuyển sang SEC-04 / User Stories / section khác.\n"
    "- Mọi `label` và `value` phải bằng tiếng Việt tự nhiên, rõ nghĩa; không dùng mã kỹ thuật/slug; không thêm phương án 'Khác'; tối đa 4 câu hỏi, mỗi câu 2-5 phương án."
)


def _serialize_structured_choices(
    parsed: StructuredChoicesOutput,
    *,
    active_section: str | None,
) -> str | None:
    if not parsed.should_show or not parsed.questions:
        return None
    current_sec = active_section.strip().lower() if active_section else None
    normalized_questions: list[dict[str, object]] = []
    for q in parsed.questions[:4]:
        q_text = str(q.question or "").strip()
        if not q_text:
            continue
        opts: list[dict[str, object]] = []
        for opt in q.options[:5]:
            label = str(opt.label or "").strip()
            value = str(opt.value or "").strip()
            if not label or not value:
                continue
            if label.lower() in {"khác", "other"}:
                continue
            if " " not in value and re.match(r"^[a-z0-9_:-]+$", value, re.I) and len(label) > len(value):
                value = label
            item: dict[str, object] = {"label": label, "value": value}
            if opt.recommended:
                item["recommended"] = True
            if opt.target_section and opt.target_section != current_sec:
                item["target_section"] = opt.target_section
            opts.append(item)
        if len(opts) < 2:
            continue
        normalized_questions.append(
            {
                "question": q_text,
                "multi": bool(q.multi),
                "options": opts,
            }
        )
    if not normalized_questions:
        return None

    if len(normalized_questions) == 1:
        payload_obj: dict[str, object] = {
            "kind": parsed.kind,
            **normalized_questions[0],
        }
    else:
        payload_obj = {
            "kind": parsed.kind,
            "questions": normalized_questions,
        }
    if current_sec:
        payload_obj["section"] = current_sec
    return json.dumps(payload_obj, ensure_ascii=False)


def _parse_structured_choices_content(content: str) -> StructuredChoicesOutput:
    raw = str(content or "").strip()
    if raw.startswith("```"):
        raw = re.sub(r"^```(?:json)?\s*|\s*```$", "", raw, flags=re.I | re.S).strip()
    return StructuredChoicesOutput.model_validate_json(raw)


_STRUCTURED_CHOICE_FALLBACK_ENV = "BA_ENABLE_STRUCTURED_CHOICE_FALLBACK"


def _is_structured_choice_fallback_enabled() -> bool:
    """Return True unless explicit LLM fallback for choice-card extraction is disabled."""
    raw = os.environ.get(_STRUCTURED_CHOICE_FALLBACK_ENV, "true").strip().lower()
    return raw in {"1", "true", "yes", "on"}


async def ensure_structured_choice_card(
    text: str,
    *,
    active_section: str | None = None,
    section_completed: bool = False,
) -> str:
    """Use Pydantic structured output to extract choice cards when discussion misses inline tags."""
    raw = ensure_confirmation_choice_card(
        text,
        active_section=active_section,
        section_completed=section_completed,
    )
    if (
        not _is_structured_choice_fallback_enabled()
        or not raw.strip()
        or _EXISTING_CHOICE_TAG_RE.search(raw)
        or "?" not in raw
    ):
        return raw

    if section_completed:
        last_q = _extract_last_question_sentence(raw)
        if last_q and (
            _is_redundant_save_question(last_q)
            or (_OPEN_EDIT_INVITATION_RE.search(last_q) and not _SAVE_APPLY_ACTION_RE.search(last_q))
        ):
            return raw

    try:
        import litellm
        from config.model_config import api_base_url, api_key, fast_model

        model_id = str(getattr(fast_model, "model", "") or "").strip()
        if not model_id:
            return raw

        completed_hint = (
            "\nTrạng thái section: ĐÃ HOÀN THÀNH (CHỈ đặt should_show=true nếu có đề xuất cập nhật/tinh chỉnh cụ thể; "
            "đặt should_show=false nếu chỉ hỏi mở hoặc hỏi lưu lại bản đã lưu)."
            if section_completed
            else ""
        )
        user_prompt = (
            f"Section hiện tại: {active_section or 'unknown'}{completed_hint}\n\n"
            f"Nội dung trả lời của assistant:\n{raw}"
        )
        response = await litellm.acompletion(
            model=model_id,
            api_base=api_base_url,
            api_key=api_key,
            messages=[
                {"role": "system", "content": _STRUCTURED_CHOICES_SYSTEM_PROMPT},
                {"role": "user", "content": user_prompt},
            ],
            response_format=StructuredChoicesOutput,
            temperature=0.0,
            max_tokens=1400,
            timeout=25,
            drop_params=True,
        )
        content = response.choices[0].message.content
        if not content:
            return raw
        parsed = _parse_structured_choices_content(str(content))
        payload = _serialize_structured_choices(parsed, active_section=active_section)
        if not payload or _is_forbidden_choice_block(
            payload,
            active_section=active_section,
            section_completed=section_completed,
        ):
            return raw
        return f"{raw.rstrip()}\n\n<!-- AGENT_CHOICES_JSON:{payload} -->"
    except Exception as exc:
        _logger.warning("Structured choice extraction skipped: %s", exc)
        return raw


def mark_completed_section_questions_optional(
    text: str,
    *,
    section_completed: bool = False,
) -> str:
    """When a section is already passed/completed, label follow-up questions as (Optional)."""
    raw = str(text or "")
    if not section_completed or not raw.strip():
        return raw

    choice_match = _CHOICE_BLOCK_RE.search(raw)
    if choice_match:
        body = raw[: choice_match.start()].rstrip()
        suffix = raw[choice_match.start() :]
    else:
        body = raw
        suffix = ""

    if "?" not in body:
        return raw

    had_structural_questions = bool(
        _QUESTION_HEADING_RE.search(body) or _LIST_QUESTION_LINE_RE.search(body)
    )
    updated = _QUESTION_HEADING_RE.sub(
        lambda m: m.group(1) if _OPTIONAL_LABEL_RE.search(m.group(1)) else f"{m.group(1)} (Optional)",
        body,
    )
    updated = _LIST_QUESTION_LINE_RE.sub(
        lambda m: m.group(0) if _OPTIONAL_LABEL_RE.search(m.group(0)) else f"{m.group(1)}(Optional) {m.group(2)}",
        updated,
    )

    if not had_structural_questions:
        lines = updated.splitlines()
        for idx, line in enumerate(lines):
            if "?" in line and line.strip() and not _OPTIONAL_LABEL_RE.search(line):
                stripped = line.lstrip()
                indent = line[: len(line) - len(stripped)]
                if stripped.startswith("**"):
                    lines[idx] = f"{indent}**(Optional) {stripped[2:]}"
                else:
                    lines[idx] = f"{indent}(Optional) {stripped}"
        updated = "\n".join(lines)

    return f"{updated}{suffix}" if suffix else updated


async def ensure_choice_card_after_model(callback_context, llm_response) -> None:
    """ADK after_model_callback ensuring interactive questions render a choice card."""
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
    enriched = await ensure_structured_choice_card(
        text,
        active_section=active_section,
        section_completed=section_completed,
    )
    llm_response.content.parts[0].text = mark_completed_section_questions_optional(
        enriched,
        section_completed=section_completed,
    )
