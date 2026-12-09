#!/usr/bin/env bash
# Runs the agent, the WhatsApp bot and the portal UI in one container.
# - Agent or UI exits -> container exits (restart policy brings it back).
# - Bot exits         -> restarted after 3s. The portal's "Stop bot" kills it and clears auth_store,
#                        so the restarted bot comes up waiting for a fresh QR scan.

set -euo pipefail
cd /app

APP_ENV="${APP_ENV:-stage}"
# config_<APP_ENV>.yaml is generated from docker/config.template.yaml + the env (.env.default).
node docker/render-config.mjs

# Gmail OAuth files are copied in, not bind-mounted: the agent rewrites token.json on refresh
if [[ -d /run/secrets/gmail ]]; then
  for f in credentials.json token.json; do
    if [[ -f "/run/secrets/gmail/$f" && ! -f "agent/email_agent/$f" ]]; then
      cp "/run/secrets/gmail/$f" agent/email_agent/
    fi
  done
fi

# config/ is a volume (bot and UI write connected groups there); seed missing files on first run
mkdir -p config auth_store media_store message_cache sellers logs
for f in /opt/seed/config/*; do
  [[ -e "config/$(basename "$f")" ]] || cp "$f" config/
done

echo "Starting aicomm-mp agent on port ${AGENT_PORT:-8000} (APP_ENV=$APP_ENV)..."
(cd agent && exec python -m uvicorn main:app --host 0.0.0.0 --port "${AGENT_PORT:-8000}") &
agent_pid=$!

(
  trap 'kill -TERM "$child" 2>/dev/null; wait "$child"; exit 0' TERM INT
  while true; do
    echo "Starting WhatsApp bot..."
    node src/index.js &
    child=$!
    wait "$child" || true
    echo "WhatsApp bot exited; restarting in 3s..."
    sleep 3
  done
) &
bot_pid=$!

echo "Starting aicomm-mp portal on port ${UI_PORT:-3000}..."
(cd ui && exec node node_modules/next/dist/bin/next start --port "${UI_PORT:-3000}") &
ui_pid=$!

stop() { kill -TERM "$agent_pid" "$bot_pid" "$ui_pid" 2>/dev/null || true; }
trap stop TERM INT

set +e
wait -n "$agent_pid" "$bot_pid" "$ui_pid"
code=$?
stop
wait
exit "$code"
