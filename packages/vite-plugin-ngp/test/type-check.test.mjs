// Type-checking (decisions 29 to 31 and 56 in docs/decisions.md): tsgo, or tsrs when asked, checks
// the app plus ngp's type-check blocks, and errors inside a block are mapped back to the template.
// The unit tests pin the mapping rules. The end-to-end test plants errors in a small app and checks
// they land where ngc puts them, once per checker.
// Run `pnpm build` first; the end-to-end test needs an ngp toolchain build.

import assert from 'node:assert/strict';
import {execFileSync, spawn} from 'node:child_process';
import {EventEmitter} from 'node:events';
import * as fs from 'node:fs/promises';
import {createRequire} from 'node:module';
import * as os from 'node:os';
import * as path from './paths.mjs';
import {test} from 'node:test';
import {setTimeout as sleep} from 'node:timers/promises';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {NgpCompiler} from '../dist/compiler.js';
import {CheckScheduler, ServerActivity, startDevTypeCheck, TypeChecker} from '../dist/type-check.js';
import {codeFrame, locateInTemplate, parseTscOutput} from '../dist/type-check-diagnostics.js';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const toolchainDir = process.env.NGP_TOOLCHAIN ?? path.join(repo, 'toolchain/out');

/** Why tsrs can't run here, or null: it ships its binary in a per-platform optional package. */
const tsrsUnavailable = (() => {
  try {
    const pkg = createRequire(import.meta.url).resolve('tsrs/package.json');
    execFileSync(process.execPath, [path.join(path.dirname(pkg), 'bin/tsrs'), '--version'], {stdio: 'pipe'});
    return null;
  } catch (e) {
    return `tsrs isn't runnable here: ${e.message.split('\n')[0]}`;
  }
})();

/** A block shaped like ngp's, for a component at /app/cmp.ts. */
function block(body, sources) {
  return [
    '/**',
    ' * TCB for /app/cmp.ts',
    ' * @generated',
    ' */',
    '',
    "import * as i0 from './cmp';",
    '',
    '/*tcb1*/',
    'function _tcb1(this: i0.Cmp) {',
    ...body,
    '}',
    '',
    sources ? `/*ngp-tcb-template-sources:${JSON.stringify(sources)}*/` : '',
  ].join('\n');
}

/** 1-based line and column of the first `needle` in `text`. */
function at(text, needle) {
  const offset = text.indexOf(needle);
  assert.ok(offset >= 0, needle);
  const before = text.slice(0, offset);
  return [before.split('\n').length, offset - before.lastIndexOf('\n')];
}

test('parses tsc output, with message chains and global errors', () => {
  const output = [
    'src/a.ts(3,7): error TS2322: Type \'string\' is not assignable to type \'number\'.',
    "error TS2688: Cannot find type definition file for 'vite/client'.",
    '  The file is in the program because:',
    '',
    'Found 2 errors.',
  ].join('\n');
  assert.deepEqual(parseTscOutput(output, '/app'), [
    {file: '/app/src/a.ts', line: 3, column: 7, code: 'TS2322', message: "Type 'string' is not assignable to type 'number'."},
    {code: 'TS2688', message: "Cannot find type definition file for 'vite/client'.\n  The file is in the program because:"},
  ]);
});

test('maps an error to the start of the first span after it, in the template file', () => {
  const tcb = block(['if (true) {', '"" + ((this).modee /*42,47*/);', '}'], {tcb1: {templateFile: '/app/cmp.html'}});
  assert.deepEqual(locateInTemplate(tcb, ...at(tcb, 'modee')), {file: '/app/cmp.html', offset: 42});
});

test('maps an inline template to offsets in the component file', () => {
  const tcb = block(['if (true) {', '"" + ((this).modee /*120,125*/);', '}']);
  assert.deepEqual(locateInTemplate(tcb, ...at(tcb, 'modee')), {file: '/app/cmp.ts', offset: 120});
});

test('maps host bindings to the component file, even with an external template', () => {
  const tcb = block(
    ['if (true) {', '"" + ((this).a /*1,2*/);', '}', 'if ((true /*hostBindingsBlockGuard*/)) {', '(this).hostTypo /*300,308*/;', '}'],
    {tcb1: {templateFile: '/app/cmp.html'}},
  );
  assert.deepEqual(locateInTemplate(tcb, ...at(tcb, 'hostTypo')), {file: '/app/cmp.ts', offset: 300});
});

