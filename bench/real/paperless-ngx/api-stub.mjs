// A stand-in for Paperless-ngx's Django API, enough for the web UI to boot and render its dashboard
// for a signed-in user with an empty archive. Before the app bootstraps it loads /api/ui_settings/
// (the user, their settings and permissions); then the frame and the dashboard ask for saved views,
// tasks, statistics and the rest, and the app opens the /ws/status/ socket for consumer progress.
// Every answer below is what a fresh install with one superuser and no documents gives. Anything
// else under /api answers 404 and is logged, so a page that needs more shows up as a failed gate,
// not a silent pass.
//
// The API sits on the page's origin: /api/... in the dev servers, and /<locale>/api/... in a
// localized build, where the production environment builds its URLs from <base href>. Both answer
// the same.
//
// Usage: node api-stub.mjs [port]   (default 3450; bench-proxy.conf.json and vite.config.ngp.mjs
// send /api and /ws here, where the dev setup has Django on :8000)

import {createHash} from 'node:crypto';
import * as http from 'node:http';

const port = Number(process.argv[2] ?? 3450);

const json = (res, status, body) => {
  res.writeHead(status, {'content-type': 'application/json'});
  res.end(JSON.stringify(body));
};
const page = (results = []) => ({count: results.length, next: null, previous: null, all: results.map((r) => r.id), results});

const USER = {
  id: 1,
  username: 'admin',
  first_name: '',
  last_name: '',
  email: '',
  is_staff: true,
  is_superuser: true,
  groups: [],
  user_permissions: [],
  inherited_permissions: [],
  is_mfa_enabled: false,
};

const ROUTES = {
  'GET /api/ui_settings/': (res) =>
    json(res, 200, {
      user: USER,
      // tour_complete: the welcome tour would otherwise open over the dashboard on first visit.
      settings: {
        documentListSize: 50,
        tour_complete: true,
        update_checking: {backend_setting: 'default'},
        trash_delay: 30,
        app_title: null,
        app_logo: null,
        auditlog_enabled: true,
        email_enabled: false,
      },
      permissions: [],
    }),
  'GET /api/saved_views/': (res) => json(res, 200, page()),
  'GET /api/custom_fields/': (res) => json(res, 200, page()),
  // The tags page, the route the build check navigates to.
  'GET /api/tags/': (res) => json(res, 200, page()),
  'GET /api/tasks/status_counts/': (res) => json(res, 200, {all: 0, needs_attention: 0, in_progress: 0, completed: 0}),
  'GET /api/statistics/': (res) =>
    json(res, 200, {
      documents_total: 0,
      documents_inbox: 0,
      inbox_tags: [],
      document_file_type_counts: [],
      character_count: 0,
      tag_count: 0,
      correspondent_count: 0,
      document_type_count: 0,
      storage_path_count: 0,
      current_asn: 0,
    }),
};

const server = http.createServer((req, res) => {
  // /en-US/api/... in a localized build is /api/... here.
  const p = new URL(req.url, 'http://localhost').pathname.replace(/^\/[a-z]{2}-[A-Z]{2}(?=\/)/, '');
  const route = ROUTES[`${req.method} ${p}`];
  if (route) return route(res);
  console.error(`api-stub: 404 ${req.method} ${p}`);
  json(res, 404, {detail: 'Not found.'});
});

// /ws/status/: accept the socket and send nothing, like a server with no consumer running.
server.on('upgrade', (req, socket) => {
  socket.on('error', () => {});
  const p = new URL(req.url, 'http://localhost').pathname.replace(/^\/[a-z]{2}-[A-Z]{2}(?=\/)/, '');
  const key = req.headers['sec-websocket-key'];
  if (p !== '/ws/status/' || !key) {
    console.error(`api-stub: refused upgrade ${p}`);
    return socket.destroy();
  }
  const accept = createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
});

server.listen(port, '127.0.0.1', () => console.log(`api-stub listening on http://127.0.0.1:${port}`));
