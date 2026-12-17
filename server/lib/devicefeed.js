'use strict';
/**
 * Phase 2 device feeders — host ffmpeg ↔ Android abstract sockets via adb.
 *
 * CAMERA (provider connects OUT to us):
 *   adb reverse localabstract:holtdroid-camera tcp:17301
 *   The AIDL camera provider sends "<w> <h> <fps>\n" and then reads raw I420
 *   frames; adbd tunnels its connection to our TCP server, which answers with
 *   ffmpeg output of the uploaded video (looping, scaled+cropped to the exact
 *   stream size the app asked for). With no listener the HAL serves SMPTE
 *   color bars — useful as the "camera exists" milestone.
 *
 * MIC (we connect IN to the helper):
 *   Mic.java (app_process, started below) listens on LocalServerSocket
 *   @streaming-mic and writes a1-byte handshake; we push stereo 48 kHz s16le
 *   PCM (the format its AudioTrack source expects). Files loop via ffmpeg;
 *   live browser PCM plugs into the same socket later.
 *
 * Both abstract sockets live in the container's network namespace; adb's
 * forward/reverse rules bridge them to loopback TCP on the host — no nsenter.
 */
const net = require('net');
const fs = require('fs');
const { spawn, spawnSync } = require('child_process');

const ADB = process.env.ADB_BIN || 'adb';
const SERIAL = process.env.REDROID_SERIAL || '127.0.0.1:5555';
const CAM_PORT = parseInt(process.env.DEVICE_CAM_PORT || '17301', 10);
const MIC_PORT = parseInt(process.env.DEVICE_MIC_PORT || '17302', 10);
const CAM_SOCKET = 'holtdroid-camera'; // must match docker/camera/hal.cpp kFeed
const MIC_SOCKET = 'streaming-mic'; // argv[0] passed to Mic.java
const MIC_DEX = '/vendor/etc/mic.dex';

function adbSync(args, timeout = 8000) {
  try {
    return spawnSync(ADB, ['-s', SERIAL, ...args], { encoding: 'utf8', timeout });
  } catch (err) {
    return { stdout: '', stderr: String(err), status: -1 };
  }
}

function hasBin(name) {
  try {
    return spawnSync('which', [name], { stdio: 'ignore' }).status === 0;
  } catch {
    return false;
  }
}

function sleepSync(sec) {
  spawnSync('sleep', [String(sec)], { stdio: 'ignore' });
}

/* ------------------------------------------------------------------ adb --- */
let adbCache = { at: 0, ok: false };
function adbOk() {
  const now = Date.now();
  if (now - adbCache.at < 5000) return adbCache.ok;
  const r = adbSync(['get-state'], 4000);
  adbCache = { at: now, ok: (r.stdout || '').trim() === 'device' };
  return adbCache.ok;
}

let rooted = false;
function ensureRoot() {
  if (rooted) return;
  const id = adbSync(['shell', 'id'], 5000);
  if (/uid=0/.test(id.stdout || '')) {
    rooted = true;
    return;
  }
  spawnSync(ADB, ['root'], { timeout: 5000 });
  spawnSync(ADB, ['connect', SERIAL], { timeout: 5000 });
  for (let i = 0; i < 10; i++) {
    sleepSync(1);
    const r = adbSync(['shell', 'id'], 5000);
    if (/uid=0/.test(r.stdout || '')) {
      rooted = true;
      adbCache = { at: 0, ok: false }; // adbd restarted — re-probe
      return;
    }
  }
  throw new Error('adb root failed — needed to register the microphone AudioPolicy');
}

/* --------------------------------------------------------------- camera --- */
const CAM = { server: null, ffmpeg: null, conns: new Set(), file: null, startedAt: 0, log: '', last: null, keepalive: null, preview: null, previewClients: new Set(), previewSeed: null };

function spawnCameraFfmpeg(src, w, h, fps, sock) {
  if (CAM.ffmpeg) {
    try { CAM.ffmpeg.kill('SIGKILL'); } catch { /* already dead */ }
  }
  const vf = `scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h},format=yuv420p`;
  const ff = spawn(
    'ffmpeg',
    ['-hide_banner', '-loglevel', 'error', '-stream_loop', '-1', '-re', '-i', src,
     '-vf', vf, '-r', String(fps), '-f', 'rawvideo', '-'],
    { stdio: ['ignore', 'pipe', 'pipe'] }
  );
  ff.stderr.on('data', (d) => { CAM.log = (CAM.log + d.toString()).slice(-2000); });
  CAM.feedBytes = 0;
  ff.stdout.on('data', (d) => { CAM.feedBytes += d.length; }); // host→HAL visibility
  ff.stdout.pipe(sock);
  ff.on('exit', () => {
    try { sock.end(); } catch { /* closed */ }
    if (CAM.ffmpeg === ff) { CAM.ffmpeg = null; CAM.ffmpegSock = null; }
  });
  CAM.ffmpeg = ff;
  CAM.ffmpegSock = sock;
  CAM.last = { w: +w, h: +h, fps: +fps, at: Date.now() };
}

