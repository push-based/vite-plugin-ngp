// A stand-in for Ever Gauzy's API, enough for the web app to start and render its sign-in page
// without the NestJS API and its database. Before it renders anything, the app asks the API for
// `/api` (serverConnectionFactory) and sends itself to a "server down" page unless that answers
// 200. The bench writes the API's address into the app's environment files at install
// (API_BASE_URL, see ../ever-gauzy.json), so both tools' builds call this stub directly, cross-
// origin, as the app calls its real API; hence the CORS headers. Anything else under /api answers
// 404 and is logged, so a page that needs more shows up as a failed gate, not a silent pass.
//
// Usage: node api-stub.mjs [port]   (default 3000, the app's default API_BASE_URL)

import * as http from 'node:http';

const port = Number(process.argv[2] ?? 3000);

const empty = {items: [], total: 0};
/**
 * What the sign-in and register pages ask for, by path, answered as a fresh API with no data
 * answers a visitor who isn't signed in. Each answer's shape is the one the app's service types.
 */
const ANSWERS = {
  // serverConnectionFactory: any 200 means the server is up.
  '/api': {status: 200, body: {status: 200, message: 'Gauzy API (bench stub)'}},
  // FeatureService.getFeatureToggleDefinition: IFeatureToggle[]; none means nothing is switched off.
  '/api/feature/toggle/definition': {status: 200, body: []},
  // LanguagesService: {items}; the app falls back to its own English.
  '/api/languages': {status: 200, body: empty},
  // AuthService.isAuthenticated: a visitor isn't.
  '/api/auth/authenticated': {status: 200, body: false},
  // RegistrationConfigService: sign-up open, the API's default.
  '/api/auth/registration/config': {status: 200, body: {enabled: true}},
  // ChangelogService: IPagination<IChangelog>.
  '/api/changelog': {status: 200, body: empty},
  // AppService.getAppConfigs: IAppConfig, with email and password sign-in on as the API's defaults.
  '/api/configs': {
    status: 200,
    body: {app_name: 'Gauzy', app_logo: '', email_password_login: true, magic_login: true, github_login: false, facebook_login: false, google_login: false, twitter_login: false, microsoft_login: false, linkedin_login: false},
  },
  // AuthService.getRequiredTerms (register page): ITermsAcceptanceDocument[].
  '/api/terms/required': {status: 200, body: []},
};

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const cors = {
    'access-control-allow-origin': req.headers.origin ?? '*',
    'access-control-allow-credentials': 'true',
    'access-control-allow-headers': req.headers['access-control-request-headers'] ?? '*',
    'access-control-allow-methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
  };
  if (req.method === 'OPTIONS') {
    res.writeHead(204, cors);
    return res.end();
  }
  const answer = ANSWERS[url.pathname.replace(/\/$/, '') || '/'];
  if (answer) {
    res.writeHead(answer.status, {...cors, 'content-type': 'application/json'});
    return res.end(JSON.stringify(answer.body));
  }
  console.error(`api-stub: 404 ${req.method} ${url.pathname}`);
  res.writeHead(404, {...cors, 'content-type': 'application/json'});
  res.end('{"statusCode":404}');
});
server.listen(port, '127.0.0.1', () => console.log(`api-stub listening on http://127.0.0.1:${port}`));
