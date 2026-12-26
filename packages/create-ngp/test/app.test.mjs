// Scaffolds each template, installs it with the plugin packed from this repo, and checks that the
// app builds, passes its spec and serves pages, first as a plain Vite project, then migrated to
// Vite+ when `vp` is on PATH. The rewrite `vp migrate` makes is the one `vp create` makes after a
// template exits, so this is what `vp create @push-based/ngp` produces, minus the download. Under
// Vite+, `app` also runs its spec on jsdom and in Chromium, with the Chromium the playground's
// browser project uses.
//
// Needs the network for the install, and an ngp build: NGP_TOOLCHAIN, or the bundle that
// `node toolchain/bundle.mjs --host-only` puts in the plugin, or the repo's toolchain/out.
import assert from 'node:assert/strict';
import {spawn, spawnSync} from 'node:child_process';
import {createRequire} from 'node:module';
import {existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {after, before, describe, it} from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';

const repo = join(import.meta.dirname, '..', '..', '..');
const pluginDir = join(repo, 'packages', 'vite-plugin-ngp');
const CLI = join(import.meta.dirname, '..', 'index.js');
const work = mkdtempSync(join(tmpdir(), 'create-ngp-apps-'));

const toolchain =
  process.env.NGP_TOOLCHAIN ??
  (existsSync(join(pluginDir, 'ngp')) ? undefined : existsSync(join(repo, 'toolchain', 'out')) ? join(repo, 'toolchain', 'out') : undefined);
const env = {...process.env, ...(toolchain ? {NGP_TOOLCHAIN: toolchain} : {}), CI: 'true'};
const noNgp = !toolchain && !existsSync(join(pluginDir, 'ngp')) && 'no ngp build: run `pnpm toolchain`, or set NGP_TOOLCHAIN';
const hasVp = spawnSync('vp', ['--version'], {encoding: 'utf8'}).status === 0;

/** Runs a command to completion and fails the test with its output if it fails. */
function sh(cwd, command, args) {
  const result = spawnSync(command, args, {cwd, env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024});
  assert.equal(result.status, 0, `${command} ${args.join(' ')} failed in ${cwd}:\n${result.stdout}\n${result.stderr}`);
  return result.stdout;
}

let tarball = '';

/** Scaffolds `template` into `name` and points it at the packed plugin. */
function scaffoldApp(name, template, ...flags) {
  sh(work, process.execPath, [CLI, name, '--no-interactive', '--template', template, ...flags]);
  const dir = join(work, name);
  const pkgPath = join(dir, 'package.json');
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
  pkg.devDependencies['@push-based/vite-plugin-ngp'] = `file:${tarball}`;
  writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n');
  return dir;
}

/** Starts a server, waits until `path` answers, returns the body and stops the server. */
async function fetchFrom(cwd, command, args, port, path, headers = {}) {
  // Its own process group, so stopping it also stops what it started: `vp dev` and `pnpm exec`
  // run Vite in a child process.
  const child = spawn(command, args, {cwd, env: {...env, PORT: String(port)}, stdio: ['ignore', 'pipe', 'pipe'], detached: true});
  let output = '';
  child.stdout.on('data', (d) => (output += d));
  child.stderr.on('data', (d) => (output += d));
  try {
    for (let i = 0; i < 120; i++) {
      try {
        const response = await fetch(`http://localhost:${port}${path}`, {headers});
        if (response.ok) {
          return await response.text();
        }
      } catch {
        // Not listening yet.
      }
      if (child.exitCode !== null) {
        break;
      }
      await delay(250);
    }
    assert.fail(`${command} ${args.join(' ')} never answered ${path}:\n${output}`);
  } finally {
    try {
      process.kill(-(child.pid ?? 0));
    } catch {
      // Already gone.
    }
  }
}

const html = {Accept: 'text/html'};

/** One `ngp-generate` call per schematic, each of which writes one spec. */
const GENERATE = [
  ['c', 'user-card'],
  ['s', 'auth'],
  ['d', 'highlight'],
  ['p', 'truncate'],
  ['g', 'auth'],
  ['interceptor', 'auth'],
  ['r', 'user'],
];

/**
 * Plants a template error, builds, and checks the build fails with TypeScript's message at the
 * template. A plugin that loads the wrong TypeScript throws instead (pnpm 11 and later, under Vite+).
 */
function assertTemplateErrorFailsBuild(dir, command, args) {
  const file = join(dir, 'src', 'app', 'app.html');
  const template = readFileSync(file, 'utf8');
  writeFileSync(file, template.replace('clicks()', 'clickz()'));
  try {
    const result = spawnSync(command, args, {cwd: dir, env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024});
    const output = result.stdout + result.stderr;
    assert.notEqual(result.status, 0, `the build passed with a template error:\n${output}`);
    assert.match(output, /app\.html:\d+:\d+ - error TS2551: Property 'clickz' does not exist on type 'App'/);
  } finally {
    writeFileSync(file, template);
  }
}

describe('scaffolded apps', {skip: noNgp}, () => {
  before(() => {
    // The plugin as npm would ship it, minus the four-engine check its prepack makes.
    sh(pluginDir, 'pnpm', ['pack', '--pack-destination', work, '--config.ignore-scripts=true']);
    tarball = join(work, readdirSync(work).find((f) => f.endsWith('.tgz')) ?? '');
  });

  describe('with Vite', () => {
    it('app: installs, builds, passes its spec, and serves compiled components', async () => {
      const dir = scaffoldApp('vite-app', 'app');
      sh(dir, 'pnpm', ['install']);
      assertTemplateErrorFailsBuild(dir, 'pnpm', ['run', 'build']);
      sh(dir, 'pnpm', ['run', 'build']);
      assert.ok(existsSync(join(dir, 'dist', 'index.html')));
      assert.match(sh(dir, 'pnpm', ['test']), /1 passed/);
      // What ngp-generate writes compiles, type-checks with the template's strict options, and
      // passes its specs: one per schematic.
      for (const args of GENERATE) {
        sh(dir, 'pnpm', ['exec', 'ngp-generate', ...args]);
      }
      sh(dir, 'pnpm', ['run', 'build']);
      assert.match(sh(dir, 'pnpm', ['test']), /8 passed/);
      const app = await fetchFrom(dir, 'pnpm', ['exec', 'vite', '--port', '5281', '--strictPort'], 5281, '/src/app/app.ts');
      assert.match(app, /ɵɵdefineComponent/);
    });

    it('app-ssr: builds and prerenders, passes its spec, and renders pages in dev and from server.ts', async () => {
      const dir = scaffoldApp('vite-ssr', 'app-ssr');
      sh(dir, 'pnpm', ['install']);
      assertTemplateErrorFailsBuild(dir, 'pnpm', ['run', 'build']);
      sh(dir, 'pnpm', ['run', 'build']);
      assert.ok(existsSync(join(dir, 'dist', 'server', 'server.js')));
      assert.match(readFileSync(join(dir, 'dist', 'client', 'index.html'), 'utf8'), /ng-server-context="ssg"/, 'the home page is prerendered');
      assert.match(sh(dir, 'pnpm', ['test']), /1 passed/);
      const dev = await fetchFrom(dir, 'pnpm', ['exec', 'vite', '--port', '5282', '--strictPort'], 5282, '/', html);
      assert.match(dev, /Clicks: 0/);
      const built = await fetchFrom(dir, 'pnpm', ['start'], 5283, '/', html);
      assert.match(built, /Clicks: 0/);
      assert.match(built, /ng-server-context="ssg"/);
    });
  });

  describe('as a monorepo', () => {
    it('app-ssr: builds and prerenders the app with its library, passes every spec, adds a library and an app, and renders pages', async () => {
      const dir = scaffoldApp('mono-ssr', 'app-ssr', '--monorepo');
      sh(dir, 'pnpm', ['install']);
      // The library's template is type-checked with the app that imports it.
      const lib = join(dir, 'libs/ui/src/lib/ui/ui.html');
      const template = readFileSync(lib, 'utf8');
      writeFileSync(lib, '<p>{{ nope() }}</p>\n');
      const failed = spawnSync('pnpm', ['run', 'build'], {cwd: dir, env, encoding: 'utf8'});
      assert.notEqual(failed.status, 0);
      assert.match(failed.stdout + failed.stderr, /ui\.html:1:\d+ - error TS2339: Property 'nope' does not exist on type 'Ui'/);
      writeFileSync(lib, template);

      sh(dir, 'pnpm', ['run', 'build']);
      const page = readFileSync(join(dir, 'apps/web/dist/client/index.html'), 'utf8');
      assert.match(page, /ng-server-context="ssg"/, 'prerendered: the plugin found @angular/ssr in the root package.json');
      assert.match(page, /ui works!/, "the library's component is on the page");
      assert.match(sh(dir, 'pnpm', ['test']), /2 passed/);

      sh(dir, 'pnpm', ['exec', 'ngp-generate', 'library', 'cart']);
      sh(dir, 'pnpm', ['exec', 'ngp-generate', 'service', 'cart-store', '--project', 'libs/cart']);
      assert.match(readFileSync(join(dir, 'libs/cart/src/index.ts'), 'utf8'), /export \* from '\.\/lib\/cart-store';/);
      // A second app, with a lazy route to a new component, builds and joins the test run.
      sh(dir, 'pnpm', ['exec', 'ngp-generate', 'application', 'admin']);
      sh(dir, 'pnpm', ['exec', 'ngp-generate', 'c', 'orders', '--project', 'apps/admin', '--route', 'orders']);
      sh(dir, 'pnpm', ['run', 'build:admin']);
      assert.ok(readdirSync(join(dir, 'apps/admin/dist/assets')).some((f) => f.startsWith('orders-')), 'the route is a lazy chunk');
      assert.match(sh(dir, 'pnpm', ['test']), /6 passed/);

      assert.match(await fetchFrom(dir, 'pnpm', ['run', 'dev', '--port', '5286', '--strictPort'], 5286, '/', html), /ui works!/);
      assert.match(await fetchFrom(dir, 'pnpm', ['start'], 5287, '/', html), /ui works!/);
    });

    it('app: migrates to Vite+, then passes vp check, vp build and vp test, and serves the library', {skip: !hasVp && '`vp` is not on PATH'}, async () => {
      const dir = scaffoldApp('vp-mono', 'app', '--monorepo');
      sh(dir, 'git', ['init', '-q']);
      sh(dir, 'vp', ['migrate', '--no-interactive', '--no-agent', '--no-editor']);
      const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
      assert.equal(pkg.scripts.dev, 'vp dev apps/web');
      assert.equal(pkg.scripts.build, 'vp build apps/web');
      sh(dir, 'vp', ['check', '--fix']);
      sh(dir, 'vp', ['check']);
      sh(dir, 'vp', ['run', 'build']);
      assert.ok(existsSync(join(dir, 'apps/web/dist/index.html')));
      assert.match(sh(dir, 'vp', ['test', 'run']), /2 passed/);
      const ui = await fetchFrom(dir, 'vp', ['dev', 'apps/web', '--port', '5288', '--strictPort'], 5288, `/@fs${join(realpathSync(dir), 'libs/ui/src/lib/ui/ui.ts')}`);
      assert.match(ui, /ɵɵdefineComponent/);
    });
  });

  describe('with Vite+, after vp migrate', {skip: !hasVp && '`vp` is not on PATH'}, () => {
    /** The `app` template, migrated, for the next test to add to. */
    let vpApp = '';

    for (const [template, port] of [
      ['app', 5284],
      ['app-ssr', 5285],
    ]) {
      it(`${template}: migrates, then passes vp check, vp build and vp test, and reports a template error`, async () => {
        const dir = scaffoldApp(`vp-${template}`, template);
        sh(dir, 'git', ['init', '-q']);
        sh(dir, 'vp', ['migrate', '--no-interactive', '--no-agent', '--no-editor']);
        const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
        assert.equal(pkg.scripts.build, 'vp build');
        assert.match(readFileSync(join(dir, 'pnpm-workspace.yaml'), 'utf8'), /vite: npm:@voidzero-dev\/vite-plus-core@/);
        if (template === 'app') {
          // Generated code passes Oxlint; Oxfmt then rewrites its quotes, as it does the template's.
          for (const args of GENERATE) {
            sh(dir, 'vpx', ['ngp-generate', ...args]);
          }
        }
        // vp create formats the project after the template exits; vp migrate leaves that to you.
        sh(dir, 'vp', ['check', '--fix']);
        sh(dir, 'vp', ['check']);
        // Before the real build: a failed build empties dist.
        assertTemplateErrorFailsBuild(dir, 'vp', ['build']);
        sh(dir, 'vp', ['build']);
        assert.match(sh(dir, 'vp', ['test', 'run']), template === 'app' ? /8 passed/ : /1 passed/);
        if (template === 'app-ssr') {
          assert.match(await fetchFrom(dir, 'vp', ['dev', '--port', String(port), '--strictPort'], port, '/', html), /Clicks: 0/);
          assert.match(await fetchFrom(dir, process.execPath, ['dist/server/server.js'], port + 10, '/', html), /Clicks: 0/);
        } else {
          assert.match(await fetchFrom(dir, 'vp', ['dev', '--port', String(port), '--strictPort'], port, '/src/app/app.ts'), /ɵɵdefineComponent/);
          vpApp = dir;
        }
      });
    }

    // The Testing page's jsdom and browser-mode setups, added to a Vite+ app as its user would:
    // with `vp add`, the provider imported from `vite-plus/test/browser-playwright`, and at the
    // version of the Vitest Vite+ bundles.
    it('app: passes its spec on jsdom and in Chromium under vp test', () => {
      assert.ok(vpApp, 'the app test above failed');
      const dir = vpApp;
      // The playground's Playwright, so the app drives the Chromium CI downloads for the
      // playground's browser project, and the playground's jsdom.
      const playground = createRequire(join(repo, 'playground', 'package.json'));
      const playwrightVersion = playground('playwright/package.json').version;
      const jsdomVersion = playground('jsdom/package.json').version;
      const vitest = JSON.parse(readFileSync(join(dir, 'node_modules', 'vite-plus', 'package.json'), 'utf8')).dependencies.vitest;
      sh(dir, 'vp', ['add', '-D', `jsdom@${jsdomVersion}`, `@vitest/browser-playwright@${vitest}`, `playwright@${playwrightVersion}`]);
      writeFileSync(
        join(dir, 'src', 'test-setup.browser.ts'),
        `import { setupTestBed } from '@push-based/vite-plugin-ngp/testing';

setupTestBed();
`,
      );
      writeFileSync(
        join(dir, 'vitest.config.ts'),
        `import { defineConfig } from 'vite-plus';
import { playwright } from 'vite-plus/test/browser-playwright';
import { ngp } from '@push-based/vite-plugin-ngp';

export default defineConfig({
  plugins: [ngp()],
  test: {
    projects: [
      { extends: true, test: { name: 'jsdom', environment: 'jsdom', setupFiles: ['src/test-setup.browser.ts'] } },
      {
        extends: true,
        test: {
          name: 'browser',
          setupFiles: ['src/test-setup.browser.ts'],
          browser: { enabled: true, headless: true, provider: playwright(), instances: [{ browser: 'chromium' }] },
        },
      },
    ],
  },
});
`,
      );
      // CI forces colour, and then Vitest prints the project as a coloured badge, not `|jsdom|`.
      const output = sh(dir, 'vp', ['test', 'run', '--reporter', 'verbose']).replace(/\x1b\[[0-9;]*m/g, '');
      assert.match(output, /✓ [| ]jsdom[| ] src\/app\/app\.spec\.ts > App > counts clicks/);
      assert.match(output, /✓ [| ]browser \(chromium\)[| ] src\/app\/app\.spec\.ts > App > counts clicks/);
      // Specs ngp-generate wrote earlier run too, so count failures, not passes.
      assert.doesNotMatch(output, /\bfailed\b/);
      // vp check type-checks the config and setup file against Vite+'s types.
      sh(dir, 'vp', ['check', '--fix']);
      sh(dir, 'vp', ['check']);
    });

    // A zone.js app: the plugin runs every test in zone.js's ProxyZone, and here the spec gets
    // the wrapped `it` from `vite-plus/test`, not from `vitest`.
    it('app: runs fakeAsync on jsdom and in Chromium under vp test, with zone.js in polyfills', () => {
      assert.ok(vpApp, 'the app test above failed');
      const dir = vpApp;
      sh(dir, 'vp', ['add', `zone.js@${createRequire(join(repo, 'playground', 'package.json'))('zone.js/package.json').version}`]);
      const config = join(dir, 'vitest.config.ts');
      writeFileSync(config, readFileSync(config, 'utf8').replace('plugins: [ngp()]', "plugins: [ngp({ polyfills: ['zone.js'] })]"));
      writeFileSync(
        join(dir, 'src', 'app', 'zone.spec.ts'),
        `import { fakeAsync, tick } from '@angular/core/testing';
import { expect, it } from 'vite-plus/test';

it(
  'runs fakeAsync',
  fakeAsync(() => {
    let done = false;
    setTimeout(() => (done = true), 10);
    tick(10);
    expect(done).toBe(true);
  }),
);
`,
      );
      const output = sh(dir, 'vp', ['test', 'run', 'src/app/zone.spec.ts', '--reporter', 'verbose']).replace(/\x1b\[[0-9;]*m/g, '');
      assert.match(output, /✓ [| ]jsdom[| ] src\/app\/zone\.spec\.ts > runs fakeAsync/);
      assert.match(output, /✓ [| ]browser \(chromium\)[| ] src\/app\/zone\.spec\.ts > runs fakeAsync/);
      assert.doesNotMatch(output, /\bfailed\b/);
    });
  });

  after(() => {
    if (!process.env.KEEP_APPS) {
      rmSync(work, {recursive: true, force: true, maxRetries: 5});
    } else {
      console.log(`apps kept in ${work}`);
    }
  });
});
