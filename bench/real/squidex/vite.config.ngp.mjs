import * as fs from 'node:fs';
import * as path from 'node:path';
import {fileURLToPath} from 'node:url';
import {defineConfig} from 'vite';
import {ngp} from '@push-based/vite-plugin-ngp';

// vite-plugin-ngp on Squidex's frontend (frontend/ in the repo), written the way the plugin's docs
// say to move an app off ng build: angular.json's build options become plugin options or Vite
// config, and nothing in the app changes beyond ../squidex.patch, which serves only the bench.
//
// - polyfills (zone.js), production's fileReplacements and budgets carry over as plugin options.
//   The dev server keeps environment.ts, as `ng serve`'s development configuration does.
// - tsconfig.json's paths ("@app*" -> "./src/app*") become the alias below: the app imports
//   `@app/shared` and `@app/framework` everywhere. Vite doesn't read tsconfig paths.
// - stylePreprocessorOptions (includePaths src/app/theme, four silenced Sass deprecations)
//   becomes scss options. inlineStyleLanguage: scss needs nothing: the one inline style is CSS.
// - angular.json's `assets` list has no Vite equivalent beyond public/, so the small plugin below
//   serves and copies them: src/app/assets -> /app/assets, and the scripts the app loads at runtime
//   from /dependencies/ (Ace, Leaflet, tui-calendar, video.js, vis-network).
// - environment.ts loads the development texts with require() and a template literal, which the
//   CLI's esbuild turns into a bundle of every backend/i18n/frontend_*.json. Vite has no such
//   require; the plugin below rewrites it into the import.meta.glob that does the same.
// - production's extractLicenses (the CLI's default) becomes build.license.
// - /api (with the collaboration socket), /identity-server, /scripts and /images go to the
//   bench's stub (bench/real/squidex/api-stub.mjs), and so does /bench, from which the patched
//   index.html loads what the backend would inject into it. Under `npm start`, the ASP.NET backend
//   sits in front of the dev server instead, serves those paths itself and proxies the rest.

// The app's root, whatever the working directory: Vite keeps import.meta.url pointing at this file.
const here = path.dirname(fileURLToPath(import.meta.url));
const API = 'http://127.0.0.1:3460';
// As patterns, not prefixes: Vite matches a plain '/api' against any path that starts with it,
// and the plugin serves component stylesheets at paths like /api-card.component.ngp-<hash>.scss.
const PROXY = Object.fromEntries(
  ['api', 'identity-server', 'bench', 'scripts', 'images'].map((p) => [`^/${p}(/|$)`, {target: API, changeOrigin: true, ws: p === 'api'}]),
);

/**
 * angular.json's `assets`: each entry is a directory or file served at `at`, and copied there in
 * the build. `only` keeps the files whose name matches, for a glob like `*.min.*`.
 */
const ASSETS = [
  {from: 'src/app/assets', at: '/app/assets'},
  {from: 'node_modules/tui-code-snippet/dist', at: '/dependencies/tui-calendar'},
  {from: 'node_modules/tui-calendar/dist', at: '/dependencies/tui-calendar'},
  {from: 'node_modules/vis-network/standalone/umd/vis-network.min.js', at: '/dependencies/vis-network/vis-network.min.js'},
  {from: 'node_modules/video.js/dist', at: '/dependencies/videojs', only: /\.min\./, shallow: true},
  {from: 'node_modules/leaflet-control-geocoder/dist', at: '/dependencies/leaflet'},
  {from: 'node_modules/leaflet/dist', at: '/dependencies/leaflet'},
  {from: 'node_modules/ace-builds/src-min', at: '/dependencies/ace'},
].map((a) => ({...a, from: path.join(here, a.from)}));

function angularAssets(entries) {
  const map = entries.map((e) => ({...e, dir: fs.statSync(e.from).isDirectory()}));
  const files = (m) => {
    if (!m.dir) return [[m.from, m.at.slice(1)]];
    const walk = (dir) =>
      fs.readdirSync(dir, {withFileTypes: true}).flatMap((e) => (e.isDirectory() ? (m.shallow ? [] : walk(path.join(dir, e.name))) : [path.join(dir, e.name)]));
    return walk(m.from)
      .filter((f) => !m.only || m.only.test(path.basename(f)))
      .map((f) => [f, path.posix.join(m.at.slice(1), path.relative(m.from, f).split(path.sep).join('/'))]);
  };
  return {
    name: 'squidex:angular-assets',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
        for (const m of map) {
          const file = m.dir ? (url.startsWith(m.at + '/') ? path.join(m.from, url.slice(m.at.length + 1)) : null) : url === m.at ? m.from : null;
          if (!file || !file.startsWith(m.from) || (m.only && !m.only.test(path.basename(file)))) continue;
          if (fs.existsSync(file) && fs.statSync(file).isFile()) {
            res.setHeader('content-type', TYPES[path.extname(file)] ?? 'application/octet-stream');
            return fs.createReadStream(file).pipe(res);
          }
        }
        next();
      });
    },
    writeBundle(options) {
      for (const m of map) {
        for (const [from, to] of files(m)) {
          fs.mkdirSync(path.dirname(path.join(options.dir, to)), {recursive: true});
          fs.copyFileSync(from, path.join(options.dir, to));
        }
      }
    },
  };
}
const TYPES = {'.png': 'image/png', '.svg': 'image/svg+xml', '.gif': 'image/gif', '.css': 'text/css', '.js': 'text/javascript', '.mjs': 'text/javascript', '.map': 'application/json', '.json': 'application/json', '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.eot': 'application/vnd.ms-fontobject'};

/**
 * environment.ts's `require(`./../../../backend/i18n/frontend_${culture}.json`)`, as the
 * import.meta.glob Vite understands: every locale's texts, picked by culture when the app starts.
 * Only the development environment has it; the production one reads the texts the backend injects.
 */
function requireTextsGlob() {
  const call = 'require(`./../../../backend/i18n/frontend_${culture}.json`)';
  return {
    name: 'squidex:require-texts-glob',
    enforce: 'pre',
    transform(code, id) {
      if (!id.split('?')[0].endsWith('/src/environments/environment.ts') || !code.includes(call)) return null;
      const glob = "import.meta.glob('../../../backend/i18n/frontend_*.json', {eager: true, import: 'default'})";
      return code.replace(call, () => `${glob}[\`../../../backend/i18n/frontend_\${culture}.json\`]`);
    },
  };
}

export default defineConfig(({mode}) => ({
  cacheDir: 'node_modules/.vite-ngp',
  build: {outDir: 'dist-ngp', license: true},
  css: {
    preprocessorOptions: {
      scss: {
        loadPaths: [path.join(here, 'src/app/theme')],
        silenceDeprecations: ['color-functions', 'global-builtin', 'import', 'if-function'],
        quietDeps: true,
      },
    },
  },
  resolve: {alias: [{find: /^@app/, replacement: path.join(here, 'src/app')}]},
  server: {proxy: PROXY},
  preview: {proxy: PROXY},
  plugins: [
    requireTextsGlob(),
    angularAssets(ASSETS),
    ngp({
      typeChecker: 'tsrs',
      tsconfig: 'tsconfig.app.json',
      polyfills: ['zone.js'],
      fileReplacements: mode === 'production' ? [{replace: 'src/environments/environment.ts', with: 'src/environments/environment.prod.ts'}] : [],
      budgets: [
        {type: 'initial', maximumWarning: '3000kb', maximumError: '5mb'},
        {type: 'anyComponentStyle', maximumWarning: '40kb', maximumError: '80kb'},
      ],
    }),
  ],
}));
