// A static server for build output, with the SPA fallback every router app needs, and an
// optional proxy for the paths a real app's stub API answers (Ghostfolio's /api and /assets),
// WebSocket upgrades on those paths included (Paperless-ngx's /ws/status/).

import {existsSync} from 'node:fs';
import * as fs from 'node:fs/promises';
import * as http from 'node:http';
import * as net from 'node:net';
import * as path from 'node:path';

const TYPES = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.map': 'application/json',
  '.txt': 'text/plain',
};

/**
 * Serves `dir`. With `base` (like `/en/`), the app sits under that path, as a localized build
 * does. `proxy` is a list of path prefixes and the origin that answers them.
 */
export async function serveStatic(dir, {base = '/', proxy = []} = {}) {
  const proxied = (req) => {
    const url = new URL(req.url, 'http://localhost');
    return proxy.find((p) => url.pathname === p.path || url.pathname.startsWith(p.path.endsWith('/') ? p.path : p.path + '/'));
  };
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const hit = proxied(req);
    if (hit) {
      try {
        // The request's own method and body, so a PUT the app sends (Squidex saves its UI
        // settings) reaches the stub as a PUT.
        const body = req.method === 'GET' || req.method === 'HEAD' ? undefined : Buffer.concat(await Array.fromAsync(req));
        const headers = {accept: req.headers.accept ?? '*/*', ...(req.headers['content-type'] ? {'content-type': req.headers['content-type']} : {})};
        const upstream = await fetch(hit.target + url.pathname + url.search, {method: req.method, headers, body});
        res.writeHead(upstream.status, {'content-type': upstream.headers.get('content-type') ?? 'application/octet-stream'});
        res.end(Buffer.from(await upstream.arrayBuffer()));
      } catch (e) {
        res.writeHead(502);
        res.end(String(e));
      }
      return;
    }
    let rel = url.pathname.startsWith(base) ? url.pathname.slice(base.length) : url.pathname.replace(/^\//, '');
    let file = path.join(dir, decodeURIComponent(rel));
    if (!file.startsWith(dir) || !existsSync(file) || (await fs.stat(file)).isDirectory()) {
      file = path.join(dir, 'index.html');
    }
    if (process.env['BENCH_SERVE_DEBUG']) console.log(`serve: ${req.method} ${req.url} -> ${path.relative(dir, file)}`);
    res.writeHead(200, {'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream'});
    res.end(await fs.readFile(file));
  });
  // A WebSocket on a proxied path: replay the upgrade request to the target and pipe both ways.
  // Anything else that asks to upgrade is refused. Open sockets close with the server.
  const sockets = new Set();
  server.on('upgrade', (req, socket, head) => {
    const hit = proxied(req);
    if (!hit) return socket.destroy();
    const target = new URL(hit.target);
    const upstream = net.connect(Number(target.port), target.hostname, () => {
      const headers = [];
      for (let i = 0; i < req.rawHeaders.length; i += 2) headers.push(`${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}\r\n`);
      upstream.write(`${req.method} ${req.url} HTTP/1.1\r\n${headers.join('')}\r\n`);
      upstream.write(head);
      socket.pipe(upstream).pipe(socket);
    });
    for (const s of [socket, upstream]) {
      sockets.add(s);
      s.on('close', () => sockets.delete(s));
    }
    upstream.on('error', () => socket.destroy());
    socket.on('error', () => upstream.destroy());
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const close = () => {
    for (const s of sockets) s.destroy();
    return new Promise((r) => server.close(r));
  };
  return {url: `http://127.0.0.1:${server.address().port}${base}`, close};
}
