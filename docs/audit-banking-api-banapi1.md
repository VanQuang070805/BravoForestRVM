# Báo Cáo Kiểm Toán & Kiểm Thử Chi Tiết Tính Năng Simulated Banking API (Nhánh `banapi1`)

- **Dự án:** BravoForest RVM (`https://github.com/VanQuang070805/BravoForestRVM/tree/banapi1`)
- **Commit kiểm toán:** `d91e60f` (`feat: add simulated banking payouts and Family Bank flow`) và các tệp liên quan trên nhánh `banapi1`
- **Phạm vi kiểm tra:** Backend (`apps/api/src/modules/cashouts/*`, `common/security.ts`, `main.ts`), Frontend khách hàng (`apps/customer-web/src/components/CustomerCashoutPanel.tsx`, `app/family-bank/*`, `app/demo-bank/*`, `lib/api.ts`), Frontend quản trị (`apps/admin-web/src/components/AdminCashoutsPage.tsx`, `lib/api.ts`), Cơ sở dữ liệu (`database/BravoForest.sql`, `database/migrations/20261209_*` – `20261210_*`), CSS/UI và Unit Tests (`cashouts.service.spec.ts`).

---

## 1. Tóm tắt tổng quan

Tính năng **Simulated Banking API** (đổi điểm thưởng thành tiền qua ngân hàng mô phỏng, bao gồm **Family Bank**, **Demo Bank**, luồng **Email OTP**, và **Tài khoản nguồn Admin**) đã triển khai được một số nền tảng tốt như:
- Mã hóa thông tin người nhận bằng AES-256-GCM (`SecretBox`).
- Sử dụng transaction + khóa hàng (`SELECT ... FOR UPDATE`) khi trừ điểm, ghi sổ cái và cập nhật số dư nguồn.
- Có cơ chế `idempotency_key` chống gửi trùng yêu cầu chi trả và hoàn điểm (`CASHOUT_REFUND`) khi từ chối/thất bại.

Tuy nhiên, qua kiểm tra chi tiết từng tệp mã nguồn, hệ thống đang tồn tại **27 lỗi và rủi ro** thuộc 4 nhóm chính:

| Mức độ | Bảo mật (Security) | Logic & Database (BE/DB) | Thiết kế FE/BE & UI/UX | Tổng |
| --- | :---: | :---: | :---: | :---: |
| **Nghiêm trọng (Critical)** | 2 | 2 | 0 | **4** |
| **Cao (High)** | 3 | 5 | 3 | **11** |
| **Trung bình (Medium)** | 4 | 5 | 2 | **11** |
| **Thấp (Low)** | 0 | 0 | 1 | **1** |
| **Tổng cộng** | **9** | **12** | **6** | **27** |

---

## 2. Nhóm Lỗi Bảo Mật (Security)

### SEC-01 [CRITICAL] Không giới hạn số lần nhập sai mã `approvalCode` / `transferApprovalCode` (6 chữ số)
- **Vị trí:** `apps/api/src/modules/cashouts/cashouts.service.ts` (dòng 361–370, 578–589); `database/BravoForest.sql` (bảng `mock_bank_authorizations`, dòng 525–540).
- **Mô tả:** Bảng `mock_bank_authorizations` không có cột `attempts` và không vô hiệu hóa mã sau nhiều lần nhập sai (khác với `cashout_email_challenges` và `family_bank_otp_challenges` giới hạn 5 lần). Mã chỉ gồm 6 chữ số, có hạn 10 phút và chỉ được băm bằng `SHA-256` không có secret/salt ngẫu nhiên (`createHash('sha256').update(\`${bank_identity_id}:${approvalCode}\`)`).
- **Tác động:** Kẻ tấn công có thể dò mã chấp thuận bằng nhiều IP để vượt `@Throttle(5/60s)` trong thời gian hiệu lực 10 phút.
- **Khuyến nghị khắc phục:** Bổ sung cột `attempts TINYINT UNSIGNED NOT NULL DEFAULT 0`, tăng `attempts` khi so khớp sai và khóa mã khi `attempts >= 5`; dùng HMAC-SHA256 với secret riêng cho ngân hàng thay vì SHA-256 thuần.

