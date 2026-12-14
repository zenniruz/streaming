'use strict';
/**
 * Reverse proxy for ws-scrcpy-plus.
 *
 * Because the container runs with WS_SCRCPY_PATHNAME=/stream, every request
 * and WebSocket upgrade under /stream can be forwarded UNCHANGED to the
 * upstream — no path rewriting, so the client's own relative URLs, shareable
 * links (/stream/<device>/<package>) and its WebSocket all just work.
 */
const http = require('http');
const net = require('net');
const { URL } = require('url');
const config = require('./config');

const upstream = new URL(config.streamUpstream);
const UP_HOST = upstream.hostname;
const UP_PORT = parseInt(upstream.port || '8000', 10);

function forwardHttp(req, res) {
  const headers = { ...req.headers, host: `${UP_HOST}:${UP_PORT}` };
  const proxyReq = http.request(
    {
      host: UP_HOST,
      port: UP_PORT,
      method: req.method,
      path: req.url,
      headers,
    },
    (proxyRes) => {
      res.writeHead(proxyRes.statusCode || 502, proxyRes.headers);
      proxyRes.pipe(res);
    }
  );
  proxyReq.on('error', (err) => {
    if (!res.headersSent) {
      res.writeHead(502, { 'content-type': 'text/plain' });
    }
    res.end(`stream server unavailable: ${err.message}`);
  });
  req.pipe(proxyReq);
}

function forwardUpgrade(req, socket, head) {
  const headers = [];
  for (let i = 0; i < req.rawHeaders.length; i += 2) {
    const name = req.rawHeaders[i];
    const value = req.rawHeaders[i + 1];
    if (name.toLowerCase() === 'host') {
      headers.push(`Host: ${UP_HOST}:${UP_PORT}`);
    } else {
      headers.push(`${name}: ${value}`);
    }
  }
  const upstreamSock = net.connect(UP_PORT, UP_HOST, () => {
    upstreamSock.write(`${req.method} ${req.url} HTTP/1.1\r\n${headers.join('\r\n')}\r\n\r\n`);
    if (head && head.length) upstreamSock.write(head);
    socket.pipe(upstreamSock);
    upstreamSock.pipe(socket);
  });
  const kill = () => {
    upstreamSock.destroy();
    socket.destroy();
  };
  upstreamSock.on('error', kill);
  socket.on('error', kill);
  upstreamSock.on('close', () => socket.destroy());
  socket.on('close', () => upstreamSock.destroy());
}

/**
 * express middleware — mount with a bare app.use(streamMiddleware) so that
 * req.url still carries the full /stream/... path when forwarding.
 */
function streamMiddleware(req, res, next) {
  if (req.originalUrl === '/stream' || req.originalUrl.startsWith('/stream/')) {
    forwardHttp(req, res);
  } else {
    next();
  }
}

/** attach to http.Server 'upgrade' (WebSocket) */
function handleUpgrade(req, socket, head) {
  const url = req.url || '';
  if (url === '/stream' || url.startsWith('/stream/') || url.startsWith('/stream?')) {
    forwardUpgrade(req, socket, head);
  } else {
    socket.destroy();
  }
}

module.exports = { streamMiddleware, handleUpgrade };
