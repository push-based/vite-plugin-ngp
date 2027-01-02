// The `assets` option: files copied into the build and served by the dev server, like
// angular.json's `assets`. Builds and serves the fixture in test/fixtures/assets-app, whose Vite
// root is `app/`, next to a `shared/` folder a pattern reads from. Run `pnpm build` first; needs
// an ngp toolchain build.

import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as http from 'node:http';
import * as path from 'node:path';
import {test} from 'node:test';
import {createServer} from 'vite';
import {ngp} from '../dist/index.js';
import {Glob, assetForRequest, contentType} from '../dist/assets.js';
import {build, copyFixture, recordingLogger, toolchain} from './fixture.mjs';

/** What most apps have, and one of each thing a pattern can do. */
const assets = [
  // A folder, with files left out by a folder's name and by a glob.
  {glob: '**/*', input: 'src/assets', output: 'assets', ignore: ['drafts', '*.md']},
  // One file, to the root of the output.
  {glob: 'favicon.ico', input: 'src'},
  // A folder outside Vite's root, and an output written with slashes it doesn't need.
  {glob: '*.woff2', input: '../shared/fonts', output: '/fonts/'},
  // A script, which the build must neither bundle nor count.
  {glob: 'widget.js', input: 'src/vendor', output: 'vendor'},
];

/** The files the patterns above copy, by output path, with the fixture file each one is. */
const copied = {
  'assets/.htaccess': 'app/src/assets/.htaccess',
  'assets/.well-known/security.txt': 'app/src/assets/.well-known/security.txt',
  'assets/callback.html': 'app/src/assets/callback.html',
  'assets/data/config.json': 'app/src/assets/data/config.json',
  'assets/logo.svg': 'app/src/assets/logo.svg',
  'favicon.ico': 'app/src/favicon.ico',
  'fonts/demo.woff2': 'shared/fonts/demo.woff2',
  'vendor/widget.js': 'app/src/vendor/widget.js',
};

/**
 * Copies the fixture and adds what git can't hold: the names the CLI never copies, and symlinks.
 * `publicLogo` adds a file in public/ at the path a pattern copies the logo to.
 */
async function fixture(label, {publicLogo = false} = {}) {
  const dir = await copyFixture('assets-app', label);
  const root = path.join(dir, 'app');
  await fs.writeFile(path.join(root, 'src/assets/.DS_Store'), 'never copied');
  await fs.writeFile(path.join(root, 'src/assets/data/Thumbs.db'), 'never copied');
  if (publicLogo) {
    // The copied logo is the one that's built and served, not this one.
    await fs.mkdir(path.join(root, 'public/assets'), {recursive: true});
    await fs.writeFile(path.join(root, 'public/assets/logo.svg'), 'from public/');
  }
  if (process.platform !== 'win32') {
    // Neither followed nor copied, as in the CLI without `followSymlinks`.
    await fs.symlink(path.join(dir, 'shared/fonts'), path.join(root, 'src/assets/linked-folder'));
    await fs.symlink(path.join(dir, 'shared/fonts/OFL.txt'), path.join(root, 'src/assets/linked-file.txt'));
  }
  return {dir, root};
}

/** Every file below `dir`, as paths with `/`, sorted. */
async function filesIn(dir) {
  const entries = await fs.readdir(dir, {recursive: true, withFileTypes: true});
  return entries
    .filter((e) => e.isFile())
    .map((e) => path.relative(dir, path.join(e.parentPath, e.name)).split(path.sep).join('/'))
    .sort();
}

/** The files of a build that Vite wrote itself: index.html, and the hashed chunks in `assets/`. */
const isBuilt = (name) => name === 'index.html' || /^assets\/[^/]+-[\w-]{8}\.(js|css)$/.test(name);

async function assertCopied(dir, outDir, message) {
  const names = (await filesIn(outDir)).filter((name) => !isBuilt(name));
  assert.deepEqual(names, Object.keys(copied).sort(), message);
  for (const [name, source] of Object.entries(copied)) {
    assert.deepEqual(await fs.readFile(path.join(outDir, name)), await fs.readFile(path.join(dir, source)), `${name} is ${source}, byte for byte`);
  }
}

