// i18n: build-time translation, extraction, and the playground's German build (docs/i18n in
// design.md). Run `pnpm build` first; the last two tests need an ngp toolchain build.

import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {ɵmakeParsedTranslation as makeParsedTranslation} from '@angular/localize';
import {build, createBuilder} from 'vite';
import {extractMessages} from '../dist/extract.js';
import {i18nPlugin, localizeHtml, negotiateLocale, parseTranslationFile, previewMiddleware, readTranslationFile, scanChunk, translateChunk} from '../dist/i18n.js';
import {OutputCache} from '../dist/output-cache.js';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const playground = path.join(repo, 'playground');
// Its own cache, for the reason styles.test.mjs gives.
const cacheDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '.tmp/i18n-cache');
process.env.NGP_TOOLCHAIN ??= path.join(repo, 'toolchain/out');

test('translateChunk translates messages, inlines the locale, and adds locale data', async () => {
  const code = [
    // Non-ASCII before the messages: the parser's offsets must be UTF-16, like JS strings.
    'const ɵüber = "Grüße";',
    // Minified: no semicolon, and the placeholder as a template literal.
    '(globalThis.$localize ??= {}).locale = `___NG_LOCALE_INSERT___`',
    'export const greeting = (name) => $localize`:@@greeting:Hello ${name}:name:!`;',
    'export const missing = $localize`:@@missing:Not translated`;',
    'export const locale = typeof $localize !== "undefined" && $localize.locale;',
  ].join('\n');
  const result = await translateChunk(code, 'chunk.js', {code: 'de'}, {
    translations: {greeting: makeParsedTranslation(['Hallo ', '!'], ['name'])},
    missingTranslation: 'warning',
    localeData: 'globalThis.registered = "de";',
  });
  assert.match(result.code, /`Hallo \$\{name\}!`/);
  assert.match(result.code, /"Not translated"/);
  assert.match(result.code, /\.locale = "de"\s*;globalThis\.registered = "de";/);
  assert.match(result.code, /export const locale = "de";/);
  assert.doesNotMatch(result.code, /\$localize`/);
  assert.deepEqual(
    result.diagnostics.map((d) => d.type),
    ['warning'],
  );
});

test('translateChunk translates what a message has in its substitutions', async () => {
  const code = [
    'const a = $localize`:@@outer:<${$localize`:@@inner:in ${$localize.locale}:at:`}:x:|${[$localize`:@@other:other`, $localize.locale].join()}:y:>`;',
    'globalThis.$localize.locale = "___NG_LOCALE_INSERT___";',
    'const b = $localize`:@@other:other`;',
  ].join('\n');
  const options = {
    translations: {
      // The translation swaps the two substitutions.
      outer: makeParsedTranslation(['[', '|', ']'], ['y', 'x']),
      inner: makeParsedTranslation(['innen ', ''], ['at']),
      other: makeParsedTranslation(['anders']),
    },
    missingTranslation: 'error',
    localeData: 'data();',
  };
  const expected = [
    'const a = `[${["anders", "de"].join()}|${`innen ${"de"}`}]`;',
    'globalThis.$localize.locale = "de";',
    ';data();',
    ';',
    'const b = "anders";',
  ].join('\n');
  const result = await translateChunk(code, 'chunk.js', {code: 'de'}, options);
  assert.equal(result.code, expected);
  assert.deepEqual(result.diagnostics, []);
  assert.deepEqual(JSON.parse(result.map.toString()).sourcesContent, [code]);
  // The output cache keeps a scan as JSON, and every locale reads the same one.
  const scanned = JSON.stringify(await scanChunk(code));
  const scan = () => JSON.parse(scanned);
  assert.equal((await translateChunk(code, 'chunk.js', {code: 'de'}, {...options, scan})).code, expected);
  const source = await translateChunk(code, 'chunk.js', {code: 'en'}, {translations: {}, missingTranslation: 'ignore', localeData: '', scan});
  assert.equal(source.code, ['const a = `<${`in ${"en"}`}|${["other", "en"].join()}>`;', 'globalThis.$localize.locale = "en";', 'const b = "other";'].join('\n'));
});

test('translateChunk generates a source map only when there is one to combine it with', async () => {
  const code = 'export const locale = $localize.locale;';
  const options = {translations: {}, missingTranslation: 'ignore', localeData: ''};
  const withMap = await translateChunk(code, 'chunk.js', {code: 'de'}, options);
  const without = await translateChunk(code, 'chunk.js', {code: 'de'}, {...options, sourceMap: false});
  assert.ok(withMap.map);
  assert.equal(without.map, null);
  assert.equal(without.code, withMap.code);
});

test('parseTranslationFile reports a unit it cannot read and keeps the rest, as ng build does', async () => {
  // Ghostfolio's Catalan file has a target with `${emergencyFund}` in it, which the parser reads
  // as the start of an ICU expression. The CLI logs the error and builds; so does the plugin.
  const xlf = `<?xml version="1.0" encoding="UTF-8" ?>
<xliff version="1.2" xmlns="urn:oasis:names:tc:xliff:document:1.2">
  <file source-language="en" target-language="ca" datatype="plaintext" original="ng2.template">
    <body>
      <trans-unit id="good" datatype="html"><source>Hello</source><target>Hola</target></trans-unit>
      <trans-unit id="bad" datatype="html"><source>Fund</source><target>Fons de \${emergencyFund}</target></trans-unit>
    </body>
  </file>
</xliff>`;
  const {translations, messages} = await parseTranslationFile('/app/src/locales/messages.ca.xlf', xlf);
  assert.equal(translations.good.messageParts.join(''), 'Hola');
  // The parser keeps what it read of the unit up to the `{`, as it does for the CLI.
  assert.equal(translations.bad.messageParts.join(''), 'Fons de $');
  const errors = messages.filter((m) => m.type === 'error');
  assert.ok(errors.length >= 1, 'expected the unreadable unit to be reported');
  assert.match(errors[0].message, /messages\.ca\.xlf: /);
});

test('parseTranslationFile parses a file once, whatever its format', async (t) => {
  const tools = await import('@angular/localize/tools');
  const files = {
    'messages.de.xlf': ['Xliff1TranslationParser', '<?xml version="1.0"?>\n<xliff version="1.2" xmlns="urn:oasis:names:tc:xliff:document:1.2"><file source-language="en" target-language="de" datatype="plaintext" original="x"><body><trans-unit id="hi" datatype="html"><source>Hello</source><target>Hallo</target></trans-unit></body></file></xliff>'],
    'messages2.de.xlf': ['Xliff2TranslationParser', '<xliff version="2.0" xmlns="urn:oasis:names:tc:xliff:document:2.0" srcLang="en" trgLang="de"><file id="x"><unit id="hi"><segment><source>Hello</source><target>Hallo</target></segment></unit></file></xliff>'],
    'messages.de.json': ['SimpleJsonTranslationParser', '{"locale": "de", "translations": {"hi": "Hallo"}}'],
    'messages.de.arb': ['ArbTranslationParser', '{"@@locale": "de", "hi": "Hallo"}'],
    'messages.de.xtb': ['XtbTranslationParser', '<translationbundle lang="de"><translation id="hi">Hallo</translation></translationbundle>'],
  };
  // The XML parsers read the whole file to say whether it's theirs. The others look at its name or
  // for a key first, so being asked costs nothing.
  const read = [];
  for (const name of ['Xliff1TranslationParser', 'Xliff2TranslationParser']) {
    const {analyze} = tools[name].prototype;
    t.mock.method(tools[name].prototype, 'analyze', function (...args) {
      read.push(name);
      return analyze.apply(this, args);
    });
  }
  for (const [name, [parser, contents]] of Object.entries(files)) {
    read.length = 0;
    const {translations, messages} = await parseTranslationFile(`/app/${name}`, contents);
    assert.deepEqual(messages, [], name);
    assert.equal(translations.hi.messageParts.join(''), 'Hallo', name);
    assert.deepEqual(read, parser.startsWith('Xliff') ? [parser] : [], name);
  }
});

test('localizeHtml sets lang and base href', () => {
  assert.equal(
    localizeHtml('<html lang="en">\n  <head>\n    <title>x</title>', 'de', '/de/'),
    '<html lang="de">\n  <head>\n    <base href="/de/">\n    <title>x</title>',
  );
  assert.equal(localizeHtml('<html><head><base href="/"></head>', 'fr', '/app/fr/'), '<html lang="fr"><head><base href="/app/fr/"></head>');
});

test('negotiateLocale picks the first built locale the browser accepts', () => {
  const locales = [{code: 'en-US'}, {code: 'de'}];
  assert.equal(negotiateLocale('de-CH,de;q=0.9,en;q=0.8', locales)?.code, 'de');
  assert.equal(negotiateLocale('fr;q=0.9,en-GB;q=0.8', locales)?.code, 'en-US');
  assert.equal(negotiateLocale('fr', locales), undefined);
});

test('ngp-extract-i18n prints usage, not a stack trace, for a flag it does not know', () => {
  const bin = path.join(repo, 'packages/vite-plugin-ngp/bin/ngp-extract-i18n.js');
  const run = (...args) => spawnSync(process.execPath, [bin, ...args], {encoding: 'utf8'});

  for (const args of [['--out', 'foo.xlf'], ['--root']]) {
    const bad = run(...args);
    assert.equal(bad.status, 1, `${args.join(' ')}: ${bad.stderr}`);
    assert.doesNotMatch(bad.stderr, /^ {4}at /m);
    assert.match(bad.stderr, /Usage: ngp-extract-i18n \[options\]/);
  }

  const duplicates = run('--duplicates', 'nope');
  assert.equal(duplicates.status, 1);
  assert.match(duplicates.stderr, /unknown --duplicates 'nope'\. Use one of error, warning, ignore\./);

  const help = run('--help');
  assert.equal(help.status, 0);
  assert.match(help.stdout, /Usage: ngp-extract-i18n \[options\]/);
});

test('vite build --watch builds again for a translation file, and reports what is missing each time', async () => {
  // On macOS the temp folder is behind a link, and the watcher reports the real path.
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'vite-plugin-ngp-i18n-')));
  const main = (text) => fs.writeFile(path.join(root, 'main.ts'), `console.log("${text}", $localize\`:@@hi:Hello\`);`);
  const translate = (translations) => fs.writeFile(path.join(root, 'de.json'), JSON.stringify({locale: 'de', translations}));
  await fs.writeFile(path.join(root, 'index.html'), '<html><head></head><body><script type="module" src="/main.ts"></script></body></html>');
  await main('one');
  await translate({hi: 'Hallo'});
  const plugins = [i18nPlugin({locales: {de: 'de.json'}, missingTranslation: 'error'}, () => [path.join(root, 'main.ts')])];
  const watcher = await build({root, configFile: false, logLevel: 'silent', build: {watch: {}}, plugins});
  const built = [];
  let heard = () => {};
  watcher.on('event', ({code, error}) => {
    if (code === 'END' || code === 'ERROR') {
      built.push(error ?? null);
      heard();
    }
  });
  const next = async () => {
    for (const late = Date.now() + 10_000; built.length === 0 && Date.now() < late; ) {
      await Promise.race([new Promise((resolve) => (heard = resolve)), new Promise((resolve) => setTimeout(resolve, 200))]);
    }
    assert.ok(built.length > 0, 'no build');
    // A failed one says that it ended too.
    await new Promise((resolve) => setTimeout(resolve, 300));
    return built.splice(0)[0];
  };
  const german = async () => {
    const assets = path.join(root, 'dist/de/assets');
    return (await Promise.all((await fs.readdir(assets)).filter((name) => name.endsWith('.js')).map((name) => fs.readFile(path.join(assets, name), 'utf8')))).join('\n');
  };
  try {
    assert.equal(await next(), null);
    assert.match(await german(), /Hallo/);
    await translate({hi: 'Moin'});
    assert.equal(await next(), null);
    assert.match(await german(), /Moin/);
    await translate({});
    assert.match(String((await next())?.message), /hi/);
    await main('two');
    assert.match(String((await next())?.message), /hi/, 'and again');
  } finally {
    await watcher.close();
    await fs.rm(root, {recursive: true});
  }
});

test('translation files over a megabyte are parsed on a thread, with the same output and messages', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'vite-plugin-ngp-i18n-'));
  await fs.writeFile(path.join(root, 'index.html'), '<html><head></head><body><script type="module" src="/main.ts"></script></body></html>');
  await fs.writeFile(path.join(root, 'main.ts'), 'console.log($localize`:@@hi:Hello`, $localize`:@@who:Hi ${name}:name:!`);');
  const unit = (id, target) => `<trans-unit id="${id}" datatype="html"><source>x</source><target>${target}</target></trans-unit>`;
  const xliff = (extra) =>
    `<xliff version="1.2"><file source-language="en-US" target-language="de" original="x"><body>${unit('hi', 'Hallo')}${unit('who', 'Hallo <x id="name"/>!')}${unit('bad', 'a ${b}')}${extra}</body></file></xliff>`;
  const localized = async (locales) => {
    const logged = [];
    const log = (message) => logged.push(message);
    const logger = {info() {}, warn: log, warnOnce: log, error: log, clearScreen() {}, hasErrorLogged: () => false, hasWarned: false};
    const {output} = await build({root, configFile: false, customLogger: logger, build: {write: false}, plugins: [i18nPlugin({locales}, () => [path.join(root, 'main.ts')])]});
    return {logged, output: output.map((f) => [f.fileName, String(f.source)])};
  };
  await fs.writeFile(path.join(root, 'messages.de.xlf'), xliff(''));
  const small = await localized({de: 'messages.de.xlf'});
  assert.match(small.output.map(([, source]) => source).join('\n'), /Hallo/);
  assert.ok(small.logged.some((message) => message.includes('messages.de.xlf')), 'the unit it cannot read is reported');

  await fs.writeFile(path.join(root, 'messages.de.xlf'), xliff(Array.from({length: 12_000}, (_, i) => unit(`unused-${i}`, 'Etwas, das die App nicht benutzt')).join('')));
  const large = await localized({de: 'messages.de.xlf'});
  const names = (result) => result.output.map(([name]) => name.replace(/-[\w-]{8}\./, '.'));
  const sources = (result) => result.output.map(([, source]) => source.replace(/-[\w-]{8}\.js/g, '.js'));
  assert.deepEqual(names(large), names(small));
  assert.deepEqual(sources(large), sources(small));
  assert.equal(large.logged.filter((m) => m.includes('messages.de.xlf')).length, small.logged.filter((m) => m.includes('messages.de.xlf')).length);

  // What goes wrong on the thread fails the build as it does without one.
  await fs.writeFile(path.join(root, 'messages.de.xlf'), `not a translation file ${' '.repeat(1_000_000)}`);
  await assert.rejects(localized({de: 'messages.de.xlf'}), /messages\.de\.xlf is not a translation file/);
  await fs.rm(root, {recursive: true});
});

