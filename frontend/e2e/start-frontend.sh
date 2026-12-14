#!/usr/bin/env bash
# Sobe o BUILD DE PRODUÇÃO (output standalone = runtime do container).
# BACKEND_INTERNAL_URL é lido em runtime pelo proxy /api.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
APP="$(cd "$HERE/.." && pwd)"
cd "$APP"
if [ "${E2E_SKIP_BUILD:-}" != "1" ] || [ ! -f .next/standalone/server.js ]; then
  npm run build
fi
cp -r public .next/standalone/
rm -rf .next/standalone/.next/static && cp -r .next/static .next/standalone/.next/
export BACKEND_INTERNAL_URL="http://127.0.0.1:${E2E_BACKEND_PORT:-18181}"
export PORT="${E2E_PORT:-3917}" HOSTNAME=127.0.0.1 NODE_ENV=production
exec node .next/standalone/server.js