test('globs match what picomatch matches with dot: true, which is the CLI\'s matcher', () => {
  // [glob, path, picomatch 4.0.7's answer]
  const cases = [
    ['**/*', 'a.txt', true],
    ['**/*', 'a/b/c.txt', true],
    // Dot files and dot folders match.
    ['**/*', '.htaccess', true],
    ['**/*', 'a/.well-known/y', true],
    ['*', '.x', true],
    ['.*', '.env', true],
    ['**/.*', 'x/.env', true],
    // `*` and `?` stay inside one path segment.
    ['*.txt', 'a.txt', true],
    ['*.txt', 'a/b.txt', false],
    ['a?c', 'abc', true],
    ['a?c', 'a/c', false],
    ['a**b', 'axxb', true],
    ['a**b', 'ax/xb', false],
    // `**` is any number of folders, none included.
    ['**', 'a/b', true],
    ['**/a', 'a', true],
    ['**/*.txt', 'a.txt', true],
    ['a/**/b', 'a/b', true],
    ['a/**/b', 'a/x/y/b', true],
    ['a/**/**/b', 'a/b', true],
    ['a/**/*', 'a', false],
    ['a/**/*', 'a/b', true],
    // A trailing `/**` also matches the folder itself, unless the segment before ends in `*`.
    ['a/**', 'a', true],
    ['a/**', 'a/b', true],
    ['a*/**', 'ab', false],
    ['a/**/**', 'a', true],
    // Braces, nested too. Braces with no comma are kept as written.
    ['{a,b}.txt', 'b.txt', true],
    ['{a,b/c}/*', 'b/c/d', true],
    ['a{b,c{d,e}}', 'ace', true],
    ['**/*.{txt,js}', 'sub/deep/c.js', true],
    ['{a}', 'a', false],
    ['{a}', '{a}', true],
    // Character classes. `^` negates, `!` doesn't.
    ['[a-c].txt', 'b.txt', true],
    ['[^a]*', 'b', true],
    ['[^a]*', 'a', false],
    ['[!a]*', 'b', false],
    ['[!a]*', 'a', true],
    // An escaped character is itself, and matching is case sensitive.
    ['\\*.txt', '*.txt', true],
    ['\\*.txt', 'a.txt', false],
    ['A.txt', 'a.txt', false],
    ['./a.txt', 'a.txt', true],
    ['*', 'a b', true],
  ];
  for (const [glob, file, expected] of cases) {
    assert.equal(new Glob(glob).matches(file.split('/')), expected, `${glob} on ${file}`);
  }
});

test('a walk skips the folders a glob cannot reach and the ones an ignore holds', () => {
  // What keeps {glob: 'favicon.ico', input: '.'} out of node_modules.
  assert.equal(new Glob('favicon.ico').reaches(['node_modules']), false);
  assert.equal(new Glob('img/*.png').reaches(['img']), true);
  assert.equal(new Glob('img/*.png').reaches(['img', 'icons']), false);
  assert.equal(new Glob('img/**/*.png').reaches(['img', 'icons']), true);
  assert.equal(new Glob('{img,fonts}/*').reaches(['fonts']), true);
  assert.equal(new Glob('{img,fonts}/*').reaches(['src']), false);
  assert.equal(new Glob('drafts/**').holds(['drafts']), true);
  assert.equal(new Glob('**/drafts/**').holds(['a', 'drafts']), true);
  assert.equal(new Glob('drafts/**').holds(['a', 'drafts']), false);
  assert.equal(new Glob('*.md').holds(['drafts']), false);
});

test('vite build copies what each pattern matches to its output', async () => {
  const {dir, root} = await fixture('build', {publicLogo: true});
  const {logger, messages} = recordingLogger();
  await build(root, {assets}, {logger});
  // Not there: drafts/notes.txt and readme.md (`ignore`), fonts/OFL.txt (the glob), .DS_Store,
  // Thumbs.db and .gitkeep (never copied), the empty folder, and the two symlinks.
  await assertCopied(dir, path.join(root, 'dist'), 'the files in dist that Vite did not build');
  // A copied script is neither bundled nor loaded by the page.
  assert.doesNotMatch(await fs.readFile(path.join(root, 'dist/index.html'), 'utf8'), /widget/);
  assert.deepEqual(messages, {warnings: [], errors: []});
});

