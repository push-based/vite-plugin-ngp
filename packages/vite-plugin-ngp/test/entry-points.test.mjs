// A dev server's compiler and Vitest's analyze the files they're asked about, not the whole program
// (src/program-files.ts, toolchain/engine; decision 138 in docs/decisions.md). These compare such a
// compiler with one that analyzes the whole program: the same metadata, code, diagnostics and
// type-check block for every file of a small app with NgModules, at the start and after each edit,
// and the same files reported as stale by it. Run `pnpm build` first; needs an
// ngp toolchain build.

import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import {createRequire} from 'node:module';
import * as path from './paths.mjs';
import {after, test} from 'node:test';
import {setTimeout as sleep} from 'node:timers/promises';
import {createServer} from 'vite';
import {NgpCompiler} from '../dist/compiler.js';
import {ngp} from '../dist/index.js';
import {nativeBindingPath} from '../dist/ngp-api.js';
import {analyzeWhatsAsked, readProgram} from '../dist/program-files.js';
import {build, copyFixture, toolchain} from './fixture.mjs';

// Inside the repo, so that each app finds Angular in the repo's node_modules.
const tmp = path.join(import.meta.dirname, '.tmp');
fs.mkdirSync(tmp, {recursive: true});

const ngModule = (name, declarations) => {
  const classes = declarations.map(([cls]) => cls).join(', ');
  const imports = declarations.map(([cls, from]) => `import {${cls}} from '${from}';\n`).join('');
  return `import {NgModule} from '@angular/core';\n${imports}@NgModule({declarations: [${classes}], exports: [${classes}]})\nexport class ${name} {}\n`;
};
const directive = (name) =>
  `import {Directive} from '@angular/core';\n@Directive({selector: '[${name.toLowerCase()}]', standalone: false})\nexport class ${name} {}\n`;

const APP = {
  'src/main.ts': `import {App} from './app';\nimport type {Later} from './types';\nexport const app = App;\nexport const lazy = () => import('./lazy/routes');\nexport type L = Later;\n`,
  'src/types.ts': `export type Later = import('./typed.module').TypedModule;\n`,
  'src/typed.module.ts': ngModule('TypedModule', [['Typed', './typed']]),
  'src/typed.ts': directive('Typed'),
  'src/app.ts': `import {Component} from '@angular/core';\nimport {SharedModule} from '@shared';\nimport {LegacyModule} from './legacy.js';\n@Component({selector: 'app-root', imports: [SharedModule, LegacyModule], templateUrl: './app.html'})\nexport class App {}\n`,
  'src/app.html': `<p highlight typed lazy><app-legacy /></p>`,
  // A namespace import, and a component whose scope its NgModule sets.
  'src/legacy.ts': `import * as ng from '@angular/core';\nimport {Legacy, LegacyChild} from './legacy.component';\n@ng.NgModule({declarations: [Legacy, LegacyChild], exports: [Legacy]})\nexport class LegacyModule {}\n`,
  'src/legacy.component.ts': `import {Component} from '@angular/core';\n@Component({selector: 'app-legacy', standalone: false, template: '<app-child />{{ missing }}'})\nexport class Legacy {}\n@Component({selector: 'app-child', standalone: false, template: 'child'})\nexport class LegacyChild {}\n`,
  'src/lazy/routes.ts': `export const routes = [{path: '', loadChildren: () => import('./lazy.module').then((m) => m.LazyModule)}];\n`,
  // Under another name.
  'src/lazy/lazy.module.ts': ngModule('LazyModule', [['Lazy', './lazy']]).replace('{NgModule}', '{NgModule as Module}').replace('@NgModule', '@Module'),
  'src/lazy/lazy.ts': directive('Lazy'),
  'src/alone.ts': directive('Alone'),
  'src/unreached.module.ts': ngModule('UnreachedModule', [['Alone', './alone']]),
  'libs/shared/index.ts': `export * from './shared.module';\nexport * from './highlight';\n`,
  'libs/shared/shared.module.ts': ngModule('SharedModule', [['Highlight', './highlight']]),
  'libs/shared/highlight.ts': directive('Highlight'),
};
const REACHED = Object.keys(APP).filter((file) => file.endsWith('.ts') && !['src/alone.ts', 'src/unreached.module.ts'].includes(file));

/** A `JSON.stringify` replacer: no ids that differ between runs, and a scope as its declarations, not as its `toJSON` (src/declarations.ts). */
function everything(key, value) {
  return key === 'fileId' ? undefined : key === 'resolvedDeclarations' && this[key] ? [...this[key]] : value;
}

