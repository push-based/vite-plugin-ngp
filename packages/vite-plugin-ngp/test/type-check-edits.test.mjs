// After an edit the dev server checks the edited files first, as a preview, and then the whole app
// (decision 188 in docs/decisions.md). Whatever is edited, the preview has to be right about the edited
// file, and what's known in the end has to be what a check finds from nothing.
// Run `pnpm build` first; needs an ngp toolchain build.

import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import {createRequire} from 'node:module';
import * as path from './paths.mjs';
import {test} from 'node:test';
import {setTimeout as sleep} from 'node:timers/promises';
import {createLogger, createServer} from 'vite';
import {NgpCompiler} from '../dist/compiler.js';
import {ngp} from '../dist/index.js';
import {nativeBindingPath} from '../dist/ngp-api.js';
import {fileReader} from '../dist/program-files.js';
import {EditChecks} from '../dist/type-check-edits.js';
import {diagnosticsOf, TypeChecker} from '../dist/type-check.js';
import {Tsconfig} from '../dist/tsconfig.js';
import {fileURLToPath} from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const toolchainDir = process.env.NGP_TOOLCHAIN ?? path.join(repo, 'toolchain/out');

const component = (name, template, body, more = '') =>
  `import {Component, input} from '@angular/core';\n${more}\n@Component({selector: 'app-${name.toLowerCase()}', ${template}})\nexport class ${name} {\n  ${body}\n}\n`;
const PARENT = `import {Child} from './child';\n`;
const child = (body) => component('Child', 'template: `<b>{{ label() }}</b>`', body);
const parent = (body) => component('Parent', "templateUrl: './parent.html', imports: [Child]", body, PARENT);
const old = (decorated, body, more = '') =>
  `import {Component, NgModule} from '@angular/core';\n${more}@Component({selector: 'app-old', template: '<app-older [of]="of" />', standalone: false})\nexport class Old { ${body} }\n@NgModule({${decorated}})\nexport class OldModule {}\n`;

/** `size` has the type that the constructor gives it. */
const work = ({imports = '', start = 'this.size = 0;', run = 'return by;', stop = 'void 0;', total = 'by => by'} = {}) =>
  `${imports}export class Work {\n  size;\n  constructor(private readonly by: number) { ${start} }\n  run(by: number): number { ${run} }\n  stop() { ${stop} }\n}\nexport const total = (${total.split(' =>')[0]}: number) =>${total.split('=>')[1]};\n`;