test('with ssr, the files go to the browser build only', async () => {
  const {dir, root} = await fixture('ssr');
  await build(root, {assets, ssr: true});
  await assertCopied(dir, path.join(root, 'dist/client'), 'the files in dist/client that Vite did not build');
  const server = await filesIn(path.join(root, 'dist/server'));
  assert.ok(server.includes('main.server.js'), 'the server was built');
  assert.deepEqual(server.filter((name) => name in copied || name.startsWith('fonts/') || name.startsWith('vendor/')), [], 'nothing copied into dist/server');
});

test('with i18n, every locale folder gets the files, and a copied page is left as it is', async () => {
  const {dir, root} = await fixture('i18n', {publicLogo: true});
  const i18n = {sourceLocale: 'en-US', locales: {de: 'src/locale/messages.de.xlf'}};
  await build(root, {assets, i18n});
  for (const locale of ['en-US', 'de']) {
    await assertCopied(dir, path.join(root, 'dist', locale), `the files in dist/${locale} that Vite did not build`);
    // The app's own page is localized, which is how the test knows the i18n plugin ran.
    assert.match(await fs.readFile(path.join(root, 'dist', locale, 'index.html'), 'utf8'), new RegExp(`<html lang="${locale}">`));
  }
  assert.deepEqual((await filesIn(path.join(root, 'dist'))).filter((name) => !/^(en-US|de)\//.test(name)), [], 'nothing outside the locale folders');
});

test('a copied script counts toward no budget', async () => {
  const {root} = await fixture('budgets');
  await build(root, {});
  const scripts = (await filesIn(path.join(root, 'dist'))).filter((name) => name.endsWith('.js'));
  let size = 0;
  for (const name of scripts) {
    size += (await fs.stat(path.join(root, 'dist', name))).size;
  }
  const widget = (await fs.stat(path.join(root, 'src/vendor/widget.js'))).size;
  assert.ok(widget > 6000, 'the copied script is bigger than the room the budget leaves');

  // Room for the app's scripts and 6 kB more: a build that counted the 12.9 kB widget.js fails.
  const {logger, messages} = recordingLogger();
  await build(root, {assets, budgets: [{type: 'allScript', maximumError: String(size + 6000)}]}, {logger});
  assert.deepEqual(messages, {warnings: [], errors: []});
  assert.equal((await fs.stat(path.join(root, 'dist/vendor/widget.js'))).size, widget, 'and it was copied');
});

test('the later pattern wins an output path, and a file the build writes is never replaced', async () => {
  const {dir, root} = await fixture('collisions');
  await fs.writeFile(path.join(dir, 'shared/logo.svg'), '<svg xmlns="http://www.w3.org/2000/svg" />');
  await fs.writeFile(path.join(dir, 'shared/index.html'), '<p>not the app</p>');
  const {logger, messages} = recordingLogger();
  await build(
    root,
    {
      assets: [
        {glob: 'logo.svg', input: '../shared', output: 'assets'},
        {glob: 'logo.svg', input: 'src/assets', output: 'assets'},
        {glob: 'index.html', input: '../shared'},
      ],
    },
    {logger},
  );
  assert.deepEqual(await fs.readFile(path.join(root, 'dist/assets/logo.svg')), await fs.readFile(path.join(root, 'src/assets/logo.svg')), 'the second pattern\'s logo');
  assert.match(await fs.readFile(path.join(root, 'dist/index.html'), 'utf8'), /<app-root>/, 'the app\'s index.html');
  assert.equal(messages.warnings.length, 1, messages.warnings.join('\n'));
  assert.match(messages.warnings[0], /assets: \.\.[\\/]shared[\\/]index\.html is not copied to index\.html, which the build writes itself/);
});

test('an input that is not a folder copies nothing and says so, as a warning', async () => {
  const {root} = await fixture('missing');
  const {logger, messages} = recordingLogger();
  // The mistake a migration makes: a path left relative to the workspace, not to Vite's root.
  await build(root, {assets: [{glob: '**/*', input: 'app/src/assets', output: 'assets'}]}, {logger});
  assert.deepEqual((await filesIn(path.join(root, 'dist'))).filter((name) => !isBuilt(name)), []);
  assert.equal(messages.warnings.length, 1, messages.warnings.join('\n'));
  assert.match(messages.warnings[0], /assets: input "app\/src\/assets" is not a folder \(.*app[\\/]app[\\/]src[\\/]assets\), so nothing is copied from it/);
  assert.deepEqual(messages.errors, []);
});

/**
 * A request with the path exactly as written: `fetch` would resolve `..` before sending it. It
 * accepts no HTML, as a request for an image or a font doesn't, so Vite answers 404 for a file
 * that isn't there and not the app's index.html.
 */
function request(port, requestPath, {method = 'GET', headers = {}} = {}) {
  return new Promise((resolve, reject) => {
    const options = {host: '127.0.0.1', port, path: requestPath, method, headers: {accept: 'application/octet-stream', ...headers}, agent: false};
    const req = http.request(options, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => resolve({status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks)}));
    });
    req.on('error', reject);
    req.end();
  });
}

