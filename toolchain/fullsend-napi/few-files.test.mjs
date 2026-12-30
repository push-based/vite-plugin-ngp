// `fewFiles` (src/program.rs) against a compiler that takes its entry points from the tsconfig: the
// same metadata, code and type-check block for every file of a small NgModule app, at the start and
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
const angular = path.join(here, '../../packages/vite-plugin-ngp/node_modules/@angular');

const CREATED = 0, DELETED = 1;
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

function app(config) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'few-files-')));
  const write = (file, text) => {
    fs.mkdirSync(path.dirname(path.join(root, file)), {recursive: true});
    fs.writeFileSync(path.join(root, file), text);
  };
  Object.entries(APP).forEach(([file, text]) => write(file, text));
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
      found[file] = {metadata, owners, code, diagnostics, block: await compiler.getTcbForFile(full)};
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
    await other.few.getMetadataForFile(path.join(other.root, 'src/main.ts'));
    const usages = JSON.parse(other.few.getTsFileForTemplate(path.join(other.root, 'src/app.html')));
    assert.deepEqual(usages.map((usage) => usage.tsFilePath), [path.join(other.root, 'src/app.ts')]);
    await other.close();
  });
  assert.equal(few.getTsFileForTemplate(path.join(root, 'src/none.html')), null);
});

test("finds every NgModule the tsconfig's globs include, and new ones", async (t) => {
  const {check, create, remove, close} = app({include: ['src/**/*.ts']});
  t.after(close);
  assert.deepEqual((await check())['src/alone.ts'], ['unreached.module.ts']);
  assert.deepEqual((await remove('src/unreached.module.ts'))['src/alone.ts'], [null]);
  assert.deepEqual((await create('src/new.module.ts', ngModule('NewModule', [['Alone', './alone']])))['src/alone.ts'], ['new.module.ts']);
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
    const folders = bytes.readUInt32LE('ngp-program-2\n'.length);
    const sources = 'ngp-program-2\n'.length + 4 + folders * 4;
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
