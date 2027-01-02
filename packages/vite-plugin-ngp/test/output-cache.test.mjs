// The output cache keeps compiled modules between builds (decision 66 in docs/decisions.md). These
// check that a second build reads from it, that the output is the same, and that each kind of
// input the key covers makes a miss when it changes. Builds test/fixtures/ng-build-app. Run
// `pnpm build` first; needs an ngp toolchain build.

import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import {availableParallelism} from 'node:os';
import * as path from 'node:path';
import {test} from 'node:test';
import fsPromises from 'node:fs/promises';
import {createRequire, SourceMap, syncBuiltinESMExports} from 'node:module';
import {createServer} from 'vite';
import {cacheScope, OutputCache, stableJson} from '../dist/output-cache.js';
import {ngp} from '../dist/index.js';
import {build, copyFixture, readOutput, recordingLogger, toolchain} from './fixture.mjs';

const compilesOnThreads = availableParallelism() >= 4;

/** A statement Rolldown keeps, so a cached module that carries it shows in the bundle. */
const MARKER = '\nglobalThis.__ngpCacheMarker = "from-cache";\n';

test('stableJson drops the analyzer ids and where a span is', () => {
  const value = {
    fileId: 3,
    classes: [{symbolId: 9, className: 'App', span: {start: 1, end: 2}, nameSpan: {start: 1, end: 4}, removalSpans: [], selector: 'app-root'}],
    filePath: '/work/app/src/app.ts',
  };
  assert.equal(stableJson(value), '{"classes":[{"className":"App","span":0,"nameSpan":0,"removalSpans":"[]","selector":"app-root"}],"filePath":"/work/app/src/app.ts"}');
  // The same analysis from another run, with other ids and the class moved down a line.
  const again = {...value, fileId: 7, classes: [{...value.classes[0], symbolId: 2, span: {start: 20, end: 21}}]};
  assert.equal(stableJson(again), stableJson(value));
  // Which of an NgModule's imports its injector gets follows from the files it imports.
  const injector = (...indexes) => stableJson({injectorImports: [], injectorImportRawSpans: indexes.map((index) => ({index, span: {start: 1, end: 4}}))});
  assert.notEqual(injector(0), injector());
  assert.notEqual(stableJson({importsSpan: {start: 1, end: 2}}), stableJson({importsSpan: null}));
  assert.equal(stableJson({importsSpan: undefined}), stableJson({importsSpan: null}));
  // Only a form control's methods mean something to who uses the class.
  const methods = (...publicMethods) => stableJson({className: 'App', publicMethods});
  assert.equal(methods('open', 'writeValue'), methods('writeValue', 'close'));
  assert.notEqual(methods('open'), methods('writeValue'));
});

test('a key changes with its scope and with any part', () => {
  const a = new OutputCache('/nowhere', 'scope-a');
  const b = new OutputCache('/nowhere', 'scope-b');
  assert.equal(a.key(['x', {y: 1}]), a.key(['x', {y: 1}]));
  assert.notEqual(a.key(['x', {y: 1}]), a.key(['x', {y: 2}]));
  assert.notEqual(a.key(['x']), b.key(['x']));
});

test('the scope names the compiler-cli that links, the one the plugin resolves, whatever the root', () => {
  const linker = createRequire(new URL('../dist/linker.js', import.meta.url)).resolve('@angular/compiler-cli/package.json');
  const {version} = createRequire(import.meta.url)(linker);
  // A root with no Angular in reach still gets the linker's version, not 'unknown'.
  for (const root of [process.cwd(), '/']) {
    assert.equal(JSON.parse(cacheScope(root)).linker, version);
  }
});

