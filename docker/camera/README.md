# docker/camera — vendored Phase 2 camera + mic sources

Everything here (except this file) comes from
[holtdroid/holtdroid-redroid](https://github.com/holtdroid/holtdroid-redroid)
and [holtdroid/holtdroid](https://github.com/holtdroid/holtdroid), licensed
under the **Apache License2.0** (`LICENSE-HOLTDROID.txt`).

| File | Origin | Purpose |
|---|---|---|
| `hal.cpp`, `build.sh`, `include/` | holtdroid-redroid `build/camera/` | AIDL camera provider (`ICameraProvider/holtdroid/0`), NDK-built against the target image's own libs |
| `android.hardware.camera.provider-holtdroid.rc` | ditto | init service stanza |
| `android.hardware.camera.provider-holtdroid.xml` | ditto | VINTF manifest fragment |
| `android.hardware.camera.xml` | ditto | declares `android.hardware.camera` / `.any` features |
| `Mic.java` | holtdroid `images/session/Mic.java` | `app_process` helper: AudioPolicy loopback so app recordings hear PCM from the `@streaming-mic` abstract socket |

Upstream docs: <https://holtdroid.dev/configuration/emulator/> (camera +
microphone concept pages describe the socket protocols we reuse).

We intentionally do **not** use holtdroid's published images: their arm64
variants are built on redroid's `_64only` base, which cannot install 32-bit
ARM apps (Zangi). Our `Dockerfile.camera` injects the same camera stack into
stock redroid's *plain* arm64 base instead, and skips their k8s/unprivileged
init wrapper, Wi-Fi stack and WebView swap — not needed on this privileged
single-node setup.
## Build pipeline (Phase 2 HAL)

`docker/Dockerfile.camera` (the image build) does **not** compile on your
box — it `COPY`s the provider binary + `mic.dex` from
`docker/hal-prebuilt/<arch>/` in the build context. (A GitHub release was
the first transport, but this repo is private: unauthenticated release
downloads 404 inside `docker build`, and the box has no token to give it.)

Assets are produced by `.github/workflows/hal.yml` on every push touching
this directory: both arches build natively on GitHub runners (the
`camera-build` stage runs on `$BUILDPLATFORM` — never under qemu — and the
x86_64-hosted NDK cross-compiles for `HAL_ARCH`), the results are pushed to
the **`hal-assets` branch**, and the workflow then validates the complete
image from that context — exactly what the server box will build. Sync into
the session branch when assets change:

```sh
git fetch origin hal-assets
git checkout origin/hal-assets -- docker/hal-prebuilt
git add docker/hal-prebuilt && git commit -m "chore(hal): sync prebuilt assets"
```

Manual asset rebuild (any amd64 Linux with Docker):

```sh
docker buildx build -f docker/Dockerfile.camera --platform linux/arm64 \
  --build-arg HAL_ARCH=arm64 --target camera-artifacts \
  --output type=local,dest=out .
```

The source stages stay in the Dockerfile for full source builds; assembling
the image entirely from source means swapping the context COPYs for
`camera-on` + the `camera-build` mic.dex line (slow on arm64 boxes — clang
under qemu — which is exactly why CI-built assets are the default).
