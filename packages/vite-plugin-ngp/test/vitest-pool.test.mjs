// The pool specs run in. On jsdom, without a choice in the config, the plugin picks Vitest's
// `vmThreads` (docs/decisions.md, "Run specs in Vitest's vmThreads pool unless the config
// chooses"). Each case is a real Vitest run on a copy of test/fixtures/vitest-setup, with a
// reporter that writes down the pool Vitest resolved. Run `pnpm build` first; needs an ngp
// toolchain build.

import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {createRequire} from 'node:module';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import {test} from 'node:test';
import {promisify} from 'node:util';
import {ngp} from '../dist/index.js';
import {copyFixture, toolchain} from './fixture.mjs';

const vitestBin = path.join(path.dirname(createRequire(import.meta.url).resolve('vitest/package.json')), 'vitest.mjs');

const REPORTER = `import {writeFileSync} from 'node:fs';
export default class {
  onInit(vitest) {
    writeFileSync(new URL('./pool.txt', import.meta.url), vitest.projects.map((project) => project.config.pool).join(','));
  }
}
`;

const SERVER = {environment: 'node', setupFiles: ['src/setup-server.ts']};

/**
 * Runs two spec files of the fixture, which tests on jsdom, and returns the pool they ran in.
 * `vitest` is added to the config's `test` block, `plugin` is the plugin's options and `args` go
 * on the command line.
 */
async function poolOf(label, vitest = {}, {args = [], plugin = {}} = {}) {
  const root = await copyFixture('vitest-setup', label);
  await fs.writeFile(path.join(root, 'pool-reporter.mjs'), REPORTER);
  let output;
  try {
    const {stdout, stderr} = await promisify(execFile)(process.execPath, [vitestBin, 'run', 'src/testbed.spec.ts', 'src/document.spec.ts', '--reporter', 'default', '--reporter', './pool-reporter.mjs', ...args], {
      cwd: root,
      env: {...process.env, NO_COLOR: '1', NGP_TOOLCHAIN: toolchain, NGP_SETUP_CASE: JSON.stringify({plugin, test: {...vitest, provide: {zone: false}}})},
    });
    output = stdout + stderr;
  } catch (error) {
    assert.fail(`${error.stdout}${error.stderr}`);
  }
  assert.match(output, /10 passed/, output);
  return fs.readFile(path.join(root, 'pool.txt'), 'utf8');
}

test('specs on jsdom run in vmThreads when the config chooses no pool', async () => {
  assert.equal(await poolOf('pool-default'), 'vmThreads');
});

test('specs in the node environment keep Vitest\'s own pool: zone.js/node fails in a vm pool', async () => {
  assert.equal(await poolOf('pool-node', SERVER), 'forks');
});

test('a pool the config or the command line names is the one that runs', async () => {
  assert.equal(await poolOf('pool-config', {pool: 'forks'}), 'forks');
  assert.equal(await poolOf('pool-cli', {}, {args: ['--pool', 'threads']}), 'threads');
});

test('isolate: false keeps Vitest\'s own pool: a vm pool gives every file a context of its own', async () => {
  assert.equal(await poolOf('pool-no-isolate', {isolate: false, maxWorkers: 1}), 'forks');
});

test('test.externalLibraries keeps Vitest\'s own pool: a vm pool loads libraries past the hook', async () => {
  assert.equal(await poolOf('pool-external', {}, {plugin: {test: {externalLibraries: true}}}), 'forks');
});

/** The plugin reads VITEST when it's created, which a Vitest run sets. Returns what puts it back. */
function underVitest() {
  const before = process.env.VITEST;
  process.env.VITEST = 'true';
  return () => {
    if (before === undefined) {
      delete process.env.VITEST;
    } else {
      process.env.VITEST = before;
    }
  };
}

/** The pool the plugin's `config` hook answers for a `test` block. */
function hookPool() {
  const plugin = [ngp({toolchain})].flat().find((p) => typeof p.configureVitest === 'function');
  return (test) => plugin.config({root: import.meta.dirname, test}, {command: 'serve', mode: 'test'}).test.pool;
}

test('browser mode gets no pool from the plugin', () => {
  const restore = underVitest();
  try {
    const pool = hookPool();
    assert.equal(pool({environment: 'jsdom', browser: {enabled: true}}), undefined);
    assert.equal(pool({environment: 'jsdom', browser: {enabled: false}}), 'vmThreads');
    assert.equal(pool({environment: 'jsdom', pool: 'vmForks'}), undefined, 'the config\'s own stays: the hook adds nothing over it');
  } finally {
    restore();
  }
});

test('only jsdom gets the pool: zone.js specs fail in a vm pool in node and on happy-dom', () => {
  const restore = underVitest();
  try {
    const pool = hookPool();
    assert.equal(pool({environment: 'jsdom'}), 'vmThreads');
    assert.equal(pool({environment: 'happy-dom'}), undefined);
    assert.equal(pool({environment: 'node'}), undefined);
    assert.equal(pool({environment: 'edge-runtime'}), undefined);
    assert.equal(pool({}), undefined, 'Vitest\'s default environment is node');
    assert.equal(pool(undefined), undefined);
  } finally {
    restore();
  }
});