/** Each file with the texts that the edits choose from. The first ones have no errors. */
const FILES = {
  'src/globals.d.ts': ['declare const brand: string;\n', 'declare const brand: number;\n'],
  'src/shout.ts': ['export {};\ndeclare global { interface String { shout(): string } }\n', 'export {};\ndeclare global { interface String { shout(): number } }\n'],
  // Nothing that uses `z` imports this one.
  'src/deeper.ts': ["import './point';\ndeclare /* more */ module './point' { interface Point { z: number } }\n", "import './point';\ndeclare module './point' { interface Point { z: string } }\n"],
  'src/point.ts': ['export interface Point { x: number }\n', 'export interface Point { x: number }\n// The same to others.\n', 'export interface Point { x: string }\n'],
  'src/depth.ts': [
    "import type {Point} from './point';\nexport const depth = (point: Point): number => point.z;\n",
    "import type {Point} from './point';\nexport const depth = (point: Point): number => point.z + 1;\n",
    "import type {Point} from './point';\nexport const depth = (point: Point): number => point.x;\n",
    "import type {Point} from './point';\nexport const depth = (point: Point): number => point.y;\n",
  ],
  'src/size.ts': [
    'export function size(of: string) {\n  return of.length;\n}\n',
    'export function size(of: string) {\n  const twice = of + of;\n  return twice.length;\n}\n',
    'export function size(of: string) {\n  return of.shout();\n}\n',
    'export function size(of: string) {\n  return of.nothing;\n}\n',
    'export function sizes(of: string) {\n  return of.length;\n}\n',
  ],
  'src/uses-size.ts': [
    "import {size} from './size';\nexport const four: number = size('four');\n",
    "import {size} from './size';\nexport const four: number = size(brand);\n",
    "import {size} from './size';\nexport const four: string = size('four');\n",
  ],
  // Adds a file to the program that says something global.
  'src/late.ts': [
    'export const late: number = 1;\n',
    "import {of} from '../more/late';\nexport const late: number = of;\n",
    "import '../more/late';\nexport const late: number = later;\n",
    "import '../more/late';\nexport const late: string = later;\n",
  ],
  'src/uses-late.ts': ['export const uses = 1;\n', 'export const uses: number = later;\n'],
  'src/child.ts': [
    child("label = input('');"),
    child("label = input('');\n  count(): number { return 1; }"),
    child("label = input('');\n  count(): number { return 'a'; }"),
    child('label = input(0);'),
    child("labels = input('');"),
  ],
  'src/parent.ts': [parent("title = 'a';"), parent("title = 'b';\n  size = 1;"), parent('title = 1;'), parent("titel = 'a';")],
  'src/parent.html': ['<app-child [label]="title" />\n', '<p></p>\n<app-child [label]="title.trim()" />\n', '<app-child [label]="title.nothing" />\n', '<app-child />{{ size }}\n'],
  'src/old.ts': [old('declarations: [Old, Older]', 'of = 1;', "import {Older} from './older';\n"), old('declarations: [Old]', 'of = 1;'), old('declarations: [Old, Older]', "of = 'a';", "import {Older} from './older';\n")],
  'src/older.ts': ['number', 'string', 'number | string'].map(
    (type) => `import {Component, Input} from '@angular/core';\n@Component({selector: 'app-older', template: '{{ of }}', standalone: false})\nexport class Older { @Input() of!: ${type}; private was = 1; }\n`,
  ),
  // Others see the same of it after most of these.
  'src/work.ts': [
    work(),
    work({run: 'return by + 1;'}),
    work({run: "return 'a';"}),
    work({start: 'this.size = by;'}),
    work({start: "this.size = 'a';"}),
    work({imports: "import {depth} from './depth';\n", stop: 'void depth({x: 1, z: 1});'}),
    work({imports: "import {depth} from './depth';\n", stop: 'void depth(1);'}),
    work({stop: 'return 1;'}),
    work({stop: "throw new Error('b');"}),
    work({total: "by => 'a'.length + by"}),
    work({total: "by => 'a' + by"}),
  ],
  'src/uses-work.ts': [
    "import {total, Work} from './work';\nexport const stopped: void = new Work(1).stop();\nexport const size: number = new Work(1).size + total(1);\n",
    "import {total, Work} from './work';\nexport const stopped: number = new Work(1).stop();\nexport const size: string = new Work(1).size + total(1);\n",
  ],
  'src/broken.ts': ['export const whole = 1;\n', 'export const whole = ;\n', "export const whole: number = 'a';\n"],
};
/** The first edits. The last one takes a file out of the program that says something global, and nothing in the edited file tells others. */
const FIRST = [['src/late.ts', 1], ['src/uses-late.ts', 1], ['src/late.ts', 0], ['src/late.ts', 1], ['src/late.ts', 0]];
const ELSEWHERE = {
  // The checker lists the file that isn't there, and says nothing of it.
  'src/shims.d.ts': '/// <reference types="nowhere" />\ndeclare const shim: string;\n',
  'more/late.ts': 'export const of = 1;\ndeclare global { const later: number; }\n',
};

/** An app of `FILES`, and a compiler for it. Vite's watcher leaves out everything below a `node_modules`. */
async function app(t, parent = 'node_modules') {
  await fs.mkdir(path.join(repo, parent), {recursive: true});
  const dir = await fs.mkdtemp(path.join(repo, parent, '.cache-type-check-'));
  // Windows can't remove a folder that something still has open.
  const open = [];
  t.after(async () => {
    await Promise.all(open.map((each) => each.close()));
    await fs.rm(dir, {recursive: true, force: true, maxRetries: 10, retryDelay: 100});
  });
  const write = async (file, text) => {
    await fs.mkdir(path.dirname(path.join(dir, file)), {recursive: true});
    await fs.writeFile(path.join(dir, file), text);
  };
  await write(
    'tsconfig.json',
    JSON.stringify({
      compilerOptions: {strict: true, target: 'ES2022', module: 'preserve', skipLibCheck: true, types: []},
      angularCompilerOptions: {strictTemplates: true},
      include: ['src/**/*.ts'],
    }),
  );
  const chosen = new Map(Object.keys(FILES).map((file) => [file, 0]));
  await Promise.all([...Object.entries(FILES).map(([file, [text]]) => write(file, text)), ...Object.entries(ELSEWHERE).map(([file, text]) => write(file, text))]);
  // With more files than an edit leads to, as an app has.
  await Promise.all(Array.from({length: 40}, (_, i) => write(`src/other/${i}.ts`, `export const other = ${i};\n`)));

  const tsconfig = path.join(dir, 'tsconfig.json');
  const compiler = await NgpCompiler.create({toolchainDir, engine: 'native', tsconfig, analyzerTsconfig: tsconfig, enableHmr: false});
  open.push(compiler);
  return {dir, tsconfig, compiler, chosen, write, open};
}

