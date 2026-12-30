// `fewFiles` (src/program.rs) against a compiler that takes its entry points from the tsconfig: the
// same metadata, code, update modules and type-check block for every file of a small NgModule app, at the start and
// after each edit, and every file whose metadata an edit changed reported as stale.
//
//   node --test toolchain/fullsend-napi/few-files.test.mjs     (after build-engines.sh fullsend-native)
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';

const here = import.meta.dirname;
const {FullSendCompiler} = createRequire(import.meta.url)(process.env.ENGINE ?? path.join(here, '../out/engines/fullsend-native/ng_fullsend.node'));
/** Where pnpm puts it, and where a hoisted install does. */
const angular = ['../../packages/vite-plugin-ngp/node_modules/@angular', '../../node_modules/@angular'].map((folder) => path.join(here, folder)).find(fs.existsSync);

const CREATED = 0, DELETED = 1, CHANGED = 2;
const ngModule = (name, declarations) =>
  `import {NgModule} from '@angular/core';\n${declarations.map(([cls, from]) => `import {${cls}} from '${from}';\n`).join('')}` +
  `@NgModule({declarations: [${declarations.map(([cls]) => cls).join(', ')}], exports: [${declarations.map(([cls]) => cls).join(', ')}]})\nexport class ${name} {}\n`;
const directive = (name) => `import {Directive} from '@angular/core';\n@Directive({selector: '[${name.toLowerCase()}]', standalone: false})\nexport class ${name} {}\n`;

const APP = {
  'src/main.ts': `import {App} from './app';\nimport type {Later} from './types';\nexport const app = App;\nexport const lazy = () => import('./lazy/routes');\nexport type L = Later;\n`,
  'src/types.ts': `export type Later = import('./typed.module').TypedModule;\n`,
  'src/typed.module.ts': ngModule('TypedModule', [['Typed', './typed']]),
  'src/typed.ts': directive('Typed'),
  'src/app.ts': `import {Component} from '@angular/core';\nimport {SharedModule} from '@shared';\n@Component({selector: 'app-root', imports: [SharedModule], templateUrl: './app.html'})\nexport class App {}\n`,
  'src/app.html': `<p highlight typed lazy></p>`,
  'src/lazy/routes.ts': `export const routes = [{path: '', loadChildren: () => import('./lazy.module').then((m) => m.LazyModule)}];\n`,
  'src/lazy/lazy.module.ts': ngModule('LazyModule', [['Lazy', './lazy']]),
  'src/lazy/lazy.ts': directive('Lazy'),
  'src/alone.ts': directive('Alone'),
  'src/unreached.module.ts': ngModule('UnreachedModule', [['Alone', './alone']]),
  'libs/shared/index.ts': `export * from './shared.module';\nexport * from './highlight';\n`,
  'libs/shared/shared.module.ts': ngModule('SharedModule', [['Highlight', './highlight']]),
  'libs/shared/highlight.ts': directive('Highlight'),
};

/** No NgModules: an update module then comes from the compiler's own project. */
const STANDALONE = {
  'src/main.ts': `import {App} from './app';\nexport const app = App;\nexport const lazy = () => import('./lazy');\n`,
  'src/app.ts': `import {Component} from '@angular/core';\nimport {Highlight} from './highlight';\nimport {Loop} from './loop';\n@Component({selector: 'app-root', imports: [Highlight, Loop], templateUrl: './app.html'})\nexport class App {}\n`,
  'src/app.html': `<p highlight plain>{{ 1 }}</p>@defer {<app-loop />}`,
  // Imports the component that imports it, so both are in one chunk.
  'src/loop.ts': `import {Component, forwardRef} from '@angular/core';\nimport {App} from './app';\n@Component({selector: 'app-loop', imports: [forwardRef(() => App)], template: '<app-root plain />'})\nexport class Loop {}\n@Component({selector: 'app-second', template: 'second'})\nexport class Second {}\n`,
  'src/lazy.ts': `import {Component} from '@angular/core';\n@Component({selector: 'app-lazy', template: '<p plain>lazy</p>', standalone: false})\nexport class Lazy {}\n`,
  'src/highlight.ts': `import {Directive} from '@angular/core';\n@Directive({selector: '[highlight]'})\nexport class Highlight {}\n`,
  'src/plain.ts': directive('Plain'),
};

