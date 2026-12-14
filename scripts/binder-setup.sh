#!/usr/bin/env bash
# Prepare binder (Android IPC) on the host for redroid.
# Installed to /usr/local/sbin/redroid-binder-setup.sh by setup.sh and run by
# the redroid-binder systemd unit, before docker starts.
set -euo pipefail

# 1. Load the binder module (Ubuntu ships it as binder_linux in
#    linux-modules-extra-$(uname -r)). Harmless if already loaded or if the
#    kernel has binderfs built-in.
modprobe binder_linux devices="binder,hwbinder,vndbinder" 2>/dev/null \
  || modprobe binder_linux 2>/dev/null \
  || true

# 2. Make sure binderfs is available (kernels >= 5.0 with CONFIG_ANDROID_BINDERFS)
mkdir -p /dev/binderfs
if ! mountpoint -q /dev/binderfs; then
  mount -t binder binder /dev/binderfs 2>/dev/null || true
fi

# 3. Classic /dev/binder{,hwbinder,vndbinder} symlinks for older-style clients.
for name in binder hwbinder vndbinder; do
  target="/dev/binderfs/$name"
  link="/dev/$name"
  if [ -e "$target" ] && [ ! -e "$link" ]; then
    ln -sf "$target" "$link" 2>/dev/null || true
  fi
done

exit 0
