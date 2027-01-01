// A dev server serves the modules the last one served without analyzing them (src/kept-session.ts;
// decision 159 in docs/decisions.md). What it then can't know is what an edit changes. These start a
// compiler on what another one kept, make one edit, ask again for the modules it reports, as Vite
// does, and compare the whole page with a compiler that starts from nothing: the same code,
// diagnostics and type-check blocks. Run `pnpm build` first; needs an ngp toolchain build.

import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {after, before, test} from 'node:test';
import {setTimeout as sleep} from 'node:timers/promises';
import {OutputCache} from '../dist/output-cache.js';
import {ServerActivity} from '../dist/type-check.js';
import {APP, at, EDITS, keep, MODULES, open, openServer, Page, restoreApp, root, save, servedAsKept, skip, writeApp} from './session-app.mjs';

before(async () => {
  if (skip) {
    return;
  }
  writeApp();
  // A resource that changed while the server compiled isn't kept, with some room for its clock.
  await sleep(200);
  const compiler = await openServer();
  await keep(compiler);
  compiler.close();
});
after(() => fs.rmSync(root, {recursive: true, force: true}));

test('a page is served as the last server had it, and none of it is analyzed', {skip}, async () => {
  const compiler = await openServer();
  const asked = [];
  const {analyzer} = compiler;
  compiler.analyzer = new Proxy(analyzer, {
    get(target, key) {
      const member = target[key];
      return ['prepareMetadata', 'getMetadataForFile', 'analyzeFiles'].includes(key) ? (...args) => (asked.push([key, ...args]), member.apply(target, args)) : member;
    },
  });
  try {
    const page = await new Page(compiler).load();
    assert.deepEqual(servedAsKept(compiler), MODULES.toSorted());
    assert.deepEqual(asked, []);
    await page.isFresh();
  } finally {
    compiler.close();
  }
});

for (const [name, {file, edit, changes}] of Object.entries(EDITS)) {
  test(`the first edit after a start: ${name}`, {skip}, async () => {
    const compiler = await openServer();
    const page = await new Page(compiler).load();
    try {
      assert.equal(servedAsKept(compiler).length, MODULES.length);
      const stale = await page.edit(file, edit(APP[file]));
      for (const module of changes) {
        assert.ok(stale.includes(module), `${module} among ${stale}`);
      }
      await page.isFresh('after the edit');
      // Another one, by when the analyzer knows some of them.
      await page.edit('src/item.ts', APP['src/item.ts'].replace('@Input() name', '@Input({required: true}) name'));
      await page.isFresh('after another');
      await page.edit('src/item.ts', APP['src/item.ts']);
      await page.edit(file, APP[file]);
      await page.isFresh('after both are taken back');
    } finally {
      compiler.close();
      restoreApp();
    }
  });

  test(`changed while no server ran: ${name}`, {skip}, async () => {
    save(file, edit(APP[file]));
    const compiler = await openServer();
    try {
      const page = await new Page(compiler).load();
      const served = servedAsKept(compiler);
      for (const module of changes) {
        assert.ok(!served.includes(module), `${module} is served as it was`);
      }
      await page.isFresh();
    } finally {
      compiler.close();
      restoreApp();
    }
  });
}

test('a module with a warning is served as it was, unless the template the warning follows from changed', {skip}, async () => {
  const warnings = (page) => page.modules.get('src/shell.ts').diagnostics.map(({code}) => code);
  const compiler = await openServer();
  try {
    const page = await new Page(compiler).load();
    assert.ok(servedAsKept(compiler).includes('src/shell.ts'));
    assert.deepEqual(warnings(page), [8011, 8011]);
    // Nothing that the warning is made of, but the warning could name a place in it.
    assert.ok((await page.edit('src/card.ts', `// one\n${APP['src/card.ts']}`)).includes('src/shell.ts'));
    await page.isFresh();
  } finally {
    compiler.close();
    restoreApp();
  }
  save('src/card.html', APP['src/card.html'].replace(' select="b"', ''));
  const next = await openServer();
  try {
    const page = await new Page(next).load();
    assert.ok(!servedAsKept(next).includes('src/shell.ts'));
    assert.deepEqual(warnings(page), []);
    await page.isFresh();
  } finally {
    next.close();
    restoreApp();
  }
});