function startCamera(srcFile) {
  if (!hasBin('ffmpeg')) throw new Error('ffmpeg not installed on host');
  if (!fs.existsSync(srcFile)) throw new Error('uploaded video not found');
  if (!adbOk()) throw new Error(`adb not connected at ${SERIAL} — is redroid running?`);
  stopCamera();
  CAM.logSince = logcatSinceStamp(); // log pane starts fresh for this attempt

  const rev = adbSync(['reverse', `localabstract:${CAM_SOCKET}`, `tcp:${CAM_PORT}`], 5000);
  if (rev.status !== 0) throw new Error(`adb reverse failed: ${(rev.stderr || rev.stdout || '').trim()}`);

  const server = net.createServer((sock) => {
    let buf = Buffer.alloc(0);
    const onHandshake = (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      const nl = buf.indexOf(0x0a);
      if (nl < 0) return;
      sock.removeListener('data', onHandshake);
      const m = buf.slice(0, nl).toString().match(/^(\d+) (\d+) (\d+)/);
      if (!m) {
        sock.destroy();
        return;
      }
      spawnCameraFfmpeg(srcFile, m[1], m[2], m[3], sock);
    };
    sock.on('data', onHandshake);
    sock.on('error', () => { /* HAL dropped */ });
    CAM.conns.add(sock);
    sock.on('close', () => {
      CAM.conns.delete(sock);
      // only the feed OWNED by this socket dies with it — a stale probe
      // closing must not kill a newer connection's live feed
      if (CAM.ffmpeg && CAM.ffmpegSock === sock) {
        try { CAM.ffmpeg.kill('SIGKILL'); } catch { /* already dead */ }
        CAM.ffmpeg = null;
        CAM.ffmpegSock = null;
      }
    });
  });
  server.on('error', (err) => {
    CAM.log = (CAM.log + `server: ${err.message}\n`).slice(-2000);
    if (CAM.server === server) { CAM.server = null; CAM.file = null; }
  });
  server.listen(CAM_PORT, '127.0.0.1', () => {
    CAM.startedAt = Date.now();
    CAM.log = '';
    CAM.last = null;
    startPreview(srcFile); // home-page preview — no handshake required
  });
  // Set state immediately (not in the listen callback) so the Feed POST's
  // response already says running=true — the panel appears on the same click
  // instead of waiting for the next status poll.
  CAM.server = server;
  CAM.file = srcFile;
  // listen() is async but errors surface via 'error'; assume bound (same tick
  // for loopback) — status reads CAM.server which we set in the callback.

  // adb reverse rules die whenever the adb server or the adbd connection
  // resets; re-assert every 5 s while a session is armed so the HAL can
  // always connect (a dropped rule silently starves the feed).
  if (CAM.keepalive) clearInterval(CAM.keepalive);
  CAM.keepalive = setInterval(() => {
    if (!CAM.server) return;
    const l = adbSync(['reverse', '--list'], 4000);
    if (!(l.stdout || '').includes(`localabstract:${CAM_SOCKET}`)) {
      const r = adbSync(['reverse', `localabstract:${CAM_SOCKET}`, `tcp:${CAM_PORT}`], 5000);
      CAM.log = (CAM.log + (r.status === 0
        ? 'reverse re-armed after drop\n'
        : 'reverse re-arm FAILED\n')).slice(-2000);
    }
  }, 5000);
  return { port: CAM_PORT };
}

