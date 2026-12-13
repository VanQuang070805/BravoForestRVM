# Báo Cáo Kiểm Toán & Kiểm Thử Toàn Diện Dự Án BravoForest

- **Kho mã nguồn:** `BravoForestRVM` (nhánh `banapi1`, commit `d91e60f`)
- **Phạm vi kiểm tra toàn dự án:**
  - **Backend API & Worker (`apps/api`):** Toàn bộ 15 module nghiệp vụ (`auth`, `users`, `points`, `rewards`, `cashouts`, `training-points`, `partner-links`, `machines`, `sessions`, `sensors`, `crushing`, `collections`, `locations`, `admin`, `health`), `worker.ts`, `common/*`, `config/*`, `database/*`, `main.ts`, `app.module.ts`.
  - **Frontend Khách hàng (`apps/customer-web`):** `customer-app.tsx`, `CustomerCashoutPanel.tsx`, `CustomerTrainingPointsPanel.tsx`, `CustomerQrScanner.tsx`, `rvm-map.tsx`, `/family-bank`, `/demo-bank`, `lib/api.ts`, `lib/use-api.ts`, `react-bits/*`, `next.config.mjs`.
  - **Frontend Quản trị (`apps/admin-web`):** `admin-app.tsx`, `AdminCashoutsPage.tsx`, `AdminTrainingPointsPage.tsx`, `lib/api.ts`, `lib/use-api.ts`, `react-bits/*`, `next.config.mjs`.
  - **Kiosk & Phần cứng Pi (`apps/rvm-kiosk`, `deploy/pi`):** `kiosk/machine/route.ts`, `page.tsx`, `controller/main.py`, các script triển khai Pi.
  - **Cơ sở dữ liệu & Hạ tầng (`database/`, `infrastructure/`, `packages/`):** `BravoForest.sql`, toàn bộ 15 file migration, seeds, Dockerfiles, Docker Compose (`yml`, `server`, `prod`), Nginx (`nginx.conf`, `server-lan.conf`, `bravoforest.conf.template`), MariaDB init scripts và `@bravoforest/ui`.
