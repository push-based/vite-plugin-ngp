// Edits after which ngp's analyzer forgets a module without saying so (`confirm` in src/compiler.ts):
// of an NgModule, and of many files at once, renames among them, as from a `git switch`. Whatever a page
// still has afterwards has to be what a new compiler makes, and a page that has nothing stale isn't
// reloaded. Run `pnpm build` first; needs an ngp toolchain build with the native engine.

import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from './paths.mjs';
import {test} from 'node:test';
import {setTimeout as sleep} from 'node:timers/promises';
import {NgpCompiler} from '../dist/compiler.js';
import {toolchain} from './fixture.mjs';

const tmp = path.join(import.meta.dirname, '.tmp');
fs.mkdirSync(tmp, {recursive: true});

/**
 * Three NgModules, each with two components and everything the one before it exports, and four pages
 * that import one each. `renamed` is a component whose file has another name, and the files in
 * `edited` have one more property in their class.
 */
function app(renamed = '', edited = []) {
  const nameOf = (file) => (file === renamed ? `${file}-b` : file);
  const body = (file) => (edited.includes(file) ? ' more = 1; ' : '');
  const files = {};
  for (const i of [0, 1, 2, 3, 4, 5]) {
    const other = `<x-c${i ^ 1} />`;
    files[nameOf(`c${i}`)] = `import {Component} from '@angular/core';\n@Component({selector: 'x-c${i}', standalone: false, template: '${other}'})\nexport class C${i} {${body(`c${i}`)}}\n`;
  }
  for (const i of [0, 1, 2]) {
    const own = [2 * i, 2 * i + 1];
    const imports = own.map((c) => `import {C${c}} from './${nameOf(`c${c}`)}';\n`).join('') + (i ? `import {M${i - 1}} from './m${i - 1}';\n` : '');
    const [declared, before] = [own.map((c) => `C${c}`).join(), i ? `M${i - 1}` : ''];
    files[`m${i}`] = `import {NgModule} from '@angular/core';\n${imports}@NgModule({declarations: [${declared}], imports: [${before}], exports: [${declared}, ${before}]})\nexport class M${i} {${body(`m${i}`)}}\n`;
  }
  for (const i of [0, 1, 2, 3]) {
    const elements = Array.from({length: 2 * (i % 3) + 2}, (_, c) => `<x-c${c} />`).join('');
    files[`page${i}`] = `import {Component} from '@angular/core';\nimport {M${i % 3}} from './m${i % 3}';\n@Component({selector: 'x-page${i}', imports: [M${i % 3}], template: '${elements}'})\nexport class Page${i} {}\n`;
  }
  files['main'] = Object.keys(files).map((file) => `import './${file}';\n`).join('');
  return Object.fromEntries(Object.entries(files).map(([file, text]) => [`${file}.ts`, text]));
}

const BEFORE = app();
const AFTER = app('c1', ['c0', 'c4', 'm1']);
const GONE = 'c1.ts';
const ORDERS = {
  'the new file, then another component': ['c1-b.ts', 'c4.ts', 'c0.ts', 'm0.ts', 'm1.ts', 'c1.ts', 'main.ts'],
  'the new file, then an NgModule': ['c1-b.ts', 'm1.ts', 'c1.ts', 'c0.ts', 'main.ts', 'm0.ts', 'c4.ts'],
  'the new file last': ['main.ts', 'c0.ts', 'c4.ts', 'm1.ts', 'm0.ts', 'c1-b.ts', 'c1.ts'],
  'the deleted file first': ['c1.ts', 'main.ts', 'c0.ts', 'c1-b.ts', 'm1.ts', 'c4.ts', 'm0.ts'],
  'what imports it first': ['m0.ts', 'main.ts', 'c1-b.ts', 'c0.ts', 'c4.ts', 'm1.ts', 'c1.ts'],
};