### SEC-02 [CRITICAL] Cho phép đặt/đổi Digital OTP mà không yêu cầu mã Digital OTP cũ & thiếu khóa tài khoản trên các endpoint `@Public()`
- **Vị trí:** `apps/api/src/modules/cashouts/cashouts.controller.ts` (dòng 42–56, 66–67); `apps/api/src/modules/cashouts/cashouts.service.ts` (dòng 175–184, 228–232, 295–301, 740–744).
- **Mô tả:**
  1. `POST /family-bank/set-digital-otp` chỉ kiểm tra `login + password`, cho phép ghi đè `digital_otp_hash` bất kỳ lúc nào mà **không yêu cầu nhập Digital OTP hiện tại** khi tài khoản đã thiết lập mã. Điều này vô hiệu hóa ý nghĩa xác thực 2 yếu tố (2FA).
  2. Các endpoint `@Public()` (`/demo-bank/authorize`, `/family-bank/login`, `/family-bank/set-digital-otp`) và `/admin/cashouts/source/link` chỉ giới hạn theo IP (`@Throttle`), không có cơ chế khóa tạm thời theo `login` / `bank_identity_id`.
  3. Thông báo lỗi tiết lộ trạng thái tài khoản (`Tài khoản không thuộc Family Bank`, `Bạn cần đăng nhập Family Bank trực tiếp để đặt mã Digital OTP trước`), tạo lỗ hổng **Account/State Enumeration**.
- **Khuyến nghị khắc phục:** Yêu cầu `currentDigitalOtp` khi `digital_otp_hash IS NOT NULL`; bổ sung đếm số lần đăng nhập sai theo `bank_identity_id` (khóa tạm sau 5 lần); chuẩn hóa thông báo lỗi chung cho đăng nhập thất bại.

### SEC-03 [HIGH] Thông tin đăng nhập demo bị hardcode vào UI, SQL và không khóa các endpoint giả lập trên môi trường Production
- **Vị trí:** `apps/customer-web/src/components/CustomerCashoutPanel.tsx` (dòng 188); `apps/admin-web/src/components/AdminCashoutsPage.tsx` (dòng 184); `database/BravoForest.sql` (dòng 634–643); `apps/api/src/modules/cashouts/cashouts.controller.ts` (dòng 38–56).
- **Mô tả:**
  - `DemoBankController`, `FamilyBankController` và các route `/mock-bank/*` luôn được bật bất kể `NODE_ENV=production`.
  - Mật khẩu mẫu và Digital OTP (`treasury.demo@familybank.local` / `FamilyAdmin2026!` / `135790`, `customer.demo@familybank.local`) bị ghi sẵn trong `BravoForest.sql` và `README.md`; số tài khoản và tên chủ tài khoản mẫu hiển thị thẳng trên giao diện khách hàng/admin.
- **Tác động:** Nếu triển khai lên production mà quên cấu hình, kẻ tấn công có thể dùng tài khoản mặc định để truy cập/thao tác trên luồng tài chính giả lập.
- **Khuyến nghị khắc phục:** Bổ sung biến môi trường `ENABLE_MOCK_BANKING=true` (mặc định `false` ở production) để chặn toàn bộ controller/route giả lập và ẩn gợi ý tài khoản demo trên FE.

### SEC-04 [HIGH] Gọi `timingSafeEqual` không kiểm tra độ dài Buffer trước
- **Vị trí:** `apps/api/src/modules/cashouts/cashouts.service.ts` (dòng 81–83, 367–368, 585–586).
- **Mô tả:** `timingSafeEqual(expected, actual)` trong Node.js sẽ ném `RangeError: Input buffers must have the same byte length` nếu 2 buffer khác độ dài. Trong khi `verifyBankFlow` (dòng 212) có kiểm tra `actual.length !== expected.length`, thì `checkEmailChallenge`, `linkMockBank` và `submit` lại không kiểm tra.
- **Tác động:** Nếu bản ghi `code_hash` trong DB bị lỗi định dạng hoặc ngắn hơn 64 ký tự hex, API sẽ trả lỗi 500 thay vì 400.
- **Khuyến nghị khắc phục:** Tạo hàm helper `safeEqualHex(a: string, b: string)` luôn kiểm tra độ dài buffer trước khi gọi `timingSafeEqual`.

### SEC-05 [HIGH] Tái sử dụng `JWT_ACCESS_SECRET` cho nhiều mục đích mật mã khác nhau (Cryptographic Key Reuse)
- **Vị trí:** `apps/api/src/modules/cashouts/cashouts.service.ts` (dòng 29, 203, 210).
- **Mô tả:** Khóa bí mật `JWT_ACCESS_SECRET` vừa dùng để ký JWT xác thực phiên, vừa dùng làm HMAC key cho `emailOtpHash` và ký `flowToken` của Family Bank.
- **Tác động:** Vi phạm nguyên tắc tách biệt khóa (key separation). Khi xoay vòng `JWT_ACCESS_SECRET`, toàn bộ OTP email và `flowToken` đang hiệu lực bị mất hiệu lực đồng loạt; nếu rò rỉ khóa ở một phân hệ sẽ ảnh hưởng toàn hệ thống.
- **Khuyến nghị khắc phục:** Dùng khóa riêng (`BANK_FLOW_SECRET`, `OTP_HMAC_SECRET`) hoặc dẫn xuất khóa theo ngữ cảnh bằng HKDF.

