// A stand-in for Kavita's .NET API, enough for the web UI to boot and render its login page with
// nobody signed in. Before it shows the login form, the UI asks whether the session came from
// OIDC, loads the list of locales, and asks for the public OIDC settings and whether an admin
// account exists. With no admin it would go to first-time registration instead. Every answer below
// is what a server with one admin account and OIDC off gives. Anything else under /api answers 404
// and is logged, so a page that needs more shows up as a failed gate, not a silent pass.
//
// Usage: node api-stub.mjs [port]   (default 3440; bench-proxy.conf.json and vite.config.ngp.mjs
// send /api and /hubs here, as the app's own proxy.conf.json sends them to the API on :5000)

import * as http from 'node:http';

const port = Number(process.argv[2] ?? 3440);

const json = (res, status, body) => {
  res.writeHead(status, {'content-type': 'application/json; charset=utf-8'});
  res.end(JSON.stringify(body));
};

const ROUTES = {
  // AccountService.isOidcAuthenticated reads this as text: "true" or "false".
  'GET /api/account/oidc-authenticated': (res) => {
    res.writeHead(200, {'content-type': 'text/plain; charset=utf-8'});
    res.end('false');
  },
  'GET /api/admin/exists': (res) => json(res, 200, true),
  'GET /api/settings/oidc': (res) =>
    json(res, 200, {authority: '', clientId: '', enabled: false, autoLogin: false, disablePasswordAuthentication: false, providerName: ''}),
  'GET /api/locale': (res) => json(res, 200, [{fileName: 'en', renderName: 'English', translationCompletion: 100, isRtl: false, hash: ''}]),
};

const server = http.createServer((req, res) => {
  const p = new URL(req.url, 'http://localhost').pathname;
  const route = ROUTES[`${req.method} ${p}`];
  if (route) return route(res);
  console.error(`api-stub: 404 ${req.method} ${p}`);
  json(res, 404, {statusCode: 404});
});
server.listen(port, '127.0.0.1', () => console.log(`api-stub listening on http://127.0.0.1:${port}`));