/** A compiler with every module of `files` compiled, and what a page has of them. */
async function start(t, files, options = {}) {
  const root = fs.mkdtempSync(path.join(tmp, 'many-edits-'));
  const at = (file) => path.join(root, 'src', file);
  const disk = {...files};
  const write = (file, text) => {
    text === null ? fs.rmSync(at(file)) : fs.writeFileSync(at(file), text);
    text === null ? delete disk[file] : (disk[file] = text);
  };
  fs.mkdirSync(path.join(root, 'src'));
  Object.entries(files).forEach(([file, text]) => write(file, text));
  const tsconfig = path.join(root, 'tsconfig.json');
  fs.writeFileSync(tsconfig, JSON.stringify({compilerOptions: {target: 'ES2022', module: 'preserve', moduleResolution: 'bundler', strict: true}, files: ['src/main.ts']}));
  const found = [];
  const compilers = [];
  const open = async () => {
    // A file as young as the compiler could have changed after it was read.
    await sleep(20);
    const all = {toolchainDir: toolchain, tsconfig, analyzerTsconfig: tsconfig, engine: 'native', enableHmr: true, programRecord: path.join(root, `record-${compilers.length}`), ...options};
    const compiler = await NgpCompiler.create({...all, onFoundStale: (stale) => found.push(...stale.map((file) => path.basename(file)))});
    compilers.push(compiler);
    return compiler;
  };
  t.after(() => {
    compilers.forEach((compiler) => compiler.close());
    fs.rmSync(root, {recursive: true});
  });
  const compile = async (compiler, file) => {
    const result = await compiler.transform(at(file), fs.readFileSync(at(file), 'utf8'));
    return {code: result?.code, diagnostics: result?.diagnostics};
  };
  const modules = () => Object.keys(disk).filter((file) => file.endsWith('.ts'));

  const compiler = await open();
  const served = new Map();
  const drop = (stale) => stale.forEach((file) => served.delete(path.basename(file)));
  const load = async () => {
    drop(found);
    for (const file of modules().filter((file) => !served.has(file))) {
      served.set(file, await compile(compiler, file));
    }
  };
  await load();
  return {
    at,
    compiler,
    found,
    served,
    write,
    load,
    /** As `hotUpdate` tells the compiler of an edit that's on disk. */
    async tell(file) {
      if (!(file in disk)) {
        const stale = await compiler.remove(at(file));
        compiler.told(stale);
        drop([file, ...stale]);
        return;
      }
      const {stale} = await compiler.update(at(file), disk[file], 'watcher');
      compiler.keep(stale.filter((f) => f !== at(file)));
      const affected = await compiler.affected(at(file), stale);
      compiler.told(affected);
      drop([file, ...affected]);
    },
    async isFresh() {
      const files = modules().map(at);
      const blocks = await compiler.typeCheckBlocks(files);
      drop(found);
      const fresh = await open();
      for (const file of modules()) {
        assert.deepEqual(served.get(file) ?? (await compile(compiler, file)), await compile(fresh, file), `${file}${served.has(file) ? ', which the page kept' : ''}`);
      }
      assert.deepEqual([...blocks].toSorted(), [...(await fresh.typeCheckBlocks(files))].toSorted());
    },
  };
}

const SWITCH = Object.entries({...AFTER, [GONE]: null}).filter(([file, text]) => BEFORE[file] !== text);

for (const [what, order] of Object.entries(ORDERS)) {
  test(`a file renamed with other edits, ${what}, leaves nothing as it was`, async (t) => {
    const page = await start(t, BEFORE);
    SWITCH.forEach(([file, text]) => page.write(file, text));
    for (const file of order) {
      await page.tell(file);
    }
    await page.isFresh();
  });
}

test('a file renamed behind an index file, with no edit of an NgModule, leaves nothing as it was', async (t) => {
  /** The NgModules have their components from one file, which has the only import of each. */
  const indexed = (files, name) => {
    const own = Object.entries(files).map(([file, text]) => [file, /^(m|page)/.test(file) ? text.replace(/'\.\/c\d(-b)?'/g, `'./index'`) : text]);
    return {...Object.fromEntries(own), 'index.ts': [0, 1, 2, 3, 4, 5].map((i) => `export {C${i}} from './c${i === 1 ? name : i}';\n`).join('')};
  };
  const [before, after] = [indexed(BEFORE, '1'), indexed(app('c1'), '1-b')];
  for (const order of [['c1-b.ts', 'index.ts', GONE, 'main.ts'], ['c1-b.ts', GONE, 'main.ts', 'index.ts'], ['main.ts', 'c1-b.ts', 'index.ts', GONE]]) {
    await t.test(order.join(', '), async (t) => {
      const page = await start(t, before);
      order.forEach((file) => page.write(file, after[file] ?? null));
      for (const file of order) {
        await page.tell(file);
        // The page asks in the middle, and the analyzer looks up its imports with one of the files gone.
        if (file === 'c1-b.ts') {
          await page.load();
        }
      }
      await page.isFresh();
    });
  }
});

