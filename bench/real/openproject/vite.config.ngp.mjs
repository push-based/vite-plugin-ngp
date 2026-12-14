import * as fs from 'node:fs';
import * as path from 'node:path';
import {fileURLToPath} from 'node:url';
import {defineConfig} from 'vite';
import {ngp} from '@push-based/vite-plugin-ngp';
import {
  absoluteComponentStylesheets,
  jqueryLegacyPlugins,
  lazyComponentDependencies,
  ngDynamicComponentDeclarations,
  railsDevAssets,
  stimulusDynamicControllers,
} from './bench-openproject-plugins.mjs';

// vite-plugin-ngp on OpenProject's frontend, written the way the plugin's docs say to move an app
// off ng build: angular.json's build options become plugin options or Vite config, and
// esbuild/plugins.ts, the app's esbuild plugins, become Vite plugins (bench-openproject-plugins.mjs).
// Nothing in the app changes beyond ../openproject.patch.
//
// - Rails serves OpenProject's pages and links the frontend from /assets/frontend, so that's
//   the dev server's `base`, as it is the CLI's servePath. The build uses relative URLs, as the
//   CLI's output does.
// - tsconfig.json's `paths` (core-app/*, core-vendor/*, ...) become Vite aliases.
// - preserveSymlinks mirrors angular.json's: the frontends of OpenProject's modules (budgets,
//   costs, meeting, ...) are symlinked into src/app/features/plugins/linked.
// - stylePreprocessorOptions becomes Sass `loadPaths` and `silenceDeprecations`, for .scss and
//   for the indented .sass most components use.
// - angular.json's `assets: ["src/assets"]` is served at /assets/frontend/assets and copied
//   into the build, as the CLI does.
// - `define` and `fileReplacements` come from the production and development configurations.
// - esbuild/plugins.ts sets keepNames when minifying, because Primer's Catalyst elements take
//   their tag names from class names: `output.keepNames` here. Its jQuery wrapper for enjoyhint
//   and tablesorter is jqueryLegacyPlugins().
// - railsDevAssets() answers the four URLs a Rails page links in development (main.js,
//   polyfills.js, styles.css, spot.css), so the dev server stands where `ng serve` stands.
// - stimulusDynamicControllers() makes `import(\`./dynamic/${path}.controller.ts\`)` reach
//   controllers in subfolders, which esbuild's glob does and Vite's doesn't.
// - /api and the bench page go to the bench's stand-in for Rails (api-stub.mjs), as
//   bench-proxy.conf.mjs sends them under `ng serve`.
// - The analyzer reads tsconfig.ngp.json: tsconfig.app.json plus `preserveSymlinks`, which the
//   CLI sets on TypeScript from angular.json's option. Without it the analyzer sees the linked
//   modules at their real paths, Vite at the linked ones, and their NgModules lose their scope.
//   It also points ng-dynamic-component at ng-dynamic-component.ngp.d.ts, because ngp can't read
//   the package's own declarations and drops the scope of every NgModule that imports it;
//   ngDynamicComponentDeclarations() resolves the imports ngp then writes. See both files.
// - Decorator metadata stays on for Vite's transform; see the `oxc` option below.
// - lazyComponentDependencies() and absoluteComponentStylesheets() work around two things in
//   vite-plugin-ngp's dev server: module cycles its output adds, and stylesheet URLs that only
//   resolve on a page Vite serves.

// The app's root, whatever the working directory: Vite keeps import.meta.url pointing at this file.
const here = path.dirname(fileURLToPath(import.meta.url));
const STUB = 'http://127.0.0.1:3430';
const PROXY = {'/api': STUB, '/bench': STUB};

/** tsconfig `paths` as Vite aliases: `core-app/*` -> `./src/app/*` becomes a regex alias. */
function tsconfigPathsAlias(tsconfigFile) {
  const {compilerOptions} = JSON.parse(fs.readFileSync(tsconfigFile, 'utf8'));
  const base = path.dirname(path.resolve(tsconfigFile));
  return Object.entries(compilerOptions.paths).map(([from, [to]]) => {
    const target = path.resolve(base, to);
    return from.endsWith('/*')
      ? {find: new RegExp(`^${from.slice(0, -2).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/(.*)$`), replacement: `${target.slice(0, -2)}/$1`}
      : {find: from, replacement: target};
  });
}

