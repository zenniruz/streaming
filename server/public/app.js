'use strict';
/* PocketDroid launcher front-end (vanilla JS, no build step) */

const $ = (s) => document.querySelector(s);
const $$ = (s) => Array.from(document.querySelectorAll(s));

/* ---------- tiny helpers ---------- */
let toastTimer = null;
function toast(msg, ms = 3800) {
  const el = $('#toast');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.hidden = true), ms);
}

async function jget(url) {
  const r = await fetch(url, { headers: { accept: 'application/json' } });
  if (!r.ok) throw new Error(`${r.status}`);
  return r.json();
}
async function jpost(url, body) {
  const r = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body || {}),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || `${r.status}`);
  return data;
}
function fmtSize(n) {
  if (n > 1024 * 1024 * 1024) return (n / 1024 ** 3).toFixed(1) + ' GB';
  if (n > 1024 * 1024) return (n / 1024 ** 2).toFixed(1) + ' MB';
  return Math.max(1, Math.round(n / 1024)) + ' KB';
}
function fmtTime(sec) {
  const m = String(Math.floor(sec / 60)).padStart(2, '0');
  const s = String(sec % 60).padStart(2, '0');
  return `${m}:${s}`;
}

/* ---------- token bootstrap (?token=… -> cookie) ---------- */
(function bootstrapToken() {
  const m = new URLSearchParams(location.search).get('token');
  if (m) {
    document.cookie = `token=${encodeURIComponent(m)}; path=/; max-age=2592000; samesite=lax`;
    history.replaceState({}, '', location.pathname);
  }
})();

/* ---------- icons ---------- */
const ICONS = {
  textplus: `<svg viewBox="0 0 24 24"><path d="M4 3h16a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2h-9l-5 4v-4H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zm3 5v2h10V8H7zm0 4v2h7v-2H7z"/></svg>`,
  custom: `<svg viewBox="0 0 24 24"><path d="M12 2 2 7v10l10 5 10-5V7l-10-5zm0 2.2 6.5 3.25L12 10.7 5.5 7.45 12 4.2zM4 9.1l7 3.5v6.8l-7-3.5V9.1zm9 10.8v-6.8l7-3.5v6.8l-7 3.5z"/></svg>`,
  whatsapp: `<svg viewBox="0 0 24 24"><path d="M12.04 2C6.58 2 2.13 6.45 2.13 11.91c0 1.75.46 3.45 1.32 4.95L2 22l5.25-1.38a9.9 9.9 0 0 0 4.79 1.22h.01c5.46 0 9.91-4.45 9.91-9.91 0-2.65-1.03-5.14-2.9-7.01A9.82 9.82 0 0 0 12.04 2zm0 18.15c-1.48 0-2.93-.4-4.2-1.15l-.3-.18-3.12.82.83-3.04-.2-.31a8.21 8.21 0 0 1-1.26-4.38c0-4.54 3.7-8.23 8.25-8.23 2.2 0 4.27.86 5.83 2.41a8.19 8.19 0 0 1 2.41 5.83c0 4.54-3.7 8.23-8.24 8.23zm4.52-6.16c-.25-.12-1.47-.72-1.69-.81-.23-.08-.39-.12-.56.13-.16.24-.64.8-.79.97-.14.16-.29.18-.54.06-.25-.13-1.05-.39-1.99-1.23-.74-.66-1.23-1.47-1.38-1.72-.14-.25-.01-.38.11-.5.11-.11.25-.29.37-.43.13-.14.17-.24.25-.4.08-.16.04-.31-.02-.43-.06-.12-.56-1.34-.76-1.84-.2-.48-.4-.42-.56-.43h-.48c-.16 0-.43.06-.65.31-.22.25-.86.84-.86 2.05s.88 2.38 1 2.54c.12.16 1.73 2.64 4.19 3.7.59.26 1.04.41 1.4.52.59.19 1.12.16 1.55.1.47-.07 1.47-.6 1.67-1.18.21-.58.21-1.07.15-1.18-.06-.1-.23-.16-.48-.28z"/></svg>`,
  telegram: `<svg viewBox="0 0 24 24"><path d="M21.94 4.3c.86-.34 1.6.5 1.4 1.37l-3.05 14.4c-.25 1.1-1.1 1.37-2.2.85l-5.9-4.35-2.85 2.75c-.31.31-.58.58-1.2.58l.42-6.05L18.5 6.4c.47-.42-.1-.66-.72-.24L7.1 13.1l-5.85-1.83c-1.13-.35-1.15-1.13.24-1.67l19.3-7.42c.95-.35 1.78.21 1.15 2.12z" transform="translate(1.2 0)"/></svg>`,
  zangi: `<svg viewBox="0 0 24 24"><path d="M12 1 3.5 4.6v6.2c0 5.3 3.6 10.2 8.5 11.5 4.9-1.3 8.5-6.2 8.5-11.5V4.6L12 1zm0 5.2a3.3 3.3 0 0 1 3.3 3.3c0 1.4-.8 2.6-2 3.1v1.9c0 .5-.4.9-.9.9h-.8c-.5 0-.9-.4-.9-.9v-1.9a3.3 3.3 0 0 1 1.3-6.4zm0 1.8a1.5 1.5 0 0 0-1.5 1.5c0 .8.7 1.5 1.5 1.5s1.5-.7 1.5-1.5a1.5 1.5 0 0 0-1.5-1.5z"/></svg>`,
};

