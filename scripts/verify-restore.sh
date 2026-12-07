#!/usr/bin/env bash
set -euo pipefail

BACKUP_FILE="${1:-}"
CONTAINER_NAME="${POSTGRES_CONTAINER:-manasvi-foods-postgres}"
PG_USER="${POSTGRES_USER:-canteen}"
TEMP_DB="manasvi_restore_verify"

if [ -z "$BACKUP_FILE" ]; then
  BACKUP_FILE="$(ls -t ./backups/manasvi_foods_*.sql* 2>/dev/null | head -n 1 || true)"
fi

if [ -z "$BACKUP_FILE" ] || [ ! -f "$BACKUP_FILE" ]; then
  echo "[RestoreTest] No backup file found." >&2
  exit 1
fi

echo "[RestoreTest] Verifying backup: $BACKUP_FILE"
docker exec "$CONTAINER_NAME" psql -U "$PG_USER" -d postgres -c "DROP DATABASE IF EXISTS ${TEMP_DB};"
docker exec "$CONTAINER_NAME" psql -U "$PG_USER" -d postgres -c "CREATE DATABASE ${TEMP_DB};"

if [[ "$BACKUP_FILE" == *.gz ]]; then
  gunzip -c "$BACKUP_FILE" | docker exec -i "$CONTAINER_NAME" psql -U "$PG_USER" -d "$TEMP_DB" >/dev/null
else
  docker exec -i "$CONTAINER_NAME" psql -U "$PG_USER" -d "$TEMP_DB" < "$BACKUP_FILE" >/dev/null
fi

docker exec "$CONTAINER_NAME" psql -U "$PG_USER" -d "$TEMP_DB" -c "SELECT COUNT(*) AS tenants FROM tenants; SELECT COUNT(*) AS menu_items FROM menu_items;"
docker exec "$CONTAINER_NAME" psql -U "$PG_USER" -d postgres -c "DROP DATABASE IF EXISTS ${TEMP_DB};"
echo "[RestoreTest] PASSED."