// Live MJPEG preview of exactly what the device camera serves — starts with
// the feed (no app or handshake needed) so the home page shows proof of life
// the instant Feed is pressed. Same source + crop as the HAL pipe.
function startPreview(srcFile) {
  stopPreview();
  const ff = spawn(
    'ffmpeg',
    ['-hide_banner', '-loglevel', 'error', '-stream_loop', '-1', '-re', '-i', srcFile,
     '-vf', 'scale=320:240:force_original_aspect_ratio=increase,crop=320:240',
     '-r', '10', '-f', 'mjpeg', '-q:v', '5', '-'],
    { stdio: ['ignore', 'pipe', 'ignore'] }
  );
  // Chrome's multipart/x-mixed-replace parser needs real MIME parts: raw
  // JPEG chunks move bytes (curl counts KBs) but the <img> stays black.
  // Reassemble complete frames on SOI/EOI markers, wrap each as a part.
  const PART_HEAD = Buffer.from('--frame\r\nContent-Type: image/jpeg\r\n\r\n');
  const PART_TAIL = Buffer.from('\r\n');
  const SOI = Buffer.from([0xff, 0xd8]);
  const EOI = Buffer.from([0xff, 0xd9]);
  let buf = Buffer.alloc(0);
  ff.stdout.on('data', (d) => {
    buf = Buffer.concat([buf, d]);
    if (buf.length > 4 * 1024 * 1024) buf = buf.subarray(-2 * 1024 * 1024);
    for (;;) {
      const soi = buf.indexOf(SOI);
      if (soi < 0) { buf = Buffer.alloc(0); break; }
      const eoi = buf.indexOf(EOI, soi + 2);
      if (eoi < 0) { if (soi > 0) buf = buf.subarray(soi); break; }
      const frame = buf.subarray(soi, eoi + 2);
      buf = buf.subarray(eoi + 2);
      const part = Buffer.concat([PART_HEAD, frame, PART_TAIL]);
      CAM.previewSeed = part; // latest complete frame — new clients paint instantly
      for (const res of [...CAM.previewClients]) {
        if (res.writableEnded || res.destroyed) { detachPreview(res); continue; }
        try { res.write(part); } catch { detachPreview(res); }
      }
    }
  });
  ff.on('exit', () => { if (CAM.preview === ff) CAM.preview = null; });
  CAM.preview = ff;
}

function detachPreview(res) {
  CAM.previewClients.delete(res);
  try { res.end(); } catch { /* noop */ }
}

function stopPreview() {
  if (CAM.preview) {
    try { CAM.preview.kill('SIGKILL'); } catch { /* already dead */ }
    CAM.preview = null;
  }
  CAM.previewSeed = null;
  for (const res of [...CAM.previewClients]) detachPreview(res);
  CAM.previewClients.clear();
}

// Express route handler: attach this response as an MJPEG client.
// Returns false when no feed is running (caller replies 503).
function attachPreview(res) {
  if (!CAM.preview || !CAM.file) return false;
  res.writeHead(200, {
    'Content-Type': 'multipart/x-mixed-replace; boundary=frame',
    'Cache-Control': 'no-cache, no-store, must-revalidate',
    Connection: 'keep-alive',
  });
  if (CAM.previewSeed) { try { res.write(CAM.previewSeed); } catch { /* client gone */ } }
  CAM.previewClients.add(res);
  res.on('close', () => CAM.previewClients.delete(res));
  // A vanished browser tab makes res emit 'error' — unhandled, that crashes
  // the whole server (backend blips, "Failed to fetch" everywhere).
  res.on('error', () => detachPreview(res));
  return true;
}

// ---- verification panel: Android screen, camera launcher, log tail ---------
// One-shot PNG of the Android screen (async — the UI polls ~2/s; a spawnSync
// here would block the whole server).
function screenPngAsync() {
  return new Promise((resolve) => {
    const chunks = [];
    let p;
    try {
      p = spawn(ADB, ['-s', SERIAL, 'exec-out', 'screencap', '-p'], { stdio: ['ignore', 'pipe', 'ignore'] });
    } catch {
      resolve(null);
      return;
    }
    const timer = setTimeout(() => { try { p.kill('SIGKILL'); } catch { /* dead */ } resolve(null); }, 8000);
    p.stdout.on('data', (c) => chunks.push(c));
    p.on('error', () => { clearTimeout(timer); resolve(null); });
    p.on('close', (code) => {
      clearTimeout(timer);
      const buf = Buffer.concat(chunks);
      resolve(code === 0 && buf.length > 100 ? buf : null);
    });
  });
}

// Launch a camera view inside Android (AOSP Camera2 if present) so the screen
// pane shows the virtual camera feed — or a precise message if none exists.
// Device-local wall clock for logcat -T (redroid and the box are both UTC).
function logcatSinceStamp() {
  const d = new Date();
  const p = (n, w = 2) => String(n).padStart(w, '0');
  return `${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}.${p(d.getMilliseconds(), 3)}`;
}

