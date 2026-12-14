#!/usr/bin/env bash
# start.sh — command 2: bring the whole stack up.
#   ./start.sh
set -euo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$REPO_DIR"

log()  { printf '\n\033[1;36m==> %s\033[0m\n' "$1"; }
ok()   { printf '  \033[32mOK\033[0m %s\n' "$1"; }
warn() { printf '  \033[33mWARN\033[0m %s\n' "$1"; }
die()  { printf '  \033[31mERROR:\033[0m %s\n' "$1" >&2; exit 1; }

# Load .env defaults for display in this script
if [ -f .env ]; then set -a; . ./.env; set +a; fi
APP_PORT="${APP_PORT:-3000}"

# Docker group membership (granted by setup.sh) only applies to NEW login
# sessions. If this shell can't reach the docker daemon but passwordless sudo
# can (standard on EC2), re-run this script elevated — one command still.
if ! docker info >/dev/null 2>&1; then
  if [ "$(id -u)" -ne 0 ] && sudo -n true 2>/dev/null; then
    echo "(docker needs root in this shell — re-running with sudo)"
    exec sudo --preserve-env=PATH bash "$0" "$@"
  elif [ "$(id -u)" -ne 0 ]; then
    echo "NOTE: your user is now in the 'docker' group, but this session is not." >&2
    echo "      Run one of:   newgrp docker     |     sudo ./start.sh" >&2
    exit 1
  fi
fi

log "Binder"
/usr/local/sbin/redroid-binder-setup.sh 2>/dev/null \
  || { modprobe binder_linux devices="binder,hwbinder,vndbinder" 2>/dev/null || true; }
ok "binder ready"

log "Containers (redroid + ws-scrcpy)"
if docker compose version >/dev/null 2>&1; then DC="docker compose"; else DC="docker-compose"; fi
$DC up -d
ok "containers running"

log "Waiting for Android + stream server"
STREAM_OK=0
for i in $(seq 1 75); do
  if curl -sf -m 3 "http://127.0.0.1:8000/stream/" >/dev/null 2>&1; then
    STREAM_OK=1; break
  fi
  sleep 4
done
if [ "$STREAM_OK" -eq 1 ]; then
  ok "ws-scrcpy answering on :8000/stream"
else
  warn "ws-scrcpy not up yet after ~5 min — check: docker logs redroid; docker logs ws-scrcpy"
fi

log "Launcher app"
if curl -sf -m 2 "http://127.0.0.1:${APP_PORT}/api/status" >/dev/null 2>&1; then
  ok "already running on :${APP_PORT}"
elif [ "$(id -u)" -eq 0 ] && command -v systemctl >/dev/null 2>&1 && [ -f /etc/systemd/system/streaming-app.service ]; then
  systemctl restart streaming-app
  sleep 1
  if systemctl is-active --quiet streaming-app; then
    ok "streaming-app.service active"
  else
    warn "service failed — see: journalctl -u streaming-app -n 50"
    ( cd server && nohup node index.js > "$REPO_DIR/data/app.log" 2>&1 & echo $! > "$REPO_DIR/data/app.pid" )
    disown || true
  fi
else
  ( cd server && nohup node index.js > "$REPO_DIR/data/app.log" 2>&1 & echo $! > "$REPO_DIR/data/app.pid" )
  disown || true
  ok "launcher running in background (pid $(cat "$REPO_DIR/data/app.pid"), log: data/app.log)"
fi

# Public URL from EC2 instance metadata (IMDSv2, best effort)
TOKEN="$(curl -sf -m 2 -X PUT "http://169.254.169.254/latest/api/token" -H 'X-aws-ec2-metadata-token-ttl-seconds: 60' 2>/dev/null || true)"
PUB_IP=""
if [ -n "$TOKEN" ]; then
  PUB_IP="$(curl -sf -m 2 -H "X-aws-ec2-metadata-token: $TOKEN" http://169.254.169.254/latest/meta-data/public-ipv4 2>/dev/null || true)"
fi
[ -z "$PUB_IP" ] && PUB_IP="$(hostname -I 2>/dev/null | awk '{print $1}')"

printf '\n\033[1;32mAll set.\033[0m Open in your browser:\n\n'
printf '    http://%s:%s\n\n' "${PUB_IP:-<ec2-ip>}" "$APP_PORT"
printf 'Phone: fullscreen stream.  Desktop: phone-framed stream.\n'
printf 'First Android boot takes 1-3 minutes; app buttons enable once it is up.\n'
printf 'STOP everything:  ./stop.sh\n'