test('a translation that is saved while the build runs is in the chunk its name is for', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'vite-plugin-ngp-i18n-'));
  await fs.writeFile(path.join(root, 'index.html'), '<html><head></head><body><script type="module" src="/main.ts"></script></body></html>');
  await fs.writeFile(path.join(root, 'main.ts'), 'console.log($localize`:@@hi:Hello`);');
  const translation = (text) => fs.writeFile(path.join(root, 'messages.de.json'), JSON.stringify({locale: 'de', translations: {hi: text, unused: 'x'.repeat(1_100_000)}}));
  const built = async (plugin) => {
    const {output} = await build({root, configFile: false, logLevel: 'silent', build: {write: false}, plugins: [i18nPlugin({locales: {de: 'messages.de.json'}}, () => [path.join(root, 'main.ts')]), plugin]});
    return new Map(output.filter(({fileName}) => fileName.endsWith('.js')).map((file) => [file.fileName, String(file.source ?? file.code)]));
  };
  await translation('Alt');
  const during = await built({
    name: 'saves',
    async renderStart() {
      // The thread has parsed it by then.
      await new Promise((resolve) => setTimeout(resolve, 500));
      await translation('Neu');
    },
  });
  const after = await built();
  assert.match([...during.values()].join(), /Neu/);
  assert.deepEqual(during, after);
  await fs.rm(root, {recursive: true});
});