function app(config, files = APP) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'few-files-')));
  const write = (file, text) => {
    fs.mkdirSync(path.dirname(path.join(root, file)), {recursive: true});
    fs.writeFileSync(path.join(root, file), text);
  };
  Object.entries(files).forEach(([file, text]) => write(file, text));
  fs.mkdirSync(path.join(root, 'node_modules'));
  fs.symlinkSync(angular, path.join(root, 'node_modules/@angular'));
  const compilerOptions = {target: 'es2022', module: 'preserve', moduleResolution: 'bundler', strict: true, paths: {'@shared': ['./libs/shared/index.ts']}};
  write('tsconfig.json', JSON.stringify({compilerOptions, ...config}));
  const record = path.join(root, 'cache/program.bin');
  const open = (fewFiles) =>
    new FullSendCompiler(JSON.stringify({tsconfigPath: path.join(root, 'tsconfig.json'), rootDir: root, enableHmr: true, externalRuntimeStyles: true, supportJitMode: true, fewFiles, recordPath: record}));
  const sources = () => fs.globSync('{src,libs}/**/*.ts', {cwd: root}).sort();
  /** What each file compiles to, by file. */
  const outputs = async (compiler) => {
    const found = {};
    for (const file of sources()) {
      const full = path.join(root, file);
      const {code, diagnostics} = await compiler.processFile(full, fs.readFileSync(full, 'utf8'));
      const metadata = JSON.parse(await compiler.getMetadataForFile(full));
      const owners = metadata.classes.map((cls) => (cls.component ?? cls.directive ?? cls.pipe)?.declaringNgModule?.filePath ?? null);
      const updates = metadata.classes.map(({className}) => compiler.emitHmrUpdateModule(full, className));
      found[file] = {metadata, owners, updates, code, diagnostics, block: await compiler.getTcbForFile(full)};
    }
    return found;
  };
  let few = open(true);
  let before;
  /** `few` against a new compiler. */
  const check = async (stale = null) => {
    const fresh = open(false);
    const [actual, expected] = [await outputs(few), await outputs(fresh)];
    await fresh.close();
    assert.deepEqual(actual, expected);
    if (stale) {
      for (const [file, {owners}] of Object.entries(actual)) {
        if (before[file] && JSON.stringify(before[file].owners) !== JSON.stringify(owners)) {
          assert.ok(stale.includes(path.join(root, file)), `${file} has another NgModule, and isn't reported stale: ${stale}`);
        }
      }
    }
    before = actual;
    return Object.fromEntries(Object.entries(actual).map(([file, {owners}]) => [file, owners.map((owner) => owner && path.basename(owner))]));
  };
  return {
    root,
    record,
    get few() {
      return few;
    },
    check,
    write,
    /** As a dev server that's stopped and started again. */
    async restart() {
      await few.close();
      few = open(true);
    },
    async edit(file, text) {
      write(file, text);
      return check(JSON.parse(few.updateFileContent(JSON.stringify([{filePath: path.join(root, file), content: text}]))));
    },
    async create(file, text) {
      write(file, text);
      return check(JSON.parse(few.invalidateFiles(JSON.stringify([{filePath: path.join(root, file), updateType: CREATED}]))));
    },
    async remove(file) {
      fs.rmSync(path.join(root, file));
      return check(JSON.parse(few.invalidateFiles(JSON.stringify([{filePath: path.join(root, file), updateType: DELETED}]))));
    },
    async close() {
      await few.close();
      fs.rmSync(root, {recursive: true});
    },
  };
}

