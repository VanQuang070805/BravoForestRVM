# Raspberry Pi - giao diện máy RVM

Thư mục này cho phép Raspberry Pi chỉ chạy giao diện RVM. API, worker, trang khách hàng, trang quản trị, MariaDB và Redis vẫn chạy trên máy tính quản lý.

Docker image dùng `node:24-alpine` đa kiến trúc và được build trực tiếp trên Pi, nên không khóa cứng kiến trúc ARM.

## Cấu hình lần đầu

```sh
cd BravoForestRVM
cp deploy/pi/.env.example deploy/pi/.env
nano deploy/pi/.env
```

Điền:

- `MANAGEMENT_API_HOST`: tên máy tính quản lý trong mạng nội bộ, ví dụ `VanQuang.local` (trên Windows xem bằng lệnh `hostname`);
- `MANAGEMENT_API_PORT`: cổng API trên máy tính quản lý, mặc định `4000`;
- `MANAGEMENT_API_URL`: URL ban đầu; dịch vụ tự dò sẽ cập nhật IP mỗi khi đổi mạng;
- `RVM_MACHINE_ID` và `RVM_API_KEY`: thông tin máy được cấp từ trang quản trị;
- `RVM_DISPLAY_PORT`: mặc định là `3002`.
- `PET_RULE_ID` và `CAN_RULE_ID`: ID quy tắc điểm cho chai PET và lon của máy;
- `CAMERA_BACKEND=picamera2` cho Pi Camera CSI; dùng `opencv` khi chủ động chuyển sang USB camera;
- `CAMERA_DEVICE`: đường dẫn ổn định `/dev/v4l/by-id/...-video-index0` của camera USB; để trống thì dùng `CAMERA_INDEX`;
- `ARDUINO_SERIAL_PORT=auto` để tự tìm Arduino, hoặc đặt rõ như `/dev/ttyACM0`.
- `ARDUINO_PROTOCOL=legacy` cho sketch `arduino_sorter_test.ino` dùng lệnh `MOTOR:`/`SERVO:`; dùng `bravoforest` cho firmware trong `deploy/pi/arduino`.

Không commit file `.env` vì file chứa API key của máy.

Để Raspberry Pi tự theo máy tính khi IP đổi, cài watcher một lần sau khi cấu hình `.env`:

```sh
sh deploy/pi/install-api-discovery-autostart.sh
```

Watcher dùng mDNS (`<hostname>.local`) để tìm các IP của máy tính quản lý, gọi health check và chỉ chọn địa chỉ thực sự truy cập được. Cách này tránh chọn nhầm card mạng ảo WSL/Docker khi máy có nhiều IP. Hai máy cần cùng mạng và mạng đó phải cho phép thiết bị nhìn thấy nhau. Cổng API vẫn giữ nguyên `4000`; nếu API được chuyển sang cổng khác, cập nhật `MANAGEMENT_API_PORT`.

## Chạy máy chủ ngay trên Pi

Khi không có máy tính quản lý trong mạng, Pi có thể tự chạy API, worker, MariaDB, Redis, trang khách hàng và trang quản trị bằng [`infrastructure/docker-compose.server.yml`](../../infrastructure/docker-compose.server.yml). Cùng file này cũng chạy được trên bất kỳ máy nào có Docker. MariaDB và Redis chỉ nằm trong mạng nội bộ Docker.

| Giao diện | Địa chỉ |
|---|---|
| Khách hàng trên điện thoại (quét QR kiosk) | `https://raspberrypi.local:3443` hoặc `https://<IP-Pi>:3443` |
| Khách hàng trên máy tính | `http://raspberrypi.local:3000` hoặc `http://<IP-Pi>:3000` |
| Quản trị | `http://raspberrypi.local:3001` hoặc `http://<IP-Pi>:3001` |
| Kiosk (chỉ trên màn hình Pi) | `http://127.0.0.1:3002` |
| API | `http://<IP-Pi>:4000/api/v1` |