test('maps a template given as an expression to that expression', () => {
  const tcb = block(['if (true) {', '"" + ((this).modee /*3,8*/);', '}'], {tcb1: {templateExpression: {start: 210, end: 218}}});
  assert.deepEqual(locateInTemplate(tcb, ...at(tcb, 'modee')), {file: '/app/cmp.ts', offset: 210});
});

test('drops errors under a D:ignore marker', () => {
  const tcb = block(['if (true) {', '(this).items /*5,10*/.map(c /*D:ignore*/ => c /*12,13*/);', '}']);
  assert.equal(locateInTemplate(tcb, ...at(tcb, 'c /*D:ignore')), 'ignore');
});

test('leaves files that are not type-check blocks alone', () => {
  assert.equal(locateInTemplate('const a: number = "x";\n', 1, 7), null);
});

test('the server counts as idle once nothing has been in flight for the quiet time', async () => {
  const activity = new ServerActivity(40);
  const settled = (promise) => Promise.race([promise.then(() => true), new Promise((r) => setTimeout(() => r(false), 10))]);

  // Nothing in flight: idle after the quiet time.
  let t0 = performance.now();
  await activity.whenIdle(5000);
  assert.ok(performance.now() - t0 >= 35, 'waited out the quiet time');

  // A request in flight holds it, and ending the request restarts the quiet time.
  const end = activity.begin();
  const idle = activity.whenIdle(5000);
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(await settled(idle), false, 'not idle while a request is in flight');
  t0 = performance.now();
  end();
  end(); // ending twice is harmless
  await idle;
  assert.ok(performance.now() - t0 >= 35, 'idle only once the request has been over for the quiet time');

  // A response's close event ends the request the middleware counted.
  const listeners = [];
  const res = {once: (_event, listener) => listeners.push(listener)};
  let nexted = false;
  activity.middleware({}, res, () => (nexted = true));
  assert.ok(nexted);
  const afterRequest = activity.whenIdle(5000);
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(await settled(afterRequest), false);
  listeners.forEach((l) => l());
  await afterRequest;

  // The cap: a request that never ends can't hold the first check forever.
  activity.begin();
  t0 = performance.now();
  await activity.whenIdle(50);
  assert.ok(performance.now() - t0 >= 45 && performance.now() - t0 < 1000, 'resolved by the cap');
});

test('a check after an edit waits for the page to load again, and gives way to a later edit', async () => {
  const activity = new ServerActivity(500);
  const checks = [];
  const scheduler = new CheckScheduler(async () => void checks.push(performance.now()), 10, () => activity.whenIdle(5000, 30));
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  scheduler.schedule();
  const loaded = activity.begin();
  await wait(100);
  assert.equal(checks.length, 0, 'not while a request is in flight');
  // Another edit while the first one's check still waits: one check does for both.
  scheduler.schedule();
  await wait(50);
  const end = performance.now();
  loaded();
  await wait(200);
  assert.equal(checks.length, 1);
  assert.ok(checks[0] - end >= 25, 'after the quiet time');

  scheduler.schedule();
  await wait(15);
  await scheduler.close();
  await wait(100);
  assert.equal(checks.length, 1, 'closing drops a check that still waits');
});

test('a check makes room for an edit until the page has loaded again', async () => {
  const activity = new ServerActivity(500);
  const calls = [];
  const note = (name) => () => void calls.push(name);
  const server = {
    config: {root: '/', logger: console},
    environments: {client: {hot: {on() {}, send() {}}}},
    watcher: new EventEmitter(),
    middlewares: {use() {}},
  };
  const checker = {pause: note('pause'), resume: note('resume'), abort: note('abort')};
  const check = startDevTypeCheck({server, activity, checkEdits: async () => null, checkAll: async () => ({diagnostics: [], durationMs: 0}), filesChanged() {}, checker: () => checker, overlay: false});
  check.schedule();
  assert.deepEqual(calls, ['pause']);
  await sleep(50);
  const loaded = activity.begin();
  await sleep(500);
  assert.deepEqual(calls, ['pause'], 'not while a request is in flight');
  // The next edit, before the page of the first has loaded: only its page counts.
  check.schedule();
  loaded();
  await sleep(150);
  assert.deepEqual(calls, ['pause', 'pause']);
  await sleep(400);
  assert.deepEqual(calls, ['pause', 'pause', 'resume']);
  await check.close();
  assert.equal(calls.at(-1), 'abort');
});

