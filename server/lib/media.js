'use strict';
/**
 * Media Studio pipeline.
 *
 *  HOST (legacy): uploaded file -> ffmpeg -> /dev/video0 (v4l2loopback)
 *  VOICE:         browser recording -> stored on disk -> host playback
 *  DEVICE (Phase 2): file -> ffmpeg -> adb socket bridge (devicefeed.js)
 *      camera: @holtdroid-camera  <- AIDL provider in the Phase 2 image
 *      mic:    @streaming-mic    <- Mic.java AudioPolicy loopback
 *
 * The device paths need the Phase 2 image (docker/Dockerfile.camera,
 * REDROID_TAG=phase2-13). getStatus().androidSide reports whether those HALs
 * are actually registered inside Android — the UI chip reads it.
 */
const fs = require('fs');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const config = require('./config');
const devicefeed = require('./devicefeed');

const MEDIA_DIR = config.paths.media;
const VIDEO_DEVICE = process.env.VIDEO_DEVICE || '/dev/video0';
const VIDEO_STATE = { proc: null, file: null, startedAt: 0, log: '' };
const VOICE_STATE = { proc: null, file: null };

function ensureDirs() {
  fs.mkdirSync(path.join(MEDIA_DIR, 'video'), { recursive: true });
  fs.mkdirSync(path.join(MEDIA_DIR, 'voice'), { recursive: true });
}

function hasBin(name) {
  try {
    return spawnSync('which', [name], { stdio: 'ignore' }).status === 0;
  } catch {
    return false;
  }
}

function videoDevicePresent() {
  try {
    return fs.existsSync(VIDEO_DEVICE);
  } catch {
    return false;
  }
}

function listFiles(sub) {
  const dir = path.join(MEDIA_DIR, sub);
  try {
    return fs
      .readdirSync(dir)
      .filter((f) => !f.startsWith('.'))
      .map((f) => {
        const st = fs.statSync(path.join(dir, f));
        return { name: f, size: st.size, mtime: st.mtimeMs };
      })
      .sort((a, b) => b.mtime - a.mtime);
  } catch {
    return [];
  }
}

function safeJoin(sub, name) {
  const base = path.resolve(path.join(MEDIA_DIR, sub));
  const target = path.resolve(path.join(base, path.basename(name)));
  if (!target.startsWith(base + path.sep)) throw new Error('bad path');
  return target;
}

function getStatus() {
  return {
    ffmpeg: hasBin('ffmpeg'),
    aplay: hasBin('aplay'),
    virtualCamera: {
      device: VIDEO_DEVICE,
      present: videoDevicePresent(),
      module: 'v4l2loopback', // loaded by setup.sh on the host
    },
    video: {
      running: !!(VIDEO_STATE.proc && VIDEO_STATE.proc.exitCode === null),
      file: VIDEO_STATE.file,
      startedAt: VIDEO_STATE.startedAt || null,
      pid: VIDEO_STATE.proc && VIDEO_STATE.proc.exitCode === null ? VIDEO_STATE.proc.pid : null,
      log: VIDEO_STATE.log.slice(-500),
    },
    voice: {
      running: !!(VOICE_STATE.proc && VOICE_STATE.proc.exitCode === null),
      file: VOICE_STATE.file,
      files: listFiles('voice'),
    },
    videos: listFiles('video'),
    // Phase 2: what is actually registered inside Android right now
    device: devicefeed.getStatus(),
    androidSide: devicefeed.getAndroidSide(),
  };
}