/** `files` in a folder of their own, and a compiler that analyzes what it's asked about, `few`. */
async function app(t, config, files = APP) {
  const root = fs.mkdtempSync(path.join(tmp, 'entry-points-'));
  const write = (file, text) => {
    fs.mkdirSync(path.dirname(path.join(root, file)), {recursive: true});
    fs.writeFileSync(path.join(root, file), text);
  };
  Object.entries(files).forEach(([file, text]) => write(file, text));
  const compilerOptions = {target: 'es2022', module: 'preserve', moduleResolution: 'bundler', strict: true, paths: {'@shared': ['./libs/shared/index.ts']}};
  const tsconfig = path.join(root, 'tsconfig.json');
  write('tsconfig.json', JSON.stringify({compilerOptions, ...config}));
  const record = path.join(root, 'cache/app.program');
  const open = (programRecord) =>
    NgpCompiler.create({toolchainDir: toolchain, engine: 'native', tsconfig, analyzerTsconfig: tsconfig, enableHmr: true, programRecord});
  let few = await open(record);
  /** Gets the same edits, for what it reports as stale. */
  const whole = await open(undefined);
  t.after(() => {
    few.close();
    whole.close();
    // The engine may be writing its record.
    fs.rmSync(root, {recursive: true, maxRetries: 5, retryDelay: 50});
  });
  const sources = () => fs.globSync('{src,libs}/**/*.ts', {cwd: root}).map(path.normalize).sort();
  const outputs = async (compiler, checksFirst = false) => {
    const found = {};
    const block = async (full) => (await compiler.typeCheckBlocks([full])).get(full);
    for (const file of sources()) {
      const full = path.join(root, file);
      const metadata = await compiler.metadata(full);
      const before = checksFirst && (await block(full));
      found[file] = {
        // Ids are handed out in the order the engine meets files.
        metadata: JSON.parse(JSON.stringify(metadata, everything)),
        owners: metadata.classes.map((cls) => (cls.component ?? cls.directive ?? cls.pipe)?.declaringNgModule?.filePath ?? null),
        output: await compiler.transform(full, fs.readFileSync(full, 'utf8')),
        block: checksFirst ? before : await block(full),
      };
    }
    return found;
  };
  /** `few` against a new compiler. Resolves to the NgModule file of each class, by file. */
  const check = async () => {
    const fresh = await open(undefined);
    // `few` checks a module with the block its compile made, and `fresh` with one made for the check.
    const [actual, expected] = [await outputs(few), await outputs(fresh, true)];
    fresh.close();
    assert.deepEqual(actual, expected);
    // As much analyzed as `few`, for the next edit.
    await outputs(whole);
    return Object.fromEntries(Object.entries(actual).map(([file, {owners}]) => [file, owners.map((owner) => owner && path.basename(owner))]));
  };
  const sameStale = (actual, expected) => {
    const missing = expected.filter((file) => !actual.includes(file));
    assert.deepEqual(missing, [], 'stale files that are not reported');
  };
  /** Saves a file and tells both, as the watcher does: a file they haven't seen counts as created. */
  const save = async (file, text) => {
    write(file, text);
    const full = path.join(root, file);
    sameStale((await few.update(full, text, 'watcher')).stale, (await whole.update(full, text, 'watcher')).stale);
  };
  return {
    root,
    record,
    write,
    check,
    save,
    sources,
    get few() {
      return few;
    },
    /** As a dev server that's stopped and started again. */
    async restart() {
      few.close();
      few = await open(record);
    },
    async edit(file, text) {
      await save(file, text);
      return check();
    },
    async remove(file) {
      const full = path.join(root, file);
      fs.rmSync(full);
      sameStale(await few.remove(full), await whole.remove(full));
      return check();
    },
  };
}

test('one directive leaves the rest of the program unread, and finds its NgModule', async (t) => {
  const {few, root, write} = await app(t, {files: ['src/main.ts']});
  const highlight = await few.metadata(path.join(root, 'libs/shared/highlight.ts'));
  assert.equal(highlight.classes[0].directive.declaringNgModule.filePath, path.join(root, 'libs/shared/shared.module.ts'));
  // Nobody tells the compiler about this, so it shows whether the file had been analyzed. app.ts is
  // in the program and no NgModule's file reaches it.
  write('src/app.ts', APP['src/app.ts'].replace('app-root', 'app-later'));
  const {classes} = await few.metadata(path.join(root, 'src/app.ts'));
  assert.equal(classes[0].component.selector, 'app-later');
});