Đổi Wi-Fi hay hotspot không cần đổi cổng hay build lại: trang khách hàng và quản trị gọi API qua cùng địa chỉ đang mở (`/api/v1`), còn kiosk và controller gọi API nội bộ trên Pi. Chỉ IP của Pi thay đổi; dùng `raspberrypi.local` để khỏi phải tra IP (Android cũ có thể không hỗ trợ `.local`, khi đó xem IP bằng `hostname -I`). Các mạng Docker được cố định ở dải `10.231.x.0/24` để không trùng hotspot iPhone `172.20.10.x`.

Trình duyệt điện thoại chỉ cho dùng camera trên trang `https`, nên khách hàng quét QR kiosk qua cổng `3443`. Trước lần dùng đầu tiên, tải chứng chỉ tại `http://raspberrypi.local:3000/bravoforest-lan-ca.cer` và cài nó vào kho chứng chỉ tin cậy của thiết bị. Trên iPhone: mở tệp đã tải để cài cấu hình, sau đó vào **Cài đặt → Cài đặt chung → Giới thiệu → Cài đặt tin cậy chứng chỉ** và bật tin cậy đầy đủ cho **BravoForest LAN**. Trên Windows: nhập tệp vào **Trusted Root Certification Authorities** của người dùng hiện tại. Sau đó đóng/mở lại trình duyệt và dùng `https://raspberrypi.local:3443/machines`. Chỉ chọn bỏ qua cảnh báo bảo mật là chưa đủ để bảo đảm camera hoạt động. Đổi mạng vẫn dùng được với tên `raspberrypi.local`; chạy lại `create-lan-cert.sh` rồi `docker compose ... restart web-proxy` nếu muốn chứng chỉ ghi đúng IP mới.

```sh
docker run --rm -u "$(id -u):$(id -g)" -v "$PWD/infrastructure:/w/infrastructure" node:22-alpine \
  node /w/infrastructure/scripts/create-server-env.mjs
sh infrastructure/scripts/create-lan-cert.sh
docker compose --env-file infrastructure/.env.server -f infrastructure/docker-compose.server.yml up -d --build
```

Lần đầu khởi tạo volume, MariaDB tự nạp `database/BravoForest.sql`, `seed_reference_data.sql` và `seed_machine_rvm01.sql`. Database mới không có tài khoản nào; tạo admin bằng `set-admin-password.js` (xem [apps/api/README.md](../../apps/api/README.md)) với `docker compose ... exec api`. Cấp key cho máy và ghi thẳng vào `.env` mà không in key ra màn hình:

```sh
key=$(docker compose --env-file infrastructure/.env.server -f infrastructure/docker-compose.server.yml \
  exec -T api node dist/scripts/issue-machine-key.js)
sed -i "s|^RVM_API_KEY=.*|RVM_API_KEY=$key|" deploy/pi/.env; unset key
```

Sau đó trong `deploy/pi/.env` đặt `MANAGEMENT_API_HOST=` (trống), `MANAGEMENT_API_URL=http://127.0.0.1:4000/api/v1`, `KIOSK_API_URL=http://host.docker.internal:4000/api/v1`, cùng `RVM_MACHINE_ID`, `PET_RULE_ID`, `CAN_RULE_ID` lấy từ database mới, rồi chạy lại `sh deploy/pi/start.sh` và khởi động lại `bravoforest-camera-ai.service`. Điện thoại khách và trang quản trị trong LAN gọi API qua `http://<IP-Pi>:4000/api/v1`.

## Sau mỗi lần pull code

```sh
git pull --ff-only
sh deploy/pi/start.sh
```

Lệnh trên chỉ build và chạy service `rvm-display`. Kiểm tra trạng thái bằng:

```sh
docker compose --env-file deploy/pi/.env -f deploy/pi/docker-compose.yml ps
docker compose --env-file deploy/pi/.env -f deploy/pi/docker-compose.yml logs -f rvm-display
```

Mở giao diện toàn màn hình trong phiên desktop của Pi:

```sh
sh deploy/pi/launch-display.sh
```

Trang web không thể tự bật chế độ toàn màn hình khi bạn gõ URL do giới hạn bảo mật của trình duyệt. Raspberry Pi OS Labwc có thể tự mở kiosk toàn màn hình mỗi lần đăng nhập desktop; cài một lần:

```sh
sh deploy/pi/install-display-autostart.sh
```

Tính năng này cần Pi đăng nhập vào desktop; Labwc sẽ đợi giao diện RVM hoạt động rồi mở Chromium tại `http://127.0.0.1:3002` bằng chế độ kiosk. Tắt tự khởi chạy bằng:

```sh
sh deploy/pi/uninstall-display-autostart.sh
```

Dừng giao diện:

```sh
sh deploy/pi/stop.sh
```

## Bật camera AI và Arduino

Controller hỗ trợ cả sketch gốc `arduino_sorter_test.ino` và sketch [`arduino/bravoforest_rvm/bravoforest_rvm.ino`](arduino/bravoforest_rvm/bravoforest_rvm.ino). Chọn đúng `ARDUINO_PROTOCOL` trong `.env`; không cần nạp lại bo mạch khi dùng sketch gốc. Trên Raspberry Pi OS 64-bit, cài controller một lần:

Với `ARDUINO_PROTOCOL=legacy`, camera cho `clean_pet` và `can` đi xuôi khi vật còn trong khung hình, còn `dirty_pet` và `bottle_cap` đi ngược. Siêu âm được tính cộng dồn: tổng thời gian thấy vật trong lượt đạt `ULTRASONIC_HOLD_SECONDS` (mặc định 0,5 giây) là đủ, mất tín hiệu ngắn hơn `ULTRASONIC_DROPOUT_SECONDS` vẫn tính là còn vật. Chai PET: siêu âm xác nhận là servo quay về phía `SERVO_PET_DIRECTION` (mặc định `LEFT`, phía cảm biến siêu âm). Lon: motor chạy tới khi camera không còn thấy lon, sau đó phải có **cả** siêu âm và cảm biến kim loại phát hiện (kim loại chỉ cần chạm một lần trong lượt hoặc trong `PROXIMITY_MEMORY_SECONDS` trước lượt) thì servo mới quay về phía `SERVO_CAN_DIRECTION` (mặc định `RIGHT`). Chưa đủ thì máy tiếp tục chờ tới `SENSOR_CONFIRM_TIMEOUT_SECONDS` (mặc định 20 giây) rồi báo lỗi thiết bị, ghi rõ cảm biến nào chưa xác nhận. Lượt chỉ được ghi hợp lệ sau khi Uno báo `SERVO:DONE`; servo giữ ở phía phân loại `SERVO_HOLD_MS` (mặc định 1200 ms). Lắp đầu dò sang phía khác thì chỉ đổi hai biến này. Servo tự quay về giữa sau mỗi lần phân loại.

Trạng thái `SIEU AM`, `KIM LOAI` và hướng servo được vẽ ở cuối khung camera và trả trong `GET /health` (trường `sensors`), nên kiosk luôn thấy cảm biến đang báo gì. Nếu màn hình báo `KIM LOAI: CO` khi không có kim loại, đặt `PROXIMITY_INVERT=true`.

Để thử phần cứng khi chưa có máy chủ API, đặt `HARDWARE_TEST=true` rồi khởi động lại `bravoforest-camera-ai.service` và mở `http://127.0.0.1:8765/` trên Pi. Controller chạy đủ chu trình AI → motor → siêu âm/kim loại → servo nhưng không gọi API, không lưu hàng đợi và không cộng điểm. Trả về `HARDWARE_TEST=false` trước khi vận hành.

```sh
sudo apt update
sudo apt install -y python3-venv python3-opencv
# Chỉ cần dòng sau khi dùng camera CSI:
sudo apt install -y python3-picamera2
sh deploy/pi/install-controller.sh
```

Để chạy giao diện kiosk cùng controller camera AI và Arduino:

```sh
sh deploy/pi/arduino-sorter/start.sh
```

Để camera AI chỉ chạy trong thời gian kiosk hoạt động và tự nhả camera khi đóng kiosk, cài dịch vụ người dùng một lần:

```sh
sh deploy/pi/install-camera-ai-service.sh
```

