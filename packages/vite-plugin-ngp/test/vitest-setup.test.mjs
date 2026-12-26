// What an app gets under Vitest without writing it: `setupTestBed()` from the package's testing
// entries, and the setup file the plugin puts ahead of the app's, which loads the `polyfills` and,
// for a zone.js app, runs every test in zone.js's ProxyZone so `fakeAsync` works. Each case is a real Vitest run on a copy
// of test/fixtures/vitest-setup. Run `pnpm build` first; needs an ngp toolchain build.

import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {createRequire} from 'node:module';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import {test} from 'node:test';
import {promisify} from 'node:util';
import {copyFixture, toolchain} from './fixture.mjs';

const vitestBin = path.join(path.dirname(createRequire(import.meta.url).resolve('vitest/package.json')), 'vitest.mjs');

const ZONE = {polyfills: ['zone.js']};
/** The same tests twice, which pass only in zone.js's ProxyZone: once on Vitest's globals, once on imports. */
const GLOBALS_SPEC = 'src/zone-globals.spec.ts';
const IMPORTS_SPEC = 'src/zone-imports.spec.ts';
const ZONE_TESTS = 17;
/** Seven tests on what `setupTestBed()` promises, and three in a second file. */
const TESTBED_SPECS = ['src/testbed.spec.ts', 'src/document.spec.ts'];
const TESTBED_TESTS = 10;
const SERVER = {environment: 'node', setupFiles: ['src/setup-server.ts']};

/**
 * Runs `vitest run <specs>` on a fresh copy of the fixture. `plugin` is the plugin's options and
 * `vitest` is Vitest's `test` block. `zone` is what the specs expect to find: zone.js loaded or not.
 * `prepare` changes the copy first. `browser: true` runs the specs in Chromium, and `cacheDir`
 * moves Vite's cache.
 */
async function run(label, specs, {plugin = {}, vitest = {}, zone = false, prepare, ...config} = {}) {
  const root = await copyFixture('vitest-setup', label);
  await prepare?.(root);
  const env = {...process.env, NO_COLOR: '1', NGP_TOOLCHAIN: toolchain, NGP_SETUP_CASE: JSON.stringify({plugin, test: {...vitest, provide: {zone}}, ...config})};
  try {
    const {stdout, stderr} = await promisify(execFile)(process.execPath, [vitestBin, 'run', ...specs], {cwd: root, env});
    return {ok: true, output: stdout + stderr};
  } catch (error) {
    return {ok: false, output: `${error.stdout}${error.stderr}`};
  }
}

/**
 * Every test of the run passed, `tests` of them. A `test.fails` that failed is one, which Vitest
 * counts apart, and so it does the tests without a body, which aren't among the `tests`.
 */
function assertPassed(result, tests) {
  assert.equal(result.ok, true, result.output);
  const [, passed, expectedFail = '0'] = result.output.match(/Tests {2}(\d+) passed(?: \| (\d+) expected fail)?(?: \| \d+ todo)? \(\d+\)/) ?? [];
  assert.equal(Number(passed) + Number(expectedFail), tests, result.output);
}

test('setupTestBed: starts TestBed on the browser platform and resets it around every test', async () => {
  assertPassed(await run('browser', TESTBED_SPECS), TESTBED_TESTS);
});

test('setupTestBed: does the same on the server platform, from the server entry', async () => {
  assertPassed(await run('server', TESTBED_SPECS, {vitest: SERVER}), TESTBED_TESTS);
});

test('setupTestBed: registers its hooks for every file of a worker that keeps TestBed', async () => {
  // The second file runs in a context whose TestBed has its platform already. Starting it again
  // fails, and a file without the cleanup hooks fails its second test.
  assertPassed(await run('shared-worker', TESTBED_SPECS, {vitest: {isolate: false, maxWorkers: 1}}), TESTBED_TESTS);
});