test('the dev server answers the same URLs from the files where they are', async () => {
  const {dir, root} = await fixture('dev', {publicLogo: true});
  const server = await createServer({
    root,
    base: '/app/',
    cacheDir: path.join(root, '.vite'),
    configFile: false,
    logLevel: 'silent',
    server: {middlewareMode: true, ws: false, headers: {'x-from-config': 'yes'}},
    plugins: ngp({toolchain, assets, typeCheck: false}),
  });
  const host = http.createServer(server.middlewares);
  try {
    await new Promise((resolve) => host.listen(0, '127.0.0.1', resolve));
    const {port} = host.address();
    const get = (requestPath, options) => request(port, requestPath, options);

    const types = {
      'assets/.htaccess': 'application/octet-stream',
      'assets/.well-known/security.txt': 'text/plain; charset=utf-8',
      'assets/callback.html': 'text/html; charset=utf-8',
      'assets/data/config.json': 'application/json; charset=utf-8',
      'assets/logo.svg': 'image/svg+xml',
      'favicon.ico': 'image/x-icon',
      'fonts/demo.woff2': 'font/woff2',
      'vendor/widget.js': 'text/javascript; charset=utf-8',
    };
    assert.deepEqual(Object.keys(types), Object.keys(copied), 'every file a build copies is asked for');
    for (const [name, source] of Object.entries(copied)) {
      const response = await get(`/app/${name}`);
      const file = await fs.readFile(path.join(dir, source));
      assert.equal(response.status, 200, name);
      // As on disk: Vite would have rewritten the script as a module and the page as the app's.
      assert.deepEqual(response.body, file, name);
      assert.equal(response.headers['content-type'], types[name], name);
      assert.equal(response.headers['content-length'], String(file.length), name);
      assert.equal(response.headers['cache-control'], 'no-cache', name);
      assert.equal(response.headers['x-from-config'], 'yes', `${name}: server.headers`);
    }

    const head = await get('/app/assets/logo.svg', {method: 'HEAD'});
    assert.equal(head.status, 200);
    assert.equal(head.headers['content-type'], 'image/svg+xml');
    assert.equal(head.body.length, 0);
    // A query is not part of the file's name, and an encoded character is the character.
    assert.equal((await get('/app/assets/logo.svg?v=2')).status, 200);
    assert.equal((await get('/app/assets/%6cogo.svg')).status, 200);
    // One range of bytes, which a <video> asks for.
    const font = await fs.readFile(path.join(dir, 'shared/fonts/demo.woff2'));
    const part = await get('/app/fonts/demo.woff2', {headers: {range: 'bytes=4-7'}});
    assert.equal(part.status, 206);
    assert.equal(part.headers['content-range'], `bytes 4-7/${font.length}`);
    assert.deepEqual(part.body, font.subarray(4, 8));
    assert.equal((await get('/app/fonts/demo.woff2', {headers: {range: 'bytes=99-'}})).status, 416);

    // A file added while the server runs needs no restart.
    assert.equal((await get('/app/assets/added.txt')).status, 404);
    await fs.writeFile(path.join(root, 'src/assets/added.txt'), 'added');
    assert.equal(String((await get('/app/assets/added.txt')).body), 'added');

    // Everything a build leaves out falls through to Vite, which has no such file.
    const notServed = [
      '/app/assets/readme.md', // ignore: a glob
      '/app/assets/drafts/notes.txt', // ignore: a folder
      '/app/fonts/OFL.txt', // not matched by *.woff2
      '/app/assets/.DS_Store', // never copied
      '/app/assets/data/Thumbs.db',
      '/app/assets/empty/.gitkeep',
      '/app/assets/data', // a folder
      '/app/assets/missing.png',
      '/fonts/demo.woff2', // not under base
      '/app/assets/LOGO.svg', // spelled otherwise than on disk, which a case-insensitive disk would find
      // Out of `input`: src/main.ts is next to src/assets, and **/* would match it.
      '/app/assets/../main.ts',
      '/app/assets/%2e%2e/main.ts',
      '/app/assets/..%2Fmain.ts',
      '/app/assets/data/../../main.ts',
      ...(process.platform === 'win32' ? [] : ['/app/assets/linked-file.txt', '/app/assets/linked-folder/demo.woff2']),
    ];
    for (const requestPath of notServed) {
      const response = await get(requestPath);
      assert.equal(response.status, 404, `${requestPath}: ${response.status} ${String(response.body).slice(0, 80)}`);
    }
    // Another method is not the middleware's to answer.
    assert.equal((await get('/app/favicon.ico', {method: 'POST'})).status, 404);
  } finally {
    await new Promise((resolve) => {
      host.close(resolve);
      host.closeAllConnections();
    });
    await server.close();
  }
});

