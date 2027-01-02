// `library: true` builds an Angular library with `vite build`: partially compiled, in the layout
// ng-packagr writes. The expected file list and `package.json` below are what
// ng-packagr 22.4.0-next.0 wrote for this fixture, except where a comment says otherwise.
// Run `pnpm build` first, and point NGP_TOOLCHAIN at an ngp build (see fixture.mjs).

import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import {test} from 'node:test';
import {setTimeout as sleep} from 'node:timers/promises';
import {createBuilder} from 'vite';
import {ngp} from '../dist/index.js';
import {assetFiles, packageFiles, readLibrary} from '../dist/library-package.js';
import {build, copyFixture, recordingLogger, toolchain} from './fixture.mjs';

/** Every file under `dir`, by its path from `dir` with forward slashes, sorted. */
async function filesIn(dir) {
  const entries = await fs.readdir(dir, {recursive: true, withFileTypes: true});
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(dir, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'))
    .sort();
}

const read = (dir, name) => fs.readFile(path.join(dir, name), 'utf8');

/** Builds the fixture library once; the tests that only read the package share it. */
let built;
function library() {
  built ??= (async () => {
    const root = await copyFixture('library', 'package');
    const {logger, messages} = recordingLogger();
    await build(root, {library: true}, {logger});
    return {root, dist: path.join(root, 'dist'), messages};
  })();
  return built;
}

test('a library build writes the files ng-packagr writes', async () => {
  const {dist, messages} = await library();
  assert.deepEqual(messages, {warnings: [], errors: []});
  assert.deepEqual(await filesIn(dist), [
    '.npmignore',
    'LICENSE',
    'README.md',
    'assets/note.txt',
    'fesm2022/acme-widgets-testing.mjs',
    'fesm2022/acme-widgets-testing.mjs.map',
    'fesm2022/acme-widgets.mjs',
    'fesm2022/acme-widgets.mjs.map',
    'package.json',
    // The secondary entry point's own README, which ng-packagr copies as well.
    'testing/README.md',
    'testing/package.json',
    'types/acme-widgets-testing.d.ts',
    'types/acme-widgets.d.ts',
  ]);
});

test('the manifest names each entry point, and drops what only the checkout needs', async () => {
  const {dist} = await library();
  // ng-packagr's, minus `"dependencies": {"tslib": "^2.3.0"}`: these bundles don't import tslib.
  assert.deepEqual(JSON.parse(await read(dist, 'package.json')), {
    name: '@acme/widgets',
    version: '1.2.3',
    description: 'Test library',
    peerDependencies: {'@angular/common': '^22.0.0', '@angular/core': '^22.0.0'},
    module: 'fesm2022/acme-widgets.mjs',
    typings: 'types/acme-widgets.d.ts',
    exports: {
      './package.json': {default: './package.json'},
      '.': {types: './types/acme-widgets.d.ts', default: './fesm2022/acme-widgets.mjs'},
      './testing': {types: './types/acme-widgets-testing.d.ts', default: './fesm2022/acme-widgets-testing.mjs'},
    },
    sideEffects: false,
    type: 'module',
  });
  assert.deepEqual(JSON.parse(await read(dist, 'testing/package.json')), {
    module: '../fesm2022/acme-widgets-testing.mjs',
    typings: '../types/acme-widgets-testing.d.ts',
  });
  assert.equal(await read(dist, '.npmignore'), "# Nested package.json's are only needed for development.\ntesting/package.json");
});

test('the bundle is partially compiled, and imports what it depends on', async () => {
  const {dist, root} = await library();
  const code = await read(dist, 'fesm2022/acme-widgets.mjs');
  for (const declare of ['ɵɵngDeclareComponent', 'ɵɵngDeclareDirective', 'ɵɵngDeclarePipe', 'ɵɵngDeclareInjectable', 'ɵɵngDeclareNgModule', 'ɵɵngDeclareInjector', 'ɵɵngDeclareFactory', 'ɵɵngDeclareClassMetadata']) {
    assert.ok(code.includes(declare), `no ${declare}`);
  }
  // Nothing an app's build adds: no final definitions, no linked code, no dev-mode constant.
  assert.ok(!/ɵɵdefine(?:Component|Directive|Pipe|NgModule|Injector|Injectable)\b/.test(code), 'has a final definition');
  assert.ok(code.includes('ngDevMode ?'), 'ngDevMode was replaced');
  // The template is still text, for the consumer's compiler.
  assert.ok(code.includes('<h2 libHighlight="pink">{{ title() | shout }}</h2>'));
  assert.deepEqual(
    [...code.matchAll(/^import .* from "([^"]+)";$/gm)].map((match) => match[1]).sort(),
    ['@angular/common', '@angular/core', '@angular/core'],
  );
  // No machine paths in the package.
  assert.ok(!code.includes('#region'), 'has region comments');
  assert.ok(!code.includes(root), 'names the build folder');
  const map = JSON.parse(await read(dist, 'fesm2022/acme-widgets.mjs.map'));
  assert.ok(map.sources.some((source) => source.endsWith('src/lib/card.component.ts')), `sources: ${map.sources}`);
  assert.ok(map.sourcesContent.some((content) => content?.includes('readonly title = input.required<string>();')), 'the map has no source text');
});

test('a styleUrl file and an inline style are compiled and written into their component', async () => {
  const {dist} = await library();
  const code = await read(dist, 'fesm2022/acme-widgets.mjs');
  // panel.component.scss, with its partial's variable, minified.
  assert.ok(code.includes('styles: [":host{display:block}:host em{margin:8px}\\n"]'), 'the Sass file is not in the component');
  assert.ok(code.includes('styles: ["section{border:1px solid}\\n"]'), 'the inline style is not minified');
  assert.ok(!code.includes('ɵɵExternalStylesFeature'), 'a stylesheet is left for the runtime to load');
  assert.deepEqual((await filesIn(dist)).filter((name) => /\.s?css$/.test(name)), []);
});

test('a secondary entry point imports the primary by name', async () => {
  const {dist} = await library();
  const code = await read(dist, 'fesm2022/acme-widgets-testing.mjs');
  // The fixture's tsconfig has no `paths`: the build maps the library's own names to its source.
  assert.ok(code.includes('import { CardComponent } from "@acme/widgets";'), code);
  assert.ok(!code.includes('class CardComponent'), 'the primary is bundled into the secondary');
  // What the primary's component declares reached the secondary's template.
  assert.ok(code.includes('inputs: ["title", "open"]'), code);
  const types = await read(dist, 'types/acme-widgets-testing.d.ts');
  assert.ok(types.includes('import { CounterService } from "@acme/widgets";'), types);
  assert.ok(types.includes('export declare function resetCounter(counter: CounterService): void;'), types);
});

test('the declarations carry what a consumer compiles against', async () => {
  const {dist} = await library();
  const types = await read(dist, 'types/acme-widgets.d.ts');
  // One file, with nothing relative left in it.
  assert.ok(!/from ["']\./.test(types), 'imports a relative file');
  const squeezed = types.replace(/\s+/g, ' ').replaceAll("'", '"');
  assert.ok(
    squeezed.includes(
      'static ɵcmp: i0.ɵɵComponentDeclaration<CardComponent, "lib-card", never, { "title": { "alias": "title"; "required": true; "isSignal": true; }; "open": { "alias": "open"; "required": false; "isSignal": true; }; }, { "closed": "closed"; }, never, ["*"], true, never>;',
    ),
    types,
  );
  assert.ok(squeezed.includes('static ɵmod: i0.ɵɵNgModuleDeclaration<LegacyModule, [typeof PanelComponent], [typeof CardComponent], [typeof PanelComponent]>;'), types);
  assert.ok(squeezed.includes('static ɵpipe: i0.ɵɵPipeDeclaration<ShoutPipe, "shout", true>;'), types);
  // card.model.ts is only imported for its type, so the bundler never loaded it.
  assert.ok(squeezed.includes('interface CardModel { title: string; open: boolean; }'), types);
  assert.ok(squeezed.includes('model(): CardModel;'), types);
  assert.ok(squeezed.includes('export type { CardModel }'), types);
});

test('an app builds against the package, and its type-check reads the library’s inputs', async () => {
  const {dist} = await library();
  const app = await copyFixture('library-consumer', 'app');
  // In node_modules, like an installed package: the app's build links it, and doesn't compile it.
  await fs.cp(dist, path.join(app, 'node_modules/@acme/widgets'), {recursive: true});
  const {logger, messages} = recordingLogger();
  await build(app, {}, {logger});
  assert.deepEqual(messages, {warnings: [], errors: []});
  const names = (await filesIn(path.join(app, 'dist'))).filter((name) => name.endsWith('.js'));
  const code = (await Promise.all(names.map((name) => read(path.join(app, 'dist'), name)))).join('\n');
  assert.ok(!code.includes('ngDeclare'), 'the library was not linked');
  assert.ok(code.includes('lib-card'), 'the card is not in the bundle');
  assert.ok(code.includes('margin:8px'), "the panel's styles are not in the bundle");

  // `title` is a required string input, which only the package's declarations say.
  const source = await read(app, 'src/app.ts');
  await fs.writeFile(path.join(app, 'src/app.ts'), source.replace('[title]="title"', '[title]="5"'));
  await assert.rejects(build(app, {}, {logger: recordingLogger().logger}), /TS2322[^]*'number' is not assignable to type 'string'/);
});

/**
 * A library's `vite build --watch`, once its first build is written. `edit(what, change, has)`
 * makes a change and resolves with the package's bundle once a build has written one that `has`
 * accepts. `fail(change)` makes one and resolves with the error of the build that follows.
 * Neither waits for good: a file the build doesn't watch starts no build at all.
 */
async function watchLibrary(root, options) {
  const {logger, messages} = recordingLogger();
  // `build()` in fixture.mjs waits for the build, which in watch mode never ends; this is the same
  // builder, kept until the test closes the watcher.
  const builder = await createBuilder({root, cacheDir: path.join(root, '.vite'), configFile: false, logLevel: 'silent', customLogger: logger, plugins: ngp({toolchain, library: true, ...options}), build: {watch: {}}});
  const watcher = await builder.build(builder.environments.client);
  const finished = [];
  let waiting = null;
  watcher.on('event', (event) => {
    if (event.code === 'END' || event.code === 'ERROR') {
      finished.push(event);
      waiting?.();
    }
  });
  /** The next build to finish, or null when none does in ten seconds. */
  const next = async () => {
    if (finished.length === 0) {
      const {promise, resolve} = Promise.withResolvers();
      const timer = setTimeout(resolve, 10_000);
      waiting = resolve;
      await promise;
      clearTimeout(timer);
      waiting = null;
    }
    return finished.shift() ?? null;
  };
  const bundle = () => read(path.join(root, 'dist'), 'fesm2022/acme-widgets.mjs');
  const first = await next();
  if (first?.code !== 'END') {
    await watcher.close();
    assert.fail(`the first build: ${first?.error ?? 'never finished'}`);
  }
  return {
    messages,
    bundle,
    close: () => watcher.close(),
    async edit(what, change, has) {
      finished.length = 0;
      await change();
      // The watcher may report one save twice, so the first build after it needn't be the last.
      for (let builds = 0; ; builds++) {
        const event = await next();
        assert.ok(event, builds === 0 ? `no build followed an edit to ${what}` : `the package has the old ${what}`);
        assert.equal(event.code, 'END', `${event.error}`);
        const code = await bundle();
        if (await has(code)) {
          return code;
        }
      }
    },
    async fail(change) {
      finished.length = 0;
      await change();
      const event = await next();
      assert.equal(event?.code, 'ERROR', 'the build after the change failed');
      return event.error;
    },
  };
}

test('vite build --watch writes an edited template, stylesheet and Sass partial', {timeout: 120_000}, async () => {
  const root = await copyFixture('library', 'watch');
  const file = (name) => path.join(root, 'src/lib', name);
  // An inline style that reads the partial the panel's stylesheet reads.
  const card = await fs.readFile(file('card.component.ts'), 'utf8');
  assert.ok(card.includes('styles: `section { border: 1px solid; }`'));
  await fs.writeFile(file('card.component.ts'), card.replace('styles: `section { border: 1px solid; }`', "styles: `@use './tokens'; section { border: tokens.$panel-gap solid; }`"));
  const watch = await watchLibrary(root, {inlineStyleLanguage: 'scss'});
  try {
    const before = await watch.bundle();
    assert.ok(before.includes('<em>projected</em>') && before.includes('margin:8px') && before.includes('border:4px solid'), 'the first build has the fixture’s panel and card');

    // One file at a time: an edit to any of them has to start a build by itself.
    const template = '<lib-card [title]="heading"><em>edited</em></lib-card>\n';
    const edited = await watch.edit('template', () => fs.writeFile(file('panel.component.html'), template), (code) => code.includes('<em>edited</em>'));
    assert.ok(!edited.includes('<em>projected</em>'));

    const stylesheet = (await fs.readFile(file('panel.component.scss'), 'utf8')).replace('* 2', '* 3');
    await watch.edit('stylesheet', () => fs.writeFile(file('panel.component.scss'), stylesheet), (code) => code.includes(':host em{margin:12px}'));

    // Nothing but Sass reads the partial: the stylesheet and the inline style that import it.
    const restyled = await watch.edit('Sass partial', () => fs.writeFile(file('_tokens.scss'), '$panel-gap: 10px;\n'), (code) => code.includes(':host em{margin:30px}'));
    assert.ok(restyled.includes('border:10px solid'), 'the inline style has the old partial');
    assert.ok(restyled.includes('<em>edited</em>'));
    assert.deepEqual(watch.messages.errors, []);

    // A deleted template fails the build as it fails `vite build`, and the build recovers.
    const error = await watch.fail(() => fs.rm(file('panel.component.html')));
    assert.match(`${error}`, /NG2008: Could not find template file '\.\/panel\.component\.html'/);
    await watch.edit('template', () => fs.writeFile(file('panel.component.html'), template.replace('edited', 'restored')), (code) => code.includes('<em>restored</em>'));
  } finally {
    await watch.close();
  }
});

test('the declarations follow every way to import a file', async () => {
  const root = await copyFixture('library', 'imports');
  const lib = (name, code) => fs.writeFile(path.join(root, 'src/lib', name), code);
  await lib('sizes.ts', 'export const small = 1;\n');
  await lib('color.ts', 'export interface Color { hue: number }\nexport const color = (): Color => ({hue: 1});\n');
  await lib('shape.ts', 'export interface Shape { sides: number }\n');
  await lib('paint.ts', `import {color} from './color';\nexport const paint = color();\nexport type Square = import('./shape').Shape;\n`);
  await fs.appendFile(path.join(root, 'src/public-api.ts'), `\nexport * as sizes from './lib/sizes';\nexport * from './lib/paint';\n`);
  await build(root, {library: true});
  const types = await read(path.join(root, 'dist'), 'types/acme-widgets.d.ts');
  for (const declaration of ['declare const small = 1;', 'interface Color {', 'interface Shape {', 'declare const paint: Color;']) {
    assert.ok(types.includes(declaration), `no ${declaration} in ${types}`);
  }
});

test('vite build --watch writes an edited declaration', {timeout: 120_000}, async () => {
  const root = await copyFixture('library', 'watch-types');
  const file = (name) => path.join(root, 'src/lib', name);
  const types = () => read(path.join(root, 'dist'), 'types/acme-widgets.d.ts');
  const watch = await watchLibrary(root);
  try {
    const service = await fs.readFile(file('counter.service.ts'), 'utf8');
    await watch.edit('service', () => fs.writeFile(file('counter.service.ts'), service.replace('signal(3);', "signal(3);\n  readonly unit = signal('kg');")), (code) => code.includes('kg'));
    assert.match(await types(), /readonly unit: i0\.WritableSignal<string>;/);
    // A second report of that save would start a build that reads the next one too.
    await sleep(1000);
    // Only its type is imported, so the bundle never loads the file.
    const model = await fs.readFile(file('card.model.ts'), 'utf8');
    await watch.edit('model', () => fs.writeFile(file('card.model.ts'), `${model}\n`.replace('{', '{\n  subtitle?: string;')), async () => (await types()).includes('subtitle?: string;'));
    assert.deepEqual(watch.messages.errors, []);
  } finally {
    await watch.close();
  }
});

test('vite build --watch checks a component that is only imported for its type as it is now', {timeout: 120_000}, async () => {
  const root = await copyFixture('library', 'watch-type-only');
  const file = (name) => path.join(root, 'src/lib', name);
  const badge = (options) => `import {Component} from '@angular/core';\n@Component({selector: 'lib-badge', ${options}})\nexport class BadgeComponent { value = 1; }\n`;
  await fs.writeFile(file('badge.component.ts'), badge("template: '{{ value }}'"));
  await fs.writeFile(file('badge.html'), '{{ value }}');
  await fs.appendFile(path.join(root, 'src/public-api.ts'), `\nimport type {BadgeComponent} from './lib/badge.component';\nexport type Badge = BadgeComponent;\n`);
  const watch = await watchLibrary(root);
  try {
    assert.match(`${await watch.fail(() => fs.writeFile(file('badge.component.ts'), badge("template: '{{ inline }}'")))}`, /TS2339[^]*inline/);
    await sleep(1000);
    await watch.edit('component', () => fs.writeFile(file('badge.component.ts'), badge("templateUrl: './badge.html'")), () => true);
    await sleep(1000);
    // The bundle never loads the component, and its template is a file of its own.
    assert.match(`${await watch.fail(() => fs.writeFile(file('badge.html'), '{{ external }}'))}`, /badge\.html[^]*TS2339[^]*external/);
    await sleep(1000);
    assert.match(`${await watch.fail(() => fs.writeFile(file('badge.html'), '<lib-nothing />'))}`, /badge\.html[^]*NG8001/);
  } finally {
    await watch.close();
  }
});

test('vite build --watch writes an inferred type that follows from a file nothing else shows', {timeout: 120_000}, async () => {
  const root = await copyFixture('library', 'watch-inferred');
  const hidden = path.join(root, 'src/hidden.ts');
  const types = () => read(path.join(root, 'dist'), 'types/acme-widgets.d.ts');
  await fs.writeFile(hidden, `export type Hidden = {mode: 'before'};\n`);
  await fs.appendFile(path.join(root, 'src/public-api.ts'), `\nimport type {Hidden} from './hidden';\nexport function mode(value: unknown) { return (value as Hidden).mode; }\n`);
  const watch = await watchLibrary(root);
  try {
    assert.match(await types(), /mode\(value: unknown\): "before";/);
    await watch.edit('hidden type', () => fs.writeFile(hidden, `export type Hidden = {mode: 'after'};\n`), async () => (await types()).includes('"after"'));
  } finally {
    await watch.close();
  }
});

test('a component that only the library\u2019s own code has the type of is checked as any other', async () => {
  for (const [name, template, error, from = './hidden'] of [
    ['element', '<not-a-thing />', /NG8001/],
    ['syntax', '<p></div>', /hidden\.ts[^]*NG5002/],
    ['type', '{{ nothing }}', /TS2339[^]*nothing/],
    ['element-by-name', '<not-a-thing />', /NG8001/, '#hidden'],
    ['type-by-name', '{{ nothing }}', /TS2339[^]*nothing/, '#hidden'],
  ]) {
    const root = await copyFixture('library', `type-only-${name}`);
    // The files that the check has are the entry point and what it leads to, as \u2018ng generate library\u2019 had it.
    const tsconfig = path.join(root, 'tsconfig.lib.json');
    const {include, ...config} = JSON.parse(await fs.readFile(tsconfig, 'utf8'));
    config.compilerOptions.paths = {...config.compilerOptions.paths, '#hidden': ['./src/hidden.ts']};
    await fs.writeFile(tsconfig, JSON.stringify({...config, files: ['src/public-api.ts']}));
    await fs.writeFile(path.join(root, 'src/hidden.ts'), `import {Component} from '@angular/core';\n@Component({selector: 'lib-hidden', template: '${template}'})\nexport class Hidden { label = 'one'; }\n`);
    await fs.writeFile(path.join(root, 'src/between.ts'), `import type {Hidden} from '${from}';\nexport const labelOf = (value: unknown): string => (value as Hidden).label;\n`);
    await fs.appendFile(path.join(root, 'src/public-api.ts'), `\nexport {labelOf} from './between';\n`);
    await assert.rejects(build(root, {library: true}, {logger: recordingLogger().logger}), error, name);
  }
});

test('a component that is only imported for its type leaves no Sass compiler open', async () => {
  const root = await copyFixture('library', 'type-only');
  await fs.writeFile(
    path.join(root, 'src/lib/badge.component.ts'),
    `import {Component} from '@angular/core';
@Component({selector: 'lib-badge', template: '', styles: '$red: red; :host { color: $red; }'})
export class BadgeComponent {}
`,
  );
  await fs.appendFile(path.join(root, 'src/public-api.ts'), `\nimport type {BadgeComponent} from './lib/badge.component';\nexport type Badge = BadgeComponent;\n`);
  // Stands in for sass-embedded, whose compilers are processes: Node waits for an open one.
  const sass = path.join(root, 'node_modules/sass-embedded');
  await fs.mkdir(sass, {recursive: true});
  await fs.writeFile(path.join(sass, 'package.json'), JSON.stringify({name: 'sass-embedded', version: '1.0.0', type: 'module', exports: './index.js'}));
  await fs.writeFile(
    path.join(sass, 'index.js'),
    `import * as sass from ${JSON.stringify(import.meta.resolve('sass'))};
export const info = sass.info;
globalThis.sassCompilers = {open: 0, styles: []};
export async function initAsyncCompiler() {
  const compiler = await sass.initAsyncCompiler();
  sassCompilers.open++;
  return {
    compileStringAsync(source, options) {
      sassCompilers.styles.push(source);
      return compiler.compileStringAsync(source, options);
    },
    async dispose() {
      sassCompilers.open--;
      await compiler.dispose();
    },
  };
}
`,
  );
  await build(root, {library: true, inlineStyleLanguage: 'scss'});
  const {open, styles} = globalThis.sassCompilers;
  assert.ok(styles.some((style) => style.includes('$red')), 'the type-only component was compiled');
  assert.equal(open, 0);
  // An app that imports the type compiles against the same fields as the bundled components'.
  assert.match(await read(path.join(root, 'dist'), 'types/acme-widgets.d.ts'), /ɵɵComponentDeclaration<BadgeComponent, 'lib-badge'/);
});

test('another library that the workspace maps to its source has no part in the declarations', async () => {
  const root = await copyFixture('library', 'neighbor');
  const neighbor = path.join(root, '../library-neighbor-source');
  await fs.rm(neighbor, {recursive: true, force: true});
  await fs.mkdir(neighbor, {recursive: true});
  // TypeScript can't write this function's declaration: the class it returns has a private member.
  await fs.writeFile(path.join(neighbor, 'index.ts'), `export interface Theme { name: string }\nexport function mixin() { return class { private secret = 1; }; }\n`);
  const tsconfig = JSON.parse(await read(root, 'tsconfig.lib.json'));
  tsconfig.compilerOptions.paths = {'@acme/theme': ['../library-neighbor-source/index.ts']};
  await fs.writeFile(path.join(root, 'tsconfig.lib.json'), JSON.stringify(tsconfig));
  const manifest = JSON.parse(await read(root, 'package.json'));
  manifest.peerDependencies['@acme/theme'] = '^1.0.0';
  await fs.writeFile(path.join(root, 'package.json'), JSON.stringify(manifest));
  await fs.appendFile(path.join(root, 'src/public-api.ts'), `\nimport type {Theme} from '@acme/theme';\nexport interface Themed { theme: Theme }\n`);
  await build(root, {library: true, typeCheck: false});
  const types = await read(path.join(root, 'dist'), 'types/acme-widgets.d.ts');
  assert.match(types, /import \{ Theme \} from "@acme\/theme"/);
  assert.ok(!types.includes('mixin'), types);
});

test('the tsconfig `ng generate library` writes builds, with declarationMap on', async () => {
  const root = await copyFixture('library', 'declaration-map');
  const tsconfig = JSON.parse(await read(root, 'tsconfig.lib.json'));
  // TypeScript rejects each of these without `declaration`, which the type-check turns off.
  Object.assign(tsconfig.compilerOptions, {declaration: true, declarationMap: true, declarationDir: 'out-tsc'});
  await fs.writeFile(path.join(root, 'tsconfig.lib.json'), JSON.stringify(tsconfig));
  const {logger, messages} = recordingLogger();
  await build(root, {library: true}, {logger});
  assert.deepEqual(messages, {warnings: [], errors: []});
  assert.ok((await filesIn(path.join(root, 'dist'))).includes('types/acme-widgets.d.ts'));
});

test('class fields compile as the library’s own tsconfig says, not the nearest tsconfig.json', async () => {
  const root = await copyFixture('library', 'class-fields');
  const tsconfig = JSON.parse(await read(root, 'tsconfig.lib.json'));
  tsconfig.compilerOptions.useDefineForClassFields = false;
  await fs.writeFile(path.join(root, 'tsconfig.lib.json'), JSON.stringify(tsconfig));
  // The one Vite finds by itself. It says nothing about class fields.
  await fs.writeFile(path.join(root, 'tsconfig.json'), JSON.stringify({compilerOptions: {target: 'es2022'}}));
  await fs.appendFile(path.join(root, 'src/public-api.ts'), "export * from './lib/late';\n");
  await fs.writeFile(path.join(root, 'src/lib/late.ts'), 'export class Late {\n  readonly size = this.text.length;\n  constructor(private readonly text: string) {}\n}\n');
  await build(root, {library: true}, {logger: recordingLogger().logger});
  const code = await read(path.join(root, 'dist'), 'fesm2022/acme-widgets.mjs');
  // As a class field it would run before the constructor sets `text`, and throw.
  assert.match(code, /this\.text = text;\s+this\.size = this\.text\.length;/);
});

test('component styles get the vendor prefixes their browsers need', async () => {
  const root = await copyFixture('library', 'prefixes');
  await fs.writeFile(path.join(root, 'src/lib/panel.component.scss'), ':host { user-select: none; }\n');
  const bundle = async (config) => {
    await build(root, {library: true}, {logger: recordingLogger().logger, config});
    return read(path.join(root, 'dist'), 'fesm2022/acme-widgets.mjs');
  };
  assert.ok((await bundle({})).includes('styles: [":host{-webkit-user-select:none;user-select:none}\\n"]'));
  assert.ok((await bundle({build: {cssTarget: 'chrome120'}})).includes('styles: [":host{user-select:none}\\n"]'));
});

test('a type error in a file under `files` fails the library build', async () => {
  const root = await copyFixture('library', 'listed-file');
  const tsconfig = JSON.parse(await read(root, 'tsconfig.lib.json'));
  delete tsconfig.include;
  await fs.writeFile(path.join(root, 'tsconfig.lib.json'), JSON.stringify({...tsconfig, files: ['src/checked.ts']}));
  await fs.writeFile(path.join(root, 'src/checked.ts'), "export const checked: number = 'x';\n");
  await assert.rejects(build(root, {library: true}, {logger: recordingLogger().logger}), /src\/checked\.ts[^]*TS2322/);
});

test('`typeRoots` from the tsconfig’s own folder are found', async () => {
  const root = await copyFixture('library', 'type-roots');
  const tsconfig = JSON.parse(await read(root, 'tsconfig.lib.json'));
  Object.assign(tsconfig.compilerOptions, {types: ['size'], typeRoots: ['${configDir}/types']});
  await fs.writeFile(path.join(root, 'tsconfig.lib.json'), JSON.stringify(tsconfig));
  await fs.mkdir(path.join(root, 'types/size'), {recursive: true});
  await fs.writeFile(path.join(root, 'types/size/index.d.ts'), 'declare const SIZE: number;\n');
  await fs.appendFile(path.join(root, 'src/public-api.ts'), '\nexport const size: number = SIZE;\n');
  await build(root, {library: true}, {logger: recordingLogger().logger});
});

test('a type error in a template fails the library build', async () => {
  const root = await copyFixture('library', 'type-error');
  await fs.writeFile(path.join(root, 'src/lib/panel.component.html'), '<lib-card [title]="heading.nope"></lib-card>\n');
  await assert.rejects(build(root, {library: true}, {logger: recordingLogger().logger}), /TS2339[^]*nope/);
  // Off, the build passes: the check is the only thing that reads the template's types.
  await build(root, {library: true, typeCheck: false}, {logger: recordingLogger().logger});
  assert.ok((await filesIn(path.join(root, 'dist'))).includes('types/acme-widgets.d.ts'));
});

test('build.outDir wins over dest, and project names a library in another folder', async () => {
  const root = await copyFixture('library', 'out-dir');
  // The library one folder down, as in a workspace, built from the folder above.
  const folder = path.join(root, 'libs/widgets');
  await fs.mkdir(folder, {recursive: true});
  for (const name of ['src', 'testing', 'assets', 'package.json', 'ng-package.json', 'README.md', 'LICENSE']) {
    await fs.rename(path.join(root, name), path.join(folder, name));
  }
  const tsconfig = JSON.parse(await read(root, 'tsconfig.lib.json'));
  tsconfig.include = ['libs/widgets/**/*.ts'];
  await fs.writeFile(path.join(root, 'tsconfig.lib.json'), JSON.stringify(tsconfig));
  await build(root, {library: {project: 'libs/widgets'}}, {logger: recordingLogger().logger, config: {build: {outDir: 'out/widgets'}}});
  const files = await filesIn(path.join(root, 'out/widgets'));
  for (const name of ['package.json', 'fesm2022/acme-widgets.mjs', 'types/acme-widgets.d.ts', 'testing/package.json', 'assets/note.txt', 'README.md']) {
    assert.ok(files.includes(name), `no ${name} in ${files}`);
  }
  assert.equal(await fs.stat(path.join(folder, 'dist')).catch(() => null), null);
});

test('only the build changes: the dev server and Vitest keep the app plugins', () => {
  const plugins = ngp({toolchain, library: true});
  const applies = (plugin, command) => (typeof plugin.apply === 'function' ? plugin.apply({}, {command, mode: 'production'}) : plugin.apply === undefined || plugin.apply === command);
  assert.deepEqual(plugins.filter((plugin) => applies(plugin, 'build')).map((plugin) => plugin.name), ['vite-plugin-ngp:library']);
  const served = plugins.filter((plugin) => applies(plugin, 'serve')).map((plugin) => plugin.name);
  assert.ok(served.includes('vite-plugin-ngp') && served.includes('vite-plugin-ngp:linker'), `${served}`);
  assert.ok(!served.includes('vite-plugin-ngp:library') && !served.includes('vite-plugin-ngp:optimizer'), `${served}`);
});

/** The fixture's library as `readLibrary` sees it, with `change` applied to its two JSON files. */
async function libraryWith(label, change) {
  const root = await copyFixture('library', label);
  const pkg = JSON.parse(await read(root, 'package.json'));
  const ngPackage = JSON.parse(await read(root, 'ng-package.json'));
  change(pkg, ngPackage);
  await fs.writeFile(path.join(root, 'package.json'), JSON.stringify(pkg));
  await fs.writeFile(path.join(root, 'ng-package.json'), JSON.stringify(ngPackage));
  return {root, library: readLibrary(root)};
}

test('a dependency fails the build unless ng-package.json allows it', async () => {
  const refused = await libraryWith('dependencies', (pkg) => (pkg.dependencies = {lodash: '^4.0.0'}));
  assert.throws(() => packageFiles(refused.library), /lodash is in "dependencies"/);
  await assert.rejects(build(refused.root, {library: true}, {logger: recordingLogger().logger}), /lodash is in "dependencies"/);
  // Refused before anything was compiled or written.
  assert.equal(await fs.stat(path.join(refused.root, 'dist')).catch(() => null), null);

  const allowed = await libraryWith('dependencies-allowed', (pkg, ngPackage) => {
    pkg.dependencies = {lodash: '^4.0.0'};
    ngPackage.allowedNonPeerDependencies = ['^lod'];
  });
  assert.deepEqual(JSON.parse(packageFiles(allowed.library).files.get('package.json')).dependencies, {lodash: '^4.0.0'});
});

test('the manifest keeps the library’s own exports, and its scripts only when asked', async () => {
  const {library: lib} = await libraryWith('exports', (pkg, ngPackage) => {
    pkg.exports = {'./theme.css': './assets/theme.css', '.': {sass: './index.scss', default: './old.js'}};
    pkg.sideEffects = ['*.css'];
    ngPackage.keepLifecycleScripts = true;
    ngPackage.lib.flatModuleFile = 'widgets';
  });
  const {files, warnings} = packageFiles(lib);
  const manifest = JSON.parse(files.get('package.json'));
  assert.deepEqual(manifest.exports['./theme.css'], './assets/theme.css');
  // The library's own condition first, then the generated ones in place of its `default`.
  assert.deepEqual(Object.entries(manifest.exports['.']), [['sass', './index.scss'], ['types', './types/widgets.d.ts'], ['default', './fesm2022/widgets.mjs']]);
  assert.deepEqual(warnings, ['package.json sets the "default" condition of the "." export, and the build replaces it. Unset it']);
  assert.deepEqual(manifest.sideEffects, ['*.css']);
  assert.deepEqual(manifest.scripts, {build: 'x'});
  assert.equal(manifest.module, 'fesm2022/widgets.mjs');
  assert.equal(manifest.devDependencies, undefined);
});

test('assets: a file, a folder, a glob and the long form, and never the package’s own folder', async () => {
  const {root, library: lib} = await libraryWith('assets', (pkg, ngPackage) => {
    ngPackage.assets = ['assets', 'src/lib/_tokens.scss', '*.md', {glob: '**/*.html', input: 'src', output: 'templates'}];
  });
  await fs.mkdir(path.join(root, 'dist/assets'), {recursive: true});
  await fs.writeFile(path.join(root, 'dist/assets/stale.txt'), '');
  await fs.writeFile(path.join(root, 'assets/.gitkeep'), '');
  await fs.writeFile(path.join(root, 'assets/.hidden'), '');
  const copied = new Map(assetFiles(lib));
  assert.deepEqual([...copied.keys()].sort(), ['LICENSE', 'README.md', 'assets/.hidden', 'assets/note.txt', 'src/lib/_tokens.scss', 'templates/lib/panel.component.html', 'testing/README.md']);
  assert.equal(copied.get('templates/lib/panel.component.html'), path.join(root, 'src/lib/panel.component.html'));

  const {library: outside} = await libraryWith('assets-outside', (pkg, ngPackage) => (ngPackage.assets = [{glob: '*', input: '..', output: '.'}]));
  assert.throws(() => assetFiles(outside), /reads from outside the library's folder/);
});

test('a library needs a package.json with a name and an entry file that exists', async () => {
  const unnamed = await copyFixture('library', 'unnamed');
  await fs.writeFile(path.join(unnamed, 'package.json'), '{}');
  assert.throws(() => readLibrary(unnamed), /has to exist and name the package/);

  // Without lib.entryFile, ng-packagr's default.
  const defaults = await copyFixture('library', 'default-entry');
  await fs.writeFile(path.join(defaults, 'ng-package.json'), '{\n  // comments are allowed, as in ng-packagr\n  "dest": "../out",\n}');
  assert.throws(() => readLibrary(defaults), /src[\\/]public_api\.ts, doesn't exist/);
  await fs.rename(path.join(defaults, 'src/public-api.ts'), path.join(defaults, 'src/public_api.ts'));
  const lib = readLibrary(defaults);
  assert.equal(lib.dest, path.resolve(defaults, '../out'));
  assert.deepEqual(lib.entryPoints.map((entry) => [entry.moduleId, entry.flatModuleFile, entry.directory]), [
    ['@acme/widgets', 'acme-widgets', ''],
    ['@acme/widgets/testing', 'acme-widgets-testing', 'testing'],
  ]);
});

test('ng-package.json sets the inline style language, and an option nothing reads is a warning', async () => {
  const {root} = await libraryWith('ng-package-options', (_pkg, ngPackage) => {
    ngPackage.inlineStyleLanguage = 'scss';
    ngPackage.lib.styleIncludePaths = ['src/styles'];
  });
  // Nested, so it only flattens when Sass compiles it.
  const card = path.join(root, 'src/lib/card.component.ts');
  const source = await fs.readFile(card, 'utf8');
  assert.ok(source.includes('styles: `section { border: 1px solid; }`'));
  await fs.writeFile(card, source.replace('styles: `section { border: 1px solid; }`', 'styles: `$gap: 3px; section { h2 { margin: $gap; } }`'));
  const {logger, messages} = recordingLogger();
  await build(root, {library: true}, {logger});
  assert.match(await read(path.join(root, 'dist'), 'fesm2022/acme-widgets.mjs'), /section h2\{margin:3px\}/);
  assert.equal(messages.errors.length, 0);
  assert.equal(messages.warnings.length, 1, `${messages.warnings}`);
  assert.match(messages.warnings[0], /ng-package\.json sets lib\.styleIncludePaths, which a library build with vite-plugin-ngp doesn't read[^]*troubleshooting\/#library-unread-option/);

  // The plugin's own option wins over ng-package.json's.
  await build(root, {library: true, inlineStyleLanguage: 'css'}, {logger: recordingLogger().logger});
  const plain = await read(path.join(root, 'dist'), 'fesm2022/acme-widgets.mjs');
  assert.ok(plain.includes('$gap') && !/section h2\{margin:3px\}/.test(plain), 'the inline style was compiled as Sass');
});
