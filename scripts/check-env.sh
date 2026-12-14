#!/usr/bin/env bash
# Environment diagnostics for the streaming stack.
# Run manually any time: ./scripts/check-env.sh
set -uo pipefail

ok()   { printf '  \033[32mOK\033[0m    %s\n' "$1"; }
warn() { printf '  \033[33mWARN\033[0m  %s\n' "$1"; }
fail() { printf '  \033[31mFAIL\033[0m  %s\n' "$1"; }

echo "== Host =="
ARCH="$(uname -m)"
KERNEL="$(uname -r)"
ok "architecture: $ARCH"
ok "kernel: $KERNEL"
case "$ARCH" in
  x86_64)
    warn "x86_64 host: WhatsApp and Telegram run natively, but Zangi ships ARM-only"
    warn "APKs (armeabi-v7a/arm64-v8a) and will NOT install without ARM"
    warn "translation. For all three apps use an ARM instance (e.g. t4g.*)."
    ;;
  aarch64|arm64)
    ok "ARM64 host: all three apps run natively (best case)"
    ;;
  *)
    fail "unsupported architecture: $ARCH"
    ;;
esac

MEM_KB="$(awk '/MemTotal/{print $2}' /proc/meminfo)"
ok "memory: $((MEM_KB / 1024)) MB total"
if [ "$MEM_KB" -lt 3500000 ]; then
  warn "less than ~3.5 GB RAM — expect Android to be sluggish; consider swap"
fi
SWAP_KB="$(awk '/SwapTotal/{print $2}' /proc/meminfo)"
if [ "$SWAP_KB" -eq 0 ]; then
  warn "no swap configured (setup.sh can create a 2 GB swapfile)"
else
  ok "swap: $((SWAP_KB / 1024)) MB"
fi

echo
echo "== Binder (required by redroid; KVM is NOT required) =="
if grep -qw binder /proc/filesystems 2>/dev/null; then
  ok "binderfs available in kernel"
elif modinfo binder_linux >/dev/null 2>&1; then
  ok "binder_linux module available (will be loaded by setup.sh)"
else
  fail "no binder support found — install: sudo apt install linux-modules-extra-\$(uname -r)"
fi
if [ -e /dev/binder ] || [ -e /dev/binderfs/binder ] || mountpoint -q /dev/binderfs 2>/dev/null; then
  ok "binder device present"
else
  warn "binder device not present yet (setup.sh creates it)"
fi
if [ -r /proc/config.gz ]; then
  BINDER_CFG="$(zgrep -E 'CONFIG_ANDROID_BINDER(_IPC|FS)?[ =]' /proc/config.gz 2>/dev/null | tr '\n' ' ')"
  [ -n "$BINDER_CFG" ] && ok "kernel config: $BINDER_CFG"
  if zgrep -q 'CONFIG_ANDROID_BINDER_IPC_RUST=y' /proc/config.gz 2>/dev/null; then
    fail "kernel uses the RUST binder driver — known to panic with redroid; use a kernel with classic binder"
  fi
fi

echo
echo "== Tools =="
for tool in docker curl ffmpeg adb node npm; do
  if command -v "$tool" >/dev/null 2>&1; then
    ok "$tool: $(command -v "$tool")"
  else
    warn "$tool: not installed (setup.sh installs what is needed)"
  fi
done
if docker compose version >/dev/null 2>&1; then
  ok "docker compose plugin"
elif command -v docker-compose >/dev/null 2>&1; then
  ok "docker-compose (legacy binary)"
else
  warn "docker compose not available yet"
fi

echo
echo "== Virtual camera (for the Media Studio video pipeline) =="
if [ -e /dev/video0 ]; then
  ok "/dev/video0 present"
else
  warn "/dev/video0 missing — run: sudo modprobe v4l2loopback exclusive_caps=1 video_nr=0 card_label=VirtualCam"
fi
if command -v v4l2loopback-ctl >/dev/null 2>&1 || modinfo v4l2loopback >/dev/null 2>&1; then
  ok "v4l2loopback module available"
else
  warn "v4l2loopback not available (setup.sh installs v4l2loopback-dkms)"
fi

echo
echo "== Containers =="
if command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1; then
  ok "docker daemon running"
  docker ps --format '  {{.Names}}\t{{.Status}}\t{{.Ports}}' 2>/dev/null
else
  warn "docker daemon not reachable (are you root / in the docker group?)"
fi

echo
echo "== Live endpoints =="
curl -sf -m 2 http://127.0.0.1:3000/api/status >/dev/null 2>&1 \
  && ok "launcher app :3000" || warn "launcher app :3000 not responding"
curl -sf -m 2 http://127.0.0.1:8000/stream/ >/dev/null 2>&1 \
  && ok "ws-scrcpy    :8000/stream" || warn "ws-scrcpy    :8000 not responding"
if command -v adb >/dev/null 2>&1; then
  if adb connect 127.0.0.1:5555 >/dev/null 2>&1 && adb -s 127.0.0.1:5555 shell getprop sys.boot_completed 2>/dev/null | grep -q 1; then
    ok "redroid      :5555 (booted)"
  else
    warn "redroid      :5555 not booted yet"
  fi
fi
