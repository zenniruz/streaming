'use strict';
/**
 * Runtime status: is the Android container reachable, which device id do the
 * stream links use, and which of the three apps are installed?
 * All facts come from the ws-scrcpy HTTP API (no adb needed at runtime).
 */
const http = require('http');
const config = require('./config');
const apps = require('./apps');

// ws-scrcpy-plus runs with WS_SCRCPY_PATHNAME=/stream (see docker-compose.yml),
// so its HTTP API is served under /stream too ("relative to the pathname").
const P = '/stream';

function getJson(pathname, timeoutMs = 4000) {
  return new Promise((resolve) => {
    const url = new URL(config.streamUpstream);
    const req = http.request(
      {
        host: url.hostname,
        port: url.port || 8000,
        path: P + pathname,
        method: 'GET',
        timeout: timeoutMs,
      },
      (res) => {
        let body = '';
        res.on('data', (c) => (body += c));
        res.on('end', () => {
          if (res.statusCode && res.statusCode >= 200 && res.statusCode < 300) {
            try {
              resolve({ ok: true, data: JSON.parse(body) });
            } catch {
              resolve({ ok: true, data: null });
            }
          } else {
            resolve({ ok: false, status: res.statusCode });
          }
        });
      }
    );
    req.on('error', () => resolve({ ok: false, status: 0 }));
    req.on('timeout', () => {
      req.destroy();
      resolve({ ok: false, status: 0 });
    });
    req.end();
  });
}

let cachedDevice = null; // { id, udid, model } once resolved
let lastApps = null; // cached app list { pkg: {name, system} }
let lastAppList = null; // ordered [{pkg,label}] for the Load-any-app cards
let lastAppsAt = 0;
const freshInstalled = new Set(); // pkgs OUR installer just confirmed (instant cards)

// Called by POST /api/apps/upload with the PKG= line the install script
// prints: the card flips to "installed" right away instead of waiting for
// ws-scrcpy to re-scan (and survives ws-scrcpy's own cache being stale).
function noteInstalled(pkg) {
  lastAppsAt = 0; // next getStatus re-queries ws-scrcpy
  if (!pkg || freshInstalled.has(pkg)) return;
  freshInstalled.add(pkg);
  if (!Array.isArray(lastAppList)) lastAppList = [];
  if (!lastAppList.some((x) => x.pkg === pkg)) lastAppList.unshift({ pkg, label: '' });
}

async function resolveDevice(force = false) {
  if (cachedDevice && !force) return cachedDevice;
  const tried = new Set();
  for (const candidate of config.deviceCandidates) {
    if (tried.has(candidate)) continue;
    tried.add(candidate);
    const r = await getJson(`/api/goog/devices/${encodeURIComponent(candidate)}`);
    if (r.ok && r.data && r.data.udid) {
      cachedDevice = { id: candidate, udid: r.data.udid, model: r.data.model || candidate };
      return cachedDevice;
    }
  }
  cachedDevice = null;
  return null;
}

async function getInstalledPackages(deviceId) {
  const now = Date.now();
  if (lastApps && now - lastAppsAt < 30_000) return lastApps;
  const r = await getJson(`/api/goog/devices/${encodeURIComponent(deviceId)}/apps`, 8000);
  if (r.ok && Array.isArray(r.data)) {
    lastApps = new Set(r.data.map((a) => a.packageName));
    lastAppList = r.data
      .map((a) => ({ pkg: a.packageName, label: a.appName || a.name || a.label || '' }))
      .filter((x) => x.pkg);
    // keep cards for packages we installed before ws-scrcpy caught up
    for (const p of freshInstalled) {
      if (!lastAppList.some((x) => x.pkg === p)) lastAppList.unshift({ pkg: p, label: '' });
    }
    lastAppsAt = now;
    return lastApps;
  }
  return null; // unknown (device not reachable)
}

async function getStatus() {
  const streamReachable = (await getJson('/', 3000)).ok;
  const device = await resolveDevice();
  let installed = null;
  if (device) installed = await getInstalledPackages(device.id);

  const appStatus = {};
  const installedPkgs = {};
  for (const app of apps) {
    const candidates = app.pkgs || [app.pkg];
    if (!installed) {
      // device list unknown — but a pkg our installer just confirmed counts
      const fresh = candidates.find((p) => freshInstalled.has(p)) || null;
      appStatus[app.id] = fresh ? true : null; // null = unknown (device unreachable)
      installedPkgs[app.id] = fresh || null;
      continue;
    }
    // accept any candidate package (e.g. Telegram's .web variant), and any
    // package our own installer confirmed this session (instant card)
    const found = candidates.find((p) => installed.has(p) || freshInstalled.has(p)) || null;
    appStatus[app.id] = !!found;
    installedPkgs[app.id] = found;
  }

  return {
    now: Date.now(),
    stream: { reachable: streamReachable, upstream: config.streamUpstream },
    android: device
      ? { reachable: true, deviceId: device.id, udid: device.udid, model: device.model }
      : { reachable: false, deviceId: null, udid: null, model: null },
    apps: appStatus,
    installedPkgs,
    // every launcher app ws-scrcpy sees — powers "load any app" cards
    deviceApps: lastAppList || [],
    host: {
      arch: require('os').arch(),
      node: process.version,
    },
  };
}

function bumpAppsCache() {
  lastAppsAt = 0; // next getStatus re-queries ws-scrcpy (called after APK install)
}

module.exports = { getStatus, resolveDevice, bumpAppsCache, noteInstalled };
