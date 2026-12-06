#!/usr/bin/env bash
set -u

LIVE_URL="https://kaioph64.github.io/Kaffeekasse-Schicht-4/"
PROJECT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
LOCAL_PORT="8080"
LOCAL_URL="http://127.0.0.1:${LOCAL_PORT}/"

open_url() {
  local target="$1"
  if command -v xdg-open >/dev/null 2>&1; then
    xdg-open "$target" >/dev/null 2>&1 &
  elif command -v google-chrome >/dev/null 2>&1; then
    google-chrome --app="$target" >/dev/null 2>&1 &
  elif command -v firefox >/dev/null 2>&1; then
    firefox "$target" >/dev/null 2>&1 &
  fi
}

if curl -fsSIL --max-time 4 "$LIVE_URL" >/dev/null 2>&1; then
  open_url "$LIVE_URL"
elif command -v python3 >/dev/null 2>&1 && [ -f "$PROJECT_DIR/index.html" ]; then
  if ! curl -fsS --max-time 2 "$LOCAL_URL" >/dev/null 2>&1; then
    nohup python3 -m http.server "$LOCAL_PORT" --directory "$PROJECT_DIR" --bind 127.0.0.1 >/tmp/kaffeekasse-local.log 2>&1 &
    sleep 1
  fi
  open_url "$LOCAL_URL"
else
  open_url "$LIVE_URL"
fi