/* ---------- status + cards ---------- */
let statusCache = null;
let appsCache = [];

function setPill(state, text) {
  const p = $('#statusPill');
  p.dataset.state = state;
  p.textContent = text;
}

async function refreshStatus() {
  try {
    statusCache = await jget('/api/status');
    const a = statusCache.android;
    if (a.reachable) setPill('ok', `● Android ready · ${a.model}`);
    else if (statusCache.stream.reachable) setPill('wait', '○ Android booting…');
    else setPill('bad', '● stream server offline');
  } catch {
    statusCache = null;
    setPill('bad', '● launcher cannot reach backend');
  }
  renderCards();
}

let appsLoadedOnce = false;
async function loadApps() {
  try {
    appsCache = await jget('/api/apps');
    appsLoadedOnce = true;
  } catch {
    // Never blank cards that already rendered — retry quietly instead
    // (fast at first so a fresh install's card shows up right away).
    setTimeout(loadApps, appsLoadedOnce ? 6000 : 2500);
  }
  renderCards();
}

/* ---------- "Load new app": upload any APK → installs → card appears ---------- */
$('#loadAppBtn').addEventListener('click', () => $('#loadAppFile').click());
$('#loadAppFile').addEventListener('change', async () => {
  const f = $('#loadAppFile').files[0];
  if (!f) return;
  $('#loadAppMsg').textContent = `installing ${f.name}… (can take a minute)`;
  try {
    const r = await xhrUpload('/api/apps/upload', f);
    if (r.ok) {
      $('#loadAppMsg').textContent = `✓ ${f.name} installed`;
      toast('App installed ✓');
      await loadApps();
      refreshStatus(); // badges/pill reflect the install without a refresh
    } else {
      $('#loadAppMsg').textContent = '✗ install failed';
      const tail = (r.output || '').split('\n').filter(Boolean).slice(-3).join(' · ');
      toast('Install failed: ' + (tail || 'no output'), 8000);
    }
  } catch (e) {
    $('#loadAppMsg').textContent = '✗ ' + (e && e.message || e);
    toast('Upload failed: ' + (e && e.message || e), 6000);
  }
  $('#loadAppFile').value = '';
});