### SEC-06 [MEDIUM] `flowToken` chứa `nonce` nhưng không có cơ chế chống phát lại (Replay Attack)
- **Vị trí:** `apps/api/src/modules/cashouts/cashouts.service.ts` (dòng 197–220, 228–249).
- **Mô tả:** `createBankFlow()` sinh `nonce: randomUUID()` trong payload nhưng `verifyBankFlow()` không kiểm tra hay đánh dấu `nonce` đã sử dụng.
- **Tác động:** Một `flowToken` hợp lệ (hạn 15 phút) có thể được dùng lại nhiều lần để gọi `POST /family-bank/login`, tạo hàng loạt bản ghi rác trong bảng `family_bank_otp_challenges`.
- **Khuyến nghị khắc phục:** Lưu `nonce` vào Redis/DB với TTL 15 phút hoặc đánh dấu đã tiêu thụ ngay khi tạo challenge/hoàn tất giao dịch.

### SEC-07 [MEDIUM] Endpoint `POST /mock-bank/flow` kiểm tra mật khẩu bằng `bcrypt` nhưng không có `@Throttle` riêng
- **Vị trí:** `apps/api/src/modules/cashouts/cashouts.controller.ts` (dòng 24); `cashouts.service.ts` (dòng 189).
- **Mô tả:** Khi `purpose === 'TRANSFER'`, endpoint này gọi `confirmPassword()` (so sánh `bcrypt`), nhưng chỉ áp dụng mức throttle mặc định toàn cục (`120 req/phút`) thay vì `5 req/phút` như `/mock-bank/link` hay `/cashouts`.
- **Tác động:** Kẻ tấn công chiếm được access token có thể dò mật khẩu tài khoản nhanh gấp 24 lần hoặc gây quá tải CPU (bcrypt DoS).
- **Khuyến nghị khắc phục:** Gắn `@Throttle({ default: { limit: 5, ttl: 60_000 } })` cho `POST /mock-bank/flow`.

### SEC-08 [MEDIUM] Kiểm tra `cashout_email_challenges` hai lần trong hai transaction tách biệt (TOCTOU)
- **Vị trí:** `apps/api/src/modules/cashouts/cashouts.service.ts` (dòng 519–523 và 591–598).
- **Mô tả:** Trong `submit()`, mã OTP email được kiểm tra lần 1 (`consume: false`) trong một transaction riêng trước khi vào transaction chính, rồi kiểm tra lại lần 2 (`consume: true`) trong transaction chính.
- **Tác động:** Tạo cửa sổ race condition giữa 2 transaction; đồng thời nếu người dùng gửi kèm `emailChallengeId`/`emailOtp` khi đang dùng tài khoản `verification_method = 'BANK'`, hệ thống vẫn chạy kiểm tra lần 1 rồi bỏ qua ở lần 2.
- **Khuyến nghị khắc phục:** Chỉ kiểm tra và tiêu thụ OTP một lần duy nhất bên trong transaction chính, đúng nhánh `verification_method === 'EMAIL'`.

### SEC-09 [MEDIUM] Lỗ hổng trả về thông tin tài khoản trực tiếp không qua phiên đăng nhập trên `/family-bank/login`
- **Vị trí:** `apps/api/src/modules/cashouts/cashouts.service.ts` (dòng 228–231, 278–293); `apps/customer-web/src/app/family-bank/page.tsx`.
- **Mô tả:** Đăng nhập trực tiếp `/family-bank/login` không cấp session/token ngân hàng; toàn bộ số dư và lịch sử giao dịch được trả về trong một lần POST. Vì không có phiên ngân hàng, thao tác đổi Digital OTP buộc người dùng phải gửi lại `login` lưu trong state FE kèm `password`.
- **Khuyến nghị khắc phục:** Nếu mở rộng mô phỏng sát thực tế, cần tách phiên đăng nhập riêng (session token ngắn hạn) cho trang ngân hàng giả lập.

---

## 3. Nhóm Lỗi Logic Nghiệp Vụ & Cơ Sở Dữ Liệu (Backend & Database)

