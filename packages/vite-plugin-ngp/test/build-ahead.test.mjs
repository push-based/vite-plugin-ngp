// A build compiles its program before Vite asks for it (src/build-ahead.ts). These
// check that the browser and server bundles share one compile, that its output is what compiling
// each module as Vite hands it over gives, that a module another plugin changed is compiled and
// type-checked as changed, and that a type error still stops the build before it writes anything.
// Run `pnpm build` first.

import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import {availableParallelism} from 'node:os';
import * as path from 'node:path';
import {test} from 'node:test';
import {createBuilder, normalizePath} from 'vite';
import {AheadProgram, BuildCompiler} from '../dist/build-ahead.js';
import {CompilePool} from '../dist/compile-pool.js';
import {NgpCompiler} from '../dist/compiler.js';
import {ngp} from '../dist/index.js';
import {nativeBindingPath} from '../dist/ngp-api.js';
import {openSharedAnalyzer} from '../dist/shared-analyzer.js';
import {build, copyFixture, readOutput, recordingLogger, toolchain} from './fixture.mjs';

const skip = availableParallelism() < 4 && 'needs four cores';

/** Counts what each way of compiling a module is asked for, by file name, until the test ends. */
function countCompiles(t) {
  const counts = {ahead: {}, asked: {}};
  // ngp's own threads each have an NgpCompiler, and the pool is what asks them.
  for (const [compiler, method, kind] of [[NgpCompiler, 'compileFromDisk', 'ahead'], [CompilePool, 'compileFromDisk', 'ahead'], [NgpCompiler, 'transform', 'asked']]) {
    const original = compiler.prototype[method];
    t.mock.method(compiler.prototype, method, function (file, ...rest) {
      const name = path.basename(file);
      counts[kind][name] = (counts[kind][name] ?? 0) + 1;
      return original.call(this, file, ...rest);
    });
  }
  return counts;
}

/** An app's plugin that rewrites modules before Angular sees them. */
const rewrite = (change) => ({name: 'app:rewrite', enforce: 'pre', transform: {filter: {id: /\.ts$/}, handler: (code, id) => change(code, path.basename(id))}});

const output = async (root) => (await readOutput(path.join(root, 'dist'))).sort((a, b) => a.name.localeCompare(b.name));
const bundle = async (root) => (await output(root)).map((f) => f.content).join('\n');

test('both bundles come from one compile of the program', {skip}, async (t) => {
  const root = await copyFixture('angular-ssr-app', 'build-ahead');
  const counts = countCompiles(t);
  await build(root, {ssr: true});
  assert.equal(counts.ahead['app.ts'], 1, 'the browser and server bundles share it');
  assert.deepEqual(counts.asked, {}, 'nothing was compiled a second time');
});

test('the output is what compiling each module when Vite asks gives', {skip}, async (t) => {
  for (const sourcemap of [false, true]) {
    const counts = countCompiles(t);
    const ahead = await copyFixture('ng-build-app', `build-ahead-output-${sourcemap}`);
    const config = {build: {sourcemap, minify: false}};
    await build(ahead, {}, {config});
    assert.deepEqual(counts.asked, {});
    const first = await output(ahead);
    // A space at the end is enough: the program's module isn't this one any more.
    await build(ahead, {cache: false}, {config, extra: [rewrite((code) => `${code} `)]});
    assert.ok(counts.asked['app.ts'] >= 1 && counts.asked['banner.ts'] >= 1, 'each was compiled from what Vite handed over');
    assert.deepEqual(await output(ahead), first, `with sourcemap: ${sourcemap}`);
    t.mock.restoreAll();
  }
});

test('a module another plugin changed is compiled as changed, and so is its type-check', {skip}, async () => {
  const root = await copyFixture('ng-build-app', 'build-ahead-changed');
  const status = (text) => rewrite((code, name) => (name === 'app.ts' ? code.replace('{{ status }}', text) : null));

  await build(root, {}, {extra: [status('changed {{ status }}')]});
  assert.match(await bundle(root), /changed /);

  await assert.rejects(build(root, {}, {extra: [status('{{ missing }}')], logger: recordingLogger().logger}), /Property 'missing' does not exist on type 'App'/);

  // The other way round: what's on disk is wrong, and the plugin puts it right.
  const app = path.join(root, 'src/app.ts');
  const source = await fs.readFile(app, 'utf8');
  await fs.writeFile(app, source.replace('{{ status }}', '{{ missing }}'));
  await build(root, {}, {extra: [rewrite((code, name) => (name === 'app.ts' ? source : null))]});
});

