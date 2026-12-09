// A stand-in for Squidex's ASP.NET backend, enough for the UI to render a signed-in user's apps page
// and, through the router, one app's dashboard. It does what the backend does for the UI:
//
// - /bench/backend.js: what the backend injects into index.html in place of /* INJECT OPTIONS */
//   (the English texts from backend/i18n and the UI options, with the collaboration socket on the
//   page's own origin), plus an oidc-client-ts user in localStorage, as a sign-in through the
//   identity server would leave it, and the news version marked as seen. The patch makes
//   index.html load it (see ../squidex.patch).
// - /scripts and /images: the backend's wwwroot, which it serves in front of the UI.
// - /api: one app, "bench-blog", with no teams; the UI settings with the tour completed; empty
//   templates, history and news; usage figures for the dashboard's charts over whatever dates
//   it asks for; and the collaboration socket, accepted and left quiet.
//
// Anything else answers 404 and is logged, so a page that needs more shows up as a failed gate,
// not a silent pass.
//
// Usage: node api-stub.mjs [port]   (default 3460; bench-proxy.conf.json and vite.config.ngp.mjs
// proxy /api, /identity-server, /bench, /scripts and /images here)
import {createHash} from 'node:crypto';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as path from 'node:path';
import {fileURLToPath} from 'node:url';

const port = Number(process.argv[2] ?? 3460);
const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.join(here, '..');
const WWWROOT = path.join(repo, 'backend/src/Squidex/wwwroot');
const TEXTS = fs.readFileSync(path.join(repo, 'backend/i18n/frontend_en.json'), 'utf8');

const BACKEND_JS = `var texts = ${TEXTS};
var options = {
  map: {type: 'OSM'},
  referencesDropdownItemCount: 100,
  collaborationService: (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/',
  culture: 'en',
  canUseChatBot: false,
  canUseTranslator: false,
  canCreateIndexes: false,
};
try {
  localStorage.setItem('oidc.user:' + location.origin + '/identity-server/:squidex-frontend', JSON.stringify({
    id_token: 'bench', access_token: 'bench', token_type: 'Bearer', scope: 'squidex-api openid profile email permissions',
    profile: {sub: '5f0000000000000000000001', email: 'bench@example.com', 'urn:squidex:name': 'Bench User', 'urn:squidex:permissions': ['squidex.admin.*']},
    expires_at: Math.floor(Date.now() / 1000) + 86400 * 365,
  }));
  localStorage.setItem('squidex.news.version', '1');
} catch {}
`;

const json = (res, status, body) => {
  res.writeHead(status, {'content-type': 'application/json; charset=utf-8'});
  res.end(JSON.stringify(body));
};
const TYPES = {'.svg': 'image/svg+xml', '.png': 'image/png', '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.ico': 'image/x-icon', '.json': 'application/json', '.gif': 'image/gif', '.jpg': 'image/jpeg'};

const USER = '5f0000000000000000000001';
const NOW = '2026-12-01T00:00:00Z';
const APP = {
  id: '5f0000000000000000000a01', name: 'bench-blog', label: 'Bench Blog', description: 'An app the stub API makes up.',
  version: 1, created: NOW, createdBy: `subject:${USER}`, lastModified: NOW, lastModifiedBy: `subject:${USER}`,
  permissions: ['squidex.apps.bench-blog.*'], canAccessApi: true, canAccessContent: true, roleName: 'Owner', roleProperties: {},
  _links: {},
};

