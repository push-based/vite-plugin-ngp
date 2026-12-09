// A stand-in for the DSpace REST API (the Java backend at /server), enough for the UI to boot and
// render its home page and the community list for a visitor who isn't signed in. The responses
// in api-stub-responses.json were saved once from the public demo (https://demo.dspace.org/server,
// DSpace 10.2-SNAPSHOT) on 4 December 2026, one request each; the stub never talks to it. Their
// links point at the demo, and are rewritten to the stub as they're served, as the real API writes
// its own address into every link.
//
// Like the real API, it answers cross-origin requests: the UI calls the REST API at the absolute
// URL in its config (rest.baseUrl), from whatever origin serves the UI, with credentials, so every
// answer carries CORS headers for the caller's origin.
//
// It also answers /assets/config.json, for the builds only (run.mjs proxies it to the stub): in
// production DSpace's Node server (server.ts) writes that file at startup, from config/*.yml, and
// a static server has no such step. The answer is the app's own src/assets/config.json with
// `production: true`, which is what the server writes with NODE_ENV=production; the production
// build then asks for the content-hashed translation files it shipped.
//
// Anything else answers 404 and is logged, so a page that needs more shows up as a failed gate,
// not a silent pass.
//
// Usage: node api-stub.mjs [port]   (default 3470; setup writes src/assets/config.json with
// rest.baseUrl http://127.0.0.1:3470/server)

import {randomUUID} from 'node:crypto';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as path from 'node:path';
import {fileURLToPath} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const port = Number(process.argv[2] ?? 3470);
const DEMO = 'https://demo.dspace.org/server';
const SELF = `http://127.0.0.1:${port}/server`;
const SAVED = JSON.parse(fs.readFileSync(path.join(here, 'api-stub-responses.json'), 'utf8'));

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const cors = {
    'access-control-allow-origin': req.headers.origin ?? '*',
    'access-control-allow-credentials': 'true',
    'access-control-allow-methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
    'access-control-allow-headers': req.headers['access-control-request-headers'] ?? 'content-type',
    'access-control-expose-headers': 'Authorization, DSPACE-XSRF-TOKEN, Location',
    vary: 'Origin',
  };
  if (req.method === 'OPTIONS') {
    res.writeHead(204, cors);
    return res.end();
  }
  if (req.method === 'GET' && url.pathname === '/assets/config.json') {
    const config = JSON.parse(fs.readFileSync(path.join(here, 'src/assets/config.json'), 'utf8'));
    res.writeHead(200, {'content-type': 'application/json'});
    return res.end(JSON.stringify({...config, production: true}));
  }
  // The real API sends a fresh XSRF token with an empty 204 on every /security/csrf.
  if (url.pathname === '/server/api/security/csrf') {
    res.writeHead(204, {...cors, 'dspace-xsrf-token': randomUUID()});
    return res.end();
  }
  // Every page view posts a view event; the real API answers 201 with the event.
  if (req.method === 'POST' && url.pathname === '/server/api/statistics/viewevents') {
    res.writeHead(201, {...cors, 'content-type': 'application/hal+json'});
    return req.pipe(res);
  }
  // Saved under the demo's paths; a query that names an object by URI names it at the demo.
  const key = (url.pathname.replace(/^\/server/, '').replace(/\/$/, '') || '/') + url.search.replaceAll(SELF, DEMO);
  const saved = req.method === 'GET' ? SAVED[key] : undefined;
  if (saved) {
    res.writeHead(saved.status, {...cors, 'content-type': saved.type ?? 'application/json'});
    return res.end(saved.body.replaceAll(DEMO, SELF));
  }
  console.error(`api-stub: 404 ${req.method} ${url.pathname}${url.search}`);
  res.writeHead(404, {...cors, 'content-type': 'application/json'});
  res.end(JSON.stringify({status: 404, error: 'Not Found', message: 'Not in the bench stub', path: url.pathname}));
});
server.listen(port, '127.0.0.1', () => console.log(`api-stub listening on http://127.0.0.1:${port}`));
