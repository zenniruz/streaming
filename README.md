# PocketDroid — WhatsApp · Telegram · Zangi · TextPlus · any APK, in your browser

A personal web app that runs **real Android apps** — WhatsApp, Telegram,
Zangi, TextPlus, plus **any APK you upload** with **➕ Load new app** — inside
a container on your Ubuntu EC2 box and streams them to any
browser — phone or desktop. Click a card, the app launches on its own Android
virtual display, and you control it with touch/keyboard as if it were another
phone.

```
┌──────────────┐   HTTP + WebSocket (H.264 video, touch, keys)
│   Browser    │ ─────────────────────────────────────────────┐
│ phone/desktop│                                              │
└──────────────┘                                              ▼
                                              ┌──────────────────────────┐
        sudo ./setup.sh  →  ./start.sh        │  launcher (Node, :3000)  │
                                              │  · app cards + UI        │
                                              │  · /stream reverse proxy │
                                              │  · Media Studio API      │
                                              └───────┬──────────┬───────┘
                                                      │          │
                              /stream pass-through + WS│          │ ffmpeg → /dev/video0
                                                      ▼          ▼
┌─────────────────────────────────────────────┐   ┌──────────────────────┐
│ redroid (privileged container, :5555 loop)  │◄──│ ws-scrcpy (container)│
│ Android 12 userspace on YOUR host kernel    │adb│ scrcpy v5.0.1 server │
│ · WhatsApp · Telegram · Zangi · TextPlus     │   │ + browser client     │
│ · NO KVM needed (binder, not virtualization)│   │ (:8000 loop, /stream)│
└─────────────────────────────────────────────┘   └──────────────────────┘
```

---

## How it works (the investigation your team asked for)

