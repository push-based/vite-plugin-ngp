// The `serviceWorker` option: `vite build` writes `ngsw.json` and the worker scripts into the
// browser build, as `ng build` does. Builds the fixtures in test/fixtures/assets-app and
// test/fixtures/angular-ssr-app, checks every hash in the manifest against the file on disk and
// against what a server sends, and checks the base href, i18n and prerendered pages. Run
// `pnpm build` first; needs an ngp toolchain build.

import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import * as fs from 'node:fs/promises';
import {createRequire} from 'node:module';
import * as path from 'node:path';
import {test} from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {createBuilder, preview} from 'vite';
import {ngp} from '../dist/index.js';
import {build, copyFixture, recordingLogger, toolchain} from './fixture.mjs';

const require = createRequire(import.meta.url);
const workerDir = path.dirname(require.resolve('@angular/service-worker/ngsw-worker.js'));

/**
 * What `ng add @angular/pwa` writes, with the scripts and styles where Vite puts them: in
 * `assets/`, not at the root.
 */
const ngswConfig = {
  $schema: './node_modules/@angular/service-worker/config/schema.json',
  index: '/index.html',
  assetGroups: [
    {
      name: 'app',
      installMode: 'prefetch',
      resources: {files: ['/favicon.ico', '/index.csr.html', '/index.html', '/assets/*.css', '/assets/*.js']},
    },
    {
      name: 'assets',
      installMode: 'lazy',
      updateMode: 'prefetch',
      resources: {files: ['/**/*.html', '/**/*.(svg|cur|jpg|jpeg|png|apng|webp|avif|gif|otf|ttf|woff|woff2)', '/assets/data/*.json']},
    },
  ],
};

/** The assets-app fixture's files, copied the way angular.json would list them. */
const assets = [
  {glob: '**/*', input: 'src/assets', output: 'assets', ignore: ['drafts', '*.md']},
  {glob: 'favicon.ico', input: 'src'},
];

/** A copy of `fixture` with `config` as `ngsw-config.json` at Vite's root. Resolves to Vite's root. */
async function fixture(name, label, config = ngswConfig) {
  const dir = await copyFixture(name, `service-worker-${label}`);
  const root = name === 'assets-app' ? path.join(dir, 'app') : dir;
  await fs.writeFile(path.join(root, 'ngsw-config.json'), JSON.stringify(config, null, 2));
  return root;
}

/** A config whose one glob matches every file, the manifest and the worker scripts too. */
const everything = {index: '/index.html', assetGroups: [{name: 'app', installMode: 'prefetch', resources: {files: ['/**']}}]};

const sha1 = (bytes) => createHash('sha1').update(bytes).digest('hex');

/**
 * Reads `dir`'s manifest and checks what every manifest has to be right about: each hash is the
 * file's, the worker scripts are the package's, and the manifest doesn't list itself.
 */
async function readManifest(dir, baseHref) {
  const manifest = JSON.parse(await fs.readFile(path.join(dir, 'ngsw.json'), 'utf8'));
  assert.equal(manifest.configVersion, 1);
  const urls = Object.keys(manifest.hashTable);
  assert.ok(urls.length > 0, 'the manifest lists files');
  for (const [url, hash] of Object.entries(manifest.hashTable)) {
    assert.ok(url.startsWith(baseHref), `${url} starts with ${baseHref}`);
    const file = path.join(dir, ...url.slice(baseHref.length).split('/'));
    assert.equal(hash, sha1(await fs.readFile(file)), `the hash of ${url} is its file's`);
  }
  for (const name of ['ngsw.json', 'ngsw-worker.js', 'safety-worker.js', 'worker-basic.min.js']) {
    assert.ok(!urls.includes(`${baseHref}${name}`), `${name} isn't listed`);
  }
  assert.deepEqual(await fs.readFile(path.join(dir, 'ngsw-worker.js')), await fs.readFile(path.join(workerDir, 'ngsw-worker.js')));
  const safety = await fs.readFile(path.join(workerDir, 'safety-worker.js'));
  assert.deepEqual(await fs.readFile(path.join(dir, 'safety-worker.js')), safety);
  assert.deepEqual(await fs.readFile(path.join(dir, 'worker-basic.min.js')), safety, 'the safety worker under its old name too');
  return manifest;
}

/** Every URL the `app` group prefetches, without the base href. */
const prefetched = (manifest, baseHref) => manifest.assetGroups.find((g) => g.name === 'app').urls.map((url) => url.slice(baseHref.length)).sort();