function renderCards() {
  const host = $('#cards');
  const androidUp = !!(statusCache && statusCache.android.reachable);
  if (!appsCache.length) {
    host.innerHTML = `<div class="panel muted">Loading apps…</div>`;
    return;
  }
  host.innerHTML = appsCache
    .map((app) => {
      const installed = app.installed; // true | false | null
      let badge, cls, disabled = !androidUp || installed !== true;
      if (!androidUp) { badge = 'booting…'; cls = 'wait'; }
      else if (installed === true) { badge = 'installed'; cls = 'ok'; }
      else if (installed === false) { badge = 'not installed'; cls = 'no'; }
      else { badge = 'checking…'; cls = 'wait'; }
      const why = !androidUp
        ? 'Android is still starting — try again in a minute.'
        : installed === false
          ? (app.abi === 'arm-only'
            ? 'ARM-only APK did not install on this x86 host (see README → Zangi on x86).'
            : 'App missing — re-run ./scripts/install-apks.sh')
          : '';
      return `
      <button class="card" data-id="${app.id}" style="--c:${app.color}" ${disabled ? 'disabled' : ''} title="${why}">
        <span class="badge ${cls}">${badge}</span>
        <span class="icon">${ICONS[app.icon] || ICONS.zangi}</span>
        <h3>${app.name}</h3>
        <p>${app.tagline}</p>
        <p class="note">${app.note}</p>
        <span class="open-hint">Open →</span>
      </button>`;
    })
    .join('');
  $$('#cards .card').forEach((btn) => {
    btn.addEventListener('click', () => {
      const app = appsCache.find((a) => a.id === btn.dataset.id);
      if (app && app.streamUrl && app.installed === true) openApp(app);
    });
  });
}

/* ---------- device view ---------- */
let currentApp = null;

function openApp(app) {
  currentApp = app;
  $('#deviceTitle').textContent = app.name;
  $('#frameHint').textContent = `Loading ${app.name} on Android…`;
  $('#frameHint').classList.remove('gone');
  const frame = $('#streamFrame');
  frame.src = app.streamUrl;
  $('#home').hidden = true;
  $('#device').hidden = false;
  document.body.style.overflow = 'hidden';
  // hide the loading hint once the iframe reports something (best effort)
  frame.onload = () => setTimeout(() => $('#frameHint').classList.add('gone'), 1200);
  refreshStatus();
}

function closeApp() {
  const frame = $('#streamFrame');
  frame.src = 'about:blank';
  $('#device').hidden = true;
  $('#home').hidden = false;
  document.body.style.overflow = '';
  currentApp = null;
  refreshStatus();
}

$('#backBtn').addEventListener('click', closeApp);
$('#fsBtn').addEventListener('click', () => {
  const el = $('#phoneFrame');
  if (document.fullscreenElement) document.exitFullscreen();
  else if (el.requestFullscreen) el.requestFullscreen().catch(() => toast('Fullscreen not allowed here'));
  else toast('Fullscreen is not supported by this browser');
});
$('#tabBtn').addEventListener('click', () => {
  if (currentApp && currentApp.streamUrl) window.open(currentApp.streamUrl, '_blank', 'noopener');
});
$('#audioBtn').addEventListener('click', () => {
  toast('Sound: inside the stream tap ⋯ → Configure stream → Audio ✓ (once per browser, then remembered). Call audio depends on redroid’s audio HAL — see README.', 6500);
});

/* ---------- media studio: video ---------- */
let mediaStatus = null;