test('a module with an error is compiled again by the next server', {skip}, async () => {
  save('src/card.html', `${APP['src/card.html']}<x-none />`);
  // Or it isn't kept for being as young as the server.
  await sleep(200);
  const compiler = await openServer();
  await keep(compiler);
  compiler.close();
  const next = await openServer();
  try {
    const page = await new Page(next).load();
    assert.ok(!servedAsKept(next).includes('src/card.ts'));
    assert.deepEqual(page.modules.get('src/card.ts').diagnostics.map(({code}) => code), [8001]);
    await page.isFresh();
  } finally {
    next.close();
    restoreApp();
  }
});

test('an edit made before the page asks for anything', {skip}, async () => {
  const compiler = await openServer();
  try {
    const page = new Page(compiler);
    await page.edit('src/card.ts', APP['src/card.ts'].replaceAll('size', 'width'));
    await page.load();
    await page.isFresh();
  } finally {
    compiler.close();
    restoreApp();
  }
});

test('an edit that comes in while the page loads', {skip}, async () => {
  for (let ticks = 0; ticks < 24; ticks += 1) {
    const compiler = await openServer();
    try {
      const page = new Page(compiler);
      const loading = page.load();
      for (let i = 0; i < ticks; i++) {
        await new Promise((resolve) => setImmediate(resolve));
      }
      const file = ticks % 2 ? 'src/word.ts' : 'src/item.ts';
      const stale = await page.edit(file, ticks % 2 ? APP[file].replace('hello', 'bye') : APP[file].replace('x-item', 'y-item'));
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

test('a template and a file a style reads that change without a report', {skip}, async () => {
  const compiler = await openServer();
  try {
    save('src/list.html', `${APP['src/list.html']}<p>more</p>`);
    save('src/palette.txt', 'b { color: green }');
    const page = await new Page(compiler).load();
    assert.deepEqual(servedAsKept(compiler), MODULES.filter((file) => !['src/list.ts', 'src/card.ts'].includes(file)).toSorted());
    await page.isFresh();
  } finally {
    compiler.close();
    restoreApp();
  }
});

test('code that another plugin changed is not served as it was', {skip}, async () => {
  const compiler = await openServer();
  try {
    const code = APP['src/item.ts'].replace('{{ name }}', '{{ name }}?');
    const result = await compiler.transform(at('src/item.ts'), code);
    assert.match(result.code, /'\? hello!'/);
    assert.ok(!servedAsKept(compiler).includes('src/item.ts'));
  } finally {
    compiler.close();
  }
});

test('a first server keeps its page although a plugin changes the first module', {skip}, async () => {
  // What the tests before this one put back has to be older than the compile.
  await sleep(200);
  const empty = {cache: new OutputCache(at('another-cache'), 'test')};
  // As zone.js and other polyfills are added to it.
  const code = `import './word';\n${APP['src/main.ts']}`;
  const first = await open({...empty, activity: new ServerActivity(1000)});
  try {
    await first.transform(at('src/main.ts'), code);
    await keep(first);
  } finally {
    first.close();
  }
  const next = await open({...empty, activity: new ServerActivity(1000)});
  try {
    await next.transform(at('src/main.ts'), code);
    await new Page(next).load(MODULES.filter((file) => file !== 'src/main.ts'));
    const served = servedAsKept(next);
    assert.deepEqual(MODULES.filter((file) => !served.includes(file) && file !== 'src/main.ts'), []);
  } finally {
    next.close();
  }
});

test('modules that another plugin changes are kept, and so are those that import them', {skip}, async () => {
  const kept = {cache: new OutputCache(at('plugin-cache'), 'test'), setup: 'one'};
  const shout = (mark) => (file, code) => (file === 'src/title.ts' ? code.replace("'!'", `'${mark}'`) : code);
  const isFresh = async (page) => {
    const fresh = await open();
    try {
      // First of all what others read from it, as the plugin made it.
      await fresh.update(at('src/title.ts'), page.plugin('src/title.ts', fs.readFileSync(at('src/title.ts'), 'utf8')), 'watcher');
      assert.deepEqual(await page.contents(), await (await new Page(fresh, false, page.plugin).load()).contents());
    } finally {
      fresh.close();
    }
  };
  const start = (options) => open({...kept, ...options, activity: new ServerActivity(1000)});
  /** Serves the page with and without what was kept, and returns the modules that are served as they were. */
  const serve = async (mark, options, then = async () => {}) => {
    const compiler = await start(options);
    try {
      const page = await new Page(compiler, false, shout(mark)).load();
      const served = servedAsKept(compiler);
      await then(page);
      await isFresh(page);
      return served;
    } finally {
      compiler.close();
    }
  };
  const fill = async (mark) => {
    for (let i = 0; i < 2; i++) {
      const compiler = await start();
      await keep(compiler, undefined, shout(mark));
      compiler.close();
    }
  };
  await sleep(200);
  try {
    await fill('?');
    assert.deepEqual(await serve('?'), MODULES.toSorted());
    await serve('?', {}, (page) => page.edit('src/word.ts', APP['src/word.ts'].replace('hello', 'bye')));
    restoreApp();

    // Without the plugin, or with another version of it, nothing it made is assumed.
    for (const mark of ['!', '#']) {
      const served = await serve(mark, {setup: 'two', onWrongGuess: assert.fail});
      assert.ok(!served.includes('src/title.ts') && !served.includes('src/item.ts'), served.join());
    }

    // The plugin makes something else of it, for a reason the setup doesn't show. What imports it
    // may have been served by then, and the server has the page load that again.
    const wrong = new Set();
    const changed = await start({onWrongGuess: (files) => files.forEach((file) => wrong.add(path.relative(root, file)))});
    try {
      const page = await new Page(changed, false, shout('#')).load(MODULES.filter((file) => file !== 'src/title.ts'));
      await page.load(['src/title.ts']);
      assert.ok(wrong.has('src/item.ts'));
      await page.load([...wrong]);
      await isFresh(page);
      assert.match(page.modules.get('src/item.ts').code, /hello#/);
    } finally {
      changed.close();
    }

    // The file changed while no server ran.
    save('src/title.ts', APP['src/title.ts'].replace('WORD', 'WORD.length'));
    const served = await serve('?');
    assert.ok(!served.includes('src/title.ts') && !served.includes('src/item.ts'), served.join());
    // And the page doesn't ask for it, so the plugin never says what it makes of it now.
    const compiler = await start();
    try {
      const page = await new Page(compiler, true).load(['src/item.ts']);
      const fresh = await open();
      try {
        assert.equal(page.modules.get('src/item.ts').code, (await new Page(fresh, true).load(['src/item.ts'])).modules.get('src/item.ts').code);
      } finally {
        fresh.close();
      }
    } finally {
      compiler.close();
    }
  } finally {
    restoreApp();
    fs.rmSync(at('plugin-cache'), {recursive: true});
  }
});

test('a first server reads no library and makes no hashes until its page is there', {skip}, async () => {
  const record = at('first/app.program');
  const compiler = await open({cache: new OutputCache(at('first'), 'test'), programRecord: record, activity: new ServerActivity(1000)});
  let asked = 0;
  const {analyzer} = compiler.session.options;
  compiler.session.options.analyzer = {...analyzer, closures: (...args) => (asked++, analyzer.closures(...args))};
  try {
    const page = await new Page(compiler).load();
    await page.contents();
    assert.deepEqual([asked, fs.existsSync(record)], [0, false]);
    await keep(compiler);
    assert.ok(asked > 0);
    await sleep(200);
    assert.ok(fs.existsSync(record), 'for the next one');
  } finally {
    compiler.close();
    fs.rmSync(at('first'), {recursive: true});
  }
});

test('what is kept after an edit is only what the edit cannot have changed', {skip}, async () => {
  const compiler = await openServer();
  const page = await new Page(compiler).load();
  const text = APP['src/word.ts'].replace('hello', 'bye');
  try {
    await page.edit('src/word.ts', text);
    await page.edit('src/card.ts', `${APP['src/card.ts']}// two\n`);
    await keep(compiler);
    await page.isFresh('in the server that was edited');
  } finally {
    compiler.close();
  }
  const next = await openServer();
  try {
    const after = await new Page(next).load();
    const served = servedAsKept(next);
    assert.ok(!served.includes('src/item.ts') && !served.includes('src/word.ts') && !served.includes('src/card.ts'), served.join());
    await after.isFresh('in the next one');
  } finally {
    next.close();
    restoreApp();
  }
  const last = await openServer();
  try {
    await (await new Page(last).load()).isFresh('once the edits are taken back');
  } finally {
    last.close();
  }
});

test('nothing is served as it was once a module changed without a report', {skip}, async () => {
  const compiler = await openServer();
  try {
    await compiler.session.closures();
    // As in a library outside Vite's root, which Vite doesn't watch before it has loaded it.
    save('src/more.module.ts', APP['src/more.module.ts'].replace('[More]', '[More, Rest]'));
    await sleep(300);
    const page = await new Page(compiler).load();
    assert.deepEqual(servedAsKept(compiler), []);
    await page.isFresh();
  } finally {
    compiler.close();
    restoreApp();
  }
});

test('a server keeps nothing it made while a module changed without a report', {skip}, async () => {
  await sleep(200);
  const inOther = () => open({cache: new OutputCache(at('unreported-cache'), 'test'), activity: new ServerActivity(1000)});
  const first = await inOther();
  try {
    await first.session.closures();
    save('src/more.module.ts', APP['src/more.module.ts'].replace('[More]', '[More, Rest]'));
    const page = new Page(first);
    // One that is reported doesn't vouch for the other.
    await page.edit('src/card.ts', `${APP['src/card.ts']}// two\n`);
    await keep(first);
  } finally {
    first.close();
    restoreApp();
  }
  const next = await inOther();
  try {
    await (await new Page(next).load()).isFresh();
  } finally {
    next.close();
  }
});

test('an edit that is undone while a module compiles leaves nothing for the next server', {skip}, async () => {
  await sleep(200);
  const inOther = () => open({cache: new OutputCache(at('undone-cache'), 'test'), activity: new ServerActivity(1000)});
  const first = await inOther();
  try {
    await new Page(first).load(MODULES.filter((file) => file !== 'src/item.ts'));
    const page = new Page(first, true);
    await page.edit('src/word.ts', APP['src/word.ts'].replace('hello', 'bye'));
    // Held until the edit is undone, and then the output is of a text nobody has any more.
    const {compile} = first;
    let go;
    const undone = new Promise((resolve) => (go = resolve));
    let isCompiled;
    const compiled = new Promise((resolve) => (isCompiled = resolve));
    first.compile = async function (...args) {
      const result = await compile.apply(this, args);
      isCompiled();
      await undone;
      return result;
    };
    const item = first.transform(at('src/item.ts'), APP['src/item.ts']);
    await compiled;
    first.compile = compile;
    await page.edit('src/word.ts', APP['src/word.ts']);
    go();
    assert.match((await item).code, /bye!/);
    await keep(first, []);
  } finally {
    first.close();
    restoreApp();
  }
  const next = await inOther();
  try {
    await (await new Page(next).load()).isFresh();
  } finally {
    next.close();
  }
});

/** The page of these tests. The check wants the blocks of every other module too. */
const PAGE = ['src/card.ts'];

async function blocksOf(compiler) {
  const files = MODULES.filter((file) => fs.existsSync(at(file)));
  const blocks = await compiler.typeCheckBlocks(files.map(at));
  return Object.fromEntries(files.map((file) => [file, blocks.get(at(file)) ?? null]));
}

async function freshBlocks() {
  const fresh = await open();
  try {
    return await blocksOf(fresh);
  } finally {
    fresh.close();
  }
}

const heldBlocks = ({blocks}) => [...blocks.held.keys()].map((file) => path.relative(root, file)).sort();

/** Runs a server until it has kept the blocks of the whole program. */
async function keepBlocks() {
  await sleep(200);
  const compiler = await openServer();
  try {
    await new Page(compiler, true).load(PAGE);
    await blocksOf(compiler);
    for (let i = 0; i < 100 && compiler.blocks.stored.size < MODULES.length; i++) {
      await sleep(100);
    }
    assert.equal(compiler.blocks.stored.size, MODULES.length);
  } finally {
    compiler.close();
  }
}

test('the blocks of files outside the page are kept, and none of them is analyzed', {skip}, async (t) => {
  await keepBlocks();
  const expected = await freshBlocks();
  assert.ok(Object.values(expected).filter(Boolean).length > 2);

  await t.test('by the next server', async () => {
    const compiler = await openServer();
    const asked = [];
    const {hybrid, typeCheckHybrid} = compiler;
    for (const [name, ngp] of Object.entries({hybrid, typeCheckHybrid})) {
      const {getTcbForFile} = ngp;
      ngp.getTcbForFile = (file) => (asked.push([name, file]), getTcbForFile.call(ngp, file));
    }
    try {
      await new Page(compiler, true).load(PAGE);
      assert.deepEqual(await blocksOf(compiler), expected);
      assert.deepEqual(asked, []);
      assert.deepEqual(heldBlocks(compiler), MODULES.filter((file) => !PAGE.includes(file)).sort());
      // Nothing is left to write.
      assert.equal(compiler.blocks.stored.size, MODULES.length);
    } finally {
      compiler.close();
    }
  });

  for (const [name, {file, edit}] of Object.entries(EDITS)) {
    await t.test(`and are right after an edit: ${name}`, async () => {
      const compiler = await openServer();
      const page = await new Page(compiler, true).load(PAGE);
      try {
        await blocksOf(compiler);
        await page.edit(file, edit(APP[file]));
        assert.deepEqual(await blocksOf(compiler), await freshBlocks(), 'after the edit');
        await page.edit('src/item.ts', APP['src/item.ts'].replace('@Input() name', '@Input({required: true}) name'));
        assert.deepEqual(await blocksOf(compiler), await freshBlocks(), 'after another');
      } finally {
        compiler.close();
        restoreApp();
      }
    });

    await t.test(`and are right when it changed while no server ran: ${name}`, async () => {
      save(file, edit(APP[file]));
      const compiler = await openServer();
      try {
        await new Page(compiler, true).load(PAGE);
        assert.deepEqual(await blocksOf(compiler), await freshBlocks());
      } finally {
        compiler.close();
        restoreApp();
      }
    });
  }
});

test('a block made after an edit is kept only for files the edit cannot have changed', {skip}, async () => {
  await sleep(200);
  const compiler = await openServer();
  const page = await new Page(compiler, true).load(PAGE);
  try {
    await page.edit('src/word.ts', APP['src/word.ts'].replace('hello', 'bye'));
    await page.edit('src/list.html', `${APP['src/list.html']}<x-item />`);
    await blocksOf(compiler);
    const {stored} = compiler.blocks;
    stored.clear();
    for (let i = 0; i < 100 && !stored.size; i++) {
      await sleep(100);
    }
    // The others read the word, or are declared with a component that does.
    assert.deepEqual([...stored].map((file) => path.relative(root, file)).sort(), ['src/card.ts', 'src/more.module.ts']);
  } finally {
    compiler.close();
    restoreApp();
  }
  const next = await openServer();
  try {
    assert.deepEqual(await blocksOf(next), await freshBlocks());
  } finally {
    next.close();
  }
});