test('finds the NgModules the program reaches, from main.ts alone', async (t) => {
  const {check, edit, create, remove, few, root, close} = app({files: ['src/main.ts']});
  t.after(close);
  let owners = await check();
  assert.deepEqual(owners['libs/shared/highlight.ts'], ['shared.module.ts'], 'behind a path alias and a barrel');
  assert.deepEqual(owners['src/lazy/lazy.ts'], ['lazy.module.ts'], 'behind import()');
  assert.deepEqual(owners['src/typed.ts'], ['typed.module.ts'], 'behind an import type');
  assert.deepEqual(owners['src/alone.ts'], [null], 'an NgModule nothing imports is not in the program');

  await t.test('an import brings an NgModule in, and takes it out again', async () => {
    const main = APP['src/main.ts'];
    assert.deepEqual((await edit('src/main.ts', `import './unreached.module';\n${main}`))['src/alone.ts'], ['unreached.module.ts']);
    assert.deepEqual((await edit('src/main.ts', main))['src/alone.ts'], [null]);
  });
  await t.test('a file becomes an NgModule, and another declares what it did', async () => {
    const module = APP['src/lazy/lazy.module.ts'];
    assert.deepEqual((await edit('src/lazy/lazy.module.ts', 'export class LazyModule {}\n'))['src/lazy/lazy.ts'], [null]);
    assert.deepEqual((await edit('src/lazy/routes.ts', `${APP['src/lazy/routes.ts']}\n${module.replace('LazyModule', 'Other')}`))['src/lazy/lazy.ts'], ['routes.ts']);
    await edit('src/lazy/routes.ts', APP['src/lazy/routes.ts']);
    assert.deepEqual((await edit('src/lazy/lazy.module.ts', module))['src/lazy/lazy.ts'], ['lazy.module.ts']);
  });
  await t.test('files come and go', async () => {
    await remove('src/lazy/lazy.module.ts');
    assert.deepEqual((await create('src/lazy/lazy.module.ts', APP['src/lazy/lazy.module.ts']))['src/lazy/lazy.ts'], ['lazy.module.ts']);
    await remove('libs/shared/index.ts');
    assert.deepEqual((await create('libs/shared/index.ts', APP['libs/shared/index.ts']))['libs/shared/highlight.ts'], ['shared.module.ts']);
    // `./typed.module` now means this file rather than nothing, once the first is gone.
    await remove('src/typed.module.ts');
    assert.deepEqual((await create('src/typed.module/index.ts', APP['src/typed.module.ts'].replace('./typed', '../typed')))['src/typed.ts'], ['index.ts']);
  });
  await t.test('a template leads to a component nothing asked for', async () => {
    const other = app({files: ['src/main.ts']});
    const usages = JSON.parse(await other.few.getTsFileForTemplate(path.join(other.root, 'src/app.html')));
    assert.deepEqual(usages.map((usage) => usage.tsFilePath), [path.join(other.root, 'src/app.ts')]);
    await other.close();
  });
  assert.equal(await few.getTsFileForTemplate(path.join(root, 'src/none.html')), null);
});

test("finds every NgModule the tsconfig's globs include, and new ones", async (t) => {
  const {check, create, remove, close} = app({include: ['src/**/*.ts']});
  t.after(close);
  assert.deepEqual((await check())['src/alone.ts'], ['unreached.module.ts']);
  assert.deepEqual((await remove('src/unreached.module.ts'))['src/alone.ts'], [null]);
  assert.deepEqual((await create('src/new.module.ts', ngModule('NewModule', [['Alone', './alone']])))['src/alone.ts'], ['new.module.ts']);
});

test("leaves installed packages out of the tsconfig's globs, as TypeScript does", async (t) => {
  const {check, write, restart, close} = app({include: ['**/*.ts'], exclude: ['src/unreached.module.ts']});
  t.after(close);
  write('node_modules/package/alone.module.ts', ngModule('PackageModule', [['Alone', '../../src/alone']]));
  await restart();
  assert.deepEqual((await check())['src/alone.ts'], [null]);
});