function renderMedia(st) {
  mediaStatus = st;
  // Phase 2 chip — whether the RUNNING image registered the HALs
  const cam = st.androidSide && st.androidSide.cameraHal;
  $('#halChip').textContent = cam ? 'Phase 2: camera + mic ✓' : 'Phase 2: image not built';
  $('#halChip').className = cam ? 'chip chip-ok' : 'chip chip-warn';
  // video panel
  const feedOn = st.video.running;
  const devOn = !!(st.device && st.device.camera.running);
  $('#feedStartBtn').disabled = !feedOn ? !(st.videos.length && st.ffmpeg && st.virtualCamera.present) : true;
  $('#deviceFeedBtn').disabled = devOn ? true : !(st.videos.length && st.ffmpeg);
  $('#feedStopBtn').disabled = !(feedOn || devOn);
  const vs = $('#videoStatus');
  // verification panel: our feed preview + live Android screen + log tail
  const pvWrap = $('#camPreviewWrap');
  const pvImg = $('#camPreview');
  const scrImg = $('#androidScreen');
  const logsEl = $('#camLogs');
  pvImg.onerror = () => {
    pvImg.dataset.on = '';
    $('#pvCap').textContent = '⚠ preview stream failed — restart streaming-app on the latest commit';
  };
  pvImg.onload = () => { $('#pvCap').textContent = '🎬 our feed — exactly what apps get as the camera'; };
  if (devOn) {
    pvWrap.hidden = false;
    if (pvImg.dataset.on !== '1') {
      pvImg.dataset.on = '1';
      pvImg.src = '/api/media/device/preview?t=' + Date.now();
    }
    if (!window.__pvPoll) {
      window.__pvPoll = setInterval(() => {
        if (scrImg.dataset.busy === '1') return;
        scrImg.dataset.busy = '1';
        scrImg.onload = () => { scrImg.dataset.busy = ''; };
        scrImg.onerror = () => { scrImg.dataset.busy = ''; };
        scrImg.src = '/api/media/device/screen?t=' + Date.now();
      }, 1500); // gentle on adb — 600ms storms drop ws-scrcpy's connection
      window.__logPoll = setInterval(async () => {
        try {
          const r = await jget('/api/media/device/logs');
          if (r && r.lines) logsEl.textContent = r.lines.join('\n') || '(no camera-related lines yet)';
        } catch { /* server busy */ }
      }, 2500);
      $('#openCamBtn').onclick = async () => {
        $('#openCamMsg').textContent = 'opening…';
        logsEl.textContent = '— new attempt — waiting for fresh log lines…';
        try {
          const r = await jpost('/api/media/device/camera/open', {});
          $('#openCamMsg').textContent = (r.ok ? '✓ ' : '✗ ') + (r.message || '');
        } catch (e) {
          $('#openCamMsg').textContent = '✗ ' + (e && e.message || e);
        }
      };
      $('#copyLogsBtn').onclick = async () => {
        const txt = logsEl.textContent || '';
        let ok = false;
        try { await navigator.clipboard.writeText(txt); ok = true; } catch {
          try {
            const ta = document.createElement('textarea');
            ta.value = txt; document.body.appendChild(ta); ta.select();
            ok = document.execCommand('copy'); ta.remove();
          } catch { ok = false; }
        }
        $('#copyLogsBtn').textContent = ok ? '✓ copied' : '✗ copy failed';
        setTimeout(() => { $('#copyLogsBtn').textContent = '📋 Copy'; }, 1500);
      };
    }
  } else if (!pvWrap.hidden) {
    // hide unconditionally on stop — the old dataset.on check left the panel
    // stuck open whenever the preview image had errored (flag was cleared)
    pvImg.dataset.on = '';
    pvImg.removeAttribute('src');
    pvWrap.hidden = true;
  }
  if (!devOn && window.__pvPoll) {
    clearInterval(window.__pvPoll);
    clearInterval(window.__logPoll);
    window.__pvPoll = null;
    window.__logPoll = null;
    scrImg.removeAttribute('src');
    $('#pvCap').textContent = '🎬 our feed — exactly what apps get as the camera';
    $('#openCamMsg').textContent = '';
    $('#copyLogsBtn').textContent = '📋 Copy';
  }
  if (devOn) {
    const l = st.device.camera.last;
    vs.className = 'mini-status ok';
    vs.textContent =
      `● Feeding ${st.device.camera.file} → device camera` +
      (l ? ` (${l.w}×${l.h}@${l.fps})` : ' — open any app camera to see it') +
      (st.device.camera.bytes
        ? ` · fed ${Math.round(st.device.camera.bytes / 1024)} KB`
        : l ? ' · 0 KB — host not delivering frames' : '');
  } else if (feedOn) {
    vs.className = 'mini-status ok';
    vs.textContent = `● Feeding ${st.video.file} → ${st.virtualCamera.device}`;
  } else if (!st.ffmpeg) {
    vs.className = 'mini-status bad';
    vs.textContent = 'ffmpeg missing on host (run ./setup.sh)';
  } else if (!st.virtualCamera.present) {
    vs.className = 'mini-status bad';
    vs.textContent = `${st.virtualCamera.device} missing — modprobe v4l2loopback (setup.sh does this)`;
  } else {
    vs.className = 'mini-status';
    vs.textContent = st.videos.length ? 'Ready — pick a video and press Feed.' : 'No video uploaded yet.';
  }
  $('#videoList').innerHTML = st.videos
    .map(
      (f) => `<li class="${st.video.running && st.video.file === f.name ? 'active' : ''}">
        <span class="fname">🎬 ${f.name}</span>
        <span class="fmeta">${fmtSize(f.size)}</span>
        <span class="fact">
          <button class="btn btn-small" data-dfeed="${f.name}">📱</button>
          <button class="btn btn-small" data-feed="${f.name}">Host</button>
          <button class="btn btn-small" data-preview="${f.name}">▶</button>
        </span>
      </li>`
    )
    .join('');
  $$('#videoList [data-feed]').forEach((b) => b.addEventListener('click', () => feedVideo(b.dataset.feed)));
  $$('#videoList [data-dfeed]').forEach((b) => b.addEventListener('click', () => feedDeviceVideo(b.dataset.dfeed)));
  $$('#videoList [data-preview]').forEach((b) =>
    b.addEventListener('click', () => window.open(`/media-files/video/${encodeURIComponent(b.dataset.preview)}`, '_blank'))
  );

  // voice panel
  const vo = $('#voiceStatus');
  const micOn = !!(st.device && st.device.mic.running);
  $('#micStopBtn').hidden = !micOn;
  if (micOn) {
    vo.className = 'mini-status ok';
    vo.textContent = `● Playing ${st.device.mic.file} into device mic`;
  } else if (st.voice.running) {
    vo.className = 'mini-status ok';
    vo.textContent = `● Playing ${st.voice.file} on host`;
  } else {
    vo.className = 'mini-status';
    vo.textContent = st.voice.files.length ? `${st.voice.files.length} recording(s) on server` : 'No recordings yet.';
  }
  $('#voiceList').innerHTML = st.voice.files
    .map(
      (f) => `<li>
        <span class="fname">🎙 ${f.name}</span>
        <span class="fmeta">${fmtSize(f.size)}</span>
        <span class="fact">
          <button class="btn btn-small" data-vfeed="${f.name}">📱</button>
          <button class="btn btn-small" data-vplay="${f.name}">Host ▶</button>
          <button class="btn btn-small" data-vpreview="${f.name}">Web ▶</button>
        </span>
      </li>`
    )
    .join('');
  $$('#voiceList [data-vplay]').forEach((b) => b.addEventListener('click', () => voicePlay(b.dataset.vplay)));
  $$('#voiceList [data-vfeed]').forEach((b) => b.addEventListener('click', () => feedDeviceMic(b.dataset.vfeed)));
  $$('#voiceList [data-vpreview]').forEach((b) =>
    b.addEventListener('click', () => new Audio(`/media-files/voice/${encodeURIComponent(b.dataset.vpreview)}`).play().catch(() => toast('preview failed')))
  );
}