const ngModule = (name, declared, imported = '') =>
  `import {NgModule} from '@angular/core';\n${declared.map((c) => `import {C${c}} from './c${c}';\n`).join('')}${imported && `import {${imported}} from './${imported.toLowerCase()}';\n`}@NgModule({declarations: [${declared.map((c) => `C${c}`)}], imports: [${imported}], exports: [${[...declared.map((c) => `C${c}`), imported].filter(Boolean)}]})\nexport class ${name} {}\n`;
const declared = (i, template) => `import {Component} from '@angular/core';\n@Component({selector: 'x-c${i}', standalone: false, template: '${template}'})\nexport class C${i} {}\n`;
const standalone = (name, imported, template) =>
  `import {Component} from '@angular/core';\n${imported.map((name) => `import {${name}} from './${name.toLowerCase()}';\n`).join('')}@Component({selector: 'x-${name.toLowerCase()}', imports: [${imported}], template: '${template}'})\nexport class ${name} {}\n`;

/** `C1` is in `M0`, which `M1` has too. */
const MOVING = {
  'c0.ts': declared(0, '<x-c1 />'),
  'c1.ts': declared(1, ''),
  'c2.ts': declared(2, '<x-c1 />'),
  'm0.ts': ngModule('M0', [0, 1]),
  'm1.ts': ngModule('M1', [2], 'M0'),
  'page0.ts': standalone('Page0', ['M0'], '<x-c0 /><x-c1 />'),
  'page1.ts': standalone('Page1', ['M1'], '<x-c1 /><x-c2 />'),
  'main.ts': `import './page0';\nimport './page1';\n`,
};