test('a build with a plugin that has built before reads the translations again', async () => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'vite-plugin-ngp-i18n-')));
  await fs.writeFile(path.join(root, 'index.html'), '<html><head></head><body><script type="module" src="/main.ts"></script></body></html>');
  await fs.writeFile(path.join(root, 'main.ts'), 'console.log($localize`:@@hi:Hello`);');
  const common = path.join(root, 'node_modules/@angular/common');
  await fs.mkdir(common, {recursive: true});
  await fs.writeFile(path.join(common, 'package.json'), JSON.stringify({name: '@angular/common', exports: {'./locales/global/de': './de.js'}}));
  const file = path.join(root, 'de.json');
  const translation = (text, unused) => fs.writeFile(file, JSON.stringify({locale: 'de', translations: {hi: text, unused}}));
  const config = () => ({root, configFile: false, logLevel: 'silent', build: {write: false}, plugins: [i18nPlugin({locales: {de: 'de.json'}}, () => [`${root.replaceAll('\\', '/')}/main.ts`])]});
  const files = ({output}) => new Map(output.filter(({fileName}) => fileName.endsWith('.js')).map((file) => [file.fileName, String(file.source ?? file.code)]));
  // Also of a size that's parsed on a thread.
  for (const unused of ['', 'x'.repeat(1_100_000)]) {
    await translation('Alt', unused);
    await fs.writeFile(path.join(common, 'de.js'), 'globalThis.dates = "old";');
    const shared = config();
    assert.match([...files(await build(shared)).values()].join(), /Alt/);
    await translation('Neu', unused);
    await fs.writeFile(path.join(common, 'de.js'), 'globalThis.dates = "new";');
    const fresh = files(await build(config()));
    assert.match([...fresh.values()].join(), /dates = "new"/);
    assert.match([...fresh.values()].join(), /Neu/);
    assert.deepEqual(files(await build(shared)), fresh);
    // And with a builder that builds twice.
    const builder = await createBuilder(shared);
    await builder.build(builder.environments.client);
    await translation('Andere', unused);
    assert.match([...files(await builder.build(builder.environments.client)).values()].join(), /Andere/);
    await fs.rm(file);
    await assert.rejects(build(shared), /de\.json/);
  }
  await fs.rm(root, {recursive: true});
});