test('every file is the same from main.ts alone, and after each edit', async (t) => {
  const {check, edit, remove} = await app(t, {files: ['src/main.ts']});
  const owners = await check();
  assert.deepEqual(owners['libs/shared/highlight.ts'], ['shared.module.ts'], 'behind a path alias and a barrel');
  assert.deepEqual(owners['src/legacy.component.ts'], ['legacy.ts', 'legacy.ts'], 'behind a .js specifier and a namespace import');
  assert.deepEqual(owners['src/lazy/lazy.ts'], ['lazy.module.ts'], 'behind import() and an alias');
  assert.deepEqual(owners['src/typed.ts'], ['typed.module.ts'], 'behind an import type');
  assert.deepEqual(owners['src/alone.ts'], [null], 'an NgModule nothing imports is not in the program');

  await t.test('an import brings an NgModule in, and takes it out again', async () => {
    const main = APP['src/main.ts'];
    assert.deepEqual((await edit('src/main.ts', `import './unreached.module';\n${main}`))['src/alone.ts'], ['unreached.module.ts']);
    assert.deepEqual((await edit('src/main.ts', main))['src/alone.ts'], [null]);
  });
  await t.test('an NgModule stops declaring a class, and starts again', async () => {
    const module = APP['libs/shared/shared.module.ts'];
    assert.deepEqual((await edit('libs/shared/shared.module.ts', module.replace('declarations: [Highlight], exports: [Highlight]', '')))['libs/shared/highlight.ts'], [null]);
    assert.deepEqual((await edit('libs/shared/shared.module.ts', module))['libs/shared/highlight.ts'], ['shared.module.ts']);
  });
  await t.test('a file stops being an NgModule, and another declares what it did', async () => {
    const module = APP['src/lazy/lazy.module.ts'];
    const routes = APP['src/lazy/routes.ts'];
    assert.deepEqual((await edit('src/lazy/lazy.module.ts', 'export class LazyModule {}\n'))['src/lazy/lazy.ts'], [null]);
    assert.deepEqual((await edit('src/lazy/routes.ts', `${module.replace('LazyModule', 'Other')}${routes}`))['src/lazy/lazy.ts'], ['routes.ts']);
    await edit('src/lazy/routes.ts', routes);
    assert.deepEqual((await edit('src/lazy/lazy.module.ts', module))['src/lazy/lazy.ts'], ['lazy.module.ts']);
  });
  await t.test('files come and go', async () => {
    assert.deepEqual((await remove('src/lazy/lazy.module.ts'))['src/lazy/lazy.ts'], [null]);
    assert.deepEqual((await edit('src/lazy/lazy.module.ts', APP['src/lazy/lazy.module.ts']))['src/lazy/lazy.ts'], ['lazy.module.ts']);
    // The barrel behind the alias.
    await remove('libs/shared/index.ts');
    assert.deepEqual((await edit('libs/shared/index.ts', APP['libs/shared/index.ts']))['libs/shared/highlight.ts'], ['shared.module.ts']);
    // `./typed.module` leads to a folder's index once the file is gone.
    await remove('src/typed.module.ts');
    assert.deepEqual((await edit('src/typed.module/index.ts', APP['src/typed.module.ts'].replace('./typed', '../typed')))['src/typed.ts'], ['index.ts']);
  });
});

test("every file is the same under the tsconfig's globs, with new files in them", async (t) => {
  // A JavaScript root is compiled too, and its imports lead on.
  const files = {...APP, 'src/start.js': `import '../libs/plain.module';\n`, 'libs/plain.module.ts': ngModule('PlainModule', [['Plain', './plain']]), 'libs/plain.ts': directive('Plain')};
  const {check, edit, remove} = await app(t, {include: ['src/**/*'], compilerOptions: {allowJs: true, target: 'es2022', module: 'preserve', moduleResolution: 'bundler', strict: true, paths: {'@shared': ['./libs/shared/index.ts']}}}, files);
  const owners = await check();
  assert.deepEqual(owners['src/alone.ts'], ['unreached.module.ts']);
  assert.deepEqual(owners['libs/plain.ts'], ['plain.module.ts']);
  assert.deepEqual((await remove('src/unreached.module.ts'))['src/alone.ts'], [null]);
  assert.deepEqual((await edit('src/new.module.ts', ngModule('NewModule', [['Alone', './alone']])))['src/alone.ts'], ['new.module.ts']);
});

