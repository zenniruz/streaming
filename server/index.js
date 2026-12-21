'use strict';
/**
 * PocketDroid launcher — serves the web UI, exposes status/media APIs and
 * reverse-proxies ws-scrcpy (video stream + WebSocket control) at /stream.
 */
const express = require('express');
const multer = require('multer');
const http = require('http');
const path = require('path');
const fs = require('fs');
const config = require('./lib/config');
const { execFile } = require('child_process');
const apps = require('./lib/apps');
const status = require('./lib/status');
const media = require('./lib/media');
const { streamMiddleware, handleUpgrade } = require('./lib/wsProxy');

const app = express();
app.disable('x-powered-by');
app.use(express.json());

// ---- optional shared secret (ACCESS_TOKEN env; default off) ---------------
if (config.accessToken) {
  app.use((req, res, next) => {
    const token =
      req.query.token ||
      (req.headers.cookie || '').split(/;\s*/).find((c) => c.startsWith('token='))?.slice(6);
    if (token === config.accessToken) {
      if (req.query.token) res.cookie('token', token, { httpOnly: true, sameSite: 'lax' });
      return next();
    }
    res.status(401).send('Missing or wrong ?token=… (see README → ACCESS_TOKEN)');
  });
}

// ---- ws-scrcpy pass-through (HTTP + WebSocket) ----------------------------
app.use(streamMiddleware);

// ---- APIs -----------------------------------------------------------------
app.get('/api/status', async (req, res) => {
  try {
    res.json(await status.getStatus());
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/apps', async (req, res) => {
  try {
    const st = await status.getStatus();
    const deviceId = st.android.deviceId;
    const catalog = apps.map((a) => {
      // Use the package that is actually installed (Telegram's official
      // direct APK is the .web variant), falling back to the primary name.
      const installedPkg = (st.installedPkgs && st.installedPkgs[a.id]) || a.pkg;
      const installed = st.apps[a.id];
      return {
        ...a,
        installed,
        installedPkg: installed ? installedPkg : null,
        streamUrl:
          deviceId && installed ? `/stream/${encodeURIComponent(deviceId)}/${installedPkg}` : null,
      };
    });
    // "Load any app": every OTHER launcher app on the device (uploaded APKs
    // and script installs outside the catalog) becomes a card too.
    const known = new Set(apps.flatMap((a) => a.pkgs));
    const hide = /^(android\.|com\.android\.|com\.motorola\.|com\.sec\.)/;
    const pretty = (pkg) => {
      const tail = pkg.split('.').pop() || pkg;
      return tail.charAt(0).toUpperCase() + tail.slice(1).replace(/[-_]/g, ' ');
    };
    const extras = (st.deviceApps || [])
      .filter((d) => d.pkg && !known.has(d.pkg) && !hide.test(d.pkg))
      .map((d) => ({
        id: d.pkg,
        name: d.label || pretty(d.pkg),
        pkg: d.pkg,
        pkgs: [d.pkg],
        abi: 'installed',
        color: '#5B8DEF',
        tagline: 'Custom app',
        note: d.pkg,
        icon: 'custom',
        installed: true,
        installedPkg: d.pkg,
        streamUrl: deviceId ? `/stream/${encodeURIComponent(deviceId)}/${d.pkg}` : null,
      }));
    res.json([...catalog, ...extras]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ---- media uploads --------------------------------------------------------
media.ensureDirs();

const videoUpload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => cb(null, path.join(media.MEDIA_DIR, 'video')),
    filename: (req, file, cb) => {
      const ext = path.extname(file.originalname).toLowerCase() || '.mp4';
      cb(null, `${Date.now()}${ext}`);
    },
  }),
  limits: { fileSize: 512 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const ok = /mp4|webm|mkv|mov|avi|jpeg|png/.test(file.mimetype) || /\.(mp4|webm|mkv|mov|avi)$/i.test(file.originalname);
    cb(ok ? null : new Error('unsupported file type'), ok);
  },
});

const voiceUpload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => cb(null, path.join(media.MEDIA_DIR, 'voice')),
    filename: (req, file, cb) => {
      const ext = path.extname(file.originalname).toLowerCase() || '.webm';
      cb(null, `${Date.now()}${ext}`);
    },
  }),
  limits: { fileSize: 50 * 1024 * 1024 },
});

app.get('/api/media', (req, res) => res.json(media.getStatus()));

// ---- APK upload: "Load new app" ------------------------------------------
const apkUpload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => {
      const dir = path.join(__dirname, '..', 'apks');
      require('fs').mkdirSync(dir, { recursive: true });
      cb(null, dir);
    },
    filename: (req, file, cb) =>
      cb(null, `${Date.now()}${path.extname(file.originalname).toLowerCase() || '.apk'}`),
  }),
  limits: { fileSize: 512 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const ok = /\.(apk|xapk)$/i.test(file.originalname);
    cb(ok ? null : new Error('only .apk or .xapk files'), ok);
  },
});