test('a chunk has another name when a locale takes its files in another order, or another locale has them', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'vite-plugin-ngp-i18n-'));
  await fs.writeFile(path.join(root, 'index.html'), '<html><head></head><body><script type="module" src="/main.ts"></script></body></html>');
  await fs.writeFile(path.join(root, 'main.ts'), 'console.log($localize`:@@hi:Hello`);');
  await fs.writeFile(path.join(root, 'de.json'), JSON.stringify({locale: 'de', translations: {hi: 'Hallo'}}));
  await fs.writeFile(path.join(root, 'at.json'), JSON.stringify({locale: 'de-AT', translations: {hi: 'Servus'}}));
  const name = async (locales) => {
    const {output} = await build({root, configFile: false, logLevel: 'silent', build: {write: false}, plugins: [i18nPlugin({locales}, () => [path.join(root, 'main.ts')])]});
    return output.find(({fileName}) => /^de-AT\/.*\.js$/.test(fileName)).fileName;
  };
  const names = [
    await name({de: 'de.json', 'de-AT': ['de.json', 'at.json']}),
    await name({de: 'de.json', 'de-AT': ['at.json', 'de.json']}),
    await name({de: 'at.json', 'de-AT': 'de.json'}),
    await name({de: 'de.json', 'de-AT': 'at.json'}),
  ];
  assert.equal(new Set(names).size, names.length, names.join());
  await fs.rm(root, {recursive: true});
});

