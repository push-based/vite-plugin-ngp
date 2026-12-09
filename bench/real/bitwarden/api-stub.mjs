// A stand-in for Bitwarden's server, enough for the web vault to render its log-in page and the
// emergency-access invite page without the .NET API, Identity and a database. The web vault
// calls its API at /api on its own origin (ENV=development and ENV=selfhosted set no `urls`):
// the dev servers proxy /api to this stub through apps/web/config/local.json, and the static
// server that serves a build proxies it here too (see ../bitwarden.json). Both keep the /api
// prefix, so one table answers both.
//
// What a signed-out visitor's pages ask for is one request, GET /api/config, which
// DefaultConfigService polls for the server's version, feature flags and settings. It's answered
// as a self-hosted server with no feature flags on answers it. Anything else answers 404 and is
// logged, so a page that needs more shows up as a failed gate, not a silent pass.
//
// Usage: node api-stub.mjs [port]   (default 3470)

import * as http from 'node:http';

const port = Number(process.argv[2] ?? 3470);

const ANSWERS = {
  // ServerConfigResponse, as a self-hosted server sends it: its version, no third-party server,
  // no cloud region, no feature flags, default settings. `environment` is left out, as the
  // server leaves it out when it has no overrides, so the client keeps the URLs it has.
  '/api/config': {
    status: 200,
    body: {
      version: '2026.11.0',
      gitHash: 'bench',
      server: null,
      featureStates: {},
      push: {pushTechnology: 0, vapidPublicKey: null},
      settings: {disableUserRegistration: false},
      object: 'config',
    },
  },
};

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const answer = ANSWERS[url.pathname.replace(/\/$/, '')];
  if (answer) {
    res.writeHead(answer.status, {'content-type': 'application/json; charset=utf-8'});
    return res.end(JSON.stringify(answer.body));
  }
  console.error(`api-stub: 404 ${req.method} ${url.pathname}${url.search}`);
  res.writeHead(404, {'content-type': 'application/json'});
  res.end('{}');
});
server.listen(port, '127.0.0.1', () => console.log(`api-stub listening on http://127.0.0.1:${port}`));