test('builds read the cache, and miss when a template, a used input or the code changes', async () => {
  const root = await copyFixture('ng-build-app', 'cache');
  const cacheDir = path.join(root, '.vite/vite-plugin-ngp/cache');
  const output = async () => (await readOutput(path.join(root, 'dist'))).sort((x, y) => x.name.localeCompare(y.name));
  const bundle = async () => (await output()).map((f) => f.content).join('\n');

  await build(root, {});
  const first = await output();
  assert.ok((await entries(cacheDir)).length > 0, 'the first build wrote cache entries');

  // Byte-identical output from the cache.
  await build(root, {});
  assert.deepEqual(await output(), first);

  // Prove the second build read the cache: mark App's entry, and the marker reaches the bundle.
  await markEntry(cacheDir, 'app-root');
  await build(root, {});
  assert.match(await bundle(), /__ngpCacheMarker/, "App's compiled code came from the cache");

  // A change to the constant Banner's template reads from: Banner misses, App still hits, since
  // Banner's selector, inputs and outputs are what App's output depends on.
  const environment = path.join(root, 'src/environments/environment.ts');
  const original = await fs.readFile(environment, 'utf8');
  await fs.writeFile(environment, original.replace('development banner', 'edited banner'));
  await build(root, {});
  assert.match(await bundle(), /edited banner/, 'Banner was compiled again');
  assert.match(await bundle(), /__ngpCacheMarker/, 'App was not');

  // A comment in Banner's file: App's key doesn't see it.
  const banner = path.join(root, 'src/banner.ts');
  const bannerSource = await fs.readFile(banner, 'utf8');
  await fs.writeFile(banner, `// a comment\n${bannerSource}`);
  await build(root, {});
  assert.match(await bundle(), /__ngpCacheMarker/, 'App still came from the cache');

  // A new input on Banner is part of App's key: App misses and is compiled fresh.
  await fs.writeFile(banner, bannerSource.replace("import {Component} from '@angular/core';", "import {Component, Input} from '@angular/core';").replace('export class Banner {}', 'export class Banner {\n  @Input() tone = \'\';\n}'));
  await build(root, {});
  assert.doesNotMatch(await bundle(), /__ngpCacheMarker/, 'App was compiled again');
});

test('an NgModule is compiled again when a component it imports starts or stops importing one', async () => {
  const root = await copyFixture('ng-build-app', 'cache-injector');
  const write = (file, content) => fs.writeFile(path.join(root, 'src', file), content);
  const solo = (imports) => `import {Component} from '@angular/core';\nimport {Other} from './other.module';\n@Component({selector: 'x-solo', imports: [${imports}], template: 'solo'})\nexport class Solo { other = Other; }\n`;
  await write('other.module.ts', `import {NgModule} from '@angular/core';\n@NgModule({providers: [{provide: 'token', useValue: 1}]})\nexport class Other {}\n`);
  await write('m.module.ts', `import {NgModule} from '@angular/core';\nimport {Solo} from './solo';\n@NgModule({imports: [Solo]})\nexport class M {}\n`);
  await write('solo.ts', solo(''));
  await fs.appendFile(path.join(root, 'src/main.ts'), `\nimport {M} from './m.module';\nconsole.log(M);\n`);
  const injector = async (options) => {
    await build(root, options, {config: {build: {minify: false}}});
    const code = (await readOutput(path.join(root, 'dist'))).map((file) => file.content).join('\n');
    return /ɵinj = [^;]*;/.exec(code.slice(code.indexOf('var M = class')))[0].replace(/\s+/g, ' ');
  };
  for (const imports of ['', 'Other', '']) {
    await write('solo.ts', solo(imports));
    const kept = await injector({});
    assert.equal(kept, await injector({cache: false}));
    assert.equal(kept.includes('Solo'), imports !== '');
  }
});

test('a module read from the cache is still type-checked, with the block that was cached with it', {skip: compilesOnThreads ? false : 'the block is cached only where a build compiles on threads'}, async () => {
  const root = await copyFixture('ng-build-app', 'cache-blocks');
  // It reads members of the App this replaces.
  await fs.rm(path.join(root, 'src/main.server.ts'));
  const write = (file, text) => fs.writeFile(path.join(root, 'src', file), text);
  const card = (type) => `import {Component, Input} from '@angular/core';\n@Component({selector: 'app-card', template: ''})\nexport class Card {\n  @Input() size!: ${type};\n}\n`;
  await write('app.ts', `import {Component} from '@angular/core';
import {Card} from './card';
@Component({selector: 'app-root', imports: [Card], template: '<app-card size="large" />'})
export class App {}
`);
  await write('card.ts', card('string'));
  const cacheDir = path.join(root, '.vite/vite-plugin-ngp/cache');
  // The first build doesn't check, so its entries have no block. The second adds them.
  await build(root, {typeCheck: false});
  const blocks = async () => (await entries(cacheDir)).map(({value}) => value.block).filter(Boolean);
  assert.equal((await blocks()).length, 0);
  await build(root, {});
  assert.ok((await blocks()).some((block) => block.includes('app-root') || block.includes('App')));
  // Card's input is another type now. App is the same module with the same block, and wrong.
  await write('card.ts', card('number'));
  await assert.rejects(build(root, {}), /Type 'string' is not assignable to type 'number'/);
  await write('card.ts', card('string'));
  await build(root, {});
});