test('a chunk has another name when another locale is in it', async () => {
  const root = await fs.mkdtemp(path.join(import.meta.dirname, '.tmp/i18n-'));
  await fs.writeFile(path.join(root, 'index.html'), '<html><head></head><body><script type="module" src="/main.ts"></script></body></html>');
  await fs.writeFile(path.join(root, 'main.ts'), 'console.log($localize.locale);');
  const names = new Set();
  for (const code of ['en-US', 'de', 'fr']) {
    const plugins = [i18nPlugin({sourceLocale: {code, subPath: ''}}, () => [path.join(root, 'main.ts')])];
    const {output} = await build({root, configFile: false, logLevel: 'silent', build: {write: false}, plugins});
    const {fileName, source} = output.find(({fileName}) => fileName.endsWith('.js'));
    assert.match(String(source), new RegExp(`["'\`]${code}["'\`]`));
    names.add(fileName);
  }
  assert.equal(names.size, 3, [...names].join());
  await fs.rm(root, {recursive: true});
});

test('vite preview finds the locale of a page, also one at the root or several folders down', async () => {
  const outDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vite-plugin-ngp-i18n-'));
  await fs.mkdir(path.join(outDir, 'de/assets'), {recursive: true});
  await fs.writeFile(path.join(outDir, 'de/plain.html'), '');
  const ask = (subPaths, url, {base = '/', language = ''} = {}) => {
    const locales = Object.entries(subPaths).map(([code, subPath]) => ({code, subPath, files: []}));
    const req = {url, method: 'GET', headers: {accept: 'text/html', 'accept-language': language}};
    let location;
    previewMiddleware(locales, 'en', outDir, base)(req, {setHeader: (_, value) => (location = value), end() {}}, () => {});
    return location ? `to ${location}` : req.url;
  };
  const folders = {en: 'en', de: 'de'};
  assert.equal(ask(folders, '/', {language: 'de'}), 'to /de/');
  assert.equal(ask(folders, '/de/users/1?a=b'), '/de/index.html');
  assert.equal(ask(folders, '/de'), '/de/index.html');
  assert.equal(ask(folders, '/de/plain.html'), '/de/plain.html');
  assert.equal(ask(folders, '/denmark'), '/denmark');
  assert.equal(ask(folders, '/app/', {base: '/app/', language: 'de'}), 'to /app/de/');
  const root = {en: '', de: 'de', 'de-AT': 'de/at'};
  assert.equal(ask(root, '/', {language: 'de'}), '/index.html', 'it has a page of its own');
  assert.equal(ask(root, '/users/1'), '/index.html');
  assert.equal(ask(root, '/app/users/1', {base: '/app/'}), '/index.html');
  assert.equal(ask(root, '/de/users/1'), '/de/index.html');
  assert.equal(ask(root, '/de/at/users/1'), '/de/at/index.html');
  await fs.rm(outDir, {recursive: true});
});

