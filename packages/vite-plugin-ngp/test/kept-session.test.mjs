// A dev server serves the modules the last one served without analyzing them (src/kept-session.ts;
// decision 157 in docs/decisions.md). What it then can't know is what an edit changes. These start a
// compiler on what another one kept, make one edit, ask again for the modules it reports, as Vite
// does, and compare the whole page with a compiler that starts from nothing: the same code,
// diagnostics and type-check blocks. Run `pnpm build` first; needs an ngp toolchain build.

import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {after, before, test} from 'node:test';
import {setTimeout as sleep} from 'node:timers/promises';
import {NgpCompiler} from '../dist/compiler.js';
import {OutputCache} from '../dist/output-cache.js';
import {ServerActivity} from '../dist/type-check.js';
import {toolchain} from './fixture.mjs';

const tmp = path.join(import.meta.dirname, '.tmp');
fs.mkdirSync(tmp, {recursive: true});
const skip = process.platform === 'win32' && 'the native engine reads the whole program on Windows';

const component = (name, more, body = '', imports = '') =>
  `import {Component, Input} from '@angular/core';\n${imports}@Component({selector: 'x-${name.toLowerCase()}', ${more}})\nexport class ${name} {${body}}\n`;

const APP = {
  'src/main.ts': `import {Shell} from './shell';\nexport const app = Shell;\n`,
  'src/shell.ts': component('Shell', `imports: [ListModule, Card], templateUrl: './shell.html'`, '', `import {Card} from './card';\nimport {ListModule} from './list.module';\n`),
  'src/shell.html': `<x-card [size]="1">@if (true) {<b>in</b>}</x-card><x-list />\n`,
  // Standalone, with a slot, and a style that reads another file.
  'src/card.ts': component('Card', `templateUrl: './card.html', styles: ['@use palette;']`, ` @Input() size = 0; `),
  'src/card.html': `<i>{{ size }}</i><ng-content select="b" />\n`,
  'src/palette.txt': `b { color: red }`,
  // Declared by an NgModule, which sets their scope.
  'src/list.module.ts': `import {NgModule} from '@angular/core';\nimport {Item} from './item';\nimport {List} from './list';\nimport {Mark} from './mark';\nimport {MoreModule} from './more.module';\n@NgModule({declarations: [List, Item, Mark], imports: [MoreModule], exports: [List]})\nexport class ListModule {}\n`,
  'src/list.ts': component('List', `standalone: false, templateUrl: './list.html'`, ` names = ['a']; `),
  'src/list.html': `<x-item mark *ngFor="let name of names" [name]="name" />\n`,
  'src/item.ts': component('Item', `standalone: false, template: '{{ name }} ' + TITLE`, ` @Input() name = ''; `, `import {TITLE} from './title';\n`),
  'src/title.ts': `import {WORD} from './word';\nexport const TITLE = WORD + '!';\n`,
  'src/word.ts': `export const WORD = 'hello';\n`,
  'src/more.module.ts': `import {NgModule} from '@angular/core';\nimport {More, Rest} from './more';\n@NgModule({declarations: [More, Rest], exports: [More]})\nexport class MoreModule {}\n`,
  'src/more.ts': `import {Directive} from '@angular/core';\n@Directive({selector: '[more]', standalone: false})\nexport class More {}\n@Directive({selector: '[rest]', standalone: false})\nexport class Rest {}\n`,
  'src/mark.ts': `import {Directive} from '@angular/core';\n@Directive({selector: '[mark]', standalone: false})\nexport class Mark {}\n`,
};

const root = path.join(tmp, `kept-session-${process.pid}`);
const at = (file) => path.join(root, file);
const MODULES = Object.keys(APP).filter((file) => file.endsWith('.ts'));
const cache = () => new OutputCache(at('cache'), 'test');
const save = (file, text) => {
  fs.mkdirSync(path.dirname(at(file)), {recursive: true});
  text === null ? fs.rmSync(at(file)) : fs.writeFileSync(at(file), text);
};

/** What `inlineStyleLanguage` does, with a file it reads. */
const preprocessInlineStyle = async ({css}) =>
  css.includes('palette') ? {css: fs.readFileSync(at('src/palette.txt'), 'utf8'), dependencies: [at('src/palette.txt')]} : {css, dependencies: []};

async function open(options = {}) {
  const tsconfig = at('tsconfig.json');
  return NgpCompiler.create({toolchainDir: toolchain, engine: 'native', tsconfig, analyzerTsconfig: tsconfig, enableHmr: true, programRecord: at('cache/app.program'), preprocessInlineStyle, ...options});
}
const openServer = () => open({cache: cache(), activity: new ServerActivity(1000)});

/** What Vite has of each module. */
class Page {
  modules = new Map();

