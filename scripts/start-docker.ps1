<#
.SYNOPSIS
  Khởi chạy toàn bộ cụm Docker BravoForest từ mã nguồn sạch sau khi git clone / git pull.
  Tự động:
    1. Sinh infrastructure/.env.server (nếu chưa có)
    2. Sinh chứng chỉ tự ký HTTPS LAN infrastructure/certs-lan/ (nếu chưa có)
    3. Build toàn bộ Docker images (api, worker, customer-web, admin-web) và chạy cụm 7 container
       (MariaDB 11.4 tự nạp toàn bộ 45 bảng + 11 View + seed tham chiếu + RVM-01 khi volume trống).
#>
param(
    [switch]$Rebuild,
    [switch]$ResetVolumes
)

$ErrorActionPreference = 'Stop'
$RepoRoot = Resolve-Path (Join-Path $PSScriptRoot '..')
Set-Location $RepoRoot

Write-Host "`n=== BRAVOFOREST DOCKER QUICKSTART ===" -ForegroundColor Cyan

# 1. Kiểm tra Docker
docker info *> $null
if ($LASTEXITCODE -ne 0) {
    throw "Docker Desktop chưa chạy. Hãy mở Docker Desktop rồi chạy lại script này."
}

# 2. Tạo infrastructure/.env.server nếu chưa có
$envFile = Join-Path $RepoRoot 'infrastructure\.env.server'
if (-not (Test-Path $envFile)) {
    Write-Host "[1/4] Sinh file cấu hình bí mật infrastructure/.env.server..." -ForegroundColor Yellow
    node infrastructure/scripts/create-server-env.mjs
    if ($LASTEXITCODE -ne 0) { throw "Không thể chạy create-server-env.mjs. Kiểm tra Node.js đã cài chưa." }
    Write-Host "      -> Đã tạo infrastructure/.env.server. (Bạn có thể điền thêm SMTP_USER/SMTP_PASSWORD để gửi OTP Gmail thật, hoặc đặt DEV_OTP_LOGGING=true để xem OTP trong log API)." -ForegroundColor Gray
} else {
    Write-Host "[1/4] Đã có infrastructure/.env.server -> giữ nguyên." -ForegroundColor Green
}

# 3. Tạo chứng chỉ tự ký HTTPS LAN nếu chưa có (cần cho web-proxy cổng 3443)
$certDir  = Join-Path $RepoRoot 'infrastructure\certs-lan'
$certFile = Join-Path $certDir 'cert.pem'
$keyFile  = Join-Path $certDir 'key.pem'
if (-not ((Test-Path $certFile) -and (Test-Path $keyFile))) {
    Write-Host "[2/4] Tạo chứng chỉ HTTPS tự ký tại infrastructure/certs-lan/..." -ForegroundColor Yellow
    New-Item -ItemType Directory -Force -Path $certDir | Out-Null
    $san = "DNS:localhost,DNS:$($env:COMPUTERNAME).local,IP:127.0.0.1"
    $opensslCmd = Get-Command openssl -ErrorAction SilentlyContinue
    if ($opensslCmd) {
        & openssl req -x509 -newkey rsa:2048 -nodes -days 825 `
            -keyout $keyFile -out $certFile `
            -subj "/CN=localhost/O=BravoForest LAN" `
            -addext "subjectAltName=$san" `
            -addext "extendedKeyUsage=serverAuth" 2>$null
    } else {
        # Fallback dùng container alpine/openssl (không cần cài openssl trên Windows)
        $mountPath = (Resolve-Path $certDir).Path
        docker run --rm -v "${mountPath}:/certs" alpine/openssl req -x509 -newkey rsa:2048 -nodes -days 825 `
            -keyout /certs/key.pem -out /certs/cert.pem `
            -subj "/CN=localhost/O=BravoForest LAN" `
            -addext "subjectAltName=$san" `
            -addext "extendedKeyUsage=serverAuth"
    }
    if ($LASTEXITCODE -ne 0) { throw "Không thể tạo chứng chỉ HTTPS tự ký." }
    Write-Host "      -> Đã tạo cert.pem & key.pem thành công." -ForegroundColor Green
} else {
    Write-Host "[2/4] Đã có chứng chỉ HTTPS tại infrastructure/certs-lan/ -> giữ nguyên." -ForegroundColor Green
}

# 4. Reset volumes nếu người dùng yêu cầu làm mới DB hoàn toàn
$composeArgs = @('--env-file', 'infrastructure/.env.server', '-f', 'infrastructure/docker-compose.server.yml')
if ($ResetVolumes) {
    Write-Host "[3/4] Đang xóa container & volume cũ để nạp lại MariaDB sạch từ đầu..." -ForegroundColor Yellow
    docker compose @composeArgs down -v
}

# 5. Build và khởi chạy toàn bộ cụm server
Write-Host "[3/4] Build images và khởi chạy cụm Docker BravoForest..." -ForegroundColor Yellow
$upArgs = @('up', '-d', '--build')
if ($Rebuild) {
    docker compose @composeArgs build --no-cache
    if ($LASTEXITCODE -ne 0) { throw "Docker build thất bại." }
}
docker compose @composeArgs @upArgs
if ($LASTEXITCODE -ne 0) { throw "Docker compose up thất bại." }

# 6. Chờ API sẵn sàng
Write-Host "[4/4] Đang kiểm tra trạng thái sẵn sàng của API..." -ForegroundColor Yellow
$ready = $false
for ($i = 0; $i -lt 30; $i++) {
    try {
        $resp = Invoke-WebRequest -Uri 'http://localhost:4000/api/v1/health/ready' -UseBasicParsing -TimeoutSec 3
        if ($resp.StatusCode -eq 200) { $ready = $true; break }
    } catch {}
    Start-Sleep -Seconds 2
}

docker compose @composeArgs ps
Write-Host ""
if ($ready) {
    Write-Host "=== HỆ THỐNG ĐÃ SẴN SÀNG! ===" -ForegroundColor Green
} else {
    Write-Host "=== CONTAINERS ĐÃ KHỞI CHẠY (API đang khởi động thêm, kiểm tra bằng: docker compose ... logs -f api) ===" -ForegroundColor Yellow
}
Write-Host "  - Customer Web + Family Bank : http://localhost:3000  (HTTPS quét QR: https://localhost:3443)"
Write-Host "  - Admin Web                  : http://localhost:3001"
Write-Host "  - REST API & Swagger Docs    : http://localhost:4000/api/docs"
Write-Host ""
Write-Host "Bước tiếp theo (chỉ làm 1 lần khi tạo DB mới):" -ForegroundColor Cyan
Write-Host "  1) Tạo/đặt mật khẩu tài khoản Admin:"
Write-Host "     docker compose --env-file infrastructure/.env.server -f infrastructure/docker-compose.server.yml exec api node dist/scripts/set-admin-password.js --email admin@bravoforest.vn"
Write-Host "  2) (Tùy chọn) Chạy thêm màn hình RVM Kiosk (:3002): xem hướng dẫn trong DOCKER_QUICKSTART.md"
