#!/usr/bin/env bash
# Download catalog APKs into ./apks/ and install them into redroid.
# Usage: ./scripts/install-apks.sh [name ...]   e.g. ./scripts/install-apks.sh textplus
# Idempotent: skips apps that are already installed (any candidate package).
#
# Hardened after field debugging:
#  - adb output goes to a fresh mktemp file (a root-owned /tmp/adb-install.out
#    from setup.sh used to break non-root runs and print STALE output)
#  - every download must be a zip AND contain arm native libraries
#    (a base-only APK installs fine but Zangi then shows a lying
#    "Please install Zangi from Google Play" screen — really
#    NativeLibraryMissingActivity)
#  - split-APK / XAPK bundles are extracted and installed with
#    install-multiple so the ABI split containing the .so files is included
#  - Telegram accepts both org.telegram.messenger and the official direct
#    link's .web variant org.telegram.messenger.web
set -uo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APK_DIR="$REPO_DIR/apks"
ADB="${ADB:-adb}"
SERIAL="${REDROID_SERIAL:-127.0.0.1:5555}"
UA="Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36"

mkdir -p "$APK_DIR"

# name|packages (comma-separated candidates)|urls (comma-separated, first hit wins)
APPS=(
  # WhatsApp: the apkpure XAPK FIRST — its config.arm64_v8a split carries the
  # libs; the plain /b/APK/ endpoint serves a lib-less base only (field-checked:
  # 164 MB file with ZERO lib/ entries). whatsapp.com direct is next.
  "whatsapp|com.whatsapp|https://d.apkpure.com/b/XAPK/com.whatsapp?version=latest,https://www.whatsapp.com/android/current/WhatsApp.apk,https://d.apkpure.com/b/APK/com.whatsapp?version=latest"
  "telegram|org.telegram.messenger,org.telegram.messenger.web|https://telegram.org/dl/android/apk,https://telegram.org/dl/android,https://d.apkpure.com/b/APK/org.telegram.messenger?version=latest"
  "zangi|com.beint.zangi|https://d.apkpure.com/b/XAPK/com.beint.zangi?version=latest,https://d.apkpure.com/b/APK/com.beint.zangi?version=latest,https://zangi.com/download"
  # textPlus: XAPK first (arm split with libs), plain APK fallback.
  "textplus|com.gogii.textplus|https://d.apkpure.com/b/XAPK/com.gogii.textplus?version=latest,https://d.apkpure.com/b/APK/com.gogii.textplus?version=latest"
)

is_zip() { # APK/XAPK/APKS are all zip containers
  [ -f "$1" ] && [ "$(head -c 2 "$1" 2>/dev/null)" = "PK" ]
}

has_arm_libs() { # 0 = archive contains arm native libs (single apk or bundle of apks)
  local f="$1" tmp part
  # grep -c, NEVER grep -q in this pipeline: under `set -o pipefail` a -q match
  # exits early, unzip then dies of SIGPIPE on large listings, and the pipeline
  # reports FAILURE even though libs ARE present (field bug: every real APK was
  # rejected as "no arm native libs"; tiny test fixtures never caught it).
  if [ "$(unzip -l "$f" 2>/dev/null | grep -cE 'lib/(arm64-v8a|armeabi-v7a|armeabi)/')" -gt 0 ]; then
    return 0
  fi
  # XAPK / split bundle: look inside the nested .apk parts
  tmp="$(mktemp -d)"
  unzip -o -q "$f" -d "$tmp" 2>/dev/null || { rm -rf "$tmp"; return 1; }
  while IFS= read -r -d '' part; do
    if [ "$(unzip -l "$part" 2>/dev/null | grep -cE 'lib/(arm64-v8a|armeabi-v7a|armeabi)/')" -gt 0 ]; then
      rm -rf "$tmp"
      return 0
    fi
  done < <(find "$tmp" -name '*.apk' -print0 2>/dev/null)
  rm -rf "$tmp"
  return 1
}