### LOG-01 [CRITICAL] Đứt gãy hoàn toàn luồng Family Bank OAuth/Redirect giữa Frontend và Backend (Dead Flow)
- **Vị trí:** `apps/customer-web/src/components/CustomerCashoutPanel.tsx` (dòng 75–92, 185–190); `apps/customer-web/src/app/family-bank/page.tsx` (dòng 19–57); `apps/api/src/modules/cashouts/cashouts.service.ts` (dòng 186–205, 360, 575–590).
- **Mô tả:**
  - `family-bank/page.tsx` đọc `bravoforest:family-bank-flow` từ `sessionStorage`, xác thực Digital OTP, rồi ghi kết quả vào `bravoforest:family-bank-approval` hoặc `bravoforest:family-bank-transfer` và điều hướng về `/#cashout-title`.
  - Tuy nhiên, `CustomerCashoutPanel.tsx` **không hề gọi `POST /mock-bank/flow`**, không có liên kết sang `/family-bank`, và không đọc lại dữ liệu từ `sessionStorage`.
  - Đồng thời, `linkMockBank()` (dòng 360) lại cấm liên kết `Family Bank` bằng mã ngân hàng (`Hãy liên kết Family Bank bằng số tài khoản, tên chủ tài khoản và OTP email`).
- **Tác động:** Toàn bộ luồng `verification_method = 'BANK'` cho Family Bank (gồm `createBankFlow`, `startFamilyBankLogin` có `flowToken`, `verifyFamilyBankOtp`, nhánh xác thực `transferApprovalCode` trong `submit()`, và giao diện quay về BravoForest trên `/family-bank`) trở thành **code chết không thể truy cập từ giao diện người dùng**. Người dùng chọn Family Bank chỉ có thể đi qua luồng Email OTP.
- **Khuyến nghị khắc phục:** Thống nhất một kiến trúc duy nhất: hoặc hoàn thiện tích hợp nút chuyển hướng sang `/family-bank` + đọc `sessionStorage` ở `CustomerCashoutPanel.tsx` và mở lại nhánh liên kết `BANK`, hoặc dọn bỏ các nhánh `flowToken`/`TRANSFER` không còn sử dụng để tránh mâu thuẫn với tài liệu `database/README.md`.

### LOG-02 [CRITICAL] Số dư tiền mô phỏng bị "mất tích" khi khách hàng đổi tài khoản nhận tiền (Balance Orphaning)
- **Vị trí:** `apps/api/src/modules/cashouts/cashouts.service.ts` (dòng 132–147, 318–348).
- **Mô tả:** Khi khách hàng đã nhận tiền mô phỏng vào một tài khoản (ví dụ `balance_vnd = 50.000`) rồi bấm "Chỉnh sửa" sang ngân hàng khác qua `verifyRecipientOtp()`, hệ thống chỉ đặt `active = 0` cho bản ghi cũ và chèn bản ghi mới có `balance_vnd = 0` (khác với `linkMockBank` dòng 378 có kiểm tra `balance_vnd > 0`).
- **Tác động:** `GET /mock-bank/account` chỉ lấy `active = 1` nên hiển thị số dư về `0 ₫`, trong khi `GET /mock-bank/transfers` vẫn lấy toàn bộ giao dịch theo `user_id` (gồm cả bản ghi `active = 0`), gây sai lệch giữa lịch sử nhận tiền và số dư hiển thị.
- **Khuyến nghị khắc phục:** Chặn đổi tài khoản hoặc hiển thị rõ số dư từng tài khoản đã nhận tiền; đồng thời khi `verifyRecipientOtp` kích hoạt lại `previousLink` (dòng 140–141), cần cập nhật lại `recipient_cipher` và `account_last4` nếu thông tin thay đổi.

### LOG-03 [HIGH] Thiếu dữ liệu tài khoản mẫu cho `Demo Bank` khiến trang `/demo-bank` không thể sử dụng
- **Vị trí:** `database/BravoForest.sql` (dòng 634–643); `apps/api/src/modules/cashouts/cashouts.service.ts` (dòng 222–226); `apps/customer-web/src/components/CustomerCashoutPanel.tsx` (dòng 185–186).
- **Mô tả:** Database chỉ seed 2 tài khoản đều thuộc `Family Bank`. Không có bất kỳ bản ghi nào có `bank_name = 'Demo Bank'`. Trong khi đó `authorizeMockBank()` lại từ chối mọi tài khoản `Family Bank`.
- **Tác động:** Người dùng chọn `Demo Bank` và mở `/demo-bank` không có tài khoản nào để đăng nhập và kiểm thử.
- **Khuyến nghị khắc phục:** Seed thêm tài khoản mẫu cho `Demo Bank` (trong môi trường dev) hoặc gỡ bỏ tùy chọn `Demo Bank` và trang `/demo-bank` nếu đã thay thế hoàn toàn bằng `Family Bank`.

