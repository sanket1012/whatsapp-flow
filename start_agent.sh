#!/usr/bin/env bash
# Start the ReFlow agent (FastAPI + Gmail poller) on port 8000.
# Run from anywhere: ./start_agent.sh      DEV=1 ./start_agent.sh enables auto-reload.

set -euo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd)"
PORT="${AGENT_PORT:-8000}"
AGENT_DIR="$ROOT/agent"

# Python: $PYTHON, else agent/venv (setup.sh), else agent/venv_email (dev box), else python3
if [[ -z "${PYTHON:-}" ]]; then
  for candidate in "$AGENT_DIR/venv/bin/python" "$AGENT_DIR/venv_email/bin/python"; do
    if [[ -x "$candidate" ]]; then PYTHON="$candidate"; break; fi
  done
fi
PYTHON="${PYTHON:-$(command -v python3)}"

export APP_ENV="${APP_ENV:-stage}"   # stage | prod: picks config_<env>.yaml and .env_<env>
if [[ ! -f "$ROOT/config_$APP_ENV.yaml" ]]; then
  echo "ERROR: $ROOT/config_$APP_ENV.yaml not found. Copy config_$APP_ENV.example.yaml and fill it in." >&2
  exit 1
fi

# Check port is free
if lsof -iTCP:"$PORT" -sTCP:LISTEN &>/dev/null; then
  echo "ERROR: Port $PORT is already in use. Kill the existing process or set AGENT_PORT." >&2
  exit 1
fi

RELOAD=""
if [[ "${DEV:-0}" == "1" ]]; then RELOAD="--reload"; fi

echo "Starting ReFlow agent on port $PORT (python: $PYTHON)..."
cd "$AGENT_DIR"
exec "$PYTHON" -m uvicorn main:app --host 0.0.0.0 --port "$PORT" $RELOAD
