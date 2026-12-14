import * as fs from 'node:fs';
import * as path from 'node:path';
import {fileURLToPath} from 'node:url';
import {defineConfig} from 'vite';
import {ngp} from '@push-based/vite-plugin-ngp';

// vite-plugin-ngp on Ever Gauzy's web app (apps/gauzy), written the way the plugin's docs say to
// move an app off its CLI: the build options in apps/gauzy/project.json become plugin options or
// Vite config, and apps/gauzy/config/custom-webpack.config.js has nothing Vite needs.
//
// - tsconfig.json's `paths` (@gauzy/*, and @angular/*, @nebular/* pointed at the root
//   node_modules) become Vite aliases and `resolve.dedupe`, below. Vite doesn't read tsconfig
//   paths; ngp's analyzer does. The workspace's nohoist puts a second copy of every @angular
//   package under each workspace package; the paths, and the webpack config's rxjs alias, keep
//   `nx build` on the root's, and dedupe does that for Vite. ngp's analyzer doesn't follow
//   `paths` there, so the bench also removes those copies after install; see
//   bench-dedupe-angular.mjs.
// - preserveSymlinks mirrors project.json's.
// - project.json's `assets` list has no Vite equivalent beyond public/, so the small plugin below
//   serves and copies them, globs included (the translations from packages/ui-core, pdf.js's
//   wasm). Its one `scripts` entry, Chart.js's UMD build, goes the same way, as a classic script.
// - The `styles` list is the <link>s in index.html; stylePreprocessorOptions.includePaths
//   becomes Sass `loadPaths`.
// - The custom webpack config's `resolve.mainFields` carries over as it is. It matters: Vite's
//   default list includes `jsnext:main`, which sends `moment` to an ES build with nothing but a
//   default export, and the app's `import * as moment from 'moment'` namespaces then come out
//   empty (and frozen, so moment-range can't extend them). With `main`, Vite reads moment's
//   CommonJS build and gives a namespace import its `module.exports`, as webpack does.
// - The custom webpack config's .tsx rule (React components in two plugins) is Vite's own JSX
//   transform; its Terser and cache settings have no equivalent to carry over.
// - emitDecoratorMetadata is turned off for Vite's transform; see the `oxc` option below.
// - `hmr: false`, below, works around a plugin bug. With HMR on, ngp lists every component in a
//   component's NgModule scope in its `dependencies`, used or not, and imports each one's file.
//   Two components declared by one NgModule then import each other, and the first to load reads
//   the other's class before it's defined: "Cannot access 'AlertModalComponent' before
//   initialization", from packages/ui-core/shared's ComponentsModule, and the app doesn't start.
//   With it off, ngp lists only what a template uses, as ngc does. A template edit then reloads
//   the page, as it does under `nx serve`, whose serve target asks for `liveReload` and no HMR.
// - The plugin reads tsconfig.ngp.json, apps/gauzy/tsconfig.app.json with the three options
//   TypeScript 7 removed and the repo still sets unset; that file says why.

// The app's root, whatever the working directory: Vite keeps import.meta.url pointing at this file.
const here = path.dirname(fileURLToPath(import.meta.url));

/** project.json's `assets`, as [source, path in the output]; a later, deeper entry wins. */
const ASSETS = [
  ['apps/gauzy/src/favicon.ico', 'favicon.ico'],
  ['apps/gauzy/src/assets', 'assets'],
  ['apps/gauzy/src/manifest.json', 'manifest.json'],
  ['apps/gauzy/src/silent-refresh.html', 'silent-refresh.html'],
  ['packages/ui-core/i18n/assets/i18n', 'assets/i18n'],
  ['node_modules/pdfjs-dist/wasm', 'assets/pdfjs/wasm', /^quickjs-eval\./],
].map(([from, to, ignore]) => ({from: path.join(here, from), to, ignore}));
/** project.json's `scripts`: classic scripts, loaded before the app. */
const SCRIPTS = ['node_modules/chart.js/dist/chart.umd.min.js'].map((s) => path.join(here, s));

/**
 * tsconfig `paths` as Vite aliases. `@x/*` -> `./packages/x/*\/src/index.ts` becomes a regex
 * alias, an exact name a plain one. A path into node_modules under the same name (@angular/*,
 * @nebular/*) is a dedupe, not an alias; under another name (ng2-completer), an alias to it.
 */