test('an edit is checked while the whole app still is, and judged by it afterwards', async () => {
  const calls = [];
  const reported = [];
  const server = {
    config: {root: '/', logger: {error: (text) => reported.push(text), info: (text) => reported.push(text)}},
    environments: {client: {hot: {on() {}, send() {}}}},
    watcher: new EventEmitter(),
    middlewares: {use() {}},
  };
  const result = (...messages) => ({diagnostics: messages.map((message) => ({code: 'TS1', message})), durationMs: 0});
  const edits = [null, result('in the edited file'), null];
  const ends = [];
  const check = startDevTypeCheck({
    server,
    activity: new ServerActivity(0),
    checkAll: () => (calls.push('all'), new Promise((resolve) => ends.push(resolve))),
    checkEdits: async () => (calls.push('edits'), edits.shift()),
    filesChanged() {},
    checker: () => null,
    overlay: false,
  });
  const until = async (count) => {
    for (let i = 0; i < 100 && calls.length < count; i++) await sleep(20);
  };
  await until(2);
  assert.deepEqual(calls, ['edits', 'all'], 'nothing is known yet');
  check.schedule();
  await until(3);
  assert.deepEqual(calls, ['edits', 'all', 'edits'], 'the edit does not wait, and no second check of the app starts');
  assert.match(reported.at(-1), /in the edited file/);
  ends[0](result('as it was before the edit'));
  await until(5);
  assert.deepEqual(calls, ['edits', 'all', 'edits', 'edits', 'all'], 'the whole app is checked again, for the edit');
  ends[1](result('in another file'));
  await sleep(300);
  assert.match(reported.at(-1), /in another file/);
  assert.equal(calls.length, 5, 'and then no more');
  await check.close();
});

test('a paused checker goes on where it was, and can be stopped', {skip: process.platform === 'win32' && 'Windows can only hold it back'}, async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ngp-pause-'));
  t.after(() => fs.rm(dir, {recursive: true, force: true}));
  await fs.writeFile(path.join(dir, 'a.ts'), `export const a: number = 'a';\n`);
  await fs.writeFile(path.join(dir, 'tsconfig.json'), JSON.stringify({compilerOptions: {strict: true, types: []}, include: ['*.ts']}));
  const checker = new TypeChecker({tsconfig: path.join(dir, 'tsconfig.json'), outDir: path.join(dir, 'out'), cwd: dir});
  const isDone = (check) => Promise.race([check.then(() => true), sleep(1000).then(() => false)]);
  const started = async () => {
    while (!checker.child) await sleep(1);
  };

  const first = checker.check(new Map());
  checker.pause();
  assert.equal(await isDone(first), false, 'paused before its process started');
  checker.resume();
  assert.deepEqual((await first).diagnostics.map((d) => d.code), ['TS2322']);

  const second = checker.check(new Map());
  await started();
  checker.pause();
  assert.equal(await isDone(second), false, 'paused while it ran');
  checker.resume();
  assert.deepEqual((await second).diagnostics.map((d) => d.code), ['TS2322']);

  const third = checker.check(new Map());
  await started();
  checker.pause();
  checker.abort();
  assert.equal(await isDone(third), true, 'stopped while paused');
  assert.equal(checker.child, null);
});

