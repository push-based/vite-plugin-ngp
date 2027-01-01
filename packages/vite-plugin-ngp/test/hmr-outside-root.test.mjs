// Template HMR for a component outside the folder that holds the app's tsconfig, as a library in
// a monorepo is (apps/landing next to libs/ui). The compiled component listens for an id built
// from its absolute path there, so the update the plugin sends has to carry the same id. With
// `workspaceRoot` both sides build it from the workspace root instead. Run `pnpm build` first;
// needs an ngp toolchain build.

import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as path from './paths.mjs';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {createServer} from 'vite';

import {ngp} from '../dist/index.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '../../..');
const toolchain = process.env.NGP_TOOLCHAIN ?? path.join(repo, 'toolchain/out');

async function until(condition, timeout = 10_000) {
  const deadline = Date.now() + timeout;
  while (!condition() && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/** An app at `apps/landing` that bootstraps a button from `libs/ui`, served with `options`. */
async function start(options = () => ({})) {
  // Inside the repo, so Angular resolves from the root node_modules.
  const workspace = await fs.mkdtemp(path.join(here, '.hmr-outside-'));
  const root = path.join(workspace, 'apps/landing');
  const lib = path.join(workspace, 'libs/ui/src');
  const button = path.join(lib, 'button.ts');
  await fs.mkdir(path.join(root, 'src'), {recursive: true});
  await fs.mkdir(lib, {recursive: true});
  await fs.writeFile(
    path.join(root, 'tsconfig.json'),
    JSON.stringify({
      compilerOptions: {strict: true, target: 'ES2022', module: 'preserve', experimentalDecorators: true, skipLibCheck: true},
      include: ['src/**/*.ts'],
    }),
  );
  await fs.writeFile(
    path.join(root, 'src/main.ts'),
    "import {bootstrapApplication} from '@angular/platform-browser';\nimport {Button} from '../../../libs/ui/src/button';\n\nbootstrapApplication(Button);\n",
  );
  await fs.writeFile(
    button,
    "import {Component} from '@angular/core';\n\n@Component({selector: 'ui-button', templateUrl: './button.html'})\nexport class Button {}\n",
  );
  await fs.writeFile(path.join(lib, 'button.html'), '<span>before</span>\n');

  const server = await createServer({
    root,
    cacheDir: path.join(root, '.vite'),
    configFile: false,
    logLevel: 'silent',
    plugins: [ngp({toolchain, typeCheck: false, ...options(workspace)})],
    server: {middlewareMode: true, ws: false},
    // No dependency scan: it outlives `close()` and writes into the workspace while the test
    // removes it. Nothing here runs in a browser, so nothing needs a pre-bundle.
    optimizeDeps: {noDiscovery: true},
  });
  const sent = [];
  // Vite reloads the page itself when a tsconfig.json changes. On a busy machine the watcher can
  // report the setup's writes above after the test's edit, so each test counts those reports.
  const tsconfigChanges = [];
  server.watcher.on('change', (file) => {
    if (path.basename(file) === 'tsconfig.json') {
      tsconfigChanges.push(file);
    }
  });
  const hot = server.environments.client.hot;
  const send = hot.send.bind(hot);
  hot.send = (payload, ...rest) => {
    sent.push(payload);
    return send(payload, ...rest);
  };
  return {
    server,
    button,
    sent,
    tsconfigChanges,
    async close() {
      await server.close();
      await fs.rm(workspace, {recursive: true, force: true, maxRetries: 3, retryDelay: 50});
    },
  };
}

/** Edits the button's template, and resolves to the id its component listens for and the ids sent. */
async function editTemplate({server, button, sent, tsconfigChanges}) {
  const compiled = await server.environments.client.transformRequest(path.join('/@fs', button));
  // The HMR initializer: `const id = "<encoded id>"`, then a listener for `d.id === id`.
  const listened = /const id = "([^"]+)";\s*function Button_HmrLoad/.exec(compiled.code)?.[1];
  assert.ok(listened, `no HMR initializer in the compiled component:\n${compiled.code}`);
  // Vite only watches its root. The plugin adds the template of a component compiled from outside.
  const lib = path.dirname(button);
  const isWatched = () => Object.entries(server.watcher.getWatched()).some(([dir, names]) => path.normalize(dir) === lib && names.includes('button.html'));
  await until(isWatched);
  assert.ok(isWatched(), 'the template outside the root is watched');

  sent.length = 0;
  tsconfigChanges.length = 0;
  // On macOS the watcher lists a file as watched one async step before it listens for the file's
  // events, and drops an edit reported in between. So write until the watcher reports the edit.
  const template = path.join(lib, 'button.html');
  const reported = [];
  const onChange = (file) => {
    if (path.normalize(file) === template) {
      reported.push(file);
    }
  };
  server.watcher.on('change', onChange);
  for (let attempt = 0; attempt < 10 && reported.length === 0; attempt++) {
    await fs.writeFile(template, '<span>after</span>\n');
    await until(() => reported.length > 0, 1_000);
  }
  server.watcher.off('change', onChange);
  assert.ok(reported.length > 0, 'the watcher reports the edit to the template');
  const updates = () => sent.filter((p) => p.type === 'custom' && p.event === 'angular:component-update');
  await until(() => updates().length > 0);
  // No reload but the ones Vite sends for a late report of the setup's tsconfig.json.
  assert.equal(sent.filter((p) => p.type === 'full-reload').length, tsconfigChanges.length);
  // A second write can send a second update, for the same component.
  const updated = [...new Set(updates().map((p) => decodeURIComponent(p.data.id)))];
  return {listened: decodeURIComponent(listened), updated};
}

test('a template edit outside the app root sends the id its component listens for', async () => {
  const app = await start();
  try {
    const {listened, updated} = await editTemplate(app);
    assert.deepEqual(updated, [listened]);
    assert.equal(listened, `${app.button.split(path.sep).join('/')}@Button`);
  } finally {
    await app.close();
  }
});

test('with workspaceRoot the id is the path from the workspace root, on both sides', async () => {
  const app = await start((workspace) => ({workspaceRoot: workspace}));
  try {
    const {listened, updated} = await editTemplate(app);
    assert.deepEqual(updated, [listened]);
    assert.equal(listened, 'libs/ui/src/button.ts@Button');
  } finally {
    await app.close();
  }
});