test('two NgModules that declare one class are found in the same order', async (t) => {
  // The first the program reaches wins. Imports with a value come before type-only ones, and those
  // before import(), whatever the order they're written in.
  const files = {
    'src/shared.ts': directive('Shared'),
    'src/a.module.ts': ngModule('A', [['Shared', './shared']]),
    'src/b.module.ts': ngModule('B', [['Shared', './shared']]),
    'src/main.ts': '',
  };
  const a = `import type {A} from './a.module';\nexport type X = A;\n`;
  const b = `import {B} from './b.module';\nexport const y = B;\n`;
  const {check, edit} = await app(t, {files: ['src/main.ts']}, files);
  await check();
  const mains = [
    a + b,
    b + a,
    `import {A} from './a.module';\n${b}export const x = A;\n`,
    `export const x = () => import('./a.module');\nexport type Y = import('./b.module').B;\n`,
    `export * from './b.module';\nimport './a.module';\n`,
    `export type * from './a.module';\nexport * from './b.module';\n`,
    `import {type A} from './a.module';\nimport './b.module';\nimport {A as Again} from './a.module';\nexport const x = Again;\nexport type X = A;\n`,
  ];
  for (const main of mains) {
    await edit('src/main.ts', main);
  }
});

test('NgModule under another file or name counts where the engine says it does', async (t) => {
  const declare = (name, cls) => `({declarations: [${cls}], exports: [${cls}]})\nexport class ${name} {}\n`;
  const files = {
    'src/main.ts': `import './renamed';\nimport './starred';\nimport './passed';\nimport './variable';\nimport './default';\n`,
    'src/ng.ts': `export {NgModule as Module, NgModule} from '@angular/core';\nimport {NgModule as M} from '@angular/core';\nexport default M;\n`,
    'src/all.ts': `export * from '@angular/core';\n`,
    'src/renamed.ts': `import {Module} from './ng';\nimport {One} from './one';\n@Module${declare('Renamed', 'One')}`,
    'src/starred.ts': `import * as ng from './all';\nimport {Two} from './two';\n@ng.NgModule${declare('Starred', 'Two')}`,
    'src/passed.ts': `import {NgModule} from './all';\nimport {Three} from './three';\n@NgModule${declare('Passed', 'Three')}`,
    'src/variable.ts': `import {NgModule} from '@angular/core';\nimport {Four} from './four';\nconst Local = NgModule;\n@Local${declare('Variable', 'Four')}`,
    'src/default.ts': `import Mod from './ng';\nimport {Five} from './five';\n@Mod${declare('Default', 'Five')}`,
    ...Object.fromEntries(['One', 'Two', 'Three', 'Four', 'Five'].map((name) => [`src/${name.toLowerCase()}.ts`, directive(name)])),
  };
  const {check} = await app(t, {files: ['src/main.ts']}, files);
  await check();
});

test('a new file whose name differs only in case takes the place of an index where the disk says so', async (t) => {
  const files = {
    'src/main.ts': `import './thing';\n`,
    'src/thing/index.ts': ngModule('First', [['One', '../one']]),
    'src/one.ts': directive('One'),
    'src/two.ts': directive('Two'),
  };
  const {few, root, write} = await app(t, {files: ['src/main.ts']}, files);
  const owner = async (file) => {
    const {directive: found} = (await few.metadata(path.join(root, file))).classes[0];
    return found.declaringNgModule ? path.basename(found.declaringNgModule.filePath) : null;
  };
  assert.deepEqual([await owner('src/one.ts'), await owner('src/two.ts')], ['index.ts', null]);
  const second = ngModule('Second', [['Two', './two']]);
  write('src/Thing.ts', second);
  await few.update(path.join(root, 'src/Thing.ts'), second, 'watcher');
  const ignoresCase = fs.existsSync(path.join(root, 'src/thing.ts'));
  assert.equal(await owner('src/two.ts'), ignoresCase ? 'Thing.ts' : null);
});

test('a file that is edited again and again leaves no links behind', async (t) => {
  const {edit, few, root} = await app(t, {files: ['src/main.ts']});
  const text = APP['src/typed.module.ts'];
  // Enough of them for the engine to drop the old ones, twice.
  for (let i = 0; i < 1200; i++) await few.update(path.join(root, 'src/typed.module.ts'), `${text}export const n = ${i};\n`, 'watcher');
  assert.deepEqual((await edit('src/typed.module.ts', text))['src/typed.ts'], ['typed.module.ts']);
});

test('an edit made while the program is read counts', async (t) => {
  const {save, check} = await app(t, {files: ['src/main.ts']});
  // Nothing has been asked yet, so nothing has waited for the program.
  await save('src/main.ts', `import './unreached.module';\n${APP['src/main.ts']}`);
  assert.deepEqual((await check())['src/alone.ts'], ['unreached.module.ts']);
});

