// The dev server makes the stylesheets a page links to before the page's modules, so the browser can
// paint while the app is still loading (src/page-stylesheets.ts; decision 168 in docs/decisions.md).
// Run `pnpm build` first; needs an ngp toolchain build.

import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import {test} from 'node:test';
import {setTimeout as sleep} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {createServer} from 'vite';
import {ngp} from '../dist/index.js';
import {stylesheetsOf} from '../dist/page-stylesheets.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const toolchain = process.env.NGP_TOOLCHAIN ?? path.resolve(here, '../../../toolchain/out');

const PAGE = (links) => `<!doctype html><html><head>${links}</head><body><script type="module" src="/src/main.ts"></script></body></html>`;

const servers = [];

/** Writes an app whose page links to `links`, and returns its folder. */
async function app(t, links, css) {
  // Inside the repo, so Angular resolves from the root node_modules.
  const root = await fs.mkdtemp(path.join(here, '.page-stylesheets-'));
  // Closed first: a server still writes to its cache, and a folder that fills up can't be deleted.
  t.after(async () => {
    await Promise.all(servers.splice(0).map((server) => server.close()));
    await fs.rm(root, {recursive: true, force: true});
  });
  await fs.mkdir(path.join(root, 'src'));
  await fs.mkdir(path.join(root, 'public'));
  const write = (file, text) => fs.writeFile(path.join(root, file), text);
  await write('index.html', PAGE(links));
  await write('tsconfig.json', JSON.stringify({compilerOptions: {strict: true, target: 'ES2022', module: 'preserve', skipLibCheck: true, types: []}, include: ['src/**/*.ts']}));
  await write('src/main.ts', "import {value} from './value';\n\nconsole.log(value);\n");
  await write('src/value.ts', 'export const value = 1;\n');
  await write('src/styles.css', css);
  await write('public/plain.css', 'h2 { color: blue; }');
  return root;
}

/**
 * Loads a page that links to `links`, and then `main.ts`. `log` has what the server did, in order.
 * `style` runs while `src/styles.css` is made. With `root` it starts a server for an app that's there.
 */
async function load(t, links, {style = () => {}, base = '/', css = 'h1 { color: red; }', optimizeDeps = {noDiscovery: true, include: []}, root} = {}) {
  root ??= await app(t, links, css);
  const log = [];
  const errors = [];
  const server = await createServer({
    root,
    base,
    cacheDir: path.join(root, '.vite'),
    configFile: false,
    customLogger: {...console, hasWarned: false, info() {}, warn() {}, warnOnce() {}, clearScreen() {}, hasErrorLogged: () => false, error: (text) => errors.push(text)},
    optimizeDeps,
    server: {port: 0, host: '127.0.0.1', ws: false},
    plugins: [
      ngp({toolchain, typeCheck: false}),
      {
        name: 'log',
        enforce: 'pre',
        async transform(_code, id) {
          const name = path.basename(id);
          if (name.startsWith('styles.css')) {
            log.push('style');
            await style(this.environment);
            log.push('style made');
          } else if (/^(?:main|value)\.ts$/.test(name)) {
            log.push(name);
          }
        },
      },
    ],
  });
  servers.push(server);
  await server.listen();
  const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
  const get = (url, accept) => fetch(new URL(url, origin + base), {headers: {accept}}).then(async (response) => ({status: response.status, text: await response.text()}));
  const page = await get(base, 'text/html');
  assert.equal(page.status, 200);
  const isHeld = server.config.plugins.some(({api}) => api?.pageStylesheets?.made());
  const sheet = get(`${base}src/styles.css`, 'text/css,*/*;q=0.1');
  const main = await get(`${base}src/main.ts`, '*/*');
  return {log, errors, main, sheet: await sheet, server, isHeld};
}

test('finds the stylesheets of a page', () => {
  assert.deepEqual(
    stylesheetsOf(`
      <link rel="stylesheet" href="/a.css"><link href='b.scss' rel='stylesheet' />
      <LINK REL=stylesheet HREF=c.css>
      <link
        rel="stylesheet"
        media="all"
        href="/d.css?x=1" />
      <!-- <link rel="stylesheet" href="/gone.css"> -->
      <link rel="icon" href="/icon.css"><link rel="stylesheet"><link rel="preload" as="style" href="/later.css">
      <link rel="stylesheet" data-href="/no.css">
    `),
    ['/a.css', 'b.scss', 'c.css', '/d.css?x=1'],
  );
});

