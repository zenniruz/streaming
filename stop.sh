#!/usr/bin/env bash
# stop.sh — stop the whole stack (keeps Android data + uploads).
set -euo pipefail
REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$REPO_DIR"

# Same docker-group caveat as start.sh: re-elevate if needed.
if ! docker info >/dev/null 2>&1 && [ "$(id -u)" -ne 0 ] && sudo -n true 2>/dev/null; then
  exec sudo --preserve-env=PATH bash "$0" "$@"
fi

if command -v systemctl >/dev/null 2>&1 && [ -f /etc/systemd/system/streaming-app.service ]; then
  systemctl stop streaming-app 2>/dev/null || true
fi
if [ -f data/app.pid ] && kill -0 "$(cat data/app.pid)" 2>/dev/null; then
  kill "$(cat data/app.pid)" 2>/dev/null || true
  rm -f data/app.pid
fi

if docker compose version >/dev/null 2>&1; then DC="docker compose"; else DC="docker-compose"; fi
$DC down 2>/dev/null || true

echo "Stopped. (Android data kept in ./data — start again with ./start.sh)"