test('an edit that comes in while a file compiles leaves nothing of the file as it was', async (t) => {
  const {few, root, save, check} = await app(t, {files: ['src/main.ts']});
  const file = path.join(root, 'src/legacy.component.ts');
  const original = APP['src/legacy.component.ts'];
  for (let step = 0; step < 12; step++) {
    const [before, after] = [`{{ missing${step} }}`, `{{ found${step} }}`].map((text) => original.replace('{{ missing }}', text));
    await save('src/legacy.component.ts', before);
    const compiling = few.transform(file, before);
    // The compile gets a little further each time before the edit.
    for (let i = 0; i < step * 2; i++) await new Promise((resolve) => setImmediate(resolve));
    await save('src/legacy.component.ts', after);
    await compiling;
    assert.match(JSON.stringify(await few.metadata(file)), new RegExp(`found${step}\\b`), `step ${step}`);
    assert.match((await few.typeCheckBlocks([file])).get(file), new RegExp(`found${step}\\b`), `step ${step}`);
  }
  await check();
});

test('metadata prepared before an edit to another file is not what the file gets', async (t) => {
  const {few, root, save, check} = await app(t, {files: ['src/main.ts']});
  const file = path.join(root, 'libs/shared/highlight.ts');
  const owner = async () => (await few.analyzer.getMetadataForFile(file)).classes[0].directive.declaringNgModule;
  const module = APP['libs/shared/shared.module.ts'];
  const without = module.replace('declarations: [Highlight], exports: [Highlight]', '');

  await few.analyzer.prepareMetadata(file);
  await save('libs/shared/shared.module.ts', without);
  assert.equal(await owner(), undefined, 'ready before the edit');
  // Asked for in the same tick as the edit, and each started first once.
  const preparing = few.analyzer.prepareMetadata(file);
  await save('libs/shared/shared.module.ts', module);
  await preparing;
  assert.ok(await owner(), 'started before the edit');
  const saving = save('libs/shared/shared.module.ts', without);
  await few.analyzer.prepareMetadata(file);
  await saving;
  assert.equal(await owner(), undefined, 'started after the edit');
  await check();
});

test('modules that ask for the same file at once share one answer, and an edit ends that', async (t) => {
  const {few, root, save, check} = await app(t, {files: ['src/main.ts']});
  const {Declarations} = createRequire(import.meta.url)(nativeBindingPath(toolchain));
  const requests = [];
  const {hash} = Declarations.prototype;
  Declarations.prototype.hash = function (analyzer, file) {
    requests.push(path.relative(root, file));
    return hash.call(this, analyzer, file);
  };
  t.after(() => (Declarations.prototype.hash = hash));

  const file = path.join(root, 'libs/shared/highlight.ts');
  const ask = async () => {
    await few.analyzer.prepareMetadata(file);
    return few.analyzer.getMetadataForFile(file);
  };
  const owner = (metadata) => metadata.classes[0].directive.declaringNgModule;
  const answers = await Promise.all([ask(), ask(), ask()]);
  answers.push(await ask());
  assert.deepEqual(requests, ['libs/shared/highlight.ts']);
  assert.ok(owner(answers[0]));
  for (const answer of answers) assert.equal(answer, answers[0]);

  // The edit waits for a request under way, and who asks in the meantime waits for the edit.
  const other = few.analyzer.prepareMetadata(path.join(root, 'src/app.ts'));
  while (requests.length < 2) await null;
  const module = path.join(root, 'libs/shared/shared.module.ts');
  const without = APP['libs/shared/shared.module.ts'].replace('declarations: [Highlight], exports: [Highlight]', '');
  const editing = few.analyzer.updateFileContent([{filePath: module, content: without}]);
  assert.equal(owner(await ask()), undefined);
  await Promise.all([other, editing]);
  await save('libs/shared/shared.module.ts', without);
  await check();
});

