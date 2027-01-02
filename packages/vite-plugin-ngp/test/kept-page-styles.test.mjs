// A restarted dev server answers with the page's stylesheets the last one compiled, and has Vite
// compile them once the page is there (src/kept-page-styles.ts, decision 181 in
// docs/decisions.md). Run `pnpm build` first; needs an ngp toolchain build.

import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {after, test} from 'node:test';
import {setTimeout as sleep} from 'node:timers/promises';
import {createServer, normalizePath} from 'vite';
import {ngp} from '../dist/index.js';
import {toolchain} from './fixture.mjs';

const tmp = path.join(import.meta.dirname, '.tmp');
const roots = [];
after(() => roots.forEach((root) => fs.rmSync(root, {recursive: true, force: true, maxRetries: 5, retryDelay: 50})));

const APP = {
  'tsconfig.json': JSON.stringify({compilerOptions: {module: 'preserve', target: 'es2022', strict: true}, include: ['src']}),
  'index.html': `<link rel="stylesheet" href="/src/page.css"><script type="module" src="/src/main.ts"></script>`,
  'src/main.ts': `import 'value';\nimport './imported.css';\nexport const a = 1;\n`,
  // Vite bundles it on the first start.
  'node_modules/value/package.json': JSON.stringify({name: 'value', version: '1.0.0', type: 'module', exports: './index.js'}),
  'node_modules/value/index.js': `export const value = 1;\n`,
  'src/page.css': `@import './part.css';\n.page { color: red }\n`,
  'src/part.css': `.part { color: red }\n`,
  'src/imported.css': `.imported { color: red }\n`,
  'content/one.txt': 'one',
};

const LINK = {accept: 'text/css,*/*;q=0.1'};

/** An app whose stylesheets end with what a PostCSS plugin makes of the files in `content`, as Tailwind does. */
function newApp(name) {
  const root = normalizePath(path.join(tmp, `page-styles-${name}-${process.pid}`));
  // Beside the app: a new folder in the app is a change to it.
  const cacheDir = `${root}-cache`;
  roots.push(root, cacheDir);
  const at = (file) => path.join(root, file);
  const write = (file, text) => {
    fs.mkdirSync(path.dirname(at(file)), {recursive: true});
    fs.writeFileSync(at(file), text);
  };
  for (const [file, text] of Object.entries(APP)) {
    write(file, text);
  }
  const app = {
    cacheDir,
    at,
    write,
    /** What the PostCSS plugin adds that no file says. */
    version: 1,
    /** The stylesheets Vite compiled. */
    compiled: [],
    async serve(config = {}) {
      app.compiled = [];
      const scan = {
        postcssPlugin: 'scan',
        OnceExit(css, {result}) {
          app.compiled.push(path.basename(css.source.input.file));
          const names = fs.readdirSync(at('content')).sort();
          css.append(`.content { --names: ${names.map((file) => fs.readFileSync(at(`content/${file}`), 'utf8'))}; --version: ${app.version} }`);
          result.messages.push({type: 'dir-dependency', dir: at('content'), glob: '*', plugin: 'scan'});
        },
      };
      const server = await createServer({
        root,
        configFile: false,
        logLevel: 'silent',
        cacheDir,
        plugins: ngp({toolchain, typeCheck: false}),
        css: {postcss: {plugins: [scan]}},
        ...config,
        server: {port: 0, host: '127.0.0.1', ...config.server},
      });
      const updates = [];
      const reloads = [];
      const {hot} = server.environments.client;
      const send = hot.send.bind(hot);
      hot.send = (...args) => {
        updates.push(...(args[0]?.updates ?? []).map(({type, path: url}) => `${type} ${url}`));
        reloads.push(...(args[0]?.type === 'full-reload' ? [args[0]] : []));
        return send(...args);
      };
      await server.listen();
      const {port} = server.httpServer.address();
      const get = async (url, headers = {}, method = 'GET') => {
        const response = await fetch(`http://127.0.0.1:${port}${url}`, {headers, method});
        return {text: await response.text(), type: response.headers.get('content-type'), status: response.status, headers: response.headers};
      };
      return {server, get, updates, reloads};
    },
    /** A server that has stored the page's stylesheets and stopped. */
    async keep(config) {
      // A file as young as the compile may have changed after it was read.
      await sleep(150);
      const {server, get} = await app.serve(config);
      try {
        await get('/src/main.ts');
        const page = [await get('/src/page.css', LINK), await get('/src/imported.css')];
        await waitFor(() => stored(cacheDir), 'nothing was stored');
        return page;
      } finally {
        await server.close();
      }
    },
  };
  return app;
}

