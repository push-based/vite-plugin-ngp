import * as path from 'node:path';
import {fileURLToPath} from 'node:url';
import {defineConfig} from 'vitest/config';
import {ngp} from '@push-based/vite-plugin-ngp';
import {JEST_SETUP, jestCompat} from './bench-jest-compat.mjs';
import viteConfig from './vite.config.ngp.mjs';

// Ghostfolio's Jest specs under Vitest with vite-plugin-ngp, for the bench's test-* metrics: the
// client app and the two libraries it compiles, libs/ui and libs/common. Under Nx each is a Jest
// project of its own (@nx/jest; jest-preset-angular for client and ui, ts-jest for common; jsdom
// from Nx's preset); here they're one Vitest project, and each spec still gets its own project's
// setup:
//
// - resolve and oxc come from vite.config.ngp.mjs: tsconfig.base.json's paths as aliases, legacy
//   decorators.
// - setupFiles: the bench's `jest` global, then bench-jest-projects.mjs, which imports the
//   setupFilesAfterEnv of the spec's own jest.config.ts. Their setupZoneTestEnv import is aliased to
//   an ES module copy (../shared/bench-jest-zone.mjs).
// - the plugin reads libs/ui's tsconfig.spec.json, which libs/common's matches in what the compiler
//   needs (decorators, paths).
// - polyfills: ['zone.js'], as the client's polyfills.ts loads it: the plugin then lowers async
//   functions to generators, so code after an `await` stays in the test's zone, as under
//   jest-preset-angular.
// - Vitest's default parallelism; Jest and Nx keep theirs.

const here = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig(() => {
  const base = viteConfig({mode: 'test', command: 'serve'});
  return {
    cacheDir: 'node_modules/.vite-ngp-test',
    resolve: {
      alias: [
        {find: /^jest-preset-angular\/setup-env\/zone$/, replacement: path.join(here, 'bench-jest-zone.mjs')},
        ...base.resolve.alias,
      ],
    },
    oxc: base.oxc,
    css: base.css,
    plugins: [ngp({tsconfig: 'libs/ui/tsconfig.spec.json', polyfills: ['zone.js']}), jestCompat()],
    test: {
      globals: true,
      environment: 'jsdom',
      // Vitest's default pool, named because the plugin would pick `vmThreads` otherwise: a fresh
      // jsdom for every spec file, as Jest gives each. BENCH_VITEST_POOL (the bench-real workflow's
      // vitest_pool input) can set a vm pool, which shares one jsdom across a worker's files: faster,
      // less isolated, for the Benchmarks page's note on it.
      pool: process.env['BENCH_VITEST_POOL'] || 'forks',
      include: ['apps/client/**/*.spec.ts', 'libs/ui/**/*.spec.ts', 'libs/common/**/*.spec.ts'],
      exclude: ['**/node_modules/**'],
      setupFiles: [JEST_SETUP, 'bench-jest-projects.mjs'],
    },
  };
});
