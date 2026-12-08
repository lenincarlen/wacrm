#!/usr/bin/env bash
# Apply supabase/migrations/*.sql to a self-hosted Supabase whose Postgres
# runs in Docker on this host (plain docker compose or Dokploy).
#
# Run it ON THE VPS, from a checkout of this repo:
#
#   bash deploy/apply-migrations.sh            # apply pending migrations
#   DRY_RUN=1 bash deploy/apply-migrations.sh  # only list what would run
#
# Optional environment:
#   DB_CONTAINER    Postgres container name (auto-detected when unset)
#   DB_USER         role to run migrations as (default: postgres)
#   MIGRATIONS_DIR  default: <repo>/supabase/migrations
#   DRY_RUN=1       list pending migrations without applying them
#
# Applied migrations are recorded in supabase_migrations.schema_migrations,
# the same table the Supabase CLI uses, so re-running is safe: only new
# files are applied. Each file runs in its own transaction; on the first
# error the script stops and that file is not recorded.
#
# The database password never leaves the container: psql reads the
# container's own POSTGRES_PASSWORD.
set -euo pipefail

REPO_DIR=$(cd "$(dirname "$0")/.." && pwd)
MIGRATIONS_DIR=${MIGRATIONS_DIR:-$REPO_DIR/supabase/migrations}
DB_USER=${DB_USER:-postgres}
DRY_RUN=${DRY_RUN:-0}
DB_CONTAINER=${DB_CONTAINER:-}

die() { echo "error: $*" >&2; exit 1; }

command -v docker >/dev/null || die "docker not found"
[ -d "$MIGRATIONS_DIR" ] || die "migrations dir not found: $MIGRATIONS_DIR"

if [ -z "$DB_CONTAINER" ]; then
  # Official compose names it supabase-db; Dokploy/compose projects use
  # <project>-db-<n>. Only consider containers running a supabase/postgres image.
  candidates=$(docker ps --format '{{.Names}} {{.Image}}' \
    | awk '$2 ~ /^supabase\/postgres:/ {print $1}')
  count=$(printf '%s\n' "$candidates" | grep -c . || true)
  [ "$count" -eq 1 ] || die "found $count supabase/postgres containers; set DB_CONTAINER. Candidates:
$candidates"
  DB_CONTAINER=$candidates
fi
echo "Database container: $DB_CONTAINER (role: $DB_USER)"

# psql inside the container. Extra args are passed through.
run_psql() {
  docker exec -i "$DB_CONTAINER" sh -c \
    'PGPASSWORD="$POSTGRES_PASSWORD" exec psql -h localhost -U "$0" -d postgres -X -q -v ON_ERROR_STOP=1 "$@"' \
    "$DB_USER" "$@"
}

run_psql -c "SELECT 1" >/dev/null || die "cannot connect to Postgres as $DB_USER"

run_psql <<'SQL'
SET client_min_messages = warning;
CREATE SCHEMA IF NOT EXISTS supabase_migrations;
CREATE TABLE IF NOT EXISTS supabase_migrations.schema_migrations (
  version    text PRIMARY KEY,
  statements text[],
  name       text
);
SQL

applied=$(run_psql -At -c "SELECT version FROM supabase_migrations.schema_migrations")

pending=0
done_count=0
for file in "$MIGRATIONS_DIR"/*.sql; do
  base=$(basename "$file" .sql)
  [[ $base =~ ^([0-9]+)_([a-z0-9_]+)$ ]] || die "unexpected migration file name: $base.sql"
  version=${BASH_REMATCH[1]}
  name=${BASH_REMATCH[2]}

  if grep -qx "$version" <<<"$applied"; then
    continue
  fi
  pending=$((pending + 1))

  if [ "$DRY_RUN" = "1" ]; then
    echo "pending: $base.sql"
    continue
  fi

  echo "applying: $base.sql"
  {
    printf 'SET client_min_messages = warning;\n'
    cat "$file"
    printf '\n;\nINSERT INTO supabase_migrations.schema_migrations (version, name) VALUES (%s, %s);\n' \
      "'$version'" "'$name'"
  } | run_psql --single-transaction \
    || die "$base.sql failed; nothing from that file was applied. Fix it and re-run."
  done_count=$((done_count + 1))
done

if [ "$DRY_RUN" = "1" ]; then
  echo "$pending pending migration(s)."
else
  echo "Applied $done_count migration(s). Database is up to date."
fi