// camera2's first-run "Remember photo locations?" screen is in-app UI — no
// pm grant can skip it. Dump the UI, find NEXT, tap its true center.
function dismissCameraOnboarding() {
  try {
    adbSync(['shell', 'uiautomator', 'dump', '/sdcard/ui.xml'], 6000);
    const r = adbSync(['shell', 'cat', '/sdcard/ui.xml'], 6000);
    const xml = r.stdout || '';
    const re = /text="NEXT"[^>]*bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/;
    const alt = /bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"[^>]*text="NEXT"/;
    const m = re.exec(xml) || alt.exec(xml);
    if (!m) return '';
    const x = Math.round((Number(m[1]) + Number(m[3])) / 2);
    const y = Math.round((Number(m[2]) + Number(m[4])) / 2);
    adbSync(['shell', 'input', 'tap', String(x), String(y)], 5000);
    return `auto-tapped NEXT (${x},${y}) on photo-locations dialog`;
  } catch {
    return '';
  }
}

function openDeviceCamera() {
  const actions = ['android.media.action.STILL_IMAGE_CAMERA', 'android.media.action.IMAGE_CAPTURE'];
  for (const act of actions) {
    const r = adbSync(['shell', 'cmd', 'package', 'resolve-activity', '--brief', '-a', act], 6000);
    const lines = (r.stdout || '').trim().split('\n').filter(Boolean);
    const comp = lines[lines.length - 1] || '';
    if (!comp.includes('/')) continue;
    // kill any stuck permission dialog, pre-grant, then start clean — the
    // AOSP camera otherwise parks on its teal dialog and never opens a session
    const pkg = comp.split('/')[0];
    try { adbSync(['shell', 'am', 'force-stop', pkg], 5000); } catch { /* noop */ }
    // grant everything up front and SURFACE failures in the button message —
    // a silent pm-grant error is exactly how we ended up staring at dialogs
    const grantErrs = [];
    for (const perm of ['android.permission.CAMERA', 'android.permission.RECORD_AUDIO',
      'android.permission.READ_MEDIA_IMAGES', 'android.permission.READ_MEDIA_VIDEO',
      'android.permission.ACCESS_COARSE_LOCATION', 'android.permission.ACCESS_FINE_LOCATION',
      'android.permission.READ_EXTERNAL_STORAGE']) {
      let g;
      try { g = adbSync(['shell', 'pm', 'grant', '--user', '0', pkg, perm], 5000); } catch (e) { g = { status: -1, stderr: String(e && e.message || e) }; }
      if (!g || g.status !== 0) {
        const detail = `${(g && g.stderr || '').trim()} ${(g && g.stdout || '').trim()}`.replace(/\s+/g, ' ').trim();
        grantErrs.push(`${perm.split('.').pop()}: ${detail.slice(0, 90) || 'exit ' + (g && g.status)}`);
      }
    }
    CAM.logSince = logcatSinceStamp(); // fresh log pane for THIS attempt
    const st = adbSync(['shell', 'am', 'start', '-n', comp], 8000);
    const msg = `${(st.stdout || '').trim()} ${(st.stderr || '').trim()}`.trim().replace(/\s+/g, ' ').slice(0, 300);
    const ok = st.status === 0 && !/Error|Exception|Unable/i.test(msg);
    let onb = '';
    if (ok) {
      adbSync(['shell', 'sleep', '1'], 4000); // let the dialog render
      onb = dismissCameraOnboarding();
      if (!onb) { adbSync(['shell', 'sleep', '1'], 4000); onb = dismissCameraOnboarding(); }
    }
    const grantNote = grantErrs.length ? ` | grant issues: ${grantErrs.join('; ')}` : ' | all perms granted';
    return { ok, component: comp, message: ok ? `started ${comp} — watch the screen pane${grantNote}${onb ? ` | ${onb}` : ''}` : msg || 'am start failed' };
  }
  return {
    ok: false,
    message: 'No camera app on this image — open one manually (Telegram → 📎 → Camera) and watch the screen pane.',
  };
}