for (const checker of ['tsgo', 'tsrs']) {
  const isInstalled = () => {
    try {
      return Boolean(createRequire(import.meta.url).resolve('tsrs/package.json'));
    } catch {
      return false;
    }
  };
  test(`after any edits, knows what a check from nothing finds, with ${checker}`, {skip: checker === 'tsrs' && !isInstalled() && "tsrs isn't installed"}, async (t) => {
    const {dir, tsconfig, compiler, chosen, write} = await app(t);
    const config = new Tsconfig(tsconfig);
    const open = (outDir) => new TypeChecker({tsconfig, config, outDir: path.join(dir, outDir), cwd: dir, checker});
    const inApp = await open('unused').programFiles();
    const blocks = async () => compiler.typeCheckBlocks(inApp);
    /** What a dev server starts with. */
    let inServer;
    const start = () => {
      inServer?.close();
      inServer = open('node_modules/.vite/type-check');
      return new EditChecks({checker: inServer, blocks, files: async () => ({inApp, edited: []}), reader: fileReader(nativeBindingPath(toolchainDir))});
    };
    let checks = start();
    const text = ({diagnostics}) => diagnostics.map((d) => `${path.relative(dir, d.file ?? '')}:${d.line}:${d.column} ${d.code} ${d.message}`);

    assert.deepEqual(text(await checks.checkAll()), []);

    let seed = 3;
    const upTo = (count) => (seed = (seed * 48271) % 2147483647) % count;
    const edited = new Set();
    const counts = {edits: 0, early: 0};
    /** Most edits are to the file that was edited last, and one that can't be parsed is mended at once. */
    const any = () => {
      const isAgain = chosen.get('src/broken.ts') === 1 || upTo(4) > 0;
      const file = isAgain ? [...edited].at(-1) : Object.keys(FILES)[upTo(chosen.size)];
      return [file, (chosen.get(file) + 1 + upTo(FILES[file].length - 1)) % FILES[file].length];
    };
    for (let step = 0; step < 70; step++) {
      for (const [file, choice] of FIRST[step] ? [FIRST[step]] : Array.from({length: upTo(5) === 0 ? 2 : 1}, any)) {
        chosen.set(file, choice);
        edited.delete(file);
        edited.add(file);
        await write(file, FILES[file][choice]);
        await compiler.update(path.join(dir, file), FILES[file][choice], 'watcher');
        checks.edit(path.join(dir, file));
      }
      if (step % 8 === 7) {
        checks = start();
      }
      const expected = text(await open(`fresh/${step}`).check(await blocks()));
      const at = `after ${step + 1}: ${[...chosen].filter(([, choice]) => choice > 0).join(' ')}`;

      counts.edits++;
      const early = await checks.checkEdits();
      if (early) {
        counts.early++;
        // Already right about the last file that was edited.
        const last = [...edited].at(-1);
        const ofLast = (lines) => lines.filter((line) => line.startsWith(`${last}:`));
        assert.deepEqual(ofLast(text(early)), ofLast(expected), at);
      }
      assert.deepEqual(text(await checks.checkAll()), expected, at);
    }
    t.diagnostic(JSON.stringify(counts));
    assert.ok(counts.early > 30, JSON.stringify(counts));
  });
}

