#!/usr/bin/env bash
# diag-camera.sh — live camera-path diagnostic for the holtdroid feed.
#
# Run on the EC2 host WHILE making a video call (after pressing
# "Feed to device camera" in Media Studio). Refreshes every second,
# redraws in place (no blinking), and only repaints when data changed.
# Ctrl+C to stop.
#
#   ./diag-camera.sh
#
# Panels:
#   [1] FEEDER      — feeding? handshake (WxH@fps) = HAL connected to feed
#   [2] PROVIDER    — holtdroid camera HAL alive in the container
#   [3] CAM SERVICE — CONNECT = app opened camera; configured = streams set
#   [4] HAL LOG     — HoltdroidCamera lines: configured / no frames / errors
#   [5] GRAPHICS    — app-side buffer/GL failures (blank-screen suspect)
set -u
ADB="adb -s 127.0.0.1:5555"
API="http://127.0.0.1:3000/api/media"
B=$'\e[1m'; R=$'\e[0m'; G=$'\e[32m'; Y=$'\e[33m'; RD=$'\e[31m'
LAST=""

frame() {
  printf '%s===== CAMERA DIAG %s =====%s  (Ctrl+C quits)\n' "$B" "$(date +%H:%M:%S)" "$R"

  # [1] feeder on the host
  printf '\n%s[1] FEEDER (host server)%s\n' "$B" "$R"
  dev=$(curl -sf --max-time 2 "$API" 2>/dev/null || true)
  if [ -z "$dev" ]; then
    printf '  %sserver unreachable on :3000%s\n' "$RD" "$R"
  else
    printf '%s' "$dev" | python3 -c "
import sys, json
d = json.load(sys.stdin)
dev = d.get('device', {}) or {}
cam = dev.get('camera', {}) or {}
last = cam.get('last')
hs = (str(last['w']) + 'x' + str(last['h']) + '@' + str(last['fps'])) if last else 'NOT YET — HAL never connected'
print('  adb:', 'ok' if dev.get('adb') else 'DOWN')
print('  feeding:', 'yes' if cam.get('running') else 'no', '| handshake:', hs)
lg = (cam.get('log') or '').strip().splitlines()
if lg:
    print('  feeder log:', lg[-1][:160])
" 2>/dev/null || printf '  %s\n' "$(printf '%s' "$dev" | head -c 400)"
  fi
  if pgrep -x ffmpeg >/dev/null 2>&1; then
    printf '  ffmpeg: %srunning%s (%s)\n' "$G" "$R" "$(pgrep -a ffmpeg | head -1 | cut -c1-90)"
  else
    printf '  ffmpeg: %snone%s (spawned after handshake)\n' "$RD" "$R"
  fi
  # NB: must pass -s — ws-scrcpy adds a second transport (redroid:5555), and a
  # bare `adb reverse --list` errors "more than one device" (looked like MISSING).
  printf '  transports: %s\n' "$(adb devices 2>/dev/null | sed -n '2,$p' | grep -v '^$' | tr '\t' ' ' | tr '\n' ';')"
  rev_out=$($ADB reverse --list 2>&1 || true)
  rev=$(printf '%s' "$rev_out" | grep holtdroid || true)
  if [ -n "$rev" ]; then printf '  reverse: %sok%s %s\n' "$G" "$R" "$rev"
  elif printf '%s' "$rev_out" | grep -qi error; then
    printf '  reverse: %scheck failed%s — %s\n' "$RD" "$R" "$(printf '%s' "$rev_out" | head -1)"
  else printf '  reverse: %sMISSING%s — keep-alive re-arms within 5 s\n' "$RD" "$R"; fi

  # [2] provider inside the container
  printf '\n%s[2] PROVIDER (container)%s\n' "$B" "$R"
  st=$($ADB shell getprop init.svc.vendor.camera-provider-holtdroid 2>/dev/null | tr -d '\r' || true)
  if [ "$st" = "running" ]; then printf '  init.svc: %srunning%s\n' "$G" "$R"
  else printf '  init.svc: %s%s%s\n' "$RD" "${st:-no answer}" "$R"; fi

  # [3] camera service: active clients + event log (CONNECT/DISCONNECT live)
  printf '\n%s[3] CAMERA SERVICE (events = app opened/closed the camera)%s\n' "$B" "$R"
  ds=$($ADB shell dumpsys media.camera 2>/dev/null || true)
  printf '%s\n' "$ds" | sed -n '/Active Camera Clients/,/^$/p' | sed 's/^/  /'
  printf '%s\n' "$ds" | sed -n '/most recent at top/,/^$/p' | sed -n '2,9p' | sed 's/^/  /'

  # [4] HAL / cameraserver log lines (big window — logcat wraps fast)
  printf '\n%s[4] HAL LOG (configured = app set streams; no frames = feeder gap)%s\n' "$B" "$R"
  $ADB shell "logcat -d -t 4000 2>/dev/null | grep -E 'HoltdroidCamera|no frames from|ERROR_BUFFER' | tail -25" 2>/dev/null | sed 's/^/  /'

  # [5] app-side graphics failures + which process they belong to
  printf '\n%s[5] APP GRAPHICS ERRORS (blank preview suspect)%s\n' "$B" "$R"
  errs=$($ADB shell "logcat -d -t 800 2>/dev/null | grep -E ' [EF] ' | grep -iE 'GraphicBuffer|OpenGL|EGL|gralloc|AHardwareBuffer' | tail -8" 2>/dev/null || true)
  printf '%s\n' "$errs" | sed 's/^/  /'
  pid=$(printf '%s\n' "$errs" | tail -1 | awk '{print $3}')
  if [ -n "${pid:-}" ]; then
    name=$($ADB shell "ps -A -o PID,NAME 2>/dev/null | grep -E '^ *$pid '" 2>/dev/null | tr -d '\r' || true)
    printf '  → last error pid %s = %s\n' "$pid" "${name:-unknown}"
  fi

  printf '\n%s→ start the video call now. Watch: [3] CONNECT? [4] configured? [1] (WxH@fps)?%s\n' "$Y" "$R"
}

redraw() {           # home cursor, rewrite lines, erase to EOL — no clear, no blink
  printf '\033[H'
  while IFS= read -r l; do printf '%s\033[K\n' "$l"; done <<<"$1"
}

trap 'printf "\033[?25h\033[0m\n"; exit 0' INT TERM
printf '\033[?25l'   # hide cursor while running
printf '\033[2J'
while true; do
  f=$(frame)
  if [ "$f" != "$LAST" ]; then redraw "$f"; LAST="$f"; fi
  sleep 1
done