/** angular.json's `assets: ["src/assets"]`: served under <base>assets/ in dev, copied into the build. */
function angularAssets(dir) {
  const from = path.join(here, dir);
  const TYPES = {'.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.jpg': 'image/jpeg', '.gif': 'image/gif', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.json': 'application/json', '.mp4': 'video/mp4'};
  let base = '/';
  return {
    name: 'bench:angular-assets',
    configResolved(config) {
      base = config.base;
    },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
        const prefix = `${base}assets/`;
        if (!url.startsWith(prefix)) return next();
        const file = path.join(from, url.slice(prefix.length));
        if (!file.startsWith(from) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return next();
        res.setHeader('content-type', TYPES[path.extname(file)] ?? 'application/octet-stream');
        fs.createReadStream(file).pipe(res);
      });
    },
    writeBundle(options) {
      fs.cpSync(from, path.join(options.dir, 'assets'), {recursive: true});
    },
  };
}

const sass = {loadPaths: [path.join(here, 'src/assets/sass')], silenceDeprecations: ['color-functions', 'global-builtin', 'import'], quietDeps: true};

export default defineConfig(({command, mode}) => ({
  // Relative in the build, as the CLI's output is, so the output works under any path.
  base: command === 'build' ? './' : '/assets/frontend/',
  cacheDir: 'node_modules/.vite-ngp',
  build: {
    outDir: 'dist-ngp',
    // `npm run build` passes --source-map.
    sourcemap: true,
    // A tab component's stylesheet writes `var(var(--x))`, which isn't CSS. Sass and esbuild's
    // minifier, which the CLI uses, pass it through, and the browser drops the declaration.
    // Vite's default minifier, lightningcss, stops the build on it, so this uses esbuild's.
    cssMinify: 'esbuild',
    rolldownOptions: {output: {keepNames: true}},
  },
  define: {'process.env.NODE_ENV': JSON.stringify(mode === 'production' ? 'production' : 'development')},
  resolve: {preserveSymlinks: true, alias: tsconfigPathsAlias(path.join(here, 'tsconfig.json'))},
  css: {preprocessorOptions: {scss: sass, sass}},
  // OpenProject needs decorator metadata: 248 `@LazyInject()` properties look up their service
  // by the property's `design:type`, and typedjson reads it too. Vite's transform writes it per
  // file, as `typeof X === "undefined" ? Object : X`, which matches what ng build writes as long
  // as a type-only import says so (`import type`; see ../openproject.patch).
  oxc: {decorator: {legacy: true, emitDecoratorMetadata: true}},
  optimizeDeps: {entries: ['src/main.ts']},
  server: {proxy: PROXY},
  preview: {proxy: PROXY},
  plugins: [
    railsDevAssets({
      main: 'src/main.ts',
      styles: ['src/styles.scss', 'node_modules/codemirror/lib/codemirror.css', 'node_modules/flatpickr/dist/flatpickr.min.css', 'src/vendor/ckeditor/ckeditor.css'],
      spot: ['src/spot.scss'],
      blocknote: ['node_modules/@blocknote/mantine/src/style.css'],
    }),
    jqueryLegacyPlugins({root: here}),
    stimulusDynamicControllers(),
    ngDynamicComponentDeclarations(),
    angularAssets('src/assets'),
    lazyComponentDependencies(),
    absoluteComponentStylesheets(),
    ngp({
      typeChecker: 'tsrs',
      tsconfig: 'tsconfig.ngp.json',
      entries: ['src/main.ts'],
      polyfills: ['src/polyfills.ts'],
      fileReplacements:
        mode === 'production' ? [{replace: 'src/environments/environment.ts', with: 'src/environments/environment.prod.ts'}] : [],
      budgets: mode === 'production' ? [{type: 'anyComponentStyle', maximumWarning: '6kB'}] : [],
    }),
  ],
}));