### LOG-04 [HIGH] Thứ tự tên file Migration bị sai theo bảng chữ cái, gây lỗi SQL khi chạy tự động
- **Vị trí:** `database/migrations/20261210_*.sql`.
- **Mô tả:** Các file migration cùng ngày `20261210` không được đánh số thứ tự. Nếu chạy theo thứ tự alphabet:
  1. `20261210_bank_flow_amounts.sql` chạy **đầu tiên**, nhưng bên trong yêu cầu chạy sau `20261210_bank_flow_purposes.sql` và `20261210_family_bank_otp.sql` → **Lỗi cột/bảng không tồn tại**.
  2. `20261210_verify_mock_bank_links.sql` đứng **cuối cùng**, dù nó là file tạo bảng `mock_bank_identities` và `mock_bank_authorizations` cho tất cả các file khác!
  3. `20261210_email_payout_and_admin_source.sql` dùng `INSERT INTO` (không có `IGNORE`) nên không idempotent khi chạy lại.
- **Khuyến nghị khắc phục:** Đổi tên file theo timestamp đầy đủ (`YYYYMMDDHHMMSS_...`) hoặc đánh số thứ tự (`20261210_01_verify_mock_bank_links.sql`, ..., `20261210_07_...`) và dùng `INSERT IGNORE`.

### LOG-05 [HIGH] Admin có thể liên kết nhầm tài khoản khách hàng làm tài khoản nguồn chi trả
- **Vị trí:** `apps/api/src/modules/cashouts/cashouts.service.ts` (dòng 740–758).
- **Mô tả:** `linkAdminSource()` không kiểm tra `identity.bank_name === 'Family Bank'` (chỉ kiểm tra lúc chi tiền ở dòng 814) và không kiểm tra `bank_identity_id` có đang thuộc `mock_bank_accounts` của khách hàng hay không.
- **Tác động:** Admin có thể liên kết một tài khoản không phải Family Bank (rồi đến lúc chi tiền mới lỗi) hoặc liên kết chính tài khoản của một khách hàng làm nguồn chi → khách hàng tự nhận tiền từ chính tài khoản của mình.
- **Khuyến nghị khắc phục:** Trong `linkAdminSource()`, bắt buộc kiểm tra `identity.bank_name === 'Family Bank'` và kiểm tra chưa tồn tại trong `mock_bank_accounts`.

### LOG-06 [HIGH] `bankOverview` hiển thị thiếu giao dịch nạp tiền đối với tài khoản nguồn Admin và không lọc `active = 1`
- **Vị trí:** `apps/api/src/modules/cashouts/cashouts.service.ts` (dòng 278–293).
- **Mô tả:**
  1. Khi tài khoản nguồn Admin đăng nhập `/family-bank`, câu SQL lọc `WHERE cashout_id IS NOT NULL` trên `admin_payout_ledger`, bỏ qua toàn bộ các giao dịch nạp tiền (`cashout_id IS NULL`).
  2. Với khách hàng, câu SQL `SELECT balance_vnd, bank_account_id FROM mock_bank_accounts WHERE bank_identity_id=?` không lọc `active = 1`.
- **Tác động:** Lịch sử giao dịch trên `/family-bank` không khớp với số dư tài khoản nguồn.
- **Khuyến nghị khắc phục:** Bỏ điều kiện `WHERE cashout_id IS NOT NULL` (hiển thị cả nạp tiền và chi trả) và xử lý rõ trạng thái `active` của liên kết khách hàng.

### LOG-07 [HIGH] Hạn mức đổi điểm theo ngày (`CURDATE()`) lệ thuộc múi giờ MySQL
- **Vị trí:** `apps/api/src/modules/cashouts/cashouts.service.ts` (dòng 605–611).
- **Mô tả:** `created_at >= CURDATE() AND created_at < CURDATE() + INTERVAL 1 DAY` tính theo timezone của MariaDB/MySQL (mặc định UTC trong container Docker), không theo múi giờ Việt Nam (`Asia/Ho_Chi_Minh`, UTC+7).
- **Tác động:** Hạn mức ngày của khách hàng Việt Nam bị reset lúc 07:00 sáng thay vì 00:00.
- **Khuyến nghị khắc phục:** Chuẩn hóa timezone trong cấu hình kết nối DB (`+07:00`) hoặc tính mốc đầu/cuối ngày theo `Asia/Ho_Chi_Minh` từ tầng ứng dụng và truyền vào query.

