import * as fs from 'node:fs';
import * as path from 'node:path';
import {fileURLToPath} from 'node:url';
import {defineConfig} from 'vite';
import {ngp} from '@push-based/vite-plugin-ngp';

// vite-plugin-ngp on Paperless-ngx's web UI (src-ui), written the way the plugin's docs say to move
// an app off ng build: angular.json's build options become plugin options or Vite config, and
// nothing in the app changes beyond ../paperless-ngx.patch.
//
// - polyfills (src/polyfills.ts), fileReplacements and budgets carry over as plugin options. The
//   dev server uses the bench configuration's replacement (environment.bench.ts, from the patch:
//   the API and the status socket on the page's own origin, so a proxy can send them to the
//   stub); the build uses production's.
// - The 37 locales from angular.json's i18n block become the plugin's i18n option, so `vite build`
//   writes one folder per locale, as `ng build --configuration production` does with
//   localize: true. The dev server serves en-US, like `ng serve`'s en-US configuration.
// - tsconfig.json's paths ("src/*", which the patch puts where baseUrl was) let the app import
//   `src/app/...` without a relative path, 1,400 times. Vite doesn't read tsconfig paths; the
//   alias below does the same.
// - loader: {".svg": "text"} becomes the small plugin below: an .svg imported from code is its
//   text. The bootstrap-icon component imports about 200 icons from bootstrap-icons that way.
// - stylePreprocessorOptions.includePaths ["."] becomes scss loadPaths.
// - angular.json's `assets` list has no Vite equivalent beyond public/, so the plugin below serves
//   them in dev and emits them into the build, where the i18n option copies them into each
//   locale's folder as the CLI does: four icons, src/assets, the web manifest, and pdf.js's worker,
//   wasm, ICC profiles and CMaps under /assets.
// - production's outputHashing: "none" becomes Rolldown's file names, and the entry is named
//   `main`: Django's index.html template loads <locale>/main.js, polyfills.js and styles.css by
//   name. The plugin bundles the polyfills into main.js, so polyfills.js is an empty module.
// - production's extractLicenses becomes build.license.
// - /api and the /ws status socket go to the bench's stub API (bench/real/paperless-ngx/api-stub.mjs),
//   where the dev setup has the browser talk to Django on :8000.

// The app's root, whatever the working directory: Vite keeps import.meta.url pointing at this file.
const here = path.dirname(fileURLToPath(import.meta.url));
const API = 'http://127.0.0.1:3450';
const PROXY = {'/api': {target: API, changeOrigin: true}, '/ws': {target: API, changeOrigin: true, ws: true}};

const LOCALES = JSON.parse(fs.readFileSync(path.join(here, 'angular.json'), 'utf8')).projects['paperless-ui'].i18n.locales;

/** angular.json's `assets`: each entry is a directory or file served at `at`, and copied there in the build. */
const ASSETS = [
  {from: 'src/apple-touch-icon.png', at: '/apple-touch-icon.png'},
  {from: 'src/icon-192.png', at: '/icon-192.png'},
  {from: 'src/icon-512.png', at: '/icon-512.png'},
  {from: 'src/icon-512-maskable.png', at: '/icon-512-maskable.png'},
  {from: 'src/assets', at: '/assets'},
  {from: 'src/manifest.webmanifest', at: '/manifest.webmanifest'},
  {from: 'node_modules/pdfjs-dist/legacy/build/pdf.worker.min.mjs', at: '/assets/js/pdf.worker.min.mjs'},
  {from: 'node_modules/pdfjs-dist/legacy/build/pdf.min.mjs', at: '/assets/js/pdf.min.mjs'},
  {from: 'node_modules/pdfjs-dist/wasm', at: '/assets/wasm'},
  {from: 'node_modules/pdfjs-dist/iccs', at: '/assets/iccs'},
  {from: 'node_modules/pdfjs-dist/cmaps', at: '/assets/cmaps'},
].map((a) => ({...a, from: path.join(here, a.from)}));

function angularAssets(entries) {
  const map = entries.map((e) => ({...e, dir: fs.statSync(e.from).isDirectory()}));
  const walk = (dir) => fs.readdirSync(dir, {withFileTypes: true}).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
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
    // Emitted as assets, so the i18n option writes them into every locale's folder.
    generateBundle() {
      for (const m of map) {
        for (const file of m.dir ? walk(m.from) : [m.from]) {
          const fileName = (m.dir ? path.posix.join(m.at.slice(1), path.relative(m.from, file).split(path.sep).join('/')) : m.at.slice(1));
          this.emitFile({type: 'asset', fileName, source: fs.readFileSync(file)});
        }
      }
    },
  };
}
const TYPES = {'.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.jpg': 'image/jpeg', '.css': 'text/css', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.wasm': 'application/wasm', '.icc': 'application/octet-stream', '.bcmap': 'application/octet-stream'};

/** Django's template loads polyfills.js before main.js; the polyfills are already in main.js. */
function emptyPolyfillsChunk() {
  return {
    name: 'bench:polyfills-js',
    apply: 'build',
    generateBundle() {
      this.emitFile({type: 'asset', fileName: 'polyfills.js', source: '// The polyfills are bundled into main.js.\n'});
    },
  };
}

/** angular.json's `loader: {".svg": "text"}`: an .svg imported from code is a string of its markup. */
function svgAsText() {
  return {
    name: 'bench:svg-text',
    enforce: 'pre',
    load(id) {
      const file = id.replace(/\?import$/, '');
      if (!file.endsWith('.svg') || file.includes('?')) return null;
      return `export default ${JSON.stringify(fs.readFileSync(file, 'utf8'))};`;
    },
  };
}

export default defineConfig(({mode}) => ({
  cacheDir: 'node_modules/.vite-ngp',
  build: {
    outDir: 'dist-ngp',
    license: true,
    rolldownOptions: {
      input: {main: path.join(here, 'index.html')},
      output: {
        entryFileNames: '[name].js',
        chunkFileNames: '[name].js',
        assetFileNames: (asset) => (asset.names.some((n) => n.endsWith('.css')) ? 'styles.css' : '[name][extname]'),
      },
    },
  },
  css: {preprocessorOptions: {scss: {loadPaths: [here], quietDeps: true}}},
  resolve: {
    alias: [
      {find: /^src\//, replacement: path.join(here, 'src') + '/'},
    ],
  },
  server: {proxy: PROXY},
  preview: {proxy: PROXY},
  plugins: [
    svgAsText(),
    angularAssets(ASSETS),
    emptyPolyfillsChunk(),
    ngp({
      typeChecker: 'tsrs',
      tsconfig: 'tsconfig.app.json',
      polyfills: ['src/polyfills.ts'],
      fileReplacements: [
        {
          replace: 'src/environments/environment.ts',
          with: mode === 'production' ? 'src/environments/environment.prod.ts' : 'src/environments/environment.bench.ts',
        },
      ],
      budgets: [
        {type: 'initial', maximumWarning: '2mb', maximumError: '5mb'},
        {type: 'anyComponentStyle', maximumWarning: '6kb', maximumError: '30kb'},
      ],
      i18n: {sourceLocale: 'en-US', locales: LOCALES, devLocale: 'en-US'},
    }),
  ],
}));
