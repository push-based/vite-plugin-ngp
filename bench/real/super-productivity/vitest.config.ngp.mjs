import * as fs from 'node:fs';
import * as path from 'node:path';
import {fileURLToPath} from 'node:url';
import {defineConfig} from 'vitest/config';
import {playwright} from '@vitest/browser-playwright';
import {ngp} from '@push-based/vite-plugin-ngp';
import {typiaTransform} from './bench-typia.mjs';
import app from './vite.config.ngp.mjs';

// Super Productivity's specs under Vitest with vite-plugin-ngp, for the bench's test-* metrics.
// They run where `npm run test:once` runs them: Jasmine specs in a real Chrome, here through
// Vitest's browser mode on the same system Chrome Karma launches (CHROME_PATH), headless, with
// --no-sandbox as on CI, in the Europe/Berlin time zone the script sets (the pin's env).
//
// What `ng test` takes from angular.json's test target, and where it is here:
// - The app's Vite config (vite.config.ngp.mjs) for the tsconfig paths as aliases, Sass load
//   paths, the stub for marked-katex-extension, decorator metadata off, and angular.json's assets
//   served at the same URLs. Not its ngp() (replaced below) or its service worker (builds only).
// - typia's transform, as ts-patch runs it for the CLI, over tsconfig.spec.json's program, which
//   has the specs: six of them call typia themselves.
// - polyfills (zone.js, zone.js/testing, src/polyfills.ts), main (src/test.ts: fake IndexedDB,
//   zoneless TestBed with errorOnUnknownElements, dialog spies, MockStore cleanup) and styles
//   (src/styles.scss), in bench-vitest-setup.ts, with ../shared/bench-jasmine.mjs for the Jasmine
//   API.
// - Source maps: Vite serves every module with one, as ng test does by default. No coverage on
//   either side.
//
// The plugin's `test` switches, which specs written for JIT need: jitCompat for the
// TestBed.overrideComponent calls, runtimeScopes for spec-declared test hosts, extendedDiagnostics
// as warnings, since JIT never ran them.
//
// polyfills: ['zone.js'] tells the plugin the app runs on zone.js, so it rewrites async/await into
// generators as the CLI does for ng test. Without it fakeAsync can't flush a native await, and
// specs that tick() past one fail under Vitest only. The plugin also loads zone.js ahead of the
// setup file and runs Vitest's own test functions in the ProxyZone; the setup file below loads
// zone.js again, to no effect, and its Jasmine shim keeps running the bodies it takes there itself.
const here = path.dirname(fileURLToPath(import.meta.url));

const CHROMES = ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium'];
const chrome = process.env.CHROME_PATH ?? CHROMES.find((p) => fs.existsSync(p));

const listed = (file) =>
  fs
    .readFileSync(path.join(here, file), 'utf8')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'));
const typiaInternals = () =>
  fs
    .readdirSync(path.join(here, 'node_modules/typia/lib/internal'))
    .filter((f) => /^_.*\.mjs$/.test(f))
    .map((f) => `typia/lib/internal/${f.slice(0, -'.mjs'.length)}`);

export default defineConfig(async (env) => {
  const base = typeof app === 'function' ? await app({...env, mode: 'test'}) : app;
  const keep = base.plugins.flat(Infinity).filter((p) => p && !/^vite-plugin-ngp|^bench:(typia|angular-service-worker)$/.test(p.name));
  return {
    ...base,
    build: undefined,
    cacheDir: 'node_modules/.vite-ngp-test',
    // Vite's scan of the spec files misses dependencies only compiled code imports: typia's
    // transform writes imports of typia/lib/internal/_*, and compiled templates import the entry
    // points their directives come from (@angular/cdk/bidi, say). Found mid-run, each makes Vite
    // re-optimize and reload the browser, which Vitest's run doesn't survive. So every typia
    // internal is pre-bundled up front, with bench-optimize-deps.txt: what Vite had optimized
    // after a complete run of every spec file.
    optimizeDeps: {...base.optimizeDeps, include: [...(base.optimizeDeps?.include ?? []), ...typiaInternals(), ...listed('bench-optimize-deps.txt')]},
    plugins: [
      typiaTransform({root: here, tsconfig: 'src/tsconfig.spec.json'}),
      ...keep,
      ngp({
        tsconfig: 'src/tsconfig.spec.json',
        polyfills: ['zone.js'],
        test: {jitCompat: true, runtimeScopes: true, extendedDiagnostics: 'warning'},
      }),
    ],
    test: {
      globals: true,
      include: ['src/**/*.spec.ts'],
      setupFiles: ['bench-vitest-setup.ts'],
      api: {port: 5511, strictPort: true},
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