const ROUTES = {
  'GET /bench/backend.js': (res) => {
    res.writeHead(200, {'content-type': 'text/javascript; charset=utf-8'});
    res.end(BACKEND_JS);
  },
  'GET /api': (res) => json(res, 200, {_links: {}}),
  'GET /api/apps': (res) => json(res, 200, [APP]),
  'GET /api/v2/apps': (res) => json(res, 200, {total: 1, items: [APP], _links: {}}),
  'GET /api/teams': (res) => json(res, 200, []),
  'GET /api/templates': (res) => json(res, 200, {items: [], _links: {}}),
  'GET /api/news/features': (res) => json(res, 200, {features: [], version: 1}),
  'GET /api/apps/bench-blog/settings': (res) => json(res, 200, {patterns: [], editors: [], hideScheduler: false, hideDateTimeModeButton: false, version: 1, _links: {}}),
  'GET /api/apps/bench-blog/ui/settings': (res) => json(res, 200, {}),
  'GET /api/apps/bench-blog/ui/settings/me': (res) => json(res, 200, {}),
  'GET /api/apps/bench-blog/usages/storage/today': (res) => json(res, 200, {size: 7400000, maxAllowed: 0}),
  'GET /api/apps/bench-blog/history': (res) => json(res, 200, []),
  'GET /api/ui/settings': (res) => json(res, 200, {canCreateApps: true, tour: {status: 'Completed'}}),
};

/** Every date from `from` to `to`, as the usage endpoints list them. */
const days = (from, to) => {
  const out = [];
  for (let d = new Date(from + 'T00:00:00Z'); d <= new Date(to + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + 1)) out.push(d.toISOString().slice(0, 10));
  return out;
};

// Routes with a parameter: the usage charts ask for the last weeks, whatever today is.
const PATTERNS = [
  [/^GET \/api\/apps\/bench-blog\/usages\/calls\/(\d{4}-\d\d-\d\d)\/(\d{4}-\d\d-\d\d)$/, (res, [, from, to]) => {
    const perDay = days(from, to).map((date, i) => ({date, totalCalls: 1000 + 37 * i, totalBytes: 250000 + 9000 * i, averageElapsedMs: 40 + (i % 7)}));
    json(res, 200, {
      allowedBytes: 0, allowedCalls: 0, blockingApiCalls: 0, averageElapsedMs: 42,
      totalCalls: perDay.reduce((n, d) => n + d.totalCalls, 0), totalBytes: perDay.reduce((n, d) => n + d.totalBytes, 0),
      monthCalls: 30000, monthBytes: 7500000, details: {'*': perDay},
    });
  }],
  [/^GET \/api\/apps\/bench-blog\/usages\/storage\/(\d{4}-\d\d-\d\d)\/(\d{4}-\d\d-\d\d)$/, (res, [, from, to]) =>
    json(res, 200, days(from, to).map((date, i) => ({date, totalCount: 100 + i, totalSize: 5000000 + 120000 * i})))],
];

const server = http.createServer((req, res) => {
  const p = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
  const route = ROUTES[`${req.method} ${p}`];
  if (route) return route(res);
  for (const [re, handler] of PATTERNS) {
    const m = `${req.method} ${p}`.match(re);
    if (m) return handler(res, m);
  }
  if (req.method === 'GET' && /^\/(scripts|images|styles|editor)\//.test(p)) {
    const file = path.join(WWWROOT, p);
    if (file.startsWith(WWWROOT + path.sep) && fs.existsSync(file) && fs.statSync(file).isFile()) {
      res.writeHead(200, {'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream'});
      return fs.createReadStream(file).pipe(res);
    }
  }
  if (req.method === 'GET' && p === `/api/users/${USER}/picture`) {
    res.writeHead(200, {'content-type': 'image/png'});
    return fs.createReadStream(path.join(WWWROOT, 'images/logo-small.png')).pipe(res);
  }
  // The UI saves its settings (the tour's state) back; the real API stores them.
  if (req.method === 'PUT' && p.startsWith('/api/ui/settings/')) {
    req.resume();
    return json(res, 200, {});
  }
  console.error(`api-stub: 404 ${req.method} ${p}`);
  json(res, 404, {statusCode: 404});
});
// The collaboration socket (y-websocket, under /api): accept it and send nothing, like a server
// where nobody else is online.
server.on('upgrade', (req, socket) => {
  socket.on('error', () => {});
  const p = new URL(req.url, 'http://localhost').pathname;
  const key = req.headers['sec-websocket-key'];
  if (!p.startsWith('/api/') || !key) {
    console.error(`api-stub: refused upgrade ${p}`);
    return socket.destroy();
  }
  const accept = createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
});
server.listen(port, '127.0.0.1', () => console.log(`api-stub listening on http://127.0.0.1:${port}`));