test('a paused checker ends with a dev server that is killed', {skip: process.platform === 'win32' && 'Windows has no signal for it'}, async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ngp-pause-killed-'));
  t.after(() => fs.rm(dir, {recursive: true, force: true}));
  await fs.writeFile(path.join(dir, 'tsconfig.json'), JSON.stringify({compilerOptions: {types: []}, files: []}));
  const server = spawn(process.execPath, ['--input-type=module', '-e', `
    import {TypeChecker} from ${JSON.stringify(pathToFileURL(path.join(repo, 'packages/vite-plugin-ngp/dist/type-check.js')).href)};
    const checker = new TypeChecker({tsconfig: ${JSON.stringify(path.join(dir, 'tsconfig.json'))}, outDir: ${JSON.stringify(path.join(dir, 'out'))}, cwd: ${JSON.stringify(dir)}});
    checker.pause();
    void checker.check(new Map());
    while (!checker.child) await new Promise((resolve) => setTimeout(resolve, 1));
    console.log(checker.child.pid);
    setInterval(() => {}, 1000);
  `], {stdio: ['ignore', 'pipe', 'inherit']});
  t.after(() => server.kill('SIGKILL'));
  const pid = Number(await new Promise((resolve) => server.stdout.once('data', resolve)));
  const isThere = () => {
    try {
      return process.kill(pid, 0);
    } catch {
      return false;
    }
  };
  await sleep(200);
  assert.ok(isThere(), 'paused');
  server.kill('SIGKILL');
  for (let i = 0; i < 100 && isThere(); i++) {
    await sleep(50);
  }
  assert.ok(!isThere());
});

test('on Windows a paused checker has the lowest priority until it goes on', {skip: process.platform !== 'win32' && 'elsewhere it stops'}, async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ngp-pause-'));
  t.after(() => fs.rm(dir, {recursive: true, force: true}));
  await fs.writeFile(path.join(dir, 'a.ts'), `export const a: number = 'a';\n`);
  await fs.writeFile(path.join(dir, 'tsconfig.json'), JSON.stringify({compilerOptions: {strict: true, types: []}, include: ['*.ts']}));
  const checker = new TypeChecker({tsconfig: path.join(dir, 'tsconfig.json'), outDir: path.join(dir, 'out'), cwd: dir});
  const check = checker.check(new Map());
  while (!checker.child?.pid) await sleep(1);
  const {pid} = checker.child;
  checker.pause();
  assert.equal(os.getPriority(pid), os.constants.priority.PRIORITY_LOW);
  checker.resume();
  assert.equal(os.getPriority(pid), os.constants.priority.PRIORITY_NORMAL);
  assert.deepEqual((await check).diagnostics.map((d) => d.code), ['TS2322']);
});

test('frames the line with a caret under the column', () => {
  assert.equal(codeFrame('a\nbcd\ne', 2, 2), '  1 | a\n> 2 | bcd\n    |  ^\n  3 | e');
});

const APP_TS = `import {Component} from '@angular/core';

@Component({
  selector: 'app-root',
  templateUrl: './app.html',
  host: {'[title]': 'hostTitel'},
})
export class App {
  title = 'ngp';
  hostTitle = 'host';
}
`;

const INLINE_TS = `import {Component, input} from '@angular/core';

@Component({
  selector: 'app-badge',
  template: \`<span>{{ label().toUpperCase() }}</span>
    <span>{{ count.toFixed() }}</span>\`,
})
export class Badge {
  label = input('');
  count = input(0);
}
`;

const MAIN_TS = `import {App} from './app';
import {Badge} from './badge';

export const components = [App, Badge];
export function unused() {
  const value: number = 'x';
}
`;