/** Whether a cache entry has both stylesheets in it. Vite moves its `deps` folders while it bundles packages. */
function stored(dir) {
  const folders = fs.existsSync(dir) ? fs.readdirSync(dir, {withFileTypes: true}).filter((entry) => entry.isDirectory() && !entry.name.startsWith('deps')) : [];
  const files = folders.flatMap(({name}) => fs.readdirSync(path.join(dir, name), {recursive: true, withFileTypes: true}));
  return files.some((entry) => {
    const content = entry.name.endsWith('.json') && entry.isFile() ? fs.readFileSync(path.join(entry.parentPath, entry.name), 'utf8') : '';
    return content.includes('"url":"/src/page.css?direct"') && content.includes('"url":"/src/imported.css"');
  });
}

async function waitFor(isDone, message) {
  for (const until = Date.now() + 15_000; !isDone(); await sleep(20)) {
    assert.ok(Date.now() < until, message);
  }
}

test('a restarted server answers with the stylesheets it had, and compiles them once the page is there', async () => {
  const app = newApp('same');
  const [link, imported] = await app.keep();
  assert.match(link.text, /\.part[^]*\.page[^]*--names: one/);
  const {server, get, updates} = await app.serve();
  try {
    await get('/src/main.ts');
    const again = [await get('/src/page.css', LINK), await get('/src/imported.css')];
    assert.deepEqual(app.compiled, []);
    assert.deepEqual(again.map(({text, type}) => [type, text]), [link, imported].map(({text, type}) => [type, text]));
    const head = await get('/src/page.css', LINK, 'HEAD');
    assert.deepEqual([head.status, head.type, head.text], [200, 'text/css', '']);
    const direct = await get('/src/page.css?direct', {accept: '*/*'});
    assert.deepEqual([direct.type, direct.text], [link.type, link.text], 'a URL can say itself that it is for a <link>');

    await waitFor(() => app.compiled.includes('page.css') && app.compiled.includes('imported.css'), 'not compiled');
    await sleep(300);
    assert.deepEqual(updates, []);
    assert.equal((await get('/src/page.css', LINK)).text, link.text);
  } finally {
    await server.close();
  }
});

for (const [what, change] of [
  ['a file it imports', (app) => app.write('src/part.css', '.part { color: blue }\n')],
  ['a file a PostCSS plugin read', (app) => app.write('content/one.txt', 'two')],
  ['a new file', (app) => app.write('content/two.txt', 'two')],
  ['a removed file', (app) => fs.rmSync(app.at('content/one.txt'))],
]) {
  test(`a stylesheet is compiled again after a change to ${what}`, async () => {
    const app = newApp(what.replaceAll(' ', '-'));
    const [link] = await app.keep();
    change(app);
    const {server, get} = await app.serve();
    try {
      const {text} = await get('/src/page.css', LINK);
      assert.notEqual(text, link.text);
      assert.ok(app.compiled.includes('page.css'));
    } finally {
      await server.close();
    }
  });
}

test('the page takes a stylesheet that differs for a reason no file shows', async () => {
  const app = newApp('version');
  await app.keep();
  app.version = 2;
  const {server, get, updates} = await app.serve();
  try {
    await get('/src/main.ts');
    assert.match((await get('/src/page.css', LINK)).text, /--version: 1/);
    assert.match((await get('/src/imported.css')).text, /--version: 1/);
    await waitFor(() => updates.length >= 2, 'the page was told of no update');
    assert.deepEqual(updates.sort(), ['css-update /src/page.css?direct', 'js-update /src/imported.css']);
    assert.match((await get('/src/page.css?t=1', LINK)).text, /--version: 2/);
    assert.match((await get('/src/imported.css?t=1')).text, /--version: 2/);
  } finally {
    await server.close();
  }
});

test('an edit before Vite has compiled a stylesheet reaches the page', async () => {
  const app = newApp('early-edit');
  await app.keep();
  const {server, get, updates} = await app.serve();
  try {
    await get('/src/page.css', LINK);
    assert.deepEqual(app.compiled, []);
    // Vite doesn't know yet that the page's stylesheet imports it.
    app.write('src/part.css', '.part { color: blue }\n');
    await waitFor(() => updates.includes('css-update /src/page.css?direct'), 'the page was told of no update');
    assert.match((await get('/src/page.css?t=1', LINK)).text, /blue/);
  } finally {
    await server.close();
  }
});

test('nothing is served as it was where the page could not take a correction, or the setup changed', async () => {
  const app = newApp('setup');
  await app.keep();
  for (const config of [{server: {hmr: false}}, {plugins: [{name: 'another'}, ...ngp({toolchain, typeCheck: false})]}]) {
    const {server, get} = await app.serve(config);
    try {
      await get('/src/page.css', LINK);
      assert.deepEqual(app.compiled, ['page.css']);
    } finally {
      await server.close();
    }
  }
});

