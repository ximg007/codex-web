#!/bin/bash
# Start Codex Web in dev mode: launches codex-gateway (attached to managed daemon) + Vite dev server
set -e

GATEWAY_PORT="${GATEWAY_PORT:-8099}"
WEB_PORT="${WEB_PORT:-5180}"

cd "$(dirname "$0")"

# Check if node_modules exist
if [ ! -d "node_modules" ]; then
  echo "Installing dependencies..."
  npm install
fi

echo "Starting Codex Web Gateway on http://127.0.0.1:${GATEWAY_PORT}..."
PORT="$GATEWAY_PORT" ALLOWED_ORIGIN_PORTS="${GATEWAY_PORT},${WEB_PORT}" node server.mjs &
GW_PID=$!

# Trap to stop gateway cleanly on exit
trap "kill $GW_PID 2>/dev/null; exit" INT TERM EXIT

sleep 1

echo "Starting Vite dev server on http://127.0.0.1:${WEB_PORT}..."
GATEWAY_PORT="$GATEWAY_PORT" npx vite --port "$WEB_PORT"