Dùng lối tắt BravoForest trên Pi hoặc `sh deploy/pi/launch-display.sh` để mở kiosk. Lệnh này bật AI camera trước khi mở kiosk, rồi dừng dịch vụ khi đóng cửa sổ kiosk để giải phóng cảm biến cho ứng dụng Camera thông thường. Mở URL kiosk bằng trình duyệt trên một máy khác không thể tự khởi chạy tiến trình camera trên Pi; `127.0.0.1` cũng luôn trỏ tới chính máy đang chạy trình duyệt. Dịch vụ mở luồng tại `http://127.0.0.1:8765/stream.mjpg`; giao diện kiosk chỉ hiển thị luồng AI của Pi, không tự mở camera của máy đang duyệt web. Nếu ứng dụng Camera đang chiếm cảm biến, kiosk báo camera Pi đang bận và tự kết nối lại sau khi ứng dụng đó đóng. Ngược lại, nếu AI đang chiếm cảm biến, ứng dụng Camera sẽ báo thiết bị đang được sử dụng; đóng kiosk để giải phóng camera.

Muốn kiểm tra trạng thái dịch vụ:

```sh
systemctl --user status bravoforest-camera-ai.service
```

Camera thật được dùng độc quyền theo lượt: kiosk AI hoặc ứng dụng Camera Pi. Hai ứng dụng không cùng mở cảm biến; ứng dụng mở sau sẽ báo bận. Khi đóng ứng dụng đang giữ camera, ứng dụng còn lại có thể thử kết nối lại. Cách này không thay đổi model, cấu hình AI hoặc Arduino.

Lệnh này dùng controller sản xuất tại `deploy/pi/controller/main.py`, gửi kết quả được nhận và bị từ chối lên API để ghi database, rồi kiosk đọc lại số lượng và điểm từ database. Với database cũ, hãy chạy các migration RVM trong `database/migrations` theo thứ tự trước khi khởi động controller; controller sẽ kiểm tra các lý do từ chối có thật trong database. Mở giao diện toàn màn hình bằng `sh deploy/pi/launch-display.sh` trong phiên desktop của Pi. Có thể gọi trực tiếp `sh deploy/pi/start-rvm.sh` với cùng kết quả.

`start-camera-ai.sh` đọc cấu hình từ `deploy/pi/.env`. Khi thiếu Arduino, script luôn chuyển sang `CAMERA_ONLY`: camera vẫn có preview nhưng không ghi giao dịch và không cộng điểm. Với phiên vận hành đầy đủ, AI chỉ đưa ra quyết định phân loại; giao dịch hợp lệ chỉ được xếp hàng sau khi Arduino trả về `RESULT ... 1`. Để chủ động chỉ xem camera/model mà không ghi database, đặt `CAMERA_ONLY=true` rồi chạy:

```sh
sh deploy/pi/start-camera-ai.sh
```

Chế độ này chỉ nhận diện và hiển thị bounding box; nó không điều khiển motor, servo hoặc ghi số lượng lên server.
Preview camera-only được phục vụ nội bộ tại `http://127.0.0.1:8765`, phù hợp với desktop Wayland của Raspberry Pi.

Controller chạy foreground để có thể xem log. Nhấn `Ctrl+C` sẽ gửi lệnh `STOP` tới Arduino trước khi thoát. Nếu chỉ muốn giao diện, tiếp tục dùng `sh deploy/pi/start.sh`.

Tài khoản chạy controller cần truy cập được cổng Serial. Trên Raspberry Pi OS thường cấu hình bằng:

```sh
sudo usermod -aG dialout "$USER"
```

Đăng xuất rồi đăng nhập lại sau khi thêm group.

## Model và bộ điều khiển phần cứng

Model triển khai mặc định là NCNN tại `deploy/pi/models/best_ncnn_model`, phù hợp CPU ARM của Pi 4. Camera chạy 640×480, controller chỉ giữ frame mới nhất và suy luận mặc định 3 lần/giây ở `imgsz=320`. Controller chỉ chấp nhận chính xác `clean_pet` và `can`; `dirty_pet`, `bottle_cap` và mọi class khác đều bị trả ra. Giao diện web không chạy inference và không trực tiếp điều khiển GPIO. Xem chi tiết tại [`controller/README.md`](controller/README.md) và [`arduino/README.md`](arduino/README.md).