### LOG-08 [MEDIUM] `sendCashoutOtp` không kiểm tra số dư điểm, giới hạn `min/max`, `step`, và hạn mức ngày trước khi gửi email
- **Vị trí:** `apps/api/src/modules/cashouts/cashouts.service.ts` (dòng 155–166).
- **Mô tả:** Endpoint gửi OTP chỉ kiểm tra mật khẩu, tài khoản `EMAIL` và `policyVersion`. Không kiểm tra số dư ví, bội số bước quy đổi hay hạn mức ngày.
- **Tác động:** Người dùng không đủ điểm hoặc đã vượt hạn mức ngày vẫn bị gửi email OTP và dính khóa chờ 60 giây, sau đó nhập OTP xong mới nhận lỗi ở bước `POST /cashouts`.
- **Khuyến nghị khắc phục:** Kiểm tra sơ bộ điều kiện chính sách (`min/max/step`), số dư ví và hạn mức ngày ngay trong `sendCashoutOtp()`.

### LOG-09 [MEDIUM] Ép kiểu `Number()` lên cột `BIGINT UNSIGNED` ở nhiều điểm quan trọng
- **Vị trí:** `apps/api/src/modules/cashouts/cashouts.service.ts` (dòng 378, 747, 603, 611); `CustomerCashoutPanel.tsx` (dòng 22, 60–65); `AdminCashoutsPage.tsx` (dòng 25).
- **Mô tả:** Một số phép kiểm tra so sánh số dư dùng `Number(existing.balance_vnd) > 0` thay vì `BigInt(existing.balance_vnd) > 0n`. Phép tính `amountVnd` trên FE dùng `Number` thay vì `BigInt`.
- **Khuyến nghị khắc phục:** Nhất quán dùng `BigInt` ở toàn bộ phép tính và so sánh liên quan đến `balance_vnd` và `amount_vnd`.

### LOG-10 [MEDIUM] Ràng buộc `UNIQUE(bank_identity_id)` trên `mock_bank_accounts` khóa vĩnh viễn tài khoản Family Bank ngay cả khi đã hủy liên kết
- **Vị trí:** `database/BravoForest.sql` (dòng 564); `apps/api/src/modules/cashouts/cashouts.service.ts` (dòng 129–130, 136).
- **Mô tả:** Khi user A đổi từ Family Bank sang ngân hàng khác, dòng cũ chỉ đặt `active = 0` nhưng vẫn giữ nguyên `bank_identity_id`. Do `bank_identity_id` có ràng buộc `UNIQUE` toàn bảng, user B không bao giờ có thể liên kết tài khoản Family Bank đó nữa, ngay cả khi user A không còn dùng.
- **Khuyến nghị khắc phục:** Đánh giá lại nghiệp vụ: nếu cho phép chuyển nhượng/tái liên kết sau khi hủy, cần tách ràng buộc unique chỉ áp dụng cho bản ghi `active = 1` (hoặc gỡ `bank_identity_id` khi `active = 0` với tài khoản có số dư 0).

### LOG-11 [MEDIUM] Thiếu kiểm tra `active = 1` trong `createBankFlow` và `startFamilyBankLogin`
- **Vị trí:** `apps/api/src/modules/cashouts/cashouts.service.ts` (dòng 190–194, 235–238).
- **Mô tả:** Hai câu query kiểm tra `mock_bank_accounts` không có điều kiện `AND active = 1`, cho phép tạo `flowToken` và OTP challenge cho tài khoản đã ngưng hoạt động.
- **Khuyến nghị khắc phục:** Thêm `AND a.active = 1` / `AND active = 1` vào cả hai truy vấn.

### LOG-12 [MEDIUM] Nhầm lẫn khái niệm `payoutMode = 'SIMULATED_BANK'` cho cả ngân hàng ngoài (Vietcombank, BIDV,...)
- **Vị trí:** `apps/api/src/modules/cashouts/cashouts.service.ts` (dòng 706, 787–795); `apps/admin-web/src/components/AdminCashoutsPage.tsx` (dòng 161–162, 271).
- **Mô tả:** Mọi tài khoản khách hàng lưu mới đều có `bank_account_id` nên `adminDetail()` trả `payoutMode: 'SIMULATED_BANK'`. Khi admin bấm thanh toán cho yêu cầu rút về Vietcombank/BIDV, UI ẩn ô nhập mã tham chiếu ngân hàng thật và tự sinh mã `SIM-ADMIN-...` rồi cộng số dư vào bảng `mock_bank_accounts`.
- **Khuyến nghị khắc phục:** Phân biệt rõ giữa tài khoản ngân hàng mô phỏng nội bộ (`Family Bank` / `Demo Bank`) và ngân hàng ngoài (chuyển khoản thủ công cần nhập `transferReference` thực tế).

---

## 4. Nhóm Lỗi Thiết Kế FE/BE & Giao Diện / Trải Nghiệm Người Dùng (UI/UX)