test('a build warns about content that misses its slot by the slots the component has now', async () => {
  const root = await copyFixture('ng-build-app', 'cache-slots');
  // It reads members of the App this replaces.
  await fs.rm(path.join(root, 'src/main.server.ts'));
  const write = (file, text) => fs.writeFile(path.join(root, 'src', file), text);
  const card = (template) => `import {Component} from '@angular/core';\n@Component({selector: 'app-card', ${template}})\nexport class Card {}\n`;
  // Two nodes at the root of a control flow block: Angular can't put the h2 in its slot.
  await write('app.ts', `import {Component} from '@angular/core';
import {Card} from './card';
@Component({selector: 'app-root', imports: [Card], template: '<app-card>@if (true) {<h2>Title</h2><p>Text</p>}</app-card>'})
export class App {}
`);
  const warns = async () => {
    const {logger, messages} = recordingLogger();
    await build(root, {}, {logger});
    return /NG8011/.test([...messages.warnings, ...messages.errors].join('\n'));
  };
  const slot = '<ng-content select="h2" />';
  await write('card.ts', card(`template: '<ng-content />'`));
  assert.equal(await warns(), false);
  await write('card.ts', card(`template: '${slot}<ng-content />'`));
  assert.equal(await warns(), true, 'a new slot');
  assert.equal(await warns(), true, 'from the cache');
  await write('card.ts', card(`templateUrl: './card.html'`));
  await write('card.html', '<ng-content />');
  assert.equal(await warns(), false, 'no slot any more, in a template of its own');
  await write('card.html', `<section>${slot}</section><ng-content />`);
  assert.equal(await warns(), true, 'a new slot there');
  await write('card.html', `<section><!--${slot}--></section><ng-content />`);
  assert.equal(await warns(), false, 'the slot in a comment');
  await write('card.html', `<section>${slot}</section><ng-content />`);
  assert.equal(await warns(), true, 'the slot out of it');
});