for (const checker of ['tsgo', 'tsrs']) {
test(`reports planted errors at template locations, and nothing for a clean app, with ${checker}`, {skip: checker === 'tsrs' && tsrsUnavailable ? tsrsUnavailable : false}, async (t) => {
  // Inside the repo, so the app resolves @angular/core, and tsrs, from the repo's node_modules.
  const dir = await fs.mkdtemp(path.join(repo, 'node_modules/.cache-type-check-'));
  t.after(() => fs.rm(dir, {recursive: true, force: true}));
  const src = path.join(dir, 'src');
  await fs.mkdir(src, {recursive: true});
  const tsconfig = path.join(dir, 'tsconfig.json');
  await fs.writeFile(
    tsconfig,
    JSON.stringify({
      compilerOptions: {strict: true, target: 'ES2022', module: 'preserve', skipLibCheck: true, types: [], noUnusedLocals: true},
      angularCompilerOptions: {strictTemplates: true},
      include: ['src/**/*.ts'],
    }),
  );
  await fs.writeFile(path.join(src, 'app.ts'), APP_TS);
  await fs.writeFile(path.join(src, 'app.html'), '<h1>\n  {{ titel }}\n</h1>\n');
  await fs.writeFile(path.join(src, 'badge.ts'), INLINE_TS);
  await fs.writeFile(path.join(src, 'main.ts'), MAIN_TS);

  const compiler = await NgpCompiler.create({toolchainDir, engine: 'native', tsconfig, analyzerTsconfig: tsconfig, enableHmr: false});
  t.after(() => compiler.close());
  const outDir = path.join(dir, 'node_modules/.vite/type-check');
  const typeChecker = new TypeChecker({tsconfig, outDir, cwd: dir, checker});
  const check = async () => {
    const {diagnostics} = await typeChecker.check(await compiler.typeCheckBlocks(await typeChecker.programFiles()));
    return diagnostics.map((d) => `${path.relative(dir, d.file ?? '')}:${d.line}:${d.column} ${d.code}`);
  };

  assert.deepEqual(await check(), [
    'src/app.html:2:6 TS2551',
    'src/app.ts:6:22 TS2551',
    'src/badge.ts:6:20 TS2339',
    'src/main.ts:6:9 TS6133',
    'src/main.ts:6:9 TS2322',
  ].sort((a, b) => a.localeCompare(b, 'en', {numeric: true})));

  // Fix everything, through the analyzer as an edit would, and on disk for TypeScript.
  const fixes = {
    'app.html': (s) => s.replace('titel', 'title'),
    'app.ts': (s) => s.replace('hostTitel', 'hostTitle'),
    'badge.ts': (s) => s.replace('count.toFixed()', 'count().toFixed()'),
    'main.ts': (s) => s.replace(/export function unused[^]*$/, ''),
  };
  for (const [name, fix] of Object.entries(fixes)) {
    const file = path.join(src, name);
    const fixed = fix(await fs.readFile(file, 'utf8'));
    await fs.writeFile(file, fixed);
    await compiler.update(file, fixed, 'watcher');
  }
  assert.deepEqual(await check(), []);
  // Each checker keeps its own incremental cache, so switching never reads the other's.
  assert.ok((await fs.readdir(outDir)).includes(`tsconfig.${checker}.tsbuildinfo`));
});
}

for (const checker of ['tsgo', 'tsrs']) {
  test(`checks every file again after an edit to a global type, with ${checker}`, {skip: checker === 'tsrs' && tsrsUnavailable ? tsrsUnavailable : false}, async (t) => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ngp-globals-'));
    t.after(() => fs.rm(dir, {recursive: true, force: true}));
    await fs.writeFile(path.join(dir, 'tsconfig.json'), JSON.stringify({compilerOptions: {strict: true, types: []}, include: ['*.ts']}));
    await fs.writeFile(path.join(dir, 'brand.d.ts'), 'declare const brand: string;\n');
    await fs.writeFile(path.join(dir, 'shout.ts'), 'export {};\ndeclare global { interface String { shout(): string } }\n');
    await fs.writeFile(path.join(dir, 'uses.ts'), 'export const name: string = brand;\nexport const loud: string = name.shout();\n');
    const open = () => new TypeChecker({tsconfig: path.join(dir, 'tsconfig.json'), outDir: path.join(dir, 'out'), cwd: repo, checker});
    const check = async (typeChecker) => (await typeChecker.check(new Map())).diagnostics.map((d) => `${path.basename(d.file ?? '')}:${d.line} ${d.code}`);
    const typeChecker = open();
    assert.deepEqual(await check(typeChecker), []);
    await fs.writeFile(path.join(dir, 'brand.d.ts'), 'declare const brand: number;\n');
    assert.deepEqual(await check(typeChecker), ['uses.ts:1 TS2322']);
    // The next build or dev server goes on from what this one kept.
    typeChecker.close();
    await fs.writeFile(path.join(dir, 'shout.ts'), 'export {};\ndeclare global { interface String { shout(): number } }\n');
    assert.deepEqual(await check(open()), ['uses.ts:1 TS2322', 'uses.ts:2 TS2322']);
  });
}