test('a check of the whole app leaves what was found in a template since it began', async (t) => {
  const {dir, tsconfig, compiler, write} = await app(t);
  const checker = new TypeChecker({tsconfig, outDir: path.join(dir, 'node_modules/.vite/type-check'), cwd: dir});
  const checks = new EditChecks({checker, blocks: async () => compiler.typeCheckBlocks(await checker.programFiles()), files: async () => ({inApp: [], edited: []}), reader: fileReader(nativeBindingPath(toolchainDir))});
  const edit = async (file, choice) => {
    await write(file, FILES[file][choice]);
    await compiler.update(path.join(dir, file), FILES[file][choice], 'watcher');
    checks.edit(path.join(dir, file));
  };
  const codes = (found) => found.diagnostics.map((d) => `${path.basename(d.file ?? '')} ${d.code}`);
  await checks.checkAll();
  await edit('src/parent.ts', 1);
  await checks.checkEdits();

  // It has read the template as it was, and ends after the check of the edited one.
  const {promise: isLate, resolve: end} = Promise.withResolvers();
  const all = checker.checkAll.bind(checker);
  let hasRead;
  const reading = new Promise((resolve) => (hasRead = resolve));
  checker.checkAll = async (blocks) => {
    const checked = await all(blocks);
    hasRead();
    await isLate;
    return checked;
  };
  const older = checks.checkAll();
  await reading;
  await edit('src/parent.html', 2);
  assert.deepEqual(codes(await checks.checkEdits()), ['parent.html TS2339']);
  end();
  assert.deepEqual(codes(await older), ['parent.html TS2339'], 'the older check knows nothing of it');
  checker.checkAll = all;
  assert.deepEqual(codes(await checks.checkAll()), ['parent.html TS2339']);
});

test("a file that isn't in the app isn't checked with it", async (t) => {
  const {dir, tsconfig, compiler, write} = await app(t);
  const checker = new TypeChecker({tsconfig, outDir: path.join(dir, 'node_modules/.vite/type-check'), cwd: dir});
  const checks = new EditChecks({checker, blocks: async () => compiler.typeCheckBlocks(await checker.programFiles()), files: async () => ({inApp: [], edited: []}), reader: fileReader(nativeBindingPath(toolchainDir))});
  await checks.checkAll();
  await write('specs/app.spec.ts', "describe('an app', () => {});\n");
  checks.edit(path.join(dir, 'specs/app.spec.ts'));
  assert.equal(await checks.checkEdits(), null);
  await write('src/size.ts', FILES['src/size.ts'][3]);
  checks.edit(path.join(dir, 'src/size.ts'));
  assert.deepEqual((await checks.checkEdits()).diagnostics.map((d) => d.code), ['TS2339']);
});

/** A dev server for `app`, whose tsconfig lists only `src/main.ts` when `isListed`, and what its type check says. */
async function serve(t, isListed, options) {
  const {dir, write, open} = await app(t, 'packages/vite-plugin-ngp/test/.tmp');
  if (isListed) {
    const {include, ...tsconfig} = JSON.parse(await fs.readFile(path.join(dir, 'tsconfig.json'), 'utf8'));
    await write('tsconfig.json', JSON.stringify({...tsconfig, files: ['src/main.ts']}));
  }
  await write('src/main.ts', "import './parent';\nexport const load = () => import('./lazy');\n");
  await write('src/lazy.ts', component('Lazy', "template: '{{ size }}'", 'size = 1;'));
  const checks = [];
  const say = (message) => message.includes('type-check: ') && checks.push(message);
  const logger = {...createLogger('silent'), info: say, warn: say, error: say};
  const plugins = [ngp({toolchain: toolchainDir, entries: ['src/main.ts'], ...options})];
  const server = await createServer({root: dir, configFile: false, customLogger: logger, server: {port: 0, host: '127.0.0.1', preTransformRequests: false}, optimizeDeps: {noDiscovery: true}, plugins});
  open.push(server);
  // It doesn't report what happens before, and on Linux not what happens right after either.
  const isWatching = new Promise((resolve) => server.watcher.once('ready', resolve));
  await server.listen();
  await isWatching;
  await sleep(200);
  const until = async (isIt) => {
    for (let i = 0; !isIt(checks.at(-1) ?? ''); i++) {
      assert.ok(i < 300, checks.join('\n'));
      await sleep(50);
    }
  };
  return {server, write, checks, until};
}

