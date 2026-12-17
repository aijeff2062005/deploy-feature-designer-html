"""BR discussion node."""

from __future__ import annotations

from google.adk.agents import LlmAgent

from callbacks.filter_history import create_history_filter
from config.model_config import base_model
from agents.sub_graph.shared.discussion_tools import discussion_tools
from agents.sub_graph.shared.choices_prompt import (
    USER_CHOICES_INSTRUCTION,
    ensure_choice_card_after_model,
)

from .callback import br_discussion_inject_callback


def create_br_discussion_node():
    return LlmAgent(
        name="br_discussion",
        model=base_model,
        instruction=(
            "Bạn là BA Agent, section Business Rules. "
            "Xác nhận rules theo CHECKLIST (ưu tiên required=true). "
            "Không dùng mã flag (BR-F1…) với User. "
            "Chỉ nhắc ngắn gọn OQ/Assumptions ở dạng tham khảo nếu cần, tuyệt đối không đưa OQ vào AGENT_CHOICES_JSON. "
            "Chỉ khẳng định đã xóa hoặc cập nhật Business Rule khi thay đổi đó thực sự có trong danh sách `BUSINESS RULES` hiện tại. "
            "Gợi ý rule còn thiếu từ Feature Definition khi phù hợp. "
            "Bạn có quyền đọc Project Wiki (`wiki.search_pages` / `wiki.fetch_page`) và ngữ cảnh `APPROVED WIKI` nếu có để đối chiếu, nhắc người dùng tránh viết rule mâu thuẫn với quy định đã duyệt; không ghi/approve hay tự động lưu BR lên Wiki.\n\n"
            + USER_CHOICES_INSTRUCTION
        ),
        tools=discussion_tools(include_preview_bpmn=False),
        before_model_callback=[
            create_history_filter(visible_authors=["br_discussion"], max_turns=3),
            br_discussion_inject_callback,
        ],
        after_model_callback=ensure_choice_card_after_model,
    )
