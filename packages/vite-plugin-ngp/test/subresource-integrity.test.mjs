// The `subresourceIntegrity` option: `vite build` adds `integrity` to the built page's tags and an
// import map with the hashes of the chunks `import()` loads, as `ng build` does. Builds the
// fixture in test/fixtures/assets-app with a lazy component, a stylesheet, a copied script and a
// public one added, and test/fixtures/angular-ssr-app, and checks every hash against the file on
// disk. Run `pnpm build` first; needs an ngp toolchain build.

import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import {test} from 'node:test';
import {ngp} from '../dist/index.js';
import {build, copyFixture, toolchain} from './fixture.mjs';

const assets = [
  {glob: '**/*', input: 'src/assets', output: 'assets', ignore: ['drafts', '*.md']},
  {glob: 'widget.js', input: 'src/vendor', output: 'vendor'},
];

/**
 * A copy of assets-app with what a page loads in a real app: a lazy component with a message to
 * translate, a global stylesheet, a copied classic script, as the `convert` generator writes
 * angular.json's `scripts`, and a script from public/. Resolves to Vite's root.
 */
async function fixture(label) {
  const root = path.join(await copyFixture('assets-app', `sri-${label}`), 'app');
  const write = (file, text) => fs.mkdir(path.dirname(path.join(root, file)), {recursive: true}).then(() => fs.writeFile(path.join(root, file), text));
  await write(
    'src/lazy.ts',
    `import {Component} from '@angular/core';\n@Component({selector: 'app-lazy', template: '<p i18n="@@lazyGreeting">Hello</p>'})\nexport class Lazy {}\n`,
  );
  await write('src/main.ts', `${await fs.readFile(path.join(root, 'src/main.ts'), 'utf8')}\n(globalThis as any).loadLazy = () => import('./lazy');\n`);
  await write('src/styles.css', 'body { margin: 0; }\n');
  await write('public/legacy.js', 'globalThis.legacy = true;\n');
  await write(
    'src/locale/messages.de.xlf',
    `<?xml version="1.0" encoding="UTF-8" ?>\n<xliff version="1.2" xmlns="urn:oasis:names:tc:xliff:document:1.2">\n  <file source-language="en-US" target-language="de" datatype="plaintext" original="ng2.template">\n    <body>\n      <trans-unit id="lazyGreeting" datatype="html"><source>Hello</source><target>Hallo</target></trans-unit>\n    </body>\n  </file>\n</xliff>\n`,
  );
  const page = await fs.readFile(path.join(root, 'index.html'), 'utf8');
  await write(
    'index.html',
    page
      .replace('</head>', '    <link rel="stylesheet" href="/src/styles.css" />\n    <script src="/vendor/widget.js"></script>\n    <script src="/legacy.js"></script>\n  </head>'),
  );
  return root;
}

const sha384 = (bytes) => `sha384-${createHash('sha384').update(bytes).digest('base64')}`;