/** An app with a type error in every file but the component's, and what the check says about it. */
async function checkSelection(t, configs, checker = 'tsgo') {
  const dir = await fs.mkdtemp(path.join(repo, 'node_modules/.cache-type-check-'));
  t.after(() => fs.rm(dir, {recursive: true, force: true}));
  const sources = {
    'src/main.ts': "import {App} from '@app/app';\nimport './imported';\nexport const app: number = App;\n",
    'src/app.ts': "import {Component} from '@angular/core';\n@Component({selector: 'app-root', template: '{{ title }}'})\nexport class App { title = given; }\n",
    'src/imported.ts': "export const imported: number = 'x';\n",
    'src/other.ts': "export const other: number = 'x';\n",
    'src/given.d.ts': 'declare const given: string;\n',
  };
  for (const [file, text] of Object.entries({...sources, ...Object.fromEntries(Object.entries(configs).map(([file, config]) => [file, JSON.stringify(config)]))})) {
    await fs.mkdir(path.dirname(path.join(dir, file)), {recursive: true});
    await fs.writeFile(path.join(dir, file), text);
  }
  const tsconfig = path.join(dir, 'tsconfig.json');
  const compiler = await NgpCompiler.create({toolchainDir, engine: 'native', tsconfig, analyzerTsconfig: tsconfig, enableHmr: false});
  t.after(() => compiler.close());
  const typeChecker = new TypeChecker({tsconfig, outDir: path.join(dir, 'node_modules/.vite/type-check'), cwd: dir, checker});
  const {diagnostics} = await typeChecker.check(await compiler.typeCheckBlocks([path.join(dir, 'src/app.ts')]));
  return diagnostics.map((d) => `${path.relative(dir, d.file ?? '')} ${d.code}`);
}

const SELECTION_OPTIONS = {strict: true, target: 'ES2022', module: 'preserve', skipLibCheck: true, types: []};
const selections = {
  // What Angular CLI apps had for years, and Nx apps too.
  'an entry under `files`, and `include` for the declarations': [
    {'tsconfig.json': {compilerOptions: {...SELECTION_OPTIONS, paths: {'@app/*': ['./src/*']}}, files: ['src/main.ts'], include: ['src/**/*.d.ts']}},
    ['src/imported.ts TS2322', 'src/main.ts TS2322'],
  ],
  'every file under `files`, in the config it extends': [
    {
      'tsconfig.json': {extends: './config/base.json'},
      'config/base.json': {compilerOptions: {...SELECTION_OPTIONS, paths: {'@app/*': ['../src/*']}}, files: ['../src/main.ts', '../src/given.d.ts']},
    },
    ['src/imported.ts TS2322', 'src/main.ts TS2322'],
  ],
  'neither list': [
    {'tsconfig.json': {compilerOptions: {...SELECTION_OPTIONS, paths: {'@app/*': ['./src/*']}}}},
    ['src/imported.ts TS2322', 'src/main.ts TS2322', 'src/other.ts TS2322'],
  ],
  '`${configDir}` in the config it extends': [
    {
      'tsconfig.json': {extends: './config/base.json'},
      'config/base.json': {compilerOptions: {...SELECTION_OPTIONS, paths: {'@app/*': ['${configDir}/src/*']}}, include: ['${configDir}/src/**/*'], exclude: ['${configDir}/src/other.ts']},
    },
    ['src/imported.ts TS2322', 'src/main.ts TS2322'],
  ],
};
for (const checker of ['tsgo', 'tsrs']) {
  for (const [name, [configs, expected]] of Object.entries(selections)) {
    test(`checks what the tsconfig selects: ${name}, with ${checker}`, {skip: checker === 'tsrs' && tsrsUnavailable ? tsrsUnavailable : false}, async (t) => {
      assert.deepEqual(await checkSelection(t, configs, checker), expected);
    });
  }
}

