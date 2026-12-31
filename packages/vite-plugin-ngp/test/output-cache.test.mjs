// The output cache keeps compiled modules between builds (decision 66 in docs/decisions.md). These
// check that a second build reads from it, that the output is the same, and that each kind of
// input the key covers makes a miss when it changes. Builds test/fixtures/ng-build-app. Run
// `pnpm build` first; needs an ngp toolchain build.

import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import {test} from 'node:test';
import fsPromises from 'node:fs/promises';
import {createRequire, SourceMap, syncBuiltinESMExports} from 'node:module';
import {cacheScope, OutputCache, stableJson} from '../dist/output-cache.js';
import {ngp} from '../dist/index.js';
import {build, copyFixture, readOutput, toolchain} from './fixture.mjs';

/** A statement Rolldown keeps, so a cached module that carries it shows in the bundle. */
const MARKER = '\nglobalThis.__ngpCacheMarker = "from-cache";\n';

test('stableJson drops the analyzer ids and spans', () => {
  const value = {
    fileId: 3,
    classes: [{symbolId: 9, className: 'App', span: {start: 1, end: 2}, nameSpan: {start: 1, end: 4}, removalSpans: [], selector: 'app-root'}],
    filePath: '/work/app/src/app.ts',
  };
  assert.equal(stableJson(value), '{"classes":[{"className":"App","selector":"app-root"}],"filePath":"/work/app/src/app.ts"}');
  // The same analysis from another run, with other ids and the class moved down a line.
  const again = {...value, fileId: 7, classes: [{...value.classes[0], symbolId: 2, span: {start: 20, end: 21}}]};
  assert.equal(stableJson(again), stableJson(value));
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

// What App's output depends on beyond its own file, reached only through imports: barrels,
// re-exports, constants a few files away, an NgModule's exports. Each change has to miss App's
// entry, and the build after it has to match a build without the cache (issue 36). App's entry is
// marked first, so a wrong hit shows as the marker in the bundle even where the output is the same.
// A change that breaks App's template has to fail the build from the cache too, with ngc's error:
// a hit would replay App's old diagnostics, which were none.
const DECORATORS = "import {Component, Directive, Input, NgModule, Pipe} from '@angular/core';\n";
const REACHED = {
  'a constant two re-exports away': {
    files: {
      'consts/base.ts': "export const PREFIX = 'one';\n",
      'consts/mid.ts': "import {PREFIX} from './base';\nexport const LABEL = PREFIX + '-label';\n",
      'consts/index.ts': "export * from './mid';\n",
      'app.ts': "import {LABEL} from './consts';\n@Component({selector: 'app-root', template: '<p>' + LABEL + '</p>'})\nexport class App {}\n",
    },
    edit: {'consts/base.ts': "export const PREFIX = 'two';\n"},
  },
  'an enum member in another file': {
    files: {
      'mode.ts': "export enum Mode { Label = 'first' }\n",
      'app.ts': "import {Mode} from './mode';\n@Component({selector: 'app-root', template: '<p>' + Mode.Label + '</p>'})\nexport class App {}\n",
    },
    edit: {'mode.ts': "export enum Mode { Label = 'second' }\n"},
  },
  'host bindings from a constant in another file': {
    files: {
      'host.ts': "export const HOST = {'[attr.data-a]': '\"one\"'};\n",
      'app.ts': "import {HOST} from './host';\n@Component({selector: 'app-root', host: HOST, template: '<p>hi</p>'})\nexport class App {}\n",
    },
    edit: {'host.ts': "export const HOST = {'[attr.data-b]': '\"two\"', class: 'shown'};\n"},
  },
  'a templateUrl from a constant in another file': {
    files: {
      'paths.ts': "export const TEMPLATE = './a.html';\n",
      'a.html': '<p>template a</p>\n',
      'b.html': '<p>template b</p>\n',
      'app.ts': "import {TEMPLATE} from './paths';\n@Component({selector: 'app-root', templateUrl: TEMPLATE})\nexport class App {}\n",
    },
    edit: {'paths.ts': "export const TEMPLATE = './b.html';\n"},
  },
  'an imports array from a barrel gains a directive': {
    files: {
      'chip.ts': "@Directive({selector: '[xChip]'})\nexport class Chip {}\n",
      'tag.ts': "@Directive({selector: '[xTag]', host: {'[attr.data-tag]': '\"yes\"'}})\nexport class Tag {}\n",
      'shared/index.ts': "import {Chip} from '../chip';\nexport const SHARED = [Chip];\n",
      'app.ts': "import {SHARED} from './shared';\n@Component({selector: 'app-root', imports: [SHARED], template: '<p xChip xTag>hi</p>'})\nexport class App {}\n",
    },
    edit: {'shared/index.ts': "import {Chip} from '../chip';\nimport {Tag} from '../tag';\nexport const SHARED = [Chip, Tag];\n"},
  },
  'an imports array spread from one two files away gains a directive': {
    files: {
      'chip.ts': "@Directive({selector: '[xChip]'})\nexport class Chip {}\n",
      'tag.ts': "@Directive({selector: '[xTag]', host: {'[attr.data-tag]': '\"yes\"'}})\nexport class Tag {}\n",
      'base.ts': "import {Chip} from './chip';\nexport const BASE = [Chip];\n",
      'shared.ts': "import {BASE} from './base';\nexport const SHARED = [...BASE];\n",
      'app.ts': "import {SHARED} from './shared';\n@Component({selector: 'app-root', imports: [...SHARED], template: '<p xChip xTag>hi</p>'})\nexport class App {}\n",
    },
    edit: {'base.ts': "import {Chip} from './chip';\nimport {Tag} from './tag';\nexport const BASE = [Chip, Tag];\n"},
  },
  'an NgModule behind a barrel exports one more directive': {
    files: {
      'ui/chip.ts': "@Directive({selector: '[xChip]', standalone: false})\nexport class Chip {}\n",
      'ui/tag.ts': "@Directive({selector: '[xTag]', standalone: false, host: {'[attr.data-tag]': '\"yes\"'}})\nexport class Tag {}\n",
      'ui/ui.module.ts': "import {Chip} from './chip';\n@NgModule({declarations: [Chip], exports: [Chip]})\nexport class UiModule {}\n",
      'ui/index.ts': "export * from './ui.module';\n",
      'app.ts': "import {UiModule} from './ui';\n@Component({selector: 'app-root', imports: [UiModule], template: '<p xChip xTag>hi</p>'})\nexport class App {}\n",
    },
    edit: {'ui/ui.module.ts': "import {Chip} from './chip';\nimport {Tag} from './tag';\n@NgModule({declarations: [Chip, Tag], exports: [Chip, Tag]})\nexport class UiModule {}\n"},
  },
  'a barrel swaps the class behind a name': {
    files: {
      'chip-a.ts': "@Directive({selector: '[xChip]'})\nexport class ChipA {}\n",
      'chip-b.ts': "@Directive({selector: '[xChip], [xOther]', host: {'[attr.data-b]': '\"b\"'}})\nexport class ChipB {}\n",
      'chips/index.ts': "export {ChipA as Chip} from '../chip-a';\n",
      'app.ts': "import {Chip} from './chips';\n@Component({selector: 'app-root', imports: [Chip], template: '<p xChip>a</p><p xOther>b</p>'})\nexport class App {}\n",
    },
    edit: {'chips/index.ts': "export {ChipB as Chip} from '../chip-b';\n"},
  },
  // App's output stays the same here; the key still misses, because the metadata names the file
  // that declares each class in App's scope, not only the barrel App imports.
  'a deferred component moves to another file behind its barrel': {
    files: {
      'late/late-a.ts': "@Component({selector: 'x-late', template: '<p>late</p>'})\nexport class Late {}\n",
      'late/index.ts': "export {Late} from './late-a';\n",
      'app.ts': "import {Late} from './late';\n@Component({selector: 'app-root', imports: [Late], template: '@defer (on idle) { <x-late /> }'})\nexport class App {}\n",
    },
    edit: {
      'late/late-a.ts': null,
      'late/late-b.ts': "@Component({selector: 'x-late', template: '<p>late</p>'})\nexport class Late {}\n",
      'late/index.ts': "export {Late} from './late-b';\n",
    },
  },
  "a used directive's selector, from a constant in a third file": {
    files: {
      'names.ts': "export const CHIP = '[xChip]';\n",
      'chip.ts': "import {CHIP} from './names';\n@Directive({selector: CHIP, host: {'[attr.data-chip]': '\"yes\"'}})\nexport class Chip {}\n",
      'app.ts': "import {Chip} from './chip';\n@Component({selector: 'app-root', imports: [Chip], template: '<p xChip>a</p><p xOther>b</p>'})\nexport class App {}\n",
    },
    edit: {'names.ts': "export const CHIP = '[xOther]';\n"},
  },
  "a used directive's exportAs, from a constant": {
    files: {
      'names.ts': "export const AS = 'chip';\n",
      'chip.ts': "import {AS} from './names';\n@Directive({selector: '[xChip]', exportAs: AS})\nexport class Chip { label = 'c'; }\n",
      'app.ts': "import {Chip} from './chip';\n@Component({selector: 'app-root', imports: [Chip], template: '<p xChip #c=\"chip\">{{ c.label }}</p>'})\nexport class App {}\n",
    },
    edit: {'names.ts': "export const AS = 'renamed';\n"},
    fails: /NG8003: No directive found with exportAs 'chip'/,
  },
  "a used pipe's name, from a constant": {
    files: {
      'names.ts': "export const NAME = 'shout';\n",
      'shout.ts': "import {NAME} from './names';\n@Pipe({name: NAME})\nexport class Shout { transform(v: string) { return v.toUpperCase(); } }\n",
      'app.ts': "import {Shout} from './shout';\n@Component({selector: 'app-root', imports: [Shout], template: \"<p>{{ 'hi' | shout }}</p>\"})\nexport class App {}\n",
    },
    edit: {'names.ts': "export const NAME = 'yell';\n"},
    fails: /NG8004: No pipe found with name 'shout'/,
  },
  "a used input's alias, behind a barrel": {
    files: {
      'chip.ts': "@Directive({selector: '[xChip]'})\nexport class Chip { @Input('label') text = ''; }\n",
      'chips/index.ts': "export * from '../chip';\n",
      'app.ts': "import {Chip} from './chips';\n@Component({selector: 'app-root', imports: [Chip], template: '<p xChip [label]=\"\\'a\\'\">a</p>'})\nexport class App {}\n",
    },
    edit: {'chip.ts': "@Directive({selector: '[xChip]'})\nexport class Chip { @Input('title') text = ''; }\n"},
    fails: /NG8002: Can't bind to 'label'/,
  },
};

for (const [name, {files, edit, fails}] of Object.entries(REACHED)) {
  test(`a change App reaches through imports misses: ${name}`, async () => {
    const root = await reachedApp(name, files);
    const cacheDir = path.join(root, '.vite/vite-plugin-ngp/cache');
    await build(root, {typeCheck: false});
    await markEntry(cacheDir, 'app-root');
    await writeSources(root, edit);
    const cached = await builtCode(root, {typeCheck: false});
    const fresh = await builtCode(root, {typeCheck: false, cache: false});
    assert.doesNotMatch(cached, /__ngpCacheMarker/, "App's entry was read after the change");
    assert.equal(cached, fresh, 'the build from the cache matches one without it');
    if (fails) {
      assert.match(fresh, fails);
    }
  });
}

test("a used component's own template doesn't reach App's key: App hits, the component misses", async () => {
  const root = await reachedApp('used template', {
    'card.html': '<p>card one</p>\n',
    'card.ts': "@Component({selector: 'x-card', templateUrl: './card.html'})\nexport class Card {}\n",
    'app.ts': "import {Card} from './card';\n@Component({selector: 'app-root', imports: [Card], template: '<x-card />'})\nexport class App {}\n",
  });
  const cacheDir = path.join(root, '.vite/vite-plugin-ngp/cache');
  await build(root, {typeCheck: false});
  await markEntry(cacheDir, 'app-root');
  await writeSources(root, {'card.html': '<p>card two</p>\n'});
  const cached = await builtCode(root, {typeCheck: false});
  assert.match(cached, /__ngpCacheMarker/, "App came from the cache: its output doesn't depend on Card's template");
  assert.match(cached, /card two/, 'Card was compiled again');
});

/** A copy of the fixture whose `src` holds `files` and a `main.ts` that bootstraps App. */
async function reachedApp(name, files) {
  const root = await copyFixture('ng-build-app', `reach-${name.replace(/[^a-z]+/gi, '-')}`);
  await fs.rm(path.join(root, 'src'), {recursive: true});
  const main = "import {bootstrapApplication} from '@angular/platform-browser';\nimport {App} from './app';\nbootstrapApplication(App);\n";
  await writeSources(root, {'main.ts': main, ...files});
  return root;
}

/** Writes each file under `src`, with the decorators imported into the `.ts` ones; null deletes. */
async function writeSources(root, files) {
  for (const [name, content] of Object.entries(files)) {
    const file = path.join(root, 'src', name);
    if (content === null) {
      await fs.rm(file);
      continue;
    }
    await fs.mkdir(path.dirname(file), {recursive: true});
    await fs.writeFile(file, name.endsWith('.ts') && content.includes('@') ? DECORATORS + content : content);
  }
}

/** The build's output, every file in name order, or its error, after a build with `options`. */
async function builtCode(root, options) {
  await fs.rm(path.join(root, 'dist'), {recursive: true, force: true});
  try {
    await build(root, options);
  } catch (error) {
    return `build failed: ${error.message}`;
  }
  const files = (await readOutput(path.join(root, 'dist'))).sort((x, y) => x.name.localeCompare(y.name));
  return files.map((f) => `// ${f.name}\n${f.content}`).join('\n');
}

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
