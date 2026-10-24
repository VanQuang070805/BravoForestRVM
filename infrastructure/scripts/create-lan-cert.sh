#!/usr/bin/env sh
set -eu

# Chứng chỉ tự ký cho cổng HTTPS 3443 của docker-compose.server.yml. Trình duyệt điện
# thoại chỉ cho dùng camera (quét QR kiosk) trên trang https, nên trang khách hàng
# cần cổng này. Chạy lại để thêm IP mới vào chứng chỉ sau khi đổi mạng (không bắt buộc:
# chứng chỉ tự ký luôn hiện cảnh báo một lần, chấp nhận là dùng được).
script_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
cert_dir="$script_dir/../certs-lan"
mkdir -p "$cert_dir"

host_name=$(hostname)
san="DNS:${host_name}.local,DNS:localhost,IP:127.0.0.1"
for ip in $(hostname -I 2>/dev/null); do
  case "$ip" in
    *:*) ;;
    *) san="$san,IP:$ip" ;;
  esac
done

openssl req -x509 -newkey rsa:2048 -nodes -days 825 \
  -keyout "$cert_dir/key.pem" -out "$cert_dir/cert.pem" \
  -subj "/CN=${host_name}.local/O=BravoForest LAN" \
  -addext "subjectAltName=$san" \
  -addext "extendedKeyUsage=serverAuth" 2>/dev/null
chmod 600 "$cert_dir/key.pem"
echo "Đã tạo $cert_dir/cert.pem cho: $san"