test('setupTestBed: says what it needs when the plugin did not set Vitest up', async () => {
  // Node loads Angular unlinked here, which needs the JIT compiler in place first.
  await import('@angular/compiler');
  const {setupTestBed} = await import('../dist/testing/index.js');
  assert.throws(() => setupTestBed(), /setupTestBed\(\) runs in a Vitest setup file, with ngp\(\) in the plugins[^]*troubleshooting\/#setup-testbed-outside-vitest/);
});

test('zone.js: fakeAsync and waitForAsync pass with Vitest globals and with imports from vitest', async () => {
  assertPassed(await run('zone', [GLOBALS_SPEC, IMPORTS_SPEC, ...TESTBED_SPECS], {plugin: ZONE, vitest: {globals: true}, zone: true}), 2 * ZONE_TESTS + TESTBED_TESTS);
});

test('zone.js: specs that import from vitest pass with globals off, Vitest\'s default', async () => {
  assertPassed(await run('zone-no-globals', [IMPORTS_SPEC, ...TESTBED_SPECS], {plugin: ZONE, zone: true}), ZONE_TESTS + TESTBED_TESTS);
});

test('zone.js: without zone.js in polyfills nothing loads it, and fakeAsync fails', async () => {
  const result = await run('zoneless', [IMPORTS_SPEC, ...TESTBED_SPECS]);
  assert.equal(result.ok, false, 'the zone specs need zone.js');
  assert.match(result.output, /zone-testing\.js is needed for the fakeAsync\(\) test helper/);
  // The zoneless specs of the same run pass: the app got no zone.js it didn't ask for.
  assert.match(result.output, /10 passed/);
});

test('zone.js: on the server platform the specs get zone.js/node', async () => {
  assertPassed(await run('zone-server', [GLOBALS_SPEC, IMPORTS_SPEC, ...TESTBED_SPECS], {plugin: ZONE, vitest: {...SERVER, globals: true}, zone: true}), 2 * ZONE_TESTS + TESTBED_TESTS);
});

for (const [label, vitest, plugin] of [
  // Without a pool the jsdom specs above ran in vmThreads, the plugin's default. One worker makes
  // every file after the first run where another left its patches, on any number of cores.
  ['vmThreads and one worker', {maxWorkers: 1}, {}],
  ['forks', {pool: 'forks'}, {}],
  ['vmForks', {pool: 'vmForks'}, {}],
  ['threads', {pool: 'threads'}, {}],
  ['one worker for every file', {isolate: false, maxWorkers: 1}, {}],
  ['test.externalLibraries', {}, {test: {externalLibraries: true}}],
]) {
  test(`zone.js: tests run in the ProxyZone with ${label}`, async () => {
    const result = await run(`zone-${label.replaceAll(/\W+/g, '-')}`, [GLOBALS_SPEC, IMPORTS_SPEC, ...TESTBED_SPECS], {plugin: {...ZONE, ...plugin}, vitest: {globals: true, ...vitest}, zone: true});
    assertPassed(result, 2 * ZONE_TESTS + TESTBED_TESTS);
  });
}

test('zone.js: tests run in the ProxyZone in a browser, with globals on and off', async () => {
  // The Chromium the playground's browser project uses.
  const plugin = {polyfills: ['zone.js', 'src/polyfills.ts', '@angular/localize/init']};
  const specs = [IMPORTS_SPEC, ...TESTBED_SPECS, 'src/polyfills.spec.ts', 'src/localize.spec.ts'];
  assertPassed(await run('zone-browser', specs, {plugin, zone: true, browser: true}), ZONE_TESTS + TESTBED_TESTS + 2);
  assertPassed(await run('zone-browser-globals', [GLOBALS_SPEC, ...specs], {plugin, vitest: {globals: true}, zone: true, browser: true}), 2 * ZONE_TESTS + TESTBED_TESTS + 2);
});

test('zone.js: the setup file works from a cache directory in node_modules, Vite\'s default', async () => {
  // Vitest leaves node_modules to Node unless told otherwise, and the fixture's own cache
  // directory is outside it.
  assertPassed(await run('zone-cache-dir', [GLOBALS_SPEC, IMPORTS_SPEC, ...TESTBED_SPECS], {plugin: ZONE, vitest: {globals: true}, zone: true, cacheDir: 'node_modules/.vite'}), 2 * ZONE_TESTS + TESTBED_TESTS);
});

test('zone.js: a project with Vite+ installed that runs its own Vitest gets that Vitest\'s hooks', async () => {
  // A vite-plus that brings a Vitest of its own, which isn't the one running. Its `vite-plus/test`
  // doesn't exist, so the run fails if the setup file imports it.
  const prepare = async (root) => {
    for (const [dir, name] of [['node_modules/vite-plus', 'vite-plus'], ['node_modules/vite-plus/node_modules/vitest', 'vitest']]) {
      await fs.mkdir(path.join(root, dir), {recursive: true});
      await fs.writeFile(path.join(root, dir, 'package.json'), JSON.stringify({name, version: '0.0.0'}));
    }
  };
  assertPassed(await run('zone-vite-plus-installed', [IMPORTS_SPEC, ...TESTBED_SPECS], {plugin: ZONE, zone: true, prepare}), ZONE_TESTS + TESTBED_TESTS);
});

const POLYFILLS = {polyfills: ['src/polyfills.ts', '@angular/localize/init']};

test('polyfills: a polyfills file and @angular/localize/init are loaded ahead of the specs', async () => {
  const without = await run('polyfills-off', ['src/polyfills.spec.ts', 'src/localize.spec.ts']);
  assert.equal(without.ok, false, 'without the option neither is there');
  assert.match(without.output, /Tests {2}2 failed \(2\)/);

  assertPassed(await run('polyfills-on', ['src/polyfills.spec.ts', 'src/localize.spec.ts'], {plugin: POLYFILLS}), 2);
});

test('polyfills: the server platform gets what a server entry gets, not the browser\'s files', async () => {
  assertPassed(await run('polyfills-server-localize', ['src/localize.spec.ts'], {plugin: POLYFILLS, vitest: SERVER}), 1);

  const file = await run('polyfills-server-file', ['src/polyfills.spec.ts'], {plugin: POLYFILLS, vitest: SERVER});
  assert.equal(file.ok, false, 'the polyfills file is for browsers');
  assert.match(file.output, /Tests {2}1 failed \(1\)/);
});

test('test.polyfills: false leaves loading them to the suite\'s own setup files', async () => {
  // zone.js is in `polyfills`, and nothing loads it: the specs find a zoneless TestBed.
  assertPassed(await run('polyfills-opt-out', TESTBED_SPECS, {plugin: {...ZONE, test: {polyfills: false}}}), 10);
});

test('i18n: the option loads $localize for specs', async () => {
  assertPassed(await run('i18n', ['src/localize.spec.ts'], {plugin: {i18n: {}}}), 1);
});
