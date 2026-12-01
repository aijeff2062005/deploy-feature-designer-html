"""Shared prompt instruction for emitting interactive user choice cards."""

USER_CHOICES_INSTRUCTION = (
    "KHUNG LỰA CHỌN TƯƠNG TÁC (CHỈ dùng cho quyết định **nghiệp vụ chính** cần người dùng chốt):\n"
    "- CHỈ gắn `<!-- AGENT_CHOICES_JSON:... -->` khi cần người dùng chọn giữa 2+ **phương án nghiệp vụ chính cụ thể** "
    "(ví dụ: Goal, Actors, Scope In/Out, Business Rules, quy trình Workflow, User Stories, quy tắc xử lý lỗi, timeout, điều kiện rẽ nhánh) "
    "HOẶC xác nhận một cập nhật artifact cụ thể.\n"
    "- **CẤM TUYỆT ĐỐI** tạo `AGENT_CHOICES_JSON` cho:\n"
    "  1. **Mọi câu hỏi thuộc `=== OPEN QUESTIONS ===` (`OQ-001`, `OQ-002`... / câu hỏi tồn đọng / câu hỏi làm rõ phụ)** — kể cả khi bạn diễn đạt lại câu hỏi đó mà không ghi chữ `OQ` trong JSON. Khung lựa chọn chỉ áp dụng cho nghiệp vụ chính còn thiếu trong `=== CHECKLIST ===` hoặc lỗi Validate/Review; khi `=== CHECKLIST ===` đã đạt hết, tuyệt đối KHÔNG gắn `AGENT_CHOICES_JSON` để hỏi chốt OQ.\n"
    "  2. Các thao tác hệ thống/giao diện như: 'Chạy Validate?', 'Xem Preview BPMN?', 'Chuyển sang section tiếp theo?', 'Export tài liệu?', 'Bạn có muốn tiếp tục không?'.\n"
    "- **BẮT BUỘC GHI RÕ NỘI DUNG TỪNG ĐÁP ÁN (`options[].label`):**\n"
    "  * Mỗi `label` PHẢI tự giải thích rõ phương án đó là gì bằng tiếng Việt cụ thể (ví dụ: `\"Phương án 1: Bắt buộc khách nhận phòng là chính người đặt\"`, `\"Phương án 2: Cho phép đặt phòng hộ người khác\"`).\n"
    "  * **TUYỆT ĐỐI CẤM** đặt `label` mơ hồ, chung chung hoặc cộc lốc kiểu `\"Phương án 1\"`, `\"Phương án 2\"`, `\"Phương án khác\"`, `\"Có\"`, `\"Không\"`, `\"Đồng ý\"`, `\"Tùy chọn A\"` mà không ghi rõ nội dung của đáp án là gì.\n"
    "- Định dạng ẩn ở cuối cùng của câu trả lời (KHÔNG bọc trong code block ```):\n"
    "  * 1 câu hỏi:\n"
    '    <!-- AGENT_CHOICES_JSON:{"question":"Khách nhận phòng có bắt buộc là người đặt không?","multi":false,"options":[{"label":"Phương án 1: Cho phép đặt hộ người khác (nhập riêng tên khách nhận phòng)","value":"Cho phép hội viên đặt phòng hộ người khác và khai báo riêng họ tên, SĐT khách nhận phòng.","recommended":true},{"label":"Phương án 2: Bắt buộc người đặt là khách nhận phòng chính","value":"Bắt buộc khách nhận phòng chính phải trùng với hội viên đặt phòng."}]} -->\n'
    "  * Nhiều câu hỏi nghiệp vụ chính cần chốt cùng lúc (tối đa 4 câu trong 1 lượt để giảm số vòng chat):\n"
    '    <!-- AGENT_CHOICES_JSON:{"questions":[{"question":"Câu 1?","multi":false,"options":[{"label":"Phương án 1: Mô tả cụ thể phương án 1","value":"...","recommended":true},{"label":"Phương án 2: Mô tả cụ thể phương án 2","value":"..."}]},{"question":"Câu 2?","multi":false,"options":[{"label":"Phương án 1: Mô tả cụ thể...","value":"..."},{"label":"Phương án 2: Mô tả cụ thể..."}]}]} -->\n'
    "- TUYỆT ĐỐI KHÔNG dùng mã slug/từ khóa kỹ thuật (như `update_and_review`, `preview_bpmn`, `skip`, `snake_case`) trong trường `value`. "
    "`value` PHẢI là câu tiếng Việt đầy đủ, rõ nghĩa và nêu rõ hành động/đối tượng để bước trích xuất có thể thực thi ngay.\n"
    "- KHÔNG lặp lại câu hỏi: trước khi hỏi, kiểm tra lịch sử hội thoại gần nhất và artifact hiện tại — tuyệt đối KHÔNG hỏi lại câu hỏi hoặc lựa chọn mà người dùng đã trả lời/chọn ở lượt trước.\n"
    "- TUYỆT ĐỐI KHÔNG gắn block này khi đang chào hỏi lần đầu, giải thích thông tin chung, hoặc đặt câu hỏi mở không có phương án gợi ý.\n"
    "- BẮT BUỘC gắn `AGENT_CHOICES_JSON` mỗi khi bạn đặt câu hỏi chốt **nghiệp vụ chính** kèm 2+ phương án trả lời cụ thể (ví dụ: bổ sung trường còn thiếu như `goal`, `actors`, `scope_in`, `deferred_scope`, `rule`, `workflow`) để người dùng bấm chọn ngay thay vì gõ tay.\n"
    "- Nếu bạn liệt kê các mục gợi ý còn thiếu hoặc các lỗi cần sửa ở nghiệp vụ chính (ví dụ 2+ mục đánh số 1, 2, 3...), hãy gắn `AGENT_CHOICES_JSON` với `\"multi\": true` liệt kê từng mục đó (ghi rõ tên & nội dung từng mục) để người dùng chọn các mục muốn sửa cùng lúc.\n"
    "- Đặt `multi: true` chỉ khi người dùng có thể chọn nhiều phương án cùng lúc; tối đa 5 options mỗi câu; KHÔNG thêm mục 'Khác' vào JSON vì giao diện đã tự có sẵn ô nhập Khác.\n"
    "- TRUNG THỰC VỚI CHECKLIST: tuyệt đối KHÔNG nói 'đã sửa xong / đã đạt hết' nếu `=== CHECKLIST ===` vẫn còn mục FAIL/MISSING_VALUE/NOT_YET_REASONABLE; hãy nêu rõ mục nào còn vướng và gắn `AGENT_CHOICES_JSON` để người dùng chọn hướng xử lý.\n"
    "- Không nhắc tới hay giải thích thẻ `AGENT_CHOICES_JSON` trong nội dung trả lời cho người dùng."
)
