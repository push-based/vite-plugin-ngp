// A component on a page that's still loading gets an update it missed, and the page asks for those
// once, not once per component (src/component-updates.ts). Run `pnpm build` first; needs an ngp
// toolchain build.

import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import {after, before, test} from 'node:test';
import {createServer} from 'vite';
import {loadPendingUpdates, UPDATES_CLIENT_CODE} from '../dist/component-updates.js';
import {ngp} from '../dist/index.js';

const repo = path.resolve(import.meta.dirname, '../../..');
const toolchain = process.env.NGP_TOOLCHAIN ?? path.join(repo, 'toolchain/out');
let root, server;

before(async () => {
  await fs.mkdir(path.join(import.meta.dirname, '.tmp'), {recursive: true});
  root = await fs.mkdtemp(path.join(import.meta.dirname, '.tmp/component-updates-'));
  await fs.mkdir(path.join(root, 'src'));
  const write = (file, text) => fs.writeFile(path.join(root, file), text);
  await write('tsconfig.json', JSON.stringify({compilerOptions: {target: 'es2022', module: 'preserve', moduleResolution: 'bundler', strict: true}, include: ['src']}));
  await write('src/main.ts', "import {bootstrapApplication} from '@angular/platform-browser';\nimport {App} from './app';\nbootstrapApplication(App);\n");
  await write('src/app.ts', "import {Component} from '@angular/core';\n@Component({selector: 'app-root', templateUrl: './app.html'})\nexport class App {}\n@Component({selector: 'app-other', template: 'other'})\nexport class Other {}\n");
  await write('src/app.html', '<p>one</p>');
  server = await createServer({
    root,
    cacheDir: path.join(root, '.vite'),
    configFile: false,
    logLevel: 'silent',
    plugins: [ngp({toolchain, typeCheck: false})],
    server: {port: 0, host: '127.0.0.1'},
    optimizeDeps: {noDiscovery: true, include: []},
  });
  await server.listen();
  while (!server.watcher.getWatched()[path.join(root, 'src')]?.includes('app.html')) await new Promise((resolve) => setTimeout(resolve, 20));
});

after(async () => {
  await server?.close();
  if (root) await fs.rm(root, {recursive: true, force: true});
});

/** A page's connection, and the components it has been sent updates for. */
async function connect() {
  const {port} = server.httpServer.address();
  const socket = new WebSocket(`ws://127.0.0.1:${port}/?token=${server.config.webSocketToken}`, 'vite-hmr');
  const updates = [];
  socket.addEventListener('message', ({data}) => {
    const message = JSON.parse(data);
    if (message.event === 'angular:component-update') updates.push(decodeURIComponent(message.data.id));
  });
  await new Promise((resolve, reject) => ((socket.onopen = resolve), (socket.onerror = reject)));
  const ask = async () => {
    updates.length = 0;
    socket.send(JSON.stringify({type: 'custom', event: 'ngp:pending-updates'}));
    await new Promise((resolve) => setTimeout(resolve, 200));
    return [...updates];
  };
  return {updates, ask, close: () => socket.close()};
}

test('a page gets the updates since its components were compiled, and only when it asks', async () => {
  const transform = async () => (await server.environments.client.transformRequest('/src/app.ts')).code;
  const code = await transform();
  assert.equal(code.match(/ɵngpPending\.has\(id\) && \w+_HmrLoad\(Date\.now\(\)\)/g)?.length, 2, 'both components look at the list first');
  assert.match(code, /import \{ ?pending as ɵngpPending ?\} from "\/@id\/__x00__ngp:pending-updates"/);

  const [open, late] = [await connect(), await connect()];
  try {
    assert.deepEqual(await late.ask(), [], 'nothing was edited');

    await fs.writeFile(path.join(root, 'src/app.html'), '<p>two</p>');
    for (const deadline = Date.now() + 10_000; !open.updates.length && Date.now() < deadline; ) await new Promise((resolve) => setTimeout(resolve, 20));
    assert.deepEqual(open.updates, ['src/app.ts@App']);
    open.updates.length = 0;
    assert.deepEqual(await late.ask(), ['src/app.ts@App']);
    assert.deepEqual(open.updates, [], 'the other page asked for nothing');

    assert.match(await transform(), /two/);
    assert.deepEqual(await late.ask(), [], 'the component has the edit in it now');
  } finally {
    open.close();
    late.close();
  }
});

test('the list on the page has every update sent since it asked', async () => {
  const handlers = new Map();
  const asked = [];
  globalThis.hotForTest = {on: (event, handler) => handlers.set(event, handler), send: (event) => asked.push(event)};
  const code = UPDATES_CLIENT_CODE.replaceAll('import.meta.hot', 'globalThis.hotForTest');
  const {pending} = await import(`data:text/javascript,${encodeURIComponent(code)}`);
  assert.deepEqual(asked, ['ngp:pending-updates']);
  assert.equal(pending.has('a'), false);
  handlers.get('angular:component-update')({id: 'a', timestamp: 1});
  assert.equal(pending.has('a'), true);
});

test('leaves code without HMR as it is, and keeps every line in place', () => {
  assert.equal(loadPendingUpdates('export const a = 1;\n'), 'export const a = 1;\n');
  const code = '(() => {\n  ((ngDevMode) && A_HmrLoad(Date.now()));\n})();';
  assert.equal(loadPendingUpdates(code).split('\n').findIndex((line) => line.includes('ɵngpPending.has(id)')), 1);
});