test('a module another plugin changed leaves the errors of every other component', {skip}, async () => {
  const root = await copyFixture('ng-build-app', 'build-ahead-others');
  // Only the entry is listed, so the tsconfig doesn't name the components.
  const tsconfig = path.join(root, 'tsconfig.json');
  const {include: _, ...config} = JSON.parse(await fs.readFile(tsconfig, 'utf8'));
  await fs.writeFile(tsconfig, JSON.stringify({...config, files: ['src/main.ts']}));
  const app = path.join(root, 'src/app.ts');
  await fs.writeFile(app, (await fs.readFile(app, 'utf8')).replace('{{ status }}', '{{ missing }}'));
  const extra = [rewrite((code, name) => (name === 'banner.ts' ? code.replace('template: `', 'template: `changed ') : null))];
  for (const cache of [false, true, true]) {
    await assert.rejects(build(root, {cache}, {extra, logger: recordingLogger().logger}), /Property 'missing' does not exist on type 'App'/);
  }
});

test('vite build --watch checks what another plugin made of a template in every build', {skip, timeout: 60_000}, async () => {
  const root = await copyFixture('ng-build-app', 'build-ahead-changed-watch');
  const app = path.join(root, 'src/app.ts');
  const source = await fs.readFile(app, 'utf8');
  const plugins = [rewrite((code, name) => (name === 'app.ts' ? code.replace('{{ status }}', '{{ missing }}') : null)), ngp({toolchain})];
  const builder = await createBuilder({root, cacheDir: path.join(root, '.vite'), configFile: false, logLevel: 'silent', customLogger: recordingLogger().logger, plugins, build: {watch: {}}}, null);
  const watcher = await builder.build(builder.environments.client);
  const errors = [];
  let resume;
  watcher.on('event', ({code, error}) => {
    if (code === 'ERROR' || code === 'END') {
      errors.push(error?.message);
      resume?.();
    }
  });
  try {
    for (let i = 1; i <= 3; i++) {
      while (errors.length === 0) {
        await new Promise((resolve) => (resume = resolve));
      }
      assert.match(errors[0] ?? 'no error', /Property 'missing' does not exist on type 'App'/, `build ${i}`);
      // Rolldown says END after an ERROR as well, and watches from then on.
      await new Promise((resolve) => setTimeout(resolve, 300));
      errors.length = 0;
      await fs.writeFile(app, `${source}\n// ${i}\n`);
    }
  } finally {
    await watcher.close();
  }
});

test('a component that another plugin takes out is not checked', {skip}, async () => {
  const root = await copyFixture('ng-build-app', 'build-ahead-taken-out');
  await fs.writeFile(path.join(root, 'src/debug.ts'), `import {Component} from '@angular/core';\n@Component({selector: 'debug-widget', template: '{{ missing }}'})\nexport class Debug {}\n`);
  await fs.appendFile(path.join(root, 'src/main.ts'), `\nimport {Debug} from './debug';\nconsole.log(Debug);\n`);
  const logger = () => recordingLogger().logger;
  await assert.rejects(build(root, {}, {logger: logger()}), /Property 'missing' does not exist on type 'Debug'/);
  await build(root, {}, {logger: logger(), extra: [rewrite((_code, name) => (name === 'debug.ts' ? 'export class Debug {}' : null))]});
  await assert.rejects(build(root, {}, {logger: logger()}), /Property 'missing' does not exist on type 'Debug'/, 'and is again without that plugin');
});

test('a build that fails for one bundle leaves no folder behind', {skip}, async () => {
  const root = await copyFixture('angular-ssr-app', 'build-ahead-failed');
  await fs.appendFile(path.join(root, 'src/main.ts'), `\nexport const wrong: number = 'text';\n`);
  for (let i = 0; i < 2; i++) {
    await assert.rejects(build(root, {ssr: true}, {logger: recordingLogger().logger}), /not assignable to type 'number'/);
    const left = await fs.readdir(path.join(root, '.vite/vite-plugin-ngp'), {recursive: true});
    assert.deepEqual(left.filter((file) => /\.lock$|type-check-\d$/.test(file)), []);
  }
});

