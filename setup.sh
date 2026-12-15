#!/usr/bin/env bash
# =============================================================================
# setup.sh — one-time host preparation for the streaming stack.
# Run once on a fresh Ubuntu EC2 instance:   sudo ./setup.sh
# =============================================================================
# What it does:
#   1. Installs Docker, Node.js 22, adb, ffmpeg, kernel headers
#   2. Loads/persists the binder kernel module (redroid needs it; KVM is NOT)
#   3. Creates a 2 GB swapfile if the box has none (4 GB RAM boxes want one)
#   4. Installs npm dependencies for the launcher app
#   5. Starts Android (redroid), waits for boot, downloads + installs
#      WhatsApp / Telegram / Zangi APKs
#   6. Installs a systemd unit so the launcher app survives reboots
# =============================================================================
set -euo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$REPO_DIR"

RUN_USER="${SUDO_USER:-root}"
[ "$RUN_USER" = "root" ] && RUN_USER_OVERRIDE=1 || RUN_USER_OVERRIDE=0

log()  { printf '\n\033[1;36m==> %s\033[0m\n' "$1"; }
ok()   { printf '  \033[32mOK\033[0m %s\n' "$1"; }
warn() { printf '  \033[33mWARN\033[0m %s\n' "$1"; }
die()  { printf '  \033[31mERROR:\033[0m %s\n' "$1" >&2; exit 1; }

[ "$(id -u)" -eq 0 ] || die "run with sudo:  sudo ./setup.sh"

ARCH="$(uname -m)"
log "Host: $ARCH / kernel $(uname -r) / $(awk '/MemTotal/{printf "%d MB", $2/1024}' /proc/meminfo) RAM"

if [ "$ARCH" = "x86_64" ]; then
  warn "x86_64 instance detected."
  warn "WhatsApp + Telegram work natively here, but Zangi only ships ARM APKs"
  warn "and will fail to install without ARM translation (Phase 2). For all"
  warn "three apps on day one, use an ARM instance (t4g.medium = 4 GB)."
fi

# -----------------------------------------------------------------------------
log "1/7  System packages"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
# Base packages must succeed (one failed package must not abort the rest).
apt-get install -y -qq ca-certificates curl gnupg unzip ffmpeg adb >/dev/null \
  || die "base package install failed — check apt sources and retry"
ok "base packages (curl, ffmpeg, adb, …)"
# Risky per-kernel packages: best effort, each on its own so one miss doesn't
# take down the others.
apt-get install -y -qq linux-headers-"$(uname -r)" >/dev/null \
  || warn "linux-headers-$(uname -r) unavailable — v4l2loopback may not build"
apt-get install -y -qq linux-modules-extra-"$(uname -r)" >/dev/null \
  || warn "linux-modules-extra-$(uname -r) unavailable — if Android won't boot, see README troubleshooting"

# v4l2loopback for the Media Studio virtual camera (best effort)
if apt-get install -y -qq v4l2loopback-dkms >/dev/null 2>&1; then
  modprobe v4l2loopback exclusive_caps=1 video_nr=0 card_label=VirtualCam 2>/dev/null || true
  echo "v4l2loopback" > /etc/modules-load.d/v4l2loopback.conf
  echo 'options v4l2loopback exclusive_caps=1 video_nr=0 card_label=VirtualCam' > /etc/modprobe.d/v4l2loopback.conf
  ok "v4l2loopback (virtual camera) ready"
else
  warn "v4l2loopback unavailable — Media Studio video pipeline will be idle"
fi