function startVideoFeed(file) {
  if (!hasBin('ffmpeg')) throw new Error('ffmpeg not installed on host');
  if (!videoDevicePresent()) {
    throw new Error(
      `${VIDEO_DEVICE} missing — run: sudo modprobe v4l2loopback exclusive_caps=1 video_nr=0 card_label=VirtualCam`
    );
  }
  stopVideoFeed();
  const src = safeJoin('video', file);
  if (!fs.existsSync(src)) throw new Error('uploaded video not found');
  const proc = spawn(
    'ffmpeg',
    [
      '-stream_loop', '-1',
      '-re',
      '-i', src,
      '-vf', 'scale=1280:720:force_original_aspect_ratio=decrease,pad=1280:720:(ow-iw)/2:(oh-ih)/2,format=yuv420p',
      '-r', '30',
      '-f', 'v4l2',
      VIDEO_DEVICE,
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] }
  );
  proc.stderr.on('data', (d) => {
    VIDEO_STATE.log = (VIDEO_STATE.log + d.toString()).slice(-4000);
  });
  proc.on('exit', () => {
    if (VIDEO_STATE.proc === proc) VIDEO_STATE.proc = null;
  });
  VIDEO_STATE.proc = proc;
  VIDEO_STATE.file = file;
  VIDEO_STATE.startedAt = Date.now();
  VIDEO_STATE.log = '';
  return { pid: proc.pid };
}

function stopVideoFeed() {
  if (VIDEO_STATE.proc) {
    try {
      VIDEO_STATE.proc.kill('SIGKILL');
    } catch { /* already dead */ }
    VIDEO_STATE.proc = null;
  }
  VIDEO_STATE.file = null;
  VIDEO_STATE.startedAt = 0;
  return true;
}

function startVoicePlayback(file) {
  if (!hasBin('aplay')) throw new Error('aplay (alsa-utils) not installed on host');
  stopVoicePlayback();
  const src = safeJoin('voice', file);
  if (!fs.existsSync(src)) throw new Error('recording not found');
  // Play on the ALSA loopback if present, else the default device.
  const device = fs.existsSync('/dev/snd') ? 'default' : 'default';
  const proc = spawn('aplay', ['-D', device, '-q', src], { stdio: 'ignore' });
  proc.on('exit', () => {
    if (VOICE_STATE.proc === proc) {
      VOICE_STATE.proc = null;
      VOICE_STATE.file = null;
    }
  });
  VOICE_STATE.proc = proc;
  VOICE_STATE.file = file;
  return { pid: proc.pid };
}

function stopVoicePlayback() {
  if (VOICE_STATE.proc) {
    try {
      VOICE_STATE.proc.kill('SIGKILL');
    } catch { /* already dead */ }
    VOICE_STATE.proc = null;
  }
  VOICE_STATE.file = null;
  return true;
}

/* ---- Phase 2: device-side feeds (need the Phase 2 image) -------------- */
function startDeviceVideoFeed(file) {
  const src = safeJoin('video', file);
  if (!fs.existsSync(src)) throw new Error('uploaded video not found');
  return devicefeed.startCamera(src);
}

function stopDeviceVideoFeed() {
  return devicefeed.stopCamera();
}

function startDeviceVoiceFeed(file) {
  const src = safeJoin('voice', file);
  if (!fs.existsSync(src)) throw new Error('recording not found');
  return devicefeed.startMic(src);
}

function stopDeviceVoiceFeed() {
  return devicefeed.stopMic();
}

// Live MJPEG of the virtual device camera (home-page preview under Feed).
function attachDevicePreview(res) {
  return devicefeed.attachPreview(res);
}

// Verification panel: Android screen shot, camera launcher, filtered log tail.
function deviceScreenPng() {
  return devicefeed.screenPngAsync();
}

function openDeviceCamera() {
  return devicefeed.openDeviceCamera();
}

function cameraLogTail() {
  return devicefeed.cameraLogTailAsync();
}

module.exports = {
  ensureDirs,
  getStatus,
  startVideoFeed,
  stopVideoFeed,
  startVoicePlayback,
  stopVoicePlayback,
  startDeviceVideoFeed,
  stopDeviceVideoFeed,
  startDeviceVoiceFeed,
  stopDeviceVoiceFeed,
  attachDevicePreview,
  deviceScreenPng,
  openDeviceCamera,
  cameraLogTail,
  MEDIA_DIR,
};