/** What `m0.ts` and `m1.ts` declare, in files of their own. Nothing in those says so. */
const listed = (list) => {
  const own = (i, declared) => ({
    [`list${i}.ts`]: `${declared.map((c) => `import {C${c}} from './c${c}';\n`).join('')}${list(declared.map((c) => `C${c}`))}\n`,
  });
  const inModule = (i) => MOVING[`m${i}.ts`].replace('@NgModule', `import {LIST} from './list${i}';\n@NgModule`).replace(/declarations: \[.*?\]/, 'declarations: LIST').replace(/exports: \[(C\d,?)*/, 'exports: [LIST, ').replace(/import \{C.*\n/g, '');
  return {
    files: {...MOVING, 'm0.ts': inModule(0), 'm1.ts': inModule(1), ...own(0, [0, 1]), ...own(1, [2])},
    edits: [Object.entries(own(1, [1, 2]))[0], Object.entries(own(0, [0]))[0]],
  };
};
const MOVES = {
  'in the NgModules': {files: MOVING, edits: [['m1.ts', ngModule('M1', [1, 2], 'M0')], ['m0.ts', ngModule('M0', [0])]]},
  'in lists they import': listed((names) => `export const LIST = [${names}];`),
  // Pages that don't name what moves.
  'in lists, with lazy pages': (({files, edits}) => ({files: {...files, 'page0.ts': standalone('Page0', ['M0'], '<x-c0 />')}, edits}))(listed((names) => `export const LIST = [${names}];`)),
};

for (const [where, {files, edits}] of Object.entries(MOVES)) {
  test(`a component that moves to another NgModule ${where}, one save at a time, leaves nothing as it was`, async (t) => {
    for (const order of [edits, edits.toReversed()]) {
      await t.test(`${order[0][0]} first`, async (t) => {
        const page = await start(t, files);
        for (const [file, text] of order) {
          page.write(file, text);
          await page.tell(file);
          await page.load();
          // What the timer does a moment later. The next edit comes long after.
          await page.compiler.confirm();
          await page.load();
          page.compiler.burst.endedAt = -Infinity;
        }
        await page.isFresh();
      });
    }
  });
}

test('a module the analyzer forgot has the errors of its new scope when it is compiled again', async (t) => {
  const {compiler, at, write, tell} = await start(t, MOVING);
  write('c1.ts', `// A line more.\n${MOVING['c1.ts']}`);
  await tell('c1.ts');
  const page = () => compiler.transform(at('page1.ts'), MOVING['page1.ts']);
  // Before the components it uses, whose templates ngp would tell its own copy of the page's by.
  assert.deepEqual((await page()).diagnostics, []);
  const {analyzer} = compiler;
  compiler.analyzer = new Proxy(analyzer, {
    get(target, key) {
      const value = target[key];
      return key === 'updateFileContent' ? async (files) => (await target.updateFileContent(files)).filter((file) => path.basename(file) !== 'page1.ts') : typeof value === 'function' ? value.bind(target) : value;
    },
  });
  // Without M0, which has the first component.
  write('m1.ts', ngModule('M1', [2]));
  await tell('m1.ts');
  assert.deepEqual((await page()).diagnostics.map(({code}) => code), [8001]);
});

test('a module that Vite read just before an edit is compiled as the edit left it', async (t) => {
  const page = await start(t, MOVING);
  const file = page.at('page0.ts');
  const long = MOVING['page0.ts'].replace("template: '", "template: '<p>longer</p>");
  for (const [older, newer] of [[MOVING['page0.ts'], long], [long, MOVING['page0.ts']], [MOVING['page0.ts'], `export const more = 1;\n${long}`]]) {
    const readAt = performance.now();
    page.write('page0.ts', newer);
    await page.compiler.update(file, newer, 'watcher');
    const {code} = await page.compiler.transform(file, older, readAt);
    assert.equal(code, (await page.compiler.transform(file, newer, performance.now())).code);
  }
});

test('a module that another plugin alters keeps its text, though Vite read it just before an edit', async (t) => {
  const page = await start(t, MOVING);
  const file = page.at('page0.ts');
  const alter = (code) => `${code}export const altered = true;\n`;
  await page.compiler.transform(file, alter(MOVING['page0.ts']), performance.now());
  const readAt = performance.now();
  const newer = MOVING['page0.ts'].replace('<x-c0 />', '<x-c1 />');
  page.write('page0.ts', newer);
  await page.compiler.update(file, newer, 'watcher');
  assert.match((await page.compiler.transform(file, alter(MOVING['page0.ts']), readAt)).code, /altered/);
});

test('a module that another plugin alters keeps its text when it was asked for more than once', async (t) => {
  const page = await start(t, MOVING);
  const file = page.at('page0.ts');
  const alter = (code) => `${code}export const altered = true;\n`;
  // The second time the compiler has that text already.
  await page.compiler.transform(file, alter(MOVING['page0.ts']), performance.now());
  await page.compiler.transform(file, alter(MOVING['page0.ts']), performance.now());
  const readAt = performance.now();
  const newer = MOVING['page0.ts'].replace('<x-c0 />', '<x-c1 />');
  page.write('page0.ts', newer);
  await page.compiler.update(file, newer, 'watcher');
  assert.match((await page.compiler.transform(file, alter(MOVING['page0.ts']), readAt)).code, /altered/);
  // And after the edit, with what the plugin makes of the new text.
  await page.compiler.transform(file, alter(newer), performance.now());
  await page.compiler.transform(file, alter(newer), performance.now());
  const again = performance.now();
  page.write('page0.ts', MOVING['page0.ts']);
  await page.compiler.update(file, MOVING['page0.ts'], 'watcher');
  assert.match((await page.compiler.transform(file, alter(newer), again)).code, /altered/);
});

test('a module that another plugin made of the last save keeps its text, though the watcher told of the save in the meantime', async (t) => {
  const page = await start(t, MOVING);
  const file = page.at('page0.ts');
  const newer = `${MOVING['page0.ts']}export const saved = true;\n`;
  page.write('page0.ts', newer);
  const readAt = performance.now();
  await page.compiler.update(file, newer, 'watcher');
  const altered = `export const altered = true;\n${newer}`;
  const {code} = await page.compiler.transform(file, altered, readAt, newer);
  assert.match(code, /altered/);
  assert.equal(code, (await page.compiler.transform(file, altered, performance.now(), newer)).code);
});

test('a file whose save is reported while its request waits for another edit is compiled as saved', async (t) => {
  const page = await start(t, MOVING);
  const [file, other] = [page.at('page0.ts'), page.at('page1.ts')];
  const older = MOVING['page0.ts'];
  await page.compiler.transform(file, older, performance.now(), older);
  const readAt = performance.now();
  const held = Promise.withResolvers();
  const first = page.compiler.update(other, held.promise, 'watcher');
  const request = page.compiler.transform(file, older, readAt, older);
  await new Promise((resolve) => setTimeout(resolve, 50));
  page.write('page0.ts', SAVES[1]);
  const told = page.compiler.update(file, SAVES[1], 'watcher');
  held.resolve(MOVING['page1.ts']);
  await Promise.all([first, told]);
  assert.equal((await request).code, (await page.compiler.transform(file, SAVES[1], performance.now(), SAVES[1])).code);
});

test('a file whose save is reported while the analyzer works on its request is compiled as saved', async (t) => {
  const page = await start(t, MOVING);
  const file = page.at('page0.ts');
  const older = MOVING['page0.ts'];
  await page.compiler.transform(file, older, performance.now(), older);
  const readAt = performance.now();
  const {forgetUntold} = page.compiler;
  let told;
  // The first step after the request has its place among the edits.
  page.compiler.forgetUntold = function (name) {
    forgetUntold.call(this, name);
    if (!told) {
      page.write('page0.ts', SAVES[1]);
      told = this.update(file, SAVES[1], 'watcher');
    }
  };
  const {code} = await page.compiler.transform(file, older, readAt, older);
  await told;
  assert.equal(code, (await page.compiler.transform(file, SAVES[1], performance.now(), SAVES[1])).code);
});

/** Other saves of `page0.ts`, longer than the first: what the analyzer says of one doesn't fit another. */
const SAVES = ['<p>longer</p>', '<p>the longest of all</p>'].map((more) => `export const more = 1;\n${MOVING['page0.ts'].replace("template: '", `template: '${more}`)}`);

/** How a file that nobody rewrites can come to the compiler with another text than the one it knows. */
const UNTOLD = {
  'a file that was saved before a page first asked for it': async (page) => {
    // The analyzer may have read it before that save, so the compiler can't go by what's on disk.
    page.write('late.ts', SAVES[0].replace('Page0', 'Late'));
    await page.compiler.transform(page.at('late.ts'), SAVES[0].replace('Page0', 'Late'), performance.now());
    return 'late.ts';
  },
  'a file that Vite read after a save, before the watcher told of it': async (page) => {
    page.write('page0.ts', SAVES[0]);
    await page.compiler.transform(page.at('page0.ts'), SAVES[0], performance.now());
    await page.compiler.update(page.at('page0.ts'), SAVES[0], 'watcher');
    return 'page0.ts';
  },
};

for (const [name, load] of Object.entries(UNTOLD)) {
  test(`${name} is compiled as the next edit left it when Vite read it just before`, async (t) => {
    const page = await start(t, MOVING);
    const name = await load(page);
    const file = page.at(name);
    const [older, newer] = SAVES.map((text) => text.replace('Page0', name === 'late.ts' ? 'Late' : 'Page0'));
    const readAt = performance.now();
    page.write(name, newer);
    await page.compiler.update(file, newer, 'watcher');
    const {code} = await page.compiler.transform(file, older, readAt);
    assert.equal(code, (await page.compiler.transform(file, newer, performance.now())).code);
  });
}

test('a module that another plugin alters no more is compiled as the next edit left it when Vite read it just before', async (t) => {
  const page = await start(t, MOVING);
  const file = page.at('page0.ts');
  await page.compiler.transform(file, `${MOVING['page0.ts']}export const altered = true;\n`, performance.now());
  // The plugin leaves this one as it is.
  page.write('page0.ts', SAVES[0]);
  await page.compiler.update(file, SAVES[0], 'watcher');
  await page.compiler.transform(file, SAVES[0], performance.now());
  const readAt = performance.now();
  page.write('page0.ts', SAVES[1]);
  await page.compiler.update(file, SAVES[1], 'watcher');
  const {code} = await page.compiler.transform(file, SAVES[0], readAt);
  assert.equal(code, (await page.compiler.transform(file, SAVES[1], performance.now())).code);
});

test('a compiler that was closed in the middle reports nothing', async (t) => {
  const page = await start(t, BEFORE);
  const {compiler} = page;
  const {isDifferent} = compiler;
  // As a restart of the dev server does: the page is another compiler's by then.
  compiler.isDifferent = async function (from) {
    const answer = await isDifferent.call(this, from);
    this.close();
    return answer;
  };
  SWITCH.forEach(([file, text]) => page.write(file, text));
  for (const file of ORDERS['the new file, then another component']) {
    await page.tell(file);
  }
  page.found.length = 0;
  await compiler.confirm().catch(() => {});
  assert.ok(compiler.isClosed);
  await sleep(500);
  assert.deepEqual(page.found, []);
});

test('an edit that leaves the rest of the page as it is finds nothing stale', async (t) => {
  const files = {
    ...MOVING,
    'page0.ts': standalone('Page0', ['M0'], '').replace(/template: ''/, `templateUrl: './page0.html'`),
    'page0.html': '<x-c0 />',
    // With a warning: an import that no template uses.
    'page2.ts': standalone('Page2', ['Page0'], 'none'),
    // An NgModule with a component of its own beside it.
    'both.ts': `import {Component, NgModule} from '@angular/core';\n@Component({selector: 'x-both', standalone: false, template: '<i>one</i>'})\nexport class Both {}\n@NgModule({declarations: [Both], exports: [Both]})\nexport class BothModule {}\n`,
    'page3.ts': `import {Component} from '@angular/core';\nimport {BothModule} from './both';\n@Component({selector: 'x-page3', imports: [BothModule], templateUrl: './page3.html'})\nexport class Page3 {}\n`,
    'page3.html': '<x-both />',
    'main.ts': `import './page0';\nimport './page1';\nimport './page2';\nimport './page3';\n`,
  };
  for (const options of [{}, {programRecord: undefined}]) {
    await t.test('programRecord' in options ? 'without a program' : 'with a program', async (t) => {
      const page = await start(t, files, options);
      const {compiler, at, write} = page;
      /** An edit that the page gets in place. */
      const editInPlace = async (file, from, to, owner) => {
        const text = fs.readFileSync(at(file), 'utf8').replace(from, to);
        write(file, text);
        const {stale} = await compiler.update(at(file), text, 'watcher');
        compiler.keep(stale.filter((f) => f !== at(file)));
        compiler.told([at(owner ?? file)]);
        // The update for the page is made of this.
        await compiler.analyzer.getMetadataForFile(at(owner ?? file));
      };
      // Two templates, which nothing has asked for by name before.
      await editInPlace('page0.html', '<x-c0 />', '<x-c0 /><x-c1 />', 'page0.ts');
      await editInPlace('page3.html', '<x-both />', '<x-both /><x-both />', 'page3.ts');
      await compiler.confirm();
      // The NgModule's file, for its component's template. Page3 has its own edit already.
      await editInPlace('both.ts', '<i>one', '<i>two');
      await compiler.confirm();
      // While a module is being compiled.
      write('m0.ts', `${files['m0.ts']}// A comment.\n`);
      await page.tell('m0.ts');
      const {compile} = compiler;
      const begun = Promise.withResolvers();
      const confirmed = Promise.withResolvers();
      compiler.compile = async (...args) => {
        begun.resolve();
        await confirmed.promise;
        return compile.apply(compiler, args);
      };
      const compiling = ['page1.ts', 'm0.ts', 'm1.ts'].map((file) => compiler.transform(at(file), fs.readFileSync(at(file), 'utf8')));
      await begun.promise;
      await compiler.confirm();
      confirmed.resolve();
      await Promise.all(compiling);
      delete compiler.compile;
      // With a new file.
      write('new.ts', 'export const one = 1;\n');
      await page.tell('new.ts');
      write('main.ts', `${files['main.ts']}// A comment.\n`);
      await page.tell('main.ts');
      await compiler.confirm();
      await compiler.confirm();
      assert.deepEqual(page.found, []);
    });
  }
});

test('the second report of an edit that the page got in place has nothing stale', async (t) => {
  const page = await start(t, {...MOVING, 'page2.ts': standalone('Page2', ['Page0'], '<x-page0 />'), 'main.ts': `import './page1';\nimport './page2';\n`});
  const text = MOVING['page0.ts'].replace('<x-c0 />', '<x-c0 /><x-c0 />');
  page.write('page0.ts', text);
  const {stale} = await page.compiler.update(page.at('page0.ts'), text, 'watcher');
  assert.ok(stale.includes(page.at('page2.ts')));
  page.compiler.keep([page.at('page2.ts')]);
  assert.deepEqual((await page.compiler.update(page.at('page0.ts'), text, 'watcher')).stale, []);
  // It's still owed: an edit of something else hands it out.
  page.write('c2.ts', `${MOVING['c2.ts']}// A comment.\n`);
  assert.ok((await page.compiler.update(page.at('c2.ts'), `${MOVING['c2.ts']}// A comment.\n`, 'watcher')).stale.includes(page.at('page2.ts')));
});

/** Resolves to what `work` does, or to 'stuck' after a while. */
const orStuck = (work, after = 20_000) => Promise.race([work, new Promise((resolve) => setTimeout(resolve, after, 'stuck').unref())]);

test('a question between the last two of many edits is answered', async (t) => {
  const page = await start(t, BEFORE);
  const {analyzer} = page.compiler;
  const edit = (file, more) => {
    analyzer.expectMore(more);
    return analyzer.updateFileContent([{filePath: page.at(file), content: `${BEFORE[file]}// One more line.\n`}]);
  };
  /** Lets what was asked get to where it waits, and the engine's threads to nothing. */
  const begin = async (work) => {
    for (let i = 0; i < 20; i++) {
      await null;
    }
    return {work};
  };
  await edit('c0.ts', false);
  const first = await begin(analyzer.prepareMetadata(page.at('page0.ts')));
  const earlier = edit('c2.ts', true);
  // It waits for that edit, and the last edit for it. So the last question comes behind the last edit.
  const second = await begin(analyzer.prepareMetadata(page.at('page1.ts')));
  await earlier;
  const last = edit('c4.ts', false);
  const third = await begin(analyzer.prepareMetadata(page.at('page2.ts')));
  assert.notEqual(await orStuck(Promise.all([first.work, second.work, last, third.work])), 'stuck');
});

test('a question in the middle of many edits is answered', async (t) => {
  const page = await start(t, BEFORE);
  const files = Object.keys(BEFORE).filter((file) => file !== 'main.ts');
  const done = (async () => {
    for (let round = 0; round < 15; round++) {
      // New ones, which make the program look up every import again.
      const names = [...files, ...Array.from({length: 4}, (_, i) => `new-${round}-${i}.ts`)];
      names.forEach((file) => page.write(file, `${BEFORE[file] ?? ''}export const round${round} = ${round};\n`));
      let isOver = false;
      const edits = Promise.all(names.map((file) => page.tell(file))).then(() => (isOver = true));
      const questions = [];
      for (let i = 0; !isOver; i++) {
        questions.push(page.compiler.analyzer.prepareMetadata(page.at(files[i % files.length])).catch(() => {}));
        await new Promise((resolve) => setImmediate(resolve));
      }
      await Promise.all([edits, ...questions]);
    }
    return 'done';
  })();
  assert.equal(await orStuck(done, 60_000), 'done');
  await page.isFresh();
});