test('vite build writes the manifest and the worker scripts, with every file the config names', async () => {
  const root = await fixture('assets-app', 'build');
  const {logger, messages} = recordingLogger();
  await build(root, {assets, serviceWorker: 'ngsw-config.json'}, {logger});
  const dist = path.join(root, 'dist');
  const manifest = await readManifest(dist, '/');
  assert.equal(manifest.index, '/index.html');
  const app = prefetched(manifest, '/');
  assert.ok(app.includes('index.html') && app.includes('favicon.ico'), 'the page and the copied favicon');
  assert.ok(app.some((url) => /^assets\/index-[\w-]{8}\.js$/.test(url)), `the entry chunk is prefetched: ${app.join(', ')}`);
  const lazy = Object.keys(manifest.hashTable);
  for (const url of ['/assets/logo.svg', '/assets/callback.html', '/assets/data/config.json']) {
    assert.ok(lazy.includes(url), `${url}, copied by the assets option, is listed`);
  }
  assert.deepEqual(messages, {warnings: [], errors: []});
});

test('a server sends every file the manifest lists, with the hash it lists, under the base', async () => {
  const root = await fixture('assets-app', 'base');
  await build(root, {assets, serviceWorker: 'ngsw-config.json'}, {config: {base: '/app/'}});
  const dist = path.join(root, 'dist');
  const manifest = await readManifest(dist, '/app/');
  assert.equal(manifest.index, '/app/index.html');
  const server = await preview({root, base: '/app/', configFile: false, logLevel: 'silent', preview: {port: 0, host: '127.0.0.1'}});
  try {
    const origin = new URL(server.resolvedUrls.local[0]).origin;
    for (const [url, hash] of Object.entries(manifest.hashTable)) {
      const response = await fetch(origin + url);
      assert.equal(response.status, 200, url);
      assert.equal(sha1(Buffer.from(await response.arrayBuffer())), hash, `what the server sends for ${url}`);
    }
    for (const name of ['ngsw.json', 'ngsw-worker.js']) {
      assert.equal((await fetch(`${origin}/app/${name}`)).status, 200, `${name} is served next to the page`);
    }
  } finally {
    await server.close();
  }
});