  constructor(compiler, isPart = false) {
    this.compiler = compiler;
    this.isPart = isPart;
  }

  async load(files = MODULES.filter((file) => fs.existsSync(at(file)))) {
    await Promise.all(
      files.map(async (file) => {
        const result = await this.compiler.transform(at(file), fs.readFileSync(at(file), 'utf8'));
        const {cached, ...rest} = result ?? {};
        this.modules.set(file, rest);
      }),
    );
    return this;
  }

  /** An edit, as `hotUpdate` handles it. */
  async edit(file, text) {
    save(file, text);
    let stale;
    if (file.endsWith('.txt')) {
      stale = this.compiler.inlineStyleOwners(at(file));
    } else if (text === null) {
      stale = await this.compiler.remove(at(file));
      this.modules.delete(file);
    } else {
      ({stale} = await this.compiler.update(at(file), text, 'watcher'));
      stale = file.endsWith('.ts') ? [...(await this.compiler.affected(at(file), stale)), at(file)] : [...stale, await this.compiler.componentForTemplate(at(file))];
    }
    const names = [...new Set(stale)].filter(Boolean).map((path_) => path.relative(root, path_)).filter((name) => fs.existsSync(at(name)));
    // Vite asks again for what it has, so a file outside the page isn't compiled.
    await this.load(names.filter((name) => this.modules.has(name) || !this.isPart));
    return names;
  }

  async contents() {
    const files = [...this.modules.keys()].sort();
    const blocks = await this.compiler.typeCheckBlocks(files.map(at));
    return Object.fromEntries(files.map((file) => [file, {...this.modules.get(file), block: blocks.get(at(file)) ?? null}]));
  }

  /** Without what the page has it from. */
  async isFresh(message) {
    const fresh = await open();
    try {
      assert.deepEqual(await this.contents(), await (await new Page(fresh).load()).contents(), message);
    } finally {
      fresh.close();
    }
  }
}

const servedAsKept = ({session}) => [...session.served].map((file) => path.relative(root, file)).sort();

/** Runs a server until it has kept its page. */
async function keep(compiler) {
  const page = await new Page(compiler).load();
  const {session, keeper} = compiler;
  for (let i = 0; i < 200 && (keeper.running || session.hasNew); i++) {
    await sleep(100);
  }
  assert.ok(!keeper.running, 'the server never got quiet');
  return page;
}

function restoreApp() {
  for (const [file, text] of Object.entries(APP)) {
    if (!fs.existsSync(at(file)) || fs.readFileSync(at(file), 'utf8') !== text) {
      save(file, text);
    }
  }
}

before(async () => {
  if (skip) {
    return;
  }
  Object.entries(APP).forEach(([file, text]) => save(file, text));
  save('tsconfig.json', JSON.stringify({compilerOptions: {target: 'es2022', module: 'preserve', moduleResolution: 'bundler', strict: true}, files: ['src/main.ts']}));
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

/** Each is the first edit after a start, which is when the analyzer knows nothing. `changes` are modules it has to report. */
const EDITS = {
  'a comment': {file: 'src/card.ts', edit: (text) => `// one\n${text}`, changes: ['src/card.ts']},
  'an input under another name': {file: 'src/card.ts', edit: (text) => text.replaceAll('size', 'width'), changes: ['src/card.ts', 'src/shell.ts']},
  'another selector in an NgModule': {file: 'src/item.ts', edit: (text) => text.replace('x-item', 'y-item'), changes: ['src/item.ts', 'src/list.ts']},
  'a constant two files away from the decorator': {file: 'src/word.ts', edit: (text) => text.replace('hello', 'bye'), changes: ['src/item.ts']},
  'a declaration less in an NgModule': {file: 'src/list.module.ts', edit: (text) => text.replace(', Mark]', ']'), changes: ['src/list.module.ts']},
  'an export more in an NgModule that another imports': {file: 'src/more.module.ts', edit: (text) => text.replace('[More]', '[More, Rest]'), changes: ['src/more.module.ts', 'src/list.module.ts']},
  'a directive that becomes standalone': {file: 'src/mark.ts', edit: (text) => text.replace('false', 'true'), changes: ['src/mark.ts']},
  'a template': {file: 'src/list.html', edit: (text) => `${text}<x-item [name]="names[0]" />`, changes: ['src/list.ts']},
  'a template with an error': {file: 'src/card.html', edit: (text) => `${text}{{ none }`, changes: ['src/card.ts']},
  'a file that an inline style reads': {file: 'src/palette.txt', edit: () => 'b { color: blue }', changes: ['src/card.ts']},
  'a deleted file': {file: 'src/title.ts', edit: () => null, changes: ['src/item.ts']},
};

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