test('closures that are asked for before an edit, and made after it, hide it from nobody', async (t) => {
  const {root} = await app(t, {files: ['src/main.ts']});
  const binding = nativeBindingPath(toolchain);
  const program = readProgram(binding, path.join(root, 'tsconfig.json'), path.join(root, 'cache/closures.program'));
  // A restart asks for the closures as soon as the program is read. Here the engine's thread is slow.
  const {promise: started, resolve: start} = Promise.withResolvers();
  const first = Promise.all([program.read, started]).then(async () => {
    const {files, hashes} = await program.files.closures([], []);
    return new Map(files.map((file, i) => [file, hashes.toString('hex', i * 16, (i + 1) * 16)]));
  });
  const analyzer = analyzeWhatsAsked({setEntryPoints: async () => [], updateFileContent: async () => [], close() {}}, {...program, closures: first});
  t.after(() => analyzer.close());
  const highlight = path.join(root, 'libs/shared/highlight.ts');
  const asked = analyzer.closures();
  await sleep(100);
  const content = APP['libs/shared/highlight.ts'].replace('[highlight]', '[marked]');
  await analyzer.updateFileContent([{filePath: highlight, content}]);
  start();
  await Promise.all([asked, first]);
  const now = (await analyzer.closures()).get(highlight);
  assert.equal(now, (await analyzer.closures(true)).get(highlight));
  await analyzer.updateFileContent([{filePath: highlight, content: APP['libs/shared/highlight.ts']}]);
  assert.notEqual((await analyzer.closures()).get(highlight), now);
});

test('a template leads to a component nothing asked for', async (t) => {
  const {few, root} = await app(t, {files: ['src/main.ts']});
  assert.deepEqual(await few.componentsForTemplate(path.join(root, 'src/app.html')), [path.join(root, 'src/app.ts')]);
  assert.deepEqual(await few.componentsForTemplate(path.join(root, 'src/none.html')), []);
});

test('a template leads to all of its components, whichever the analyzer has seen', async (t) => {
  const themed = (name, url) => `import {Component} from '@angular/core';\nimport {Base} from '../base';\nconst url = '../base.html';\n@Component({selector: 'app-${name}', templateUrl: ${url}})\nexport class Themed extends Base {}\n`;
  const files = {
    'src/main.ts': "import {Base} from './base';\nexport const app = Base;\nexport const themes = () => [import('./one/base'), import('./two/base')];\n",
    'src/base.ts': "import {Component} from '@angular/core';\n@Component({selector: 'app-base', templateUrl: './base.html'})\nexport class Base {}\n",
    'src/base.html': '<p>base</p>',
    'src/one/base.ts': themed('one', "'../base.html'"),
    // Only the analyzer can tell.
    'src/two/base.ts': themed('two', 'url'),
  };
  const all = ['src/base.ts', 'src/one/base.ts', 'src/two/base.ts'];
  for (const seen of all) {
    const {few, root} = await app(t, {files: ['src/main.ts']}, files);
    await few.metadata(path.join(root, seen));
    assert.deepEqual(await few.componentsForTemplate(path.join(root, 'src/base.html')), all.map((file) => path.join(root, file)), `after ${seen}`);
  }
});

test('a program that is all checked at once, and edited meanwhile, has the same blocks', async (t) => {
  const {few, root, sources, save, check} = await app(t, {files: ['src/main.ts']});
  const files = sources().map((file) => path.join(root, file));
  const checking = few.typeCheckBlocks(files);
  await save('src/lazy/lazy.ts', APP['src/lazy/lazy.ts'].replace('[lazy]', '[later]'));
  await checking;
  await check();
});

test('starts from the record of the last run, and sees what changed since', async (t) => {
  const {check, restart, record, root, write} = await app(t, {files: ['src/main.ts']});
  /** Waits for the record and resolves to its files. Its layout is in toolchain/engine/src/record.rs. */
  const recorded = async () => {
    for (let i = 0; i < 200 && !fs.existsSync(record); i++) await sleep(20);
    const bytes = fs.readFileSync(record);
    const header = 'ngp-program-7\n'.length;
    assert.equal(bytes.toString('utf8', 0, header), 'ngp-program-7\n');
    const lists = header + 4;
    const at = lists + 4 + bytes.readUInt32LE(lists) * 4;
    const text = (from) => bytes.toString('utf8', from + 4, from + 4 + bytes.readUInt32LE(from));
    const files = Array.from({length: bytes.readUInt32LE(at)}, (_, i) => text(bytes.readUInt32LE(at + 4 + i * 4)));
    // The libraries' declarations are in it too.
    return files.map((file) => path.relative(root, file.replace(/^\\\\\?\\/, ''))).filter((file) => !file.startsWith('../')).sort();
  };
  // A file as young as these isn't recorded: another edit could leave it the same time.
  await sleep(2100);
  fs.rmSync(record, {force: true});
  await restart();
  const first = await check();
  assert.deepEqual(await recorded(), [...REACHED].sort());
  await restart();
  assert.deepEqual(await check(), first, 'nothing changed');

  // The same size, and the modification time it had.
  const routes = path.join(root, 'src/lazy/routes.ts');
  const {atime, mtime} = fs.statSync(routes);
  write('src/lazy/routes.ts', APP['src/lazy/routes.ts'].replace('./lazy.module', './lazx.module'));
  fs.utimesSync(routes, atime, mtime);
  await restart();
  assert.deepEqual((await check())['src/lazy/lazy.ts'], [null], 'an edit that keeps size and modification time');
  write('src/lazy/lazx.module.ts', APP['src/lazy/lazy.module.ts']);
  await restart();
  assert.deepEqual((await check())['src/lazy/lazy.ts'], ['lazx.module.ts'], 'a new file');
  fs.rmSync(path.join(root, 'libs/shared/shared.module.ts'));
  await restart();
  assert.deepEqual((await check())['libs/shared/highlight.ts'], [null], 'a deleted file');

  // Cut short or damaged: whatever it doesn't say is read from the disk.
  await sleep(2100);
  fs.rmSync(record);
  await restart();
  const last = await check();
  await recorded();
  const whole = fs.readFileSync(record);
  const damaged = Buffer.from(whole).fill(0xff, 40, 80);
  for (const bytes of [whole.subarray(0, 10), whole.subarray(0, 60), whole.subarray(0, whole.length >> 1), whole.subarray(0, -3), damaged]) {
    fs.writeFileSync(record, bytes);
    await restart();
    assert.deepEqual(await check(), last);
  }
});