test('makes update modules in a program without NgModules, and once one comes', async (t) => {
  const {root, few, check, write, edit, create, remove, close} = app({files: ['src/main.ts']}, STANDALONE);
  t.after(close);
  const update = (file, className) => few.emitHmrUpdateModule(path.join(root, file), className);
  const send = (file, content) => few.updateFileContent(JSON.stringify([{filePath: path.join(root, file), content}]));
  // The first thing asked of it, while it still reads the program.
  assert.match(update('src/app.ts', 'App'), /highlight/);
  await check();
  assert.match(update('src/loop.ts', 'Second'), /second/);
  assert.equal(update('src/highlight.ts', 'Highlight'), null);

  await t.test('from the text it was sent', async () => {
    const text = STANDALONE['src/loop.ts'].replace(`'second'`, `'edited'`);
    send('src/loop.ts', text);
    assert.match(update('src/loop.ts', 'Second'), /edited/);
    // Opens the second project, which reads the file's old text from disk.
    write('src/lazy.module.ts', ngModule('LazyModule', [['Lazy', './lazy'], ['Plain', './plain']]));
    write('src/main.ts', `import './lazy.module';\n${STANDALONE['src/main.ts']}`);
    few.invalidateFiles(JSON.stringify([{filePath: path.join(root, 'src/lazy.module.ts'), updateType: CREATED}, {filePath: path.join(root, 'src/main.ts'), updateType: CHANGED}]));
    assert.match(update('src/loop.ts', 'Second'), /edited/);
    write('src/loop.ts', text);
    assert.deepEqual((await check())['src/lazy.ts'], ['lazy.module.ts']);
  });
  await t.test('as the component was compiled, when its NgModule sets its scope', async () => {
    const file = path.join(root, 'src/lazy.ts');
    const compiled = async () => (await few.processFile(file, fs.readFileSync(file, 'utf8'))).code;
    assert.match(await compiled(), /dependencies: \[i1\.Plain\]/);
    few.setRemoteScoped(`${file}#Lazy`, true);
    assert.doesNotMatch(await compiled(), /dependencies/);
    assert.match(update('src/lazy.ts', 'Lazy'), /lazy/);
    assert.doesNotMatch(update('src/lazy.ts', 'Lazy'), /dependencies/);
    // With the NgModule in reach the update would have them. No update means a reload.
    send('src/lazy.ts', `export * from './lazy.module';\n${STANDALONE['src/lazy.ts']}`);
    assert.equal(update('src/lazy.ts', 'Lazy'), null);
    few.setRemoteScoped(`${file}#Lazy`, false);
    send('src/lazy.ts', STANDALONE['src/lazy.ts']);
    await check();
  });
  await t.test('and again once the NgModule is gone', async () => {
    await edit('src/main.ts', STANDALONE['src/main.ts']);
    assert.deepEqual((await remove('src/lazy.module.ts'))['src/lazy.ts'], [null]);
    await edit('src/lazy.ts', STANDALONE['src/lazy.ts'].replace('lazy</p>', 'later</p>'));
    assert.match(update('src/lazy.ts', 'Lazy'), /later/);
  });
  await t.test('and once its file is gone', async () => {
    update('src/lazy.ts', 'Lazy');
    await remove('src/lazy.ts');
    await create('src/lazy.ts', STANDALONE['src/lazy.ts']);
    assert.match(update('src/lazy.ts', 'Lazy'), /lazy/);
  });
});

test('follows an edit made while it reads the program', async (t) => {
  const {root, few, check, close} = app({files: ['src/main.ts']});
  t.after(close);
  const main = `import './unreached.module';\n${APP['src/main.ts']}`;
  fs.writeFileSync(path.join(root, 'src/main.ts'), main);
  few.updateFileContent(JSON.stringify([{filePath: path.join(root, 'src/main.ts'), content: main}]));
  assert.deepEqual((await check())['src/alone.ts'], ['unreached.module.ts']);
});