### UI-01 [HIGH] Mất `flowToken` trên `/family-bank` khi chạy React StrictMode hoặc tải lại trang
- **Vị trí:** `apps/customer-web/src/app/family-bank/page.tsx` (dòng 19–25).
- **Mô tả:** `useEffect` đọc `sessionStorage.getItem('bravoforest:family-bank-flow')` và gọi `removeItem` ngay lập tức. Trong chế độ phát triển Next.js (`React.StrictMode`), effect chạy 2 lần liên tiếp khiến lần thứ 2 đọc ra chuỗi rỗng và xóa mất `flowToken` trong state!
- **Khuyến nghị khắc phục:** Không xóa `sessionStorage` ngay khi mount; chỉ xóa sau khi đăng nhập thành công (`returnToApp` hoặc sau khi gọi `/family-bank/login` thành công) hoặc dùng `useRef` để giữ giá trị.

### UI-02 [HIGH] Thiếu nút "Gửi lại mã OTP", thiếu reset state khi đổi tài khoản nhận tiền, và thông báo sai số tiền khi `idempotent`
- **Vị trí:** `apps/customer-web/src/components/CustomerCashoutPanel.tsx` (dòng 76–86, 123–150, 179, 210–216).
- **Mô tả:**
  1. Cả hai form (liên kết tài khoản và đổi điểm) đều **không có nút "Gửi lại mã OTP"** hay "Đổi thông tin" sau khi đã gửi OTP.
  2. Khi khách chỉnh sửa sang tài khoản nhận tiền khác (`editingRecipient`), state `cashoutChallengeId`, `cashoutOtp`, và `idempotencyKeyRef.current` của form đổi điểm không được reset.
  3. Thông báo thành công (dòng 150) hiển thị `fmtVnd(amountVnd)` từ state FE thay vì `result.amountVnd` do BE trả về.
  4. Khi `pointsBalance < policy.minPoints`, thẻ `<input type="number" min={policy.minPoints} max={pointsBalance}>` (dòng 226) bị nghịch lý `max < min`.
- **Khuyến nghị khắc phục:** Thêm nút gửi lại OTP (kèm đếm ngược 60s), reset toàn bộ state OTP + `idempotencyKeyRef` khi `bankAccount?.bankAccountId` thay đổi, hiển thị `fmtVnd(result.amountVnd)` từ API, và đặt `max={Math.max(Number(policy.minPoints), Math.min(Number(policy.maxPointsPerRequest), pointsBalance ?? 0))}` (hoặc disable input khi số dư chưa đủ mức tối thiểu).

### UI-03 [HIGH] Gọi API `@Public()` của ngân hàng qua `customer-web/src/lib/api.ts` có nguy cơ tự động đăng xuất tài khoản BravoForest
- **Vị trí:** `apps/customer-web/src/lib/api.ts` (dòng 5–17, 156–166); `apps/customer-web/src/app/family-bank/page.tsx`; `apps/customer-web/src/app/demo-bank/page.tsx`.
- **Mô tả:** `/family-bank/*` và `/demo-bank/*` không nằm trong danh sách `noRefreshPaths`. Nếu bất kỳ lỗi `401` nào xảy ra trên các trang ngân hàng độc lập này, client sẽ cố refresh token BravoForest và gọi `markSignedOut()` nếu thất bại, làm đăng xuất luôn phiên khách hàng BravoForest.
- **Khuyến nghị khắc phục:** Thêm tiền tố `/family-bank/` và `/demo-bank/` vào điều kiện bỏ qua refresh token, hoặc dùng hàm `fetch` độc lập không gắn `Authorization` header của BravoForest cho các trang ngân hàng mô phỏng.

### UI-04 [MEDIUM] Nhiều khiếm khuyết giao diện trên `/family-bank` và `/demo-bank`
- **Vị trí:** `apps/customer-web/src/app/family-bank/page.tsx` (dòng 76–79, 113–118); `apps/customer-web/src/app/family-bank/family-bank.module.css`; `apps/customer-web/src/app/demo-bank/page.tsx` (dòng 30–54).
- **Mô tả:**
  1. Sidebar `/family-bank` có 4 mục (`Tổng quan`, `Chuyển tiền`, `Lịch sử giao dịch`, `Liên kết đối tác`) chỉ là `<div>` tĩnh không bấm được.
  2. `/family-bank` không có nút **Đăng xuất** sau khi đã đăng nhập.
  3. Giao dịch chi tiền âm (của tài khoản nguồn admin) vẫn tô màu xanh lá `.transfer b { color: #168a70 }` giống tiền nhận vào.
  4. Toàn bộ `family-bank.module.css` bị nén thành 2 dòng siêu dài, khó đọc/bảo trì; trên mobile `< 850px` ẩn luôn `.sidebar` làm mất thương hiệu "Family Bank".
  5. `/demo-bank/page.tsx` dùng toàn bộ inline style cứng, nút "Đăng xuất" (dòng 51) không có CSS nên hiển thị thô mặc định của trình duyệt.