/** An app whose imports also go through a link, a package's entry, and a tsconfig that another extends. */
async function linkedApp(t, prepare = () => {}, isYoung = false) {
  const library = (name) => ngModule(`${name}Module`, [['Alone', '../../src/alone']]);
  const manifest = (entry) => JSON.stringify({name: 'linked', type: 'module', exports: entry});
  const project = await app(t, {files: ['src/main.ts']}, {
    ...APP,
    'src/main.ts': `import 'linked';\nimport './late/late.module';\n${APP['src/main.ts']}`,
    'libs/shared/other.ts': `export * from './highlight';\nexport class SharedModule {}\n`,
    'libs/linked/package.json': manifest('./none.ts'),
    'libs/linked/none.ts': 'export {};\n',
    'libs/linked/one.ts': library('One'),
    'libs/other/package.json': manifest('./other.ts'),
    'libs/other/other.ts': library('Other'),
  });
  const {check, write, root, record} = project;
  const at = (file) => path.join(root, file);
  const base = (shared) => JSON.stringify({compilerOptions: {paths: {'@shared': [shared]}}});
  write('tsconfig.json', JSON.stringify({extends: './tsconfig.base.json', files: ['src/main.ts'], compilerOptions: {target: 'es2022', module: 'preserve', moduleResolution: 'bundler', strict: true}}));
  write('tsconfig.base.json', base('./libs/shared/index.ts'));
  fs.mkdirSync(at('node_modules'));
  fs.symlinkSync('../libs/linked', at('node_modules/linked'));
  const linked = {write, at, library, manifest, base};
  prepare(linked);
  const recordId = () => fs.statSync(record, {throwIfNoEntry: false})?.ino;
  /** Starts again, to take the program from the record, or to read it all and record that. */
  const restart = async (from) => {
    const before = recordId();
    await project.restart();
    const owners = await check();
    for (let i = 0; from === 'disk' && i < 250 && recordId() === before; i++) await sleep(20);
    // A record that shouldn't be replaced has this long to be.
    if (from === 'record') await sleep(200);
    assert.equal(recordId() === before ? 'record' : 'disk', from);
    return owners;
  };
  // Records everything: with its stamp, or, where a file is so young that another edit could leave
  // it the same one, with a hash of its text.
  await sleep(isYoung ? 0 : 2100);
  fs.rmSync(record, {force: true});
  const first = await restart('disk');
  assert.deepEqual(await restart('record'), first, 'nothing changed');
  return {...linked, restart, first};
}

test('takes the program from the record, whatever else is in its folders', async (t) => {
  const {write, at, restart, first} = await linkedApp(t);
  assert.deepEqual([first['libs/shared/highlight.ts'], first['src/alone.ts']], [['shared.module.ts'], [null]]);

  write('build.log', 'x');
  write('src/lazy/notes.txt', 'x');
  fs.mkdirSync(at('dist'));
  assert.deepEqual(await restart('record'), first, 'files and folders no import names');

  const {'src/lazy/routes.ts': routes} = APP;
  write('routes.tmp', `import '../unreached.module';\n${routes}`);
  fs.renameSync(at('routes.tmp'), at('src/lazy/routes.ts'));
  assert.deepEqual((await restart('record'))['src/alone.ts'], ['unreached.module.ts'], 'a source saved by replacing it');
  write('src/lazy/routes.ts', routes);
  assert.deepEqual(await restart('record'), first, 'a source changed back');
});