test('a translation file is parsed again only once it has changed', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'vite-plugin-ngp-i18n-'));
  const file = path.join(root, 'messages.de.xlf');
  const xliff = (target) =>
    `<xliff version="1.2"><file source-language="en-US" target-language="de" original="x"><body><trans-unit id="who" datatype="html"><source>x</source><target>${target}</target></trans-unit><trans-unit id="bad" datatype="html"><source>x</source><target>a ${'${b}'}</target></trans-unit></body></file></xliff>`;
  await fs.writeFile(file, xliff('Hallo <x id="name"/>!'));
  const cache = new OutputCache(path.join(root, 'cache'), 'scope');
  const parsed = await readTranslationFile(file, null);
  assert.ok(parsed.messages.length > 0, 'the unit it cannot read is reported');
  const read = async () => {
    const {hits} = cache;
    // As it is after the trip from the thread that parses it, which leaves `raw` behind too.
    assert.deepEqual(structuredClone(await readTranslationFile(file, cache)), structuredClone(parsed));
    return cache.hits - hits;
  };
  assert.equal(await read(), 0);
  assert.equal(await read(), 1);
  await fs.writeFile(file, xliff('Tag <x id="name"/>!'));
  assert.deepEqual((await readTranslationFile(file, cache)).translations.who.messageParts, ['Tag ', '!']);
  // What isn't a translation file fails every time.
  await fs.writeFile(file, 'something else');
  for (let i = 0; i < 2; i++) {
    await assert.rejects(readTranslationFile(file, cache), /is not a translation file/);
  }
  await fs.rm(root, {recursive: true});
});

