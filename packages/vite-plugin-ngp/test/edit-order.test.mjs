// What a page is sent when edits, compiles and requests overlap. The watcher is off, and each test
// reports its writes and makes its requests itself, so the order is the one it means. Run `pnpm build` first.

import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as path from './paths.mjs';
import {test} from 'node:test';
import {setTimeout as sleep} from 'node:timers/promises';
import {createServer} from 'vite';
import {ngp} from '../dist/index.js';
import {toolchain} from './fixture.mjs';

const tmp = path.join(import.meta.dirname, '.tmp');

const MAIN = `import {App} from './app';\nconsole.log(App);\n`;
const component = (name, selector, meta, body = '', imports = '') =>
  `import {Component, Input, input, signal} from '@angular/core';\n${imports}@Component({selector: '${selector}', ${meta}})\nexport class ${name} {${body}}\n`;

/** A dev server of `files`, and what it sends. */
async function serve(t, files, config = {}) {
  await fs.mkdir(tmp, {recursive: true});
  const root = await fs.mkdtemp(path.join(tmp, 'order-'));
  const at = (file) => path.join(root, 'src', file);
  const write = (file, text) => fs.writeFile(at(file), text);
  await fs.mkdir(path.join(root, 'src'));
  await fs.writeFile(
    path.join(root, 'tsconfig.json'),
    JSON.stringify({compilerOptions: {strict: true, target: 'ES2022', module: 'preserve', moduleResolution: 'bundler', experimentalDecorators: true, skipLibCheck: true, types: []}, include: ['src/**/*.ts']}),
  );
  for (const [file, text] of Object.entries({'main.ts': MAIN, ...files})) await write(file, text);
  const plugin = ngp({toolchain, typeCheck: false});
  const {plugins = [], ...rest} = config;
  // With discovery, Vite reloads the page once it has bundled the packages it found.
  const server = await createServer({root, cacheDir: path.join(root, '.vite'), configFile: false, logLevel: 'silent', plugins: [...plugins, plugin], optimizeDeps: {noDiscovery: true}, server: {middlewareMode: true, ws: false, watch: null, preTransformRequests: false}, ...rest});
  t.after(async () => {
    await server.close();
    await fs.rm(root, {recursive: true, maxRetries: 5});
  });
  const {client} = server.environments;
  const sent = [];
  const send = client.hot.send.bind(client.hot);
  client.hot.send = (payload, ...rest) => {
    sent.push(payload);
    return send(payload, ...rest);
  };
  const report = (file) => server.watcher.emit('change', at(file));
  return {
    at,
    write,
    report,
    server,
    compiler: () => server.config.plugins.find((p) => p.name === 'vite-plugin-ngp').api.getCompiler('client'),
    /** As the browser asks for it. */
    get: async (file) => (await client.transformRequest(`/src/${file}`)).code.split('//# sourceMappingURL')[0],
    edit: async (file, text) => {
      await write(file, text);
      report(file);
    },
    reloads: () => sent.filter(({type}) => type === 'full-reload').length,
    updates: () => sent.filter(({event}) => event === 'angular:component-update').map(({data}) => data),
    sent,
    until: async (condition) => {
      for (let i = 0; i < 300 && !condition(); i++) await sleep(10);
      assert.ok(condition(), `only ${JSON.stringify(sent)}`);
    },
    /** What the page gets for an update it was told of. */
    fetch: ({id, timestamp}) => request(server, `/src/@ng/component?c=${id}&t=${timestamp}`),
  };
}

function request(server, url) {
  return new Promise((resolve, reject) => {
    const headers = {};
    let onClose;
    const res = {
      getHeader: (name) => headers[name],
      setHeader: (name, value) => (headers[name] = value),
      once: (_event, listener) => (onClose = listener),
      end: (body, sent) => {
        onClose?.();
        try {
          sent?.();
          resolve(body);
        } catch (error) {
          // In a real response nobody catches it, and the server ends.
          reject(error);
        }
      },
    };
    server.middlewares.handle({url, method: 'GET', headers: {}}, res, (error) => reject(error ?? new Error(`${url} wasn't served`)));
  });
}

const versions = (code) => [...new Set(code.match(/v\d/g))];

/** PostCSS that `slow` holds up. Inline styles go through it. */
const postcss = (slow) => ({css: {postcss: {plugins: [{postcssPlugin: 'slow', Once: (root) => slow(root.toString())}]}}});

test('the later of two template edits stays, when the earlier one waits for its class', async (t) => {
  const page = await serve(t, {'app.ts': component('App', 'app-root', `templateUrl: './app.html'`, ' count = signal(1); '), 'app.html': '<p>v0 {{ count() }}</p>'});
  await page.get('main.ts');
  await page.get('app.ts');
  // The class has no `coun`, so this one waits for the class to be saved too.
  await page.edit('app.html', '<p>v1 {{ coun }}</p>');
  await sleep(15);
  await page.edit('app.html', '<p>v2 {{ count() }}</p>');
  await page.until(() => page.updates().length > 0);
  await sleep(300);
  assert.deepEqual(versions(await page.fetch(page.updates().at(-1))), ['v2']);
  assert.equal(page.reloads(), 0);
});