test('starts from the record of the last run, and sees what changed since', async (t) => {
  const project = app({files: ['src/main.ts']});
  t.after(project.close);
  const {check, write, root, record} = project;
  // Files as young as this aren't recorded.
  await sleep(2100);
  await project.restart();
  const first = await check();
  const recorded = async () => {
    for (let i = 0; i < 100 && !fs.existsSync(record); i++) await sleep(20);
    // Its layout is in src/record.rs.
    const bytes = fs.readFileSync(record);
    const lists = 'ngp-program-4\n'.length + 4;
    const sources = lists + 4 + bytes.readUInt32LE(lists) * 4;
    const text = (at) => bytes.toString('utf8', at + 4, at + 4 + bytes.readUInt32LE(at));
    const files = Array.from({length: bytes.readUInt32LE(sources)}, (_, nth) => text(bytes.readUInt32LE(sources + 4 + nth * 4)));
    return files.map((file) => path.relative(root, file)).sort();
  };
  const reached = Object.keys(APP).filter((file) => file.endsWith('.ts') && !['src/alone.ts', 'src/unreached.module.ts'].includes(file));
  assert.deepEqual(await recorded(), reached.sort());

  await project.restart();
  assert.deepEqual(await check(), first, 'nothing changed');

  // The same length, and the modification time it had.
  const routes = path.join(root, 'src/lazy/routes.ts');
  const {atime, mtime} = fs.statSync(routes);
  write('src/lazy/routes.ts', APP['src/lazy/routes.ts'].replace('./lazy.module', './lazx.module'));
  fs.utimesSync(routes, atime, mtime);
  await project.restart();
  assert.deepEqual((await check())['src/lazy/lazy.ts'], [null], 'an edit that keeps size and modification time');

  write('src/lazy/lazx.module.ts', APP['src/lazy/lazy.module.ts']);
  await project.restart();
  assert.deepEqual((await check())['src/lazy/lazy.ts'], ['lazx.module.ts'], 'a new file');

  fs.rmSync(path.join(root, 'libs/shared/shared.module.ts'));
  await project.restart();
  assert.deepEqual((await check())['libs/shared/highlight.ts'], [null], 'a deleted file');

  // One that's cut short or damaged: whatever it doesn't say is read from the disk.
  await sleep(2100);
  await project.restart();
  const last = await check();
  await recorded();
  const whole = fs.readFileSync(record);
  const damaged = Buffer.from(whole).fill(0xff, 40, 80);
  for (const bytes of [whole.subarray(0, 10), whole.subarray(0, 60), whole.subarray(0, whole.length >> 1), whole.subarray(0, -3), damaged]) {
    fs.writeFileSync(record, bytes);
    await project.restart();
    assert.deepEqual(await check(), last);
  }
});

test('takes the program from the record, unless something could lead an import elsewhere', async (t) => {
  const project = app({files: ['src/main.ts']});
  t.after(project.close);
  const {check, write, root, record} = project;
  const at = (file) => path.join(root, file);
  const base = (shared) => JSON.stringify({compilerOptions: {baseUrl: '.', paths: {'@shared': [shared]}}});
  const manifest = (entry) => JSON.stringify({name: 'linked', type: 'module', exports: entry});
  const library = (name) => ngModule(`${name}Module`, [['Alone', '../../src/alone']]);
  write('tsconfig.json', JSON.stringify({extends: './tsconfig.base.json', files: ['src/main.ts'], compilerOptions: {target: 'es2022', module: 'preserve', moduleResolution: 'bundler', strict: true}}));
  write('tsconfig.base.json', base('./libs/shared/index.ts'));
  write('libs/linked/package.json', manifest('./none.ts'));
  for (const name of ['none', 'one', 'two']) write(`libs/linked/${name}.ts`, name === 'none' ? 'export {};\n' : library(name));
  write('libs/other/package.json', manifest('./other.ts'));
  write('libs/other/other.ts', library('other'));
  write('libs/shared/other.ts', "export * from './highlight';\nexport class SharedModule {}\n");
  fs.symlinkSync('../libs/linked', at('node_modules/linked'));
  write('src/main.ts', `import 'linked';\nimport './late/late.module';\n${APP['src/main.ts']}`);

  /** Starts again. Whether it read the whole program, which it then records. */
  const restart = async () => {
    const before = fs.statSync(record, {throwIfNoEntry: false})?.ino;
    await project.restart();
    const owners = await check();
    for (let i = 0; i < 10 && fs.statSync(record, {throwIfNoEntry: false})?.ino === before; i++) await sleep(20);
    return {owners, readAll: fs.statSync(record).ino !== before};
  };
  /** Records everything, with nothing too young for it. */
  const settle = async () => {
    await sleep(2100);
    fs.rmSync(record, {force: true});
    assert.equal((await restart()).readAll, true);
    assert.equal((await restart()).readAll, false, 'nothing changed');
  };
  await settle();
  const {owners: first} = await restart();
  assert.deepEqual([first['libs/shared/highlight.ts'], first['src/alone.ts']], [['shared.module.ts'], [null]]);

  write('build.log', 'x');
  write('src/lazy/notes.txt', 'x');
  fs.mkdirSync(at('dist'));
  assert.deepEqual(await restart(), {owners: first, readAll: false}, 'files and folders no import names');

  const {'src/lazy/routes.ts': routes} = APP;
  write('routes.tmp', `import '../unreached.module';\n${routes}`);
  fs.renameSync(at('routes.tmp'), at('src/lazy/routes.ts'));
  let next = await restart();
  assert.deepEqual([next.owners['src/alone.ts'], next.readAll], [['unreached.module.ts'], false], 'a source saved by replacing it');
  write('src/lazy/routes.ts', routes);
  assert.deepEqual(await restart(), {owners: first, readAll: false}, 'a source changed back');

  // Each from a record of how it was before.
  const changes = {
    'a folder that was not there': [() => write('src/late/late.module.ts', library('late').replace('../../src/', '../')), 'src/alone.ts', 'late.module.ts'],
    'a file that was there': [() => fs.rmSync(at('src/late'), {recursive: true}), 'src/alone.ts', null],
    "a package's entry": [() => write('libs/linked/package.json', manifest('./one.ts')), 'src/alone.ts', 'one.ts'],
    'where a link leads': [() => (fs.rmSync(at('node_modules/linked')), fs.symlinkSync('../libs/other', at('node_modules/linked'))), 'src/alone.ts', 'other.ts'],
    'a tsconfig another extends': [() => write('tsconfig.base.json', base('./libs/shared/other.ts')), 'libs/shared/highlight.ts', null],
  };
  for (const [what, [change, file, owner]] of Object.entries(changes)) {
    await settle();
    change();
    next = await restart();
    assert.deepEqual([next.owners[file], next.readAll], [[owner], true], what);
  }
});