# -----------------------------------------------------------------------------
log "2/7  Binder (redroid's Android IPC — no KVM required)"
install -m 0755 scripts/binder-setup.sh /usr/local/sbin/redroid-binder-setup.sh
/usr/local/sbin/redroid-binder-setup.sh
cat > /etc/systemd/system/redroid-binder.service <<'EOF'
[Unit]
Description=Prepare BinderFS devices for redroid
After=systemd-modules-load.service
Before=docker.service
[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=/usr/local/sbin/redroid-binder-setup.sh
[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable --now redroid-binder.service >/dev/null 2>&1 || true
grep -qw binder /proc/filesystems && ok "binderfs available" \
  || warn "binderfs not in /proc/filesystems — if Android fails to boot, see README troubleshooting"

# -----------------------------------------------------------------------------
log "3/7  Swap (2 GB, only if the box has none)"
if [ "$(awk '/SwapTotal/{print $2}' /proc/meminfo)" -eq 0 ]; then
  fallocate -l 2G /swapfile || dd if=/dev/zero of=/swapfile bs=1M count=2048 status=none
  chmod 600 /swapfile
  mkswap /swapfile >/dev/null
  swapon /swapfile
  grep -q '/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
  ok "2 GB swapfile active"
else
  ok "swap already present"
fi

# -----------------------------------------------------------------------------
log "4/7  Docker"
if ! command -v docker >/dev/null 2>&1; then
  curl -fsSL https://get.docker.com | sh >/dev/null 2>&1 || die "docker install failed"
fi
systemctl enable --now docker >/dev/null 2>&1 || true
if ! docker info >/dev/null 2>&1; then
  systemctl start docker; sleep 3
fi
docker info >/dev/null 2>&1 || die "docker daemon not running"
if [ "$RUN_USER" != "root" ]; then
  usermod -aG docker "$RUN_USER" 2>/dev/null || true
fi
ok "docker $(docker --version | grep -oE '[0-9]+\.[0-9]+\.[0-9]+' | head -1)"

# -----------------------------------------------------------------------------
log "5/7  Node.js"
NODE_OK=0
if command -v node >/dev/null 2>&1; then
  NODE_MAJOR="$(node -v | sed 's/v//' | cut -d. -f1)"
  [ "$NODE_MAJOR" -ge 18 ] && NODE_OK=1
fi
if [ "$NODE_OK" -eq 0 ]; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash - >/dev/null 2>&1 \
    && apt-get install -y -qq nodejs >/dev/null 2>&1 \
    || warn "nodesource failed, trying distro nodejs"
fi
command -v node >/dev/null 2>&1 || apt-get install -y -qq nodejs npm >/dev/null 2>&1 || die "node install failed"
# Hard requirement: the launcher uses modern JS + multer2 (Node >= 18)
NODE_MAJOR="$(node -v | sed 's/v//' | cut -d. -f1)"
if [ "$NODE_MAJOR" -lt 18 ]; then
  die "Node $(node -v) is too old (need >= 18). Install Node 22 first:
    curl -fsSL https://deb.nodesource.com/setup_22.x | sudo bash -
    sudo apt-get install -y nodejs
  then re-run: sudo ./setup.sh"
fi
ok "node $(node -v), npm $(npm -v 2>/dev/null || echo '?')"

# -----------------------------------------------------------------------------
log "6/7  Launcher app dependencies"
sudo -u "$RUN_USER" bash -c "cd '$REPO_DIR/server' && npm install --omit=dev --no-audit --no-fund" \
  || (cd server && npm install --omit=dev --no-audit --no-fund)
ok "npm dependencies installed"
mkdir -p "$REPO_DIR/data/media" "$REPO_DIR/apks"
# Host-facing dirs ONLY — never chown data/redroid. That directory IS Android's
# /data (bind-mounted by docker-compose): its numeric uids belong to Android
# (keystore=1017, system=1000, misc group=9998…). A blanket chown hands
# keystore's files to uid 1000 → keystore2 can't open persistent.sqlite →
# LockSettingsService AssertionError kills system_server → pm dies mid-install
# (field incident 2026-12-14: "Can't find service: package" + Broken pipe).
chown -R "$RUN_USER":"$RUN_USER" "$REPO_DIR/apks" "$REPO_DIR/data/media" "$REPO_DIR/data/diag" 2>/dev/null || true
# Self-heal: restore Android's keystore dir ownership if anything ever broke it
# (older setup.sh, a manual `sudo chown -R`, etc.)
if [ -d "$REPO_DIR/data/redroid/misc/keystore" ]; then
  chown -R 1017:1017 "$REPO_DIR/data/redroid/misc/keystore" 2>/dev/null || true
  chmod 700 "$REPO_DIR/data/redroid/misc/keystore" 2>/dev/null || true
fi

# -----------------------------------------------------------------------------
log "7/7  Android (redroid) + apps"
# Pull images first so the boot wait isn't slowed by downloads
if docker compose version >/dev/null 2>&1; then DC="docker compose"; else DC="docker-compose"; fi
$DC pull redroid ws-scrcpy >/dev/null 2>&1 || warn "image pull had warnings — continuing"
$DC up -d redroid

# Install the three apps (downloads APKs, waits for boot, adb install)
bash scripts/install-apks.sh || warn "APK installation had problems — see messages above"

# Leave a clean state: only ws-scrcpy's in-container adb should hold the
# connection at runtime.
adb kill-server 2>/dev/null || true

# systemd unit for the launcher app
cat > /etc/systemd/system/streaming-app.service <<EOF
[Unit]
Description=Streaming launcher web app
After=network.target docker.service
Wants=docker.service

[Service]
Type=simple
User=$RUN_USER
WorkingDirectory=$REPO_DIR/server
EnvironmentFile=-$REPO_DIR/.env
ExecStart=/usr/bin/node $REPO_DIR/server/index.js
Restart=on-failure
RestartSec=5
Environment=NODE_ENV=production

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable streaming-app >/dev/null 2>&1 || true
ok "streaming-app.service installed (enabled at boot)"

# -----------------------------------------------------------------------------
printf '\n\033[1;32mSetup complete.\033[0m\n'
printf 'Next step (command 2):\n\n'
printf '    ./start.sh\n\n'
printf 'Then open:  http://<your-ec2-public-ip>:3000\n'
printf '(open TCP %s in your EC2 security group first — see README)\n' "${APP_PORT:-3000}"