test('a build that emits no source maps generates none, and one that emits them still maps to the source, from the same cache', async () => {
  const root = await copyFixture('ng-build-app', 'cache-maps');
  const cacheDir = path.join(root, '.vite/vite-plugin-ngp/cache');
  const code = async () =>
    (await readOutput(path.join(root, 'dist')))
      .filter((f) => f.name.endsWith('.js'))
      .map((f) => f.content.replace(/\n\/\/# sourceMappingURL=.*\n?$/, ''))
      .sort();
  // A string in App's class body, below the decorator ngp rewrites: a map that skipped ngp's own
  // would put it on another line, or nowhere.
  const LITERAL = 'no zone.js';
  const literalLine = (await fs.readFile(path.join(root, 'src/app.ts'), 'utf8')).split('\n').findIndex((text) => text.includes(LITERAL));
  /** Where each emitted map says the literal came from, as `source:line`, lines from 0. */
  const literalOrigins = async () => {
    const names = (await fs.readdir(path.join(root, 'dist'), {recursive: true})).filter((f) => f.endsWith('.js.map'));
    const origins = [];
    for (const name of names) {
      const map = new SourceMap(JSON.parse(await fs.readFile(path.join(root, 'dist', name), 'utf8')));
      const lines = (await fs.readFile(path.join(root, 'dist', name.replace(/\.map$/, '')), 'utf8')).split('\n');
      const line = lines.findIndex((text) => text.includes(LITERAL));
      if (line >= 0) {
        const entry = map.findEntry(line, lines[line].indexOf(LITERAL));
        origins.push(`${path.basename(entry.originalSource ?? '')}:${entry.originalLine}`);
      }
    }
    return origins;
  };

  // Vite's default: no source maps. ngp's entries carry diagnostics; the optimizer's don't.
  await build(root, {});
  const withoutMaps = await code();
  const first = await entries(cacheDir);
  const compiled = first.filter((e) => Array.isArray(e.value.result?.diagnostics));
  assert.ok(compiled.length > 0);
  assert.deepEqual(compiled.map((e) => e.value.result.map), compiled.map(() => ''), 'no compiled module has a map');
  assert.ok(first.some((e) => e.value.result?.map?.mappings === ''), 'nor has an optimized one');
  assert.deepEqual(await literalOrigins(), []);

  // With source maps on, the entries written without one are not read: the bundle's map still
  // leads from App's code back to the line it was written on.
  for (const run of ['compiled', 'read from the cache']) {
    await build(root, {}, {config: {build: {sourcemap: true}}});
    assert.deepEqual(await literalOrigins(), [`app.ts:${literalLine}`], `when App is ${run}`);
    assert.deepEqual(await code(), withoutMaps, 'and the code is the same either way');
  }
  assert.ok((await entries(cacheDir)).length > first.length, 'the build with source maps wrote entries of its own');
});

test('a cache copied to another path is not read: compiled modules name their stylesheets by absolute path', async () => {
  const first = await copyFixture('ng-build-app', 'cache-moved-from');
  await build(first, {});
  const second = path.join(path.dirname(first), 'ng-build-app-cache-moved-to');
  await fs.rm(second, {recursive: true, force: true});
  await fs.cp(first, second, {recursive: true});
  // Gone, so a module compiled for the first path can't find its stylesheet there.
  await fs.rm(first, {recursive: true});
  await build(second, {});
  const bundle = (await readOutput(path.join(second, 'dist'))).map((f) => f.content).join('\n');
  assert.doesNotMatch(bundle, /cache-moved-from/);
});

test('an edited preprocessor misses, even with the same Angular commit in BUILD.json', async () => {
  const root = await copyFixture('ng-build-app', 'cache-preprocessor');
  const cacheDir = path.join(root, '.vite/vite-plugin-ngp/cache');
  // A copy of the ngp build, with the BUILD.json the package ships, so the edit below is like a
  // patch applied to the preprocessor inside node_modules.
  const ngpBuild = path.join(root, 'ngp');
  await fs.cp(toolchain, ngpBuild, {recursive: true});
  await fs.writeFile(path.join(ngpBuild, 'BUILD.json'), JSON.stringify({angularCommit: 'same-commit'}));
  const bundle = async () => (await readOutput(path.join(root, 'dist'))).map((f) => f.content).join('\n');

  await build(root, {toolchain: ngpBuild});
  await markEntry(cacheDir, 'app-root');
  await build(root, {toolchain: ngpBuild});
  assert.match(await bundle(), /__ngpCacheMarker/, 'an unchanged preprocessor reads the cache');

  // A file deep in the preprocessor, not its entry point.
  const processor = path.join(ngpBuild, 'preprocessor/src/processor.js');
  await fs.appendFile(processor, '\n// patched\n');
  await build(root, {toolchain: ngpBuild});
  assert.doesNotMatch(await bundle(), /__ngpCacheMarker/, 'App was compiled again');
});

/** Runs `use` with a dev server of its own for `root`, and what that serves for a file. */
async function withServer(root, use, {watch} = {}) {
  const server = await createServer({root, cacheDir: path.join(root, '.vite'), configFile: false, logLevel: 'silent', plugins: [ngp({toolchain, typeCheck: false})], server: {middlewareMode: true, ws: false, watch}});
  try {
    return await use(async (url) => (await server.environments.client.transformRequest(url)).code.replace(/\?v=\w+/g, ''));
  } finally {
    await server.close();
  }
}

/** The cache's entries, none when nothing has written one. */
const written = (dir) => entries(dir).catch(() => []);

async function until(what, check) {
  const deadline = Date.now() + 15_000;
  while (!(await check())) {
    assert.ok(Date.now() < deadline, what);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

test('a dev server reads what the last one compiled, and keeps nothing of a file while you edit it', async () => {
  const root = await copyFixture('ng-build-app', 'cache-dev');
  const cacheDir = path.join(root, '.vite/vite-plugin-ngp/cache');
  const app = path.join(root, 'src/app.ts');
  const entriesWith = async (text) => (await written(cacheDir)).filter((entry) => entry.value.result?.code.includes(text)).length;
  // Long before the second server starts: a file its watcher reports as new counts as edited.
  await fs.writeFile(path.join(root, 'src/other.ts'), `import {Component} from '@angular/core';\n@Component({selector: 'app-other', template: ''})\nexport class Other {}\n`);
  const kept = async (count) => until(`${count} entries for App`, async () => (await entriesWith('app-root')) === count);

  const first = await withServer(root, async (served) => {
    const code = await served('/src/app.ts');
    assert.equal(await entriesWith('app-root'), 0, 'nothing is written while someone may be waiting');
    await kept(1);
    return code;
  });
  const [app0] = (await written(cacheDir)).filter((entry) => entry.value.result?.code.includes('app-root'));
  assert.match(app0.value.block, /_tcb/, 'the next server checks the module without making this again');
  await markEntry(cacheDir, 'app-root');
  await withServer(root, async (served) => {
    const code = await served('/src/app.ts');
    assert.match(code, /__ngpCacheMarker/);
    assert.ok(code.length > first.length);
    // Two saves. Each is served, and neither leaves an entry.
    const original = await fs.readFile(app, 'utf8');
    for (const name of ['one', 'two']) {
      await fs.writeFile(app, original.replace("status = 'loading'", `status = 'saved ${name}'`));
      await until(`the server still serves the file without '${name}'`, async () => (await served('/src/app.ts')).includes(`saved ${name}`));
    }
    // What's compiled after them is kept, so by then they would have been.
    await served('/src/other.ts');
    await until('an entry for Other', async () => (await entriesWith('app-other')) === 1);
    assert.equal(await entriesWith('app-root'), 1);
  });
  // The next start finds the file as it was left, and keeps that.
  await withServer(root, async (served) => {
    assert.match(await served('/src/app.ts'), /saved two/);
    await kept(2);
  });
});

test('a dev server keeps no output made from a template that has changed since', async () => {
  const root = await copyFixture('ng-build-app', 'cache-dev-changed');
  const cacheDir = path.join(root, '.vite/vite-plugin-ngp/cache');
  const file = (name) => path.join(root, 'src', name);
  const kept = async (text) => (await written(cacheDir)).some((entry) => entry.value.result?.code.includes(text));
  const component = (name, more) => `import {Component} from '@angular/core';\n@Component({selector: 'app-${name}', ${more}})\nexport class ${name[0].toUpperCase()}${name.slice(1)} {}\n`;
  await fs.writeFile(file('changed.ts'), component('changed', "templateUrl: './changed.html'"));
  await fs.writeFile(file('changed.html'), '<p>before</p>');
  await fs.writeFile(file('same.ts'), component('same', "templateUrl: './same.html'"));
  await fs.writeFile(file('same.html'), '<p>same</p>');
  await new Promise((resolve) => setTimeout(resolve, 200));

  await withServer(root, async (served) => {
    assert.match(await served('/src/changed.ts'), /before/);
    // Nobody tells the server, as when it stores the entry before its watcher has seen the edit.
    await fs.writeFile(file('changed.html'), '<p>after</p>');
    await served('/src/same.ts');
    await until('an entry for Same', () => kept('app-same'));
    assert.equal(await kept('app-changed'), false);
  }, {watch: null});
  await withServer(root, async (served) => assert.match(await served('/src/changed.ts'), /after/));
});

test('cache: false writes nothing', async () => {
  const root = await copyFixture('ng-build-app', 'no-cache');
  await build(root, {cache: false});
  await assert.rejects(fs.access(path.join(root, '.vite/vite-plugin-ngp/cache')));
});

test('cache.dir names the directory, from Vite\'s root, and a second build reads it', async () => {
  const root = await copyFixture('ng-build-app', 'cache-dir');
  const cacheDir = path.join(root, 'kept/ngp');
  const bundle = async () => (await readOutput(path.join(root, 'dist'))).map((f) => f.content).join('\n');

  await build(root, {cache: {dir: 'kept/ngp'}});
  assert.ok((await entries(cacheDir)).length > 0, 'the build wrote its entries to cache.dir');
  await assert.rejects(fs.access(path.join(root, '.vite/vite-plugin-ngp/cache')), 'and none under cacheDir');

  await markEntry(cacheDir, 'app-root');
  await build(root, {cache: {dir: 'kept/ngp'}});
  assert.match(await bundle(), /__ngpCacheMarker/, "App's compiled code came from cache.dir");

  // The same directory by its absolute path, and an empty options object as `true`.
  await build(root, {cache: {dir: cacheDir}});
  assert.match(await bundle(), /__ngpCacheMarker/);
  await build(root, {cache: {}});
  assert.doesNotMatch(await bundle(), /__ngpCacheMarker/, 'without dir, the default directory');
  assert.ok((await entries(path.join(root, '.vite/vite-plugin-ngp/cache'))).length > 0);
});

test('cache.dir has to be a path, and not the root or a folder the root is in', async () => {
  for (const dir of ['', '  ', 3, null]) {
    assert.throws(() => ngp({toolchain, cache: {dir}}), /cache\.dir must be a path/, JSON.stringify(dir));
  }
  // Entries there would land among the sources: the workspace root passed as the directory, say.
  const root = await copyFixture('ng-build-app', 'cache-dir-root');
  for (const dir of ['.', '..', root, path.dirname(root)]) {
    await assert.rejects(build(root, {cache: {dir}}), /cache\.dir is .*, which holds Vite's root/, dir);
  }
  assert.deepEqual((await fs.readdir(root)).sort(), (await fs.readdir(path.join(root, '../../fixtures/ng-build-app'))).sort(), 'nothing was written to the root');
});

test('two caches on one directory write the same entries at once, and every one reads back whole', async () => {
  const dir = path.join(await copyFixture('ng-build-app', 'cache-writers'), 'kept');
  const caches = [new OutputCache(dir, 'scope'), new OutputCache(dir, 'scope')];
  const value = {result: {code: 'x'.repeat(200_000)}};
  const keys = Array.from({length: 40}, (_, i) => caches[0].key(['entry', i]));
  // Both count their writes from zero, as two plugins in one Vitest process do. Without an id
  // per cache they'd write each entry through one temporary file, and still pass the checks
  // below most of the time, so the names themselves are checked too.
  const temporary = [];
  const writeFile = fsPromises.writeFile;
  fsPromises.writeFile = (file, ...rest) => {
    temporary.push(String(file));
    return writeFile(file, ...rest);
  };
  syncBuiltinESMExports();
  try {
    await Promise.all(caches.flatMap((cache) => keys.map((key) => cache.put(key, value))));
  } finally {
    fsPromises.writeFile = writeFile;
    syncBuiltinESMExports();
  }
  assert.equal(temporary.length, 80);
  assert.equal(new Set(temporary).size, 80, 'every write went to a temporary file of its own');
  for (const key of keys) {
    assert.deepEqual(await caches[1].get(key), value);
  }
  assert.deepEqual((await fs.readdir(dir, {recursive: true})).filter((f) => f.endsWith('.tmp')), [], 'no temporary file left behind');
});

/** Every entry under `dir`, with its path and parsed value. */
async function entries(dir) {
  const names = (await fs.readdir(dir, {recursive: true})).filter((f) => f.endsWith('.json'));
  return Promise.all(names.map(async (name) => ({file: path.join(dir, name), value: JSON.parse(await fs.readFile(path.join(dir, name), 'utf8'))})));
}

/**
 * Appends the marker to the ngp entry whose compiled code mentions `selector`. ngp entries carry
 * diagnostics; the linker's and optimizer's don't.
 */
async function markEntry(dir, selector) {
  const all = await entries(dir);
  const matches = all.filter((e) => Array.isArray(e.value.result?.diagnostics) && e.value.result.code.includes(selector));
  assert.equal(matches.length, 1, `one ngp entry for ${selector}, found ${matches.length}`);
  const [entry] = matches;
  entry.value.result.code += MARKER;
  await fs.writeFile(entry.file, JSON.stringify(entry.value));
}
