// The first page of a dev server that has nothing kept is compiled on threads, which its first edit
// ends (src/start-threads.ts; decision 162 in docs/decisions.md). These compare the whole page with
// a compiler that has no threads: the same code, diagnostics and type-check blocks, at once and after
// an edit. Run `pnpm build` first; needs an ngp toolchain build.

import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import {createRequire} from 'node:module';
import {availableParallelism} from 'node:os';
import * as path from 'node:path';
import {after, before, test} from 'node:test';
import {setTimeout as sleep} from 'node:timers/promises';
import {createServer} from 'vite';
import {ngp} from '../dist/index.js';
import {link} from '../dist/linker.js';
import {OutputCache} from '../dist/output-cache.js';
import {StartThreads} from '../dist/start-threads.js';
import {ServerActivity} from '../dist/type-check.js';
import {copyFixture, toolchain} from './fixture.mjs';
import {APP, at, EDITS, keep, MODULES, open, Page, restoreApp, root, save, skip, writeApp} from './session-app.mjs';

before(writeApp);
after(() => fs.rmSync(root, {recursive: true, force: true}));

let caches = 0;

/** A server that finds nothing, and its threads once they can compile. */
async function openCold(options = {}) {
  const startThreads = new StartThreads(2);
  const compiler = await open({cache: new OutputCache(at(`cold-${caches++}`), 'test'), activity: new ServerActivity(1000), startThreads, ...options});
  const areReady = () => startThreads.threads.every(({ready}) => ready);
  for (let i = 0; i < 400 && !areReady(); i++) {
    await sleep(50);
  }
  assert.ok(startThreads.isFree && areReady(), 'the threads are not ready');
  return {compiler, startThreads};
}

test('a first page is compiled on threads, and comes out the same', {skip}, async () => {
  const {compiler, startThreads} = await openCold();
  try {
    const page = await new Page(compiler).load();
    assert.equal(startThreads.compiled, MODULES.length);
    await page.isFresh();
  } finally {
    compiler.close();
  }
});

test('without a cache as well', {skip}, async () => {
  const {compiler, startThreads} = await openCold({cache: undefined});
  try {
    const page = await new Page(compiler).load();
    assert.equal(startThreads.compiled, MODULES.length);
    await page.isFresh();
  } finally {
    compiler.close();
  }
});

for (const [name, {file, edit}] of Object.entries(EDITS)) {
  test(`the first edit to a page from threads: ${name}`, {skip}, async () => {
    const {compiler, startThreads} = await openCold();
    try {
      const page = await new Page(compiler).load();
      assert.equal(startThreads.compiled, MODULES.length);
      await page.edit(file, edit(APP[file]));
      await page.isFresh('after the edit');
      await page.edit('src/item.ts', APP['src/item.ts'].replace('@Input() name', '@Input({required: true}) name'));
      await page.isFresh('after another');
      assert.equal(startThreads.isFree, false);
      await page.edit('src/item.ts', APP['src/item.ts']);
      await page.edit(file, APP[file]);
      await page.isFresh('after both are taken back');
    } finally {
      compiler.close();
      restoreApp();
    }
  });
}

test('an edit that comes in while threads compile the page', {skip}, async () => {
  for (let ticks = 0; ticks < 24; ticks += 2) {
    const {compiler} = await openCold();
    try {
      const page = new Page(compiler);
      const loading = page.load();
      for (let i = 0; i < ticks; i++) {
        await new Promise((resolve) => setImmediate(resolve));
      }
      const stale = await page.edit('src/item.ts', APP['src/item.ts'].replace('x-item', 'y-item'));
      await loading;
      // Vite asks again for a module that was invalidated while it was compiled.
      await page.load(stale);
      await page.isFresh(`${ticks} ticks in`);
    } finally {
      compiler.close();
      restoreApp();
    }
  }
});

test('the threads hear of code that another plugin changed', {skip}, async () => {
  const {compiler, startThreads} = await openCold();
  const code = (file) => fs.readFileSync(at(file), 'utf8');
  try {
    const first = await compiler.transform(at('src/item.ts'), code('src/item.ts'));
    assert.match(first.code, /hello!/);
    await compiler.transform(at('src/word.ts'), code('src/word.ts').replace('hello', 'bye'));
    await compiler.transform(at('src/list.ts'), code('src/list.ts'));
    const next = await compiler.transform(at('src/item.ts'), code('src/item.ts'));
    assert.match(next.code, /bye!/);
    assert.ok(startThreads.compiled >= 3, `${startThreads.compiled} modules on threads`);
    assert.ok(startThreads.isFree);
  } finally {
    compiler.close();
  }
});

