# Hướng dẫn Chạy Nhanh BravoForest bằng Docker (Sau khi Pull từ GitHub)

Tài liệu này giúp bạn **xóa sạch Docker containers/images/volumes cũ**, chỉ cần `git clone` / `git pull` từ GitHub về và chạy lại toàn bộ hệ thống BravoForest (API, BullMQ Worker, Customer Web, Family Bank, Admin Web, Nginx HTTPS, MariaDB 11.4, Redis 7.4 và RVM Kiosk) trong vài phút.

> **Lưu ý về kiến trúc Docker & Git:** Toàn bộ cấu hình build (`infrastructure/docker/*.Dockerfile`), compose (`infrastructure/docker-compose.server.yml`, `deploy/pi/docker-compose.yml`), schema khởi tạo MariaDB (`database/BravoForest.sql`, `database/seed_*.sql`, `infrastructure/mariadb-init/*.sh`) và cấu hình Nginx đều đã nằm đầy đủ trong Git. Các file chứa mật khẩu cá nhân (`.env.server`, `deploy/pi/.env`, `certs-lan/key.pem`) **không** được commit lên Git để đảm bảo an toàn, mà được sinh tự động bằng script ở bước 1.

---

## Yêu cầu cài đặt trên máy
- **Docker Desktop** (đã bật)
- **Node.js** `>= 20` (chỉ cần để chạy script `create-server-env.mjs` sinh file `.env.server`)
- **Git**

---

## Cách 1: Khởi chạy tự động bằng 1 lệnh trên Windows PowerShell (Khuyên dùng)

```powershell
# 1. Clone hoặc pull nhánh mới nhất
git clone -b release/full-docker-ready https://github.com/VanQuang070805/BravoForestRVM.git
cd BravoForestRVM

# 2. Chạy 1 lệnh duy nhất: tự sinh .env.server, tự tạo chứng chỉ HTTPS LAN, tự build toàn bộ image & nạp DB
powershell -ExecutionPolicy Bypass -File scripts/start-docker.ps1
```

*(Nếu muốn xóa sạch DB/volume cũ để nạp lại dữ liệu từ đầu, thêm cờ `-ResetVolumes`: `powershell -ExecutionPolicy Bypass -File scripts/start-docker.ps1 -ResetVolumes`)*

---

## Cách 2: Khởi chạy thủ công (Windows / Linux / macOS / Raspberry Pi)

```bash
# Bước 1: Tạo file biến môi trường bí mật (chỉ chạy 1 lần, tự sinh mật khẩu DB/Redis/JWT/AES-256-GCM)
node infrastructure/scripts/create-server-env.mjs

# Bước 2: Tạo chứng chỉ HTTPS tự ký cho cổng 3443 (phục vụ mở camera quét QR trên điện thoại)
sh infrastructure/scripts/create-lan-cert.sh

# Bước 3: Build toàn bộ Docker images và khởi chạy cụm 7 containers
# (Lần đầu volume trống, MariaDB 11.4 tự động nạp 45 bảng, 11 SQL Views, seed tham chiếu và máy RVM-01)
docker compose --env-file infrastructure/.env.server -f infrastructure/docker-compose.server.yml up -d --build
```

---

## Cấu hình gửi mã OTP qua Email (tùy chọn)

Mở file `infrastructure/.env.server` vừa được sinh tự động:
- **Gửi OTP thật qua Gmail SMTP:** điền `SMTP_HOST=smtp.gmail.com`, `SMTP_PORT=587`, `SMTP_SECURE=false`, `SMTP_USER=<email>`, `SMTP_PASSWORD=<Gmail App Password>`, `SMTP_FROM=Bravo Forest <email>`.
- **Hoặc test nhanh không cần SMTP:** đặt `DEV_OTP_LOGGING=true` để xem mã OTP trực tiếp trong log container `api` (`docker logs -f bravoforest-server-api-1`).
- Sau khi sửa `.env.server`, khởi động lại `api` và `worker`:
  ```powershell
  docker compose --env-file infrastructure/.env.server -f infrastructure/docker-compose.server.yml up -d api worker
  ```

---

## Tạo tài khoản Admin (lần đầu khởi tạo DB mới)

```powershell
docker compose --env-file infrastructure/.env.server -f infrastructure/docker-compose.server.yml exec api node dist/scripts/set-admin-password.js --email admin@bravoforest.vn
```

---

## Địa chỉ truy cập sau khi chạy thành công

| Dịch vụ | Địa chỉ | Ghi chú |
|---|---|---|
| **Customer Web & Cổng Family Bank** | `http://localhost:3000` | Có sẵn cổng ngân hàng mô phỏng `/family-bank` |
| **Customer Web (HTTPS cho Camera QR)** | `https://localhost:3443` | Dùng khi quét QR bằng điện thoại trong LAN |
| **Admin Web (Trung tâm Quản trị)** | `http://localhost:3001` | Quản lý người dùng, máy RVM, voucher, duyệt chi hộ |
| **NestJS REST API & Swagger Docs** | `http://localhost:4000/api/docs` | Tài liệu 153 endpoints REST API |

---

## (Tùy chọn) Chạy thêm container màn hình RVM Kiosk (`:3002`)

1. Đăng nhập Admin Web (`http://localhost:3001`) → mục **Máy RVM** → cấp API Key cho máy `RVM-01` (ID = `1`).
2. Tạo file `deploy/pi/.env` từ mẫu `deploy/pi/.env.example` và điền:
   ```env
   MANAGEMENT_API_URL=http://host.docker.internal:4000/api/v1
   RVM_MACHINE_ID=1
   RVM_API_KEY=<API_KEY_VUA_CAP>
   ```
3. Khởi chạy container Kiosk:
   ```powershell
   docker compose --env-file deploy/pi/.env -f deploy/pi/docker-compose.yml up -d --build
   ```
   Truy cập màn hình Kiosk tại `http://127.0.0.1:3002`.

---

## Tắt hoặc dọn sạch hệ thống
- **Tắt containers (giữ nguyên dữ liệu DB):**
  ```powershell
  docker compose --env-file infrastructure/.env.server -f infrastructure/docker-compose.server.yml down
  ```
- **Tắt và xóa sạch toàn bộ dữ liệu DB/Redis để khởi tạo lại từ đầu:**
  ```powershell
  docker compose --env-file infrastructure/.env.server -f infrastructure/docker-compose.server.yml down -v
  ```
