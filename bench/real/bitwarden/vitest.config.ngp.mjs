import * as fs from 'node:fs';
import * as path from 'node:path';
import {fileURLToPath} from 'node:url';
import {defineConfig} from 'vitest/config';
import {ngp} from '@push-based/vite-plugin-ngp';
import {JEST_SETUP, jestCompat} from './bench-jest-compat.mjs';

// Bitwarden's Jest specs under Vitest with vite-plugin-ngp, for the bench's test-* metrics: the web
// vault apps/web and the libraries it imports whose Jest environment is jsdom (PROJECTS below). In
// Jest each is a project of its own (the root jest.config.js lists them); here they're one Vitest
// project, and each spec still gets its own project's setup:
//
// - setupFiles: the bench's `jest` global, then bench-bitwarden-jest-setup.mjs, which imports the
//   setupFiles and setupFilesAfterEnv of the spec's own jest.config.js. Their setupZoneTestEnv
//   import (through @bitwarden/ui-common/setup-jest) is aliased to an ES module copy
//   (bench-jest-zone.mjs, from real/shared) that loads Zone.js and zone.js/testing, as
//   jest-preset-angular does, so fakeAsync works.
// - resolve: tsconfig.base.json's paths, as each jest.config.js maps them with
//   pathsToModuleNameMapper, and the one module apps/web's config replaces: the SDK client factory,
//   with libs/common/spec's, which throws instead of loading the WebAssembly SDK.
// - polyfills: ['zone.js'], so the plugin lowers async functions to generators, as
//   jest-preset-angular's downlevelling (target ES2016 in tsconfig.base.json) does: code after an
//   `await` stays in the test's ProxyZone, and fakeAsync finds it.
// - oxc: legacy decorators without decorator metadata, as in vite.config.ngp.mjs; the specs'
//   tsconfig.spec.json turns emitDecoratorMetadata off too.
// - ngp's test switches for specs written for JIT: jitCompat (TestBed overrides of components that
//   import NgModules), runtimeScopes (NgModule-declared components and test hosts), extended
//   diagnostics as warnings.
// - @jest/globals: libs/common/spec's helpers (mock-deep.ts and the specs that use it) import
//   `jest` from it. jestCompat() maps that import to Vitest's globals, but its resolveId runs after
//   Vite's own resolver has found the real package, which throws outside Jest; jestGlobalsFirst()
//   maps it before. bench-bitwarden-jest-setup.mjs covers the packages Node loads itself.
// - dangerouslyIgnoreUnhandledErrors: some spec files leave work behind that throws after their
//   tests. Jest doesn't report those; Vitest reports them and would exit 1. With the option it still
//   reports them, and a failing test still fails the run. paperless-ngx's config says the same.
// - Coverage is off, as bench-jest.mjs turns it off for Jest.

const here = path.dirname(fileURLToPath(import.meta.url));

/** apps/web and the libraries it imports, transitively, whose jest.config.js runs specs on jsdom. */
export const PROJECTS = [
  'apps/web',
  'libs/admin-console',
  'libs/angular',
  'libs/auth',
  'libs/auto-confirm',
  'libs/automation-driver',
  'libs/common',
  'libs/components',
  'libs/importer',
  'libs/key-management',
  'libs/key-management-ui',
  'libs/legacy-crypto',
  'libs/logging-angular',
  'libs/platform',
  'libs/pricing',
  'libs/subscription',
  'libs/tools/export-vault-core',
  'libs/tools/export-vault-ui',
  'libs/tools/generator/components',
  'libs/tools/generator/core',
  'libs/tools/generator/extensions/history',
  'libs/tools/generator/extensions/legacy',
  'libs/tools/generator/extensions/navigation',
  'libs/tools/send/send-ui',
  'libs/tools/share',
  'libs/vault',
];

/** `import ... from '@jest/globals'` in the app's own files, to jestCompat()'s virtual module, ahead of Vite's resolver. */
function jestGlobalsFirst() {
  return {
    name: 'bench:jest-globals-first',
    enforce: 'pre',
    resolveId(id) {
      if (id === '@jest/globals') return '\0bench:jest-globals';
    },
  };
}

/** Packages in node_modules that depend on @angular/core, so Vite links them and they share one Angular. */
function angularLibraries() {
  const nm = path.join(here, 'node_modules');
  const names = new Set();
  for (const entry of fs.readdirSync(nm)) {
    if (entry.startsWith('.') || entry === '@angular') continue;
    const pkgs = entry.startsWith('@') ? fs.readdirSync(path.join(nm, entry)).map((n) => `${entry}/${n}`) : [entry];
    for (const name of pkgs) {
      try {
        const pkg = JSON.parse(fs.readFileSync(path.join(nm, name, 'package.json'), 'utf8'));
        if ('@angular/core' in {...pkg.dependencies, ...pkg.peerDependencies}) names.add(name);
      } catch {}
    }
  }
  const escape = (s) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
  return [...names].sort().map((n) => new RegExp(`[\\\\/]node_modules[\\\\/]${n.split('/').map(escape).join('[\\\\/]')}[\\\\/]`));
}

export default defineConfig({
  cacheDir: 'node_modules/.vite-ngp-test',
  resolve: {
    tsconfigPaths: true,
    alias: [
      {find: /^jest-preset-angular\/setup-env\/zone$/, replacement: path.join(here, 'bench-jest-zone.mjs')},
      {find: /^jest-preset-angular\/setup-env\/zoneless$/, replacement: path.join(here, 'bench-jest-zoneless.mjs')},
      {
        find: /^@bitwarden\/common\/platform\/services\/sdk\/default-sdk-client-factory$/,
        replacement: path.join(here, 'libs/common/spec/jest-sdk-client-factory.ts'),
      },
    ],
  },
  oxc: {decorator: {legacy: true, emitDecoratorMetadata: false}},
  plugins: [
    jestGlobalsFirst(),
    ngp({
      tsconfig: 'apps/web/tsconfig.spec.json',
      polyfills: ['zone.js'],
      test: {jitCompat: true, runtimeScopes: true, extendedDiagnostics: 'warning'},
    }),
    // After the plugin, so the mock factories it makes async aren't lowered for Zone.js too:
    // Vitest hoists them above the helper the lowering adds.
    jestCompat(),
  ],
  test: {
    globals: true,
    environment: 'jsdom',
    // Jest's model: a worker process keeps one jsdom and gives each spec file a fresh VM context.
    // Vitest's default pool builds a new jsdom for every file, over a third of paperless-ngx's run.
    // Forks, not threads: specs that change process.env.TZ only change the zone in a process.
    pool: 'vmForks',
    include: PROJECTS.map((p) => `${p}/**/*.spec.ts`),
    exclude: ['**/node_modules/**', '**/*.type.spec.ts'],
    setupFiles: [JEST_SETUP, 'bench-bitwarden-jest-setup.mjs'],
    dangerouslyIgnoreUnhandledErrors: true,
    coverage: {enabled: false},
    server: {deps: {inline: angularLibraries()}},
  },
});
