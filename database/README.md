# Database BravoForest

`BravoForest.sql` là bản schema đầy đủ dành cho MariaDB trong XAMPP. File tạo database `BravoForest`, 35 bảng InnoDB, 11 view báo cáo, các khóa ngoại, `CHECK`, index và dữ liệu khởi tạo tối thiểu.

## Dữ liệu khởi tạo

- Ba vai trò hệ thống: `CUSTOMER`, `ADMIN`, `TECHNICIAN`. Đây là dữ liệu tham chiếu bắt buộc của khóa ngoại `users.role_id`.
- SQL seed không tạo tài khoản admin. Tạo admin đầu tiên bằng lệnh `admin:set-password` trong [apps/api/README.md](../apps/api/README.md), sau khi import schema.
- Không có dữ liệu mẫu về khách hàng, máy, địa điểm, vật liệu, quy tắc điểm, voucher hoặc giao dịch.

Sau khi import, dùng lệnh `admin:set-password` trong [apps/api/README.md](../apps/api/README.md) để đặt mật khẩu admin trước khi đăng nhập.

## Dữ liệu cấu hình tối thiểu

Sau khi import schema, có thể chạy `seed_reference_data.sql` để thêm danh mục vật liệu, loại vỏ, lý do từ chối, loại cảnh báo, nhóm voucher và quy tắc khởi tạo 10 điểm/vỏ. Script có thể chạy nhiều lần và **không** tạo khách hàng, máy, đối tác, voucher hoặc giao dịch mẫu. Quản trị viên vẫn tạo dữ liệu vận hành thật trên trang admin.

## Cập nhật database đang có

Với database đã chạy từ trước, áp dụng các file trong `database/migrations` theo thứ tự ngày và chỉ chạy mỗi migration một lần. Migration `20261021_session_idle_watchdog_and_sensor_rejections.sql` cần chạy sau `20261021_harden_rvm_session_finalization.sql`; migration này bổ sung timeout hoạt động 5 phút và lý do từ chối do cảm biến. Migration `20261019_add_cashout_feature.sql` thêm chức năng đổi điểm thành tiền. Migration `20261026_add_training_point_redemption.sql` thêm chức năng đổi điểm thành điểm chuyên cần với tỷ lệ thập phân; migration `20261026_auto_approve_training_point_requests.sql` đặt yêu cầu mới ở trạng thái đã duyệt. Migration `20261209_add_mock_banking.sql` thêm sổ tài khoản và giao dịch ngân hàng giả lập. Hai tính năng đổi điểm đều bắt đầu ở trạng thái tắt và chỉ mở sau khi admin cấu hình chính sách.

## Ngân hàng giả lập

Chạy thêm `20261210_verify_mock_bank_links.sql` sau migration ngân hàng giả lập. Khách mở `/demo-bank`, đăng nhập tài khoản ngân hàng giả lập để lấy mã chấp thuận dùng một lần (10 phút). `POST /demo-bank/authorize` xác thực mật khẩu ngân hàng và cấp mã. Trên app BravoForest, `POST /mock-bank/link` nhận `accountNumber`, `approvalCode`, `currentPassword`; API xác thực cả mật khẩu BravoForest và mã ngân hàng trước khi liên kết. `GET /mock-bank/account` trả tài khoản đã xác thực và số dư mô phỏng; `GET /mock-bank/transfers` trả tối đa 50 giao dịch gần nhất. `POST /cashouts` với `bankAccountId`, `points`, `policyVersion`, `idempotencyKey`, `currentPassword` tự động trừ điểm, ghi chuyển khoản và cộng số dư mô phỏng trong một giao dịch database. Gửi lại cùng khóa không tạo khoản tiền thứ hai.

Đây là mô phỏng nội bộ, không kết nối ngân hàng thật và không chuyển tiền thật. Chỉ dùng thông tin hư cấu. Liên kết tạo trước migration xác thực phải xác thực lại; số dư và giao dịch cũ được giữ nguyên.

### Tài khoản nhận tiền qua email và tài khoản nguồn admin

