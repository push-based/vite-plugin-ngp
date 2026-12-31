// A build analyzes its program on the analyzer's threads while the first modules compile (decision
// 117 in docs/decisions.md). These check that the pass runs only when asked, that a module compiles
// to the same code with and without it, and that a transform handed content the disk doesn't have
// still compiles that content. Uses test/fixtures/ng-build-app. Run `pnpm build` first; needs an
// ngp toolchain build.

import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import {test} from 'node:test';
import {pathToFileURL} from 'node:url';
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
  const result = await ahead.transform(app, changed);
  assert.match(result.code, /app-changed/);
  assert.doesNotMatch(result.code, /app-root/);
  assert.equal(typeof (await ahead.analyzedAhead), 'number');
  // And the rest still compile, each analyzed by its own transform.
  for (const file of files.filter((f) => f !== app)) {
    await ahead.transform(file, await fs.readFile(file, 'utf8'));
  }
});

// ngp cancels the pass when it's told about changed content, and with more than a hundred results
// queued its threads never end. The main thread then waits for them inside the engine, where no
// timeout runs, so this happens in a process of its own.
test('content that changes halfway through a big program does not hang the build', async (t) => {
  const {root, tsconfig} = await bigProgram(t, 3000);
  const script = `
    import {NgpCompiler} from ${JSON.stringify(pathToFileURL(path.resolve(import.meta.dirname, '../dist/compiler.js')).href)};
    const tsconfig = ${JSON.stringify(tsconfig)};
    const compiler = await NgpCompiler.create({toolchainDir: ${JSON.stringify(toolchain)}, engine: 'native', tsconfig, analyzerTsconfig: tsconfig, enableHmr: false, oneShot: true, analyzeAhead: true});
    await new Promise((resolve) => setTimeout(resolve, Number(process.argv[1])));
    const result = await compiler.transform(${JSON.stringify(path.join(root, 'src/c1.ts'))}, "import {Component} from '@angular/core';\\n@Component({selector: 'c-changed', template: ''}) export class C1 {}");
    process.stdout.write(String(result.code.includes('c-changed')));
    process.exit();
  `;
  for (const delay of [60, 90, 120]) {
    const {stdout, stderr, signal} = spawnSync(process.execPath, ['--input-type=module', '-e', script, String(delay)], {encoding: 'utf8', timeout: 30_000, killSignal: 'SIGKILL'});
    assert.equal(signal, null, `the build hangs when content changes after ${delay} ms`);
    assert.equal(stdout, 'true', stderr);
  }
});

/** A program of `count` components, all imported by one file. */
async function bigProgram(t, count) {
  const root = await copyFixture('ng-build-app', 'analyze-ahead-big');
  t.after(() => fs.rm(root, {recursive: true, force: true}));
  const files = Array.from({length: count}, (_, i) => [`c${i}.ts`, `import {Component} from '@angular/core';\n@Component({selector: 'c-${i}', template: ''}) export class C${i} {}\n`]);
  await Promise.all(files.map(([name, code]) => fs.writeFile(path.join(root, 'src', name), code)));
  await fs.writeFile(path.join(root, 'src/all.ts'), files.map((_, i) => `import './c${i}';`).join('\n'));
  const tsconfig = path.join(root, 'tsconfig.big.json');
  await fs.writeFile(tsconfig, JSON.stringify({extends: './tsconfig.json', include: [], files: ['src/all.ts']}));
  return {root, tsconfig};
}