// Filtered camera log tail for the panel (blank ⇒ the lines below say why).
// Async spawn — a spawnSync here blocks the event loop and makes every other
// request time out ("Failed to fetch").
function cameraLogTailAsync(n = 40) {
  return new Promise((resolve) => {
    const chunks = [];
    let p;
    try {
      // NO -e: logcat's regex matches the MESSAGE column only, so tag-only
      // hits like `HoltdroidCamera: opened` were silently invisible. Broad
      // dump; filtering (full line + since-cursor) happens in JS below.
      p = spawn(ADB, ['-s', SERIAL, 'logcat', '-d', '-t', '20000', '-v', 'threadtime'], { stdio: ['ignore', 'pipe', 'ignore'] });
    } catch {
      resolve([]);
      return;
    }
    const timer = setTimeout(() => { try { p.kill('SIGKILL'); } catch { /* dead */ } resolve([]); }, 10000);
    p.stdout.on('data', (c) => chunks.push(c));
    p.on('error', () => { clearTimeout(timer); resolve([]); });
    p.on('close', () => {
      clearTimeout(timer);
      const re = /HoltdroidCamera|no frames from|configureStreams|CameraService|Camera2-|openCamera|EglBase|FATAL EXCEPTION|CameraDevice/;
      const since = CAM.logSince; // same 'MM-DD HH:MM:SS.mmm' prefix format
      const lines = Buffer.concat(chunks).toString('utf8').split('\n')
        .filter((l) => re.test(l) && (!since || l.substring(0, 18) >= since));
      resolve(lines.slice(-n));
    });
  });
}

function stopCamera() {
  if (CAM.keepalive) { clearInterval(CAM.keepalive); CAM.keepalive = null; }
  stopPreview();
  for (const c of [...CAM.conns]) {
    try { c.destroy(); } catch { /* noop */ }
  }
  CAM.conns.clear();
  if (CAM.ffmpeg) {
    try { CAM.ffmpeg.kill('SIGKILL'); } catch { /* noop */ }
    CAM.ffmpeg = null;
  }
  if (CAM.server) {
    try { CAM.server.close(); } catch { /* noop */ }
    CAM.server = null;
  }
  adbSync(['reverse', '--remove', `localabstract:${CAM_SOCKET}`], 4000);
  // return the device home — the camera view we opened closes with the feed
  try { adbSync(['shell', 'input', 'keyevent', 'KEYCODE_HOME'], 4000); } catch { /* device away */ }
  CAM.file = null;
  CAM.startedAt = 0;
  CAM.last = null;
  return true;
}

/* ------------------------------------------------------------------ mic --- */
const MIC = { helper: null, sock: null, ffmpeg: null, file: null, startedAt: 0, log: '' };

function helperAlive() {
  return !!(MIC.helper && MIC.helper.exitCode === null);
}

function startHelper() {
  if (helperAlive()) return;
  ensureRoot();
  const helper = spawn(
    ADB,
    ['-s', SERIAL, 'shell', `CLASSPATH=${MIC_DEX} app_process / Mic ${MIC_SOCKET}`],
    { stdio: ['ignore', 'pipe', 'pipe'] }
  );
  helper.stderr.on('data', (d) => { MIC.log = (MIC.log + d.toString()).slice(-2000); });
  helper.stdout.on('data', (d) => { MIC.log = (MIC.log + d.toString()).slice(-2000); });
  helper.on('exit', (code) => {
    MIC.log = (MIC.log + `helper exited (${code})\n`).slice(-2000);
    if (MIC.helper === helper) MIC.helper = null;
  });
  MIC.helper = helper;
}

function connectMicSocket(attempt, cb) {
  const sock = net.connect(MIC_PORT, '127.0.0.1');
  let handshaken = false;
  sock.once('connect', () => {
    // Mic.java writes one0 byte once its AudioTrack source is playing.
    const onByte = (d) => {
      if (d.length < 1) return;
      sock.removeListener('data', onByte);
      handshaken = true;
      cb(sock);
    };
    sock.on('data', onByte);
    setTimeout(() => {
      if (!handshaken && !sock.destroyed) cb(sock); // no byte seen — try anyway
    }, 1500);
  });
  sock.on('error', () => {
    if (attempt < 12) setTimeout(() => connectMicSocket(attempt + 1, cb), 500);
    else {
      MIC.log = (MIC.log + 'mic socket unreachable (helper not listening?)\n').slice(-2000);
      if (MIC.ffmpeg) {
        try { MIC.ffmpeg.kill('SIGKILL'); } catch { /* noop */ }
        MIC.ffmpeg = null;
      }
      MIC.file = null;
      MIC.startedAt = 0;
    }
  });
}

