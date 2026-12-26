// The pool specs run in. Without a choice in the config the plugin picks Vitest's `vmThreads`
// (docs/decisions.md, "Run specs in Vitest's vmThreads pool unless the config chooses"). Each
// case is a real Vitest run on a copy of test/fixtures/vitest-specs, with a reporter that writes
// down the pool Vitest resolved. Run `pnpm build` first; needs an ngp toolchain build.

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

/** Runs two specs of the fixture with `extra` added to the config's `test` block, and returns the pool they ran in. */
async function poolOf(label, extra = '', {args = [], testOptions = {}} = {}) {
  const root = await copyFixture('vitest-specs', label);
  const configFile = path.join(root, 'vitest.config.mjs');
  const config = await fs.readFile(configFile, 'utf8');
  const block = "test: {environment: 'node', setupFiles: ['src/setup.ts']}";
  assert.ok(config.includes(block), 'the fixture config changed: update this test');
  await fs.writeFile(configFile, config.replace(block, block.replace(/\}$/, `${extra}}`)));
  await fs.writeFile(path.join(root, 'pool-reporter.mjs'), REPORTER);
  let output;
  try {
    const {stdout, stderr} = await promisify(execFile)(process.execPath, [vitestBin, 'run', 'src/counter.spec.ts', 'src/projection.spec.ts', '--reporter', 'default', '--reporter', './pool-reporter.mjs', ...args], {
      cwd: root,
      env: {...process.env, NO_COLOR: '1', NGP_TOOLCHAIN: toolchain, NGP_TEST_OPTIONS: JSON.stringify(testOptions)},
    });
    output = stdout + stderr;
  } catch (error) {
    assert.fail(`${error.stdout}${error.stderr}`);
  }
  assert.match(output, /2 passed/, output);
  return fs.readFile(path.join(root, 'pool.txt'), 'utf8');
}

test('specs run in vmThreads when the config chooses no pool', async () => {
  assert.equal(await poolOf('pool-default'), 'vmThreads');
});

test('a pool the config or the command line names is the one that runs', async () => {
  assert.equal(await poolOf('pool-config', ", pool: 'forks'"), 'forks');
  assert.equal(await poolOf('pool-cli', '', {args: ['--pool', 'threads']}), 'threads');
});

test('isolate: false keeps Vitest\'s own pool: a vm pool gives every file a context of its own', async () => {
  assert.equal(await poolOf('pool-no-isolate', ', isolate: false'), 'forks');
});

test('test.externalLibraries keeps Vitest\'s own pool: a vm pool loads libraries past the hook', async () => {
  assert.equal(await poolOf('pool-external', '', {testOptions: {externalLibraries: true}}), 'forks');
});

test('browser mode gets no pool from the plugin', () => {
  // The plugin reads VITEST when it's created, which a Vitest run sets.
  const before = process.env.VITEST;
  process.env.VITEST = 'true';
  try {
    const plugin = [ngp({toolchain})].flat().find((p) => typeof p.configureVitest === 'function');
    const pool = (test) => plugin.config({root: import.meta.dirname, test}, {command: 'serve', mode: 'test'}).test.pool;
    assert.equal(pool({browser: {enabled: true}}), undefined);
    assert.equal(pool({browser: {enabled: false}}), 'vmThreads');
    assert.equal(pool(undefined), 'vmThreads');
    assert.equal(pool({pool: 'vmForks'}), undefined, 'the config\'s own stays: the hook adds nothing over it');
  } finally {
    if (before === undefined) {
      delete process.env.VITEST;
    } else {
      process.env.VITEST = before;
    }
  }
});