test('a component has its template from a module as another plugin changed it', {skip}, async () => {
  const root = await copyFixture('ng-build-app', 'build-ahead-constant');
  // The module comes first, and the component after it.
  await fs.appendFile(path.join(root, 'src/environments/environment.ts'), `\nexport const load = () => import('../banner');\n`);
  await fs.writeFile(path.join(root, 'src/main.ts'), `import {environment, load} from './environments/environment';\nvoid load().then(({Banner}) => console.log(environment, Banner));\n`);
  await build(root, {}, {extra: [rewrite((code, name) => (name === 'environment.ts' ? code.replace('development banner', 'rewritten banner') : null))]});
  const code = await bundle(root);
  assert.match(code, /rewritten banner/);
  assert.doesNotMatch(code, /development banner/);
});

test('a component that Vite had before another plugin changed its template is checked with that template', {skip}, async () => {
  const root = await copyFixture('ng-build-app', 'build-ahead-late');
  const extra = [rewrite((code, name) => (name === 'environment.ts' ? code.replace('development banner', '{{ missing }}') : null))];
  for (const cache of [false, true, true]) {
    await assert.rejects(build(root, {cache}, {extra, logger: recordingLogger().logger}), /Property 'missing' does not exist on type 'Banner'/);
  }
});

/** An app whose components come after the file that a plugin changes. */
async function lazyBanner(name) {
  const root = await copyFixture('ng-build-app', `build-ahead-${name}`);
  await fs.appendFile(path.join(root, 'src/environments/environment.ts'), `\nexport const load = () => import('../bridge');\n`);
  await fs.writeFile(path.join(root, 'src/main.ts'), `import {environment, load} from './environments/environment';\nvoid load().then(({show}) => console.log(environment, show()));\n`);
  await fs.writeFile(path.join(root, 'src/bridge.ts'), `export const show = () => import('./banner').then(({Banner}) => Banner);\n`);
  await fs.writeFile(path.join(root, 'src/injected.ts'), `console.log('injected');\n`);
  return root;
}
const isRewritten = async (root) => {
  const code = await bundle(root);
  assert.match(code, /rewritten banner/);
  assert.doesNotMatch(code, /development banner/);
};

for (const [how, hooks] of Object.entries({
  'a load hook': (file, change) => ({async load(id) {
    return id === file ? change(await fs.readFile(id, 'utf8')) : null;
  }}),
  'a transform that goes first': (file, change) => ({transform: {order: 'pre', handler: (code, id) => (id === file ? change(code) : null)}}),
})) {
  test(`a module that a plugin after the compiler changes with ${how} is compiled as changed`, {skip}, async () => {
    const root = await lazyBanner(how.replaceAll(' ', '-'));
    const file = normalizePath(path.join(root, 'src/environments/environment.ts'));
    await build(root, {}, {extra: [{name: 'app:later', ...hooks(file, (code) => code.replace('development banner', 'rewritten banner'))}]});
    await isRewritten(root);
  });
}

test('a component stays compiled as changed after another change that leaves it alone', {skip}, async () => {
  const root = await lazyBanner('rebased');
  // The first one imports something new, so every file is looked at again. The second doesn't.
  await build(root, {}, {extra: [rewrite(async (code, name) => {
    if (name === 'environment.ts') {
      return `import '../injected';\n${code.replace('development banner', 'rewritten banner')}`;
    }
    if (name === 'bridge.ts') {
      await new Promise((resolve) => setTimeout(resolve, 300));
      return `${code}\n// changed`;
    }
    return null;
  })]});
  await isRewritten(root);
});

test('a component whose template can\u2019t be told beforehand is compiled again after a change', {skip}, async () => {
  const root = await lazyBanner('unknown');
  await fs.writeFile(path.join(root, 'src/extra.html'), '<p>extra</p>');
  await fs.appendFile(path.join(root, 'src/banner.ts'), `\nconst url = './extra.html';\n@Component({selector: 'app-extra', templateUrl: url})\nexport class Extra {}\n`);
  await build(root, {}, {extra: [rewrite((code, name) => (name === 'environment.ts' ? code.replace('development banner', 'rewritten banner') : null))]});
  await isRewritten(root);
});

test('a change that no component has anything from leaves the others as the program has them', {skip}, async (t) => {
  const root = await copyFixture('ng-build-app', 'build-ahead-no-effect');
  const counts = countCompiles(t);
  await build(root, {}, {extra: [rewrite((code, name) => (name === 'environment.ts' ? `${code}\n// changed` : null))]});
  assert.deepEqual(counts.asked, {'environment.ts': 1});
});

