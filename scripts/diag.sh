#!/usr/bin/env bash
# One-shot diagnostics for a misbehaving app.
#   ./scripts/diag.sh            # whole-system snapshot
#   ./scripts/diag.sh whatsapp   # + WhatsApp-focused logcat
#   ./scripts/diag.sh zangi      # + Zangi-focused logcat
#   ./scripts/diag.sh telegram
# Saves everything under data/diag/ and prints the highlights.
set -uo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_DIR"
ADB="${ADB:-adb}"
SERIAL="${REDROID_SERIAL:-127.0.0.1:5555}"

APP="${1:-}"
case "$APP" in
  whatsapp) PKG="com.whatsapp";              KEY="whatsapp|com.whatsapp" ;;
  zangi)    PKG="com.beint.zangi";           KEY="zangi|com.beint.zangi|NativeLibrary" ;;
  telegram) PKG="org.telegram.messenger";    KEY="telegram|org.telegram" ;;
  *)        PKG="";                          KEY="whatsapp|telegram|zangi|vending|pairip|FATAL|AndroidRuntime" ;;
esac

mkdir -p data/diag
TS="$(date +%Y%m%d-%H%M%S)"
OUT="data/diag/diag-$TS.txt"
FULLLOG="data/diag/logcat-$TS.txt"

"$ADB" connect "$SERIAL" >/dev/null 2>&1 || true

{
  echo "===== PocketDroid diagnostics $TS (app=${APP:-all}) ====="
  echo
  echo "== host =="
  uname -a
  df -h / | tail -1
  free -h | sed -n '1,2p'
  echo
  echo "== containers =="
  (sudo -n docker ps --format '{{.Names}}  {{.Status}}' 2>/dev/null) || docker ps --format '{{.Names}}  {{.Status}}' 2>/dev/null || echo "(docker not reachable without sudo)"
  echo
  echo "== device =="
  echo "boot_completed=$("$ADB" -s "$SERIAL" shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')"
  echo "abi=$("$ADB" -s "$SERIAL" shell getprop ro.product.cpu.abi 2>/dev/null | tr -d '\r')"
  echo
  echo "== packages =="
  "$ADB" -s "$SERIAL" shell pm list packages 2>/dev/null | grep -E 'whatsapp|telegram|zangi|vending|gms|gsf' || true
  if [ -n "$PKG" ]; then
    echo
    echo "== pm path $PKG (and web variant) =="
    "$ADB" -s "$SERIAL" shell pm path "$PKG" 2>/dev/null || echo "(primary not found)"
    "$ADB" -s "$SERIAL" shell pm path "$PKG.web" 2>/dev/null || true
  fi
  echo
  echo "== resumed activities + which display they are on =="
  "$ADB" -s "$SERIAL" shell dumpsys activity activities 2>/dev/null \
    | grep -E 'ResumedActivity|displayId=|ActivityRecord.*state=' | head -40
  echo
  echo "== displays (is the stream's virtual display alive?) =="
  "$ADB" -s "$SERIAL" shell dumpsys display 2>/dev/null | grep -E 'mDisplayId|uniqueId=' | head -30
  echo
  echo "== recent logcat (filtered) =="
  "$ADB" -s "$SERIAL" logcat -d -t 1500 2>/dev/null | grep -iE "$KEY" | tail -n 100
  echo
  echo "== full logcat saved to $FULLLOG =="
} | tee "$OUT"

"$ADB" -s "$SERIAL" logcat -d > "$FULLLOG" 2>/dev/null || true
echo
echo "Done. Share: $OUT"
