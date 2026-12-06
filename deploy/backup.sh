#!/bin/sh
# ============================================================
# Daily backup of the self-hosted Supabase stack:
#   - the Postgres database (pg_dump, custom format), and
#   - the Storage files (chat attachments, flow media, avatars).
#
# Usage (as a user allowed to run docker):
#   SUPABASE_DIR=/opt/supabase-project BACKUP_DIR=/opt/backups sh backup.sh
#
# Optional:
#   KEEP_DAYS=14            days of local backups to keep (default 14)
#   PGUSER=supabase_admin   database user for pg_dump (default supabase_admin)
#   RCLONE_REMOTE=remote:path   also copy each backup off the server with
#                               rclone (strongly recommended: a backup that
#                               only lives on the same VPS dies with it)
#
# Cron example (every day at 03:30):
#   30 3 * * * SUPABASE_DIR=/opt/supabase-project BACKUP_DIR=/opt/backups sh /opt/wacrm/deploy/backup.sh >> /var/log/wacrm-backup.log 2>&1
#
# Test a restore at least once (see docs/despliegue-vps.md).
# ============================================================
set -eu

: "${SUPABASE_DIR:?set SUPABASE_DIR to the Supabase docker directory}"
: "${BACKUP_DIR:?set BACKUP_DIR to the folder that stores backups}"
KEEP_DAYS="${KEEP_DAYS:-14}"
PGUSER="${PGUSER:-supabase_admin}"
DB_CONTAINER="${DB_CONTAINER:-supabase-db}"

case "$BACKUP_DIR" in
  / | /home | /opt | /var | /root) echo "[backup] refusing BACKUP_DIR=$BACKUP_DIR" >&2; exit 1 ;;
esac

# The database password lives in Supabase's own .env.
POSTGRES_PASSWORD="$(grep -E '^POSTGRES_PASSWORD=' "$SUPABASE_DIR/.env" | head -n 1 | cut -d= -f2-)"
if [ -z "$POSTGRES_PASSWORD" ]; then
  echo "[backup] POSTGRES_PASSWORD not found in $SUPABASE_DIR/.env" >&2
  exit 1
fi

STAMP="$(date +%Y%m%d-%H%M%S)"
mkdir -p "$BACKUP_DIR"

DB_FILE="$BACKUP_DIR/db-$STAMP.dump"
docker exec -e PGPASSWORD="$POSTGRES_PASSWORD" "$DB_CONTAINER" \
  pg_dump -h localhost -U "$PGUSER" -d postgres -Fc > "$DB_FILE"
echo "[backup] database → $DB_FILE ($(du -h "$DB_FILE" | cut -f1))"

STORAGE_FILE="$BACKUP_DIR/storage-$STAMP.tar.gz"
tar -czf "$STORAGE_FILE" -C "$SUPABASE_DIR/volumes" storage
echo "[backup] storage  → $STORAGE_FILE ($(du -h "$STORAGE_FILE" | cut -f1))"

if [ -n "${RCLONE_REMOTE:-}" ]; then
  rclone copy "$DB_FILE" "$RCLONE_REMOTE"
  rclone copy "$STORAGE_FILE" "$RCLONE_REMOTE"
  echo "[backup] copied to $RCLONE_REMOTE"
fi

# Prune local backups older than KEEP_DAYS (only files this script made).
find "$BACKUP_DIR" -maxdepth 1 -type f \( -name 'db-*.dump' -o -name 'storage-*.tar.gz' \) \
  -mtime +"$KEEP_DAYS" -print -exec rm -f {} \;

echo "[backup] done"
