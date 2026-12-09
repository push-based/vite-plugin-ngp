import * as fs from 'node:fs';
import * as path from 'node:path';
import {fileURLToPath} from 'node:url';
import {mergeConfig} from 'vite';
import {playwright} from '@vitest/browser-playwright';
import {ngp} from '@push-based/vite-plugin-ngp';
import base from './vitest-base.config.ts';
import {jqueryLegacyPlugins, lazyComponentDependencies, ngDynamicComponentDeclarations, stimulusDynamicControllers} from './bench-openproject-plugins.mjs';

// OpenProject's specs under Vitest with vite-plugin-ngp, set up the way the plugin's testing docs
// say (site/content/testing.md, "Setup: browser mode"), and matched to what `ng test`
// (@angular-builders/custom-esbuild:unit-test, which is @angular/build's unit-test builder with
// the app's esbuild plugins) hands Vitest, so the two runs differ in the compiler and the
// builder, not in the test environment:
//
// - Vitest's browser mode in Chromium through Playwright, headless, in the installed Google Chrome
//   (CHROME_PATH on CI), as bench-ng-test.mjs points the CLI's run at it.
// - The app's own runner config, vitest-base.config.ts, merged in: isolate: true, its console
//   filter, and its plugin that drops the `node` resolve condition in the browser. On top of it
//   the builder's defaults: globals on, setup files in order.
// - Setup files in the builder's order: src/polyfills.ts (the build's polyfills), the builder's
//   TestBed init with src/test-providers.ts (bench-test-init.ngp.ts), then the app's
//   src/test-browser-polyfills.ts and src/test-setup.ts.
// - The build options the builder takes from `OpenProject:build`. That target names no
//   configuration, so its defaultConfiguration, production, applies: environment.ts is replaced
//   by environment.prod.ts, as below. Production's `define` of process.env.NODE_ENV isn't
//   carried over: the builder applies it to the app's bundle only, where nothing reads it, and
//   leaves packages to Vitest's optimizer. A Vite `define` would reach packages too, and React
//   and tiny-invariant would load their production builds, which the specs don't expect. The
//   builder turns optimization off; Vitest never minifies.
// - The page each spec file runs in links the global stylesheets, as the builder's does
//   (globalStyles() below).
// - The rest as in vite.config.ngp.mjs: tsconfig paths as aliases, preserveSymlinks (the Rails
//   modules' frontends are symlinked into src/), Sass load paths, decorator metadata, and the
//   Vite side of esbuild/plugins.ts. lazyComponentDependencies() works around the import cycles
//   the plugin's dev output adds; browser mode serves the specs as the dev server serves the app.
// - The analyzer reads tsconfig.spec.ngp.json: tsconfig.spec.json plus what tsconfig.ngp.json adds
//   to tsconfig.app.json for the dev server (preserveSymlinks, the ng-dynamic-component path).
// - The plugin's `test` switches for specs written for JIT, which the builder's bundles, with the
//   JIT compiler loaded, allow: jitCompat, because 24 spec files use TestBed's overrides, and
//   runtimeScopes, because 73 declare components in configureTestingModule.
// - Vitest's own default parallelism, as under the builder. Coverage is off on both sides:
//   angular.json and vitest-base.config.ts leave it off.
//
// Vitest is the app's own 5.1.1, on Vite 8, which both sides run.

const here = path.dirname(fileURLToPath(import.meta.url));
const chrome =
  process.env.CHROME_PATH ??
  (process.platform === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : '/usr/bin/google-chrome');

/** tsconfig `paths` as Vite aliases, as vite.config.ngp.mjs has them. */
function tsconfigPathsAlias(tsconfigFile) {
  const {compilerOptions} = JSON.parse(fs.readFileSync(tsconfigFile, 'utf8'));
  const dir = path.dirname(path.resolve(tsconfigFile));
  return Object.entries(compilerOptions.paths).map(([from, [to]]) => {
    const target = path.resolve(dir, to);
    return from.endsWith('/*')
      ? {find: new RegExp(`^${from.slice(0, -2).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/(.*)$`), replacement: `${target.slice(0, -2)}/$1`}
      : {find: from, replacement: target};
  });
}

