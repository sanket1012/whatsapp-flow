#!/usr/bin/env bash
# Create the ReFlow tables in a NEW, empty database and load the reference rows.
# Reads MYSQL_* from config_<APP_ENV>.yaml. Needs the mysql client and the agent venv (./setup.sh).
# Run from anywhere: APP_ENV=prod ./migrate_db.sh (default stage)

set -euo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd)"
MIGRATIONS="$ROOT/agent/migrations"

PY="$ROOT/agent/venv/bin/python"
if [[ ! -x "$PY" ]]; then PY="$(command -v python3)"; fi
command -v mysql >/dev/null || { echo "ERROR: mysql client not installed." >&2; exit 1; }
CONFIG="$ROOT/config_${APP_ENV:-stage}.yaml"
[[ -f "$CONFIG" ]] || { echo "ERROR: $CONFIG not found." >&2; exit 1; }

cfg() { "$PY" -c 'import sys, yaml; print(yaml.safe_load(open(sys.argv[1])).get(sys.argv[2]) or "")' "$CONFIG" "$1"; }

DB="$(cfg MYSQL_DB)"
export MYSQL_PWD="$(cfg MYSQL_PASSWORD)"
MYSQL=(mysql -h "$(cfg MYSQL_HOST)" -P "$(cfg MYSQL_PORT)" -u "$(cfg MYSQL_USER)" --default-character-set=utf8mb4)

if [[ -z "$("${MYSQL[@]}" -N -e "SELECT SCHEMA_NAME FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = '$DB'")" ]]; then
  echo "Creating database $DB"
  "${MYSQL[@]}" -e "CREATE DATABASE \`$DB\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci"
fi

existing="$("${MYSQL[@]}" -N -e "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema = '$DB'")"
if [[ "$existing" != "0" ]]; then
  echo "ERROR: $DB already has $existing tables — this script is for a new database only." >&2
  exit 1
fi

echo "Creating tables (000_schema.sql)"
"${MYSQL[@]}" "$DB" < "$MIGRATIONS/000_schema.sql"
echo "Loading reference rows (000_seed.sql)"
"${MYSQL[@]}" "$DB" < "$MIGRATIONS/000_seed.sql"

echo "Done: $("${MYSQL[@]}" -N -e "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema = '$DB'") tables/views in $DB."