test("the dev server doesn't check the component of a spec that was edited", async (t) => {
  const {server, write, checks, until} = await serve(t, false);
  await write('src/size.ts', FILES['src/size.ts'][3]);
  await server.transformRequest('/src/parent.ts');
  await until((message) => message.includes('size.ts'));
  await write('specs/host.spec.ts', component('Host', "template: '{{ size }}'", "size = describe('a host', () => {});"));
  // The watcher has it before the next one.
  await sleep(300);
  await write('src/size.ts', FILES['src/size.ts'][0]);
  await until((message) => /no errors/.test(message));
  // That may be a check of the edited file alone. Another follows.
  await sleep(2000);
  assert.match(checks.at(-1), /no errors/);
  assert.ok(!checks.join().includes('host.spec.ts'));
});

for (const engine of ['native', 'wasm']) {
  test(`the dev server checks the edited component of a route that no page has been to, with the ${engine} engine`, async (t) => {
    const {server, write, until} = await serve(t, true, {engine});
    // Before the first check, which then is the first to tell what the app imports.
    await write('src/lazy.ts', component('Lazy', "template: '{{ sise }}'", 'size = 1;'));
    await sleep(300);
    await server.transformRequest('/src/main.ts');
    await until((message) => /lazy\.ts.*TS2339/.test(message) || /'sise'/.test(message));
    await write('src/lazy.ts', component('Lazy', "template: '{{ size }}'", 'size = 1;'));
    await until((message) => /no errors/.test(message));
    await write('src/lazy.ts', component('Lazy', "template: '{{ size.sise }}'", 'size = 1;'));
    await until((message) => /'sise'/.test(message));
  });
}

const LAZY = (of) => component('Lazy', `template: '{{ ${of} }}'`, 'size = 1;');
const ROUTE = "import './parent';\nexport const load = () => import('./lazy');\n";

/**
 * `app` as a dev server has it before a page is loaded: the tsconfig lists `src/main.ts`, which imports
 * a route that nothing has been to. That route and a spec are edited, so the watcher has reported both.
 */
async function route(t, checker, options = {}) {
  const {dir, tsconfig, compiler, write} = await app(t);
  const {include, ...config} = JSON.parse(await fs.readFile(tsconfig, 'utf8'));
  await write('tsconfig.json', JSON.stringify({...config, compilerOptions: {...config.compilerOptions, ...options}, files: ['src/main.ts']}));
  await write('src/main.ts', ROUTE);
  await write('src/lazy.ts', LAZY('size'));
  await write('specs/host.spec.ts', component('Host', "template: '{{ sise }}'", "size = describe('a host', () => {});"));
  const typeChecker = new TypeChecker({tsconfig, outDir: path.join(dir, 'node_modules/.vite/type-check'), cwd: dir, checker});
  const inApp = [path.join(dir, 'src/main.ts')];
  const edited = [path.join(dir, 'src/lazy.ts'), path.join(dir, 'specs/host.spec.ts')];
  const start = () =>
    new EditChecks({
      checker: typeChecker,
      blocks: async (unloaded) => compiler.typeCheckBlocks([...inApp, ...unloaded]),
      files: async () => ({inApp, edited}),
      reader: fileReader(nativeBindingPath(toolchainDir)),
    });
  const checks = start();
  const edit = async (file, text) => {
    await write(file, text);
    await compiler.update(path.join(dir, file), text, 'watcher');
    checks.edit(path.join(dir, file));
  };
  /** What one check of the whole app finds, and how often it ran the checker for it. */
  const all = typeChecker.checkAll.bind(typeChecker);
  const whole = async (from = checks) => {
    let runs = 0;
    typeChecker.checkAll = (blocks) => {
      runs++;
      return all(blocks);
    };
    const {diagnostics} = await from.checkAll();
    typeChecker.checkAll = all;
    return {found: diagnostics.map((d) => `${path.basename(d.file ?? '')} ${d.code}`), runs};
  };
  return {typeChecker, start, edit, whole};
}

/** What TypeScript reports along with the errors in the types, and a check isn't complete with. */
const BESIDE_TYPES = {
  'a type that is imported as a value': {options: {verbatimModuleSyntax: true}, main: "import {Point} from './point';\n", error: 'main.ts TS1484'},
  'an option that the tsconfig misspells': {options: {strictt: true}, main: '', error: 'tsconfig.json TS5025'},
};