Chạy migration `20261210_email_payout_and_admin_source.sql` sau các migration ngân hàng trước đó. Khách chọn ngân hàng, nhập số tài khoản và tên chủ tài khoản; `POST /cashouts/recipient/send-otp` gửi mã 6 chữ số đến email đăng ký, `POST /cashouts/recipient/verify-otp` kiểm tra mã rồi lưu tài khoản nhận tiền. Mỗi lần đổi điểm qua tài khoản này, `POST /cashouts/send-otp` gửi mã mới, ràng buộc với tài khoản, số điểm, phiên bản chính sách và khóa giao dịch. `POST /cashouts` chỉ tạo yêu cầu khi mật khẩu BravoForest và mã email hợp lệ. Điểm được trừ khi yêu cầu được tạo; yêu cầu ở trạng thái chờ admin duyệt.

Admin mở trang **Đổi điểm thành tiền**, liên kết tài khoản Family Bank nguồn bằng email, mật khẩu ngân hàng và Digital OTP. Sau đó admin có thể nạp số dư **mô phỏng**, xem lịch sử nguồn, duyệt yêu cầu và bấm chuyển tiền mô phỏng. API ghi nợ nguồn, ghi có tài khoản nhận của khách và đánh dấu đã chuyển trong cùng giao dịch database. Nếu từ chối hoặc chuyển thất bại trước khi chi, hệ thống hoàn điểm. Tài khoản nguồn demo: `treasury.demo@familybank.local`, mật khẩu `FamilyAdmin2026!`, Digital OTP `135790`. Mã này chỉ dùng trong môi trường phát triển và có thể đổi trên `/family-bank`.

Xác thực email chỉ chứng minh người dùng kiểm soát email BravoForest; nó không xác minh quyền sở hữu số tài khoản ngân hàng thật. Các ngân hàng hiển thị trong danh sách chỉ là nhãn cho thử nghiệm. Không có kết nối chuyển khoản ngân hàng thật.

### Family Bank

Chạy thêm `20261210_family_bank_otp.sql` và `20261210_family_digital_otp_secret.sql`. App khách hàng cho chọn Family Bank hoặc Demo Bank khi chưa liên kết. Tại `/family-bank`, khách đăng nhập trực tiếp để đặt hoặc đổi mã Digital OTP 6 chữ số; API chỉ lưu mã băm. Khi đến từ BravoForest, khách đăng nhập ngân hàng và nhập mã này trong popup (phiên xác thực 5 phút, tối đa 5 lần thử). Mã không được hiển thị trong giao diện hay trả về từ API. Đây là mã PIN mô phỏng do khách tự đặt, không phải OTP thay đổi theo thời gian; không dùng thiết kế này cho ngân hàng thật. Family Bank không thể dùng endpoint Demo Bank để bỏ qua Digital OTP.

Chạy tiếp `20261210_bank_flow_purposes.sql` và `20261210_bank_flow_amounts.sql`. Khi mở Family Bank trực tiếp, khách chỉ đăng nhập để xem tài khoản và quản lý mã Digital OTP. Khi mở từ BravoForest, app tạo phiên xác thực có chữ ký và hạn dùng 15 phút: `LINK` yêu cầu mã để liên kết; `TRANSFER` ràng buộc đúng tài khoản, số điểm, phiên bản chính sách và khóa giao dịch. Mã chấp thuận sau xác thực có hạn 10 phút, chỉ dùng một lần. Trước khi chuyển sang ngân hàng để đổi điểm, BravoForest kiểm tra mật khẩu khách hàng. Sau khi Family Bank xác thực thành công, trình duyệt tự trở về BravoForest; API tự trừ điểm và cộng tiền mô phỏng trong một giao dịch database. Mỗi lần đổi điểm mới đều phải xác thực tại Family Bank.

## Import bằng phpMyAdmin

1. Bật MySQL trong XAMPP.
2. Mở `http://localhost/phpmyadmin`.
3. Chọn **Import**, chọn `BravoForest.sql`, rồi bấm **Go**.

## Import bằng PowerShell

```powershell
Get-Content -Raw -Encoding utf8 .\database\BravoForest.sql |
  D:\xampp\mysql\bin\mysql.exe -u root --default-character-set=utf8mb4
```

Schema không tự xóa database hiện có. Nếu cần tạo lại toàn bộ dữ liệu trong môi trường phát triển, chủ động bỏ comment câu `DROP DATABASE` ở đầu file sau khi đã sao lưu.
