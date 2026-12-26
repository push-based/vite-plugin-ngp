import {spawn} from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {fileURLToPath} from 'node:url';
import {defineConfig} from 'vitest/config';
import {playwright} from '@vitest/browser-playwright';
import {ngp} from '@push-based/vite-plugin-ngp';
import app from './vite.config.ngp.mjs';

// DSpace's specs under Vitest with vite-plugin-ngp, for the bench's test-* metrics. They run where
// `npm test` runs them: Jasmine specs in a real Chrome, here through Vitest's browser mode on the
// same system Chrome Karma launches (CHROME_PATH), headless, with --no-sandbox as on CI.
//
// What `ng test --configuration test` takes from angular.json and webpack/webpack.test.ts, and
// where it is here:
// - The app's Vite config (vite.config.ngp.mjs) for what DSpace's webpack config adds, which the
//   test build shares (webpack.test.ts is webpack.common.ts): the tsconfig paths as aliases, the
//   Sass prelude, process.env.languageHashes and themeLanguages, the themed-component imports,
//   and src/assets served at /assets/. Not its ngp() (replaced below), its compression (builds
//   only), or its scripts plugin, which also writes src/assets/config.json for the dev server: the
//   test build runs only the decorator registries, so that's what runs here, once per run.
// - polyfills (src/polyfills.ts: core-js, zone.js, reflect-metadata, $localize) and main
//   (src/test.ts: TestBed on BrowserDynamicTestingModule, MockStore and NgbModal resets), in
//   bench-vitest-setup.ts, with ../shared/bench-jasmine.mjs between the two for the Jasmine API.
// - tsconfig.spec.json, which the plugin reads first under Vitest anyway; the `test`
//   configuration's fileReplacements (environment.test.ts).
// - Source maps: Vite serves every module with one, as `npm test`'s --source-map=true does for
//   Karma. No coverage on either side: `npm test` doesn't ask for it.
//
// The plugin's `test` switches, which specs written for JIT need: jitCompat for the
// TestBed.overrideComponent calls (314 files override something), runtimeScopes for spec-declared
// test hosts, extendedDiagnostics as warnings, since JIT never ran them.
//
// polyfills: ['zone.js'] tells the plugin the app runs on zone.js, so it rewrites async/await into
// generators as the CLI does for ng test. Without it fakeAsync can't flush a native await, and
// specs that tick() past one fail under Vitest only. The plugin also loads zone.js ahead of the
// setup file and runs Vitest's own test functions in the ProxyZone; the setup file below loads
// zone.js again, to no effect, and its Jasmine shim keeps running the bodies it takes there itself.
const here = path.dirname(fileURLToPath(import.meta.url));

const CHROMES = ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium'];
const chrome = process.env.CHROME_PATH ?? CHROMES.find((p) => fs.existsSync(p));

/** webpack.common.ts's GenerateDecoratorRegistriesPlugin: the registries, before the first compile. */
function decoratorRegistries() {
  return {
    name: 'dspace:registries',
    config: () =>
      new Promise((resolve, reject) => {
        const tsNode = path.join(here, 'node_modules/ts-node/dist/bin.js');
        const child = spawn(process.execPath, [tsNode, '-r', 'tsconfig-paths/register', '--project', 'tsconfig.ts-node.json', '-e', "require('./scripts/generate-decorator-registries.ts')"], {cwd: here, stdio: 'ignore'});
        child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`generate-decorator-registries.ts exited ${code}`))));
      }),
  };
}

export default defineConfig(async (env) => {
  const base = typeof app === 'function' ? await app({...env, mode: 'test'}) : app;
  const keep = base.plugins.flat(Infinity).filter((p) => p && !/^vite-plugin-ngp|^dspace:(scripts|compression)$/.test(p.name));
  return {
    ...base,
    build: undefined,
    cacheDir: 'node_modules/.vite-ngp-test',
    // Dependencies only compiled code imports, which Vite's scan of the spec files can't see. Found
    // mid-run, they make Vite re-optimize and reload the browser, which Vitest can't recover from.
    optimizeDeps: {...base.optimizeDeps, include: [...(base.optimizeDeps?.include ?? []), '@ngrx/store-devtools', 'altcha', 'core-js/es/reflect']},
    plugins: [
      decoratorRegistries(),
      ...keep,
      ngp({
        tsconfig: 'tsconfig.spec.json',
        polyfills: ['zone.js'],
        fileReplacements: [{replace: 'src/environments/environment.ts', with: 'src/environments/environment.test.ts'}],
        test: {jitCompat: true, runtimeScopes: true, extendedDiagnostics: 'warning'},
      }),
    ],
    test: {
      globals: true,
      include: ['src/**/*.spec.ts'],
      setupFiles: ['bench-vitest-setup.ts'],
      api: {port: 5510, strictPort: true},
      browser: {
        enabled: true,
        headless: true,
        provider: playwright({launchOptions: {executablePath: chrome, args: ['--no-sandbox']}}),
        instances: [{browser: 'chromium'}],
        screenshotFailures: false,
      },
    },
  };
});
