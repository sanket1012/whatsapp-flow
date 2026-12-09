#!/usr/bin/env bash
# Start the WhatsApp bot (Baileys); its control API listens on port 3001.
# First start: scan the QR code printed here with the WhatsApp account. The session is kept
# in auth_store/ — keep that folder across restarts. Groups are added later from the Connect page.

set -euo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd)"
cd "$ROOT"

export APP_ENV="${APP_ENV:-stage}"   # stage | prod: picks .env_<env> and config/default_<env>.yaml
if [[ ! -f ".env_$APP_ENV" ]]; then
  echo "ERROR: $ROOT/.env_$APP_ENV not found. Copy .env_$APP_ENV.example and fill it in." >&2
  exit 1
fi

if [[ ! -d node_modules/@whiskeysockets/baileys ]]; then npm ci; fi
mkdir -p auth_store media_store logs

echo "Starting WhatsApp bot..."
exec node src/index.js