test('a request is matched to a file by its decoded path, inside input only', async () => {
  const {root} = await fixture('requests');
  const input = path.join(root, 'src/assets');
  const patterns = [{written: 'src/assets', input, output: 'assets', glob: new Glob('**/*'), ignore: []}];
  const file = (url, base = '/') => assetForRequest(url, base, patterns)?.file ?? null;
  const logo = await fs.realpath(path.join(input, 'logo.svg'));
  assert.equal(file('/assets/logo.svg'), logo);
  assert.equal(file('/assets/logo.svg?v=2#top'), logo);
  assert.equal(file('/base/assets/logo.svg', '/base/'), logo);
  assert.equal(file('/assets/logo.svg', '/base/'), null);
  // Another folder with a name as long as the base's.
  assert.equal(file('/abcd/assets/logo.svg', '/base/'), null);
  // Two patterns with a file for one URL: the later one's, as in a build.
  const other = path.join(root, '../shared');
  await fs.writeFile(path.join(other, 'logo.svg'), '<svg xmlns="http://www.w3.org/2000/svg" />');
  const later = {written: '../shared', input: other, output: 'assets', glob: new Glob('logo.svg'), ignore: []};
  assert.equal(assetForRequest('/assets/logo.svg', '/', [...patterns, later])?.file, await fs.realpath(path.join(other, 'logo.svg')));
  assert.equal(assetForRequest('/assets/logo.svg', '/', [later, ...patterns])?.file, logo);
  // A module import is Vite's to transform.
  assert.equal(file('/assets/logo.svg?import'), null);
  assert.equal(file('/assets/logo.svg?v=2&import&url'), null);
  // src/main.ts exists, and the glob alone would let it through.
  assert.ok(await fs.stat(path.join(input, '../main.ts')));
  for (const url of ['/assets/../main.ts', '/assets/%2e%2e/main.ts', '/assets/..%2fmain.ts', '/assets/data/../../main.ts', '/assets//logo.svg', '/assets/./logo.svg', '/assets/%00', '/assets/%E0%A4%A']) {
    assert.equal(file(url), null, url);
  }
});

