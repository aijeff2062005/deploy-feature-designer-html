"""BR extractor node."""

from __future__ import annotations

from google.adk.agents import LlmAgent

from agents.sub_graph.business_rules.schemas import BusinessRulesData
from callbacks.filter_history import create_history_filter
from config.model_config import fast_model

from .callback import br_extractor_inject_callback, br_merge_callback


def create_br_extractor_node():
    return LlmAgent(
        name="br_extractor",
        model=fast_model,
        instruction=(
            "Trích xuất business rules từ tin nhắn user theo chế độ DELTA. "
            "CHỈ trả về các rule được thêm mới hoặc sửa trong lượt này; KHÔNG lặp lại các rule cũ không đổi (backend tự merge theo id). "
            "Nếu user không thêm/sửa/xóa rule nào, trả `{\"business_rules\": [], \"remove_ids\": []}`. "
            "Khi user chỉ yêu cầu gợi ý, đề xuất hoặc tư vấn mà chưa xác nhận thêm/lưu vào danh sách, PHẢI trả `{\"business_rules\": [], \"remove_ids\": []}`; không tự ý suy diễn và lưu rule từ Feature Definition. "
            "Khi user yêu cầu sửa lỗi cờ trong FAILED BR FLAGS (ví dụ technical constraint hoặc rule mơ hồ), "
            "hãy viết lại các rule liên quan và trả chúng trong `business_rules`. "
            "Khi user yêu cầu XÓA/BỎ các rule cụ thể (hoặc sửa lỗi Validation bằng cách bỏ rule không còn dùng), "
            "hãy trả danh sách ID chính xác của các rule đó trong `remove_ids: [\"BR-...\"]` và KHÔNG đưa các rule bị xóa vào `business_rules`. "
            "Trả JSON với `business_rules: [{id, statement, source}]` và `remove_ids: [...]`. "
            "Không xóa rule cũ trừ khi user yêu cầu xóa/bỏ id cụ thể."
        ),
        output_schema=BusinessRulesData,
        before_model_callback=[
            # Extractor only needs the latest user turn + injected FD/rules.
            create_history_filter(
                visible_authors=["br_discussion"],
                max_turns=2,
            ),
            br_extractor_inject_callback,
        ],
        after_model_callback=br_merge_callback,
    )
