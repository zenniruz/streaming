#!/usr/bin/env bash
# diag-camera.sh — live camera-path diagnostic for the holtdroid feed.
#
# Run on the EC2 host WHILE making a video call (after pressing
# "Feed to device camera" in Media Studio). Refreshes every second.
# Ctrl+C to stop.
#
#   ./diag-camera.sh
#
# What each panel proves:
#   [1] FEEDER      — server sees the app's handshake? (WxH@fps) = HAL connected
#   [2] PROVIDER    — holtdroid camera HAL alive in the container
#   [3] CAM SERVICE — CONNECT = app opened camera; configured = streams set
#   [4] HAL LOG     — HoltdroidCamera lines: configured / no frames / errors
#   [5] GRAPHICS    — app-side buffer/GL failures (blank-screen culprit)
set -u
ADB="adb -s 127.0.0.1:5555"
API="http://127.0.0.1:3000/api/media"
B=$'\e[1m'; R=$'\e[0m'; G=$'\e[32m'; Y=$'\e[33m'; RD=$'\e[31m'

panel() { printf '\n%s%s%s\n' "$B" "$1" "$R"; }

snap() {
  clear
  printf '%s===== CAMERA DIAG %s =====%s  (Ctrl+C quits)\n' "$B" "$(date +%H:%M:%S)" "$R"

  # [1] feeder on the host
  panel "[1] FEEDER (host server)"
  dev=$(curl -sf --max-time 2 "$API" 2>/dev/null || true)
  if [ -z "$dev" ]; then
    printf '  %sserver unreachable on :3000%s\n' "$RD" "$R"
  else
    printf '%s\n' "$dev" | python3 -c 'import sys,json
try:
    d=json.load(sys.stdin).get("device",{})
    if not d.get("server"): print("  feeding: no (no camera session)")
    else:
        last=d.get("last")
        print(f"  feeding: yes  handshake: {last and (str(last[\"w\"])+\"x\"+str(last[\"h\"])+\"@\"+str(last[\"fps\"])) or \"NOT YET (HAL never connected)\"}")
        if d.get("log"): print("  feeder log:", d["log"].strip().splitlines()[-1][:160])
except Exception as e:
    print("  status parse:", e)' 2>/dev/null || printf '  %s\n' "$(printf '%s' "$dev" | head -c 400)"
  fi
  if pgrep -x ffmpeg >/dev/null 2>&1; then
    printf '  ffmpeg: %srunning%s (%s)\n' "$G" "$R" "$(pgrep -a ffmpeg | head -1 | cut -c1-90)"
  else
    printf '  ffmpeg: %snone%s\n' "$RD" "$R"
  fi
  rev=$(adb reverse --list 2>/dev/null | grep holtdroid || true)
  if [ -n "$rev" ]; then printf '  reverse: %sok%s %s\n' "$G" "$R" "$rev"
  else printf '  reverse: %sMISSING%s (press Feed in Media Studio)\n' "$RD" "$R"; fi

  # [2] provider inside the container
  panel "[2] PROVIDER (container)"
  st=$($ADB shell getprop init.svc.vendor.camera-provider-holtdroid 2>/dev/null | tr -d '\r' || true)
  if [ "$st" = "running" ]; then printf '  init.svc: %srunning%s\n' "$G" "$R"
  else printf '  init.svc: %s%s%s\n' "$RD" "${st:-no answer}" "$R"; fi

  # [3] camera service: active clients + event log (CONNECT/DISCONNECT live)
  panel "[3] CAMERA SERVICE (events = app opened/closed the camera)"
  ds=$($ADB shell dumpsys media.camera 2>/dev/null || true)
  printf '%s\n' "$ds" | sed -n '/Active Camera Clients/,/^$/p' | sed 's/^/  /'
  printf '%s\n' "$ds" | sed -n '/most recent at top/,/^$/p' | sed -n '2,9p' | sed 's/^/  /'

  # [4] HAL / cameraserver log lines
  panel "[4] HAL LOG (configured = app set streams; no frames = feeder gap)"
  $ADB shell "logcat -d -t 500 2>/dev/null | grep -E 'HoltdroidCamera|no frames from|CameraService.*holtdroid|ERROR_BUFFER' | tail -20" 2>/dev/null | sed 's/^/  /'

  # [5] app-side graphics failures (the blank-screen suspect)
  panel "[5] APP GRAPHICS ERRORS (blank preview suspect)"
  $ADB shell "logcat -d -t 800 2>/dev/null | grep -E ' [EF] ' | grep -iE 'GraphicBuffer|OpenGL|EGL|gralloc|AHardwareBuffer' | tail -8" 2>/dev/null | sed 's/^/  /'

  printf '\n%s→ start the video call now. Watch: [3] CONNECT appears? [4] configured? [1] (WxH@fps)?%s\n' "$Y" "$R"
}

while true; do snap; sleep 1; done
