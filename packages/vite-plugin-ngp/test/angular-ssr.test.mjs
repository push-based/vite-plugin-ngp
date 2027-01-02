// `ssr` with `@angular/ssr`: an app laid out like `ng new --ssr` renders through
// AngularNodeAppEngine in the dev server and from the built server.js, with render modes, status
// codes, redirects and prerendered pages. Run `pnpm build` first; needs an ngp toolchain build.

import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {existsSync} from 'node:fs';
import * as fs from 'node:fs/promises';
import * as http from 'node:http';
import * as path from 'node:path';
import {test} from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {createBuilder, createServer, normalizePath} from 'vite';
import {ngp} from '../dist/index.js';
import {build, copyFixture, toolchain} from './fixture.mjs';

/** What a page says: its render context and the route's text, or null. */
async function page(base, route, accept = 'text/html') {
  const response = await fetch(new URL(route, base), {headers: {accept}, redirect: 'manual'});
  const body = await response.text();
  return {
    status: response.status,
    location: response.headers.get('location'),
    context: /ng-server-context="([^"]*)"/.exec(body)?.[1] ?? null,
    text: /id="page">([^<]*)</.exec(body)?.[1] ?? null,
    body,
  };
}

/**
 * The event dispatch contract, ahead of everything in the body but Angular's hydration marker,
 * then the call that starts queueing clicks.
 */
const EVENT_REPLAY =
  /<body[^>]*><!--nghm--><script type="text\/javascript" id="ng-event-dispatch-contract">[\s\S]+?<\/script><script>window\.__jsaction_bootstrap\(document\.body,"ng",\["click"\],\[\]\);<\/script>/;

/** Every route of the fixture, as the CLI's engine answers it. */
async function assertRoutes(base) {
  const home = await page(base, '/');
  assert.deepEqual({status: home.status, context: home.context, text: home.text}, {status: 200, context: 'ssg', text: 'home'});
  assert.match(home.body, EVENT_REPLAY, 'a prerendered page with a listener replays events');
  const about = await page(base, '/about');
  assert.deepEqual({status: about.status, context: about.context, text: about.text}, {status: 200, context: 'ssg', text: 'about'});
  assert.doesNotMatch(about.body, /ng-event-dispatch-contract/, 'a page with nothing to replay has no contract script');
  const user = await page(base, '/user/42');
  assert.deepEqual({status: user.status, context: user.context, text: user.text}, {status: 200, context: 'ssr', text: 'user 42'});
  assert.match(user.body, EVENT_REPLAY, 'a page rendered on request replays events');
  const client = await page(base, '/client');
  assert.equal(client.status, 200);
  assert.equal(client.text, null, 'a Client route is not rendered on the server');
  assert.match(client.body, /<app-root><\/app-root>/);
  assert.doesNotMatch(client.body, /ng-event-dispatch-contract/, 'a Client route has no contract script');
  const old = await page(base, '/old');
  assert.equal(old.status, 301);
  assert.match(old.location, /\/about$/);
  assert.deepEqual(await page(base, '/nope').then(({status, text}) => ({status, text})), {status: 404, text: 'not found'});
}

/** Starts a dev server on a free port and resolves to its URL. */
async function devServer(root, {plugins = [], ...config} = {}) {
  const server = await createServer({
    root,
    cacheDir: path.join(root, '.vite'),
    configFile: false,
    logLevel: 'silent',
    server: {port: 0, host: '127.0.0.1'},
    plugins: [ngp({toolchain, ssr: true, typeCheck: false}), ...plugins],
    ...config,
  });
  await server.listen();
  const {port} = server.httpServer.address();
  return {server, base: `http://127.0.0.1:${port}/`};
}

test('the dev server renders through server.ts, with every render mode, and after an edit', async () => {
  const root = await copyFixture('angular-ssr-app', 'angular-ssr-dev');
  const {server, base} = await devServer(root);
  try {
    await assertRoutes(base);
    const home = await page(base, '/');
    assert.match(home.body, /@vite\/client/, 'the page is index.html as Vite transformed it');
    const ping = await fetch(new URL('/api/ping', base), {headers: {accept: 'application/json'}});
    assert.deepEqual(await ping.json(), {pong: true}, "server.ts's own routes answer in dev");

    const routes = path.join(root, 'src/app/app.routes.ts');
    await fs.writeFile(routes, (await fs.readFile(routes, 'utf8')).replace('>about<', '>about, edited<'));
    let text = null;
    for (let i = 0; i < 40 && text !== 'about, edited'; i++) {
      await delay(100);
      text = (await page(base, '/about')).text;
    }
    assert.equal(text, 'about, edited', 'the next render shows the edit');
  } finally {
    await server.close();
  }
});

