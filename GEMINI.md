# Project Rules — AI_factory

## 1. Cấm Hardcode (No Hardcoding)
- **Cấu hình & Hạ tầng:** Không hardcode URL, host, port, đường dẫn tuyệt đối trên máy local, mật khẩu, API key, token, secret, hay tên bucket/database trong source code hoặc Dockerfile. Mọi giá trị cấu hình phải đọc từ `.env`, biến môi trường, hoặc `platform_core.settings` / relative gateway path (ví dụ `/api/core`, `/ba/api`, `/designer/api/v1`).
- **Dữ liệu nghiệp vụ & Prompt Agent:** Không hardcode tên dự án, tên feature, tên màn hình, actor, business rule, hoặc kịch bản cụ thể của một dự án vào code logic hay system prompt dùng chung của BA/Designer agent. Logic và prompt phải tổng quát (domain-agnostic) và đọc từ dữ liệu động của project/session/Project Wiki.
- **UI & Hằng số dùng lại:** Không hardcode các chuỗi lặp lại, magic numbers (timeout, kích thước, ngưỡng kiểm tra), hoặc danh sách cấu hình/trạng thái rải rác nhiều nơi; phải gom về hằng số dùng chung, config, hoặc lấy từ API backend.
- **Tài khoản & Danh tính:** Không hardcode `user_id` hoặc `actor` giả ở frontend/backend khi đã có phiên đăng nhập; luôn lấy danh tính từ user đã xác thực.

## 2. Quy tắc Visual Editor (Live Visual Inspector + Dual-DOM + BA Guard)
- **Kiến trúc Dual-DOM trên Iframe Preview thật:** Trình chỉnh sửa trực quan chạy trực tiếp trên document render thật (`document.py`: Tailwind v4 `@theme`, Lucide, Alpine.js) thay vì parse HTML sang engine ngoài. Gắn `data-ve-id` lên `SourceDocument` (bao gồm cả bên trong `<template>.content`) và đồng bộ 1-1 với iframe Preview qua `postMessage` (`iframeBridge.ts`) để hiển thị khớp 100% với bản Preview.
- **Bảo toàn nguyên vẹn `<template>` Alpine (`x-for` / `x-if`), `<style>` & `<script>`:** Dùng native `<template>.content` (`parseSourceHtml` / `serializeCleanHtml`), tuyệt đối không dùng regex mong manh làm gãy `=>` trong `x-for`; trước khi lưu phải gỡ sạch toàn bộ `data-ve-id` tạm để HTML lưu ra không chứa attribute thừa và không nhân đôi CSS/JS.
- **Cố định chiều cao khởi tạo khung Mobile theo Preview:** Khung Mobile trong Visual Inspector luôn khởi tạo ở chiều cao chuẩn (`844px`) trước khi đo lại `scrollHeight`, tránh hiện tượng `min-h-screen` (`100vh`) bị tự kéo giãn gây khoảng trống dưới chân màn hình.
- **Bảo vệ BA Package (BA Guard — Warn & Override):** Mọi thay đổi đều kiểm tra `validate-ba` trước khi lưu; phần tử khớp `required_fields` / `required_actions` bị khóa xóa nhầm trong `SourceDocument`, và cảnh báo rõ vi phạm trước khi cho phép xác nhận "Vẫn lưu".
