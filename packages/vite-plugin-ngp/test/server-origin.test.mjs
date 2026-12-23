// Vite's `server.origin` in a real dev server: a page on another origin than the dev server, such
// as a browser extension's, has to load component stylesheets from the dev server, on the first
// load and again after a template edit, and the type-check overlay's script with them (issue 183).
// And an update the browser hasn't fetched yet outlives a server compile of the file (issue 258).
// Run `pnpm build` first; needs an ngp toolchain build.

import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import {after, before, test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {createServer} from 'vite';
import {ngp} from '../dist/index.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '../../..');
const toolchain = process.env.NGP_TOOLCHAIN ?? path.join(repo, 'toolchain/out');

const ORIGIN = 'http://localhost:5173';
const NAME = /app\.ngp-[0-9a-f]{8}\.css/;

let root;

before(async () => {
  // Inside the repo, so Angular resolves from the root node_modules.
  root = await fs.mkdtemp(path.join(here, '.origin-'));
  await fs.mkdir(path.join(root, 'src'));
  await fs.writeFile(
    path.join(root, 'tsconfig.json'),
    JSON.stringify({
      compilerOptions: {strict: true, target: 'ES2022', module: 'preserve', experimentalDecorators: true, skipLibCheck: true},
      include: ['src/**/*.ts'],
    }),
  );
  await fs.writeFile(
    path.join(root, 'src/main.ts'),
    "import {bootstrapApplication} from '@angular/platform-browser';\nimport {App} from './app';\n\nbootstrapApplication(App);\n",
  );
  await fs.writeFile(
    path.join(root, 'src/app.ts'),
    "import {Component} from '@angular/core';\n\n@Component({selector: 'app-root', templateUrl: './app.html', styleUrl: './app.css'})\nexport class App {}\n",
  );
  await fs.writeFile(path.join(root, 'src/app.css'), '.styled { color: rgb(221, 0, 49); }\n');
});

after(async () => {
  if (root) {
    await fs.rm(root, {recursive: true, force: true, maxRetries: 3, retryDelay: 50});
  }
});

async function until(condition) {
  const deadline = Date.now() + 10_000;
  while (!(await condition()) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/** The update module the browser fetches for component `id`. It comes from a middleware. */
function fetchUpdate(server, id) {
  return new Promise((resolve, reject) => {
    const headers = {};
    let onClose = null;
    const res = {
      getHeader: (name) => headers[name],
      setHeader: (name, value) => (headers[name] = value),
      once: (_event, listener) => (onClose = listener),
      end: (body) => {
        resolve(body);
        onClose?.();
      },
    };
    const req = {url: `/src/@ng/component?c=${id}`, method: 'GET', headers: {}};
    server.middlewares.handle(req, res, (error) => reject(error ?? new Error(`${req.url} wasn't served`)));
  });
}

/**
 * Serves the app with `config`, and resolves to the component as compiled for the browser, the
 * update module the browser fetches after a template edit, and the component as compiled for the
 * server. With `compileForServerFirst`, the server compiles the edited component between the
 * update's event and the browser's fetch, as a server render would.
 */
async function compiledAndUpdate(config, {compileForServerFirst = false} = {}) {
  await fs.writeFile(path.join(root, 'src/app.html'), '<p class="styled">Before</p>\n');
  const server = await createServer({
    ...config,
    root,
    cacheDir: path.join(root, '.vite'),
    configFile: false,
    logLevel: 'silent',
    plugins: [ngp({toolchain, typeCheck: false})],
    server: {...config.server, middlewareMode: true, ws: false},
    // No dependency scan: it outlives `close()` and writes into the root while the suite removes
    // it. Nothing here runs in a browser, so nothing needs a pre-bundle.
    optimizeDeps: {noDiscovery: true},
  });
  try {
    // Edits made before the watcher has seen the files would go unreported.
    await until(() => server.watcher.getWatched()[path.join(root, 'src')]?.includes('app.html'));
    const hot = server.environments.client.hot;
    const send = hot.send.bind(hot);
    const updates = [];
    hot.send = (payload, ...rest) => {
      if (payload.type === 'custom' && payload.event === 'angular:component-update') {
        updates.push(payload.data.id);
      }
      return send(payload, ...rest);
    };
    const compiled = (await server.environments.client.transformRequest('/src/app.ts')).code;
    const rendered = (await server.environments.ssr.transformRequest('/src/app.ts')).code;
    await fs.writeFile(path.join(root, 'src/app.html'), '<p class="styled">After</p>\n');
    // The edit's update, not the first one: on a busy machine the watcher can report this test's
    // write of the template's first content late, and that sends an update of its own.
    let update = '';
    await until(async () => updates.length > 0 && (update = await fetchUpdate(server, updates.at(-1))).includes('After'));
    assert.match(update, /After/, 'expected the template edit to update the component in place');
    if (compileForServerFirst) {
      // The server's compiler gets the edit after the browser's, so its first answer can still be
      // the module from before the edit, with no compile at all.
      let again = '';
      await until(async () => (again = (await server.environments.ssr.transformRequest('/src/app.ts')).code).includes('After'));
      assert.match(again, /After/, 'expected the server to compile the edit');
      update = await fetchUpdate(server, updates.at(-1));
    }
    return {compiled, update, rendered};
  } finally {
    await server.close();
  }
}

test('without server.origin, the component and its update name the stylesheet by its flat name', async () => {
  const {compiled, update} = await compiledAndUpdate({});
  for (const code of [compiled, update]) {
    assert.match(code, new RegExp(`ɵɵExternalStylesFeature\\(\\["${NAME.source}"\\]\\)`));
    assert.doesNotMatch(code, /https?:\/\/[^"]*\.ngp-/);
  }
});

test('with server.origin, the component and its update point the stylesheet at the dev server', async () => {
  const {compiled, update, rendered} = await compiledAndUpdate({server: {origin: ORIGIN}});
  for (const code of [compiled, update]) {
    assert.match(code, new RegExp(`"${ORIGIN}/${NAME.source}"`));
    // A page on the dev server's own origin still asks by the flat name.
    assert.match(code, new RegExp(`location\\?\\.origin === "${ORIGIN}" \\? "${NAME.source}" :`));
  }
  // The server renders the flat name alone, the same HTML as without server.origin.
  assert.match(rendered, new RegExp(`ɵɵExternalStylesFeature\\(\\["${NAME.source}"\\]\\)`));
  assert.doesNotMatch(rendered, /https?:\/\/[^"]*\.ngp-/);
});

test('with server.origin and a base, the stylesheet URL carries the base', async () => {
  const {compiled, update} = await compiledAndUpdate({base: '/app/', server: {origin: ORIGIN}});
  for (const code of [compiled, update]) {
    assert.match(code, new RegExp(`"${ORIGIN}/app/${NAME.source}"`));
  }
});

/** The `src` of the type-check overlay's script in a page the dev server transforms with `config`. */
async function overlayScript(config) {
  const server = await createServer({
    ...config,
    root,
    cacheDir: path.join(root, '.vite'),
    configFile: false,
    logLevel: 'silent',
    plugins: [ngp({toolchain})],
    server: {...config.server, middlewareMode: true, ws: false},
    optimizeDeps: {noDiscovery: true},
  });
  try {
    const html = await server.transformIndexHtml('/index.html', '<!doctype html><html><head></head><body></body></html>');
    return /<script type="module" src="([^"]*type-check-client[^"]*)">/.exec(html)?.[1];
  } finally {
    await server.close();
  }
}

test("an update the browser hasn't fetched yet outlives the server compiling the component", async () => {
  const {update} = await compiledAndUpdate({}, {compileForServerFirst: true});
  assert.match(update, new RegExp(`ɵɵExternalStylesFeature\\(\\["${NAME.source}"\\]\\)`));
});

test("the type-check overlay's script carries the base, and server.origin when set", async () => {
  assert.equal(await overlayScript({}), '/@ngp/type-check-client.js');
  // Vite adds the base to the page's own URLs only, so a tag from a plugin has to carry it.
  assert.equal(await overlayScript({base: '/app/'}), '/app/@ngp/type-check-client.js');
  assert.equal(await overlayScript({server: {origin: ORIGIN}}), `${ORIGIN}/@ngp/type-check-client.js`);
  assert.equal(await overlayScript({base: '/app/', server: {origin: ORIGIN}}), `${ORIGIN}/app/@ngp/type-check-client.js`);
});