test('a build takes a compiled module\'s block from the compile, and it is the block the type-check compiler writes', async (t) => {
  const dir = await fs.mkdtemp(path.join(repo, 'node_modules/.cache-type-check-'));
  t.after(() => fs.rm(dir, {recursive: true, force: true}));
  const src = path.join(dir, 'src');
  await fs.mkdir(src, {recursive: true});
  const tsconfig = path.join(dir, 'tsconfig.json');
  await fs.writeFile(
    tsconfig,
    JSON.stringify({
      compilerOptions: {strict: true, target: 'ES2022', module: 'preserve', skipLibCheck: true, types: []},
      angularCompilerOptions: {strictTemplates: true},
      include: ['src/**/*.ts'],
    }),
  );
  // Whitespace runs, Windows line endings and a multi-line inline template: where a block built
  // from a whitespace-collapsing parse would point too early.
  const sources = {'app.ts': APP_TS, 'badge.ts': INLINE_TS, 'main.ts': MAIN_TS.replace(/export function unused[^]*$/, '')};
  for (const [name, content] of Object.entries(sources)) {
    await fs.writeFile(path.join(src, name), content);
  }
  const template = path.join(src, 'app.html');
  await fs.writeFile(template, '<h1>\r\n  {{ titel }}\r\n</h1>\r\n\r\n<p>   {{ title }}   </p>\r\n');
  const files = Object.keys(sources).map((name) => path.join(src, name));

  // `compiled` compiles every module first, as a cold build does. `reused` compiles none, as a
  // build that reads every module from the output cache does.
  const calls = {compiled: 0, reused: 0};
  const create = async (name) => {
    const compiler = await NgpCompiler.create({toolchainDir, engine: 'native', tsconfig, analyzerTsconfig: tsconfig, enableHmr: false, oneShot: true});
    t.after(() => compiler.close());
    // The type-check compiler is private: counting its calls is the only way to see which
    // compiler a block came from.
    const generate = compiler.typeCheckHybrid.getTcbForFile.bind(compiler.typeCheckHybrid);
    compiler.typeCheckHybrid.getTcbForFile = (file) => {
      calls[name]++;
      return generate(file);
    };
    return compiler;
  };
  const compiled = await create('compiled');
  const reused = await create('reused');
  for (const file of files) {
    await compiled.transform(file, await fs.readFile(file, 'utf8'));
  }

  const fromCompile = await compiled.typeCheckBlocks(files);
  const fromTypeCheck = await reused.typeCheckBlocks(files);
  assert.deepEqual(calls, {compiled: 0, reused: files.length}, 'a compiled module is not analyzed a second time for its block');
  assert.deepEqual([...fromCompile.keys()].map((f) => path.basename(f)), ['app.ts', 'badge.ts']);
  assert.deepEqual([...fromCompile], [...fromTypeCheck]);

  // And the check puts the errors where ngc does, from the compile's blocks.
  const typeChecker = new TypeChecker({tsconfig, outDir: path.join(dir, 'node_modules/.vite/type-check'), cwd: dir, checker: 'tsgo'});
  const {diagnostics} = await typeChecker.check(fromCompile);
  assert.deepEqual(
    diagnostics.map((d) => `${path.relative(dir, d.file ?? '')}:${d.line}:${d.column} ${d.code}`),
    ['src/app.html:2:6 TS2551', 'src/app.ts:6:22 TS2551', 'src/badge.ts:6:20 TS2339'],
  );

  // An edit drops the block the compile left: the next one is generated from the file as it is now.
  const fixed = (await fs.readFile(template, 'utf8')).replace('titel', 'title');
  await fs.writeFile(template, fixed);
  await compiled.update(template, fixed, 'watcher');
  await reused.update(template, fixed, 'watcher');
  const after = await compiled.typeCheckBlocks(files);
  assert.notEqual(after.get(files[0]), fromCompile.get(files[0]));
  assert.deepEqual([...after], [...(await reused.typeCheckBlocks(files))]);
});

test('a missing tsrs is one error naming the option, not a crash', async (t) => {
  // Outside the repo, where nothing resolves tsrs.
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ngp-no-tsrs-'));
  t.after(() => fs.rm(dir, {recursive: true, force: true}));
  const tsconfig = path.join(dir, 'tsconfig.json');
  await fs.writeFile(tsconfig, JSON.stringify({compilerOptions: {strict: true}, include: ['src/**/*.ts']}));
  const checker = new TypeChecker({tsconfig, outDir: path.join(dir, 'type-check'), cwd: dir, checker: 'tsrs'});
  const {diagnostics} = await checker.check(new Map());
  assert.equal(diagnostics.length, 1);
  assert.match(diagnostics[0].message, /typeChecker: 'tsrs' needs the tsrs package, which isn't installed in .*npm install -D tsrs/s);
  assert.equal(diagnostics[0].file, undefined);
});