test('a full URL as the base counts for its path', async () => {
  const root = await fixture('assets-app', 'url-base');
  await build(root, {assets, serviceWorker: 'ngsw-config.json'}, {config: {base: 'https://example.org/app/'}});
  // The worker's URLs are paths on its own origin: `/app/`, where the page asks for its files.
  const manifest = await readManifest(path.join(root, 'dist'), '/app/');
  assert.equal(manifest.index, '/app/index.html');
  assert.match(await fs.readFile(path.join(root, 'dist/index.html'), 'utf8'), /src="https:\/\/example\.org\/app\/assets\/index-/);
});

test('with i18n, each locale folder gets a manifest with the locale\'s base href', async () => {
  const root = await fixture('assets-app', 'i18n');
  const i18n = {sourceLocale: 'en-US', locales: {de: 'src/locale/messages.de.xlf'}};
  await build(root, {assets, i18n, serviceWorker: 'ngsw-config.json'});
  for (const locale of ['en-US', 'de']) {
    const dir = path.join(root, 'dist', locale);
    const manifest = await readManifest(dir, `/${locale}/`);
    assert.equal(manifest.index, `/${locale}/index.html`);
    assert.ok(prefetched(manifest, `/${locale}/`).includes('index.html'));
    // The page is the locale's, which is how the test knows the manifest hashed this folder's files.
    assert.match(await fs.readFile(path.join(dir, 'index.html'), 'utf8'), new RegExp(`<html lang="${locale}">`));
  }
  await assert.rejects(fs.access(path.join(root, 'dist/ngsw.json')), 'no manifest above the locale folders');
});

test('a locale at the root of the outDir lists its own files, not the other locales\'', async () => {
  const root = await fixture('assets-app', 'i18n-root', everything);
  const i18n = {sourceLocale: {code: 'en-US', subPath: ''}, locales: {de: 'src/locale/messages.de.xlf'}};
  const dist = path.join(root, 'dist');
  const check = async () => {
    const own = await readManifest(dist, '/');
    assert.deepEqual(Object.keys(own.hashTable).filter((url) => url.startsWith('/de/')), [], 'nothing of de in the root manifest');
    const de = await readManifest(path.join(dist, 'de'), '/de/');
    assert.ok(Object.keys(de.hashTable).includes('/de/index.html'));
  };
  await build(root, {assets, i18n, serviceWorker: 'ngsw-config.json'});
  await check();
  // Into the same folder: the root manifest is written before de's, whose old manifest is there.
  await build(root, {assets, i18n, serviceWorker: 'ngsw-config.json'}, {config: {build: {emptyOutDir: false}}});
  await check();

  // A locale in the folder of the root locale's scripts: left out, it would take them along.
  const shared = {sourceLocale: {code: 'en-US', subPath: ''}, locales: {de: {translation: 'src/locale/messages.de.xlf', subPath: 'assets'}}};
  await assert.rejects(
    build(root, {i18n: shared, serviceWorker: 'ngsw-config.json'}),
    /serviceWorker: the locale folder assets is also where the build puts the scripts and styles of the locale in dist \(build\.assetsDir is assets\)/,
  );
  // However the two are spelled, and when one lies inside the other.
  for (const [assetsDir, subPath] of [['./static', 'static'], ['static//js', 'static/js'], ['static/js', 'static'], ['static', 'static/de']]) {
    const i18n = {sourceLocale: {code: 'en-US', subPath: ''}, locales: {de: {translation: 'src/locale/messages.de.xlf', subPath}}};
    await assert.rejects(
      build(root, {i18n, serviceWorker: 'ngsw-config.json'}, {config: {build: {assetsDir}}}),
      /serviceWorker: the locale folder \S+ is also where the build puts the scripts and styles/,
      `assetsDir ${assetsDir}, subPath ${subPath}`,
    );
  }
  // A folder beside the scripts' is fine, and so are scripts at the root of the output.
  for (const [assetsDir, subPath] of [['static', 'de'], ['', 'de']]) {
    const i18n = {sourceLocale: {code: 'en-US', subPath: ''}, locales: {de: {translation: 'src/locale/messages.de.xlf', subPath}}};
    await build(root, {i18n, serviceWorker: 'ngsw-config.json'}, {config: {build: {assetsDir}}});
    const own = await readManifest(dist, '/');
    assert.ok(Object.keys(own.hashTable).some((url) => /index-[\w-]{8}\.js$/.test(url)), `the root locale's entry chunk is listed with assetsDir '${assetsDir}'`);
    assert.deepEqual(Object.keys(own.hashTable).filter((url) => url.startsWith('/de/')), []);
  }
});

test('with ssr, the manifest lists the prerendered pages, and navigations get the page the browser build wrote', async () => {
  const root = await fixture('angular-ssr-app', 'ssr');
  await build(root, {ssr: true, serviceWorker: 'ngsw-config.json'});
  const client = path.join(root, 'dist/client');
  const manifest = await readManifest(client, '/');
  // As in the CLI: `/` is prerendered over index.html, so the worker answers with index.csr.html.
  assert.equal(manifest.index, '/index.csr.html');
  const shell = await fs.readFile(path.join(client, 'index.csr.html'), 'utf8');
  assert.match(shell, /<app-root><\/app-root>/, 'index.csr.html is the page before prerendering');
  assert.match(await fs.readFile(path.join(client, 'index.html'), 'utf8'), /ng-server-context="ssg"/, 'index.html is the prerendered home page');
  const urls = Object.keys(manifest.hashTable);
  for (const url of ['/index.csr.html', '/index.html', '/about/index.html']) {
    assert.ok(urls.includes(url), `${url} is listed: ${urls.join(', ')}`);
  }
  for (const name of ['ngsw.json', 'ngsw-worker.js', 'index.csr.html']) {
    await assert.rejects(fs.access(path.join(root, 'dist/server', name)), `nothing in dist/server: ${name}`);
  }
});

test('the manifest and the worker scripts are never listed, though they are on disk and a glob matches them', async () => {
  // With ssr the manifest is written twice, and the second time the first one's files are there.
  // Listed, `ngsw.json` would carry the hash of the manifest it replaces, and the worker stops
  // installing at the first file whose hash is wrong.
  const ssr = await fixture('angular-ssr-app', 'own-files-ssr', everything);
  await build(ssr, {ssr: true, serviceWorker: 'ngsw-config.json'});
  const manifest = await readManifest(path.join(ssr, 'dist/client'), '/');
  assert.ok(Object.keys(manifest.hashTable).includes('/about/index.html'), 'the second manifest is the one on disk');

  // The same in a folder the build doesn't empty.
  const kept = await fixture('assets-app', 'own-files-kept', everything);
  await build(kept, {serviceWorker: 'ngsw-config.json'});
  await build(kept, {serviceWorker: 'ngsw-config.json'}, {config: {build: {emptyOutDir: false}}});
  await readManifest(path.join(kept, 'dist'), '/');
});

test('vite build --watch writes the manifest again on each rebuild, and after an edit to ngsw-config.json', async () => {
  const root = await fixture('assets-app', 'watch');
  const dist = path.join(root, 'dist');
  const builder = await createBuilder({
    root,
    configFile: false,
    logLevel: 'silent',
    cacheDir: path.join(root, '.vite'),
    build: {watch: {}},
    plugins: ngp({toolchain, serviceWorker: 'ngsw-config.json'}),
  });
  /** The entry chunk on disk and the one the manifest prefetches, once both exist and agree. */
  const settled = async (previous) => {
    for (let i = 0; i < 200; i++) {
      const chunk = (await fs.readdir(path.join(dist, 'assets')).catch(() => [])).find((f) => /^index-.*\.js$/.test(f));
      const manifest = await fs.readFile(path.join(dist, 'ngsw.json'), 'utf8').then(JSON.parse, () => null);
      if (chunk && chunk !== previous && manifest && prefetched(manifest, '/').includes(`assets/${chunk}`)) {
        return {chunk, manifest: await readManifest(dist, '/')};
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.fail('the manifest never listed the entry chunk on disk');
  };
  // In watch mode, build() resolves to the watcher.
  const watcher = await builder.build(builder.environments.client);
  try {
    const first = await settled(null);
    const app = path.join(root, 'src/app.ts');
    await fs.writeFile(app, (await fs.readFile(app, 'utf8')).replace('alt="logo"', 'alt="edited"'));
    const second = await settled(first.chunk);
    assert.notEqual(second.manifest.hashTable['/index.html'], undefined);

    // An edit to ngsw-config.json alone builds again: no module imports it.
    await fs.writeFile(path.join(root, 'ngsw-config.json'), JSON.stringify({...ngswConfig, appData: {edited: true}}));
    let appData;
    for (let i = 0; i < 200 && !appData?.edited; i++) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      appData = await fs.readFile(path.join(dist, 'ngsw.json'), 'utf8').then((text) => JSON.parse(text).appData, () => undefined);
    }
    assert.deepEqual(appData, {edited: true}, 'the manifest has the edited config');
  } finally {
    await watcher.close();
  }
});

test('vite build --watch with ssr keeps the page from before prerendering, whichever bundle is written last', async (t) => {
  for (const last of ['client', 'ssr']) {
    const root = await fixture('angular-ssr-app', `watch-${last}`);
    const slow = {name: 'slow', enforce: 'pre', buildEnd() { return this.environment.name === last ? delay(500) : undefined; }};
    const plugins = [slow, ngp({toolchain, ssr: true, typeCheck: false, serviceWorker: 'ngsw-config.json'})];
    const builder = await createBuilder({root, cacheDir: path.join(root, '.vite'), configFile: false, logLevel: 'silent', build: {watch: {}}, plugins}, null);
    const ended = ['client', 'ssr'].map(async (name) => {
      const watcher = await builder.build(builder.environments[name]);
      t.after(() => watcher.close());
      await new Promise((resolve, reject) => watcher.on('event', ({code, error}) => (error ? reject(error) : code === 'END' && resolve())));
    });
    await Promise.all(ended);
    const client = path.join(root, 'dist/client');
    const manifest = await readManifest(client, '/');
    assert.ok('/about/index.html' in manifest.hashTable, last);
    assert.match(await fs.readFile(path.join(client, 'index.html'), 'utf8'), /ng-server-context="ssg"/, last);
    assert.match(await fs.readFile(path.join(client, 'index.csr.html'), 'utf8'), /<app-root><\/app-root>/, last);
  }
});

test('the config file has to exist and hold an object, and the option a path or false', async () => {
  const root = await fixture('assets-app', 'errors');
  await assert.rejects(build(root, {serviceWorker: 'missing.json'}), /serviceWorker: missing\.json doesn't exist\. The path is relative to Vite's root\./);
  // A folder exists, so the message mustn't say it doesn't.
  await assert.rejects(build(root, {serviceWorker: 'src'}), /serviceWorker: src can't be read: EISDIR/);
  await fs.writeFile(path.join(root, 'ngsw-config.json'), '[]');
  await assert.rejects(build(root, {serviceWorker: 'ngsw-config.json'}), /ngsw-config\.json has to hold a JSON object/);
  // A build whose page isn't index.html has no page for the worker to answer navigations with.
  await fs.writeFile(path.join(root, 'ngsw-config.json'), JSON.stringify(ngswConfig));
  // An index.html an earlier build left in a folder that isn't emptied doesn't count.
  await build(root, {serviceWorker: 'ngsw-config.json'});
  await fs.rename(path.join(root, 'index.html'), path.join(root, 'home.html'));
  for (const emptyOutDir of [false, true]) {
    await assert.rejects(
      build(root, {serviceWorker: 'ngsw-config.json'}, {config: {build: {emptyOutDir, rolldownOptions: {input: path.join(root, 'home.html')}}}}),
      /serviceWorker: the build wrote no index\.html into dist/,
      `emptyOutDir: ${emptyOutDir}`,
    );
  }
  await fs.rename(path.join(root, 'home.html'), path.join(root, 'index.html'));
  for (const value of [42, '', true]) {
    assert.throws(() => ngp({toolchain, serviceWorker: value}), /serviceWorker has to be the path to ngsw-config\.json, or false/);
  }
  // false is angular.json's way to turn it off.
  await fs.rm(path.join(root, 'dist'), {recursive: true, force: true});
  await build(root, {serviceWorker: false});
  await assert.rejects(fs.access(path.join(root, 'dist/ngsw.json')));
});
