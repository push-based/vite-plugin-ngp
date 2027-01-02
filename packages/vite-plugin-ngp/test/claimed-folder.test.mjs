// Two runs of Vite with one cache directory each type-check in a folder of their own: see
// src/claimed-folder.ts. Run `pnpm build` first; needs an ngp toolchain build.

import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {test} from 'node:test';
import {createServer} from 'vite';
import {claimFolder} from '../dist/claimed-folder.js';
import {diskNow} from '../dist/disk-clock.js';
import {ngp} from '../dist/index.js';
import {build, copyFixture, recordingLogger, toolchain} from './fixture.mjs';

const tmp = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'claimed-folder-')), 'folder');

/** Claims a folder in another process, which then says which one and waits to be ended. */
async function claimElsewhere(folder) {
  const code = `import {claimFolder} from ${JSON.stringify(new URL('../dist/claimed-folder.js', import.meta.url).href)};
    console.log(claimFolder(process.argv[1]).path); setInterval(() => {}, 1000); process.on('SIGTERM', () => process.exit());`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', code, folder], {stdio: ['ignore', 'pipe', 'inherit']});
  const claimed = await new Promise((resolve) => child.stdout.once('data', (data) => resolve(String(data).trim())));
  const end = (signal) => new Promise((resolve) => (child.once('exit', resolve), child.kill(signal)));
  return {claimed, end};
}

test('each holder has a folder of its own, and the next one gets what is released', () => {
  const folder = tmp();
  const [first, second] = [claimFolder(folder), claimFolder(folder)];
  assert.deepEqual([first.path, second.path], [folder, `${folder}-2`]);
  first.release();
  const third = claimFolder(folder);
  assert.equal(third.path, folder);
  // What's released already belongs to someone else.
  first.release();
  assert.equal(claimFolder(folder).path, `${folder}-3`);
});

test('a folder is one folder by whatever path, and for another copy of the plugin too', async () => {
  const folder = tmp();
  fs.mkdirSync(folder, {recursive: true});
  const first = claimFolder(folder);
  const link = `${path.dirname(folder)}-link`;
  fs.symlinkSync(path.dirname(folder), link, 'junction');
  assert.equal(claimFolder(path.join(link, 'folder')).path, path.join(link, 'folder-2'));
  const copy = await import('../dist/claimed-folder.js?copy');
  assert.equal(copy.claimFolder(folder).path, `${folder}-3`);
  first.release();
  assert.equal(copy.claimFolder(folder).path, folder);
});

test('a folder is free again once its process has ended, also when it was killed', async () => {
  const folder = tmp();
  for (const signal of ['SIGTERM', 'SIGKILL']) {
    const other = await claimElsewhere(folder);
    assert.equal(other.claimed, folder);
    const mine = claimFolder(folder);
    assert.equal(mine.path, `${folder}-2`);
    mine.release();
    await other.end(signal);
    const next = claimFolder(folder);
    assert.equal(next.path, folder, signal);
    next.release();
  }
});

test('a lock from another machine, or one that was never finished, holds nothing for long', () => {
  const folder = tmp();
  fs.mkdirSync(folder, {recursive: true});
  const lock = path.join(folder, '.lock');
  fs.writeFileSync(lock, `${process.ppid} 0 another-machine`);
  const mine = claimFolder(folder);
  assert.equal(mine.path, folder);
  mine.release();
  fs.writeFileSync(lock, '');
  assert.equal(claimFolder(folder).path, `${folder}-2`, 'its process may be about to write it');
  const before = new Date(Date.now() - 60_000);
  fs.utimesSync(lock, before, before);
  assert.equal(claimFolder(folder).path, folder);
});

test('only one of many processes takes over a folder that was left behind', async () => {
  const folder = tmp();
  const gone = await claimElsewhere(folder);
  await gone.end('SIGKILL');
  const others = await Promise.all(Array.from({length: 6}, () => claimElsewhere(folder)));
  assert.equal(new Set(others.map(({claimed}) => claimed)).size, others.length);
  await Promise.all(others.map(({end}) => end('SIGKILL')));
});

