#!/usr/bin/env bash
# One-time setup on a new server: Python venv + agent deps, Node deps for bot and UI,
# config files from the examples. Run from anywhere: APP_ENV=prod ./setup.sh (default stage)
# Needs: Python 3.12 (override with PYTHON=...), Node 20+, npm.

set -euo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd)"
PYTHON="${PYTHON:-python3.12}"
cd "$ROOT"

echo "== Agent: Python venv (agent/venv)"
"$PYTHON" -m venv agent/venv
agent/venv/bin/pip install --upgrade pip
agent/venv/bin/pip install -r agent/requirements.txt

echo "== Bot: Node dependencies"
npm ci

echo "== UI: Node dependencies"
(cd ui && npm ci)

APP_ENV="${APP_ENV:-stage}"   # stage | prod
echo "== Config files ($APP_ENV)"
for pair in "config_$APP_ENV.example.yaml:config_$APP_ENV.yaml" ".env_$APP_ENV.example:.env_$APP_ENV"; do
  src="${pair%%:*}"
  dst="${pair##*:}"
  if [[ -f "$dst" ]]; then
    echo "  $dst exists — kept"
  else
    cp "$src" "$dst"
    echo "  $dst created from $src — fill it in"
  fi
done

mkdir -p logs auth_store media_store

echo "Done. Next: fill config_$APP_ENV.yaml and .env_$APP_ENV, then run ./migrate_db.sh (see docs/DEPLOY.md)."