for (const checker of ['tsgo', 'tsrs']) {
  const isInstalled = () => {
    try {
      return Boolean(createRequire(import.meta.url).resolve('tsrs/package.json'));
    } catch {
      return false;
    }
  };
  const skip = checker === 'tsrs' && !isInstalled() && "tsrs isn't installed";

  for (const [name, {options, main, error}] of Object.entries(BESIDE_TYPES)) {
    test(`${name} doesn't hide the error of an edited route that no page has been to, with ${checker}`, {skip}, async (t) => {
      const {edit, whole} = await route(t, checker, options);
      await edit('src/main.ts', main + ROUTE);
      await edit('src/lazy.ts', LAZY('sise'));
      // The first check is the first to tell what the app imports. The spec isn't in it.
      assert.deepEqual(await whole(), {found: ['lazy.ts TS2339', error], runs: 2});
      await edit('src/lazy.ts', LAZY('size'));
      assert.deepEqual(await whole(), {found: [error], runs: 1});
      await edit('src/lazy.ts', LAZY('size.sise'));
      assert.deepEqual(await whole(), {found: ['lazy.ts TS2339', error], runs: 1});
    });
  }

  test(`a file that can't be parsed doesn't hide the error of an edited route for longer than it's there, with ${checker}`, {skip}, async (t) => {
    const {edit, whole} = await route(t, checker);
    // The rest of it is text, the import of the route too.
    const unparsed = 'export const text = `;\n' + ROUTE;
    await edit('src/lazy.ts', LAZY('sise'));
    await edit('src/main.ts', unparsed);
    assert.deepEqual((await whole()).found, ['main.ts TS1160']);
    await edit('src/main.ts', ROUTE);
    assert.deepEqual((await whole()).found, ['lazy.ts TS2339']);
    await edit('src/main.ts', unparsed);
    assert.deepEqual((await whole()).found, ['main.ts TS1160']);
    await edit('src/main.ts', ROUTE);
    assert.deepEqual((await whole()).found, ['lazy.ts TS2339']);
  });

  test(`a route that the app imports no more isn't checked with it, with ${checker}`, {skip}, async (t) => {
    const {edit, whole} = await route(t, checker);
    await edit('src/lazy.ts', LAZY('sise'));
    assert.deepEqual(await whole(), {found: ['lazy.ts TS2339'], runs: 2});
    // What the check reads tells that it's gone, so it runs once more, and only once.
    await edit('src/main.ts', "import './parent';\n");
    assert.deepEqual(await whole(), {found: [], runs: 2});
    assert.deepEqual(await whole(), {found: [], runs: 1});
    await edit('src/main.ts', ROUTE);
    assert.deepEqual(await whole(), {found: ['lazy.ts TS2339'], runs: 2});
    assert.deepEqual(await whole(), {found: ['lazy.ts TS2339'], runs: 1});
  });

  test(`a check that was stopped doesn't go by what an older one read, with ${checker}`, {skip}, async (t) => {
    const {typeChecker, start, edit, whole} = await route(t, checker);
    await edit('src/lazy.ts', LAZY('sise'));
    assert.deepEqual(await whole(), {found: ['lazy.ts TS2339'], runs: 2});
    // The next dev server finds that build info in its folder, of an app that imported the route.
    await edit('src/main.ts', "import './parent';\n");
    const all = typeChecker.checkAll.bind(typeChecker);
    // Paused, it can't end before it's stopped.
    const stopped = async (blocks) => {
      typeChecker.pause();
      const checked = all(blocks);
      let isOver = false;
      checked.finally(() => (isOver = true)).catch(() => {});
      while (!typeChecker.child && !isOver) {
        await sleep(1);
      }
      typeChecker.abort();
      return checked;
    };
    const next = start();
    let runs = 0;
    typeChecker.checkAll = (blocks) => (runs++ === 0 ? stopped(blocks) : all(blocks));
    const {diagnostics} = await next.checkAll();
    typeChecker.checkAll = all;
    assert.deepEqual([diagnostics.map((d) => d.code), runs], [['TS0'], 1]);
    assert.deepEqual(await whole(next), {found: [], runs: 1});
  });
}

