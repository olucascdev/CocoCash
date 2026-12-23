#!/usr/bin/env bash
# Sobe o backend Go REAL para o E2E: banco SQLite novo, TRANSCRIBER=mock
# (D-08: MOCK_TRANSCRIPT_FILE controla o texto; "__FAIL__" simula Whisper fora).
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
TMP="$HERE/.tmp"
BACKEND_DIR="$(cd "$HERE/../../backend" && pwd)"
PORT="${E2E_BACKEND_PORT:-18181}"
ORIGIN="${E2E_ORIGIN:-http://localhost:3917}"

rm -rf "$TMP/data" && mkdir -p "$TMP/data"
printf 'quinze reais' > "$TMP/transcript.txt"
(cd "$BACKEND_DIR" && go build -o "$TMP/api" ./cmd/api && go build -o "$TMP/admin" ./cmd/admin)

export APP_ENV=test APP_ORIGIN="$ORIGIN" APP_PORT="$PORT" SQLITE_PATH="$TMP/data/e2e.db" \
  COOKIE_SECURE=false TRANSCRIBER=mock MOCK_TRANSCRIPT_FILE="$TMP/transcript.txt" \
  JWT_SECRET="$(head -c 48 /dev/urandom | base64)" \
  BILLING_PIX_KEY="pix@e2e.test" BILLING_WHATSAPP="5511999999999"

for u in fluxo offline whisper revisao sessao outro demo recibo olho pendurada descarte orfao manual manualoff manualrede hist320 hist360 hist390 ultimas fiado fiadobusca fiadocad despesas; do
  printf '%s\n' 'senha-e2e-12345' | "$TMP/admin" create-user --email "$u@e2e.test" --name "E2E $u" >/dev/null
done
printf '%s\n' 'senha-e2e-12345' | "$TMP/admin" create-user --role admin --email admin@e2e.test --name "E2E admin" >/dev/null
exec "$TMP/api"