test('reads the program again when an import could lead elsewhere', {concurrency: true}, async (t) => {
  const addLate = ({write, library}) => write('src/late/late.module.ts', library('Late').replace('../../src/', '../'));
  const changes = {
    'a folder that was not there': {change: addLate, file: 'src/alone.ts', owner: 'late.module.ts'},
    'a folder that was there': {prepare: addLate, change: ({at}) => fs.rmSync(at('src/late'), {recursive: true}), file: 'src/alone.ts', owner: null},
    "a package's entry": {change: ({write, manifest}) => write('libs/linked/package.json', manifest('./one.ts')), file: 'src/alone.ts', owner: 'one.ts'},
    'where a link leads': {
      change({at}) {
        fs.rmSync(at('node_modules/linked'));
        fs.symlinkSync('../libs/other', at('node_modules/linked'));
      },
      file: 'src/alone.ts',
      owner: 'other.ts',
    },
    'a tsconfig that another extends': {change: ({write, base}) => write('tsconfig.base.json', base('./libs/shared/other.ts')), file: 'libs/shared/highlight.ts', owner: null},
  };
  // Together: half of them wait for their files to be old enough for a stamp.
  await Promise.all(
    Object.entries(changes).flatMap(([what, {prepare, change, file, owner}]) =>
      [false, true].map((isYoung) =>
        t.test(`${what}${isYoung ? ', right after the first start' : ''}`, async (t) => {
          const project = await linkedApp(t, prepare, isYoung);
          assert.notDeepEqual(project.first[file], [owner]);
          change(project);
          assert.deepEqual((await project.restart('disk'))[file], [owner]);
        }),
      ),
    ),
  );
});

test('an engine without ProgramFiles, or a program that is closed first, leaves the analyzer as it was', async (t) => {
  const {root, record} = await app(t, {files: ['src/main.ts']});
  const {analyzeWhatsAsked, readProgram} = await import('../dist/program-files.js');
  const [older, tsconfig] = [path.join(root, 'older.cjs'), path.join(root, 'tsconfig.json')];
  fs.writeFileSync(older, 'module.exports = {};');
  assert.equal(readProgram(older, tsconfig, record), null);

  const program = readProgram(nativeBindingPath(toolchain), tsconfig, record);
  program.files.close();
  const asked = analyzeWhatsAsked({setEntryPoints: () => assert.fail(), getMetadataForFile: async (file) => file}, program);
  assert.equal(await asked.getMetadataForFile('a.ts'), 'a.ts');
});

test('the dev server reads the program this way, and a build only to keep it', async () => {
  const root = await copyFixture('ng-build-app', 'entry-points');
  after(() => fs.rmSync(root, {recursive: true, force: true}));
  const records = () => fs.globSync('.vite/vite-plugin-ngp/*.program', {cwd: root});
  await build(root, {typeCheck: false, cache: false});
  assert.deepEqual(records(), []);
  /** Which file the record is once a server has started, answered a request and closed. */
  const serve = async () => {
    const server = await createServer({root, cacheDir: path.join(root, '.vite'), configFile: false, logLevel: 'silent', server: {port: 0}, plugins: ngp({toolchain, typeCheck: false})});
    try {
      assert.match((await server.transformRequest('/src/app.ts')).code, /ɵɵdefineComponent/);
      for (let i = 0; i < 200 && records().length === 0; i++) await sleep(20);
      // Reading everything again replaces the record right after.
      await sleep(300);
      assert.equal(records().length, 1);
      return fs.statSync(path.join(root, records()[0])).ino;
    } finally {
      await server.close();
    }
  };
  const first = await serve();
  assert.equal(await serve(), first, 'the second server reads the record of the first, which had just written its tsconfig');
  // Everything the plugin itself wrote is old enough for a stamp now.
  await sleep(2100);
  fs.rmSync(path.join(root, records()[0]));
  const record = await serve();
  assert.equal(await serve(), record, 'a restarted server reads the record, and nothing it writes on the way makes it stale');
});

test('the engine exports what Angular\'s own build of it does', () => {
  const engine = createRequire(import.meta.url)(nativeBindingPath(toolchain));
  const methods = Object.getOwnPropertyNames(engine.Analyzer.prototype);
  for (const name of ['analyzeOptimized', 'getMetadataForFile', 'invalidateFiles', 'setEntryPoints', 'updateFileContent']) {
    assert.ok(methods.includes(name), name);
  }
});