test('a cache directory that can\u2019t be written to stops nothing', () => {
  const file = tmp();
  fs.writeFileSync(file, '');
  const inFile = path.join(file, 'cache');
  assert.ok(Math.abs(diskNow(inFile) - Date.now()) < 1000);
  const claimed = claimFolder(inFile);
  assert.equal(claimed.path, inFile);
  claimed.release();
});

test('two builds at once with one cache each report their own type errors', async () => {
  const root = await copyFixture('ng-build-app', 'two-builds');
  // In a script, not an .html file: on Windows ngp's analyzer reads a template from the disk.
  fs.writeFileSync(path.join(root, 'src/words.ts'), `export const TEMPLATE = '{{ status }}';\n`);
  fs.writeFileSync(path.join(root, 'src/words.broken.ts'), `export const TEMPLATE = '{{ missing }}';\n`);
  const app = path.join(root, 'src/app.ts');
  const source = fs.readFileSync(app, 'utf8');
  const imported = source.replace(/template:\s*(?:`[^`]*`|'[^']*')/, 'template: TEMPLATE');
  assert.notEqual(imported, source);
  fs.writeFileSync(app, `import {TEMPLATE} from './words';\n${imported}`);
  const broken = {fileReplacements: [{replace: 'src/words.ts', with: 'src/words.broken.ts'}]};
  const run = (options, outDir) =>
    build(root, options, {logger: recordingLogger().logger, config: {build: {outDir}}}).then(
      () => 'fine',
      (error) => /Property 'missing'/.exec(error.message)?.[0] ?? error.message,
    );
  for (let i = 0; i < 4; i++) {
    assert.deepEqual(await Promise.all([run(broken, 'broken'), run({}, 'dist')]), [`Property 'missing'`, 'fine']);
  }
  const left = fs.readdirSync(path.join(root, '.vite/vite-plugin-ngp'), {recursive: true}).filter((file) => /\.lock|type-check-3$/.test(file));
  assert.deepEqual(left, [], 'and leave the folders to the next');
});

test('a dev server that restarts keeps its folder, beside that of a build', async () => {
  const root = await copyFixture('ng-build-app', 'restarted-folder');
  const cache = path.join(root, '.vite/vite-plugin-ngp');
  const folders = () => fs.readdirSync(cache).filter((name) => name.startsWith('type-check')).sort();
  // A first check that finds nothing says nothing.
  fs.appendFileSync(path.join(root, 'src/app.ts'), `\nexport const wrong: number = 'text';\n`);
  const {logger} = recordingLogger();
  let checked = 0;
  logger.error = (message) => (checked += /type-check: 1 error/.test(message) ? 1 : 0);
  const isChecked = async (times) => {
    for (const end = Date.now() + 20_000; checked < times; await new Promise((resolve) => setTimeout(resolve, 50))) {
      assert.ok(Date.now() < end, `checked ${checked} times`);
    }
  };
  const server = await createServer({root, configFile: false, customLogger: logger, cacheDir: path.join(root, '.vite'), server: {port: 0, host: '127.0.0.1'}, plugins: ngp({toolchain})});
  try {
    await server.listen();
    await isChecked(1);
    assert.deepEqual(folders(), ['type-check-dev']);
    await assert.rejects(build(root, {}), /not assignable to type 'number'/);
    assert.deepEqual(folders(), ['type-check', 'type-check-dev']);
    await server.restart();
    await isChecked(2);
    assert.deepEqual(folders(), ['type-check', 'type-check-dev']);
    assert.ok(fs.existsSync(path.join(cache, 'type-check-dev/.lock')));
  } finally {
    await server.close();
  }
  assert.ok(!fs.existsSync(path.join(cache, 'type-check-dev/.lock')), 'the next server gets it');
});