| Team question | Answer |
|---|---|
| **Android on the server** | ✅ **redroid** (Android-in-Docker). Your team is right that the regular emulator needs KVM — but redroid is *not* an emulator: it runs the Android userspace directly on the host kernel. **No KVM, no nested virt.** The only kernel requirement is **binder** (`binderfs`), which Ubuntu/AWS kernels ship as `binder_linux` in `linux-modules-extra-$(uname -r)`. `setup.sh` installs and persists it automatically. |
| **Streaming** | ✅ **scrcpy v5.0.1** (device side) + **ws-scrcpy-plus** (browser side): H.264 over WebSocket, decoded in-browser (WebCodecs on HTTPS/localhost, automatic MSE/WebAssembly fallback on plain HTTP), touch/mouse/keyboard injected back through scrcpy's control channel. It also supports audio forwarding (Android 11+) and **virtual displays** — each app button opens the app on its own virtual screen, so the three apps behave like three separate phones. |
| **Web app** | ✅ Node/Express launcher: three cards → `am start`-equivalent launch via shareable stream links (`/stream/<device>/<package>` — ws-scrcpy starts the app itself), reverse-proxies the stream at `/stream`, plus a Media Studio for your call-media uploads. |
| **CPU type** | ⚠️ **Partly right, but more specific:** WhatsApp and Telegram ship **x86_64 + ARM** APKs — they run natively on *either* instance type. **Zangi is ARM-only** (`armeabi-v7a`/`arm64-v8a`), so on an x86 instance (t2/t3) it fails with `INSTALL_FAILED_NO_MATCHING_ABIS` and stock redroid has no ARM translation layer. **For all three apps use an ARM instance (t4g.medium = 4 GB, Graviton)** — then *everything* runs natively, no translation needed. `setup.sh` detects your architecture and reports per-app install results honestly. |
| **Call media (upload video / record voice)** | ⚠️ **Designed in, host-side pipeline built, Android-side gap is real.** Stock redroid currently ships **no camera HAL and no microphone HAL** (upstream issues [#174](https://github.com/remote-android/redroid-doc/issues/174), [#857](https://github.com/remote-android/redroid-doc/issues/857)) — apps see a black camera and silence no matter what we feed the host. The Media Studio therefore implements everything up to that boundary (upload → ffmpeg → `v4l2loopback` virtual camera, voice recording → server storage → host playback) so **Phase 2 only has to close the last gap** (v4l2 camera HAL build + audio socket daemon — a working recipe exists, see [Phase 2](#phase-2-calls-camera--microphone)). |

---

## Prerequisites

- An Ubuntu EC2 instance (tested target: **Ubuntu 22.04/24.04, 4 GB RAM, 20 GB disk**)
- SSH access with a user that can `sudo`
- **Open TCP port `3000` in your EC2 security group** (EC2 console → Instances → your box → Security → Security groups → *Edit inbound rules* → Add rule: Type *Custom TCP*, Port `3000`, Source *My IP*).
  > Only `3000` is ever published. Android's adb (`5555`) and the stream
  > server (`8000`) are bound to `127.0.0.1` on purpose — see [Security](#security).
- Recommended for all three apps: an **ARM instance** (`t4g.medium`). On x86
  everything works except Zangi (see above).

---

## Quick start — two commands

```bash
git clone https://github.com/zenniruz/streaming.git
cd streaming
```

```bash
sudo ./setup.sh     # command 1 — one-time host prep (≈3–8 min)
```

```bash
./start.sh          # command 2 — boot the stack
```

Then open **`http://<your-ec2-public-ip>:3000`** (start.sh prints the exact
URL). First Android boot takes **1–3 minutes**; the cards light up once it's
ready.

That's it. On later reboots just run `./start.sh` (or nothing — Docker and the
launcher service are enabled at boot by `setup.sh`).

**What `setup.sh` does:** installs Docker / Node 22 / adb / ffmpeg, loads and
persists the binder kernel module, adds a 2 GB swapfile if missing, installs
npm dependencies, starts Android, downloads + installs the three APKs,
pre-grants permissions, and installs the `streaming-app` systemd unit. It is
idempotent — re-run it any time.

---

## Using the site

- **Home** — app cards (WhatsApp / Telegram / Zangi / TextPlus **+ every APK
  you upload via ➕ Load new app**) + live status pill
  (`● Android ready`, `○ booting…`, `● offline`).
- **Desktop** — the stream opens inside a phone frame; **mobile** — it goes
  fullscreen and sits flush in the viewport (safe-area aware).
- **In the stream** — click/tap/drag = real touches, physical keyboard = real
  keys, mouse wheel = scrolling. The toolbar has settings, clipboard, rotate,
  disconnect.
- **🔊 sound** — first time, inside the stream: `⋯ → Configure stream →
  Audio ✓`. The choice is remembered per browser. (Honest note: whether app
  audio actually plays depends on redroid's partial audio support — see
  [calls](#phase-2-calls-camera--microphone).)
- **⛶ / ↗** — fullscreen, open the raw stream link in a new tab.
- **Media Studio** — upload a video (→ loops into the host virtual camera via
  ffmpeg) and record voice notes (→ stored on the server). Status chips tell
  you exactly what's live vs. what's waiting for Phase 2.

---

## Apps & instance architecture

| App | Package | APK architectures | x86 EC2 | ARM EC2 |
|---|---|---|---|---|
| WhatsApp | `com.whatsapp` | arm64 + armeabi + **x86 + x86_64** | ✅ native | ✅ native |
| Telegram | `org.telegram.messenger` **or** `org.telegram.messenger.web`¹ | arm64 + armeabi + **x86 + x86_64** | ✅ native | ✅ native |
| Zangi | `com.beint.zangi` | **arm only** | ❌ ABI fail | ✅ native |
| TextPlus | `com.gogii.textplus` | **arm only** (XAPK split, `armeabi-v7a`) | ❌ ABI fail | ✅ native |

¹ The official direct download (`telegram.org/dl/android/apk`) currently
serves the "web" variant with package `org.telegram.messenger.web`. Same app,
same account — the installer and the launcher accept **both** package names
automatically.

```bash
uname -m     # x86_64 → Zangi/TextPlus won't install.  aarch64 → all four fine.
```

### Load any app (APK upload)

The home page has **➕ Load new app** — pick any Android `.apk` / `.xapk`
(up to 512 MB) and it installs straight into the container
(`adb install -r -g -i com.android.vending`; XAPK/split bundles are
extracted and installed with `install-multiple`, so ARM library splits are
included). Runtime permissions (camera, mic, contacts) are granted at
install time. The install is recorded with the Play Store as its installer —
that's the install source sideload-checking apps (e.g. TextPlus's "Check
that Google Play is enabled…") look at. The card list updates the moment the
install finishes: the new app's own box appears next to the catalog ones,
ready to open like any other.

The upload lands in `apks/` and runs through `scripts/install-apk-local.sh`
(the same install logic as the catalog installer). Failures show adb's real
output in the toast — e.g. a signature clash tells you to uninstall the old
copy first.

### Install catalog apps from the shell

```bash
./scripts/install-apks.sh              # every missing catalog app (idempotent)
./scripts/install-apks.sh textplus     # just one — any name from the APPS= list
./scripts/install-apks.sh zangi telegram
```

APKs are downloaded automatically from official sources (with APKPure as
fallback) into `apks/`. Every download is verified to be a real zip **that
contains arm native libraries** before it is installed — split-APK/XAPK
bundles are extracted and installed part-by-part (`install-multiple`), so an
app can never end up library-less (Zangi's grey "install from Google Play"
screen is really its `NativeLibraryMissingActivity` — this check prevents it).
If a download is blocked, grab the APK/XAPK yourself and drop it at
`apks/whatsapp.apk` / `apks/telegram.apk` / `apks/zangi.apk`, then:

```bash
./scripts/install-apks.sh
```

There is **no Play Store** in stock redroid (by design — sideloaded APKs are
the normal path). WhatsApp and Telegram work without Google Play Services;
they're both open in the foreground of the stream anyway.

---

## Phase 2: calls, camera & microphone

**Honest current state** (the UI says this too, on the page):

| Direction | Today | Why |
|---|---|---|
| You see/hear the peer | ✅ mostly | Their video/audio is just screen content in the stream |
| You type / send messages / use all app UI | ✅ | Full touch + keyboard control |
| Peer sees **your camera** | ❌ | redroid has no camera HAL (`/dev/video*` exists in the container but Android never sees a camera) |
| Peer hears **your mic** | ❌ | redroid has no microphone HAL |
| App sounds in your browser (ringtone, voice notes) | ⚠️ maybe | scrcpy audio forwarding works when the image's audio HAL produces a mixer stream — enable **Audio** and test; stock redroid audio is partial |

**What's already built for Phase 2** (this repo):
- `Media Studio` upload → `ffmpeg -stream_loop -1 … -f v4l2 /dev/video0`
  feeding a `v4l2loopback` virtual camera — the host half of a virtual webcam
  is done and toggleable live from the UI.
- Voice recordings stored server-side with host playback for verification.

**What Phase 2 needs** (roughly, in order of difficulty):
1. **Camera:** build/use a redroid image with the AOSP v4l2 camera HAL —
   `USE_CAMERA_V4L2_HAL := true`, `ro.hardware.camera=v4l2`, pass
   `--device=/dev/video0` into the container. A community member got exactly
   this working with a USB camera ([redroid-doc #174](https://github.com/remote-android/redroid-doc/issues/174));
   our v4l2loopback feed drops straight into the same slot.
2. **Microphone:** redroid's `audio.primary.redroid.so` routes audio over a
   unix socket (`/ipc/audio.sock`) in the prebuilt HALs — pair it with a small
   host daemon that plays your recording into that socket (or start from the
   snd-aloop experiments in [#857](https://github.com/remote-android/redroid-doc/issues/857)).
3. **Shortcut:** an LSPosed/Xposed fake-camera module inside the rooted
   container works on stock images but is the most fragile of the three.

Nothing in the app/UI layer has to change for Phase 2 — the Media Studio
buttons will start controlling the Android side once a HAL is present.

---

## Configuration

Copy `.env.example` → `.env` to override defaults:

| Variable | Default | Meaning |
|---|---|---|
| `APP_PORT` | `3000` | Launcher web port |
| `REDROID_TAG` | `12.0.0-latest` | Android image (multi-arch, most battle-tested) |
| `REDROID_MEM` | `1800m` | Android container RAM cap (4 GB box → keep ≤ 2 GB) |
| `REDROID_WIDTH/HEIGHT/DPI/FPS` | `720/1280/240/30` | Emulated phone screen |
| `DEVICE_ID` | `redroid` | Device slug used in stream links (auto-probed) |
| `ACCESS_TOKEN` | *(empty)* | If set, everyone must open `http://ip:3000/?token=…` |

---

## Security (read this)

This stack is built for a **personal lab, no auth by default** — like you
asked. That has consequences:

- **Anyone who can reach port 3000 controls the Android device.** Keep the
  security group locked to your IP, or better, don't publish it at all:
  ```bash
  ssh -L 3000:localhost:3000 ubuntu@<ec2-ip>
  # then open http://localhost:3000  (bonus: WebCodecs unlocks → lowest latency)
  ```
- `5555` (adb) and `8000` (stream) are **loopback-only** in
  `docker-compose.yml` — never publish them; an open adb port is a container
  escape risk on a privileged container.
- Set `ACCESS_TOKEN=…` in `.env` if you ever want a speed bump.
- Traffic is plain HTTP on `:3000`. For real TLS put Caddy/nginx in front
  (ws-scrcpy also supports HTTPS natively — see its `WS_SCRCPY_CONFIG`).
- redroid runs `--privileged` — treat the container like root (it is).

---

## Operations

```bash
./start.sh                 # start everything (idempotent)
./stop.sh                  # stop everything, keep data
./scripts/check-env.sh     # diagnose host: binder, arch, docker, endpoints
./scripts/diag.sh zangi    # app-level snapshot: packages, displays, logcat
                           #   (also: whatsapp / telegram / no arg = everything)
docker logs -f redroid     # Android boot logs
docker logs -f ws-scrcpy   # stream server logs
journalctl -u streaming-app -f   # launcher logs
```

- **Data:** Android's disk lives in `data/redroid/` (apps, logins survive
  restarts). Uploads in `data/media/`. Both are git-ignored.
- **Reboot:** Docker and `streaming-app` are enabled at boot; Android comes
  back via compose `restart: unless-stopped`. If the launcher didn't come up,
  run `./start.sh`.
- **RAM:** healthy steady state on a 4 GB box ≈ Android 1.4 GB + stream
  ~200 MB + launcher ~80 MB + OS ~700 MB, with 2 GB swap as buffer. If the
  box OOMs during a call, lower `REDROID_FPS=24` or `REDROID_WIDTH=640` in
  `.env`.

---

## Troubleshooting

| Symptom | Fix |
|---|---|
| `setup.sh`: *"no binder support found"* | `sudo apt install linux-modules-extra-$(uname -r)` then `sudo modprobe binder_linux devices="binder,hwbinder,vndbinder"`. Still nothing → kernel lacks binderfs; Ubuntu generic HWE kernels have it (`sudo apt install linux-generic-hwe-$(lsb_release -rs)` + reboot). |
| Android never finishes boot | `docker logs redroid` — common causes: binder missing (above), OOM (raise swap / lower `REDROID_MEM`), or a bad image tag (try `REDROID_TAG=12.0.0-latest`). |
| Cards say **"not installed"** for Zangi on x86 | Expected — ARM-only APK. Use a `t4g.*` instance for all three apps, or see [Phase 2](#phase-2-calls-camera--microphone) for translation. |
| **Zangi opens to a grey "Please install Zangi from Google Play" screen** | Misleading message — logcat shows `NativeLibraryMissingActivity`: the installed APK had no native libs (base-only download). Fix: `rm apks/zangi.apk && ./scripts/install-apks.sh` — the script now rejects library-less APKs and installs full split sets. Confirm with `./scripts/diag.sh zangi`. |
| **Telegram installed but card says "not installed"** | You have the `.web` variant (`org.telegram.messenger.web`) from the official direct link — current code accepts both package names; `git pull` and refresh. |
| **WhatsApp opens but the screen is blank** | Capture the evidence: `./scripts/diag.sh whatsapp` (shows whether the activity resumed, on which display, and any crash) — then check whether it resumed on the *main* display instead of the stream's virtual display. |
| APK download fails (403/blocked) | Download manually → `apks/<name>.apk` → `./scripts/install-apks.sh` (XAPK bundles work too) |
| Black stream / "stream server offline" | `docker logs ws-scrcpy`; confirm `docker ps` shows both containers; `curl -s localhost:8000/stream/` should return HTML. |
| High latency / choppy video | Prefer the **SSH-tunnel localhost** URL (enables WebCodecs), close other streams (⋮ → Disconnect), drop `REDROID_FPS`/resolution, make sure nothing else is transcoding. |
| `v4l2loopback` won't load | Needs `linux-headers-$(uname -r)` matching your kernel; reboot after installing headers, then `sudo modprobe v4l2loopback`. Media Studio shows the live state either way. |
| Port 3000 already taken | `APP_PORT=8080 ./start.sh` (and open that port in the security group). |
| Phone browser: no picture, desktop fine | Some mobile browsers need HTTPS for WebCodecs; the MSE fallback usually still works over HTTP — or use the SSH tunnel with port forwarding for localhost. |

---

## Project layout

```
├── setup.sh                 # command 1 (sudo) — host prep + Android + APKs
├── start.sh                 # command 2 — boot the stack
├── stop.sh
├── docker-compose.yml       # redroid + ws-scrcpy (loopback ports only)
├── .env.example             # configuration
├── apks/                    # downloaded / manually dropped APKs
├── data/                    # android disk + media uploads (git-ignored)
├── scripts/
│   ├── check-env.sh         # diagnostics
│   ├── install-apks.sh      # download + adb install the 3 apps
│   └── binder-setup.sh      # binderfs persist (installed by setup.sh)
└── server/                  # launcher app (Node/Express, no build step)
    ├── index.js             #   APIs + /stream reverse proxy (HTTP + WS)
    ├── lib/                 #   status, media pipeline, app registry
    └── public/              #   vanilla HTML/CSS/JS front-end
```

---

## Credits & licenses

- [redroid](https://github.com/remote-android/redroid-doc) — Android in Docker (Apache 2.0 / GPL kernel modules)
- [scrcpy](https://github.com/Genymobile/scrcpy) — device-side mirroring (Apache 2.0)
- [ws-scrcpy-plus](https://github.com/EdoardoPauletto/ws-scrcpy-plus) — browser client & WebSocket device server (MIT, by Edoardo Pauletto; fork of NetrisTV/ws-scrcpy)
- App names/trademarks belong to their owners; icons here are simple placeholders.

*Personal experiment — no auth, no multi-tenancy, by design.*