test('nothing is served from under another base, or from another app with the same cache', async () => {
  const app = newApp('moved');
  await app.keep();
  const rebased = await app.serve({base: '/app/'});
  try {
    assert.match((await rebased.get('/app/src/imported.css')).text, /from "\/app\/@vite\/client"/);
  } finally {
    await rebased.server.close();
  }
  const other = newApp('moved-other');
  other.write('src/page.css', '.other { color: red }\n');
  const shared = `${app.cacheDir}-shared`;
  roots.push(shared);
  const plugins = () => ngp({toolchain, typeCheck: false, cache: {dir: shared}});
  await sleep(150);
  const first = await app.serve({plugins: plugins()});
  await first.get('/src/page.css', LINK);
  await first.get('/src/imported.css');
  await waitFor(() => stored(shared), 'nothing was stored');
  await first.server.close();
  const second = await other.serve({plugins: plugins()});
  try {
    assert.match((await second.get('/src/page.css', LINK)).text, /\.other/);
  } finally {
    await second.server.close();
  }
});

test('the page loads again for the error of a stylesheet that no longer compiles', async () => {
  const app = newApp('fails');
  await app.keep();
  const throws = {postcssPlugin: 'scan', Once() {
    throw new Error('no longer');
  }};
  const {server, get, reloads} = await app.serve({css: {postcss: {plugins: [throws]}}});
  try {
    assert.equal((await get('/src/page.css', LINK)).status, 200);
    await waitFor(() => reloads.length > 0, 'the page was not told');
    assert.equal((await get('/src/page.css', LINK)).status, 500);
    assert.equal(reloads.length, 1);
  } finally {
    await server.close();
  }
});

test('an app that defines the time of its start keeps its stylesheets', async () => {
  const app = newApp('define');
  const config = () => ({define: {STARTED: JSON.stringify(performance.now())}});
  await app.keep(config());
  const {server, get} = await app.serve(config());
  try {
    await get('/src/page.css', LINK);
    assert.deepEqual(app.compiled, []);
  } finally {
    await server.close();
  }
});

test('a stylesheet is not held back while Vite waits for every module to bundle new dependencies', async () => {
  const app = newApp('new-dependencies');
  const [, imported] = await app.keep();
  fs.rmSync(path.join(app.cacheDir, 'deps'), {recursive: true});
  const {server, get} = await app.serve();
  try {
    const began = Date.now();
    const main = await get('/src/main.ts');
    const dependency = /"([^"]*\/deps\/value\.js[^"]*)"/.exec(main.text)[1];
    assert.equal((await get(dependency)).status, 200);
    assert.ok(Date.now() - began < 5000, `${Date.now() - began} ms`);
    assert.equal((await get('/src/imported.css')).text, imported.text);
  } finally {
    await server.close();
  }
});

test('works under a base, with the headers the config sets', async () => {
  const app = newApp('base');
  const config = {base: '/app/', server: {headers: {'x-test': 'yes'}}};
  await sleep(150);
  const first = await app.serve(config);
  const link = await first.get('/app/src/page.css', LINK);
  await first.get('/app/src/imported.css');
  await waitFor(() => stored(app.cacheDir), 'nothing was stored');
  await first.server.close();
  const {server, get} = await app.serve(config);
  try {
    const again = await get('/app/src/page.css', LINK);
    assert.deepEqual(app.compiled, []);
    assert.equal(again.text, link.text);
    assert.equal(again.headers.get('x-test'), 'yes');
    assert.notEqual((await get('/app/src/%E0%A4%A.css', LINK)).status, 200);
  } finally {
    await server.close();
  }
});

test('a server that stops while it holds a stylesheet back stops at once', async () => {
  const app = newApp('stop');
  await app.keep();
  const {server, get} = await app.serve();
  await get('/src/main.ts');
  await get('/src/imported.css');
  const began = Date.now();
  await server.close();
  assert.ok(Date.now() - began < 800, `${Date.now() - began} ms`);
  assert.deepEqual(app.compiled, []);
});

// DSpace's themes do the first: the page asks for /dspace-theme.css, and a middleware says which file that is.
for (const [what, answer] of [
  ['gives a request the URL of', (server, req, res, next) => next((req.url = '/src/page.css') && undefined)],
  ['looks up the URL of', (server, req, res, next) => setTimeout(() => next((req.url = '/src/page.css') && undefined), 200)],
  ['asks Vite for', async (server, req, res) => res.end((await server.environments.client.transformRequest('/src/page.css?direct')).code)],
]) {
  test(`a page does not wait for a stylesheet that is held back when a middleware ${what} it`, async () => {
    const app = newApp(`middleware-${what.replaceAll(' ', '-')}`);
    const theme = {
      name: 'theme',
      configureServer(server) {
        server.middlewares.use((req, res, next) => (req.url === '/theme.css' ? void answer(server, req, res, next) : next()));
      },
    };
    // The type check has the plugin count the requests that are open.
    const config = () => ({plugins: [theme, ...ngp({toolchain})]});
    const [link] = await app.keep(config());
    const {server, get} = await app.serve(config());
    try {
      await get('/src/main.ts');
      const began = Date.now();
      const {text} = await get('/theme.css', LINK);
      assert.ok(Date.now() - began < 5000, `${Date.now() - began} ms`);
      assert.equal(text, link.text);
    } finally {
      await server.close();
    }
  });
}
