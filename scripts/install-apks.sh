#!/usr/bin/env bash
# Download the three APKs into ./apks/ and install them into redroid.
# Idempotent: skips apps that are already installed.
#
# Every download is verified to be a real APK (zip) before installing.
# If all download sources fail for an app, the script tells you to drop the
# APK manually into ./apks/<name>.apk and re-run.
set -uo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APK_DIR="$REPO_DIR/apks"
ADB="${ADB:-adb}"
SERIAL="${REDROID_SERIAL:-127.0.0.1:5555}"
UA="Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36"

mkdir -p "$APK_DIR"

# name|package|url1|url2|...
APPS=(
  "whatsapp|com.whatsapp|https://www.whatsapp.com/android/current/WhatsApp.apk|https://d.apkpure.com/b/APK/com.whatsapp?version=latest"
  "telegram|org.telegram.messenger|https://telegram.org/apk|https://d.apkpure.com/b/APK/org.telegram.messenger?version=latest"
  "zangi|com.beint.zangi|https://zangi.com/download|https://d.apkpure.com/b/APK/com.beint.zangi?version=latest"
)

is_apk() { # APK/XAPK/APKS are all zip containers
  [ -f "$1" ] && [ "$(head -c 2 "$1" 2>/dev/null)" = "PK" ]
}

download() { # url dest
  local url="$1" dest="$2"
  curl -fsSL --connect-timeout 15 --max-time 600 -A "$UA" -L -o "$dest" "$url" 2>/dev/null || return 1
  is_apk "$dest" || { rm -f "$dest"; return 1; }
  return 0
}

# Some sources serve an HTML page (or an XAPK bundle). If the page contains an
# .apk link, follow it once.
scrape_apk_url() { # page-url
  curl -fsSL --connect-timeout 15 --max-time 60 -A "$UA" "$1" 2>/dev/null \
    | grep -oE 'https?://[^"'"'"' <>]+\.apk[^"'"'"' <>]*' | head -n1
}

install_apk_file() { # file package
  local file="$1" pkg="$2" out
  # Plain APK
  if "$ADB" -s "$SERIAL" install -r "$file" >/tmp/adb-install.out 2>&1; then
    out="$(cat /tmp/adb-install.out)"
    echo "    installed: $out"
    return 0
  fi
  # XAPK / split APKs: extract every .apk inside and install them together
  local tmp
  tmp="$(mktemp -d)"
  if unzip -o -q "$file" -d "$tmp" 2>/dev/null; then
    local -a parts=()
    while IFS= read -r -d '' f; do parts+=("$f"); done < <(find "$tmp" -name '*.apk' -print0 2>/dev/null)
    if [ "${#parts[@]}" -gt 0 ]; then
      if "$ADB" -s "$SERIAL" install-multiple -r "${parts[@]}" >/tmp/adb-install.out 2>&1; then
        echo "    installed (split): $(cat /tmp/adb-install.out)"
        rm -rf "$tmp"
        return 0
      fi
    fi
  fi
  rm -rf "$tmp"
  echo "    install failed: $(cat /tmp/adb-install.out)"
  return 1
}

wait_for_device() {
  echo "Waiting for Android at $SERIAL (first boot can take 1-3 minutes)..."
  for _ in $(seq 1 90); do
    if "$ADB" connect "$SERIAL" >/dev/null 2>&1 \
       && [ "$("$ADB" -s "$SERIAL" shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" = "1" ]; then
      echo "  Android is booted."
      return 0
    fi
    sleep 4
  done
  echo "  ERROR: Android did not finish booting. Check: docker logs redroid" >&2
  return 1
}

wait_for_device || exit 1

# ABI of the container (x86_64 or arm64)
DEVICE_ABI="$("$ADB" -s "$SERIAL" shell getprop ro.product.cpu.abi 2>/dev/null | tr -d '\r')"
echo "Device ABI: ${DEVICE_ABI:-unknown}"

for entry in "${APPS[@]}"; do
  IFS='|' read -r name pkg url1 url2 <<< "$entry"
  echo
  echo "== $name ($pkg) =="

  if "$ADB" -s "$SERIAL" shell pm path "$pkg" >/dev/null 2>&1; then
    echo "  already installed, skipping"
    continue
  fi

  dest="$APK_DIR/$name.apk"
  got=""
  if is_apk "$dest"; then
    echo "  using existing $(basename "$dest")"
    got="$dest"
  else
    for url in "$url1" "$url2"; do
      echo "  downloading $url"
      if download "$url" "$dest"; then got="$dest"; break; fi
      # HTML page? try scraping a direct .apk link from it
      local_apk="$(scrape_apk_url "$url")"
      if [ -n "$local_apk" ] && download "$local_apk" "$dest"; then got="$dest"; break; fi
    done
    if [ -z "$got" ]; then
      echo "  could not download automatically."
      echo "  -> Download the $name APK on your phone/PC and copy it to:"
      echo "     $dest"
      echo "     then re-run: ./setup.sh   (or: ./scripts/install-apks.sh)"
      continue
    fi
  fi

  if install_apk_file "$dest" "$pkg"; then
    # Best-effort: pre-grant the permissions the apps need so the first run is smooth
    for perm in android.permission.CAMERA android.permission.RECORD_AUDIO \
               android.permission.READ_EXTERNAL_STORAGE android.permission.WRITE_EXTERNAL_STORAGE \
               android.permission.POST_NOTIFICATIONS android.permission.READ_MEDIA_IMAGES \
               android.permission.READ_MEDIA_VIDEO android.permission.READ_MEDIA_AUDIO; do
      "$ADB" -s "$SERIAL" shell pm grant "$pkg" "$perm" >/dev/null 2>&1 || true
    done
    echo "  permissions pre-granted (best effort)"
  else
    echo "  NOTE: if the failure is INSTALL_FAILED_NO_MATCHING_ABIS, this app does"
    echo "  not ship binaries for ${DEVICE_ABI:-this ABI}. Zangi, for example, is"
    echo "  ARM-only: run on a Graviton (t4g.*) instance for all three apps."
  fi
done

echo
echo "== Installed packages =="
"$ADB" -s "$SERIAL" shell pm list packages 2>/dev/null | grep -E 'whatsapp|telegram|zangi' || true
