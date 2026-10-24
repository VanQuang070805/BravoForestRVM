#!/bin/sh
set -eu

# Chỉ chạy khi volume MariaDB còn trống (cơ chế docker-entrypoint-initdb.d).
# Schema đã gồm các migration trong database/migrations; seed không tạo người dùng,
# giao dịch hay API key.
: "${MARIADB_ROOT_PASSWORD:?MARIADB_ROOT_PASSWORD is required}"

for file in BravoForest.sql seed_reference_data.sql seed_machine_rvm01.sql; do
  echo "BravoForest: nạp $file"
  MYSQL_PWD="$MARIADB_ROOT_PASSWORD" mariadb --protocol=socket --user=root \
    --default-character-set=utf8mb4 < "/bravoforest-database/$file"
done
