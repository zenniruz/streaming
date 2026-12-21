#!/usr/bin/env bash
# Install ONE local APK/XAPK into redroid — the web UI's "Load new app" path.
# Mirrors install_apk_file() in install-apks.sh:
#   - plain .apk            → adb install -r -g [-i com.android.vending]
#   - XAPK / split bundle   → extract every nested .apk → install-multiple -r -g [...]
#   - -g grants runtime permissions at install time (camera/mic/contacts ready)
#   - -i records Play Store as the installer (sideload checks like TextPlus's
#     "Check that Google Play is enabled" read the install source); if this
#     adb/pm rejects -i we fall back to a plain install (never on real
#     failures — those say INSTALL_FAILED_/Failure [)
# On success prints PKG=<pkg> when the upload added a brand-new package, so
# the web UI can show its card immediately.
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

# Snapshot 3rd-party packages so a BRAND-NEW app can be reported as
# PKG=<pkg> — the server turns that into an instant card without waiting
# for ws-scrcpy to re-scan (updates of existing apps keep their old card).
pkgs_before="$("$ADB" -s "$SERIAL" shell pm list packages -3 2>/dev/null | tr -d '\r' | sort -u)"

# -i records Play Store as the installer (sideload checks read install
# source). Fallback to a plain install ONLY when the failure isn't a real
# pm result (no INSTALL_FAILED_/Failure [) — signature clashes never retry.
inst_ok=1
if [ "${#parts[@]}" -eq 1 ]; then
  "$ADB" -s "$SERIAL" install -r -g -i com.android.vending "${parts[0]}" >"$out" 2>&1
  inst_ok=$?
  if [ "$inst_ok" -ne 0 ] && ! grep -qE 'INSTALL_FAILED_|Failure \[' "$out"; then
    echo "note: adb rejected the installer spoof (-i) — installing without it" >&2
    "$ADB" -s "$SERIAL" install -r -g "${parts[0]}" >"$out" 2>&1
    inst_ok=$?
  fi
else
  "$ADB" -s "$SERIAL" install-multiple -r -g -i com.android.vending "${parts[@]}" >"$out" 2>&1
  inst_ok=$?
  if [ "$inst_ok" -ne 0 ] && ! grep -qE 'INSTALL_FAILED_|Failure \[' "$out"; then
    echo "note: adb rejected the installer spoof (-i) — installing without it" >&2
    "$ADB" -s "$SERIAL" install-multiple -r -g "${parts[@]}" >"$out" 2>&1
    inst_ok=$?
  fi
fi

if [ "$inst_ok" -eq 0 ]; then
  pkgs_after="$("$ADB" -s "$SERIAL" shell pm list packages -3 2>/dev/null | tr -d '\r' | sort -u)"
  newpkg="$(comm -13 <(printf '%s\n' "$pkgs_before") <(printf '%s\n' "$pkgs_after") | sed -n 's/^package://p' | head -1)"
  echo "installed$([ "${#parts[@]}" -gt 1 ] && echo " (${#parts[@]} splits)"): $(tail -n1 "$out")"
  [ -n "$newpkg" ] && echo "PKG=$newpkg"
  exit 0
fi

echo "install failed: $(cat "$out")"
if grep -qiE 'UPDATE_INCOMPATIBLE|INSTALL_FAILED_ALREADY_EXISTS|signature' "$out"; then
  echo "hint: an older copy with a different signature is installed — uninstall it, then re-upload."
fi
exit 1
