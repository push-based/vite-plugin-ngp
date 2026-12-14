import * as fs from 'node:fs';
import * as path from 'node:path';
import {fileURLToPath} from 'node:url';
import {defineConfig} from 'vite';
import {ngp} from '@push-based/vite-plugin-ngp';

// vite-plugin-ngp on Kavita's web UI (UI/Web), written the way the plugin's docs say to move an
// app off ng build: angular.json's build options become plugin options or Vite config, and nothing
// in the app changes beyond a two-line patch to one pipe's types (see ../kavita.patch).
//
// - polyfills, fileReplacements and budgets carry over as plugin options. The dev server uses
//   the `proxy` configuration's replacement (environment.proxy.ts, relative /api/ URLs), because
//   that is how `npm run start-proxy` runs the UI against an API behind a proxy; the build uses
//   `production`'s.
// - stylePreprocessorOptions (includePaths: src, and three silenced Sass deprecations) becomes
//   scss options.
// - angular.json's `assets` list has no Vite equivalent beyond public/, so the small plugin below
//   serves and copies them: src/assets -> /assets, src/site.webmanifest, and
//   ngx-extended-pdf-viewer's assets -> /assets.
// - /api and /hubs go to the bench's stub API (bench/real/kavita/api-stub.mjs), the way
//   proxy.conf.json sends them to the real API under `npm run start-proxy`.
// - inlineStyleLanguage: scss needs nothing: no component has inline styles.
// - production's extractLicenses becomes build.license.

// The app's root, whatever the working directory: Vite keeps import.meta.url pointing at this file.
const here = path.dirname(fileURLToPath(import.meta.url));
const API = 'http://127.0.0.1:3440';
const PROXY = {'/api': {target: API, changeOrigin: true}, '/hubs': {target: API, changeOrigin: true, ws: true}};

/** angular.json's `assets`: each entry is a directory or file served at `at`, and copied there in the build. */
const ASSETS = [
  {from: 'src/assets', at: '/assets'},
  {from: 'src/site.webmanifest', at: '/site.webmanifest'},
  {from: 'node_modules/ngx-extended-pdf-viewer/assets', at: '/assets'},
].map((a) => ({...a, from: path.join(here, a.from)}));

function angularAssets(entries) {
  const map = entries.map((e) => ({...e, dir: fs.statSync(e.from).isDirectory()}));
  return {
    name: 'bench:angular-assets',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
        for (const m of map) {
          const file = m.dir ? (url.startsWith(m.at + '/') ? path.join(m.from, url.slice(m.at.length + 1)) : null) : url === m.at ? m.from : null;
          if (file && file.startsWith(m.from) && fs.existsSync(file) && fs.statSync(file).isFile()) {
            res.setHeader('content-type', TYPES[path.extname(file)] ?? 'application/octet-stream');
            return fs.createReadStream(file).pipe(res);
          }
        }
        next();
      });
    },
    writeBundle(options) {
      for (const m of map) fs.cpSync(m.from, path.join(options.dir, m.at.slice(1)), {recursive: true});
    },
  };
}
const TYPES = {'.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.jpg': 'image/jpeg', '.gif': 'image/gif', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.css': 'text/css', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.xml': 'application/xml', '.txt': 'text/plain', '.html': 'text/html', '.ftl': 'text/plain', '.wasm': 'application/wasm'};

export default defineConfig(({mode}) => ({
  cacheDir: 'node_modules/.vite-ngp',
  // charts.css, which styles.scss pulls in, declares `@property --chart-bg-color {syntax: "<color>";
  // inherits: true}` with no initial-value, which the spec requires for that syntax. The CLI's
  // esbuild minifier passes it through; Vite's default, lightningcss, rejects it and fails the
  // build. So this uses esbuild's, as the CLI does.
  build: {outDir: 'dist-ngp', cssMinify: 'esbuild', license: true},
  css: {
    preprocessorOptions: {
      scss: {loadPaths: [path.join(here, 'src')], silenceDeprecations: ['color-functions', 'global-builtin', 'import'], quietDeps: true},
    },
  },
  // styles.scss starts with `@use 'swiper/swiper-bundle.min'`. Swiper's package.json `exports`
  // has no such path, so Vite's Sass resolver, which honours `exports`, can't find it. The CLI's
  // importer falls back to the file on disk, swiper-bundle.min.css; this alias names that file.
  resolve: {alias: [{find: /^swiper\/swiper-bundle\.min$/, replacement: path.join(here, 'node_modules/swiper/swiper-bundle.min.css')}]},
  server: {proxy: PROXY},
  preview: {proxy: PROXY},
  plugins: [
    angularAssets(ASSETS),
    ngp({
      typeChecker: 'tsrs',
      tsconfig: 'tsconfig.app.json',
      polyfills: ['@angular/localize/init'],
      fileReplacements: [
        {
          replace: 'src/environments/environment.ts',
          with: mode === 'production' ? 'src/environments/environment.prod.ts' : 'src/environments/environment.proxy.ts',
        },
      ],
      budgets: [
        {type: 'initial', maximumWarning: '3mb', maximumError: '4mb'},
        {type: 'anyComponentStyle', maximumWarning: '4kb', maximumError: '30kb'},
      ],
    }),
  ],
}));