- **Khuyến nghị khắc phục:** Định dạng lại CSS sạch sẽ, thêm nút Đăng xuất và header mobile cho `/family-bank`, đổi màu đỏ cho giao dịch âm, ẩn hoặc gắn chức năng cho sidebar, và chuẩn hóa style cho `/demo-bank`.

### UI-05 [MEDIUM] Thiếu chống bấm đúp (Double Submit), thiếu thông tin sổ cái nguồn và lệch trạng thái trên `AdminCashoutsPage.tsx`
- **Vị trí:** `apps/admin-web/src/components/AdminCashoutsPage.tsx` (dòng 77–85, 153–171, 185, 266–273).
- **Mô tả:**
  1. Hàm `mutate()` không có cờ `actionBusy` để vô hiệu hóa các nút `Duyệt`, `Từ chối`, `Chuyển tiền mô phỏng`, `Đánh dấu thất bại` trong lúc gọi API → bấm đúp gây lỗi 409 đè thông báo thành công.
  2. Mục `Giao dịch nguồn gần đây` (dòng 185) chỉ hiển thị nội dung và số tiền, bỏ qua `balance_after_vnd`, `transfer_reference` và `created_at` dù API đã trả về.
  3. Listener `window.addEventListener('focus', refreshOnReturn)` làm mới bảng danh sách nhưng không làm mới khung chi tiết `selected`, dễ gây lệch trạng thái giữa bảng và khung chi tiết.
- **Khuyến nghị khắc phục:** Thêm state `mutating` để disable nút thao tác; hiển thị đầy đủ thời gian, mã tham chiếu và số dư sau giao dịch cho sổ cái nguồn; chỉ auto-refresh khi không có thao tác đang mở hoặc đồng bộ luôn `selected`.

### UI-06 [LOW] Thiếu nhất quán ngôn ngữ (Anh – Việt) và độ phủ kiểm thử tự động còn thấp
- **Vị trí:** `apps/api/src/modules/cashouts/cashouts.service.ts` (dòng 441, 455–468, 672, 697, 717, 785, 834, 843); `apps/admin-web/src/lib/api.ts` (dòng 185–192); `apps/api/src/modules/cashouts/cashouts.service.spec.ts`.
- **Mô tả:**
  - Thông báo lỗi trong `CashoutsService` trộn lẫn tiếng Anh và tiếng Việt; bộ dịch lỗi `localizeApiError` của Admin Web chưa khai báo nhãn tiếng Việt cho các trường DTO mới (`digitalOtp`, `amountVnd`, `bankAccountId`, `accountNumber`, `accountHolderName`).
  - `cashouts.service.spec.ts` mới chỉ có 6 unit test, chưa kiểm thử các luồng mới quan trọng (`verifyRecipientOtp`, `linkMockBank`, `createBankFlow`, `startFamilyBankLogin`, `verifyFamilyBankOtp`, `linkAdminSource`, `topupAdminSource`, `idempotencyKey` conflict, quá hạn mức ngày).
- **Khuyến nghị khắc phục:** Thống nhất mã lỗi/thông báo tiếng Việt và bổ sung bộ unit test + integration test cho toàn bộ các trường hợp biên đã liệt kê trong báo cáo này.

---

## 5. Lộ trình ưu tiên khắc phục đề xuất

1. **Ưu tiên 1 (Làm ngay trước khi demo/bảo vệ):**
   - Khắc phục **LOG-01** (thống nhất luồng Family Bank giữa FE và BE) và **LOG-03** (bổ sung seed Demo Bank hoặc gỡ tùy chọn thừa).
   - Khắc phục **LOG-04** (đánh số thứ tự migration `20261210_*`).
   - Khắc phục **UI-01** (lỗi mất `flowToken` do `StrictMode`) và **UI-05** (chống double-click trên Admin).
2. **Ưu tiên 2 (Củng cố bảo mật & toàn vẹn dữ liệu):**
   - Khắc phục **SEC-01**, **SEC-02**, **SEC-03**, **SEC-04**, **SEC-07**.
   - Khắc phục **LOG-02** (không làm mất số dư khi đổi tài khoản), **LOG-05** (chặn liên kết nhầm tài khoản nguồn), **LOG-06** và **LOG-07** (múi giờ `CURDATE()`).
3. **Ưu tiên 3 (Hoàn thiện UX & kiểm thử):**
   - Khắc phục **UI-02**, **UI-03**, **UI-04**, **LOG-08**, **UI-06** và mở rộng bộ kiểm thử `cashouts.service.spec.ts`.
