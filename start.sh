#!/bin/bash
# Start Codex Web: launches app-server + Vite dev server
set -e

APP_SERVER_PORT="${APP_SERVER_PORT:-8099}"
WEB_PORT="${WEB_PORT:-5180}"

echo "Starting Codex app-server on ws://127.0.0.1:${APP_SERVER_PORT}..."
codex app-server --listen "ws://127.0.0.1:${APP_SERVER_PORT}" &
APP_PID=$!

# Trap to kill app-server on exit
trap "kill $APP_PID 2>/dev/null; exit" INT TERM EXIT

# Wait for app-server to be ready
sleep 1.5

echo "Starting Vite dev server on http://127.0.0.1:${WEB_PORT}..."
cd "$(dirname "$0")"

# Check if node_modules exist
if [ ! -d "node_modules" ]; then
  echo "Installing dependencies..."
  npm install
fi

# Start Vite (it proxies /ws to the app-server)
npx vite --port "$WEB_PORT"