test('a module with errors reports them', {skip}, async () => {
  save('src/card.html', `${APP['src/card.html']}</p>`);
  const {compiler} = await openCold();
  try {
    const page = await new Page(compiler).load();
    assert.ok(page.modules.get('src/card.ts').diagnostics.length > 0);
    await page.isFresh();
  } finally {
    compiler.close();
    restoreApp();
  }
});

test('an inline style that cannot be compiled fails as it does without threads', {skip}, async () => {
  const preprocessInlineStyle = async () => {
    throw new Error('no such mixin');
  };
  const {compiler} = await openCold({preprocessInlineStyle});
  try {
    await assert.rejects(compiler.transform(at('src/card.ts'), APP['src/card.ts']), /no such mixin/);
  } finally {
    compiler.close();
  }
});

test('the page is there although a thread dies', {skip}, async () => {
  const {compiler, startThreads} = await openCold();
  try {
    const page = new Page(compiler);
    const loading = page.load();
    await startThreads.threads[0].worker.terminate();
    await loading;
    assert.equal(startThreads.isFree, false);
    await page.isFresh();
  } finally {
    compiler.close();
  }
});

test('the threads end once the page is there, and the next server starts none', {skip}, async () => {
  const cache = new OutputCache(at('kept-by-threads'), 'test');
  await sleep(200);
  const {compiler, startThreads} = await openCold({cache});
  try {
    await keep(compiler);
    assert.equal(startThreads.compiled, MODULES.length);
    assert.equal(startThreads.canStart, false);
  } finally {
    compiler.close();
  }
  const next = new StartThreads(2);
  const again = await open({cache, activity: new ServerActivity(1000), startThreads: next});
  try {
    const page = await new Page(again).load();
    assert.deepEqual([next.threads.length, next.compiled], [0, 0]);
    assert.ok([...page.modules.values()].every((module) => module));
    assert.equal(again.session.served.size, MODULES.length);
    await page.isFresh();
  } finally {
    again.close();
  }
});

test('a library linked on a thread comes out the same', {skip}, async () => {
  const {compiler, startThreads} = await openCold();
  const file = createRequire(import.meta.url).resolve('@angular/common').replace(/[^/\\]+$/, 'common.mjs');
  const code = fs.readFileSync(file, 'utf8');
  try {
    for (const jit of [false, true]) {
      const here = link(code, file, jit);
      const {linked} = await startThreads.link(code, file, jit);
      assert.equal(linked.code, here.code);
      assert.equal(String(linked.map.mappings), here.map.mappings);
      assert.deepEqual(JSON.parse(JSON.stringify(linked.map)), JSON.parse(JSON.stringify(here.map)));
    }
    assert.deepEqual(await startThreads.link('export const a = 1;', '/a.mjs', false), {linked: null});
    // The server's own thread runs into it again, and says so.
    assert.equal(await startThreads.link('ɵɵngDeclareComponent({', '/b.mjs', false), null);
  } finally {
    compiler.close();
  }
  assert.equal(await startThreads.link(code, file, false), null);
});

test('a dev server links its dependencies and compiles its page on them', {skip: skip || (availableParallelism() < 4 && 'needs four cores')}, async () => {
  const dir = await copyFixture('ng-build-app', 'start-threads');
  const plugins = ngp({toolchain, typeCheck: false});
  const {startThreads} = plugins.find(({name}) => name === 'vite-plugin-ngp').api;
  const server = await createServer({root: dir, cacheDir: path.join(dir, '.vite'), configFile: false, logLevel: 'silent', plugins, server: {port: 0, watch: null}});
  try {
    await server.listen();
    const main = await server.transformRequest('/src/main.ts');
    assert.ok(main.code);
    const {depsOptimizer} = server.environments.client;
    for (let i = 0; i < 200 && !depsOptimizer.metadata.optimized['@angular/core']; i++) {
      await sleep(50);
    }
    assert.ok(startThreads.linked > 0, `nothing was linked on a thread, of ${Object.keys(depsOptimizer.metadata.optimized)}`);
  } finally {
    await server.close();
    fs.rmSync(dir, {recursive: true, force: true});
  }
  assert.equal(startThreads.canStart, false);
});
