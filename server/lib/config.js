'use strict';
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');

module.exports = {
  port: parseInt(process.env.APP_PORT || '3000', 10),
  // ws-scrcpy-plus upstream (loopback; docker publishes it on 127.0.0.1:8000
  // with WS_SCRCPY_PATHNAME=/stream, so everything is a plain pass-through)
  streamUpstream: process.env.STREAM_UPSTREAM || 'http://127.0.0.1:8000',
  // Device id used in /stream/<device>/<package> links. "redroid" is the
  // ro.product.model of stock images; status.js probes alternatives too.
  deviceId: process.env.DEVICE_ID || 'redroid',
  deviceCandidates: [
    process.env.DEVICE_ID || '',
    'redroid',
    'redroid_x86_64',
    'redroid-arm64',
    'localhost:5555',
    '127.0.0.1:5555',
    'redroid:5555',
  ].filter(Boolean),
  // Optional shared secret ("" = disabled, personal-lab default)
  accessToken: process.env.ACCESS_TOKEN || '',
  paths: {
    root: ROOT,
    media: path.join(ROOT, 'data', 'media'),
    public: path.join(__dirname, '..', 'public'),
  },
};
