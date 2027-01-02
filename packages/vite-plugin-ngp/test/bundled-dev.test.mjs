// Vite's bundled dev mode (`experimental.bundledDev`): Rolldown bundles the app, the page loads
// chunks from memory, and edits come through Rolldown's own `hotUpdate`. A template or stylesheet
// edit has to update in place as it does without the mode, and any other edit has to end up in the
// bundle the page reloads. Run `pnpm build` first; needs an ngp toolchain build.

import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import {after, before, test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {createLogger, createServer} from 'vite';

import {ngp} from '../dist/index.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '../../..');
const toolchain = process.env.NGP_TOOLCHAIN ?? path.join(repo, 'toolchain/out');
const SETTLE_MS = 400;

const FILES = {
  'index.html': '<!doctype html><html><head><title>app</title></head><body><app-root></app-root><script type="module" src="/src/main.ts"></script></body></html>\n',
  'tsconfig.json': JSON.stringify({
    compilerOptions: {strict: true, target: 'ES2022', module: 'preserve', experimentalDecorators: true, skipLibCheck: true},
    include: ['src/**/*.ts'],
  }),
  'src/main.ts': "import {bootstrapApplication} from '@angular/platform-browser';\nimport {App} from './app';\n\nbootstrapApplication(App);\n",
  'src/app.ts': `import {Component, signal} from '@angular/core';
import {Inline} from './inline';
import {Left, Right} from './sides';
import {Words} from './words';

@Component({selector: 'app-root', imports: [Inline, Left, Right, Words], templateUrl: './app.html', styleUrl: './app.scss'})
export class App {
  protected readonly label = 'label-one';
  protected readonly count = signal(0);
}
`,
  'src/app.html': '<p>text-one {{ label }}</p><app-inline /><app-left /><app-right /><app-words />\n',
  'src/app.scss': "@use './partial' as p;\np { color: p.$color; background: url('./dot.png'); }\n",
  'src/_partial.scss': '$color: rgb(1, 1, 1);\n',
  'src/inline.ts': `import {Component} from '@angular/core';

@Component({selector: 'app-inline', template: '<b>inline-one</b>', styles: "@use './inline-partial' as p; b { color: p.$color; }"})
export class Inline {}
`,
  'src/_inline-partial.scss': '$color: rgb(2, 2, 2);\n',
  'src/left.ts': "import {Component} from '@angular/core';\nimport type {Model} from './model';\n\n@Component({selector: 'app-left', templateUrl: './side.html'})\nexport class Left {\n  model?: Model;\n}\n",
  // Only a type comes from it, so no module imports it.
  'src/model.ts': 'export interface Model {\n  name: string;\n}\n',
  'src/sides.ts': "import {Component} from '@angular/core';\nimport {Left} from './left';\n\n@Component({selector: 'app-right', templateUrl: './side.html'})\nexport class Right extends Left {}\nexport {Left};\n",
  'src/side.html': '<i>side-one</i>\n',
  'src/words.ts': "import {Component} from '@angular/core';\nimport {Inline} from './inline';\nimport {TEXT} from './text';\n\n@Component({selector: 'app-words', imports: [Inline], template: TEXT})\nexport class Words {}\n",
  'src/text.ts': "export const TEXT = '<app-inline />words-one';\n",
  // Nothing imports it yet, as nothing has loaded the component of a route nobody opened.
  'src/late.ts': "import {Component} from '@angular/core';\n\n@Component({selector: 'app-late', templateUrl: './late.html'})\nexport class Late {}\n",
  'src/late.html': '<i>late-one</i>\n',
};

async function until(condition, timeout = 10_000) {
  const deadline = Date.now() + timeout;
  while (!(await condition())) {
    if (Date.now() > deadline) {
      return false;
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return true;
}
const settle = () => new Promise((resolve) => setTimeout(resolve, SETTLE_MS));

/**
 * An app in the mode, with a page's connection to its server: `sent` is what the page has been sent,
 * and `logged` the errors and warnings of the terminal. With `late`, Vite's watcher reports each
 * edit to the plugin that many ms late, as it can on a busy machine. `files` are the app's own,
 * `ngp` the plugin's options, and `first` the plugins ahead of it.
 */
async function start(config = {}) {
  // Inside the repo, so Angular resolves from the root node_modules.
  const root = await fs.mkdtemp(path.join(here, '.hmr-bundled-'));
  await fs.mkdir(path.join(root, 'src'));
  for (const [file, content] of Object.entries({...FILES, ...config.files})) {
    await fs.writeFile(path.join(root, file), content);
  }
  // Too large for Vite to inline.
  await fs.writeFile(path.join(root, 'src/dot.png'), Buffer.alloc(9000, 1));
  const logged = [];
  const customLogger = createLogger('silent');
  for (const level of ['error', 'warn']) {
    customLogger[level] = (message) => logged.push({level, message: String(message)});
  }
  const plugins = ngp({toolchain, ...config.ngp, typeCheck: false, inlineStyleLanguage: 'scss'});
  if (config.late) {
    const compiler = plugins.find(({name}) => name === 'vite-plugin-ngp');
    const {watchChange} = compiler;
    compiler.watchChange = async function (...args) {
      await new Promise((resolve) => setTimeout(resolve, config.late));
      return watchChange.apply(this, args);
    };
  }
  const server = await createServer({
    root,
    cacheDir: path.join(root, '.vite'),
    configFile: false,
    customLogger,
    plugins: [...(config.first ?? []), plugins, ...(config.plugins ?? [])],
    server: {port: 0, host: '127.0.0.1'},
    experimental: {bundledDev: true},
    environments: config.environments,
  });
  await server.listen();
  const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
  const get = async (url) => {
    const response = await fetch(new URL(url, origin), {headers: {accept: url === '/' ? 'text/html' : '*/*'}});
    return {status: response.status, type: response.headers.get('content-type') ?? '', text: await response.text()};
  };
  /** The code a page that loads now gets: the scripts of the document, and what they import. */
  const page = async () => {
    const document = (await get('/')).text;
    const scripts = [...document.matchAll(/src="([^"]+\/assets\/[^"]+|\/assets\/[^"]+)"/g)].map((match) => match[1]);
    return (await Promise.all(scripts.map(async (script) => (await get(script)).text))).join('\n');
  };
  assert.ok(await until(async () => (await page()).includes('text-one') || (config.files && logged.length > 0)), 'the first bundle is there');
  const sent = [];
  const socket = new WebSocket(`${origin.replace('http', 'ws')}/?token=${server.config.webSocketToken}`, 'vite-hmr');
  socket.addEventListener('message', ({data}) => sent.push(JSON.parse(data)));
  await new Promise((resolve) => socket.addEventListener('open', resolve, {once: true}));
  socket.send(JSON.stringify({type: 'custom', event: 'vite:client-connected', data: {clientId: 'page'}}));
  await until(() => ['app.html', 'side.html', 'late.html'].every((file) => server.watcher.getWatched()[path.join(root, 'src')]?.includes(file)));
  await settle();
  return {
    root,
    server,
    sent,
    logged,
    get,
    page,
    updates: () => sent.filter(({event}) => event === 'angular:component-update').map(({data}) => decodeURIComponent(data.id)),
    /** The components a page that loads now is told to update. */
    async told() {
      const other = new WebSocket(`${origin.replace('http', 'ws')}/?token=${server.config.webSocketToken}`, 'vite-hmr');
      const messages = [];
      other.addEventListener('message', ({data}) => messages.push(JSON.parse(data)));
      await new Promise((resolve) => other.addEventListener('open', resolve, {once: true}));
      other.send(JSON.stringify({type: 'custom', event: 'ngp:pending-updates'}));
      await new Promise((resolve) => setTimeout(resolve, 150));
      other.close();
      return messages.filter(({event}) => event === 'angular:component-update').map(({data}) => decodeURIComponent(data.id));
    },
    /** Whether the page was told of a module it has to replace, which ends in a reload for a component. */
    replaced: () => sent.filter(({type}) => type === 'bundled-dev-update' || type === 'full-reload'),
    async edit(file, from, to) {
      const name = path.join(root, 'src', file);
      const content = await fs.readFile(name, 'utf8');
      assert.ok(content.includes(from), `${file} has ${from}`);
      await fs.writeFile(name, content.replace(from, to));
    },
    async close() {
      socket.close();
      await server.close();
      await fs.rm(root, {recursive: true, force: true});
    },
  };
}

let app;
/** What a plugin written for Vite's `hotUpdate` was called with. */
const calls = [];
before(async () => {
  app = await start({plugins: [{name: 'for-vite', hotUpdate: ({server}) => void calls.push(server)}]});
});
after(() => app?.close());

test('a template edit updates the component in place', async () => {
  app.sent.length = 0;
  await app.edit('app.html', 'text-one', 'text-two');
  assert.ok(await until(() => app.updates().length > 0));
  await settle();
  assert.deepEqual(app.updates(), ['src/app.ts@App']);
  assert.deepEqual(app.replaced(), []);
  const update = await app.get(`/assets/@ng/component?c=${encodeURIComponent('src/app.ts@App')}&t=1`);
  assert.match(update.text, /text-two/);
});

test('a template two components share updates both of them', async () => {
  app.sent.length = 0;
  await app.edit('side.html', 'side-one', 'side-two');
  assert.ok(await until(() => app.updates().length > 1));
  await settle();
  assert.deepEqual(app.updates().toSorted(), ['src/left.ts@Left', 'src/sides.ts@Right']);
  assert.deepEqual(app.replaced(), []);
});

test('a page that loads after the edit is told of it again', async () => {
  assert.ok((await app.told()).includes('src/app.ts@App'));
});

test('an inline template edit, and one to a partial of an inline style, update in place', async () => {
  for (const [file, from, to] of [['inline.ts', 'inline-one', 'inline-two'], ['_inline-partial.scss', '(2, 2, 2)', '(3, 3, 3)']]) {
    app.sent.length = 0;
    await app.edit(file, from, to);
    assert.ok(await until(() => app.updates().length > 0), file);
    await settle();
    // A watcher can report one save twice.
    assert.deepEqual([...new Set(app.updates())], ['src/inline.ts@Inline'], file);
    assert.deepEqual(app.replaced(), [], file);
  }
});

test('a component has its template as it is after an in-place edit of one it uses', async () => {
  app.sent.length = 0;
  await app.edit('inline.ts', 'inline-two', 'inline-three');
  assert.ok(await until(() => app.updates().length > 0));
  await settle();
  await app.edit('text.ts', 'words-one', 'words-two');
  assert.ok(await until(async () => /ɵɵtext\(\d+, ["`']words-two/.test(await app.page())));
  await app.edit('inline.ts', 'inline-three', 'inline-two');
  await settle();
});

test('a partial of an inline style that is reported in the middle of its write updates in place', async () => {
  app.sent.length = 0;
  const partial = await fs.open(path.join(app.root, 'src/_inline-partial.scss'), 'w');
  await new Promise((resolve) => setTimeout(resolve, 70));
  await partial.write('$color: rgb(5, 5, 5);\n');
  await partial.close();
  assert.ok(await until(() => app.updates().length > 0));
  await settle();
  assert.deepEqual([...new Set(app.updates())], ['src/inline.ts@Inline']);
  assert.deepEqual(app.replaced(), []);
});

test('a component stylesheet is served scoped, and an edit to a partial changes it', async () => {
  // Vite may answer with its waiting page first.
  let name;
  assert.ok(await until(async () => (name = /app\.ngp-[0-9a-f]{8}\.scss/.exec(await app.page())?.[0])));
  const url = `/some/route/${name}?ngcomp=ng-c123456&e=0`;
  const first = await app.get(url);
  assert.equal(first.status, 200);
  assert.match(first.type, /^text\/css/);
  assert.match(first.text, /p\[_ngcontent-ng-c123456\][^}]*color: rgb\(1, 1, 1\)/);
  const asset = /url\(["']?([^"')]+)/.exec(first.text)[1];
  assert.equal((await app.get(asset)).status, 200, asset);
  // For a component without emulated encapsulation.
  assert.doesNotMatch((await app.get(url.replace('ng-c123456', ''))).text, /_ngcontent/);

  // Vite reloads the page for the bundle it made while that one waited.
  await settle();
  app.sent.length = 0;
  await app.edit('_partial.scss', '(1, 1, 1)', '(4, 4, 4)');
  assert.ok(await until(async () => (await app.get(url)).text.includes('rgb(4, 4, 4)')));
  await settle();
  assert.ok(!app.sent.some(({type}) => type === 'full-reload'));
  assert.ok(!app.replaced().some(({changedIds}) => changedIds?.some((id) => id.endsWith('app.ts'))));
});

test('a class edit is in the next bundle, with the template edited before it', async () => {
  app.sent.length = 0;
  await app.edit('app.ts', 'label-one', 'label-two');
  assert.ok(await until(async () => /label-two/.test(await app.page()) && /text-two/.test(await app.page())));
  assert.deepEqual(app.updates(), []);
  assert.ok(app.replaced().length > 0);
});

// The watcher reports the two together or apart, as it likes. Apart, a template that comes after its
// class updates in place, and is in no bundle, so this asks for all that a page that loads now gets.
for (const [gap, how] of [[0, 'together with'], [700, 'apart from']]) {
  test(`a template saved ${how} its class reaches the page with it`, async () => {
    for (const [first, second] of [['app.html', 'app.ts'], ['app.ts', 'app.html']]) {
      app.sent.length = 0;
      const member = `added${first.replace('.', '')}${gap}`;
      const edits = {'app.html': ['{{ label }}', `{{ label }}{{ ${member} }}`], 'app.ts': ['  protected readonly label', `  protected readonly ${member} = 1;\n  protected readonly label`]};
      await app.edit(first, ...edits[first]);
      await new Promise((resolve) => setTimeout(resolve, gap));
      await app.edit(second, ...edits[second]);
      const reads = new RegExp(`ctx\\.${member}`);
      const arrived = async () => {
        const code = await app.page();
        const inPlace = async () => (await app.told()).includes('src/app.ts@App') && reads.test((await app.get(`/assets/@ng/component?c=${encodeURIComponent('src/app.ts@App')}&t=2`)).text);
        return code.includes(`${member} = 1`) && (reads.test(code) || (await inPlace()));
      };
      assert.ok(await until(arrived), first);
      assert.ok(await until(() => app.replaced().length > 0), first);
    }
  });
}

test('a component edited before anything imports it arrives with the edit', async () => {
  await app.edit('late.html', 'late-one', 'late-two');
  await settle();
  await app.edit('app.ts', "import {Inline} from './inline';", "import {Inline} from './inline';\nimport {Late} from './late';");
  await app.edit('app.ts', 'imports: [Inline,', 'imports: [Inline, Late,');
  await app.edit('app.html', '<app-inline />', '<app-inline /><app-late />');
  assert.ok(await until(async () => (await app.page()).includes('late-two')));
});

test("a plugin written for Vite's hotUpdate isn't called by Rolldown", () => {
  assert.deepEqual(calls, []);
});

test('without the hook of Rolldown, a template edit is in the next bundle', async () => {
  const other = await start({environments: {client: {build: {rolldownOptions: {experimental: {devMode: {hotUpdate: false}}}}}}});
  try {
    await other.edit('app.html', 'text-one', 'text-two');
    assert.ok(await until(async () => (await other.page()).includes('text-two')));
    assert.deepEqual(other.updates(), []);
  } finally {
    await other.close();
  }
});

const errorsOf = (app) => app.logged.filter(({level}) => level === 'error').map(({message}) => message);
const isError = ({type}) => type === 'error';

// A page in the mode doesn't ask for a module again after an update in place, so the compile that
// would say it never runs. Each of these is an error of ngp's that no type check finds.
test('an error in an edited template is reported like any other, until it is repaired', async () => {
  const other = await start();
  try {
    const cases = [
      ['app.html', '<app-inline />', '<app-inline /><app-none />', /NG8001/],
      ['app.html', '<app-inline />', '<app-inline [nope]="1" />', /NG8002/],
      ['app.html', '<app-inline />', '<app-inline #ref="nope" />', /NG8003/],
      ['app.html', '{{ label }}', '{{ label | nope }}', /NG8004/],
      ['inline.ts', '<b>inline-one</b>', '<b>inline-one</b><app-none />', /NG8001/],
    ];
    // On a busy machine the system can report one save twice, and Rolldown then builds twice, with the
    // same error. So not every edit has to print it once, but at least one of each kind has to.
    const printed = [];
    const printedAgain = [];
    for (const [i, [file, good, bad, code]] of cases.entries()) {
      other.sent.length = 0;
      other.logged.length = 0;
      await other.edit(file, good, bad);
      assert.ok(await until(() => errorsOf(other).length > 0), `${code} in ${file}`);
      await settle();
      assert.equal(new Set(errorsOf(other)).size, 1);
      printed.push(errorsOf(other).length);
      assert.match(errorsOf(other)[0], code);
      assert.match(other.sent.find(isError)?.err.message ?? '', code, 'the page shows it');
      assert.deepEqual(other.updates(), []);

      // A page that loads then has Vite build the bundle again, which fails with it.
      other.sent.length = 0;
      other.logged.length = 0;
      await other.page();
      assert.ok(await until(() => other.sent.some(isError)), `${code} after a reload`);
      assert.match(errorsOf(other).join(), code);
      await settle();

      if (i < 2) {
        // Another file's edit finds it still there, and says so once.
        other.logged.length = 0;
        await other.edit('text.ts', ...(i === 0 ? ['words-one', 'words-two'] : ['words-two', 'words-one']));
        assert.ok(await until(() => errorsOf(other).length > 0));
        await settle();
        await settle();
        assert.equal(new Set(errorsOf(other)).size, 1);
        printedAgain.push(errorsOf(other).length);
        assert.match(errorsOf(other)[0], code);
      }

      other.logged.length = 0;
      await other.edit(file, bad, `${good}repaired-${i}`);
      assert.ok(await until(async () => (await other.page()).includes(`repaired-${i}`)), `${code} repaired`);
      await settle();
      assert.deepEqual(other.logged, []);
    }
    assert.equal(Math.min(...printed), 1);
    assert.equal(Math.min(...printedAgain), 1);
  } finally {
    await other.close();
  }
});

test('a warning in an edited template is logged, and the template still updates in place', async () => {
  const other = await start();
  try {
    other.sent.length = 0;
    // NG8109: a signal that's read without a call.
    await other.edit('app.html', '{{ label }}', '{{ label }}{{ count }}');
    assert.ok(await until(() => other.updates().length > 0));
    await settle();
    assert.deepEqual(other.updates(), ['src/app.ts@App']);
    assert.deepEqual(other.replaced(), []);
    assert.deepEqual(errorsOf(other), []);
    assert.deepEqual(other.logged.map(({level}) => level), ['warn']);
    assert.match(other.logged[0].message, /src\/app\.html:1:\d+: NG8109: /);
    assert.ok(!other.sent.some(isError));
  } finally {
    await other.close();
  }
});

// After a build of the whole bundle that failed, Rolldown builds it again on the next edit and tells
// no plugin which file that was. Vite's watcher does, a moment later: here always too late.
test('a repaired error is not reported again by the build that follows a failed one', async () => {
  const other = await start({late: 300});
  try {
    const cases = [
      // Words is compiled before the module its template comes from.
      ['text.ts', '<app-inline />words-one', '<app-none />words-one', '<app-inline />words-repaired', /NG8001/],
      // The analyzer has a template as the watcher last reported it.
      ['app.html', '<p>', '@if (x {<p>', '<p>template-repaired', /NG5002/],
    ];
    for (const [file, good, bad, repaired, code] of cases) {
      other.logged.length = 0;
      await other.edit(file, good, bad);
      assert.ok(await until(() => errorsOf(other).length > 0), `${code} in ${file}`);
      // A page that loads has Vite build the whole bundle, which fails.
      await other.page();
      assert.ok(await until(() => errorsOf(other).length > 1), `${code} after a reload`);
      assert.match(errorsOf(other).at(-1), code);
      await settle();

      other.logged.length = 0;
      other.sent.length = 0;
      await other.edit(file, bad, repaired);
      assert.ok(await until(async () => (await other.page()).includes(repaired.replace(/<[^>]+>/g, ''))), `${file} repaired`);
      await settle();
      assert.deepEqual(other.logged, []);
      assert.ok(!other.sent.some(isError));

      // The same error once more, undone, and saved again as it was: it's an edit like any other.
      await other.edit(file, repaired, bad);
      assert.ok(await until(() => errorsOf(other).length > 0));
      await other.page();
      assert.ok(await until(() => errorsOf(other).length > 1));
      await settle();
      await other.edit(file, bad, repaired);
      await new Promise((resolve) => setTimeout(resolve, 1000));
      other.logged.length = 0;
      await other.edit(file, repaired, bad);
      assert.ok(await until(() => errorsOf(other).length > 0), `${code} in ${file}, saved again`);
      assert.match(errorsOf(other)[0], code);
      await other.edit(file, bad, repaired);
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  } finally {
    await other.close();
  }
});

// Nobody has reported a template before its first edit, and the analyzer read it when it opened.
test('a template that was broken when the server started is compiled as it was repaired', async () => {
  const other = await start({late: 300, files: {'src/app.html': FILES['src/app.html'].replace('<app-inline />', '<app-none />')}});
  try {
    assert.match(errorsOf(other).join(), /NG8001/);
    other.logged.length = 0;
    other.sent.length = 0;
    await other.edit('app.html', '<app-none />', '<app-inline />');
    assert.ok(await until(async () => (await other.page()).includes('text-one')), 'repaired');
    await settle();
    assert.deepEqual(other.logged, []);
    assert.ok(!other.sent.some(isError));
  } finally {
    await other.close();
  }
});

// ngp reads a replaced template from its replacement, which no module imports and no compile names.
const replaced = {fileReplacements: [{replace: 'src/app.html', with: 'src/alt.html'}]};
const onWindows = process.platform === 'win32' && 'a template is not replaced on Windows';

test('an edit of a template that replaces another is in the next bundle', {skip: onWindows}, async () => {
  const other = await start({ngp: replaced, files: {'src/alt.html': FILES['src/app.html'].replace('text-one', 'text-one alt-one')}});
  try {
    assert.match(await other.page(), /alt-one/);
    other.sent.length = 0;
    await other.edit('alt.html', 'alt-one', 'alt-two');
    assert.ok(await until(async () => (await other.page()).includes('alt-two')), 'edited');
    assert.ok(await until(() => other.replaced().length > 0));
    assert.deepEqual(other.updates(), []);
    // The template that's replaced is nobody's.
    await settle();
    other.sent.length = 0;
    await other.edit('app.html', 'text-one', 'text-unused');
    await settle();
    await settle();
    assert.deepEqual(other.sent, []);
    assert.doesNotMatch(await other.page(), /text-unused/);
  } finally {
    await other.close();
  }
});

// As for any template: Rolldown names no file when it builds the bundle again, and Vite's watcher is late.
test('a replacing template that was broken when the server started is compiled as it was repaired', {skip: onWindows}, async () => {
  const other = await start({late: 300, ngp: replaced, files: {'src/alt.html': FILES['src/app.html'].replace('<app-inline />', '<app-none />')}});
  try {
    assert.match(errorsOf(other).join(), /NG8001/);
    other.logged.length = 0;
    other.sent.length = 0;
    await other.edit('alt.html', '<app-none />', '<app-inline />');
    assert.ok(await until(async () => (await other.page()).includes('text-one')), 'repaired');
    await settle();
    assert.deepEqual(other.logged, []);
    assert.ok(!other.sent.some(isError));
  } finally {
    await other.close();
  }
});

/**
 * A plugin that counts the builds of the whole bundle in `builds`, and calls `during(n, save, error)`
 * in the nth: once App is compiled, or when the build has failed. `save` edits a file of the app.
 */
function whileBuilding(during) {
  let dir;
  const save = async (file, from, to) => {
    const content = await fs.readFile(path.join(dir, file), 'utf8');
    assert.match(content, from, file);
    await fs.writeFile(path.join(dir, file), content.replace(from, to));
  };
  const plugin = {
    name: 'while-building',
    enforce: 'post',
    builds: 0,
    async transform(_code, id) {
      if (id.endsWith('/src/main.ts')) {
        dir = path.dirname(id);
        plugin.builds++;
      }
      // Left is imported by what App imports, so App is compiled by now.
      if (id.endsWith('/src/left.ts')) {
        await during(plugin.builds, save);
      }
    },
    async buildEnd(error) {
      if (error) {
        await during(plugin.builds, save, error);
      }
    },
  };
  return plugin;
}

/** Resolves to `count()` once it has been the same for a second, which a build that follows another isn't. */
async function settled(count) {
  for (let before = count(), since = Date.now(); ; ) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    if (count() !== before) {
      before = count();
      since = Date.now();
    } else if (Date.now() - since > 1000) {
      return before;
    }
  }
}

// Rolldown watches a file from the end of the build that first loads it, and calls no hook during a
// build. So nothing tells it of a save in between, which Vite's watcher reports to the plugin alone:
// late, or on Linux right after the server is ready, not at all.
test('edits saved while the whole bundle is built are in the next one, which is built once', async () => {
  const gate = whileBuilding(async (build, save) => {
    if (build === 1) {
      // Each twice, as an editor that formats on save does.
      for (const text of ['during', 'during-build']) {
        await save('app.html', /\{\{ label \}\}[\w-]*/, `{{ label }}${text}-template`);
        await save('app.ts', /'label-one[\w-]*'/, `'label-one${text}-class'`);
        await save('text.ts', /words-one[\w-]*/, `words-one${text}-constant`);
        await new Promise((resolve) => setTimeout(resolve, 150));
      }
    } else if (build === 2) {
      // The build that follows is one like any other, whose files Rolldown watches by now.
      await save('side.html', /side-one/, 'side-one-during-the-next');
      await settle();
    }
  });
  const other = await start({plugins: [gate]});
  try {
    const texts = ['during-build-template', 'during-build-class', 'during-build-constant', 'during-the-next'];
    const missing = async () => {
      const page = await other.page();
      return texts.filter((text) => !page.includes(text));
    };
    assert.ok(await until(async () => (await missing()).length === 0), `without ${await missing()}`);
    assert.equal(await settled(() => gate.builds), 3);
    assert.deepEqual(other.logged, []);
    // A page that's open loads the bundle of an edit saved now.
    other.sent.length = 0;
    await other.edit('app.ts', 'label-one', 'label-after');
    assert.ok(await until(async () => (await other.page()).includes('label-after')));
    assert.ok(await until(() => other.replaced().length > 0));
    assert.equal(await settled(() => gate.builds), 3);
  } finally {
    await other.close();
  }
});

test('an error saved while the whole bundle is built is reported, and so is its repair during the build that fails', async () => {
  const gate = whileBuilding(async (build, save, error) => {
    if (build === 1) {
      await save('app.html', /<app-inline \/>/, '<app-none />');
    } else if (error && build === 2) {
      await save('app.html', /<app-none \/>/, '<app-inline />repaired');
    }
  });
  const other = await start({plugins: [gate]});
  try {
    assert.ok(await until(() => errorsOf(other).length > 0), 'reported');
    assert.match(errorsOf(other)[0], /NG8001/);
    assert.ok(await until(async () => (await other.page()).includes('repaired')), 'repaired');
    // Rolldown builds the bundle again for a file it watches too, after a build that failed.
    const builds = await settled(() => gate.builds);
    assert.ok(builds >= 3 && builds <= 5, `${builds} builds`);
    assert.equal(errorsOf(other).length, 1);
  } finally {
    await other.close();
  }
});

// The analyzer then has a module as that plugin left it, and never as it is on disk. A file that
// differs from what the analyzer has is no reason for a build each time it's looked at.
test('a build follows once when a plugin ahead changes the modules and HMR is off', async () => {
  const gate = whileBuilding(async (build, save) => {
    if (build === 1) {
      await save('app.ts', /label-one/, 'label-during');
      await settle();
    }
  });
  const changing = {name: 'changing', enforce: 'pre', transform: (code, id) => (/\/src\/(app|left)\.ts$/.test(id) ? {code: `${code}\n// changed\n`, map: null} : null)};
  const other = await start({ngp: {hmr: false}, first: [changing], plugins: [gate]});
  try {
    assert.ok(await until(async () => (await other.page()).includes('label-during')));
    // One for the edit, and one for each late report of it, which looks like news to this analyzer.
    const builds = await settled(() => gate.builds);
    assert.ok(builds >= 2 && builds <= 4, `${builds} builds`);
    await other.edit('app.ts', 'label-during', 'label-after');
    assert.ok(await until(async () => (await other.page()).includes('label-after')));
    assert.equal(await settled(() => gate.builds), builds);
  } finally {
    await other.close();
  }
});

test('a server that closes while a build is to follow closes', async () => {
  let release;
  const held = new Promise((resolve) => (release = resolve));
  const gate = whileBuilding(async (build, save) => {
    if (build === 1) {
      await save('app.ts', /label-one/, 'label-during');
    } else if (build === 2) {
      await held;
    }
  });
  const other = await start({plugins: [gate]});
  try {
    assert.ok(await until(() => gate.builds === 2));
    // One more build is due for this, after the one that waits.
    await other.edit('app.html', 'text-one', 'text-during');
    await settle();
    const closed = other.server.close();
    release();
    await closed;
    // Rolldown ends the process when it's asked for a build after that.
    await settle();
    assert.equal(await settled(() => gate.builds), 2);
  } finally {
    release();
    await other.close();
  }
});

// The module that failed never got to its imports, so Rolldown hasn't loaded these and watches none.
for (const [what, file, good, bad] of [
  ['a constant that a template comes from', 'text.ts', '<app-inline />words-one', '<app-none />words-one'],
  ['a component that a template uses', 'inline.ts', "selector: 'app-inline'", "selector: 'app-other'"],
]) {
  test(`a server that starts on an error is repaired in a file it hasn't loaded: ${what}`, async () => {
    const gate = whileBuilding(() => {});
    const other = await start({plugins: [gate], files: {[`src/${file}`]: FILES[`src/${file}`].replace(good, bad)}});
    try {
      assert.match(errorsOf(other).join(), /NG8001/);
      assert.equal(gate.builds, 1);
      other.logged.length = 0;
      other.sent.length = 0;
      await other.edit(file, bad, good);
      assert.ok(await until(async () => (await other.page()).includes('text-one')), 'repaired');
      assert.equal(await settled(() => gate.builds), 2);
      assert.deepEqual(other.logged, []);
      assert.ok(!other.sent.some(isError));

      // A file that nothing imports, and one that only a type comes from, are in no module.
      other.sent.length = 0;
      await other.edit('late.ts', 'export class Late {}', 'export class Late {\n  later = 1;\n}');
      await other.edit('model.ts', 'name: string', 'name: string; other: number');
      await settle();
      assert.equal(await settled(() => gate.builds), 2);
      assert.deepEqual(other.replaced(), []);
    } finally {
      await other.close();
    }
  });
}

test('ssr says that it does not work in the mode', async () => {
  await assert.rejects(
    createServer({root: app.root, configFile: false, logLevel: 'silent', plugins: [ngp({toolchain, ssr: {entry: 'src/main.ts'}})], experimental: {bundledDev: true}}),
    /ssr doesn't work in Vite's bundled dev mode yet/,
  );
});