function spawnMicFfmpeg(src, sock) {
  if (MIC.ffmpeg) {
    try { MIC.ffmpeg.kill('SIGKILL'); } catch { /* noop */ }
  }
  const ff = spawn(
    'ffmpeg',
    ['-hide_banner', '-loglevel', 'error', '-stream_loop', '-1', '-re', '-i', src,
     '-f', 's16le', '-ar', '48000', '-ac', '2', '-'],
    { stdio: ['ignore', 'pipe', 'pipe'] }
  );
  ff.stderr.on('data', (d) => { MIC.log = (MIC.log + d.toString()).slice(-2000); });
  ff.stdout.pipe(sock);
  ff.on('exit', () => {
    try { sock.end(); } catch { /* noop */ }
    if (MIC.ffmpeg === ff) MIC.ffmpeg = null;
  });
  MIC.ffmpeg = ff;
}

function startMic(srcFile) {
  if (!hasBin('ffmpeg')) throw new Error('ffmpeg not installed on host');
  if (!fs.existsSync(srcFile)) throw new Error('recording not found');
  if (!adbOk()) throw new Error(`adb not connected at ${SERIAL} — is redroid running?`);
  stopMic();

  startHelper();
  const fwd = adbSync(['forward', `tcp:${MIC_PORT}`, `localabstract:${MIC_SOCKET}`], 5000);
  if (fwd.status !== 0) throw new Error(`adb forward failed: ${(fwd.stderr || fwd.stdout || '').trim()}`);

  connectMicSocket(0, (sock) => {
    MIC.sock = sock;
    sock.on('error', () => { /* helper went away */ });
    sock.on('close', () => {
      if (MIC.ffmpeg) {
        try { MIC.ffmpeg.kill('SIGKILL'); } catch { /* noop */ }
        MIC.ffmpeg = null;
      }
      if (MIC.sock === sock) MIC.sock = null;
    });
    spawnMicFfmpeg(srcFile, sock);
  });
  MIC.file = srcFile;
  MIC.startedAt = Date.now();
  MIC.log = '';
  return { port: MIC_PORT };
}

function stopMic() {
  if (MIC.ffmpeg) {
    try { MIC.ffmpeg.kill('SIGKILL'); } catch { /* noop */ }
    MIC.ffmpeg = null;
  }
  if (MIC.sock) {
    try { MIC.sock.destroy(); } catch { /* noop */ }
    MIC.sock = null;
  }
  if (MIC.helper) {
    try { MIC.helper.kill('SIGKILL'); } catch { /* noop */ }
    MIC.helper = null;
  }
  adbSync(['forward', '--remove', `tcp:${MIC_PORT}`], 4000);
  MIC.file = null;
  MIC.startedAt = 0;
  return true;
}

/* --------------------------------------------------------------- status --- */
const HAL = { at: 0, camera: false, mic: false };

function getAndroidSide() {
  const now = Date.now();
  if (now - HAL.at > 60000) {
    let camera = false;
    let mic = false;
    if (adbOk()) {
      const lshal = adbSync(['shell', 'lshal', '-s'], 8000);
      camera = /holtdroid/.test(lshal.stdout || '');
      if (!camera) {
        // lshal can miss the lazily-registered provider even while
        // cameraserver is connected — dumpsys media.camera never does.
        const dump = adbSync(['shell', 'dumpsys', 'media.camera'], 8000);
        camera = /holtdroid/.test(dump.stdout || '');
      }
      mic = adbSync(['shell', 'ls', MIC_DEX], 5000).status === 0;
    }
    HAL.at = now;
    HAL.camera = camera;
    HAL.mic = mic;
  }
  return {
    cameraHal: HAL.camera,
    micHal: HAL.mic,
    reason: HAL.camera
      ? 'AIDL camera provider holtdroid/0 registered + mic helper present (Phase 2 image)'
      : 'camera provider not registered — build docker/Dockerfile.camera and set REDROID_TAG=phase2-13',
  };
}

function getStatus() {
  return {
    adb: adbOk(),
    camera: {
      running: !!(CAM.server && CAM.file),
      file: CAM.file,
      startedAt: CAM.startedAt || null,
      last: CAM.last,
      bytes: CAM.feedBytes || 0,
      port: CAM_PORT,
      log: CAM.log.slice(-500),
    },
    mic: {
      running: !!(MIC.file && (helperAlive() || MIC.ffmpeg)),
      file: MIC.file,
      startedAt: MIC.startedAt || null,
      helper: helperAlive(),
      port: MIC_PORT,
      log: MIC.log.slice(-500),
    },
  };
}

module.exports = {
  startCamera,
  stopCamera,
  startMic,
  stopMic,
  getStatus,
  getAndroidSide,
  attachPreview,
  screenPngAsync,
  openDeviceCamera,
  cameraLogTailAsync,
};