// A build analyzes its program on the analyzer's threads while the first modules compile (decision
// 117 in docs/decisions.md). These check that the pass runs only when asked, that a module compiles
// to the same code with and without it, and that a transform handed content the disk doesn't have
// still compiles that content. Uses test/fixtures/ng-build-app. Run `pnpm build` first; needs an
// ngp toolchain build.

import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import {test} from 'node:test';
import {NgpCompiler} from '../dist/compiler.js';
import {copyFixture, toolchain} from './fixture.mjs';

const MODULES = ['src/main.ts', 'src/app.config.ts', 'src/app.ts', 'src/banner.ts'];

async function fixture(t, label) {
  const root = await copyFixture('ng-build-app', label);
  const tsconfig = path.join(root, 'tsconfig.json');
  const create = async (analyzeAhead) => {
    const compiler = await NgpCompiler.create({toolchainDir: toolchain, engine: 'native', tsconfig, analyzerTsconfig: tsconfig, enableHmr: false, oneShot: true, analyzeAhead});
    t.after(() => compiler.close());
    return compiler;
  };
  return {create, files: MODULES.map((name) => path.join(root, name))};
}

test('the pass runs only when asked, and a module compiles to the same code beside it', async (t) => {
  const {create, files} = await fixture(t, 'analyze-ahead');
  const ahead = await create(true);
  const plain = await create(false);
  // Straight away, as a build's first transforms do: the pass has only started.
  for (const file of files) {
    const code = await fs.readFile(file, 'utf8');
    assert.deepEqual(await ahead.transform(file, code), await plain.transform(file, code), path.basename(file));
  }
  assert.ok((await ahead.analyzedAhead) >= files.length, 'the pass went through the program');
  assert.equal(await plain.analyzedAhead, 0);
});

test('a transform handed content the disk does not have compiles that content', async (t) => {
  const {create, files} = await fixture(t, 'analyze-ahead-changed');
  const app = files.find((file) => file.endsWith('app.ts'));
  const changed = (await fs.readFile(app, 'utf8')).replace("'app-root'", "'app-changed'");
  assert.match(changed, /app-changed/);
  const ahead = await create(true);
  // Telling the analyzer about the content cancels the pass under way. Neither side may hang.
  const result = await ahead.transform(app, changed);
  assert.match(result.code, /app-changed/);
  assert.doesNotMatch(result.code, /app-root/);
  assert.equal(typeof (await ahead.analyzedAhead), 'number');
  // And the rest still compile, each analyzed by its own transform.
  for (const file of files.filter((f) => f !== app)) {
    await ahead.transform(file, await fs.readFile(file, 'utf8'));
  }
});
