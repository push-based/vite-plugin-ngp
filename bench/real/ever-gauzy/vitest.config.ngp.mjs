import * as fs from 'node:fs';
import * as path from 'node:path';
import {fileURLToPath} from 'node:url';
import {defineConfig} from 'vitest/config';
import {ngp} from '@push-based/vite-plugin-ngp';
import {JEST_SETUP, jestCompat} from './bench-jest-compat.mjs';
import viteConfig from './vite.config.ngp.mjs';

// Ever Gauzy's Jest specs under Vitest with vite-plugin-ngp, for the bench's test-* metrics: the
// web app apps/gauzy and the Angular workspace projects it compiles (PROJECTS below). Under Nx each
// is a Jest project of its own (@nx/jest, jest-preset-angular, jsdom); here they're one Vitest
// project, and each spec still gets its own project's setup:
//
// - resolve, oxc and css come from vite.config.ngp.mjs: tsconfig paths as aliases, one copy of
//   Angular and rxjs, legacy decorators. Jest's jest.resolver.js does the one-Angular part there.
// - setupFiles: the bench's `jest` global, then bench-jest-projects.mjs, which imports the
//   setupFilesAfterEnv of the spec's own jest.config.ts. Their setupZoneTestEnv import is aliased to
//   an ES module copy (../shared/bench-jest-zone.mjs) that loads Zone.js and zone.js/testing, as
//   jest-preset-angular does, so fakeAsync works.
// - jest.preset.js's setupFiles entry, jest.interop.js, gives moment and randomcolor a `default`
//   and `__esModule`, so default and namespace imports both call the function. Vite's interop does
//   the default import already; interopCallableNamespaces() below does the namespace one, for dayjs
//   and its plugins too, which ts-jest's CommonJS output calls the same way.
// - polyfills: ['zone.js'], as the app's polyfills.ts loads it. The plugin then lowers async
//   functions to generators, as it does for the app and as jest-preset-angular's downlevelling does,
//   so code after an `await` stays in the test's ProxyZone and fakeAsync finds it.
// - @tiptap/html resolves to its browser build. Jest takes the `require` build; Node's `import`
//   condition picks the server build, which needs happy-dom.
// - ngp's test switches for specs written for JIT: jitCompat (TestBed overrides of components that
//   import NgModules), runtimeScopes (the NgModule-declared components and test hosts most specs
//   declare), extendedDiagnostics as warnings.
// - server.deps.inline lists every Angular library in the root's and the workspaces' node_modules.
//   The plugin inlines the Angular libraries the root package.json names and their Angular
//   dependencies, so Vite links them and they share one @angular/core. Ever Gauzy's workspace
//   packages name their own (ui-core: ngx-daterangepicker-material, the plugins: @ngneat/
//   until-destroy, ...), and Yarn's nohoist leaves copies under each workspace. Without this, Node
//   loads those unlinked, with a second Angular.
// - dangerouslyIgnoreUnhandledErrors: 9 spec files leave work behind that throws after their tests
//   (a component's subscription or timer reading a field the test never set), 26 errors in all.
//   Jest reports none of them, and every test in those files passes on both sides; Vitest reports
//   them and would exit 1. With the option it still reports them, and a failing test still fails
//   the run. paperless-ngx's config says the same.
// - Jest's maxWorkers: '50%' from jest.preset.js is the app's own setting; Vitest keeps its default.

const here = path.dirname(fileURLToPath(import.meta.url));

