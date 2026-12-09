import * as fs from 'node:fs';
import * as path from 'node:path';
import {fileURLToPath} from 'node:url';
import {defineConfig} from 'vitest/config';
import {ngp} from '@push-based/vite-plugin-ngp';
import {JEST_SETUP, jestCompat} from './bench-jest-compat.mjs';

// paperless-ngx's Jest specs under Vitest with vite-plugin-ngp, for the bench's test-* metrics.
// It mirrors jest.config.js and angular.json's test target (@angular-builders/jest, zoneless):
//
// - environment jsdom, as jest-preset-angular's preset sets.
// - setupFiles: the bench's `jest` global (../shared/bench-jest-setup.mjs), then the app's own
//   setup-jest.ts, unchanged. Its import of jest-preset-angular/setup-env/zoneless is aliased to an
//   ES module copy (bench-jest-zoneless.mjs); `@jest/globals` comes from jestCompat().
// - jest.config.js's moduleNameMapper: `src/...` imports and the two pdf.js mocks. Its root
//   __mocks__/pdfjs-dist.ts serves `jest.mock('pdfjs-dist')` on both sides.
// - stringifyContentPathRegex '\.(html|svg)$': an .svg imported from code is its text, as in
//   vite.config.ngp.mjs.
// - no fileReplacements: ng test doesn't apply the build's, so specs see environment.ts.
// - coverage off on both sides: angular.json's test target sets coverage: true, and the pin runs
//   ng test with --coverage=false.
// - Vitest's default parallelism, as Jest's is its own default; the vmForks pool, below.
// - dangerouslyIgnoreUnhandledErrors: 20 spec files leave a timer behind that throws once it fires,
//   most of them an ng-bootstrap modal whose close transition ends after TestBed has removed it
//   (TypeError on removeChild), the rest rxjs errors from subscribers, which rxjs rethrows in a
//   setTimeout. Jest tears the jsdom environment down as soon as a file's last test ends, so those
//   timers never fire and it reports nothing. Vitest lets them fire, reports each as an unhandled
//   error, and exits 1 although every test passed. With the option it still reports them, and the
//   exit code depends on the tests, as Jest's does. A test that fails still fails the run.
// - server.deps.inline names ngx-ui-tour-core. It works around a plugin bug: the plugin inlines
//   every Angular library the app depends on and their Angular dependencies, but looks the latter
//   up from the library's symlink in node_modules, not its real path. Under pnpm,
//   ngx-ui-tour-ng-bootstrap's own dependency ngx-ui-tour-core sits next to the real path only, so
//   the plugin misses it, Node loads it with a second @angular/core, and every spec that renders
//   the tour fails with NG0203 on UI_TOUR_OPTIONS.

const here = path.dirname(fileURLToPath(import.meta.url));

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

export default defineConfig({
  cacheDir: 'node_modules/.vite-ngp-test',
  resolve: {
    alias: [
      {find: /^src\//, replacement: path.join(here, 'src') + '/'},
      {find: /^pdfjs-dist\/legacy\/build\/pdf\.mjs$/, replacement: path.join(here, 'src/test/mocks/pdfjs-legacy-build-pdf.ts')},
      {find: /^pdfjs-dist\/web\/pdf_viewer\.mjs$/, replacement: path.join(here, 'src/test/mocks/pdfjs-web-pdf_viewer.ts')},
      {find: /^jest-preset-angular\/setup-env\/zoneless$/, replacement: path.join(here, 'bench-jest-zoneless.mjs')},
    ],
  },
  plugins: [svgAsText(), ngp(), jestCompat()],
  test: {
    globals: true,
    environment: 'jsdom',
    // vmForks: one jsdom per worker process, shared by the spec files that worker runs, each in a
    // fresh VM context. Jest builds a jsdom per file but keeps its workers; Vitest's default pool
    // starts a new process per file, which loads Vitest, jsdom and Angular again each time, and on
    // a runner's four cores took longer than Jest. These specs pass with a shared window.
    // BENCH_VITEST_POOL (the bench-real workflow's vitest_pool input) overrides it.
    pool: process.env['BENCH_VITEST_POOL'] || 'vmForks',
    include: ['src/**/*.spec.ts'],
    exclude: ['**/node_modules/**', 'e2e/**', '**/abstract-name-filter-service*', '**/abstract-paperless-service*'],
    setupFiles: [JEST_SETUP, 'setup-jest.ts'],
    dangerouslyIgnoreUnhandledErrors: true,
    server: {deps: {inline: [/[\\/]node_modules[\\/]ngx-ui-tour-core[\\/]/]}},
  },
});
