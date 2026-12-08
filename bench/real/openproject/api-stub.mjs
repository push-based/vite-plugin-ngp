// A stand-in for the Rails half of OpenProject, enough for its Angular frontend to boot and render
// a page without a database. OpenProject's frontend has no index.html of its own: Rails renders
// every page, links the frontend's scripts and stylesheets into it, and answers the API the
// frontend calls. This does both, for one page:
//
// - /bench/ is bench/index.html, a page cut down from what Rails renders, with the four tags
//   FrontendAssetHelper#include_frontend_assets and #include_spot_assets add in development:
//   polyfills.js, main.js, styles.css and spot.css from /assets/frontend, which the dev server
//   answers. A build has the same page as its index.html, with the tags its tool wrote.
// - /api/v3/... answers what that page's components ask for, shaped like the API's examples in
//   docs/api/apiv3.
//
// Anything else answers 404 and is logged, so a page that needs more shows up as a failed gate,
// not a silent pass.
//
// Usage: node api-stub.mjs [port]   (default 3430)

import * as fs from 'node:fs';
import * as http from 'node:http';
import * as path from 'node:path';
import {fileURLToPath} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const port = Number(process.argv[2] ?? 3430);
const DEV_ASSETS = [
  '<script type="module" src="/assets/frontend/polyfills.js"></script>',
  '<script type="module" src="/assets/frontend/main.js"></script>',
  '<link rel="stylesheet" media="all" href="/assets/frontend/styles.css">',
  '<link rel="stylesheet" media="all" href="/assets/frontend/spot.css">',
].join('\n  ');
const page = () => fs.readFileSync(path.join(here, 'bench/index.html'), 'utf8').replace(/\s*<\/head>/, `\n  ${DEV_ASSETS}\n</head>`);

const userPreferences = {
  _type: 'UserPreferences',
  commentSortDescending: false,
  disableKeyboardShortcuts: false,
  requireDoubleClickForInlineEdit: false,
  timeZone: 'Etc/UTC',
  dateFormat: null,
  timeFormat: null,
  warnOnLeavingUnsaved: true,
  autoHidePopups: true,
  notifications: [],
  _links: {self: {href: '/api/v3/my_preferences'}, user: {href: '/api/v3/users/1', title: 'OpenProject Admin'}},
};

const API = {
  '/api/v3/configuration': {
    _type: 'Configuration',
    maximumAttachmentFileSize: 268435456,
    maximumAPIV3PageSize: 1000,
    perPageOptions: [20, 100],
    dateFormat: null,
    durationFormat: 'hours_only',
    timeFormat: null,
    userDefaultTimezone: null,
    startOfWeek: null,
    hoursPerDay: 8,
    daysPerMonth: 20,
    hostName: 'localhost',
    activeFeatureFlags: [],
    availableFeatures: [],
    triallingFeatures: [],
    allowedLinkProtocols: ['http', 'https', 'mailto'],
    wikisAvailable: true,
    _embedded: {userPreferences},
    _links: {self: {href: '/api/v3/configuration'}, userPreferences: {href: '/api/v3/my_preferences'}},
  },
  '/api/v3/my_preferences': userPreferences,
  // The date pickers ask which week days are working days, as the default seed has them.
  '/api/v3/days/week': {
    _type: 'Collection',
    total: 7,
    count: 7,
    _links: {self: {href: '/api/v3/days/week'}},
    _embedded: {
      elements: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'].map((name, i) => ({
        _type: 'WeekDay',
        day: i + 1,
        name,
        working: i < 5,
        _links: {self: {href: `/api/v3/days/week/${i + 1}`, title: name}},
      })),
    },
  },
  // ...and which dates are holidays: none, whatever the filter asks for.
  '/api/v3/days/non_working': {_type: 'Collection', total: 0, count: 0, _links: {self: {href: '/api/v3/days/non_working'}}, _embedded: {elements: []}},
};

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname === '/bench' || url.pathname === '/bench/') {
    res.writeHead(200, {'content-type': 'text/html; charset=utf-8'});
    return res.end(page());
  }
  const body = API[url.pathname];
  if (body) {
    res.writeHead(200, {'content-type': 'application/hal+json; charset=utf-8'});
    return res.end(JSON.stringify(body));
  }
  console.error(`api-stub: 404 ${req.method} ${url.pathname}${url.search}`);
  res.writeHead(404, {'content-type': 'application/hal+json; charset=utf-8'});
  res.end(JSON.stringify({_type: 'Error', errorIdentifier: 'urn:openproject-org:api:v3:errors:NotFound', message: 'Not found (bench stub).'}));
});
server.listen(port, '127.0.0.1', () => console.log(`api-stub listening on http://127.0.0.1:${port}`));