test('the later of two inline edits stays, when the styles of the earlier one take longer', async (t) => {
  const app = (version) => component('App', 'app-root', `template: '<i>x</i>', styles: 'i { content: "${version}"; }'`);
  const page = await serve(t, {'app.ts': app('v0')}, postcss((css) => (css.includes('v1') ? sleep(500) : undefined)));
  await page.get('main.ts');
  await page.get('app.ts');
  await page.edit('app.ts', app('v1'));
  await sleep(150);
  await page.edit('app.ts', app('v2'));
  await page.until(() => page.updates().length > 0);
  await sleep(600);
  assert.deepEqual(versions(await page.fetch(page.updates().at(-1))), ['v2']);
});

const PARENT = component('App', 'app-root', `imports: [Child], template: '<app-child [name]="n" />'`, ` n = ''; `, `import {Child} from './child';\n`);
const CHILD = (input, more = '') => more + component('Child', 'app-child', `template: '<i>{{ ${input} }}</i>'`, ` @Input() ${input} = ''; `);

test('a file edited between its importer and itself is compiled as it is on disk', async (t) => {
  const page = await serve(t, {'app.ts': PARENT, 'child.ts': CHILD('name')});
  await page.get('main.ts');
  // For this one the analyzer reads the child.
  await page.get('app.ts');
  await page.write('child.ts', CHILD('label', '// Moves everything down.\n\n'));
  assert.match(await page.get('child.ts'), /inputs: \{ label: "label" \}/);
  page.report('child.ts');
  // What the page has of the parent is from before.
  await page.until(() => page.reloads() > 0);
  await assert.rejects(page.get('app.ts'), {message: /Can't bind to 'name'/});
});

test('a page that failed to compile reloads once the file it uses is repaired', async (t) => {
  const page = await serve(t, {'app.ts': PARENT, 'child.ts': CHILD('label')});
  await page.get('main.ts');
  await assert.rejects(page.get('app.ts'), {message: /Can't bind to 'name'/});
  await page.edit('child.ts', CHILD('name'));
  await page.until(() => page.reloads() > 0);
  await page.get('app.ts');
});

test('what depends on a file reloads when the browser fetched the edit before its report', async (t) => {
  const text = (version) => `export const TPL = '<i>${version}</i>';\n`;
  const page = await serve(t, {'app.ts': component('App', 'app-root', 'template: TPL', ' x = TPL; ', `import {TPL} from './tpl';\n`), 'tpl.ts': text('v0')});
  for (const file of ['main.ts', 'app.ts', 'tpl.ts']) await page.get(file);
  await page.edit('tpl.ts', text('v1'));
  await page.until(() => page.reloads() === 1);
  // The page reloads, and the next save lands between two of its requests.
  assert.deepEqual(versions(await page.get('app.ts')), ['v1']);
  await page.write('tpl.ts', text('v2'));
  assert.deepEqual(versions(await page.get('tpl.ts')), ['v2']);
  page.report('tpl.ts');
  await page.until(() => page.reloads() === 2);
  assert.deepEqual(versions(await page.get('app.ts')), ['v2']);
  // The same write reported twice, as macOS does, is nothing new.
  page.report('tpl.ts');
  await sleep(300);
  assert.equal(page.reloads(), 2);
});

// Another plugin's code differs from the file, so each transform brings something that the analyzer
// reports. That waits for the watcher's next report, and goes with that one alone: a page that has
// left a lazy route never asks for it again.
test('a save reported twice reloads the page once, also with another plugin that changes every module', async (t) => {
  const stamp = {name: 'stamp', enforce: 'pre', transform: (code, id) => (/\/src\/.*\.ts$/.test(id) ? `${code}\nexport const STAMP = 1;\n` : undefined)};
  const child = (selector) => component('Child', selector, `template: '<i>child</i>'`);
  const uses = (name, selector) => component(name, selector, `imports: [Child], template: '<app-child />'`, '', `import {Child} from './child';\n`);
  for (const plugins of [[], [stamp]]) {
    const page = await serve(t, {'app.ts': uses('App', 'app-root'), 'lazy.ts': uses('Lazy', 'app-lazy'), 'child.ts': child('app-child')}, {plugins});
    for (const file of ['main.ts', 'app.ts', 'lazy.ts', 'child.ts']) await page.get(file);
    await page.edit('child.ts', child('app-kid'));
    await page.until(() => page.reloads() === 1);
    // macOS reports the write once more, before the page has asked for anything again.
    page.report('child.ts');
    await sleep(300);
    assert.equal(page.reloads(), 1);
    // What the first report named is compiled as the child is now, also for the route the page left.
    for (const file of ['app.ts', 'lazy.ts']) await assert.rejects(page.get(file), {message: /NG8001/});
  }
});

test('an edit during the first compile of a module reloads the page', async (t) => {
  let hold;
  let entered;
  const app = (version) => component('App', 'app-root', `template: '<i>${version}</i>', styles: 'i { width: 1px; }'`, ` v = '${version}'; `);
  const page = await serve(t, {'app.ts': app('v0')}, postcss(() => (entered?.(), hold)));
  await page.get('main.ts');
  const inside = new Promise((resolve) => (entered = resolve));
  let go;
  hold = new Promise((resolve) => (go = resolve));
  const first = page.get('app.ts').catch(() => {});
  await inside;
  await page.edit('app.ts', app('v1'));
  await sleep(300);
  go();
  await first;
  await page.until(() => page.reloads() > 0);
  assert.deepEqual(versions(await page.get('app.ts')), ['v1']);
});

test('a request has what another plugin made of a save that is reported while that plugin works', async (t) => {
  const app = (version) => component('App', 'app-root', `template: '<i>${version}</i>'`);
  const entered = Promise.withResolvers();
  const go = Promise.withResolvers();
  const stamp = {
    name: 'stamp',
    enforce: 'pre',
    async transform(code, id) {
      if (id.endsWith('/src/app.ts')) {
        entered.resolve();
        await go.promise;
        return `export const STAMP = 1;\n${code}`;
      }
    },
  };
  const page = await serve(t, {'app.ts': app('v0')}, {plugins: [stamp]});
  await page.get('main.ts');
  await page.write('app.ts', app('v1'));
  const first = page.get('app.ts');
  await entered.promise;
  page.report('app.ts');
  await sleep(300);
  go.resolve();
  const code = await first;
  assert.deepEqual(versions(code), ['v1']);
  assert.match(code, /STAMP = 1/);
});

test('a template saved while its component waits for its styles is compiled', async (t) => {
  let hold;
  let entered;
  const page = await serve(t, {'app.ts': component('App', 'app-root', `templateUrl: './app.html', styles: 'i { width: 1px; }'`), 'app.html': '<i>v0</i>'}, postcss(() => (entered?.(), hold)));
  await page.get('main.ts');
  const inside = new Promise((resolve) => (entered = resolve));
  let go;
  hold = new Promise((resolve) => (go = resolve));
  const first = page.get('app.ts');
  await inside;
  await page.edit('app.html', '<i>v1</i>');
  await sleep(300);
  go();
  await first;
  page.server.environments.client.moduleGraph.invalidateAll();
  assert.deepEqual(versions(await page.get('app.ts')), ['v1']);
});

test('a page gets its update after another page has loaded the component', async (t) => {
  const page = await serve(t, {'app.ts': component('App', 'app-root', `templateUrl: './app.html'`), 'app.html': '<p>v0</p>'});
  await page.get('main.ts');
  await page.get('app.ts');
  await page.edit('app.html', '<p>v1</p>');
  await page.until(() => page.updates().length > 0);
  assert.deepEqual(versions(await page.get('app.ts')), ['v1']);
  const [update] = page.updates();
  assert.deepEqual(versions(await page.fetch(update)), ['v1']);
  // One that asks without having been told has it in the component.
  assert.equal(await page.fetch({...update, timestamp: update.timestamp + 1}), '');
});

test('a page can ask for the update of a component named error', async (t) => {
  const page = await serve(t, {'app.ts': component('App', 'app-root', `template: ''`)});
  assert.equal(await request(page.server, '/@ng/component?c=error'), '');
});

test('a type-check block comes back as it was when an edit is undone', async (t) => {
  const x = (isSignal) => component('X', 'app-x', `template: ''`, isSignal ? ' label = input<string>(); ' : ' @Input() label?: string; ');
  const page = await serve(t, {'app.ts': component('App', 'app-root', `template: ''`), 'f.ts': component('F', 'app-f', `imports: [X], template: '<app-x [label]="l" />'`, ` l = ''; `, `import {X} from './x';\n`), 'x.ts': x(false)});
  const compiler = await page.compiler();
  const block = async () => (await compiler.typeCheckBlocks(['app.ts', 'f.ts', 'x.ts'].map(page.at))).get(page.at('f.ts'));
  for (const file of ['main.ts', 'app.ts', 'f.ts', 'x.ts']) await page.get(file);
  const before = await block();
  // The page is on another route by now and doesn't ask for `f.ts` again.
  await page.edit('x.ts', x(true));
  await page.until(() => page.reloads() === 1);
  assert.notEqual(await block(), before);
  await page.edit('x.ts', x(false));
  await sleep(300);
  assert.equal(await block(), before);
});