for (const [name, links, options] of [
  ['its path', '<link rel="stylesheet" href="/src/styles.css">'],
  ['a relative path', '<link rel="stylesheet" href="src/styles.css">'],
  ['a path under `base`', '<link rel="stylesheet" href="/app/src/styles.css">', {base: '/app/'}],
  ['a path that gets `base`', '<link rel="stylesheet" href="/src/styles.css">', {base: '/app/'}],
]) {
  test(`makes a stylesheet before the modules, once: ${name}`, async (t) => {
    const {log, main, sheet, errors} = await load(t, links, {style: () => sleep(300), ...options});
    assert.deepEqual(log.slice(0, 3), ['style', 'style made', 'main.ts']);
    assert.equal(log.filter((step) => step === 'style').length, 1, 'the browser gets the one that was made ahead');
    assert.match(main.text, /value/);
    assert.match(sheet.text, /^h1 \{ color: red; \}/);
    assert.deepEqual(errors, []);
  });
}

test('a first start, which still has packages to bundle, makes nothing wait', async (t) => {
  const links = '<link rel="stylesheet" href="/src/styles.css">';
  const root = await app(t, links, 'h1 { color: red; }');
  const bundling = {name: 'slow', buildStart: () => sleep(1000)};
  const options = {root, style: () => sleep(500), optimizeDeps: {include: ['magic-string'], rolldownOptions: {plugins: [bundling]}}};
  const first = await load(t, links, options);
  assert.equal(first.isHeld, false);
  const {depsOptimizer} = first.server.environments.client;
  for (const until = Date.now() + 20_000; Object.keys(depsOptimizer.metadata.optimized).length === 0; await sleep(20)) {
    assert.ok(Date.now() < until, 'the packages were never bundled');
  }
  await first.server.close();
  const second = await load(t, links, options);
  assert.equal(second.isHeld, true);
  assert.deepEqual(second.log.slice(0, 3), ['style', 'style made', 'main.ts']);
});

test('a page with no stylesheet of its own waits for nothing', async (t) => {
  const links = '<link rel="stylesheet" href="https://example.com/a.css"><link rel="stylesheet" href="/plain.css"><link rel="stylesheet" href="/src/missing.css">';
  const {log, main, errors} = await load(t, links, {style: () => sleep(1000)});
  assert.ok(log.indexOf('main.ts') < log.indexOf('style made'), log.join());
  assert.equal(main.status, 200);
  assert.deepEqual(errors, []);
});

test('a page with a `%` that encodes nothing in a stylesheet is served', async (t) => {
  const links = '<link rel="stylesheet" href="%BASE_URL%src/styles.css"><link rel="stylesheet" href="/100%.css"><link rel="stylesheet" href="/caf%E9.css">';
  const {main, sheet, errors} = await load(t, links);
  assert.equal(main.status, 200);
  assert.match(sheet.text, /^h1/);
  assert.deepEqual(errors, []);
});

test('a stylesheet that waits for the modules gets them, with a timer going', async (t) => {
  let waited = 0;
  // Some plugin's, that leaves the server no second in a row with nothing to do.
  const timer = setInterval(() => {
    for (const until = performance.now() + 8; performance.now() < until; );
  }, 200);
  t.after(() => clearInterval(timer));
  const {log, main, sheet} = await load(t, '<link rel="stylesheet" href="/src/styles.css">', {
    // As @tailwindcss/vite 4.0.0 does, to have seen every class name.
    async style(environment) {
      const start = Date.now();
      await environment.waitForRequestsIdle(path.join(environment.config.root, 'src/styles.css?direct'));
      waited = Date.now() - start;
    },
  });
  assert.equal(main.status, 200);
  assert.match(sheet.text, /^h1/);
  assert.ok(log.indexOf('main.ts') < log.indexOf('style made'), log.join());
  assert.ok(waited < 8000, `it waited ${waited} ms`);
});

test('a broken stylesheet is reported for the request of the browser, and the modules load', async (t) => {
  const {main, sheet, errors} = await load(t, '<link rel="stylesheet" href="/src/styles.css">', {
    style() {
      throw new Error('no such mixin');
    },
  });
  assert.equal(main.status, 200);
  assert.equal(sheet.status, 500);
  assert.equal(errors.filter((text) => text.includes('no such mixin')).length, 1);
});