/**
 * The builder's `angular:html-index` plugin: the page each spec file runs in links the build's
 * global `styles` bundle (styles.css; the `spot` and `blocknote` bundles have their own names
 * and aren't linked). Here each of that bundle's files is linked, and Vite compiles it.
 */
function globalStyles(files) {
  return {
    name: 'bench:global-styles',
    transformIndexHtml: () => files.map((f) => ({tag: 'link', attrs: {rel: 'stylesheet', href: `/${f}`}, injectTo: 'head'})),
  };
}

/**
 * Works around a vite-plugin-ngp bug. With `test.jitCompat` the plugin compiles specs for HMR and
 * then blanks each component's HMR initializer, but only at the top level of a module. A host
 * component declared inside a spec's `describe` keeps its initializer, which imports
 * `./@ng/component?c=...` from the spec's URL when the module runs. Nothing serves that under
 * Vitest, so every such component leaves an unhandled rejection, and Vitest fails the run on
 * them although every test passed. This drops the initializer's first call, the one that runs at
 * once; the listener for `angular:component-update` stays, and nothing sends that in a run.
 */
function nestedHmrInitializers() {
  return {
    name: 'bench:nested-hmr-initializers',
    enforce: 'post',
    transform(code, id) {
      if (!/\.spec\.ts$/.test(id.split('?')[0]) || !code.includes('_HmrLoad(Date.now())')) return null;
      return {code: code.replace(/\b[\w$]+_HmrLoad\(Date\.now\(\)\)/g, 'void 0'), map: null};
    },
  };
}

const sass = {loadPaths: [path.join(here, 'src/assets/sass')], silenceDeprecations: ['color-functions', 'global-builtin', 'import'], quietDeps: true};

export default mergeConfig(base, {
  cacheDir: 'node_modules/.vite-ngp-test',
  // The builder's resolve settings for its Vitest project. mainFields matters: Vite's default
  // list has jsnext:main, which sends `moment` to its ESM build while moment/locale/* require the
  // UMD one, so the locales register on a second moment and the German week rules never apply.
  resolve: {mainFields: ['es2020', 'module', 'main'], conditions: ['es2015', 'es2020', 'module', 'browser'], preserveSymlinks: true, alias: tsconfigPathsAlias(path.join(here, 'tsconfig.json'))},
  css: {preprocessorOptions: {scss: sass, sass}},
  oxc: {decorator: {legacy: true, emitDecoratorMetadata: true}},
  // Vitest scans the spec and setup files for dependencies to pre-bundle. A run also loads modules
  // that no spec's source imports, and their dependencies (hammerjs, mime, @angular/elements and
  // eight more) then turn up mid-run: Vite re-bundles, reloads the page, and the files in flight
  // fail. The builder doesn't discover at all; it lists every package its bundles import. Scanning
  // from main.ts and the NgModules as well, as tsconfig.spec.json includes them, finds them first.
  optimizeDeps: {entries: ['src/main.ts', 'src/app/**/*.module.ts']},
  plugins: [
    jqueryLegacyPlugins({root: here}),
    stimulusDynamicControllers(),
    ngDynamicComponentDeclarations(),
    lazyComponentDependencies(),
    nestedHmrInitializers(),
    globalStyles(['src/styles.scss', 'node_modules/codemirror/lib/codemirror.css', 'node_modules/flatpickr/dist/flatpickr.min.css', 'src/vendor/ckeditor/ckeditor.css']),
    ngp({
      tsconfig: 'tsconfig.spec.ngp.json',
      fileReplacements: [{replace: 'src/environments/environment.ts', with: 'src/environments/environment.prod.ts'}],
      test: {jitCompat: true, runtimeScopes: true},
    }),
  ],
  test: {
    globals: true,
    sequence: {setupFiles: 'list'},
    setupFiles: ['src/polyfills.ts', 'bench-test-init.ngp.ts', 'src/test-browser-polyfills.ts', 'src/test-setup.ts'],
    include: ['src/**/*.spec.ts'],
    // angular.json's `reporters` for ng test.
    reporters: ['dot'],
    browser: {
      enabled: true,
      headless: true,
      provider: playwright({launchOptions: {executablePath: chrome}, contextOptions: {colorScheme: null}}),
      instances: [{browser: 'chromium'}],
    },
  },
});