test('the template of a component that does not compile is checked all the same', {skip}, async () => {
  const root = await copyFixture('ng-build-app', 'build-ahead-type-only');
  // Vite never asks for a module that's only imported for its type.
  await fs.writeFile(path.join(root, 'src/main.ts'), `import type {Broken} from './broken';\nexport const broken: Broken | null = null;\n`);
  await fs.writeFile(path.join(root, 'src/broken.ts'), `import {Component} from '@angular/core';\n@Component({selector: 'app-broken', template: '{{ missing }}', styles: 'p {color:'})\nexport class Broken {}\n`);
  for (let run = 0; run < 2; run++) {
    await assert.rejects(build(root, {inlineStyleLanguage: 'scss'}, {logger: recordingLogger().logger}), /Property 'missing' does not exist on type 'Broken'/);
  }
});

test('a build fails with what a plugin throws, when no thread can be sent that', {skip}, async () => {
  const root = await copyFixture('ng-build-app', 'build-ahead-thrown');
  const error = new Error('a problem in the css', {cause: () => {}});
  const postcss = {plugins: [{postcssPlugin: 'throws', Once() {
    throw error;
  }}]};
  await assert.rejects(build(root, {}, {config: {css: {postcss}}, logger: recordingLogger().logger}), /a problem in the css/);
});

test('a build whose compile threads stop does the same without them', {skip, timeout: 60_000}, async (t) => {
  const root = await copyFixture('ng-build-app', 'build-ahead-stopped');
  await build(root, {});
  const expected = await output(root);
  const open = CompilePool.open;
  t.mock.method(CompilePool, 'open', async (...args) => {
    const pool = await open.apply(CompilePool, args);
    const compile = pool.compileFromDisk;
    pool.compileFromDisk = function (...files) {
      void this.threads[0].worker.terminate();
      return compile.apply(this, files);
    };
    return pool;
  });
  await build(root, {cache: false});
  assert.deepEqual(await output(root), expected);
  const app = path.join(root, 'src/app.ts');
  await fs.writeFile(app, (await fs.readFile(app, 'utf8')).replace('{{ status }}', '{{ missing }}'));
  await assert.rejects(build(root, {cache: false}, {logger: recordingLogger().logger}), /Property 'missing' does not exist on type 'App'/);
});

test('a build whose replacement cannot be read lets go of the analysis', {skip}, async (t) => {
  const root = await copyFixture('ng-build-app', 'ahead-unread');
  const engine = nativeBindingPath(toolchain);
  // They're numbered.
  const before = openSharedAnalyzer(engine, {tsconfigPath: path.join(root, 'tsconfig.json'), optimize: true, enableHmr: false});
  t.after(() => before.close());
  // A folder is there, and can't be read as a file.
  await assert.rejects(build(root, {cache: false, typeCheck: false, fileReplacements: [{replace: 'src/main.ts', with: 'src'}]}), /EISDIR/);
  assert.throws(() => openSharedAnalyzer(engine, before.id + 1), /the analyzer is closed/);
});

test('a build that may not start a thread does without, and lets go of the analysis', {skip}, async (t) => {
  const root = await copyFixture('ng-build-app', 'ahead-no-threads');
  await build(root, {cache: false});
  const expected = await output(root);
  const engine = nativeBindingPath(toolchain);
  const before = openSharedAnalyzer(engine, {tsconfigPath: path.join(root, 'tsconfig.json'), optimize: true, enableHmr: false});
  t.after(() => before.close());
  // As `new Worker` does under `node --permission`.
  const start = t.mock.method(CompilePool.prototype, 'start', () => {
    throw new Error('Access to this API has been restricted');
  });
  await build(root, {cache: false});
  assert.equal(start.mock.callCount(), 1);
  assert.deepEqual(await output(root), expected);
  assert.throws(() => openSharedAnalyzer(engine, before.id + 1), /the analyzer is closed/);
});

test('a type error in a template fails the build, and nothing is written', {skip}, async () => {
  const root = await copyFixture('ng-build-app', 'build-ahead-type-error');
  const app = path.join(root, 'src/app.ts');
  await fs.writeFile(app, (await fs.readFile(app, 'utf8')).replace('{{ status }}', '{{ missing }}'));
  await assert.rejects(build(root, {}, {logger: recordingLogger().logger}), /Property 'missing' does not exist on type 'App'/);
  assert.deepEqual(await output(root).catch(() => []), []);
});

test('a module that does not compile is reported once Vite asks for it', {skip}, async () => {
  const root = await copyFixture('ng-build-app', 'build-ahead-broken');
  const banner = path.join(root, 'src/banner.ts');
  await fs.writeFile(banner, (await fs.readFile(banner, 'utf8')).replace("styleUrl: './banner.css'", "styleUrl: './gone.css'"));
  await assert.rejects(build(root, {}, {logger: recordingLogger().logger}), /gone\.css/);
});