function tsconfigPaths(tsconfigFile) {
  const {compilerOptions} = JSON.parse(fs.readFileSync(tsconfigFile, 'utf8'));
  const base = path.dirname(path.resolve(tsconfigFile));
  const alias = [];
  const dedupe = [];
  for (const [from, [to]] of Object.entries(compilerOptions.paths)) {
    const nm = to.match(/node_modules\/(.*)$/)?.[1];
    if (nm === from) {
      const name = from.replace(/\/\*$/, '');
      // A scope (@angular/*) dedupes each package installed under it; a package's subpaths, itself.
      if (/^@[^/]+$/.test(name)) for (const p of fs.readdirSync(path.join(base, 'node_modules', name))) dedupe.push(`${name}/${p}`);
      else dedupe.push(name);
      continue;
    }
    if (nm) {
      alias.push({find: new RegExp(`^${escape(from).replace('\\*', '(.*)')}$`), replacement: nm.replace('*', '$1')});
      continue;
    }
    const target = path.resolve(base, to);
    alias.push(
      from.includes('*')
        ? {find: new RegExp(`^${escape(from).replace('\\*', '([^/]+)')}$`), replacement: target.replace('*', '$1')}
        : {find: new RegExp(`^${escape(from)}$`), replacement: target},
    );
  }
  return {alias, dedupe};
}
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** project.json's `assets` and `scripts`: serve each in dev, copy each into the build. */
function angularAssets(assets, scripts) {
  const lookup = (url) => {
    for (const a of [...assets].reverse()) {
      const rel = url === '/' + a.to ? '' : url.startsWith('/' + a.to + '/') ? decodeURIComponent(url.slice(a.to.length + 2)) : null;
      if (rel === null) continue;
      const file = path.join(a.from, rel);
      if (a.ignore?.test(path.basename(file))) continue;
      if (file.startsWith(a.from) && fs.existsSync(file) && fs.statSync(file).isFile()) return file;
    }
    const script = scripts.find((s) => url === '/' + path.basename(s));
    return script ?? null;
  };
  return {
    name: 'bench:angular-assets',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const file = lookup(new URL(req.url, 'http://localhost').pathname);
        if (!file) return next();
        res.setHeader('content-type', TYPES[path.extname(file)] ?? 'application/octet-stream');
        fs.createReadStream(file).pipe(res);
      });
    },
    transformIndexHtml: () => scripts.map((s) => ({tag: 'script', attrs: {src: '/' + path.basename(s)}, injectTo: 'head'})),
    writeBundle(options) {
      for (const a of assets) {
        fs.cpSync(a.from, path.join(options.dir, a.to), {recursive: true, filter: (f) => !a.ignore?.test(path.basename(f))});
      }
      for (const s of scripts) fs.copyFileSync(s, path.join(options.dir, path.basename(s)));
    },
  };
}
const TYPES = {'.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.jpg': 'image/jpeg', '.gif': 'image/gif', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.css': 'text/css', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.wasm': 'application/wasm', '.html': 'text/html', '.txt': 'text/plain'};

const paths = tsconfigPaths(path.join(here, 'tsconfig.json'));

export default defineConfig(({mode}) => ({
  // Under apps/gauzy, not the root, to work around a plugin bug: the plugin writes its type-check
  // blocks under the cache directory, and TypeScript resolves a block's package imports from
  // there rather than from the component's folder. ng2-charts, ngx-clipboard, ngx-color-picker and
  // ngx-daterangepicker-material are installed in apps/gauzy/node_modules only (and in
  // packages/ui-core's), so from the root's node_modules the check can't find them (TS2307).
  cacheDir: 'apps/gauzy/node_modules/.vite-ngp',
  // esbuild minifies the CSS, as it does in the CLI's build. Vite's default, Lightning CSS, stops
  // at a declaration it can't parse, and gauzy-filters.component.scss has one:
  // `background-color: var(gauzy-card-1)`, without the `--`. esbuild keeps it as written, and the
  // browser drops it in both builds.
  build: {outDir: 'dist-ngp', cssMinify: 'esbuild'},
  resolve: {
    preserveSymlinks: true,
    mainFields: ['es2016', 'browser', 'module', 'main'],
    alias: paths.alias,
    dedupe: [...paths.dedupe, 'rxjs'],
  },
  // tsconfig.base.json has emitDecoratorMetadata: true, which the NestJS API needs and Angular
  // stopped needing years ago. Vite's per-file transform honours it and emits
  // `design:paramtypes` naming parameter types at runtime; types that are interfaces then survive
  // as imports of nothing and the module fails to load. `nx build` has the whole program and
  // writes `Object` for them. TypeScript's own check for this is TS1272.
  oxc: {decorator: {legacy: true, emitDecoratorMetadata: false}},
  // quietDeps: Bootstrap's and Nebular's Sass print hundreds of deprecation warnings otherwise.
  css: {preprocessorOptions: {scss: {loadPaths: [path.join(here, 'packages/ui-core/static/styles')], quietDeps: true}}},
  plugins: [
    angularAssets(ASSETS, SCRIPTS),
    ngp({
      typeChecker: 'tsrs',
      tsconfig: 'tsconfig.ngp.json',
      entries: ['apps/gauzy/src/main.ts'],
      polyfills: ['apps/gauzy/src/polyfills.ts'],
      fileReplacements:
        mode === 'production'
          ? [{replace: 'packages/ui-config/src/lib/environments/environment.ts', with: 'packages/ui-config/src/lib/environments/environment.prod.ts'}]
          : [],
      hmr: false,
      budgets: [
        {type: 'initial', maximumWarning: '100mb', maximumError: '150mb'},
        {type: 'anyComponentStyle', maximumWarning: '1000kb', maximumError: '2000kb'},
      ],
    }),
  ],
}));
