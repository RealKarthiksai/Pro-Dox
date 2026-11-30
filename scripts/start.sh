#!/usr/bin/env bash
# Start the Pro-Dox API (with demo data) and the reader on the first free ports; prints the demo tokens.
# Ctrl+C stops both.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

free_port() {
  local port
  for port in $(seq "$1" "$2"); do
    if ! (exec 3<>"/dev/tcp/localhost/$port") 2>/dev/null; then echo "$port"; return 0; fi
  done
  echo "No free port in $1-$2" >&2
  return 1
}

API_PORT="$(free_port 8000 8010)"
WEB_PORT="$(free_port 3000 3010)"
API_URL="http://127.0.0.1:$API_PORT"
TMP="${TMPDIR:-/tmp}"
OUT_LOG="$(mktemp "$TMP/prodox-api.XXXXXX.out.log")"
ERR_LOG="$(mktemp "$TMP/prodox-api.XXXXXX.err.log")"

API_PID=""
cleanup() {
  if [ -n "$API_PID" ] && kill -0 "$API_PID" 2>/dev/null; then
    echo "==> Stopping API"
    kill "$API_PID" 2>/dev/null || true
    wait "$API_PID" 2>/dev/null || true
  fi
}
trap cleanup EXIT INT TERM

echo "==> Starting API on $API_URL (log: $ERR_LOG)"
(cd "$ROOT/server" && exec uv run prodox serve --demo --port "$API_PORT") >"$OUT_LOG" 2>"$ERR_LOG" &
API_PID=$!

healthy=0
for _ in $(seq 1 120); do
  kill -0 "$API_PID" 2>/dev/null || { echo "The API exited during start-up; see $ERR_LOG" >&2; exit 1; }
  if curl -fsS -o /dev/null "$API_URL/api/health" 2>/dev/null; then healthy=1; break; fi
  sleep 0.5
done
[ "$healthy" -eq 1 ] || { echo "The API did not become healthy within 60 seconds; see $ERR_LOG" >&2; exit 1; }

token() { grep -o "\"$1\": \"[^\"]*\"" "$OUT_LOG" | head -n 1 | cut -d'"' -f4; }
echo
echo "Reader: http://localhost:$WEB_PORT   (paste a token on the start page)"
echo "API:    $API_URL"
for who in alice rita dave; do printf '  %-6s %s\n' "$who" "$(token "$who")"; done
echo "  alice = owner, rita = reviewer, dave = developer"
echo

cd "$ROOT/web"
NEXT_PUBLIC_PRODOX_API="$API_URL" npm run dev -- -p "$WEB_PORT"