async function refreshMedia() {
  try {
    renderMedia(await jget('/api/media'));
  } catch { /* backend briefly away */ }
}

function xhrUpload(url, file, onProgress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', url);
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(Math.round((e.loaded / e.total) * 100));
    xhr.onload = () => {
      let data = {};
      try { data = JSON.parse(xhr.responseText); } catch { /* noop */ }
      xhr.status >= 200 && xhr.status < 300 ? resolve(data) : reject(new Error(data.error || `upload failed (${xhr.status})`));
    };
    xhr.onerror = () => reject(new Error('network error'));
    const fd = new FormData();
    fd.append('file', file);
    xhr.send(fd);
  });
}

const videoDrop = $('#videoDrop');
const videoInput = $('#videoInput');
videoDrop.addEventListener('click', () => videoInput.click());
videoDrop.addEventListener('dragover', (e) => { e.preventDefault(); videoDrop.classList.add('drag'); });
videoDrop.addEventListener('dragleave', () => videoDrop.classList.remove('drag'));
videoDrop.addEventListener('drop', (e) => {
  e.preventDefault();
  videoDrop.classList.remove('drag');
  if (e.dataTransfer.files[0]) uploadVideo(e.dataTransfer.files[0]);
});
videoInput.addEventListener('change', () => {
  if (videoInput.files[0]) uploadVideo(videoInput.files[0]);
  videoInput.value = '';
});

async function uploadVideo(file) {
  const bar = $('#videoProgress');
  bar.hidden = false;
  bar.firstElementChild.style.width = '0%';
  try {
    await xhrUpload('/api/media/video', file, (p) => (bar.firstElementChild.style.width = p + '%'));
    toast(`Uploaded ${file.name}`);
    await refreshMedia();
  } catch (err) {
    toast(`Upload failed: ${err.message}`);
  } finally {
    setTimeout(() => (bar.hidden = true), 600);
  }
}