/** apps/gauzy and the Angular projects its sources import, transitively, through @gauzy/* paths. */
export const PROJECTS = [
  'apps/gauzy',
  'packages/desktop-ui-lib',
  'packages/plugin-ui',
  'packages/plugins/ai-chat-react-ui',
  'packages/plugins/auth-zitadel-ui',
  'packages/plugins/chat-ui',
  'packages/plugins/dashboard-time-track-angular-ui',
  'packages/plugins/dashboard-time-track-react-ui',
  'packages/plugins/docs-ui',
  'packages/plugins/ever-connect-ui',
  'packages/plugins/ever-stats-ui',
  'packages/plugins/inbox-ui',
  'packages/plugins/integration-ai-ui',
  'packages/plugins/integration-asana-ui',
  'packages/plugins/integration-ever-async-ui',
  'packages/plugins/integration-ever-works-ui',
  'packages/plugins/integration-github-ui',
  'packages/plugins/integration-hubstaff-ui',
  'packages/plugins/integration-jira-ui',
  'packages/plugins/integration-linear-ui',
  'packages/plugins/integration-trello-ui',
  'packages/plugins/integration-upwork-ui',
  'packages/plugins/job-employee-ui',
  'packages/plugins/job-matching-ui',
  'packages/plugins/job-proposal-ui',
  'packages/plugins/job-search-ui',
  'packages/plugins/jobs-ui',
  'packages/plugins/legal-ui',
  'packages/plugins/onboarding-ui',
  'packages/plugins/public-layout-ui',
  'packages/plugins/task-automations-ui',
  'packages/plugins/task-views-ui',
  'packages/plugins/videos-ui',
  'packages/ui-auth',
  'packages/ui-core',
];

/** `import * as moment from 'moment'` then `moment()`: the namespace's default, as jest.interop.js makes it. */
function interopCallableNamespaces() {
  const NAMESPACE = /import\s+\*\s+as\s+(\w+)\s+from\s+(['"])(moment|moment-timezone|randomcolor|dayjs|dayjs\/plugin\/[\w-]+)\2;?/g;
  return {
    name: 'bench:interop-callable-namespaces',
    enforce: 'pre',
    transform(code, id) {
      if (id.includes('/node_modules/') || !/\.tsx?$/.test(id) || !NAMESPACE.test(code)) return;
      NAMESPACE.lastIndex = 0;
      return {code: code.replace(NAMESPACE, 'import $1 from $2$3$2;'), map: null};
    },
  };
}

/** Packages in the root's and every workspace's node_modules that depend on @angular/core. */
function angularLibraries() {
  const dirs = [here, ...PROJECTS.map((p) => path.join(here, p))].map((d) => path.join(d, 'node_modules')).filter((d) => fs.existsSync(d));
  const names = new Set();
  for (const nm of dirs) {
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
  }
  const escape = (s) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
  return [...names].sort().map((n) => new RegExp(`[\\\\/]node_modules[\\\\/]${n.split('/').map(escape).join('[\\\\/]')}[\\\\/]`));
}

export default defineConfig(() => {
  const base = viteConfig({mode: 'test', command: 'serve'});
  return {
    cacheDir: 'apps/gauzy/node_modules/.vite-ngp-test',
    resolve: {
      ...base.resolve,
      alias: [
        {find: /^jest-preset-angular\/setup-env\/zone$/, replacement: path.join(here, 'bench-jest-zone.mjs')},
        {find: /^jest-preset-angular\/setup-env\/zoneless$/, replacement: path.join(here, 'bench-jest-zoneless.mjs')},
        {find: /^@tiptap\/html$/, replacement: path.join(here, 'node_modules/@tiptap/html/dist/index.js')},
        ...base.resolve.alias,
      ],
    },
    oxc: base.oxc,
    css: base.css,
    plugins: [
      interopCallableNamespaces(),
      ngp({
        tsconfig: 'tsconfig.ngp.spec.json',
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
      // Vitest's default pool, named because the plugin would pick `vmThreads` otherwise: a fresh
      // jsdom for every spec file, as Jest gives each. BENCH_VITEST_POOL (the bench-real workflow's
      // vitest_pool input) can set a vm pool, which shares one jsdom across a worker's files: faster,
      // less isolated, for the Benchmarks page's note on it.
      pool: process.env['BENCH_VITEST_POOL'] || 'forks',
      include: PROJECTS.map((p) => `${p}/**/*.spec.ts`),
      exclude: ['**/node_modules/**'],
      setupFiles: [JEST_SETUP, 'bench-jest-projects.mjs'],
      dangerouslyIgnoreUnhandledErrors: true,
      server: {deps: {inline: angularLibraries()}},
    },
  };
});