test('compiles the same after a trim, sees an edit, and has nothing to trim once closed', async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ngp-trim-')));
  try {
    fs.mkdirSync(path.join(root, 'node_modules'));
    fs.symlinkSync(angular, path.join(root, 'node_modules/@angular'));
    const write = (name, text) => fs.writeFileSync(path.join(root, name), text);
    write('tsconfig.json', JSON.stringify({compilerOptions: {target: 'es2022', module: 'preserve', moduleResolution: 'bundler'}, files: ['app.ts']}));
    write('tip.ts', directive('Tip').replace('standalone: false', 'standalone: true'));
    const app = (from) => `import {Component} from '@angular/core';\nimport {Tip} from '${from}';\n@Component({selector: 'app-root', imports: [Tip], template: '<p tip></p>'})\nexport class App {}\n`;
    write('app.ts', app('./tip'));
    const file = path.join(root, 'app.ts');
    const compiler = new FullSendCompiler(JSON.stringify({tsconfigPath: path.join(root, 'tsconfig.json'), rootDir: root, enableHmr: true, externalRuntimeStyles: false, supportJitMode: true, fewFiles: true, recordPath: path.join(root, 'record')}));
    const compile = async (text) => {
      const {code, diagnostics} = await compiler.processFile(file, text);
      assert.equal(diagnostics, '[]');
      return code;
    };
    const before = await compile(app('./tip'));
    assert.match(before, /dependencies: \[Tip\]/);
    await compiler.trim();
    assert.equal(await compile(app('./tip')), before);

    await compiler.trim();
    fs.renameSync(path.join(root, 'tip.ts'), path.join(root, 'moved.ts'));
    write('app.ts', app('./moved'));
    compiler.invalidateFiles(JSON.stringify([['tip.ts', DELETED], ['moved.ts', CREATED]].map(([name, updateType]) => ({filePath: path.join(root, name), updateType}))));
    compiler.updateFileContent(JSON.stringify([{filePath: file, content: app('./moved')}]));
    assert.equal(await compile(app('./moved')), before.replace('./tip', './moved'));

    await compiler.close();
    await compiler.trim();
  } finally {
    fs.rmSync(root, {recursive: true, force: true});
  }
});