/** A compiler that only counts, for the queue and the hand-out themselves. */
function fakeProgram({files, users = 1, compile = async () => {}, check = null}) {
  const events = [];
  const compiler = {
    async *analyzeProgram() {
      yield files.map((filePath) => ({filePath, unchanged: filePath.endsWith('plain.ts')}));
    },
    async compileFromDisk(file) {
      await compile(file);
      events.push(`compiled ${file}`);
      return {content: `code of ${file}`, result: {code: `compiled ${file}`, map: '', diagnostics: []}, wroteBlock: false, encapsulations: new Map([['App', 0]]), componentStyles: []};
    },
    writeTypeCheckBlocks: async () => [],
    async close() {
      await new Promise((resolve) => setTimeout(resolve, 20));
      events.push('closed');
    },
  };
  const program = new AheadProgram({open: async () => compiler, read: async (file) => `code of ${file}`, finish: (module) => module, check}, users);
  return {program, events};
}

test('modules are handed out once the compiler is closed, and forgotten once every bundle has them', async () => {
  const files = ['/a.ts', '/b.ts', '/c.ts', '/plain.ts', '/types.d.ts', '/node_modules/lib/index.ts'];
  const {program, events} = fakeProgram({files, users: 2});
  await program.done;
  assert.deepEqual(events.sort(), ['closed', 'compiled /a.ts', 'compiled /b.ts', 'compiled /c.ts']);

  const never = () => assert.fail('no other compiler is needed');
  const edits = {affect: async () => false};
  const [browser, server] = [true, false].map((isFirst) => new BuildCompiler(program, never, isFirst, edits));
  assert.equal((await browser.transform('/a.ts', 'code of /a.ts')).code, 'compiled /a.ts');
  assert.equal((await server.transform('/a.ts', 'code of /a.ts')).code, 'compiled /a.ts');
  assert.equal((await program.compiled('/a.ts')).result, null, 'both have the code');
  assert.deepEqual(await server.encapsulations('/a.ts'), new Map([['App', 0]]), 'what the styles ask about stays');
  // One the compiler has nothing to do in.
  assert.equal(await browser.transform('/plain.ts', 'code of /plain.ts'), null);
});

/** Files that make a program a big one, which nothing compiles. */
const DECLARATIONS = Array.from({length: 1000}, (_, i) => `/types-${i}.d.ts`);

test('a big program: a module waits until all of it is compiled and the compiler closed', async () => {
  let release;
  const held = new Promise((resolve) => (release = resolve));
  const {program, events} = fakeProgram({files: ['/a.ts', '/b.ts', ...DECLARATIONS], compile: (file) => (file === '/b.ts' ? held : undefined)});
  await new Promise((resolve) => setTimeout(resolve, 10));
  const asked = program.module('/a.ts').then(() => events.push('handed out /a.ts'));
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(events, ['compiled /a.ts']);
  release();
  await asked;
  assert.deepEqual(events, ['compiled /a.ts', 'compiled /b.ts', 'closed', 'handed out /a.ts']);
});

test('a small program: a module is handed out as soon as it is compiled', async () => {
  let release;
  const held = new Promise((resolve) => (release = resolve));
  const {program, events} = fakeProgram({files: ['/a.ts', '/b.ts'], compile: (file) => (file === '/b.ts' ? held : undefined)});
  assert.equal((await program.module('/a.ts')).result.code, 'compiled /a.ts');
  assert.deepEqual(events, ['compiled /a.ts']);
  const asked = program.module('/b.ts');
  release();
  assert.equal((await asked).result.code, 'compiled /b.ts');
  await program.done;
});

test('a big program: a module waits for the type-check, and is handed out whatever that finds', async () => {
  for (const finish of ['resolve', 'reject']) {
    let end;
    const check = {
      files: () => [],
      blockPath: (file) => `${file}.block`,
      run: () => new Promise((resolve, reject) => (end = {resolve, reject}[finish])),
      abort: () => {},
    };
    const {program, events} = fakeProgram({files: ['/a.ts', ...DECLARATIONS], check});
    const asked = program.module('/a.ts').then(() => events.push('handed out /a.ts'));
    await program.done;
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.deepEqual(events, ['compiled /a.ts', 'closed']);
    end(finish === 'reject' ? new Error('no checker') : {diagnostics: [], durationMs: 1});
    await asked;
    assert.equal(events.at(-1), 'handed out /a.ts');
  }
});
