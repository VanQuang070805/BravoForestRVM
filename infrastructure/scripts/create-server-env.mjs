#!/usr/bin/env node
// Tạo infrastructure/.env.server với bí mật ngẫu nhiên cho docker-compose.server.yml.
// Không ghi đè file đã có: đổi mật khẩu MariaDB sau khi volume đã khởi tạo sẽ làm API mất kết nối.
import { randomBytes } from 'node:crypto';
import { existsSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const target = join(dirname(fileURLToPath(import.meta.url)), '..', '.env.server');
if (existsSync(target)) {
  console.log(`Đã có ${target}; giữ nguyên.`);
  process.exit(0);
}

const secret = (bytes) => randomBytes(bytes).toString('base64url');
const lines = [
  '# Sinh bởi infrastructure/scripts/create-server-env.mjs. Không commit file này.',
  'MARIADB_USER=bravoforest_app',
  `MARIADB_PASSWORD=${secret(24)}`,
  `MARIADB_ROOT_PASSWORD=${secret(24)}`,
  `REDIS_PASSWORD=${secret(24)}`,
  `JWT_ACCESS_SECRET=${secret(48)}`,
  `JWT_REFRESH_SECRET=${secret(48)}`,
  'JWT_ACCESS_TTL=15m',
  'JWT_REFRESH_TTL_SECONDS=2592000',
  `ENCRYPTION_KEY_BASE64=${randomBytes(32).toString('base64')}`,
  // IP LAN riêng ở cổng 3000-3002 đã được API chấp nhận; tên mDNS phải liệt kê ở đây.
  'CORS_ORIGINS=http://localhost:3000,http://localhost:3001,http://localhost:3002,'
    + 'http://raspberrypi.local:3000,http://raspberrypi.local:3001,http://raspberrypi.local:3002',
  'TRUST_PROXY=1',
  'DEV_OTP_LOGGING=false',
  'GOOGLE_MAPS_SERVER_API_KEY=',
  'PARTNER_API_ALLOWED_HOSTS=',
  'SMTP_HOST=',
  'SMTP_PORT=587',
  'SMTP_SECURE=false',
  'SMTP_USER=',
  'SMTP_PASSWORD=',
  'SMTP_FROM=',
  '',
];
writeFileSync(target, lines.join('\n'), { mode: 0o600 });
console.log(`Đã tạo ${target}`);