download() { # url dest — success only for real zips with arm libs
  local url="$1" dest="$2" err
  err="$(mktemp)"
  if ! curl -fsSL --connect-timeout 15 --max-time 600 -A "$UA" -o "$dest" "$url" 2>"$err"; then
    echo "    (curl failed: $(tr -d '\0' <"$err" | tail -n1))"
    rm -f "$dest" "$err"
    return 1
  fi
  rm -f "$err"
  if ! is_zip "$dest"; then
    echo "    (not a zip — error/HTML page, rejecting)"
    rm -f "$dest"
    return 1
  fi
  if ! has_arm_libs "$dest"; then
    echo "    (downloaded file has no arm native libs — rejecting)"
    rm -f "$dest"
    return 1
  fi
  return 0
}

# Some sources serve an HTML page. Follow one .apk link from it (absolute, or
# root-relative resolved against the page origin).
scrape_apk_url() { # page-url
  local page="$1" raw href origin
  # tr -d '\0': binary pages made bash warn "ignored null byte in command substitution"
  raw="$(curl -fsSL --connect-timeout 15 --max-time 60 -A "$UA" "$page" 2>/dev/null | tr -d '\0')" || return 1
  href="$(printf '%s' "$raw" | grep -oE 'https?://[^"'"'"' <>]+\.apk[^"'"'"' <>]*' | head -n1)"
  if [ -z "$href" ]; then
    href="$(printf '%s' "$raw" | grep -oE '(href|src)="[^"]*\.apk[^"]*"' | head -n1 | sed -E 's/^[^=]+="//; s/"$//')"
    [ -n "$href" ] || return 1
    case "$href" in
      /*) origin="$(printf '%s' "$page" | sed -E 's#^(https?://[^/]+).*#\1#')"; href="$origin$href" ;;
      *)  href="$(printf '%s' "$page" | sed -E 's#(https?://[^/]+).*#\1#')/$href" ;;
    esac
  fi
  printf '%s' "$href"
}

is_installed() { # packages-csv →0 if any is installed
  local p
  local -a plist=()
  # split on commas — plain `for p in $1` only word-splits on whitespace, so
  # "org.telegram.messenger,org.telegram.messenger.web" was tested as ONE name
  # and always looked uninstalled (field bug: telegram re-downloaded forever)
  IFS=',' read -ra plist <<< "$1"
  for p in "${plist[@]}"; do
    if "$ADB" -s "$SERIAL" shell pm path "$p" >/dev/null 2>&1; then return 0; fi
  done
  return 1
}

install_apk_file() { # file packages-csv
  local file="$1" pkgs="$2"
  local out tmp part
  local -a parts=()
  out="$(mktemp)"
  tmp="$(mktemp -d)"

  # Bundle (XAPK / splits) → extract every .apk; plain apk → use the file itself
  unzip -o -q "$file" -d "$tmp" 2>/dev/null || true
  while IFS= read -r -d '' part; do parts+=("$part"); done < <(find "$tmp" -name '*.apk' -print0 2>/dev/null)
  if [ "${#parts[@]}" -eq 0 ]; then
    parts=("$file")
    rm -rf "$tmp"; tmp=""
  fi

  try_install() {
    if [ "${#parts[@]}" -eq 1 ]; then
      "$ADB" -s "$SERIAL" install -r "${parts[0]}" >"$out" 2>&1
    else
      "$ADB" -s "$SERIAL" install-multiple -r "${parts[@]}" >"$out" 2>&1
    fi
  }

  if try_install; then
    echo "    installed$([ "${#parts[@]}" -gt 1 ] && echo " (${#parts[@]} splits)"): $(tail -n1 "$out")"
    rm -rf "$tmp"; rm -f "$out"
    return 0
  fi

  # Retry clean: signature clash / broken partial install → uninstall first
  echo "    install failed, retrying after uninstall: $(tail -n1 "$out")"
  local p
  local -a plist=()
  IFS=',' read -ra plist <<< "$pkgs"
  for p in "${plist[@]}"; do "$ADB" -s "$SERIAL" uninstall "$p" >/dev/null 2>&1 || true; done
  if try_install; then
    echo "    installed after reinstall: $(tail -n1 "$out")"
    rm -rf "$tmp"; rm -f "$out"
    return 0
  fi

  echo "    install failed: $(cat "$out")"
  rm -rf "$tmp"; rm -f "$out"
  return 1
}

wait_for_device() {
  echo "Waiting for Android at $SERIAL (first boot can take 1-3 minutes)..."
  local booted=0
  for _ in $(seq 1 90); do
    if "$ADB" connect "$SERIAL" >/dev/null 2>&1 \
       && [ "$("$ADB" -s "$SERIAL" shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" = "1" ]; then
      booted=1
      break
    fi
    sleep 4
  done
  if [ "$booted" != 1 ]; then
    echo "  ERROR: Android did not finish booting. Check: docker logs redroid" >&2
    return 1
  fi
  echo "  Android is booted."
  # sys.boot_completed=1 can land BEFORE the package service answers, and under
  # memory pressure system_server can die later ("Can't find service: package"
  # → adb "failed to create session"). Wait until pm actually responds.
  echo "Waiting for the package manager..."
  for _ in $(seq 1 40); do
    if "$ADB" -s "$SERIAL" shell cmd package list packages >/dev/null 2>&1; then
      echo "  Package manager is responsive."
      return 0
    fi
    sleep 3
  done
  echo "  ERROR: package manager never came up (system_server dead?)." >&2
  echo "  Try: docker compose up -d --force-recreate redroid" >&2
  return 1
}

wait_for_device || exit 1

DEVICE_ABI="$("$ADB" -s "$SERIAL" shell getprop ro.product.cpu.abi 2>/dev/null | tr -d '\r')"
echo "Device ABI: ${DEVICE_ABI:-unknown}"

for entry in "${APPS[@]}"; do
  IFS='|' read -r name pkgs urls <<< "$entry"
  # name filter: ./scripts/install-apks.sh textplus  (no args = all)
  if [ "$#" -gt 0 ]; then
    matched=""
    for want in "$@"; do [ "$want" = "$name" ] && matched=1; done
    [ -n "$matched" ] || continue
  fi
  echo
  echo "== $name ($pkgs) =="

  if is_installed "$pkgs"; then
    echo "  already installed, skipping"
    continue
  fi

  dest="$APK_DIR/$name.apk"
  got=""

  if is_zip "$dest"; then
    if has_arm_libs "$dest"; then
      echo "  using existing $(basename "$dest")"
      got="$dest"
    else
      echo "  existing $(basename "$dest") has no arm native libs — discarding"
      rm -f "$dest"
    fi
  fi

  if [ -z "$got" ]; then
    IFS=',' read -ra ulist <<< "$urls"
    for url in "${ulist[@]}"; do
      echo "  downloading $url"
      if download "$url" "$dest"; then got="$dest"; break; fi
      scraped="$(scrape_apk_url "$url")"
      if [ -n "$scraped" ] && download "$scraped" "$dest"; then
        echo "    (via link scraped from page)"
        got="$dest"
        break
      fi
    done
    if [ -z "$got" ]; then
      echo "  could not download a valid APK (zip + arm libs) automatically."
      echo "  -> Download the $name APK/XAPK manually and copy it to:"
      echo "     $dest"
      echo "     (XAPK bundles are fine — this script installs all parts.)"
      echo "     then re-run: ./scripts/install-apks.sh"
      continue
    fi
  fi

  if install_apk_file "$dest" "$pkgs"; then
    if is_installed "$pkgs"; then
      # Best-effort: pre-grant permissions so the first run is smooth
      gpl=()
      IFS=',' read -ra gpl <<< "$pkgs"
      for p in "${gpl[@]}"; do
        for perm in android.permission.CAMERA android.permission.RECORD_AUDIO \
                   android.permission.READ_EXTERNAL_STORAGE android.permission.WRITE_EXTERNAL_STORAGE \
                   android.permission.POST_NOTIFICATIONS android.permission.READ_MEDIA_IMAGES \
                   android.permission.READ_MEDIA_VIDEO android.permission.READ_MEDIA_AUDIO; do
          "$ADB" -s "$SERIAL" shell pm grant "$p" "$perm" >/dev/null 2>&1 || true
        done
      done
      echo "  verified installed + permissions pre-granted (best effort)"
    else
      echo "  WARNING: install reported success but package not found!"
    fi
  else
    echo "  NOTE: if the failure is INSTALL_FAILED_NO_MATCHING_ABIS, this app does"
    echo "  not ship binaries for ${DEVICE_ABI:-this ABI}. Zangi, for example, is"
    echo "  ARM-only: run on a Graviton (t4g.*) instance for all three apps."
  fi
done

echo
echo "== Installed packages =="
"$ADB" -s "$SERIAL" shell pm list packages 2>/dev/null | grep -E 'whatsapp|telegram|zangi|textplus|gogii|vending' || true