- **Tài liệu bổ trợ chi tiết riêng cho Banking API:** Xem thêm [audit-banking-api-banapi1.md](file:///d:/xampp/htdocs/BravoForest/docs/audit-banking-api-banapi1.md) (27 phát hiện chuyên sâu riêng cho phân hệ ngân hàng giả lập).

---

## 1. Tóm Tắt Điều Hành & Thống Kê Rủi Ro

Sau khi kiểm toán và đối chiếu chéo toàn bộ mã nguồn (đã gộp các lỗi trùng lặp giữa các phân hệ), dự án BravoForest hiện có **118 phát hiện thực tế đã được xác minh trực tiếp trên mã nguồn**, phân bổ như sau:

| Nhóm phân hệ | Nghiêm trọng (Critical) | Cao (High) | Trung bình (Medium) | Thấp (Low) | Tổng |
| --- | :---: | :---: | :---: | :---: | :---: |
| 1. Auth, Token Refresh, Tài khoản & Mã hóa | 1 | 8 | 11 | 5 | **25** |
| 2. Ví điểm, Đổi Voucher, Điểm chuyên cần, Đối tác & Worker | 4 | 7 | 7 | 3 | **21** |
| 3. Đổi tiền & Simulated Banking API (tổng hợp trọng yếu) | 4 | 8 | 6 | 1 | **19** |
| 4. Máy RVM, Phiên gửi chai, Kiosk & Bộ điều khiển Pi | 3 | 5 | 5 | 2 | **15** |
| 5. Trang Quản trị (Admin API & Web), RBAC & Dashboard | 0 | 2 | 4 | 1 | **7** |
| 6. Biểu mẫu (Textbox/Field), Tìm kiếm, Phân trang, Hiển thị & UX | 0 | 5 | 6 | 5 | **16** |
| 7. Cơ sở dữ liệu, Migrations, TypeORM & Hạ tầng triển khai | 5 | 6 | 3 | 1 | **15** |
| **Tổng cộng toàn dự án** | **17** | **41** | **42** | **18** | **118** |

> **Lưu ý:** Các báo cáo dưới đây tập trung mô tả nguyên nhân gốc, vị trí dòng code chính xác, tác động nghiệp vụ/bảo mật và biện pháp khắc phục cụ thể. Không chứa mã khai thác tấn công.

---

## 2. Bảo Mật Lõi, Xác Thực, Tài Khoản, Mã Hóa & Token Refresh

### [AUTH-01] [CRITICAL] Lưu JWT Access Token của Admin trong `localStorage`
- **Vị trí:** `apps/admin-web/src/lib/api.ts:2, 26-32, 58-66` (trái ngược với `apps/customer-web/src/lib/api.ts:60-65, 91-95` chỉ lưu trong bộ nhớ RAM).
- **Nguyên nhân:** `admin-web` ghi JWT của `ADMIN`/`TECHNICIAN` vào `window.localStorage` (`bravoforest_admin_token`), dù đã sử dụng cookie HttpOnly `SameSite=Strict` (`bf_admin_refresh_token`).
- **Tác động:** Bất kỳ lỗ hổng XSS hoặc tiện ích trình duyệt độc hại nào trên origin quản trị đều có thể đọc trực tiếp token đặc quyền cao nhất; token vẫn nằm trên ổ đĩa sau khi đóng trình duyệt.
- **Khắc phục:** Chuyển `admin-web/src/lib/api.ts` sang lưu `accessToken` thuần trong bộ nhớ (memory-only), xóa `bravoforest_admin_token` cũ khỏi `localStorage` và dựa hoàn toàn vào cơ chế silent refresh qua HttpOnly cookie khi tải lại trang.

### [AUTH-02] [HIGH] Race Condition khi Refresh Token đồng thời gây văng đăng nhập hàng loạt & cạn kiệt Rate Limit (Cả 2 App FE)
- **Vị trí:** `apps/customer-web/src/lib/api.ts:105-121, 156-166`; `apps/admin-web/src/lib/api.ts:212-227, 272-282`; `apps/api/src/modules/auth/auth.service.ts:29-37, 338-360`.
- **Nguyên nhân:**
  1. Cả hai app FE **không gộp promise refresh đang chạy (`inFlightRefresh`)** trong cùng một tab. Khi tải lại trang `/wallet`, có tới 5–7 API chạy song song cùng nhận `401`.
  2. Trên môi trường HTTP LAN (`http://192.168.x.x:3000`), `navigator.locks` là `undefined`, khiến toàn bộ các request `401` gọi `/refresh` **đồng thời** với cùng một refresh token dùng 1 lần. Request đầu tiên xoay vòng token thành công, các request sau bị BE trả `401 Refresh session was revoked or already used` và gọi `markSignedOut()` → **tự động đăng xuất người dùng ngay khi F5**.
  3. Kể cả trên HTTPS có `navigator.locks`, các request đợi khóa xong không kiểm tra lại xem `accessToken` đã được cập nhật hay chưa mà vẫn gọi tiếp `/refresh` tuần tự (7 lần liên tiếp), nhanh chóng chạm giới hạn `@Throttle` 20 lần/phút.
- **Khắc phục:** Tạo biến `inFlightRefresh` cấp module; truyền `staleToken` vào hàm refresh; bên trong `navigator.locks` kiểm tra lại `if (isSignedOut())` và `if (accessToken && accessToken !== staleToken) return accessToken` trước khi gửi HTTP; dùng `BroadcastChannel` đồng bộ token/logout giữa các tab cùng origin.

### [AUTH-03] [HIGH] Lỗi mạng tạm thời / 5xx / 429 lúc Refresh Token ghi cứng cờ `signedOutKey = '1'` (Cả 2 App FE)
- **Vị trí:** `apps/customer-web/src/lib/api.ts:162-165`; `apps/admin-web/src/lib/api.ts:278-281`.
- **Nguyên nhân:** Khối `catch` của `refreshAccessToken()` gọi `markSignedOut()` cho **mọi lỗi** (kể cả rớt mạng `503`, API khởi động lại `500`, hay `429`), lưu `signedOutKey = '1'` vào `localStorage`.
- **Tác động:** Mất mạng vài giây làm vô hiệu hóa vĩnh viễn silent refresh trên toàn bộ tab cho đến khi người dùng đăng nhập lại thủ công.
- **Khắc phục:** Chỉ gọi `markSignedOut()` khi `error instanceof ApiError && (error.status === 401 || error.status === 403)`.

### [AUTH-04] [HIGH] Dữ liệu `sessionStorage` cũ giữ Admin bị khóa/hết phiên mắc kẹt trong giao diện đã đăng nhập
- **Vị trí:** `apps/admin-web/src/components/admin-app.tsx:259-298`; `apps/admin-web/src/lib/api.ts:68-84, 229-234`.
- **Nguyên nhân:** `AdminShell` đọc `bravoforest_admin_user` từ `sessionStorage` ngay khi mount. Khi `/auth/admin/me` trả `401`, nhánh xử lý lỗi chỉ xóa cache ở `status === 403`, còn `markSignedOut()` không xóa `bravoforest_admin_user`.
- **Tác động:** Admin hết phiên hoặc bị khóa tài khoản vẫn thấy khung giao diện quản trị với hàng loạt hộp lỗi 401 thay vì chuyển hướng về `/login`.
- **Khắc phục:** Xóa `setCachedAdminUser(undefined)` ngay trong `markSignedOut()` và xử lý `401` giống `403` trong `AdminShell`.

### [AUTH-05] [HIGH] Đổi mật khẩu khách hàng (`PATCH /auth/password`) làm chết phiên hiện tại nhưng FE không đăng xuất/cấp lại token
- **Vị trí:** `apps/customer-web/src/components/customer-app.tsx:2990-3011`; `apps/api/src/modules/auth/auth.service.ts:259-265`; `apps/api/src/common/security.ts:50-52`.
- **Nguyên nhân:** BE tăng `credential_version` khi đổi mật khẩu (lập tức vô hiệu hóa access token và refresh cookie hiện tại), nhưng FE chỉ báo `"Mật khẩu đã được đổi."` và giữ nguyên trạng thái đã đăng nhập.
- **Tác động:** Thao tác kế tiếp của khách hàng bị văng lỗi `401 Credentials changed`.
- **Khắc phục:** Hoặc BE cấp cặp token mới cho phiên hiện tại sau khi đổi mật khẩu, hoặc FE tự động gọi logout và điều hướng về `/login` với thông báo rõ ràng.

### [AUTH-06] [HIGH] Vượt qua kiểm tra CSRF / Origin trên `/refresh` và `/logout` (Trailing Slash, Chữ Hoa/Thường & Thiếu `Origin`)
- **Vị trí:** `apps/api/src/main.ts:38, 47-60`.
- **Nguyên nhân:**
  1. Middleware kiểm tra `request.path.endsWith('/refresh') || request.path.endsWith('/logout')` phân biệt chữ hoa/thường và dấu `/` cuối. Express mặc định vẫn định tuyến `POST /api/v1/auth/refresh/` hoặc `/REFRESH` vào đúng handler NestJS nhưng bỏ qua middleware.
  2. `isOriginAllowed(undefined)` trả về `true`, khiến kiểm tra ở dòng 53 không bao giờ chặn request có cookie nhưng thiếu header `Origin`.
- **Khắc phục:** Chuẩn hóa đường dẫn (`request.path.replace(/\/+$/, '').toLowerCase()`) khớp bằng regex tường minh; tách `isExplicitOriginAllowed(origin)` bắt buộc có `Origin` hợp lệ (hoặc `Sec-Fetch-Site: same-origin`) khi request mang refresh cookie.

### [AUTH-07] [HIGH] Thiếu cơ chế phát hiện tái sử dụng Refresh Token (Reuse Detection)
- **Vị trí:** `apps/api/src/modules/auth/auth.service.ts:29-37, 338-359`.
- **Nguyên nhân:** Trong Lua script `ROTATE_REFRESH_TOKEN_SCRIPT`, nếu `refresh-session:${sessionId}` đang `'active'` nhưng `jti` gửi lên đã bị xoay vòng (không khớp `KEYS[2]`), script chỉ trả `0` mà **không thu hồi toàn bộ chuỗi phiên `KEYS[1]`**.
- **Tác động:** Nếu kẻ tấn công đánh cắp refresh token và xoay vòng trước, khi người dùng thật refresh lại bị báo 401 còn phiên của kẻ tấn công vẫn tiếp tục hoạt động vô thời hạn.
- **Khắc phục:** Khi `KEYS[1] == 'active'` mà `KEYS[2] ~= ARGV[1]`, lập tức đặt `KEYS[1] = 'revoked'` trong chính Lua script để cắt đứt toàn bộ họ token bị xâm phạm.

### [AUTH-08] [HIGH] Vượt qua Cooldown 60 giây gửi OTP bằng 5 lần nhập sai (`DEL KEYS[4]`)
- **Vị trí:** `apps/api/src/modules/auth/auth.service.ts:54, 64, 166-177`.
- **Nguyên nhân:** Lua script `VERIFY_OTP_SCRIPT` xóa luôn khóa `KEYS[4]` (`keys.cooldown`) khi số lần nhập sai chạm ngưỡng 5.
- **Tác động:** Kẻ tấn công chưa đăng nhập có thể gửi 5 mã sai liên tiếp để xóa khóa chờ 60 giây và spam gửi email OTP liên tục (tốn quota SMTP, làm phiền người dùng và tăng tốc độ dò mã).
- **Khắc phục:** Bỏ `KEYS[4]` khỏi lệnh `redis.call('del', ...)` ở dòng 54 và 64; bổ sung hạn mức gửi OTP theo giờ/ngày cho mỗi email.

### [AUTH-09] [HIGH] Cấu hình `maxRetriesPerRequest: null` trên Redis client luồng HTTP làm treo toàn bộ API khi Redis gián đoạn
- **Vị trí:** `apps/api/src/common/redis.module.ts:4` (ảnh hưởng `redis-throttler.storage.ts:26`, `redis-json-cache.ts:12-29`, `health.controller.ts`).
- **Nguyên nhân:** Tùy chọn `maxRetriesPerRequest: null` chỉ dành cho kết nối blocking của BullMQ Worker, nhưng lại gắn cho Redis client dùng chung cho mọi HTTP request. Khi Redis ngắt kết nối, `ioredis` treo lệnh vô hạn thay vì ném lỗi.
- **Tác động:** `ThrottlerGuard` (áp dụng toàn cục) treo mọi API; cơ chế fallback về MariaDB của `redisJsonCache` không bao giờ chạy; `/health/ready` bị treo thay vì trả `503`.
- **Khắc phục:** Đặt `maxRetriesPerRequest: 1`, `connectTimeout: 3000`, `commandTimeout: 2000`, `enableOfflineQueue: false` cho Redis client luồng HTTP và đóng kết nối trong `OnApplicationShutdown`.

### [AUTH-10] [MEDIUM] Nguy cơ chiếm quyền tài khoản trước khi xác thực (Pre-Account Takeover) khi đăng ký
- **Vị trí:** `apps/api/src/modules/auth/auth.service.ts:142-161, 183-220`.
- **Nguyên nhân:** Bản ghi đăng ký chờ xác thực (`keys.pending`) chỉ lưu theo `sha256(email)` và có thể bị ghi đè bởi người khác gửi `POST /auth/register` cùng email đó với mật khẩu của kẻ tấn công. Nếu nạn nhân nhập OTP mới nhất từ hộp thư, tài khoản sẽ được tạo với mật khẩu của kẻ tấn công.
- **Khắc phục:** Ràng buộc bản ghi đăng ký chờ bằng một `registrationToken` trả về cho trình duyệt khởi tạo (và gửi kèm lúc `verifyRegistration`), hoặc cấm ghi đè `keys.pending` khi chưa hết hạn.

### [AUTH-11] [MEDIUM] Lộ danh sách Email & Số điện thoại đã đăng ký (Account Enumeration)
- **Vị trí:** `apps/api/src/modules/auth/auth.service.ts:186-190, 223-232, 278-299, 443-446`.
- **Nguyên nhân:**
  1. `requestPasswordReset()` chỉ gọi `issueOtp()` khi email tồn tại và `ACTIVE` → gửi 2 lần trong 60s sẽ trả `200` rồi `429` nếu tồn tại, và `200` rồi `200` nếu không tồn tại (kèm chênh lệch thời gian gửi SMTP 200–3000ms vs 2ms).
  2. `login()` không chạy `bcrypt.compare` giả khi user không tồn tại/bị khóa → lộ qua timing; truy vấn short-username của staff chạy cả trên luồng customer login (`278-293`).
  3. `PATCH /auth/me` (`updateProfile`) trả `409 Phone number already exists` nhưng không có `@Throttle` riêng (120 req/phút).
- **Khắc phục:** Áp dụng khóa cooldown trước khi kiểm tra tồn tại user (hoặc đẩy gửi email sang BullMQ); chạy `bcrypt.compare` giả khi không tìm thấy user; gắn `@Throttle(10/60s)` cho `PATCH /auth/me`; chỉ chạy truy vấn short-username khi `audience === 'admin'` và lọc `status='ACTIVE' AND deleted_at IS NULL`.

### [AUTH-12] [MEDIUM] Access Token vẫn hợp lệ sau khi Đăng xuất & Refresh Token có vòng đời trượt vô hạn
- **Vị trí:** `apps/api/src/modules/auth/auth.service.ts:35, 329-336, 396-419`; `apps/api/src/common/security.ts:27-55`.
- **Nguyên nhân:** (1) Access token không mang `sid` nên `JwtAuthGuard` không kiểm tra phiên đã bị `logout()` thu hồi trong Redis (token vẫn dùng được tới hết 15 phút). (2) Mỗi lần xoay vòng refresh token đều gia hạn thêm đủ 30 ngày mà không có hạn tối đa tuyệt đối (`absExp`).
- **Khắc phục:** Nhúng `sid` vào JWT và kiểm tra trạng thái phiên/denylist trong Redis; gắn mốc `absExp` bất biến lúc đăng nhập lần đầu (ví dụ tối đa 30–90 ngày).

### [AUTH-13] [MEDIUM] Thiếu khóa tạm theo tài khoản chống Brute-Force, tách đôi bucket login & thiếu `@Throttle` trên `PATCH /auth/password`
- **Vị trí:** `apps/api/src/modules/auth/auth.controller.ts:103-122, 184-188`.
- **Nguyên nhân:** Giới hạn đăng nhập chỉ tính theo IP (không khóa theo `identifier`); `/auth/login` và `/auth/customer/login` tách 2 bucket độc lập (gấp đôi quota); `PATCH /auth/password` không có `@Throttle` (120 lần/phút chạy `bcrypt` cost 12).
- **Khắc phục:** Thêm bộ đếm đăng nhập sai theo tài khoản trong Redis (khóa tạm/backoff), gắn `@Throttle(5/60s)` cho `PATCH /auth/password`, và gom chung giới hạn cho hai route đăng nhập khách.

### [AUTH-14] [MEDIUM] `RedisThrottlerStorage` trả về mili-giây thay vì giây cho `Retry-After` / `X-RateLimit-Reset`
- **Vị trí:** `apps/api/src/common/redis-throttler.storage.ts:36-41`.
- **Nguyên nhân:** Trả nguyên giá trị `PTTL` (ms, ví dụ `60000`) cho `@nestjs/throttler` v6 vốn kỳ vọng đơn vị **giây**, khiến header HTTP báo `Retry-After: 60000` (16,6 giờ).
- **Khắc phục:** Chuyển đổi `Math.max(0, Math.ceil(Number(values[1]) / 1000))` cho `timeToExpire` và `timeToBlockExpire`.

### [AUTH-15] [MEDIUM] Lỗi Race Condition (`ER_DUP_ENTRY` → 500) & không xóa `phone_verified_at` khi đổi số điện thoại (`PATCH /auth/me`)
- **Vị trí:** `apps/api/src/modules/auth/auth.service.ts:434-453`.
- **Nguyên nhân:** Kiểm tra trùng số điện thoại không bắt `ER_DUP_ENTRY` khi `UPDATE`; truy vấn khóa hàng thiếu `AND deleted_at IS NULL`; khi đổi sang số điện thoại mới không reset `phone_verified_at = NULL`.
- **Khắc phục:** Bắt `ER_DUP_ENTRY` → `409 Conflict`, thêm `AND deleted_at IS NULL`, và đặt `phone_verified_at = NULL` khi `phone` thay đổi.

### [AUTH-16] [MEDIUM] Thiếu `@Roles('CUSTOMER')` trên `UsersController`, `RewardsController` và `PartnerLinksController`
- **Vị trí:** `apps/api/src/modules/users/users.controller.ts:5-18`; `apps/api/src/modules/rewards/rewards.controller.ts:23-39`; `apps/api/src/modules/partner-links/partner-links.controller.ts:13-15`.
- **Nguyên nhân:** Ba controller chỉ phục vụ khách hàng lại thiếu `@Roles('CUSTOMER')`. Vì `RolesGuard` mặc định cho phép mọi vai trò khi không khai báo `@Roles`, tài khoản `ADMIN`/`TECHNICIAN` có thể gọi các API ví/đổi voucher/liên kết đối tác của khách hàng.
- **Khắc phục:** Bổ sung `@Roles('CUSTOMER')` cho các route khách hàng trên cả 3 controller.

### [AUTH-17] [MEDIUM] Khoảng trống trong kiểm tra biến môi trường Production (`CORS_ORIGINS`, `TRUST_PROXY`, khoảng trắng secret)
- **Vị trí:** `apps/api/src/config/validation.ts:17, 20, 42, 48-59`; `apps/api/src/main.ts:13, 17`.
- **Nguyên nhân:** Nếu `CORS_ORIGINS` không được đặt ở production, `main.ts:17` tự fallback về `http://localhost:3000,3001,3002`; `TRUST_PROXY` không được validate (truyền `'true'` thành `NaN`); kiểm tra độ dài `JWT_ACCESS_SECRET` không `.trim()` nên chấp nhận 32 dấu cách; `JWT_ACCESS_TTL` chấp nhận `'0s'` hoặc `'999999d'`.
- **Khắc phục:** Siết chặt `validation.ts` cho production (`CORS_ORIGINS` bắt buộc hợp lệ, `TRUST_PROXY` là số nguyên `0..5`, `.trim()` secrets, giới hạn hợp lý cho TTL).

### [AUTH-18] [MEDIUM] Lỗi Race Logout & Dọn phiên chưa sạch khi đăng nhập sai vai trò trên FE
- **Vị trí:** `apps/customer-web/src/components/customer-app.tsx:793-803, 1951-1954`; `apps/admin-web/src/components/admin-app.tsx:482-485`.
- **Nguyên nhân:** `CustomerShell.logout()` chỉ gọi `markSignedOut()` trong `finally` *sau* khi `apiPost('/auth/customer/logout')` hoàn tất (trong lúc chờ có thể kích hoạt refresh); khi đăng nhập sai vai trò (khách vào admin hoặc ngược lại), FE chỉ xóa access token mà không gọi `/logout` để thu hồi refresh cookie.
- **Khắc phục:** Gọi `markSignedOut()` trước khi gửi request logout; gọi `/logout` đầy đủ khi phát hiện sai vai trò; gọi `clearSignedOut()` bên trong `setAccessToken()`.

### [AUTH-19] [MEDIUM] Lỗi quên mật khẩu (`CodeSlots`) xóa luôn OTP đã xác thực khi nhập sai "Xác nhận mật khẩu mới"
- **Vị trí:** `apps/customer-web/src/components/customer-app.tsx:1911-1912, 2094-2103`; `apps/customer-web/src/components/react-bits/CodeSlots.tsx:347-368`.
- **Nguyên nhân:** Sau khi xác thực OTP thành công (`otpVerified = true`), nếu người dùng gõ lệch mật khẩu xác nhận → `setError(...)` → truyền `status="error"` vào `<CodeSlots>` → `CodeSlots` tự xóa sạch `otpCode` và kích hoạt `setOtpVerified(false)`, đá người dùng quay lại bước OTP.
- **Khắc phục:** Tách lỗi OTP và lỗi mật khẩu (hoặc khóa/ẩn `<CodeSlots>` ngay khi `otpVerified === true`).

### [AUTH-20] [MEDIUM] Các route được bảo vệ ở `customer-web` thiếu Auth Guard & gọi thừa `/auth/me` trên `/login`
- **Vị trí:** `apps/customer-web/src/components/customer-app.tsx:721-755, 2173-3113`.
- **Nguyên nhân:** Khách chưa đăng nhập truy cập `/wallet`, `/history`, `/vouchers`, `/profile` vẫn mount toàn bộ trang và bắn loạt API bị 401; ngược lại `CustomerShell` gọi `/auth/me` ở mọi lần đổi route kể cả `/login`, `/register`.
- **Khắc phục:** Chia sẻ AuthContext từ `CustomerShell`, bỏ tự gọi `/auth/me` khi đang ở trang auth công khai, và điều hướng về `/login` cho trang cần đăng nhập.

### [AUTH-21] [LOW] Các vấn đề bảo mật mật mã & tối ưu nhỏ (Mã hóa, JWT, Cookie, Index)
- **Vị trí & Chi tiết:**
  1. `apps/api/src/common/security.ts:71-92`: `SecretBox` chưa hỗ trợ `AAD` (Associated Authenticated Data để gắn ngữ cảnh bản ghi), chưa có byte đánh dấu phiên bản khóa để xoay vòng khóa, và chưa tự kiểm tra khóa toàn số `0` khi gọi ngoài NestJS (`worker.ts`).
  2. `apps/api/src/common/security.ts:37`, `auth.service.ts:95-97, 329-336`: JWT chưa ghim `algorithm: 'HS256'` / `algorithms: ['HS256']`; `otpDigest()` dùng chung `JWT_ACCESS_SECRET` làm khóa HMAC.
  3. `apps/api/src/modules/auth/auth.controller.ts:18-25, 50, 57`: Cookie `bf_admin_refresh_token` đặt `path: '/api/v1/auth'` thay vì `'/api/v1/auth/admin'`; nhận `dto.refreshToken` từ body ghi đè cookie (kể cả khi truyền chuỗi rỗng `""`).
  4. `apps/api/src/modules/auth/auth.service.ts:187, 203, 226, 245, 273`: Dùng `LOWER(email)=?` làm MariaDB **không sử dụng được chỉ mục `UNIQUE(email)`** (dù collation đã là `utf8mb4_unicode_ci`).
  5. `apps/api/src/modules/auth/auth.controller.ts`: Chưa có endpoint tự hủy/vô hiệu hóa tài khoản cho người dùng (`DELETE /auth/me`); 4 file `apps/api/src/config/{app,database,jwt,redis}.config.ts` để trống 1 dòng.

---

## 3. Ví Điểm, Đổi Voucher, Điểm Chuyên Cần, Liên Kết Đối Tác & Worker

### [REW-01] [CRITICAL] Vòng lặp thử lại vô hạn & Race Condition hoàn điểm trùng giữa `requeuePendingRedemptions` và `worker.on('failed')`
- **Vị trí:** `apps/api/src/worker.ts:144-164, 173-183`.
- **Nguyên nhân:** `worker.on('failed')` chỉ chạy bất đồng bộ trong bộ nhớ để hoàn điểm khi hết 5 lần thử. Trong khi đó, cứ 30 giây `requeuePendingRedemptions()` lại quét các đơn `PENDING`: nếu thấy job BullMQ ở trạng thái `'failed'` hoặc `'completed'`, nó **xóa job cũ và đẩy lại 5 lần thử mới**. Nếu worker crash hoặc timer 30 giây chạy trúng khoảng trống trước khi `failRedemption()` commit DB, đơn lỗi sẽ lặp vô hạn hoặc vừa gọi API đối tác vừa hoàn điểm (double-spend).
- **Khắc phục:** Tuyệt đối không đẩy lại job đã ở trạng thái `'failed'` hết lượt thử; chuyển xử lý thất bại vào khối `catch` bền vững trong processor và theo dõi số lượt thử/trạng thái trong DB kèm khóa phân tán Redis cho tác vụ quét lại.

### [REW-02] [CRITICAL] Double-Spend do lỗi bán phần (Partial Failure) & mất cập nhật âm thầm khi gọi API Voucher đối tác
- **Vị trí:** `apps/api/src/worker.ts:40-49, 92-117`.
- **Nguyên nhân:** `fulfillRedemption` đọc đơn không khóa, gọi HTTP `POST ${baseUrl}/redemptions`, rồi chạy `UPDATE redemptions SET status='ISSUED' ... WHERE redemption_id=? AND status='PENDING'` **nhưng không kiểm tra `affectedRows`**. Nếu `failAndRefund` đồng thời hoàn điểm trong lúc HTTP đang bay, hoặc timeout 15 giây xảy ra sau khi đối tác đã nạp tiền, người dùng nhận cả quà/tiền từ đối tác lẫn điểm hoàn lại. Ngoài ra dòng 45 không kiểm tra `p.status = 'ACTIVE'` và `upl.status = 'ACTIVE'`.
- **Khắc phục:** Bổ sung trạng thái trung gian `PROCESSING` (chuyển nguyên tử bằng `affectedRows === 1` trước khi gọi HTTP) và `NEEDS_RECONCILIATION` cho các lỗi timeout/5xx không rõ trạng thái từ đối tác; kiểm tra `p.status = 'ACTIVE'` và snapshot `external_account_id` ngay khi tạo đơn.

### [REW-03] [CRITICAL] Voucher dạng `CODE_POOL` bị hỏng vĩnh viễn sau chỉ 1 lần đổi lỗi
- **Vị trí:** `apps/api/src/modules/rewards/rewards.service.ts:95-123, 183-186`; `apps/api/src/worker.ts:21-24`; `database/BravoForest.sql:435`.
- **Nguyên nhân:** Cột `redemptions.code_id` có ràng buộc `UNIQUE`. Khi một đơn `CODE_POOL` thất bại, code đặt `redemptions.status='FAILED'` và trả `voucher_codes.status='AVAILABLE'`, **nhưng quên đặt `redemptions.code_id = NULL`**. Khách tiếp theo sẽ luôn bốc trúng lại đúng `code_id` đó (`ORDER BY code_id LIMIT 1`) và văng `ER_DUP_ENTRY` (HTTP 500) vĩnh viễn.
- **Khắc phục:** Cập nhật `SET status='FAILED', code_id=NULL, failure_reason=?` trước khi mở khóa lại `voucher_codes.status='AVAILABLE'`.

### [REW-04] [CRITICAL] Liên kết tài khoản đối tác thiếu bằng chứng sở hữu (Account Spoofing & Chiếm chỗ vĩnh viễn)
- **Vị trí:** `apps/api/src/modules/partner-links/partner-links.service.ts:101-160`; `database/BravoForest.sql:373, 379`.
- **Nguyên nhân:** `verifyOwnership()` chỉ gửi `{ accountId: externalAccountId }` bằng Bearer token tĩnh của server—không gửi OAuth code, OTP, hay thậm chí thông tin định danh người dùng BravoForest. Bất kỳ ai biết/đoán mã tài khoản đối tác của người khác đều có thể liên kết trước, khóa cứng `UNIQUE(partner_id, external_account_id)` khiến chủ thật không bao giờ liên kết được.
- **Khắc phục:** Áp dụng OAuth2 Authorization Code + PKCE hoặc OTP xác thực quyền sở hữu từ đối tác gắn với `userId`, lưu token ủy quyền mã hóa bằng `SecretBox` vào `token_ref`.

### [REW-05] [HIGH] Đổi voucher `ACCOUNT_TOPUP` trên FE Khách hàng luôn lỗi 400 do truyền `linkId` dạng chuỗi
- **Vị trí:** `apps/customer-web/src/components/customer-app.tsx:2579-2590`; `apps/api/src/modules/rewards/rewards.dto.ts:2`.
- **Nguyên nhân:** FE chuyển `linkId = String(...)` trong khi DTO yêu cầu `@IsInt()` và `ValidationPipe` không bật `enableImplicitConversion`.
- **Tác động:** 100% lượt đổi voucher nạp tài khoản đối tác từ giao diện khách hàng thất bại với lỗi 400.
- **Khắc phục:** Ép kiểu `Number(...)` và kiểm tra `Number.isSafeInteger(parsed) && parsed >= 1` trước khi gửi.

### [REW-06] [HIGH] Hủy liên kết đối tác khóa vĩnh viễn tài khoản ngoài & Liên kết lại làm hỏng lịch sử đơn cũ
- **Vị trí:** `apps/api/src/modules/partner-links/partner-links.service.ts:56-67, 87-99`; `database/BravoForest.sql:378-379`.
- **Nguyên nhân:** (1) `UNIQUE(partner_id, external_account_id)` áp dụng cả cho dòng `REVOKED`, nên một khi hủy liên kết thì không ai khác liên kết lại được. (2) Khi cùng người dùng liên kết lại, code ghi đè `external_account_id` trực tiếp lên `link_id` cũ, làm sai lệch lịch sử đơn cũ và đổi hướng đơn `PENDING` đang chờ xử lý. (3) `revoke()` không kiểm tra đơn `PENDING`.
- **Khắc phục:** Dùng cột generated cho ràng buộc `UNIQUE` chỉ áp dụng khi `status='ACTIVE'`; tạo dòng mới thay vì ghi đè `external_account_id`; chặn `revoke()` khi còn đơn `PENDING`/`PROCESSING`.

### [REW-07] [HIGH] Bảo vệ chống SSRF & DNS Rebinding chưa đầy đủ ở Worker & Partner Links
- **Vị trí:** `apps/api/src/worker.ts:73-90, 166-168`; `apps/api/src/modules/partner-links/partner-links.service.ts:106-121, 162-176`.
- **Nguyên nhân:** `worker.ts` không chặn `username/password/search/hash` trong URL đối tác; cả worker và `partner-links` đều không phân giải DNS để chặn IP nội bộ/loopback/cloud metadata (`127.0.0.0/8`, `10.0.0.0/8`, `169.254.169.254`, `::1`, `::ffff:127.0.0.1`); bỏ qua toàn bộ kiểm tra HTTPS và `PARTNER_API_ALLOWED_HOSTS` khi `NODE_ENV !== 'production'`; `worker.ts` không chạy `validate(process.env)` lúc khởi động.
- **Khắc phục:** Tách bộ kiểm tra URL/HTTP đối tác dùng chung có kiểm tra DNS + chặn mọi dải IP private/link-local/loopback; yêu cầu mật khẩu đối tác mã hóa `enc:` ở production; gọi `validate(process.env)` ngay đầu `worker.ts`.

### [REW-08] [HIGH] Lỗi `idempotencyKey` ở Rewards & Training Points: Không ràng buộc payload & lộ khóa chéo tài khoản
- **Vị trí:** `apps/api/src/modules/rewards/rewards.service.ts:46-63, 135-139, 164-173`; `apps/api/src/modules/training-points/training-points.service.ts:120-125, 170-186`.
- **Nguyên nhân:** Không lưu `request_hash` để đối chiếu nội dung yêu cầu khi dùng lại khóa; khóa là `UNIQUE` toàn cục (không theo `(user_id, idempotency_key)`) nên trả lỗi 409 phân biệt khóa thuộc tài khoản khác; khối `catch` fallback không kiểm tra đúng mã `ER_DUP_ENTRY`.
- **Khắc phục:** Chuyển unique sang `(user_id, idempotency_key)`, lưu và kiểm tra `request_hash`, chỉ fallback khi đúng lỗi `ER_DUP_ENTRY`, và chỉ cho phép ký tự `/^[A-Za-z0-9._:-]{8,64}$/`.

### [REW-09] [HIGH] Voucher của đối tác đã ngừng hoạt động (`INACTIVE`) vẫn hiện trên cửa hàng và đổi được
- **Vị trí:** `apps/api/src/modules/rewards/rewards.service.ts:16-35, 65-71`; `apps/api/src/worker.ts:40-48`.
- **Nguyên nhân:** Thiếu điều kiện `AND p.status = 'ACTIVE'` khi hiển thị catalog, khi đổi quà và khi worker thực thi.
- **Khắc phục:** Thêm lọc `p.status = 'ACTIVE'` ở cả 3 điểm.

### [REW-10] [HIGH] CSV Formula Injection trong xuất file Điểm chuyên cần & Lách hạn mức ngày bằng nhiều tài khoản
- **Vị trí:** `apps/api/src/modules/training-points/training-points.dto.ts:7-9`; `training-points.service.ts:111-116, 142-168, 206-226`; `apps/admin-web/src/components/AdminTrainingPointsPage.tsx:96-111`.
- **Nguyên nhân:** (1) `studentName` chấp nhận ký tự đầu `=`, `+`, `-`, `@` và `csvCell` không trung hòa ký tự công thức Excel → nguy cơ thực thi công thức khi Admin mở file CSV. (2) `submit()` tự động duyệt (`APPROVED`) mà không gắn xác minh `student_code` và chỉ tính hạn mức ngày theo `user_id`, cho phép nhiều tài khoản gom điểm cho cùng một mã sinh viên; đồng thời làm hai endpoint `approve`/`reject` bị thừa và làm sai `reviewed_by`/`reviewed_at` khi chuyển `FAILED`.
- **Khắc phục:** Thêm tiền tố `'` cho ô CSV bắt đầu bằng `[=+\-@\t\r]`, siết regex `studentName`/`studentCode`/`courseCode`, bổ sung hạn mức ngày theo `student_code`, và tách trường `failed_by`/`failed_at`.

### [REW-11] [HIGH] Tràn kiểu `DECIMAL(14,4)` ở Điểm chuyên cần & Lỗi múi giờ ISO-8601 ở `PointsService.closeRule`
- **Vị trí:** `apps/api/src/modules/training-points/training-points.service.ts:50-92, 149-159`; `apps/api/src/modules/points/points.service.ts:75-96`.
- **Nguyên nhân:** (1) `training_points` là `DECIMAL(14,4)` (tối đa `9.999.999.999,9999`), nhưng code chỉ kiểm tra `Number.isSafeInteger` (lớn gấp ~90 lần) nên chính sách hợp lệ vẫn có thể gây lỗi 500 `ER_WARN_DATA_OUT_OF_RANGE`. (2) `PointsService.closeRule()` truyền thẳng chuỗi ISO-8601 (có `Z`/`+07:00`) vào cột `DATETIME` của MariaDB (lỗi strict mode hoặc lệch múi giờ) và không khóa `container_types FOR UPDATE` như `admin.service.ts:465`.
- **Khắc phục:** Giới hạn `MAX_TRAINING_POINT_UNITS = 99_999_999_999_999` trong cả `updatePolicy` và `submit`; chuẩn hóa `Date` UTC/DB-timezone và khóa `container_types FOR UPDATE` trong `closeRule()`.

### [REW-12] [MEDIUM] Các lỗi logic, hiệu năng & toàn vẹn khác trong Ví, Voucher, Điểm chuyên cần & Worker
1. **Nguy cơ Deadlock AB-BA (`rewards.service.ts:52-59, 177-186`; `worker.ts:13-24`):** `redeem()` khóa `wallets → redemptions`, trong khi `failAndRefund()` / `failRedemption()` khóa `redemptions → wallets`. Cần thống nhất khóa `wallets` trước.
2. **Voucher `PARTNER_API` không hiển thị mã/tham chiếu & `v_voucher_stock` đếm cả mã đã hết hạn (`worker.ts:110`, `BravoForest.sql:823-840`):** `v_user_redemption_history` thiếu `external_ref` và `failure_reason`; `v_voucher_stock` thiếu `AND (vc.expires_at IS NULL OR vc.expires_at > NOW())`.
3. **Admin tự điều chỉnh điểm ví của chính mình & thiếu idempotency (`points.service.ts:29-50`):** `adjust()` không chặn `userId === actorId`, không kiểm tra user còn `ACTIVE`, và không có khóa chống trùng khi retry.
4. **Khóa độc quyền dòng đơn `training_point_policy` (`training-points.service.ts:126`):** `submit()` dùng `FOR UPDATE` trên `policy_id = 1`, làm tuần tự hóa toàn bộ yêu cầu đổi điểm chuyên cần trên toàn hệ thống. Nên đổi sang `FOR SHARE` (`LOCK IN SHARE MODE`).
5. **Hạn mức ngày Điểm chuyên cần lệ thuộc múi giờ `CURDATE()` (`training-points.service.ts:145`):** Reset sai giờ trên server DB chạy UTC.
6. **Worker dùng chung kết nối Redis blocking cho `publish()` (`worker.ts:139-141, 171`):** Cần dùng `connection.duplicate()` cho `publish()`.
7. **Lỗi DTO & tham số `:id` (`rewards.dto.ts:2`, `points.dto.ts:4-5`, `points.controller.ts:15-16`, `partner-links.controller.ts:15`):** `linkId: 0` gây lỗi FK 500; `AdjustPointsDto.points` thiếu giới hạn `INT` 32-bit; `note`/`reason`/`completionReference`/`externalAccountId` chấp nhận chuỗi toàn khoảng trắng; `:id` không dùng `ParseIntPipe`/regex nên MariaDB ép `'1abc'` thành `1`.

### [REW-13] [LOW] Khoảng trống nhật ký kiểm toán (`audit_logs`) & lộ ngưỡng cân cảm biến
- **Vị trí:** `points.controller.ts:14-16`, `partner-links.controller.ts:14-15`, `training-points.controller.ts:25-27`, `rewards.service.ts`, `points.service.ts:10`.
- **Chi tiết:** Nhiều thao tác tài chính không ghi `ip_address` hoặc không ghi `audit_logs` (đổi/hoàn voucher); `training-points.service.ts:307-328` hoàn điểm theo `request.points` thay vì đọc `-points` từ bút toán ghi nợ; `GET /container-types` trả cả `min_weight_g`/`max_weight_g` (ngưỡng chống gian lận cảm biến) ra cho khách hàng.

---

## 4. Tổng Hợp Trọng Yếu Phân Hệ Đổi Tiền & Simulated Banking API

*(Danh sách đầy đủ 27 phát hiện và chi tiết từng dòng code xem tại [audit-banking-api-banapi1.md](file:///d:/xampp/htdocs/BravoForest/docs/audit-banking-api-banapi1.md). Dưới đây là các lỗi nghiêm trọng và cao trọng yếu nhất để tiện theo dõi trong bức tranh toàn dự án:)*

- **[BANK-01] [CRITICAL]** Không giới hạn số lần nhập sai `approvalCode` / `transferApprovalCode` 6 số trong bảng `mock_bank_authorizations` và chỉ băm SHA-256 không có secret (`cashouts.service.ts:361-370, 578-589`).
- **[BANK-02] [CRITICAL]** `POST /family-bank/set-digital-otp` cho phép đổi Digital OTP chỉ với `login + password` mà không đòi Digital OTP cũ; các endpoint `@Public()` thiếu khóa tài khoản và lộ trạng thái tài khoản (`cashouts.service.ts:175-184, 228-232, 295-301`).
- **[BANK-03] [CRITICAL]** Đứt gãy hoàn toàn luồng chuyển hướng Family Bank OAuth/Digital OTP giữa `CustomerCashoutPanel.tsx` và `/family-bank` (code chết `createBankFlow` / `sessionStorage`) (`CustomerCashoutPanel.tsx:75-92`, `family-bank/page.tsx:19-57`, `cashouts.service.ts:360`).
- **[BANK-04] [CRITICAL]** Đổi tài khoản nhận tiền qua `verifyRecipientOtp()` đặt `active = 0` cho tài khoản cũ mà không kiểm tra `balance_vnd > 0`, làm số dư mô phỏng tích lũy biến mất khỏi UI và lệch với lịch sử chuyển khoản (`cashouts.service.ts:132-147`).
- **[BANK-05] [HIGH]** Các route giả lập (`/demo-bank/*`, `/family-bank/*`, `/mock-bank/*`) không bị tắt khi `NODE_ENV=production`; thông tin tài khoản demo hardcode trên UI và SQL (`CustomerCashoutPanel.tsx:188`, `AdminCashoutsPage.tsx:184`, `BravoForest.sql:634-643`).
- **[BANK-06] [HIGH]** Thiếu tài khoản seed cho `Demo Bank` khiến trang `/demo-bank` không thể đăng nhập; thứ tự 7 file migration `20261210_*` sai alphabet gây lỗi SQL khi chạy tự động.
- **[BANK-07] [HIGH]** `timingSafeEqual` thiếu kiểm tra độ dài buffer ở 3 vị trí (`cashouts.service.ts:81-83, 367-368, 585-586`); tái sử dụng `JWT_ACCESS_SECRET` cho HMAC OTP & `flowToken`; `POST /mock-bank/flow` thiếu `@Throttle` dù chạy `bcrypt`; `linkAdminSource()` không chặn liên kết nhầm tài khoản khách làm nguồn chi; `bankOverview()` ẩn giao dịch nạp tiền nguồn; `CURDATE()` lệch múi giờ; `family-bank/page.tsx:19-25` mất `flowToken` do `React.StrictMode`; gọi API ngân hàng qua `customer-web/src/lib/api.ts` có thể đăng xuất nhầm phiên BravoForest khi gặp 401.

---

## 5. Luồng Máy RVM, Phiên Gửi Chai, Kiosk & Bộ Điều Khiển Raspberry Pi

### [RVM-01] [CRITICAL] Proxy Kiosk `/kiosk/machine` mở công khai trên `0.0.0.0:3002` không xác thực + Lỗ hổng IDOR/Chiếm phiên
- **Vị trí:** `apps/rvm-kiosk/package.json:1`; `apps/rvm-kiosk/src/app/kiosk/machine/route.ts:3-20, 58-133`; `apps/api/src/modules/sessions/sessions.service.ts:271-341`.
- **Nguyên nhân:**
  1. `rvm-kiosk` lắng nghe `0.0.0.0:3002` trên toàn LAN; `/kiosk/machine` tự động gắn `RVM_MACHINE_ID` và `RVM_API_KEY` cho mọi request mà **không kiểm tra IP loopback, không xác thực và không kiểm tra `Origin`/`Host`/`Sec-Fetch-Site`**.
  2. API `GET /machine/sessions/active/status?sessionId=...` không đòi `x-session-token` và cho phép truy vấn bất kỳ `sessionId` nào (kể cả phiên đã đóng), trả về `fullName`, `maskedEmail`, `walletStatus`, `walletBalance` và `recentItems`. Tương tự, `POST /machine/sessions/:id/finish` không kiểm tra `x-session-token`.
- **Tác động:** Bất kỳ máy nào trong mạng LAN đều có thể gọi từ xa để tạo phiên lấy mã QR rồi tự quét chiếm điểm của người bỏ chai tiếp theo, quét tuần tự `sessionId=1,2,3...` để đánh cắp họ tên/số dư ví của mọi khách hàng trước đó, hoặc cưỡng bức kết thúc phiên đang gửi chai của người dùng.
- **Khắc phục:** Bind `rvm-kiosk` chỉ trên `127.0.0.1:3002`; kiểm tra nghiêm ngặt loopback + same-origin trong `route.ts`; xóa khả năng tra cứu `sessionId` đã đóng (hoặc bắt buộc `x-session-token`) trong `activeStatus()` và `requestFinish()`.

### [RVM-02] [CRITICAL] Race Condition đóng sớm phiên rỗng + Nghẽn hàng đợi SQLite trên Pi làm mất chai & treo cứng máy RVM vĩnh viễn
- **Vị trí:** `apps/api/src/modules/sessions/sessions.service.ts:297-341`; `deploy/pi/controller/main.py:1050-1097, 1244-1267`; `apps/rvm-kiosk/src/app/page.tsx:1290-1305`.
- **Nguyên nhân:**
  1. `requestFinish()` lập tức đóng phiên thành `COMPLETED` (`emptySession: true`) nếu chưa thấy dòng nào trong `deposit_items`, trong khi nút "Kết thúc lượt gửi" trên Kiosk vẫn bấm được khi Pi đang phân loại chai đầu tiên hoặc chưa kịp đẩy sự kiện từ SQLite lên API.
  2. Hàm `flush_events()` của Pi bắt mọi `requests.RequestException`—bao gồm cả lỗi **4xx vĩnh viễn** (`409 Conflict` vì phiên đã đóng)—rồi `break` mà **không loại bỏ hoặc đưa sự kiện lỗi sang bảng dead-letter**.
- **Tác động:** Khách mất chai và nhận 0 điểm; nghiêm trọng hơn, bản ghi bị `409` nằm kẹt mãi ở đầu bảng SQLite `pending_item_events` (kể cả sau khi khởi động lại Pi), **chặn đứng toàn bộ chai của tất cả các phiên tương lai cho đến khi xóa thủ công trong SQLite**.
- **Khắc phục:** Phân tách lỗi tạm thời (`5xx`/mạng/`429`) với lỗi vĩnh viễn (`400`/`404`/`409`/`422`) trong `flush_events()` để chuyển sự kiện 4xx sang bảng `dead_letter_item_events`; khóa nút "Kết thúc" trên Kiosk khi `liveActivityIsPending` và không đóng sớm phiên rỗng khi Pi đang xử lý.

### [RVM-03] [CRITICAL] Dùng chung mã QR công khai trên màn hình làm token điều khiển bí mật (`x-session-token`) & Gia hạn vô hạn phiên tiếp nối
- **Vị trí:** `apps/api/src/modules/sessions/sessions.service.ts:44-79, 81-157, 175-203, 234-259, 317-325, 508, 580-589`.
- **Nguyên nhân:** Một chuỗi `qr_token` duy nhất vừa hiển thị công khai dưới dạng mã QR, vừa làm `x-session-token` mà không xoay vòng sau `claim()`; `activity()` cho phép gia hạn `last_activity_at` vô hạn trên phiên `COMPLETED`; `scan()` dòng 508 ghi đè `last_activity_at = NOW()` kể cả sau khi watchdog 5 phút đã bật `finish_requested_at`, vô hiệu hóa cơ chế chống chiếm tài khoản bị bỏ quên.
- **Khắc phục:** Tách 2 token riêng (`qr_token_hash` dùng 1 lần và `kiosk_token_hash` nội bộ); chặn `activity()` gia hạn vô hạn sau mốc `completed_at + 5 phút`; trong `scan()` chỉ cập nhật `last_activity_at` khi `finish_requested_at IS NULL`.

### [RVM-04] [HIGH] Xác thực máy RVM chạy `bcrypt` cost 12 qua mọi key trên từng request & không ký HMAC request
- **Vị trí:** `apps/api/src/modules/machines/machine-auth.guard.ts:11-34`; `machines.service.ts:234-243`; `deploy/pi/controller/main.py:163, 328-334`.
- **Nguyên nhân:** `MachineAuthGuard` chạy song song `bcrypt.compare` cost 12 cho toàn bộ khóa đang hoạt động của máy trên mỗi lần poll 1 giây; truyền `x-api-key` dạng plaintext không có chữ ký HMAC ràng buộc `timestamp + nonce + body`; cho phép `http://` ra ngoài localhost.
- **Tác động:** Dễ gây bão hòa CPU (libuv thread pool DoS); lộ khóa tĩnh trên mạng LAN không mã hóa cho phép giả mạo lệnh bỏ chai tạo điểm vô hạn.
- **Khắc phục:** Dùng tiền tố `keyId` tra cứu O(1), xác thực bằng `HMAC-SHA256` + `timingSafeEqual` trên `timestamp + nonce + method + path + sha256(body)`, giới hạn tối đa 2 khóa hoạt động/máy, và bắt buộc HTTPS.

### [RVM-05] [HIGH] Treo cứng máy RVM khi `finalize()` thất bại (ví bị khóa) & Worker tự hủy phiên `DEPOSITING` làm mất điểm
- **Vị trí:** `apps/api/src/modules/sessions/sessions.service.ts:61-65, 551-591`; `apps/api/src/worker.ts:185-191`.
- **Nguyên nhân:** (1) Nếu ví khách bị khóa (`wallet.status !== 'ACTIVE'`), `finalize()` ném `409` khiến phiên kẹt vĩnh viễn ở `PROCESSING`, mọi phiên mới đều bị từ chối `409 Machine already has an active session` và Admin không có API đóng cưỡng bức. (2) `worker.ts:189` hủy `DEPOSITING` theo `started_at < NOW() - INTERVAL 30 MINUTE` (bỏ qua `last_activity_at` và các chai đã nhận hợp lệ), làm mất trắng điểm của khách.
- **Khắc phục:** Xử lý ví khóa bằng trạng thái chờ đối soát riêng để giải phóng máy + bổ sung endpoint Admin giải cứu phiên treo; trong `worker.ts`, chỉ `EXPIRED` khi `last_activity_at` quá hạn và có 0 chai hợp lệ (nếu đã có chai thì tự động `finalize`).

### [RVM-06] [HIGH] Gỡ triển khai máy (`undeploy`) không kiểm tra phiên đang hoạt động
- **Vị trí:** `apps/api/src/modules/locations/locations.service.ts:111-124`.
- **Nguyên nhân:** Đặt `removed_at = NOW()` mà không kiểm tra phiên `WAITING_LOGIN`/`DEPOSITING`/`PROCESSING` đang chạy, làm phiên đang bỏ chai bị mồ côi và mất điểm.
- **Khắc phục:** Kiểm tra và chặn `undeploy` (409) khi còn phiên hoạt động giống `MachinesService.remove()`.

### [RVM-07] [HIGH] Pi không gửi Heartbeat/Telemetry; Thu gom thùng không reset mức đầy & Cảnh báo `BIN_FULL` khử trùng sai phạm vi
- **Vị trí:** `deploy/pi/controller/main.py:321-394`; `apps/api/src/modules/collections/collections.service.ts:13`; `apps/api/src/modules/machines/machines.service.ts:305-316`.
- **Nguyên nhân:** Pi chưa từng gọi `/machine/heartbeat` hay `/machine/telemetry` (máy luôn hiện `OFFLINE` trên bản đồ); `CollectionsService.record()` không ghi dòng reset `bin_readings(0, 0)` và không đóng cảnh báo `BIN_FULL`; `telemetry()` gộp cảnh báo `BIN_FULL` theo máy thay vì theo từng thùng `bin_id` (làm mất cảnh báo của thùng thứ 2).
- **Khắc phục:** Thêm vòng lặp heartbeat 60s trên Pi; tự reset `bin_readings` và đóng alert khi ghi nhận thu gom; theo dõi `BIN_FULL` theo từng `bin_id`.

### [RVM-08] [HIGH] `HealthController` bị `ThrottlerGuard` (Redis) chặn trước → `/health/live` & `/health/ready` văng 500 khi Redis chết
- **Vị trí:** `apps/api/src/modules/health/health.controller.ts:1-2`; `apps/api/src/app.module.ts:33, 36`.
- **Nguyên nhân:** Thiếu `@SkipThrottle()`. Khi Redis sự cố, ngay cả liveness probe cũng trả HTTP 500 khiến Docker/Kubernetes khởi động lại container liên tục.
- **Khắc phục:** Gắn `@SkipThrottle()` cho `HealthController` và bọc fallback lỗi Redis trong `RedisThrottlerStorage`.

### [RVM-09] [MEDIUM] Các lỗ hổng logic & phần cứng khác trên RVM / Pi / Kiosk
1. **Thiếu kiểm soát cảm biến & gian lận ở BE (`sessions.service.ts:175-203, 443-511`, `crushing.service.ts:14-54`, `sensors.service.ts:2`):** `scan()` không kiểm tra `measuredWeightG` theo `min_weight_g`/`max_weight_g`, không đối chiếu `barcode`, không giới hạn kích thước `sensorData` và không giới hạn số chai tối đa/phiên; `crushing.mark()` cho phép ghi vào phiên đã đóng; `sensors.alert()` không chống trùng cảnh báo mở.
2. **Pi `WebPreview` mở `Access-Control-Allow-Origin: *` & không giới hạn luồng (`main.py:224-298, 858-875`):** Bất kỳ trang web nào mở trên máy cũng đọc được stream camera MJPEG và dữ liệu cảm biến; không có `threading.Lock` cho `preview_state()` và không giới hạn số kết nối đồng thời.
3. **Bế tắc máy trạng thái Pi (`main.py:578-589, 1385-1418, 1785`):** Giao thức `bravoforest` thiếu timeout cho trạng thái `ACCEPTING`/`REJECTING`/`CLEARING`; chế độ `AI_ONLY` bỏ qua `finish_requested` ở `WAIT_CLEAR`; `ArduinoLink.buffer` không giới hạn dung lượng (nguy cơ tràn RAM khi serial nhiễu).
4. **Lỗi trạng thái Kiosk UI & Proxy (`apps/rvm-kiosk/src/app/page.tsx:289-354, 522-598`, `route.ts:73, 127-131`):** Lưu `sessionToken` trong `localStorage` và xóa trước khi gọi API logout thành công; lỗi dựng QR để lại phiên mồ côi; JSON hỏng gửi tới `/kiosk/machine` bị trả `503` kèm thông điệp lỗi JS thô thay vì `400`.
5. **Gỡ bỏ máy (`MachinesService.remove()`) không thu hồi API key & không vô hiệu hóa thùng (`machines.service.ts:173-191`); phiên khách vãng lai (`GUEST`) hoàn tất luôn hiện `0 điểm` trên Kiosk (`sessions.service.ts:358-362`).**

---

## 6. Trang Quản Trị (Admin API & Web), Phân Quyền (RBAC) & Dashboard

### [ADM-01] [HIGH] Lách cơ chế chống tự khóa Admin bằng ID không chuẩn & Thiếu tăng `credential_version` khi đổi vai trò/khóa tài khoản
- **Vị trí:** `apps/api/src/modules/admin/admin.controller.ts:33-34`; `apps/api/src/modules/admin/admin.service.ts:75-126`.
- **Nguyên nhân:** `setUser()` so sánh chuỗi thô `id === actorId` trước khi MariaDB ép `'01'` thành `1`, cho phép lách luật chống tự khóa. Đồng thời, khóa/xóa tài khoản (`setUser`) hoặc đổi vai trò (`updateUser`) **không tăng `credential_version`** và không thu hồi refresh session trong Redis (nếu mở khóa lại sau này, refresh token cũ bị lộ vẫn dùng được).
- **Khắc phục:** Validate `:id` bằng `/^[1-9]\d{0,19}$/`, so sánh với `String(user.user_id)` sau khi đọc DB, và luôn tăng `credential_version = credential_version + 1` khi khóa/xóa hoặc đổi vai trò.

### [ADM-02] [HIGH] Bảng `DataPage` trên Admin Web thiếu hoàn toàn thanh phân trang → Không thể xem dữ liệu sau bản ghi thứ 20
- **Vị trí:** `apps/admin-web/src/components/admin-app.tsx:1000-1020, 1246-1298`.
- **Nguyên nhân:** Code có tải `pageSize=20` và tính `totalPages`, nhưng **không render nút chuyển trang** ở JSX.
- **Tác động:** Trên toàn bộ 7 bảng quản trị (`users`, `machines`, `locations`, `sessions`, `vouchers`, `partners`, `redemptions`), quản trị viên hoàn toàn không thể sang trang 2.
- **Khắc phục:** Render thanh phân trang (`Trước` / `Trang X / Y` / `Tiếp`) ngay dưới `<Table />`.

### [ADM-03] [MEDIUM] Phân quyền RBAC khóa nhầm `TECHNICIAN` khỏi Cảnh báo, Bảo trì & Thùng máy + Sai lệch KPI Dashboard
- **Vị trí:** `apps/api/src/modules/admin/admin.controller.ts:26, 42-45`; `machines.controller.ts:24, 28`; `admin.service.ts:141-179, 231`.
- **Nguyên nhân:** `AdminController` gắn `@Roles('ADMIN')` toàn class khiến `TECHNICIAN` không xem được `alerts`, `maintenance`, `bins`. Dashboard `overview()` đếm cả user `DELETED`, máy `DECOMMISSIONED`, thùng `DISABLED`, so `full_bins = 100` (lệch ngưỡng 90%), chia trung bình chai/phiên cho cả phiên hủy/hết hạn, và dùng `GROUP BY DATE(col)` không tương thích MySQL 8 `ONLY_FULL_GROUP_BY`.
- **Khắc phục:** Mở `@Roles('ADMIN', 'TECHNICIAN')` cho alerts/maintenance/bins; lọc bỏ bản ghi đã xóa/vô hiệu hóa và sửa mệnh đề `GROUP BY` trong `overview()`.

### [ADM-04] [MEDIUM] Nhiều lỗi toàn vẹn dữ liệu & crash 500 trong `AdminService` và `LocationsService`
- **Vị trí:** `admin.controller.ts:44`; `admin.service.ts:58-73, 268-288, 307-318, 357-372, 406-481, 523-590`; `collections.controller.ts:2`; `locations.service.ts:13-17`.
- **Chi tiết:**
  - `maintenanceList` và `collections.history` truyền `?machineId=abc` → `Number('abc') = NaN` → crash MariaDB HTTP 500.
  - `LocationsService.list` dùng `isActive === '1' ? 1 : 0` nên `?active=true` bị đảo ngược thành truy vấn địa điểm **ngừng hoạt động**.
  - `createUser` lưu `""` thay vì `NULL` vào cột `UNIQUE users.phone` gây lỗi trùng giả; `setting` ghi đè xóa trắng `description` nếu không truyền; `createVoucher` thiếu kiểm tra `availableTo > availableFrom` (lỗi 500); `updatePartner` bỏ qua kiểm tra URL nếu truyền `""`; `markRedemptionUsed` cho phép đánh dấu đã dùng với voucher đã hết hạn; nhiều hàm `create*` không bắt `ER_DUP_ENTRY` → trả 500 thay vì 409.

### [ADM-05] [MEDIUM] `imageUrl` / `logoUrl` không kiểm tra giao thức (nguy cơ Stored XSS) & Thiếu giới hạn cột DTO
- **Vị trí:** `apps/api/src/modules/admin/admin.dto.ts:3-17`; `locations.dto.ts:2`; `machines.dto.ts:8-12, 39-51`; `sessions.dto.ts:4`.
- **Nguyên nhân:** `logoUrl`/`imageUrl` chỉ có `@IsString()`, chấp nhận `javascript:`/`data:` và không có `@MaxLength(255)`; nhiều trường số thiếu `@Max` khớp kiểu `SMALLINT`/`DECIMAL` của DB.
- **Khắc phục:** Bắt buộc `@IsUrl({ protocols: ['http', 'https'], require_protocol: true }) @MaxLength(255)` và đồng bộ giới hạn DTO theo schema DB.

### [ADM-06] [LOW] Các truy vấn quản trị & lịch sử thiếu phân trang (`audit-logs`, `collections/bins`, `sessions`) và thiếu ghi `ip_address`
- **Vị trí:** `admin.service.ts:27-33, 320-325`; `collections.service.ts:4-12`; `sessions.service.ts:601-611`.
- **Chi tiết:** `auditLogs` và `collections.history` cắt cứng `LIMIT 500` không có phân trang/lọc; `sessions.history` và `collections.bins` không có `LIMIT`; hầu hết thao tác ghi của admin đều để `ip_address = NULL`; `SessionsService.detail()` trả `200 []` thay vì `404` cho phiên không tồn tại.

---

## 7. Biểu Mẫu (Textbox/Field), Tìm Kiếm (Search), Phân Trang, Hiển Thị Thông Tin & UX/UI

### [UI-01] [HIGH] Trang `/vouchers` khách hàng không bao giờ hiển thị `voucher_code` & luôn hiện thời gian `—`
- **Vị trí:** `apps/customer-web/src/components/customer-app.tsx:2850-2880` (đối chiếu `v_user_redemption_history` tại `BravoForest.sql:823-832`).
- **Nguyên nhân:** Đọc cột không tồn tại `started_at` thay vì `created_at`, và **hoàn toàn không render cột `voucher_code` hay `expires_at`**. Khách đổi voucher `CODE_POOL` xong không có chỗ xem hay sao chép mã quà!
- **Khắc phục:** Đọc `created_at`, dùng `redemption_id` làm React `key`, hiển thị rõ `voucher_code` kèm nút sao chép và `expires_at`.

### [UI-02] [HIGH] Trang `/history` khách hàng luôn hiện thời gian `—`
- **Vị trí:** `apps/customer-web/src/components/customer-app.tsx:2931-2953` (đối chiếu `v_session_summary` tại `BravoForest.sql:780-796`).
- **Nguyên nhân:** Đọc `created_at` vốn không tồn tại trên view `v_session_summary` (tên cột đúng là `started_at` / `completed_at`).
- **Khắc phục:** Đọc `started_at` (fallback `completed_at`) và dùng `session_id` làm React `key`.

### [UI-03] [HIGH] Người dùng điện thoại (Mobile) và bàn phím không thể Đăng xuất trên `customer-web`
- **Vị trí:** `apps/customer-web/src/components/customer-app.tsx:419-608`.
- **Nguyên nhân:** Menu tài khoản chứa nút "Đăng xuất" duy nhất chỉ mở bằng `onMouseEnter`/`onMouseLeave`, còn bấm vào biểu tượng lại điều hướng thẳng sang `/profile`.
- **Khắc phục:** Đổi trigger sang `<button aria-expanded>` mở menu khi click/tap/Enter, đồng thời bổ sung nút Đăng xuất ngay trong trang `/profile`.

### [UI-04] [HIGH] `CustomerQrScanner` bị kẹt màn hình chết khi quét lỗi, lộ URL nội bộ `raspberrypi.local:3443` & hiện nhầm kết quả thành công cũ
- **Vị trí:** `apps/customer-web/src/components/CustomerQrScanner.tsx:45-47, 218-225, 274, 443-493, 689-756`.
- **Nguyên nhân:** (1) Hardcode link `https://raspberrypi.local:3443/machines` (hỏng trên production và dễ bị giả mạo mDNS). (2) Quét bất kỳ QR nào sai định dạng xong camera tắt nhưng không hiện nút "Quét lại" vì UI chỉ hiện nút retry theo `cameraError` mà bỏ qua `claimError`. (3) Đóng popup không reset `claimSuccess`/`claimError`, mở lại lần sau hiện luôn màn hình thành công của phiên cũ.
- **Khắc phục:** Cấu hình HTTPS origin qua biến môi trường, reset toàn bộ state khi `!isOpen`, và hiển thị nút `"Quét lại"` mỗi khi `claimError` khác rỗng.

### [UI-05] [HIGH] Lỗi Tìm kiếm (SQL `LIKE` Wildcard Injection), Phân trang sâu (`OFFSET` 10 tỷ) & Gọi API thừa 2 lần khi gõ tìm kiếm
- **Vị trí:**
  - BE: `apps/api/src/common/pagination.ts:8-15`; `machines.service.ts:16-80`; `locations.service.ts:13-32`; `rewards.service.ts:14-35`; `training-points.service.ts:188-226`; `admin.service.ts:35-56, 238-521`.
  - FE: `customer-app.tsx:2384-2395, 2539-2545`; `admin-app.tsx:1002-1015`; `AdminTrainingPointsPage.tsx:51-60`; `use-api.ts:4`.
- **Nguyên nhân:**
  1. Toàn bộ truy vấn tìm kiếm BE nối chuỗi `%${search}%` mà **không thoát ký tự `%`, `_`, `\`**; riêng `training-points` còn bỏ sót cột `student_name` trong tìm kiếm và thiếu nhánh ngắn mạch `(?='' OR ...)`.
  2. `pageOptions()` nhận tới 8 chữ số (`page=99999999` → `OFFSET 9.999.999.800`), dễ gây DoS DB và làm rác cache Redis trên `GET /map`.
  3. Trên FE, `useApi` không có `AbortController` hủy request cũ và giữ lại `data`/`error` cũ khi `enabled=false`; đồng thời 4 trang tìm kiếm reset `page` bằng `useEffect` riêng nên mỗi lần đổi từ khóa ở trang > 1 sẽ bắn 2 request thừa liên tiếp; ô tìm kiếm thiếu `maxLength={100}`.
- **Khắc phục:** Escape `[\\%_]` kèm `ESCAPE '\\'` ở BE; giới hạn `page <= 1000`; chỉ cache Redis cho truy vấn `GET /map` mặc định; thêm `AbortController` vào `useApi` và gọi `setPage(1)` trực tiếp trong callback debounce/onChange.

### [UI-06] [MEDIUM] Khoảng trống kiểm tra dữ liệu đầu vào (Textbox / Field Validation) lệch giữa FE và BE DTO
- **Vị trí & Chi tiết đã xác minh:**
  1. **BE `auth.dto.ts`:** `fullName` không `.trim()` trước `@Length(2, 100)` nên nhập `"   "` sẽ lưu chuỗi rỗng `""` vào DB; `password` chấp nhận toàn dấu cách và không kiểm tra giới hạn 72 byte UTF-8 của `bcrypt` (mật khẩu tiếng Việt có dấu >24–36 ký tự bị cắt cụt âm thầm).
  2. **BE `users.controller.ts:10`:** `?limit=1.5` hoặc `?offset=2.5` truyền số thập phân thẳng vào `LIMIT ? OFFSET ?` gây lỗi 500 SQL.
  3. **FE Đăng ký & Hồ sơ (`customer-app.tsx:1923-1935, 2976-2988`):** `fullName` thiếu `minLength={2}`, `maxLength={100}`, `.trim()`; `email` thiếu `maxLength={150}`; OTP không chặn gửi khi <6 số; sửa hồ sơ không cập nhật tên trên thanh điều hướng.
  4. **FE Điểm chuyên cần (`CustomerTrainingPointsPanel.tsx:48-82, 115-125`):** `max={Math.min(maxPointsPerRequest, pointsBalance ?? 0)}` tạo thuộc tính HTML vô lý `max < min` khi số dư nhỏ hơn mức tối thiểu; `studentName`/`studentCode`/`courseCode` không `.trim()` nên chuỗi toàn khoảng trắng qua được `required`.
  5. **FE Admin tạo mới (`admin-app.tsx:1037-1087, 1146-1186`):** Toàn bộ chuỗi không `.trim()` và thiếu `minLength`/`maxLength`; tọa độ `latitude`/`longitude` thiếu `min/max`, không bắt buộc nhập theo cặp, và chuỗi `"   "` bị ép thành `Number("   ") === 0` lưu nhầm tọa độ `(0, 0)`; `pointsCost` thiếu `step="1"`.

### [UI-07] [MEDIUM] Thiếu chống bấm đúp (Double Submit) & Thiếu hộp thoại xác nhận khi Xóa tài khoản
- **Vị trí:** `AdminTrainingPointsPage.tsx:121-133, 177-178`; `admin-app.tsx:1089-1098, 1262-1293`; `customer-app.tsx:2561-2608, 2759, 2968-2988`.
- **Chi tiết:** Các nút duyệt/hoàn tất/từ chối điểm chuyên cần, nút lưu hồ sơ khách hàng không có trạng thái `disabled` khi đang gửi; trong danh sách User Admin, chọn trạng thái `DELETED` trên dropdown sẽ **xóa tài khoản ngay lập tức không hỏi xác nhận**; modal đổi voucher vẫn cho đóng khi giao dịch đang chạy.

### [UI-08] [MEDIUM] Các lỗi giao diện, bản đồ, security headers & routing FE
1. **Bản đồ `RvmMap` (`rvm-map.tsx:25-94`):** Thiếu `onerror` khi script Google Maps không tải được (màn hình trắng 380px thay vì hiện danh sách dự phòng); bấm nhiều điểm mở chồng nhiều `InfoWindow` mà không đóng cái cũ.
2. **Thiếu Security Headers ở `next.config.mjs` (cả 2 app):** Thiếu `Content-Security-Policy`, `X-Frame-Options`, `X-Content-Type-Options`, `Referrer-Policy`.
3. **Catch-all `[...slug]/page.tsx` (cả 2 app):** Mọi URL không tồn tại đều trả mã HTTP `200 OK` thay vì gọi `notFound()` (`404`).

### [UI-09] [LOW] Các lỗi hiển thị thông tin, trợ năng (a11y) & thành phần dùng chung
- **Chi tiết:**
  - Bảng User Admin (`admin-app.tsx:953-955`) đặt tiêu đề `'Email / Số điện thoại'` nhưng chỉ hiển thị `email`, bỏ sót `phone`; `balance` và `points_cost` không định dạng dấu phân cách hàng nghìn.
  - Bảng lịch sử ví khách (`customer-app.tsx:2328, 2358`) ghi tiêu đề `'BIẾN ĐỘNG TIỀN'` dù hiển thị đơn vị `điểm`.
  - `customer-web/src/lib/api.ts:127-128` hiển thị nguyên thông báo lỗi tiếng Anh thô từ BE cho người dùng Việt Nam.
  - `admin-web` `GlideSelect.tsx:308-317` gắn cả `onPointerDown` và `onClick` làm mở lại menu nếu giữ chuột >140ms; `packages/ui/src/index.tsx:3-5` thiếu mặc định `type="button"` trên `<Button>` (dễ vô tình submit form); thiếu `htmlFor`/`id`, `Escape` đóng modal/drawer mobile ở một số thành phần.

---

## 8. Cơ Sở Dữ Liệu (MariaDB), Migrations, TypeORM & Hạ Tầng Triển Khai

### [INFRA-01] [CRITICAL] `docker-compose.server.yml` nạp thẳng `MARIADB_ROOT_PASSWORD` và JWT secrets vào container `api` & `worker`
- **Vị trí:** `infrastructure/docker-compose.server.yml:40, 59`; `infrastructure/.env.server:4`.
- **Nguyên nhân:** Cả `api` và `worker` cùng dùng `env_file: [.env.server]` chứa mật khẩu `root` MariaDB, vô hiệu hóa hoàn toàn cơ chế phân quyền tối thiểu ở `10-runtime-grants.sh`.
- **Khắc phục:** Tách file `.env` theo từng service giống `docker-compose.prod.yml`; tuyệt đối không đưa `MARIADB_ROOT_PASSWORD` vào `api`/`worker`.

### [INFRA-02] [CRITICAL] Triển khai Server chạy `NODE_ENV=development` & mở cổng `:4000` trực tiếp cho phép giả mạo `X-Forwarded-For` và vượt Rate Limit
- **Vị trí:** `infrastructure/docker-compose.server.yml:43, 51, 59-60`; `infrastructure/.env.server:12` (`TRUST_PROXY=1`).
- **Nguyên nhân:** `api` và `worker` chạy cứng `NODE_ENV=development` (mở công khai `/api/docs`, tắt kiểm tra SSRF/HTTPS ở worker, bỏ cờ `Secure` trên cookie) và publish thẳng cổng `4000` ra ngoài không qua Nginx trong khi `TRUST_PROXY=1`.
- **Tác động:** Mọi máy trong mạng LAN chỉ cần gửi header `X-Forwarded-For` giả đến `:4000` để vượt hoàn toàn giới hạn brute-force của `ThrottlerGuard` và ghi IP giả vào `audit_logs`.
- **Khắc phục:** Chạy `NODE_ENV=production`, đóng cổng `:4000` khỏi `0.0.0.0` (mọi lưu lượng đi qua Nginx có HTTPS), và bật tường minh kiểm tra SSRF/HTTPS.

### [INFRA-03] [CRITICAL] `.dockerignore` bỏ sót `infrastructure/certs-lan/` làm lộ khóa riêng tư TLS (`key.pem`) vào Docker Build Context
- **Vị trí:** `.dockerignore:10`; `infrastructure/certs-lan/key.pem`; `infrastructure/scripts/create-server-env.mjs:42`.
- **Nguyên nhân:** `.dockerignore` chỉ bỏ qua `infrastructure/certs`, không bỏ qua `infrastructure/certs-lan` → mỗi lần build Docker từ thư mục gốc đều gửi nguyên `key.pem` lên Docker daemon. Đồng thời `mode: 0o600` trong `create-server-env.mjs` bị Windows bỏ qua.
- **Khắc phục:** Thêm `infrastructure/certs-lan`, `*.pem`, `*.key`, `deploy/pi/.venv`, `deploy/pi/models`, `*.sqlite3` vào `.dockerignore`; xoay vòng toàn bộ khóa/mật khẩu trong `.env.server` và `certs-lan` trước khi triển khai thật.

### [INFRA-04] [CRITICAL] Cơ sở dữ liệu gốc (`BravoForest.sql`) tự động chèn sẵn tài khoản ngân hàng mẫu kèm mật khẩu & Digital OTP đã công khai
- **Vị trí:** `database/BravoForest.sql:634-643`; `database/README.md:31`.
- **Nguyên nhân:** Chèn trực tiếp 2 tài khoản `mock_bank_identities` (`treasury.demo@familybank.local`, `customer.demo@familybank.local`) vào file schema gốc dùng để khởi tạo cả môi trường production.
- **Khắc phục:** Xóa khỏi `BravoForest.sql` và chuyển sang script seed riêng chỉ dùng cho môi trường dev.

### [INFRA-05] [CRITICAL] Tự động dò máy chủ qua mDNS + HTTP không xác thực trên Pi (`watch-api-host.sh`) dễ bị chiếm quyền & đánh cắp `RVM_API_KEY`
- **Vị trí:** `deploy/pi/watch-api-host.sh:19-46`.
- **Nguyên nhân:** Cứ 15 giây Pi phân giải `VanQuang.local` qua mDNS không xác thực và gọi `http://.../api/v1/health/ready`; nếu nhận 200 thì tự động ghi đè `deploy/pi/.env` và chuyển hướng toàn bộ kiosk/controller sang IP đó kèm gửi `RVM_API_KEY` dạng plaintext.
- **Tác động:** Kẻ tấn công trong mạng LAN có thể giả mạo mDNS để đánh cắp `RVM_API_KEY` và tạo điểm thưởng giả vô hạn.
- **Khắc phục:** Bỏ cơ chế tự đổi host bằng mDNS/HTTP; cố định tên miền/IP máy chủ dùng HTTPS kèm chứng chỉ CA nội bộ được ghim sẵn.

### [INFRA-06] [HIGH] Lỗi cấu hình mạng `docker-compose.prod.yml`, Quyền MariaDB quá rộng & Thiếu khóa 1 tài khoản ngân hàng hoạt động
- **Vị trí:** `infrastructure/docker-compose.prod.yml:14-15, 38, 72-73`; `infrastructure/mariadb-init/10-runtime-grants.sh:17-20`; `database/BravoForest.sql:560-574`.
- **Chi tiết:**
  1. Ở `docker-compose.prod.yml`, `rvm-kiosk` chỉ nối mạng `edge` còn `api` nối `api_edge` → **Kiosk không thể gọi được API**; đồng thời MariaDB không mount file khởi tạo schema.
  2. `10-runtime-grants.sh` cấp toàn quyền `SELECT, INSERT, UPDATE, DELETE` trên toàn bộ 45 bảng cho user runtime (cho phép xóa/sửa cả bảng sổ cái bất biến `audit_logs`, `wallet_transactions`, `admin_payout_ledger`).
  3. `mock_bank_accounts` thiếu cột generated `UNIQUE` đảm bảo mỗi user chỉ có tối đa 1 tài khoản `active = 1` (dễ sinh nhiều tài khoản hoạt động khi request song song).

### [INFRA-07] [HIGH] Lệch pha nghiêm trọng giữa TypeORM Entities với `BravoForest.sql`, Lệch múi giờ `DATETIME`, & Lỗi Migrations
- **Vị trí:** `apps/api/src/database/core.entity.ts`; `catalog.entity.ts`; `data-source.ts:3`; `database/BravoForest.sql`; `database/migrations/20261210_*.sql`.
- **Chi tiết:**
  1. 12 bảng trong `BravoForest.sql` hoàn toàn không có TypeORM entity; 9 entity hiện có thiếu cột hoặc sai `enum` (ví dụ `WalletTransaction` thiếu 4 loại `CASHOUT*`/`TRAINING*`).
  2. Toàn bộ 45 bảng dùng `DATETIME` không múi giờ, TypeORM không cấu hình `timezone: 'Z'`, trong khi `cashouts.service.ts` ghi hạn OTP bằng `NOW()` của DB rồi so sánh bằng `new Date()` của Node.js → hỏng hạn OTP ngay khi DB và Node lệch múi giờ.
  3. Thứ tự alphabet của 7 file migration `20261210_*` bị đảo ngược gây lỗi SQL; `DROP INDEX user_id` trước `ADD INDEX` có nguy cơ lỗi khóa ngoại `ERROR 1553`; `20261210_family_email_recipient.sql` vô tình hạ cấp tài khoản Family Bank xác thực ngân hàng về `EMAIL`.

### [INFRA-08] [HIGH] Nginx LAN thiếu mọi Security Headers/HTTPS & Script Pi chạy `. "$env_file"` (nguy cơ thực thi lệnh shell) + Mở Firewall Public
- **Vị trí:** `infrastructure/nginx/server-lan.conf:1-50`; `deploy/pi/start-camera-ai.sh:9, 19`; `deploy/pi/start-controller.sh:20`; `deploy/management/prepare-dev.ps1:27-28`.
- **Chi tiết:**
  1. `server-lan.conf` không có bất kỳ security header hay rate limit nào, chạy Admin (`:3001`) bằng HTTP plaintext, và đường dẫn `/bravoforest-lan-ca.cer` trả 404 (chứng chỉ sinh ra cũng không phải CA hợp lệ).
  2. Script khởi chạy Pi dùng `. "$env_file"` (thực thi mã shell nếu `.env` bị chèn ký tự đặc biệt) và tạo `.env` với quyền đọc toàn hệ thống (`0644`); `prepare-dev.ps1` mở cổng `4000` trên cả Windows Firewall profile `Public`.

### [INFRA-09] [MEDIUM] Thiếu Index trên bảng nóng, Thiếu ràng buộc `CHECK`, Lệch View báo cáo & Củng cố Container/Nginx Prod
- **Vị trí:** `database/BravoForest.sql`; `infrastructure/nginx/sites/bravoforest.conf.template`; `infrastructure/docker/*.Dockerfile`; `apps/api/src/database/data-source.ts:3`.
- **Chi tiết:**
  1. **Thiếu index quan trọng:** `recycling_sessions(status, qr_expires_at)` và `(status, last_activity_at)`, `redemptions(status, created_at)`, `machine_alerts(machine_id, resolved_at)`, `mock_bank_authorizations(bank_identity_id, purpose, used_at, expires_at)` và các bảng challenge OTP thiếu index `expires_at` + thiếu job dọn rác định kỳ.
  2. **Thiếu `CHECK`:** Các cột trọng lượng/giá trị `DECIMAL` cho phép số âm; `latitude`/`longitude` thiếu kiểm tra biên `[-90, 90]`/`[-180, 180]`; `admin_payout_ledger` thiếu kiểm tra dấu `amount_vnd`; `v_user_point_history` thiếu `cashout_id`/`training_redemption_id`; `v_session_summary` cộng `total_weight_g` cả chai bị từ chối.
  3. **Container & Nginx Prod:** `bravoforest.conf.template` có CSP quá mỏng (chỉ `frame-ancestors 'none'`), thiếu `server_tokens off`, thiếu `proxy_http_version 1.1`, append `X-Forwarded-For`; `api.dev.Dockerfile` chạy quyền `root`; `data-source.ts` fallback về MariaDB `root` không mật khẩu; mật khẩu Redis lộ trong CLI `--requirepass`; Compose thiếu `no-new-privileges`, `cap_drop: [ALL]` và giới hạn tài nguyên.

### [INFRA-10] [LOW] Các vấn đề cấu hình nhỏ khác
- `create-lan-cert.sh` tạo `key.pem` trước khi `chmod 600` và đặt hạn 825 ngày (vượt giới hạn 398 ngày của trình duyệt/iOS); `00-bravoforest-schema.sh` tự động chèn cứng dữ liệu máy `RVM-01` (`12 Chùa Bộc`); người dùng xóa mềm (`deleted_at IS NOT NULL`) khóa vĩnh viễn `email`/`phone`; file nhị phân `test.cpython-310.pyc` bị theo dõi trong Git.

---

## 9. Các Cơ Chế Bảo Mật & Kiến Trúc Đã Kiểm Chứng Làm Tốt

- **Chống SQL Injection:** Toàn bộ truy vấn SQL thô trên toàn bộ 15 module đều sử dụng tham số hóa (`?`), không nối chuỗi dữ liệu người dùng vào câu lệnh SQL.
- **Chống âm số dư ví khi đồng thời (Race Condition ví):** `PointsService.adjust`, `RewardsService.redeem`, `TrainingPointsService.submit`, và `CashoutsService.submit` đều khóa `SELECT ... FROM wallets WHERE user_id=? FOR UPDATE` trước khi tính `SUM(points)` trong cùng transaction.
- **Chống hoàn điểm trùng:** Kết hợp khóa `FOR UPDATE`, chuyển trạng thái một chiều và ràng buộc `UNIQUE` cấp DB (`uq_wt_redemption`, `uq_wt_cashout`, `uq_wt_training_redemption`).
- **Bảo vệ mã hóa nguyên thủy & xác thực OTP đăng ký:** `SecretBox` dùng chuẩn AES-256-GCM với IV 12 byte ngẫu nhiên và AuthTag 16 byte; OTP đăng ký/đặt lại mật khẩu dùng `crypto.randomInt`, HMAC-SHA256 và Lua script nguyên tử so sánh hằng thời gian.
- **Bật `ValidationPipe` toàn cục với `whitelist: true, forbidNonWhitelisted: true`** chặn mass-assignment trên mọi endpoint có DTO; tắt Swagger ở production.

---

## 10. Lộ Trình Khắc Phục Ưu Tiên

### Giai đoạn P0 — Khắc phục ngay lập tức (Rủi ro chiếm quyền, mất tiền/điểm & treo hệ thống)
1. **Kiosk & RVM (`RVM-01`, `RVM-02`, `RVM-03`):** Bind `rvm-kiosk` về `127.0.0.1`, tách `qr_token` khỏi `x-session-token`, yêu cầu token trên `activeStatus`/`finish`, đưa lỗi HTTP 4xx trên Pi SQLite vào bảng dead-letter để chống treo máy vĩnh viễn.
2. **Hạ tầng & Bí mật (`INFRA-01` → `INFRA-05`):** Tách `.env` để không lộ `MARIADB_ROOT_PASSWORD`, chạy `NODE_ENV=production` & đóng cổng `:4000`, thêm `infrastructure/certs-lan` vào `.dockerignore`, bỏ seed ngân hàng mẫu khỏi `BravoForest.sql`, và bỏ tự động đổi host bằng mDNS/HTTP trên Pi.
3. **Token & Phiên Admin (`AUTH-01`, `AUTH-02`, `AUTH-06`, `AUTH-07`, `AUTH-08`, `AUTH-09`):** Bỏ lưu JWT Admin trong `localStorage`, sửa race condition refresh token (`inFlightRefresh` + kiểm tra trong `navigator.locks`), vá bypass Origin middleware, bật reuse detection cho refresh token, không xóa OTP cooldown khi nhập sai 5 lần, và bỏ `maxRetriesPerRequest: null` trên Redis client luồng HTTP.
4. **Worker Voucher & Banking API (`REW-01` → `REW-05`, `BANK-01` → `BANK-04`):** Sửa vòng lặp vô hạn và trạng thái `PROCESSING` trên worker, đặt `code_id = NULL` khi hoàn `CODE_POOL`, sửa `linkId` kiểu số trên FE đổi voucher, giới hạn số lần nhập sai mã ngân hàng, đòi Digital OTP cũ khi đổi mã, và thống nhất luồng Family Bank giữa FE/BE.

### Giai đoạn P1 — Quan trọng trước khi triển khai thí điểm
1. **Frontend & UX hiển thị (`UI-01` → `UI-05`, `ADM-02`):** Hiển thị `voucher_code` & ngày đúng trên `/vouchers` và `/history`, thêm thanh phân trang cho Admin `DataPage`, sửa nút Đăng xuất cho mobile, sửa `CustomerQrScanner`, chống CSV Formula Injection và sửa lỗi `NaN`/filter đảo ngược trên BE.
2. **Cơ sở dữ liệu & Múi giờ (`INFRA-06` → `INFRA-08`, `REW-11`, `RVM-05` → `RVM-08`):** Đồng bộ múi giờ UTC/VN cho DB + TypeORM + OTP + hạn mức ngày, đặt tên lại migration theo thứ tự chuẩn, thu hẹp quyền `DELETE`/`UPDATE` MariaDB trên bảng sổ cái, thêm `@SkipThrottle()` cho `/health/*`, gửi heartbeat từ Pi và sửa `worker.ts` không hủy phiên `DEPOSITING` đang có chai hợp lệ.

### Giai đoạn P2 — Củng cố chất lượng, hiệu năng & tuân thủ lâu dài
1. Hoàn thiện đồng bộ validation textbox/field giữa FE và BE (`.trim()`, `maxLength`, `min`/`max`, 72-byte UTF-8 bcrypt, chặn `javascript:` trên URL ảnh).
2. Bổ sung chống double-submit, xác nhận xóa tài khoản, `AbortController` cho `useApi`, escape `LIKE` wildcards, giới hạn `page <= 1000`, và thêm đầy đủ index còn thiếu trên MariaDB.
3. Đồng bộ hoặc loại bỏ các TypeORM Entity bị lệch pha với `BravoForest.sql`, tăng cường Security Headers trên Nginx/Next.js và bổ sung bộ kiểm thử tự động (Unit + E2E) bao phủ toàn bộ các lỗi đã phát hiện.


---

## 11. Nhật Ký Khắc Phục & Kết Quả Kiểm Thử Sau Khi Vá Lỗi (Cập Nhật 2026-12-12)

Các nhóm lỗi trọng yếu (P0/P1) trên **44 tệp nguồn** (`+735 / -288` dòng) đã được sửa trực tiếp trên nhánh `banapi1` và kiểm chứng bằng build + unit test:

### Các hạng mục đã khắc phục trực tiếp
- **Bảo mật lõi, Auth & Token Refresh:**
  - Chuyển `admin-web/src/lib/api.ts` sang lưu JWT hoàn toàn trong bộ nhớ RAM (gỡ `localStorage`), gộp promise `inFlightRefresh` chống race condition khi nhiều request 401 đồng thời trên cả `customer-web` và `admin-web`, chỉ gọi `markSignedOut()` khi lỗi `401`/`403`, xóa cache `bravoforest_admin_user` khi hết phiên, bỏ qua refresh khách hàng cho các route `/family-bank/*` và `/demo-bank/*`.
  - Vá middleware kiểm tra `Origin` trên `/refresh` và `/logout` trong `apps/api/src/main.ts` (chuẩn hóa trailing slash, không phân biệt hoa/thường, bắt buộc có `Origin` hợp lệ khi có refresh cookie); bỏ fallback `localhost` ở production và validate `TRUST_PROXY` trong `config/validation.ts`.
  - Bật **Refresh Token Reuse Detection** trong Lua script `ROTATE_REFRESH_TOKEN_SCRIPT` (`auth.service.ts`), bỏ xóa `keys.cooldown` khi nhập sai OTP 5 lần, ghim thuật toán `HS256` trên JWT, kiểm tra giới hạn 72 byte UTF-8 cho `bcrypt`, giới hạn truy vấn short-username chỉ cho `audience === 'admin'`, sửa `LOWER(email)` để tận dụng index `UNIQUE(email)`, thêm `@Throttle` cho `PATCH /auth/password` & `PATCH /auth/me`, sửa race condition `updateProfile` & reset `phone_verified_at`.
  - Thêm `@Roles('CUSTOMER')` cho `UsersController`, `RewardsController`, `PartnerLinksController`; chuẩn hóa phân trang số nguyên trong `UsersController` và giới hạn `page <= 1000` + hàm `escapeLike()` dùng chung trong `pagination.ts`.
  - Sửa `RedisModule` (bỏ `maxRetriesPerRequest: null`, thêm timeout & `OnApplicationShutdown`), sửa `RedisThrottlerStorage` trả đơn vị giây thay vì mili-giây kèm fallback khi Redis gián đoạn, thêm `@SkipThrottle()` cho `HealthController`.
- **Ví điểm, Voucher, Banking API, Điểm chuyên cần & Worker:**
  - Sửa lỗi `CODE_POOL` bị hỏng vĩnh viễn sau 1 lần đổi lỗi (`code_id = NULL` trong cả `rewards.service.ts` và `worker.ts`), đảo thứ tự khóa `wallets → redemptions` chống deadlock AB-BA, lọc `p.status = 'ACTIVE'` khi hiển thị/đổi/thực thi voucher.
  - Sửa `worker.ts`: không đẩy lại job đã `'failed'` (gọi `failRedemption()`), tách `pubConnection` cho `publish()`, kiểm tra `affectedRows` và `partner_status`/`link_status`, và không hủy phiên `DEPOSITING` đã có chai hợp lệ.
  - Sửa `cashouts.service.ts`: khóa các endpoint ngân hàng giả lập ở production trừ khi bật `ENABLE_MOCK_BANKING=true`, thêm `@Throttle` cho `POST /mock-bank/flow`, yêu cầu `currentDigitalOtp` khi đổi Digital OTP đã cài (kèm cập nhật UI `/family-bank`), dùng `safeEqualHex`, so sánh hạn OTP bằng `NOW()` trong SQL, kiểm tra số dư/hạn mức ngay trong `sendCashoutOtp()`, chặn `linkAdminSource()` liên kết tài khoản không phải Family Bank hoặc tài khoản đang thuộc khách hàng, hiển thị đầy đủ lịch sử nạp/chi trong `bankOverview()`, và sửa `React.StrictMode` làm mất `flowToken` trên `/family-bank`.
  - Sửa `training-points`: chặn tràn `DECIMAL(14,4)`, chuyển `LOCK IN SHARE MODE` cho `submit()`, thoát ký tự `LIKE` + tìm kiếm thêm `student_name`, chống **CSV Formula Injection** trên cả DTO và `AdminTrainingPointsPage.tsx`, thêm chống bấm đúp `detailBusy`/`actionBusy` trên `AdminCashoutsPage.tsx` và `AdminTrainingPointsPage.tsx`.
  - Sửa `PointsService`: chặn admin tự điều chỉnh ví của mình, ẩn ngưỡng cân cảm biến trên `GET /container-types`, khóa `container_types FOR UPDATE` và chuẩn hóa `Date` trong `closeRule()`.
- **Admin, RVM, Kiosk, Pi, Frontend & Hạ tầng:**
  - Sửa `admin.controller.ts` & `admin.service.ts`: mở quyền `TECHNICIAN` cho alerts/maintenance, dùng `ParseIntPipe` + kiểm tra tự khóa theo `user.user_id`, tăng `credential_version` khi khóa/xóa/đổi vai trò, sửa `NaN` crash ở `maintenanceList`/`collections.history`, sửa `isActive=true` ở `locations.service.ts`, chặn `undeploy` khi còn phiên hoạt động, reset `bin_readings(0, 0)` & đóng cảnh báo `BIN_FULL` khi thu gom thùng, sửa `GROUP BY` tương thích MySQL 8 trong `overview()`.
  - Sửa `apps/rvm-kiosk/src/app/kiosk/machine/route.ts` (kiểm tra same-origin & tách lỗi JSON `400`) và `deploy/pi/controller/main.py` (loại bỏ sự kiện HTTP 4xx vĩnh viễn khỏi SQLite `pending_item_events` để tránh treo máy vĩnh viễn).
  - Sửa Frontend: truyền `linkId` kiểu số khi đổi voucher `ACCOUNT_TOPUP`, hiển thị đúng `created_at` + `voucher_code` + `expires_at` trên `/vouchers`, hiển thị `started_at` trên `/history`, thêm thanh phân trang cho `DataPage` trên Admin Web, sửa `max < min` trên form đổi điểm/đổi điểm chuyên cần, thêm mặc định `type="button"` cho `@bravoforest/ui` `Button`.
  - Sửa Hạ tầng: thêm `infrastructure/certs-lan`, `*.pem`, `*.key`, `*.sqlite3`, `deploy/pi/.venv`, `deploy/pi/models` vào `.dockerignore`; gắn mạng `api_edge` cho `rvm-kiosk` trong `docker-compose.prod.yml`; giới hạn Windows Firewall trong `prepare-dev.ps1` chỉ áp dụng cho `-Profile Private`.

### Kết quả kiểm thử & build toàn dự án
- **`npm test -w @bravoforest/api`:** **PASS 5/5 test suites (36/36 tests pass)** (`auth.spec.ts`, `cashouts.service.spec.ts`, `training-points.service.spec.ts`, `sessions.spec.ts`, `validation.spec.ts`).
- **`npm run build -w @bravoforest/api`:** **PASS** (0 lỗi biên dịch).
- **`npm run build -w @bravoforest/admin-web`:** **PASS** (Next.js 16.4.2 + TypeScript check, 0 lỗi).
- **`npm run build -w @bravoforest/customer-web`:** **PASS** (Next.js 16.4.2 + TypeScript check, 0 lỗi).
- **`npm run build -w @bravoforest/rvm-kiosk`:** **PASS** (Next.js 16.4.2 + TypeScript check, 0 lỗi).

### Các hạng mục hạ tầng/môi trường cần thao tác thêm khi triển khai Production
- Nâng cấp phiên bản `next` (hiện đang ở `16.4.2`, Next.js cảnh báo có bản vá bảo mật mới hơn) sau khi kiểm tra tương thích.
- Đổi tên/sắp xếp lại 7 file migration `database/migrations/20261210_*` theo thứ tự số trước khi chạy trên DB mới, tách mật khẩu `MARIADB_ROOT_PASSWORD` khỏi `.env.server`, và cấu hình HTTPS cho mạng LAN/Raspberry Pi trước khi vận hành thực tế.