async function feedVideo(name) {
  try {
    const r = await jpost('/api/media/video/feed', { file: name });
    renderMedia(r.status);
    toast('Feeding video to the virtual camera');
  } catch (err) {
    toast(err.message, 5000);
    refreshMedia();
  }
}
async function feedDeviceVideo(name) {
  try {
    const r = await jpost('/api/media/device/feed', { file: name });
    renderMedia(r.status);
    toast('Feeding video to the device camera — open any app camera to see it');
  } catch (err) {
    toast(err.message, 6000);
    refreshMedia();
  }
}
async function feedDeviceMic(name) {
  try {
    const r = await jpost('/api/media/mic/feed', { file: name });
    renderMedia(r.status);
    toast('Playing into the device microphone — start any app recording to hear it');
  } catch (err) {
    toast(err.message, 6000);
    refreshMedia();
  }
}
$('#feedStartBtn').addEventListener('click', () => {
  const first = mediaStatus && mediaStatus.videos[0];
  if (first) feedVideo(first.name);
});
$('#deviceFeedBtn').addEventListener('click', () => {
  const first = mediaStatus && mediaStatus.videos[0];
  if (first) feedDeviceVideo(first.name);
});
$('#feedStopBtn').addEventListener('click', async () => {
  try {
    const [a, b] = await Promise.all([jpost('/api/media/video/stop'), jpost('/api/media/device/stop')]);
    renderMedia(b.status || a.status);
    toast('Feed stopped');
  } catch (err) { toast(err.message); }
});
$('#micStopBtn').addEventListener('click', async () => {
  try {
    const r = await jpost('/api/media/mic/stop');
    renderMedia(r.status);
    toast('Device mic feed stopped');
  } catch (err) { toast(err.message); }
});
async function voicePlay(name) {
  try {
    const r = await jpost('/api/media/voice/play', { file: name });
    renderMedia(r.status);
  } catch (err) { toast(err.message, 5000); refreshMedia(); }
}

/* ---------- media studio: voice recorder ---------- */
let rec = null;
let recSeconds = 0;
let recTimerId = null;

$('#recBtn').addEventListener('click', async () => {
  if (rec && rec.state === 'recording') {
    rec.stop();
    return;
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const chunks = [];
    rec = new MediaRecorder(stream);
    rec.ondataavailable = (e) => chunks.push(e.data);
    rec.onstop = async () => {
      clearInterval(recTimerId);
      $('#recBtn').classList.remove('recording');
      $('#recLabel').textContent = 'Start recording';
      stream.getTracks().forEach((t) => t.stop());
      const blob = new Blob(chunks, { type: rec.mimeType || 'audio/webm' });
      const ext = (blob.type.split('/')[1] || 'webm').replace('x-', '');
      const file = new File([blob], `voice-${new Date().toISOString().replace(/[:.]/g, '-')}.${ext}`, { type: blob.type });
      try {
        await xhrUpload('/api/media/voice', file, () => {});
        toast('Recording saved');
        await refreshMedia();
      } catch (err) {
        toast(`Save failed: ${err.message}`);
      }
    };
    rec.start();
    recSeconds = 0;
    $('#recTimer').textContent = '00:00';
    $('#recBtn').classList.add('recording');
    $('#recLabel').textContent = 'Stop & save';
    recTimerId = setInterval(() => {
      recSeconds += 1;
      $('#recTimer').textContent = fmtTime(recSeconds);
      if (recSeconds >= 300) rec.stop(); // 5 min cap
    }, 1000);
  } catch (err) {
    toast(`Microphone unavailable: ${err.message}`);
  }
});

/* ---------- boot ---------- */
(async function init() {
  await Promise.all([refreshStatus(), loadApps(), refreshMedia()]);
  setInterval(refreshStatus, 10000);
  setInterval(refreshMedia, 2500); // was 20s — panel/state now flips without a manual refresh
  // If Android comes up later, re-check app install state too
  setInterval(() => { if (statusCache && statusCache.android.reachable) loadApps(); }, 30000);
})();