test('content types cover what a web app copies', () => {
  assert.equal(contentType('/a/app.webmanifest'), 'application/manifest+json; charset=utf-8');
  assert.equal(contentType('/a/clip.MP4'), 'video/mp4');
  assert.equal(contentType('/a/module.wasm'), 'application/wasm');
  assert.equal(contentType('/a/photo.avif'), 'image/avif');
  assert.equal(contentType('/a/LICENSE'), 'application/octet-stream');
  assert.equal(contentType('/a/archive.zip'), 'application/octet-stream');
});

test('an entry the plugin cannot read is an error that says how to write it', () => {
  const error = (entry) => {
    try {
      ngp({toolchain, assets: [{glob: '**/*', input: 'public'}, entry]});
    } catch (e) {
      return e.message;
    }
    return 'no error';
  };
  // angular.json's string form, pasted in.
  assert.match(
    error('src/assets'),
    /^\[vite-plugin-ngp\] assets\[1\] must be an object, not "src\/assets"\. Write a folder as \{glob: '\*\*\/\*', input: 'src\/assets', output: 'assets'\} and a file as \{glob: 'favicon\.ico', input: 'src'\}\nSee https:.*#invalid-option$/,
  );
  assert.match(error({input: 'src/assets'}), /assets\[1\]\.glob must be a string, not undefined/);
  assert.match(error({glob: '**/*'}), /assets\[1\]\.input must be a string, not undefined/);
  assert.match(error({glob: '**/*', input: 'src/assets', output: '../elsewhere'}), /assets\[1\]\.output must be a folder inside the build's output, not "\.\.\/elsewhere"/);
  assert.match(error({glob: '**/*', input: 'src/assets', ignore: '*.md'}), /assets\[1\]\.ignore must be an array of globs, not "\*\.md"/);
  assert.match(error({glob: '!(*.md)', input: 'src/assets'}), /assets\[1\]\.glob must be made of \*\*, \*, \?, \[abc\] and \{a,b\}, not "!\(\*\.md\)"\. Leave files out with ignore/);
  assert.match(error({glob: '../shared/*', input: 'src/assets'}), /assets\[1\]\.glob must stay inside input/);
  assert.match(error({glob: '**/*', input: 'src/assets', followSymlinks: true}), /assets\[1\]\.followSymlinks must be left out/);
  assert.throws(() => ngp({toolchain, assets: 'src/assets'}), /assets must be an array/);
  // What angular.json's schema allows and the plugin takes.
  assert.equal(error({glob: '**/*', input: 'src/assets', output: '/assets/', ignore: ['*.md'], followSymlinks: false}), 'no error');
});

test('under Vitest the option adds nothing', () => {
  const names = () => ngp({toolchain, assets}).map((plugin) => plugin.name);
  assert.ok(names().includes('vite-plugin-ngp:assets'));
  const before = process.env.VITEST;
  process.env.VITEST = 'true';
  try {
    assert.ok(!names().includes('vite-plugin-ngp:assets'));
  } finally {
    if (before === undefined) {
      delete process.env.VITEST;
    } else {
      process.env.VITEST = before;
    }
  }
});

test('a library build copies none of them: its assets are the ones ng-package.json lists', async () => {
  const root = await copyFixture('library', 'assets-option');
  const {logger, messages} = recordingLogger();
  await build(root, {library: true, assets: [{glob: 'README.md', input: '.', output: 'copied'}]}, {logger});
  // Rolldown says so itself when plugins take most of the time, as they do on a slow machine.
  messages.warnings = messages.warnings.filter((message) => !message.includes('PLUGIN_TIMINGS'));
  assert.deepEqual(messages, {warnings: [], errors: []});
  // What ng-package.json's `assets` names is there, and what the option names isn't.
  await fs.access(path.join(root, 'dist/assets/note.txt'));
  await assert.rejects(fs.access(path.join(root, 'dist/copied/README.md')));
});