app.post('/api/apps/upload', (req, res) => {
  apkUpload.single('file')(req, res, (err) => {
    if (err) return res.status(400).json({ error: err.message });
    if (!req.file) return res.status(400).json({ error: 'no file' });
    execFile(
      'bash',
      [path.join(__dirname, '..', 'scripts', 'install-apk-local.sh'), req.file.path],
      { timeout: 240000 },
      (e, stdout, stderr) => {
        const output = `${stdout || ''}${stderr || ''}`.trim().slice(-4000);
        if (!e) {
          // the script prints PKG=<pkg> for brand-new installs → card instantly
          const m = /PKG=([A-Za-z0-9._]+)/.exec(output);
          status.noteInstalled(m ? m[1] : null);
          status.bumpAppsCache();
        }
        res.json({ ok: !e, output });
      }
    );
  });
});

app.post('/api/media/video', (req, res) => {
  videoUpload.single('file')(req, res, (err) => {
    if (err) return res.status(400).json({ error: err.message });
    if (!req.file) return res.status(400).json({ error: 'no file' });
    res.json({ ok: true, file: req.file.filename, status: media.getStatus() });
  });
});

app.post('/api/media/video/feed', (req, res) => {
  try {
    const r = media.startVideoFeed(req.body.file);
    res.json({ ok: true, ...r, status: media.getStatus() });
  } catch (err) {
    res.status(400).json({ error: err.message, status: media.getStatus() });
  }
});

app.post('/api/media/video/stop', (req, res) => {
  media.stopVideoFeed();
  res.json({ ok: true, status: media.getStatus() });
});

app.post('/api/media/voice', (req, res) => {
  voiceUpload.single('file')(req, res, (err) => {
    if (err) return res.status(400).json({ error: err.message });
    if (!req.file) return res.status(400).json({ error: 'no file' });
    res.json({ ok: true, file: req.file.filename, status: media.getStatus() });
  });
});

app.post('/api/media/voice/play', (req, res) => {
  try {
    const r = media.startVoicePlayback(req.body.file);
    res.json({ ok: true, ...r, status: media.getStatus() });
  } catch (err) {
    res.status(400).json({ error: err.message, status: media.getStatus() });
  }
});

app.post('/api/media/voice/stop', (req, res) => {
  media.stopVoicePlayback();
  res.json({ ok: true, status: media.getStatus() });
});

// ---- Phase 2: device camera / device mic (need REDROID_TAG=phase2-13) ----
app.post('/api/media/device/feed', (req, res) => {
  try {
    const r = media.startDeviceVideoFeed(req.body.file);
    res.json({ ok: true, ...r, status: media.getStatus() });
  } catch (err) {
    res.status(400).json({ error: err.message, status: media.getStatus() });
  }
});

app.post('/api/media/device/stop', (req, res) => {
  media.stopDeviceVideoFeed();
  res.json({ ok: true, status: media.getStatus() });
});

// Live MJPEG of what the device camera is serving — 503 until a feed runs.
app.get('/api/media/device/preview', (req, res) => {
  if (!media.attachDevicePreview(res)) {
    res.status(503).json({ error: 'no active device-camera feed' });
  }
});

// Verification panel: one-shot Android screen PNG (UI polls ~2/s).
app.get('/api/media/device/screen', async (req, res) => {
  const png = await media.deviceScreenPng();
  if (!png) return res.status(503).json({ error: 'screencap failed' });
  res.set('Content-Type', 'image/png');
  res.set('Cache-Control', 'no-store');
  res.send(png);
});

// Launch an in-Android camera view (AOSP camera if present).
app.post('/api/media/device/camera/open', (req, res) => {
  try {
    res.json(media.openDeviceCamera());
  } catch (err) {
    res.status(500).json({ ok: false, message: String(err && err.message || err) });
  }
});

// Filtered camera log tail — what to read when the screen pane is blank.
app.get('/api/media/device/logs', async (req, res) => {
  try {
    res.json({ lines: await media.cameraLogTail() });
  } catch (err) {
    res.status(500).json({ lines: [`log fetch failed: ${err && err.message}`] });
  }
});

app.post('/api/media/mic/feed', (req, res) => {
  try {
    const r = media.startDeviceVoiceFeed(req.body.file);
    res.json({ ok: true, ...r, status: media.getStatus() });
  } catch (err) {
    res.status(400).json({ error: err.message, status: media.getStatus() });
  }
});

app.post('/api/media/mic/stop', (req, res) => {
  media.stopDeviceVoiceFeed();
  res.json({ ok: true, status: media.getStatus() });
});

// ---- static UI ------------------------------------------------------------
app.use('/media-files', express.static(config.paths.media, { maxAge: '1h' }));
app.use(express.static(config.paths.public, { index: 'index.html', maxAge: '5m' }));
app.get('*', (req, res) => {
  res.sendFile(path.join(config.paths.public, 'index.html'));
});

// ---- boot -----------------------------------------------------------------
const server = http.createServer(app);
server.on('upgrade', handleUpgrade);

server.listen(config.port, '0.0.0.0', () => {
  console.log(`[pocketdroid] launcher on http://0.0.0.0:${config.port}`);
  console.log(`[pocketdroid] streaming proxy -> ${config.streamUpstream}/stream/`);
  if (config.accessToken) console.log('[pocketdroid] ACCESS_TOKEN is set (auth enabled)');
  else console.log('[pocketdroid] no auth (personal lab) — keep port 3000 behind a firewall/VPN');
});