/** Every `<script>` and `<link>` in a page, with its attributes. */
function tagsOf(html) {
  return [...html.matchAll(/<(script|link)\b([^>]*)>/g)].map(([tag, element, source]) => ({
    tag,
    element,
    index: html.indexOf(tag),
    attributes: Object.fromEntries([...source.matchAll(/([^\s=/]+)(?:="([^"]*)")?/g)].map(([, name, value]) => [name, value ?? ''])),
  }));
}

/**
 * Checks a page in `dir`, a folder of the output: every tag that loads a built file has the file's
 * hash and `crossorigin`, and the import map has every other chunk's hash and comes before any
 * module script. Resolves to the import map, or null.
 */
async function assertPage(dir, page, urlPrefix) {
  const html = await fs.readFile(path.join(dir, page), 'utf8');
  const tags = tagsOf(html);
  const fileOf = (url) => path.join(dir, url.startsWith(urlPrefix) ? url.slice(urlPrefix.length) : url);
  const hashed = new Set();
  for (const {tag, attributes} of tags.filter((t) => t.attributes.integrity !== undefined)) {
    const url = attributes.src ?? attributes.href;
    assert.equal(attributes.integrity, sha384(await fs.readFile(fileOf(url))), `the hash on ${tag} is its file's`);
    if (attributes.rel !== 'modulepreload') {
      assert.ok(attributes.crossorigin !== undefined, `${tag} has crossorigin`);
    }
    hashed.add(path.relative(dir, fileOf(url)).split(path.sep).join('/'));
  }
  const chunks = (await fs.readdir(path.join(dir, 'assets'))).filter((f) => f.endsWith('.js')).map((f) => `assets/${f}`);
  const map = tags.find((t) => t.attributes.type === 'importmap');
  if (!map) {
    return {html, tags, hashed, importMap: null};
  }
  const importMap = JSON.parse(/<script type="importmap">([^<]*)<\/script>/.exec(html)[1]);
  const listed = Object.keys(importMap.integrity);
  assert.deepEqual(
    listed.map((url) => path.relative(dir, fileOf(url)).split(path.sep).join('/')).sort(),
    chunks.filter((chunk) => !hashed.has(chunk)).sort(),
    'the import map lists every chunk no tag hashes',
  );
  for (const [url, integrity] of Object.entries(importMap.integrity)) {
    assert.equal(integrity, sha384(await fs.readFile(fileOf(url))), `the import map's hash for ${url}`);
  }
  const firstModule = tags.find((t) => t.attributes.type === 'module' || t.attributes.rel === 'modulepreload');
  assert.ok(firstModule && map.index < firstModule.index, 'the import map comes before every module script and preload');
  return {html, tags, hashed, importMap};
}

test('vite build hashes the tags that load built files, and lists the lazy chunks in an import map', async () => {
  const root = await fixture('build');
  await build(root, {assets, subresourceIntegrity: true});
  const dist = path.join(root, 'dist');
  const {tags, hashed, importMap} = await assertPage(dist, 'index.html', '/');
  assert.ok([...hashed].some((file) => /^assets\/index-[\w-]{8}\.js$/.test(file)), `the entry is hashed: ${[...hashed].join(', ')}`);
  assert.ok([...hashed].some((file) => /^assets\/index-[\w-]{8}\.css$/.test(file)), 'the stylesheet is hashed');
  // A copied script, as angular.json's `scripts` become: a hash, and crossorigin added.
  const widget = tags.find((t) => t.attributes.src === '/vendor/widget.js');
  assert.equal(widget.attributes.crossorigin, 'anonymous');
  assert.equal(widget.attributes.integrity, sha384(await fs.readFile(path.join(dist, 'vendor/widget.js'))));
  // A script from public/ is yours, as in the CLI.
  assert.equal(tags.find((t) => t.attributes.src === '/legacy.js').attributes.integrity, undefined);
  // The lazy component's chunk is loaded by import(), so only the import map covers it.
  const lazy = Object.keys(importMap.integrity).find((url) => /^\/assets\/lazy-[\w-]{8}\.js$/.test(url));
  assert.ok(lazy, `the lazy chunk is in the import map: ${Object.keys(importMap.integrity).join(', ')}`);
  // A page the assets option copied is left as it is.
  assert.deepEqual(await fs.readFile(path.join(dist, 'assets/callback.html')), await fs.readFile(path.join(root, 'src/assets/callback.html')));
});

test('without the option the page has no hashes', async () => {
  const root = await fixture('off');
  await build(root, {assets});
  const html = await fs.readFile(path.join(root, 'dist/index.html'), 'utf8');
  assert.doesNotMatch(html, /integrity|importmap/);
});

test('under a base, the import map names the chunks with it', async () => {
  const root = await fixture('base');
  await build(root, {assets, subresourceIntegrity: true}, {config: {base: '/app/'}});
  const {importMap} = await assertPage(path.join(root, 'dist'), 'index.html', '/app/');
  assert.ok(Object.keys(importMap.integrity).every((url) => url.startsWith('/app/assets/')), Object.keys(importMap.integrity).join(', '));
});

test('with i18n, each locale\'s page has the hashes of its own translated chunks', async () => {
  const root = await fixture('i18n');
  const i18n = {sourceLocale: 'en-US', locales: {de: 'src/locale/messages.de.xlf'}};
  await build(root, {assets, i18n, subresourceIntegrity: true});
  const lazyHash = {};
  for (const locale of ['en-US', 'de']) {
    const dir = path.join(root, 'dist', locale);
    const {html, importMap} = await assertPage(dir, 'index.html', `/${locale}/`);
    // Relative to the locale's <base href>, which the import map follows.
    assert.match(html, new RegExp(`<base href="/${locale}/">\\s*<script type="importmap">`));
    const lazy = Object.entries(importMap.integrity).find(([url]) => /^\.\/assets\/lazy-[\w-]{8}\.js$/.test(url));
    assert.ok(lazy, Object.keys(importMap.integrity).join(', '));
    lazyHash[locale] = lazy[1];
  }
  assert.notEqual(lazyHash.de, lazyHash['en-US'], 'the German chunk says Hallo, so its hash is its own');
});

test('with ssr, the prerendered pages keep the hashes', async () => {
  const root = await copyFixture('angular-ssr-app', 'sri-ssr');
  await build(root, {ssr: true, subresourceIntegrity: true});
  const client = path.join(root, 'dist/client');
  for (const page of ['index.html', 'about/index.html']) {
    const html = await fs.readFile(path.join(client, page), 'utf8');
    assert.match(html, /ng-server-context="ssg"/, `${page} is prerendered`);
    const entry = tagsOf(html).find((t) => t.attributes.type === 'module');
    assert.equal(entry.attributes.integrity, sha384(await fs.readFile(path.join(client, entry.attributes.src))), `the entry's hash in ${page}`);
  }
});

test('the option is a boolean', () => {
  for (const value of ['yes', 1, {}]) {
    assert.throws(() => ngp({toolchain, subresourceIntegrity: value}), /subresourceIntegrity must be true or false, not/);
  }
});
