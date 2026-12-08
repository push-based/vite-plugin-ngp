import * as fs from 'node:fs';
import * as path from 'node:path';
import {fileURLToPath} from 'node:url';
import {ngp} from '@push-based/vite-plugin-ngp';

// Squidex's specs under Vitest with vite-plugin-ngp, set up the way the plugin's testing docs say
// (site/content/testing.md, "Setup: jsdom"), and matched to what `ng test` (@angular/build's
// unit-test builder, on vitest.config.js) hands Vitest, so the two runs differ in the compiler and
// the builder, not in the test environment:
//
// - jsdom, which the builder picks because it's installed and happy-dom isn't.
// - globals: true and isolate: false, the builder's defaults; vitest.config.js changes neither.
//   Spec files share a module registry per worker, as under `ng test`.
// - Setup files in the builder's order: its polyfills (zone.js, zone.js/testing) and TestBed
//   init, then the app's src/test-setup.ts. bench-test-init.ngp.ts is the builder's TestBed init,
//   written out. The builder's `init-compiler` (the JIT compiler) is left out: ngp compiles AOT.
// - tsconfig.json's "@app*" path becomes the alias the app's vite.config.ngp.mjs has too. Under
//   Vitest the plugin reads tsconfig.spec.json, as the builder does.
// - Vitest's own default parallelism, as under the builder. Coverage is off on both sides:
//   angular.json and vitest.config.js leave it off.
//
// Vitest is 5.0.4 from the bench's node_modules, not the app's own 4.0.18: that one runs on Vite 7,
// and the plugin needs Vite 8. `vitest` in the setup files resolves from the app, so it's aliased to
// the Vitest that is running, or the specs would talk to a second copy of the runner.

const here = path.dirname(fileURLToPath(import.meta.url));
const vitestDir = path.dirname(fs.realpathSync(process.argv[1]));

export default {
  cacheDir: 'node_modules/.vite-ngp-test',
  css: {
    preprocessorOptions: {
      scss: {
        loadPaths: [path.join(here, 'src/app/theme')],
        silenceDeprecations: ['color-functions', 'global-builtin', 'import', 'if-function'],
        quietDeps: true,
      },
    },
  },
  resolve: {
    alias: [
      {find: /^@app/, replacement: path.join(here, 'src/app')},
      {find: /^vitest$/, replacement: path.join(vitestDir, 'dist/index.js')},
    ],
  },
  plugins: [ngp()],
  test: {
    environment: 'jsdom',
    globals: true,
    isolate: false,
    sequence: {setupFiles: 'list'},
    setupFiles: ['bench-test-init.ngp.ts', 'src/test-setup.ts'],
    include: ['src/**/*.spec.ts'],
    passWithNoTests: true,
  },
};