test('a build looks for messages only in the chunks that changed', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'vite-plugin-ngp-i18n-'));
  await fs.writeFile(path.join(root, 'index.html'), '<html><head></head><body><script type="module" src="/main.ts"></script></body></html>');
  await fs.writeFile(path.join(root, 'main.ts'), 'console.log($localize`:@@hi:Hello`); import("./lazy.ts");');
  const lazy = (text) => fs.writeFile(path.join(root, 'lazy.ts'), `console.log("${text}", $localize\`:@@who:Hi\`);`);
  await lazy('one');
  await fs.writeFile(
    path.join(root, 'messages.de.xlf'),
    '<xliff version="1.2"><file source-language="en-US" target-language="de" original="x"><body><trans-unit id="hi" datatype="html"><source>x</source><target>Hallo</target></trans-unit><trans-unit id="who" datatype="html"><source>x</source><target>Tag</target></trans-unit></body></file></xliff>',
  );
  const directory = path.join(root, 'cache');
  const entries = async () => (await fs.readdir(directory, {recursive: true, withFileTypes: true})).filter((entry) => entry.isFile()).length;
  const run = async (cache) => {
    const plugins = [i18nPlugin({locales: {de: 'messages.de.xlf'}}, () => [path.join(root, 'main.ts')], undefined, undefined, () => cache)];
    const {output} = await build({root, configFile: false, logLevel: 'silent', build: {write: false}, plugins});
    await cache?.settled();
    return {output: output.map((f) => [f.fileName, String(f.source)]), hits: cache?.hits, misses: cache?.misses};
  };
  const open = () => new OutputCache(directory, 'scope');
  const expected = await run(null);
  const first = await run(open());
  const size = await entries();
  const second = await run(open());
  assert.deepEqual(first.output, expected.output);
  assert.deepEqual(second.output, expected.output);
  assert.match(expected.output.map(([, source]) => source).join('\n'), /Hallo[^]*Tag|Tag[^]*Hallo/);
  assert.equal(second.misses, 0, 'nothing is looked for again');
  // The lazy chunk's name is in the other one, so both are new, and what nobody uses is deleted.
  await lazy('two');
  const third = await run(open());
  assert.ok(third.misses > 0);
  assert.match(third.output.map(([, source]) => source).join('\n'), /two/);
  assert.equal(await entries(), size);
  await fs.rm(root, {recursive: true});
});

test('vite build writes one translated folder per locale', async () => {
  const builder = await createBuilder({root: playground, cacheDir, logLevel: 'silent', build: {write: false}}, null);
  const {output} = await builder.build(builder.environments.client);
  const text = (f) => (typeof f.source === 'string' ? f.source : Buffer.from(f.source).toString('utf8'));
  const html = (locale) => text(output.find((f) => f.fileName === `${locale}/index.html`));
  const js = (locale) => output.filter((f) => f.fileName.startsWith(`${locale}/`) && f.fileName.endsWith('.js')).map(text).join('\n');

  // Every file sits below a locale: nothing is left at the outDir's root.
  assert.deepEqual([...new Set(output.map((f) => f.fileName.split('/')[0]))].sort(), ['de', 'en-US']);
  assert.ok(output.some((f) => f.fileName === 'de/favicon.svg'), 'public files are copied into each locale');
  assert.match(html('en-US'), /<html lang="en-US">/);
  assert.match(html('en-US'), /<base href="\/en-US\/">/);
  assert.match(html('de'), /<html lang="de">/);
  assert.match(html('de'), /<base href="\/de\/">/);
  assert.match(js('en-US'), /one module at a time/);
  assert.match(js('de'), /ein Modul nach dem anderen/);
  // German locale data, inlined where the prelude sets the locale: month names, for DatePipe.
  assert.match(js('de'), /[`"]Oktober[`"]/);
  assert.doesNotMatch(js('en-US'), /[`"]Oktober[`"]/);
  for (const locale of ['en-US', 'de']) {
    assert.doesNotMatch(js(locale), /\$localize`/);
  }
});

test('extractMessages writes the playground messages as XLIFF', async () => {
  const outFile = path.join(await fs.mkdtemp(path.join(os.tmpdir(), 'vite-plugin-ngp-')), 'messages.xlf');
  const {messages} = await extractMessages({root: playground, outFile});
  const xliff = await fs.readFile(outFile, 'utf8');
  assert.ok(messages > 20, `expected the playground's messages, got ${messages}`);
  assert.match(xliff, /source-language="en-US"/);
  assert.match(xliff, /<trans-unit id="overviewHeading"/);
  assert.match(xliff, /Skip to content/);
  // Extraction must not leave translated output behind it: same ids as the committed file.
  const committed = await fs.readFile(path.join(playground, 'src/locale/messages.xlf'), 'utf8');
  const ids = (s) => [...s.matchAll(/<trans-unit id="([^"]+)"/g)].map((m) => m[1]).sort();
  assert.deepEqual(ids(xliff), ids(committed));
});