/** Moves the fixture's /user/:id behind `loadChildren`, and that page behind `loadComponent`. */
async function withLazyRoutes(root) {
  const app = path.join(root, 'src/app');
  const routes = path.join(app, 'app.routes.ts');
  await fs.writeFile(
    routes,
    (await fs.readFile(routes, 'utf8'))
      .replace(/@Component\(\{selector: 'app-user'[\s\S]+?\n\}\n/, '')
      .replace("{path: 'user/:id', component: User}", "{path: 'user', loadChildren: () => import('./user.routes').then((m) => m.userRoutes)}"),
  );
  await fs.writeFile(
    path.join(app, 'user.routes.ts'),
    `import type {Routes} from '@angular/router';\nexport const userRoutes: Routes = [{path: ':id', loadComponent: () => import('./user').then((m) => m.User)}];\n`,
  );
  await fs.writeFile(
    path.join(app, 'user.ts'),
    `import {Component, input} from '@angular/core';
@Component({selector: 'app-user', template: '<p id="page">user {{ id() }}</p><button (click)="clicks = clicks + 1">{{ clicks }}</button>'})
export class User {
  readonly id = input('');
  clicks = 0;
}
`,
  );
}

/** The app's files that were transformed for the server, each as often as it was. */
function serverTransforms() {
  const files = [];
  return {
    files,
    plugin: {
      name: 'test:server-transforms',
      transform(_code, id) {
        if (this.environment.name === 'ssr' && id.includes('/src/')) files.push(path.basename(id));
      },
    },
  };
}

test('the dev server transforms what the server entry and its lazy routes import before Angular asks', async () => {
  const root = await copyFixture('angular-ssr-app', 'angular-ssr-ahead');
  await withLazyRoutes(root);
  const {files, plugin} = serverTransforms();
  const {server, base} = await devServer(root, {plugins: [plugin]});
  try {
    // Only the entry is asked for, and nothing runs.
    await server.environments.ssr.transformRequest('/src/main.server.ts');
    for (let i = 0; i < 100 && !files.includes('user.routes.ts'); i++) await delay(50);
    assert.ok(files.includes('app.routes.ts'), 'a static import, two modules down');
    assert.ok(files.includes('user.routes.ts'), 'the file behind loadChildren');
    await delay(200);
    assert.ok(!files.includes('user.ts'), 'the page behind loadComponent waits until it is rendered');
    await assertRoutes(base);
    assert.deepEqual(files.toSorted(), [...new Set(files)].toSorted(), 'no module is transformed twice');
  } finally {
    await server.close();
  }
});

test('the dev server transforms nothing ahead for the server when the config says so', async () => {
  const root = await copyFixture('angular-ssr-app', 'angular-ssr-not-ahead');
  await withLazyRoutes(root);
  const {files, plugin} = serverTransforms();
  const {server, base} = await devServer(root, {plugins: [plugin], environments: {ssr: {dev: {preTransformRequests: false}}}});
  try {
    await server.environments.ssr.transformRequest('/src/main.server.ts');
    await server.environments.ssr.transformRequest('/src/app/app.routes.ts');
    await delay(500);
    assert.deepEqual(files, ['main.server.ts', 'app.routes.ts']);
    await assertRoutes(base);
  } finally {
    await server.close();
  }
});

/** Resolves once `holds` does, or fails after ten seconds. */
async function until(holds, what) {
  for (const end = Date.now() + 10_000; !(await holds()); await delay(50)) {
    assert.ok(Date.now() < end, what);
  }
}

/** What the last server of `root` kept of its routes, or undefined. */
async function keptRoutes(root) {
  for (const entry of await fs.readdir(path.join(root, '.vite'), {recursive: true, withFileTypes: true}).catch(() => [])) {
    if (!entry.name.endsWith('.json')) continue;
    const value = JSON.parse(await fs.readFile(path.join(entry.parentPath, entry.name), 'utf8').catch(() => '{}'));
    if (Array.isArray(value.routes) && Array.isArray(value.files)) return value;
  }
  return undefined;
}

/** Runs a dev server until it has kept its routes. */
async function keepRoutes(root, config) {
  const {server, base} = await devServer(root, config);
  try {
    await page(base, '/');
    await until(() => keptRoutes(root), 'the routes are kept once the server is quiet');
  } finally {
    await server.close();
  }
}

/** Counts the reloads a dev server asks its pages for. */
function countReloads(server) {
  const {hot} = server.environments.client;
  const send = hot.send.bind(hot);
  const reloads = {count: 0};
  hot.send = (...args) => {
    if (args[0]?.type === 'full-reload') reloads.count++;
    return send(...args);
  };
  return reloads;
}

/** Asks for the page until it says `text`, and fails if it never does. */
async function pageSays(base, route, text) {
  let last;
  for (let i = 0; i < 60; i++) {
    last = await page(base, route);
    if (last.text === text) return;
    await delay(50);
  }
  assert.fail(`${route} says ${last.text}, not ${text}: ${last.body.slice(0, 500)}`);
}

async function replaceIn(file, from, to) {
  const source = await fs.readFile(file, 'utf8');
  const edited = source.replace(from, to);
  assert.notEqual(edited, source, `${file} has ${from}`);
  await fs.writeFile(file, edited);
}

/** Edits a file, and waits until the server environment has handled it. */
async function editedOnServer(server, file, edit) {
  const [mod] = server.environments.ssr.moduleGraph.getModulesByFile(normalizePath(file));
  const since = mod.lastHMRTimestamp;
  await edit();
  for (let i = 0; i < 100 && mod.lastHMRTimestamp === since; i++) await delay(20);
  assert.notEqual(mod.lastHMRTimestamp, since, 'the edit is handled');
}

/** Counts how often server.ts runs, as `globalThis[name]`. */
async function countRuns(root, name, code = '') {
  const file = path.join(root, 'src/server.ts');
  await fs.writeFile(file, `${await fs.readFile(file, 'utf8')}\n(globalThis as any).${name} = ((globalThis as any).${name} ?? 0) + 1;\n${code}\n`);
  return file;
}

test('an edit to a page leaves the modules that do not import it running', async () => {
  const root = await copyFixture('angular-ssr-app', 'angular-ssr-dev-partial');
  await withLazyRoutes(root);
  const serverFile = await countRuns(root, 'partialRuns');
  const {server, base} = await devServer(root);
  try {
    assert.equal((await page(base, '/user/1')).text, 'user 1');
    await replaceIn(path.join(root, 'src/app/user.ts'), '>user {{', '>person {{');
    await pageSays(base, '/user/1', 'person 1');
    assert.equal((await page(base, '/about')).text, 'about');
    assert.equal(globalThis.partialRuns, 1, "the app's server keeps running");

    await replaceIn(serverFile, 'partialRuns ?? 0) + 1', 'partialRuns ?? 0) + 10');
    for (let i = 0; i < 60 && globalThis.partialRuns === 1; i++) {
      await delay(50);
      await page(base, '/user/1');
    }
    assert.equal(globalThis.partialRuns, 11, 'an edit to the server itself runs it again');
    assert.equal((await page(base, '/user/1')).text, 'person 1');
  } finally {
    await server.close();
  }
});

test('a page shows an edit that was transformed before the page asked', async () => {
  const root = await copyFixture('angular-ssr-app', 'angular-ssr-dev-ahead-edit');
  await withLazyRoutes(root);
  const user = path.join(root, 'src/app/user.ts');
  const template = path.join(root, 'src/app/user.html');
  await replaceIn(user, /template: '(.*)'/, "templateUrl: './user.html'");
  await fs.writeFile(template, '<p id="page">user {{ id() }}</p>');
  const {server, base} = await devServer(root);
  const {ssr} = server.environments;
  try {
    assert.equal((await page(base, '/user/1')).text, 'user 1');
    await editedOnServer(server, user, () => fs.writeFile(template, '<p id="page">person {{ id() }}</p>'));
    const all = [...ssr.moduleGraph.idToModuleMap.values()].filter((m) => m.file?.includes('/src/'));
    await Promise.all(all.map((m) => ssr.transformRequest(m.url)));
    assert.equal((await page(base, '/user/1')).text, 'person 1');
  } finally {
    await server.close();
  }
});

test('a page shows an edit made while the file was being transformed', async () => {
  const root = await copyFixture('angular-ssr-app', 'angular-ssr-dev-late-edit');
  await withLazyRoutes(root);
  const user = path.join(root, 'src/app/user.ts');
  const started = Promise.withResolvers();
  const edited = Promise.withResolvers();
  let times = 0;
  const slow = {
    name: 'test:slow-transform',
    async transform(_code, id) {
      if (this.environment.name === 'ssr' && id === normalizePath(user) && times++ === 0) {
        started.resolve();
        await edited.promise;
      }
    },
  };
  const {server, base} = await devServer(root, {plugins: [slow]});
  try {
    const first = page(base, '/user/1');
    await started.promise;
    await editedOnServer(server, user, () => replaceIn(user, '>user {{', '>person {{'));
    edited.resolve();
    assert.equal((await first).text, 'person 1');
    assert.equal((await page(base, '/user/1')).text, 'person 1');
  } finally {
    edited.resolve();
    await server.close();
  }
});

test('a page renders with a plugin that invalidates a module whenever it is transformed', async () => {
  const root = await copyFixture('angular-ssr-app', 'angular-ssr-dev-invalidating');
  let times = 0;
  const invalidating = {
    name: 'test:invalidating',
    async transform(_code, id) {
      if (this.environment.name !== 'ssr' || !id.endsWith('/src/server.ts')) return;
      times++;
      await delay(5);
      this.environment.moduleGraph.invalidateModule(this.environment.moduleGraph.getModuleById(id));
    },
  };
  const {server, base} = await devServer(root, {plugins: [invalidating]});
  try {
    assert.equal((await page(base, '/')).text, 'home');
    assert.ok(times < 20, `transformed ${times} times`);
  } finally {
    await server.close();
  }
});

test('an edit is handled by Vite when the app listens for reloads on the server', async () => {
  const root = await copyFixture('angular-ssr-app', 'angular-ssr-dev-hot');
  await withLazyRoutes(root);
  await countRuns(
    root,
    'hotRuns',
    `(import.meta as any).hot?.on('vite:beforeFullReload', () => { (globalThis as any).hotReloads = ((globalThis as any).hotReloads ?? 0) + 1; });`,
  );
  const {server, base} = await devServer(root);
  try {
    assert.equal((await page(base, '/user/1')).text, 'user 1');
    await replaceIn(path.join(root, 'src/app/user.ts'), '>user {{', '>person {{');
    await pageSays(base, '/user/1', 'person 1');
    assert.equal(globalThis.hotReloads, 1);
    assert.equal(globalThis.hotRuns, 2);
  } finally {
    await server.close();
  }
});

test('any edit runs a server again that failed to start', async () => {
  const root = await copyFixture('angular-ssr-app', 'angular-ssr-dev-failed');
  await withLazyRoutes(root);
  await countRuns(root, 'failedRuns', `if (!(globalThis as any).databaseIsUp) { throw new Error('no database'); }`);
  const {server, base} = await devServer(root);
  try {
    assert.equal((await page(base, '/user/1')).status, 500);
    globalThis.databaseIsUp = true;
    await replaceIn(path.join(root, 'src/app/app.routes.ts'), '>about<', '>about, edited<');
    await pageSays(base, '/about', 'about, edited');
  } finally {
    await server.close();
  }
});

test('a restarted dev server renders its first page with the routes it kept, then reads them again', async () => {
  const root = await copyFixture('angular-ssr-app', 'angular-ssr-restart');
  await withLazyRoutes(root);
  const {files: transformed, plugin} = serverTransforms();
  const config = {plugins: [plugin], environments: {ssr: {dev: {preTransformRequests: false}}}};
  await keepRoutes(root, config);
  transformed.length = 0;
  const {files} = await keptRoutes(root);
  const names = files.map(([file]) => path.basename(file));
  assert.ok(names.includes('user.routes.ts'), 'the routes came from this file');
  assert.ok(!names.includes('user.ts'), 'but not from a page');

  const {server, base} = await devServer(root, config);
  const reloads = countReloads(server);
  try {
    assert.equal((await page(base, '/')).text, 'home');
    assert.ok(!transformed.includes('user.routes.ts'), 'the first page waits for no lazy route');
    await assertRoutes(base);
    await delay(4500);
    assert.equal(reloads.count, 0, 'the routes are the same, so the page stays');
    await assertRoutes(base);
  } finally {
    await server.close();
  }
});

test('a restarted dev server reads the routes first when a file they came from was edited', async () => {
  const root = await copyFixture('angular-ssr-app', 'angular-ssr-restart-edited');
  await withLazyRoutes(root);
  await keepRoutes(root);
  const lazy = path.join(root, 'src/app/user.routes.ts');
  await fs.writeFile(lazy, (await fs.readFile(lazy, 'utf8')).replace("path: ':id'", "path: 'by-id/:id'"));
  const serverRoutes = path.join(root, 'src/app/app.routes.server.ts');
  await fs.writeFile(serverRoutes, (await fs.readFile(serverRoutes, 'utf8')).replace("'user/:id'", "'user/by-id/:id'"));
  const {server, base} = await devServer(root);
  try {
    assert.equal((await page(base, '/user/by-id/7')).text, 'user 7');
    assert.equal((await page(base, '/user/7')).status, 404);
  } finally {
    await server.close();
  }
});

test('the files the kept routes came from are the same after an edit to a page', async () => {
  const root = await copyFixture('angular-ssr-app', 'angular-ssr-restart-page-edited');
  await withLazyRoutes(root);
  const {server, base} = await devServer(root);
  const user = path.join(root, 'src/app/user.ts');
  try {
    // Angular starts the app on the first page to read its routes, so that page is one of the files.
    assert.equal((await page(base, '/')).text, 'home');
    assert.equal((await page(base, '/user/1')).text, 'user 1');
    await replaceIn(user, '>user {{', '>person {{');
    await pageSays(base, '/user/1', 'person 1');
    // They're kept once the server is idle. A save that the watcher reports again, as it can on a busy
    // machine, leaves that to the next page.
    for (let tries = 0; tries < 5 && !(await keptRoutes(root)); tries++) {
      await page(base, '/user/1');
      await delay(4000);
    }
  } finally {
    await server.close();
  }
  const names = (await keptRoutes(root)).files.map(([file]) => path.basename(file));
  assert.ok(names.includes('user.routes.ts'), 'the routes came from this file');
  assert.ok(!names.includes('user.ts'), 'but not from the edited page');
});

test('an edit right after a restart gets the routes read again', async () => {
  const root = await copyFixture('angular-ssr-app', 'angular-ssr-restart-then-edit');
  await withLazyRoutes(root);
  await keepRoutes(root);
  const {server, base} = await devServer(root);
  try {
    assert.equal((await page(base, '/')).text, 'home');
    const routes = path.join(root, 'src/app/app.routes.ts');
    await fs.writeFile(routes, (await fs.readFile(routes, 'utf8')).replace("{path: 'about', component: About}", "{path: 'about', component: About}, {path: 'more', component: About}"));
    const serverRoutes = path.join(root, 'src/app/app.routes.server.ts');
    await fs.writeFile(serverRoutes, (await fs.readFile(serverRoutes, 'utf8')).replace("{path: 'about',", "{path: 'more', renderMode: RenderMode.Server}, {path: 'about',"));
    await until(async () => (await page(base, '/more')).context === 'ssr', 'the new route renders on request');
  } finally {
    await server.close();
  }
});

test('a restarted dev server reloads the page when its routes depend on more than files', async () => {
  const root = await copyFixture('angular-ssr-app', 'angular-ssr-restart-env');
  await withLazyRoutes(root);
  const serverRoutes = path.join(root, 'src/app/app.routes.server.ts');
  await fs.writeFile(serverRoutes, (await fs.readFile(serverRoutes, 'utf8')).replace("status: 404}", "status: Number((globalThis as any).process.env.NGP_TEST_STATUS ?? 404)}"));
  await keepRoutes(root);
  process.env.NGP_TEST_STATUS = '410';
  const {server, base} = await devServer(root);
  const reloads = countReloads(server);
  try {
    assert.equal((await page(base, '/nope')).status, 404, 'as it was for the last server');
    await until(() => reloads.count > 0, 'the page reloads once the routes were read');
    assert.equal((await page(base, '/nope')).status, 410);
    assert.equal(reloads.count, 1);
    await until(async () => (await keptRoutes(root)).routes.some(({status}) => status === 410), 'the next server starts with the right ones');
  } finally {
    await server.close();
    delete process.env.NGP_TEST_STATUS;
  }
});

test('a restarted dev server reads the routes first under another base or define', async () => {
  const root = await copyFixture('angular-ssr-app', 'angular-ssr-restart-config');
  const serverRoutes = path.join(root, 'src/app/app.routes.ts');
  await fs.writeFile(serverRoutes, `declare const DESTINATION: string;\n${(await fs.readFile(serverRoutes, 'utf8')).replace(/redirectTo: 'about'/, 'redirectTo: DESTINATION')}`);
  const define = {DESTINATION: '"about"'};
  await keepRoutes(root, {define});
  const locationOf = async (config, pathname = '/old') => {
    const {server, base} = await devServer(root, config);
    try {
      return (await page(base.slice(0, -1), pathname)).location;
    } finally {
      await server.close();
    }
  };
  assert.match(await locationOf({define: {DESTINATION: '"client"'}}), /\/client$/);
  await keepRoutes(root, {define});
  const index = path.join(root, 'index.html');
  await fs.writeFile(index, (await fs.readFile(index, 'utf8')).replace('<base href="/" />', '<base href="/app/" />'));
  assert.match(await locationOf({define, base: '/app/'}, '/app/old'), /\/app\/about$/);
});

test('a restarted dev server whose page can’t be told to load again reads the routes first', async () => {
  const root = await copyFixture('angular-ssr-app', 'angular-ssr-restart-without-hmr');
  await withLazyRoutes(root);
  const {files: transformed, plugin} = serverTransforms();
  const config = {plugins: [plugin], environments: {ssr: {dev: {preTransformRequests: false}}}};
  await keepRoutes(root, config);
  transformed.length = 0;
  const {server, base} = await devServer(root, {...config, server: {port: 0, host: '127.0.0.1', hmr: false}});
  try {
    assert.equal((await page(base, '/')).text, 'home');
    assert.ok(transformed.includes('user.routes.ts'));
  } finally {
    await server.close();
  }
});

test('the dev server fails on routes that can’t be read with the message of Angular', async () => {
  const root = await copyFixture('angular-ssr-app', 'angular-ssr-bad-routes');
  await withLazyRoutes(root);
  await keepRoutes(root);
  const serverRoutes = path.join(root, 'src/app/app.routes.server.ts');
  const source = await fs.readFile(serverRoutes, 'utf8');
  await fs.writeFile(serverRoutes, source.replace("{path: 'about',", "{path: 'missing', renderMode: RenderMode.Server}, {path: 'about',"));
  const {server, base} = await devServer(root);
  try {
    const failed = await page(base, '/');
    assert.equal(failed.status, 500);
    assert.match(failed.body, /missing&#39; server route does not match any routes|missing' server route does not match any routes/);
    await fs.writeFile(serverRoutes, source);
    await until(async () => (await page(base, '/')).text === 'home', 'the page is back once the routes are right');
  } finally {
    await server.close();
  }
});

test('without server.ts, the dev server renders pages with the server app directly', async () => {
  const root = await copyFixture('angular-ssr-app', 'angular-ssr-dev-no-server');
  await fs.rm(path.join(root, 'src/server.ts'));
  const {server, base} = await devServer(root);
  try {
    await assertRoutes(base);
  } finally {
    await server.close();
  }
});

test('the dev server renders an index.html whose base is Vite\u2019s %BASE_URL%', async () => {
  const root = await copyFixture('angular-ssr-app', 'angular-ssr-base-url');
  const index = path.join(root, 'index.html');
  await fs.writeFile(index, (await fs.readFile(index, 'utf8')).replace('<base href="/" />', '<base href="%BASE_URL%" />'));
  for (const at of ['/', '/app/']) {
    const {server, base} = await devServer(root, {base: at});
    try {
      const about = await page(base, `${at}about`);
      assert.deepEqual([about.status, about.text], [200, 'about']);
      assert.ok(about.body.includes(`<base href="${at}"`), about.body);
      assert.match((await page(base, `${at}old`)).location, new RegExp(`${at}about$`));
    } finally {
      await server.close();
    }
  }
});

test('vite build prerenders, writes the manifests, and server.js serves every route', async () => {
  const root = await copyFixture('angular-ssr-app', 'angular-ssr-build');
  await fs.mkdir(path.join(root, 'public/data'), {recursive: true});
  await fs.writeFile(path.join(root, 'public/data/list.txt'), 'public');
  await build(root, {ssr: true});
  const dist = path.join(root, 'dist');
  await fs.access(path.join(dist, 'client/data/list.txt'));
  await assert.rejects(fs.access(path.join(dist, 'server/data')), 'only the browser gets the public folder, as with ng build');
  for (const file of ['server/main.server.js', 'server/server.js', 'server/angular-app-manifest.mjs', 'server/angular-app-engine-manifest.mjs']) {
    await fs.access(path.join(dist, file));
  }
  const about = await fs.readFile(path.join(dist, 'client/about/index.html'), 'utf8');
  assert.match(about, /ng-server-context="ssg"/);
  assert.match(await fs.readFile(path.join(dist, 'client/index.html'), 'utf8'), EVENT_REPLAY, 'the prerendered file replays events');
  const template = (name) => fs.readFile(path.join(dist, 'server/assets-chunks', name), 'utf8');
  assert.match(await template('index_server_html.mjs'), /ng-event-dispatch-contract/, 'Angular renders into a document with the contract');
  assert.doesNotMatch(await template('index_csr_html.mjs'), /ng-event-dispatch-contract/, "the browser's own document has none");
  const manifest = await fs.readFile(path.join(dist, 'server/angular-app-manifest.mjs'), 'utf8');
  assert.match(manifest, /"about\/index\.html": \{/, 'the prerendered page is a server asset');
  assert.match(manifest, /routes: \[/, 'the route tree is in the manifest, so the server needs no extraction');
  const engine = await fs.readFile(path.join(dist, 'server/angular-app-engine-manifest.mjs'), 'utf8');
  assert.match(engine, /allowedHosts: \["localhost"\]/);

  // A port the OS picks, given to server.js the way a host gives it: PORT.
  const port = await new Promise((resolve) => {
    const probe = http.createServer().listen(0, '127.0.0.1', () => {
      const {port} = probe.address();
      probe.close(() => resolve(port));
    });
  });
  const child = spawn(process.execPath, [path.join(dist, 'server/server.js')], {env: {...process.env, PORT: String(port)}, stdio: 'pipe'});
  let output = '';
  child.stdout.on('data', (d) => (output += d));
  child.stderr.on('data', (d) => (output += d));
  try {
    const base = `http://localhost:${port}/`;
    for (let i = 0; i < 100 && !output.includes(String(port)); i++) {
      await delay(50);
    }
    assert.match(output, new RegExp(String(port)), `server.js didn't start:\n${output}`);
    await assertRoutes(base);
    const ping = await fetch(new URL('/api/ping', base));
    assert.deepEqual(await ping.json(), {pong: true});
    assert.equal(await (await fetch(new URL('/data/list.txt', base))).text(), 'public');
    const other = await page(`http://127.0.0.1:${port}/`, '/user/1');
    assert.equal(other.status, 400, 'a host outside allowedHosts is refused');
  } finally {
    child.kill();
  }
});

test('vite build --watch prerenders again after an edit, whichever bundle is written last', async (t) => {
  const root = await copyFixture('angular-ssr-app', 'angular-ssr-watch');
  /** Holds each bundle back in turn. */
  const slow = {name: 'slow', apply: 'build', enforce: 'pre', buildEnd() { return this.environment.name === slow.environment ? delay(500) : undefined; }, environment: 'client'};
  const builder = await createBuilder({root, cacheDir: path.join(root, '.vite'), configFile: false, logLevel: 'silent', build: {watch: {}}, plugins: [slow, ngp({toolchain, ssr: true, typeCheck: false})]}, null);
  const watchers = [];
  const errors = [];
  for (const name of ['client', 'ssr']) {
    const watcher = await builder.build(builder.environments[name]);
    watchers.push(watcher);
    watcher.on('event', ({error}) => error && errors.push(error));
  }
  t.after(() => Promise.all(watchers.map((watcher) => watcher.close())));
  const read = (file) => fs.readFile(path.join(root, 'dist', file), 'utf8').catch(() => '');
  const until = async (isDone, what) => {
    for (let i = 0; !(await isDone()); i++) {
      assert.deepEqual(errors, []);
      assert.ok(i < 200, what);
      await delay(50);
    }
  };
  const edit = async (file, from, to) => {
    const text = await fs.readFile(path.join(root, file), 'utf8');
    assert.ok(text.includes(from));
    await fs.writeFile(path.join(root, file), text.replace(from, to));
  };
  /** The page is in the browser's folder and in the server's manifest, both as they are now. */
  const prerendered = (text) => async () => {
    const [page, asset, manifest] = await Promise.all([read('client/about/index.html'), read('server/assets-chunks/about_index_html.mjs'), read('server/angular-app-manifest.mjs')]);
    const script = /src="\/?(assets\/[^"]+\.js)"/.exec(page)?.[1];
    return page.includes(text) && asset.includes(text) && manifest.includes('routes: [') && (await read(`client/${script}`)) !== '';
  };
  await until(prerendered('>about<'), 'the first build prerenders');
  await edit('src/app/app.routes.ts', '>about<', '>about 1<');
  await until(prerendered('>about 1<'), 'the server bundle was written first');
  slow.environment = 'ssr';
  await edit('src/app/app.routes.ts', '>about 1<', '>about 2<');
  await until(prerendered('>about 2<'), 'the browser bundle was written first');
  // The server's bundle alone. The browser's index.html is the prerendered home page by now.
  await edit('src/server.ts', 'pong: true', 'pong: 1');
  await until(async () => /pong: ?1/.test(await read('server/server.js')) && (await prerendered('>about 2<')()), 'server.ts alone');
  await until(async () => /<app-root>/.test(await read('server/assets-chunks/index_csr_html.mjs')) && /ng-server-context="ssg"/.test(await read('client/index.html')), 'the template is the one Vite wrote');
  // Routes the server renders from now on, so no page of theirs may be in the browser's folder.
  await edit('src/app/app.routes.server.ts', "path: '', renderMode: RenderMode.Prerender", "path: '', renderMode: RenderMode.Server");
  await until(async () => /<app-root><\/app-root>/.test(await read('client/index.html')), 'the home page is the one Vite wrote');
  assert.match(await read('client/about/index.html'), />about 2</);
  await edit('src/app/app.routes.server.ts', "path: 'about', renderMode: RenderMode.Prerender", "path: 'about', renderMode: RenderMode.Server");
  await until(async () => !existsSync(path.join(root, 'dist/client/about')), 'the page is gone, and its folder');
});

test('a server bundle that is watched by itself takes the index.html that is there', async (t) => {
  const root = await copyFixture('angular-ssr-app', 'angular-ssr-watch-alone');
  await build(root, {ssr: true, typeCheck: false});
  const manifest = path.join(root, 'dist/server/angular-app-manifest.mjs');
  await fs.rm(manifest);
  const index = path.join(root, 'dist/client/index.html');
  // As the browser's build writes it, without the page of `/`.
  const shell = JSON.parse(/export default (".*");/.exec(await fs.readFile(path.join(root, 'dist/server/assets-chunks/index_csr_html.mjs'), 'utf8'))[1]);
  await fs.writeFile(index, shell);
  const builder = await createBuilder({root, cacheDir: path.join(root, '.vite'), configFile: false, logLevel: 'silent', build: {watch: {}}, plugins: [ngp({toolchain, ssr: true, typeCheck: false})]}, null);
  const watcher = await builder.build(builder.environments.ssr);
  t.after(() => watcher.close());
  for (let i = 0; !/routes: \[/.test(await fs.readFile(manifest, 'utf8').catch(() => '')); i++) {
    assert.ok(i < 200, 'the manifest is written');
    await delay(50);
  }
  assert.match(await fs.readFile(index, 'utf8'), /ng-server-context="ssg"/);
  const routes = path.join(root, 'src/app/app.routes.server.ts');
  await fs.writeFile(routes, (await fs.readFile(routes, 'utf8')).replace("path: '', renderMode: RenderMode.Prerender", "path: '', renderMode: RenderMode.Server"));
  for (let i = 0; (await fs.readFile(index, 'utf8')) !== shell; i++) {
    assert.ok(i < 200, 'the home page is the one that was there');
    await delay(50);
  }
});

test('a watched build takes nothing from one that was closed', async (t) => {
  const root = await copyFixture('angular-ssr-app', 'angular-ssr-watch-again');
  const config = () => ({root, cacheDir: path.join(root, '.vite'), configFile: false, logLevel: 'silent', build: {watch: {}}, plugins: [ngp({toolchain, ssr: true, typeCheck: false})]});
  const shared = config();
  /** Watches `names` until `isDone`, or for one build, and closes the watchers. */
  const watch = async (names, config, isDone) => {
    const builder = await createBuilder(config, null);
    const errors = [];
    let ended = 0;
    const watchers = [];
    for (const name of names) {
      const watcher = await builder.build(builder.environments[name]);
      watchers.push(watcher);
      watcher.on('event', ({code, error}) => (error && errors.push(error), (ended += code === 'END' ? 1 : 0)));
    }
    for (let i = 0; !(isDone ? await isDone() : ended >= names.length); i++) {
      assert.deepEqual(errors, []);
      assert.ok(i < 200, 'the build ends');
      await delay(50);
    }
    await Promise.all(watchers.map((watcher) => watcher.close()));
    assert.deepEqual(errors, []);
  };
  const read = (file) => fs.readFile(path.join(root, 'dist', file), 'utf8').catch(() => '');
  const isPrerendered = async () => (await read('server/angular-app-manifest.mjs')).includes('routes: [') && /ng-server-context="ssg"/.test(await read('client/index.html'));
  for (const [what, again] of [['another configuration', config()], ['the same', shared]]) {
    await fs.rm(path.join(root, 'dist'), {recursive: true, force: true});
    await watch(['client', 'ssr'], shared, isPrerendered);
    // The browser's bundle alone, when there's no folder for the server's.
    await fs.rm(path.join(root, 'dist'), {recursive: true});
    await watch(['client'], again);
    const shell = (await read('client/index.html')).replace('<head>', '<head><meta name="next">');
    assert.doesNotMatch(shell, /ng-server-context/, what);
    // The server's alone, when the browser's index.html is another one than that build's.
    await fs.writeFile(path.join(root, 'dist/client/index.html'), shell);
    await watch(['ssr'], again, isPrerendered);
    assert.match(await read('client/index.html'), /<meta name="next">/, what);
  }
});

test("the browser's bundle goes on without the server's once that isn't watched any more", async (t) => {
  const root = await copyFixture('angular-ssr-app', 'angular-ssr-watch-half');
  const builder = await createBuilder({root, cacheDir: path.join(root, '.vite'), configFile: false, logLevel: 'silent', build: {watch: {}}, plugins: [ngp({toolchain, ssr: true, typeCheck: false})]}, null);
  const errors = [];
  let ended = 0;
  const watch = async (name) => {
    const watcher = await builder.build(builder.environments[name]);
    watcher.on('event', ({code, error}) => (error && errors.push(error), (ended += code === 'END' ? 1 : 0)));
    return watcher;
  };
  const until = async (isDone) => {
    for (let i = 0; !(await isDone()); i++) {
      assert.deepEqual(errors, []);
      assert.ok(i < 200, 'the build ends');
      await delay(50);
    }
  };
  const index = () => fs.readFile(path.join(root, 'dist/client/index.html'), 'utf8').catch(() => '');
  const client = await watch('client');
  t.after(() => client.close());
  const ssr = await watch('ssr');
  await until(async () => /ng-server-context="ssg"/.test(await index()));
  await until(() => ended >= 2);
  await ssr.close();
  // With a page that's made of the old bundle, or an error without one.
  await fs.rm(path.join(root, 'dist/server'), {recursive: true});
  const before = ended;
  const routes = path.join(root, 'src/app/app.routes.ts');
  await fs.writeFile(routes, `${await fs.readFile(routes, 'utf8')}\nexport const more = 1;\nconsole.log(more);\n`);
  await until(() => ended > before);
  assert.deepEqual(errors, []);
  assert.doesNotMatch(await index(), /ng-server-context/);
});

test('with zone.js, both server entries load zone.js/node before anything else', async () => {
  const root = await copyFixture('angular-ssr-app', 'angular-ssr-zone');
  await fs.mkdir(path.join(root, 'public'), {recursive: true});
  await fs.writeFile(path.join(root, 'public/list.txt'), 'public');
  // An app that configures the server alone still has its browser bundle built first.
  const config = {environments: {ssr: {build: {copyPublicDir: true}}}};
  await build(root, {ssr: true, polyfills: ['zone.js'], typeCheck: false}, {config});
  await fs.access(path.join(root, 'dist/server/list.txt'));
  for (const entry of ['main.server.js', 'server.js']) {
    const code = await fs.readFile(path.join(root, 'dist/server', entry), 'utf8');
    const first = /^import[^;]*;/m.exec(code)?.[0];
    assert.match(first, /^import ['"]zone\.js\/node['"];$/, entry);
  }
});

test('i18n with @angular/ssr fails with a message', async () => {
  const root = await copyFixture('angular-ssr-app', 'angular-ssr-i18n');
  await assert.rejects(build(root, {ssr: true, i18n: {sourceLocale: 'en-US'}}), /i18n with @angular\/ssr is not supported yet/);
});
