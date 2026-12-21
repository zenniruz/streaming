#!/usr/bin/env bash
# Install ONE local APK/XAPK into redroid — the web UI's "Load new app" path.
# Mirrors install_apk_file() in install-apks.sh:
#   - plain .apk            → adb install -r -g
#   - XAPK / split bundle   → extract every nested .apk → install-multiple -r -g
#   - -g grants runtime permissions at install time (camera/mic/contacts ready)
# Uploads that fail report adb's real error — no silent retries against a
# signature clash (uninstall the old copy first, then re-upload).
set -uo pipefail

ADB="${ADB:-adb}"
SERIAL="${REDROID_SERIAL:-127.0.0.1:5555}"
FILE="${1:-}"

[ -n "$FILE" ] && [ -f "$FILE" ] || { echo "no such file: ${FILE:-<none>}"; exit 1; }
[ "$(head -c 2 "$FILE" 2>/dev/null)" = "PK" ] || { echo "not an APK/XAPK (zip container missing)"; exit 1; }

"$ADB" connect "$SERIAL" >/dev/null 2>&1 || true
if ! "$ADB" -s "$SERIAL" shell true >/dev/null 2>&1; then
  echo "Android not reachable at $SERIAL (is redroid running?)"
  exit 1
fi

out="$(mktemp)"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp" "$out" 2>/dev/null' EXIT

# Bundle (XAPK / splits) → extract every .apk; plain apk → use the file itself
unzip -o -q "$FILE" -d "$tmp" 2>/dev/null || true
parts=()
while IFS= read -r -d '' p; do parts+=("$p"); done < <(find "$tmp" -name '*.apk' -print0 2>/dev/null)
if [ "${#parts[@]}" -eq 0 ]; then
  parts=("$FILE")
  rm -rf "$tmp"; tmp="$(mktemp -d)"
fi

if [ "${#parts[@]}" -eq 1 ]; then
  "$ADB" -s "$SERIAL" install -r -g "${parts[0]}" >"$out" 2>&1
else
  "$ADB" -s "$SERIAL" install-multiple -r -g "${parts[@]}" >"$out" 2>&1
fi

if [ $? -eq 0 ]; then
  echo "installed$([ "${#parts[@]}" -gt 1 ] && echo " (${#parts[@]} splits)"): $(tail -n1 "$out")"
  exit 0
fi

echo "install failed: $(cat "$out")"
if grep -qiE 'UPDATE_INCOMPATIBLE|INSTALL_FAILED_ALREADY_EXISTS|signature' "$out"; then
  echo "hint: an older copy with a different signature is installed — uninstall it, then re-upload."
fi
exit 1