/** What changes between two builds, in a way that none of the files that were read before shows, or only in part. */
const BETWEEN = {
  'an unused local': {
    options: {noUnusedLocals: true},
    files: {'src/a.ts': 'export function f(): void {}\n'},
    then: {'src/a.ts': 'export function f(): void { function g(x) { return x; } void g; const unused = 1; }\n'},
    finds: ['a.ts TS6133', 'a.ts TS7006'],
  },
  'a script that becomes a module': {
    options: {moduleDetection: 'legacy'},
    files: {'src/a.ts': 'class Foo {}\n', 'src/b.ts': 'export const f = new Foo();\n', 'src/c.ts': 'export {};\n'},
    then: {'src/a.ts': "import {} from './c';\nclass Foo {}\n"},
    finds: ['b.ts TS2304'],
  },
  'a target of `paths` that comes before the one that was there': {
    options: {paths: {lib: ['../more/first', '../more/second']}},
    files: {'src/a.ts': "import {x} from 'lib';\nexport const a: number = x;\n", 'more/second.ts': 'export const x = 1;\n'},
    then: {'more/first.ts': "export const x = 'a';\n"},
    finds: ['a.ts TS2322'],
  },
  'declarations beside a JavaScript module': {
    files: {'src/a.ts': "import {x} from '../more/x.cjs';\nexport const a: number = x;\n", 'more/x.cjs': 'exports.x = 1;\n', 'more/x.d.cts': 'export declare const x: number;\n'},
    then: {'more/x.cts': "export const x = 'a';\n"},
    finds: ['a.ts TS2322'],
  },
  'an unknown option in an extended tsconfig': {
    files: {'base.json': '{}\n', 'src/a.ts': 'export const a = 1;\n'},
    then: {'base.json': '{"compilerOptions": {"strictNullCheckz": true}}\n'},
    finds: ['base.json TS5025'],
  },
  'a package that is another one now': {
    files: {
      'src/a.ts': "import {x} from 'lib';\nexport const a: number = x;\n",
      'one/package.json': '{"name": "lib", "version": "1.0.0", "types": "index.d.ts"}',
      'one/index.d.ts': 'export declare const x: number;\n',
      'two/package.json': '{"name": "lib", "version": "1.0.0", "types": "index.d.ts"}',
      'two/index.d.ts': 'export declare const x: string;\n',
    },
    links: {'node_modules/lib': 'one'},
    relink: {'node_modules/lib': 'two'},
    finds: ['a.ts TS2322'],
  },
};

for (const checker of ['tsgo', 'tsrs']) {
  const isInstalled = () => {
    try {
      return Boolean(createRequire(import.meta.url).resolve('tsrs/package.json'));
    } catch {
      return false;
    }
  };
  test(`a repeated check finds what the first would, with ${checker}`, {skip: checker === 'tsrs' && !isInstalled() && "tsrs isn't installed"}, async (t) => {
    await Promise.all(
      Object.entries(BETWEEN).map(async ([name, {options = {}, files, then = {}, links = {}, relink = {}, finds}]) => {
        const dir = await fs.mkdtemp(path.join(repo, 'node_modules/.cache-type-check-'));
        t.after(() => fs.rm(dir, {recursive: true, force: true}));
        const write = async (all) => {
          for (const [file, text] of Object.entries(all)) {
            await fs.mkdir(path.dirname(path.join(dir, file)), {recursive: true});
            await fs.writeFile(path.join(dir, file), text);
          }
        };
        const link = async (all) => {
          for (const [from, to] of Object.entries(all)) {
            await fs.mkdir(path.dirname(path.join(dir, from)), {recursive: true});
            await fs.rm(path.join(dir, from), {recursive: true, force: true});
            await fs.symlink(path.join(dir, to), path.join(dir, from), 'junction');
          }
        };
        const compilerOptions = {strict: true, target: 'ES2022', module: 'preserve', types: [], ...options};
        await write({'base.json': '{}\n', ...files, 'src/tsconfig.json': JSON.stringify({extends: '../base.json', compilerOptions, include: ['*.ts']})});
        await link(links);
        const check = async (outDir) => {
          const typeChecker = new TypeChecker({tsconfig: path.join(dir, 'src/tsconfig.json'), outDir: path.join(dir, outDir), cwd: dir, checker});
          const {diagnostics} = await typeChecker.check(new Map());
          // The next one goes on from its build info.
          typeChecker.close();
          return diagnostics.map((d) => `${path.basename(d.file ?? '')} ${d.code}`).sort();
        };
        assert.deepEqual(await check('kept'), [], name);
        await write(then);
        await link(relink);
        assert.deepEqual(await check('fresh'), finds, `${name}, from nothing`);
        assert.deepEqual(await check('kept'), finds, name);
      }),
    );
  });
}
