#!/usr/bin/env bash
# Start the ReFlow UI (Next.js production server) on port 3000.
# Builds first when there is no build yet; BUILD=1 ./start_ui.sh forces a rebuild (after pulling new code,
# or after changing APP_ENV / NEXT_PUBLIC_API_URL, which the build bakes in).

set -euo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd)"
PORT="${UI_PORT:-3000}"
cd "$ROOT/ui"

export APP_ENV="${APP_ENV:-stage}"   # stage | prod: picks config_<env>.yaml and .env_<env>
for f in "config_$APP_ENV.yaml" ".env_$APP_ENV"; do
  if [[ ! -f "$ROOT/$f" ]]; then
    echo "ERROR: $ROOT/$f not found. Copy its .example template and fill it in." >&2
    exit 1
  fi
done

if [[ ! -x node_modules/.bin/next ]]; then npm ci; fi
if [[ "${BUILD:-0}" == "1" || ! -f .next/BUILD_ID ]]; then npm run build; fi

echo "Starting ReFlow UI on port $PORT..."
exec node_modules/.bin/next start --port "$PORT"
