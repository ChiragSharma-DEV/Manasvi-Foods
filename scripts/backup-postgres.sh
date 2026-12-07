#!/usr/bin/env bash
set -euo pipefail

BACKUP_DIR="${BACKUP_DIR:-./backups}"
CONTAINER_NAME="${POSTGRES_CONTAINER:-manasvi-foods-postgres}"
PG_USER="${POSTGRES_USER:-canteen}"
PG_DB="${POSTGRES_DB:-canteen_db}"
RETENTION_DAYS="${RETENTION_DAYS:-14}"

mkdir -p "$BACKUP_DIR"
STAMP="$(date -u +%Y%m%d_%H%M%S)"
OUT_FILE="${BACKUP_DIR}/manasvi_foods_${STAMP}.sql.gz"

echo "[Backup] Dumping ${PG_DB} from ${CONTAINER_NAME} -> ${OUT_FILE}"
docker exec "$CONTAINER_NAME" pg_dump -U "$PG_USER" -d "$PG_DB" --no-owner --no-privileges | gzip > "$OUT_FILE"

echo "[Backup] Pruning backups older than ${RETENTION_DAYS} days"
find "$BACKUP_DIR" -type f -name "manasvi_foods_*.sql.gz" -mtime +"$RETENTION_DAYS" -delete || true

ls -lh "$OUT_FILE"
echo "[Backup] Done."
