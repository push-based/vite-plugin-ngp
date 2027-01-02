// A build that runs again analyzes and compiles only what changed (src/kept-program.ts). A module
// wrongly taken for unchanged would leave old code in the build without an error, so after each kind
// of edit the output is compared with a build that has no cache. Run `pnpm build` first.

import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import {createRequire} from 'node:module';
import {availableParallelism} from 'node:os';
import * as path from 'node:path';
import {test} from 'node:test';
import {build as viteBuild} from 'vite';
import {CompilePool} from '../dist/compile-pool.js';
import {NgpCompiler} from '../dist/compiler.js';
import {ngp} from '../dist/index.js';
import {nativeBindingPath} from '../dist/ngp-api.js';
import {build, copyFixture, readOutput, recordingLogger, toolchain} from './fixture.mjs';

const skip = availableParallelism() < 4 && 'needs four cores';

const component = (name, {imports = [], from = '', body = '', selector = `app-${name.toLowerCase()}`, template = `'<p>${name}</p>'`, more = ''} = {}) =>
  `import {Component, Input} from '@angular/core';\n${from}\n@Component({selector: '${selector}', imports: [${imports}], ${template.startsWith("'./") ? 'templateUrl' : 'template'}: ${template}, ${more}})\nexport class ${name} {${body}}\n`;

const APP = {
  'src/main.ts': `import {bootstrapApplication} from '@angular/platform-browser';\nimport {App} from './app';\nbootstrapApplication(App);\n`,
  'src/app.ts': component('App', {
    selector: 'app-root',
    from: `import {Card} from './cards';\nimport {Plain} from './plain';\nimport {Old} from './old.module';`,
    imports: ['Card', 'Plain', 'Old'],
    template: `'<app-card size="1">@if (true) {<h2>a</h2><b>b</b>}</app-card><app-plain /><app-old />'`,
  }),
  'src/cards.ts': `export * from './card';\n`,
  'src/card.ts': component('Card', {template: `'./card.html'`, body: '@Input() size!: string;', more: `styleUrl: './card.css'`}),
  'src/card.html': '<ng-content /><i>{{ size }}</i>',
  'src/card.css': 'i { color: red }',
  'src/plain.ts': component('Plain', {from: `import {LABEL} from './label';`, template: "`<p>${LABEL}</p>`", more: `styles: '@use "./colors"; p { color: colors.$text; }'`}),
  'src/label.ts': `export const LABEL = 'label';\n`,
  'src/_colors.scss': '$text: blue;\n',
  'src/old.ts': `import {Component} from '@angular/core';\n@Component({selector: 'app-old', standalone: false, template: '<p>{{ 1 | shout }}</p>'})\nexport class OldComponent {}\n`,
  'src/shout.ts': `import {Pipe} from '@angular/core';\n@Pipe({name: 'shout'})\nexport class Shout { transform(value: unknown) { return value + '!'; } }\n@Pipe({name: 'whisper'})\nexport class Whisper { transform(value: unknown) { return value + '?'; } }\n`,
  'src/old.module.ts': `import {NgModule} from '@angular/core';\nimport {OldComponent} from './old';\nimport {Shout} from './shout';\n@NgModule({declarations: [OldComponent], imports: [Shout], exports: [OldComponent]})\nexport class Old {}\n`,
  'src/other.ts': component('Other', {body: 'readonly n: number = 1;', template: `'{{ n }}'`}),
};

const options = {inlineStyleLanguage: 'scss'};

async function app(t, label) {
  const root = await copyFixture('ng-build-app', `kept-${label}`);
  await fs.rm(path.join(root, 'src'), {recursive: true});
  const write = async (file, text) => {
    await fs.mkdir(path.dirname(path.join(root, file)), {recursive: true});
    await fs.writeFile(path.join(root, file), text);
  };
  for (const [file, text] of Object.entries(APP)) await write(file, text);
  await write('tsconfig.json', JSON.stringify({...JSON.parse(await fs.readFile(path.join(root, 'tsconfig.json'), 'utf8')), include: ['src'], files: undefined}));
  await write('index.html', '<app-root></app-root><script type="module" src="/src/main.ts"></script>');
  /** The modules each way of compiling was asked for, since the last call. */
  const compiled = [];
  const original = NgpCompiler.prototype.compileFromDisk;
  t.mock.method(NgpCompiler.prototype, 'compileFromDisk', function (file, ...rest) {
    compiled.push(path.basename(file));
    return original.call(this, file, ...rest);
  });
  const opened = t.mock.method(CompilePool, 'open');
  const run = async (more = {}, config = {}) => {
    compiled.length = 0;
    const before = opened.mock.callCount();
    const {logger, messages} = recordingLogger();
    await build(root, {...options, ...more}, {logger, config});
    return {whole: opened.mock.callCount() > before, compiled: [...compiled].sort(), output: await output(root), messages: [...messages.warnings, ...messages.errors].join('\n')};
  };
  return {root, write, run};
}

const output = async (root) => (await readOutput(path.join(root, 'dist'))).sort((a, b) => a.name.localeCompare(b.name));

test('a build with nothing changed compiles nothing', {skip}, async (t) => {
  const {run} = await app(t, 'same');
  const first = await run();
  assert.ok(first.whole);
  const second = await run();
  assert.deepEqual([second.whole, second.compiled], [false, []]);
  assert.deepEqual(second.output, first.output);
  const third = await run();
  assert.deepEqual([third.whole, third.compiled], [false, []], 'and so does the next');
});

test('an edit compiles what follows from it, and gives what a build without the cache gives', {skip}, async (t) => {
  const {run, write} = await app(t, 'edits');
  await run();
  const change = (file, from, to) => [file, APP[file].replace(from, to)];
  const edits = [
    // The app's scope has the card's inputs, and it comes through a file that only exports it.
    ['an input', [change('src/card.ts', '@Input() size', '@Input() size!: string; @Input() more')], ['app.ts', 'card.ts', 'cards.ts', 'main.ts']],
    ['a value a template reads', [change('src/label.ts', `'label'`, `'other'`)], ['app.ts', 'label.ts', 'main.ts', 'plain.ts']],
    ['a template of its own', [change('src/card.html', '<i>', '<i class="a">')], ['card.ts']],
    ['its slots, which tell the app what misses them', [change('src/card.html', '<ng-content />', '<ng-content select="h2" /><ng-content />')], ['app.ts', 'card.ts', 'cards.ts', 'main.ts']],
    ['a stylesheet', [change('src/card.css', 'red', 'green')], ['card.ts']],
    ['a Sass partial an inline style reads', [change('src/_colors.scss', 'blue', 'green')], ['plain.ts']],
    ['what an NgModule lets its component use', [change('src/old.module.ts', 'imports: [Shout]', 'imports: [Whisper]'), change('src/old.ts', 'shout', 'whisper'), ['src/old.module.ts', APP['src/old.module.ts'].replaceAll('Shout', 'Whisper').replace('./shout', './shout')]], ['app.ts', 'main.ts', 'old.module.ts', 'old.ts']],
    ['a new file, and the import of it', [['src/new.ts', component('New')], change('src/cards.ts', './card\';', './card\';\nexport * from \'./new\';')], ['app.ts', 'cards.ts', 'main.ts', 'new.ts']],
  ];
  for (const [what, files, expected] of edits) {
    for (const [file, text] of files) await write(file, text);
    const kept = await run();
    assert.equal(kept.whole, false, what);
    assert.deepEqual(kept.compiled, expected, what);
    const clean = await run({cache: false});
    assert.ok(clean.whole);
    assert.deepEqual(kept.output, clean.output, what);
    assert.equal(/NG8011/.test(kept.messages), /NG8011/.test(clean.messages), what);
    for (const [file] of files) if (APP[file]) await write(file, APP[file]);
    const back = await run();
    assert.equal(back.whole, false, `${what}, undone`);
  }
});

test('what a module can use follows from the NgModule that declares it', {skip}, async (t) => {
  const {run, write} = await app(t, 'module');
  await run();
  // Only the module changed. Its component is the same file and has lost its pipe.
  await write('src/old.module.ts', APP['src/old.module.ts'].replace('imports: [Shout]', 'imports: []'));
  await assert.rejects(run(), /shout/);
});

test('a library that changes, and nothing else', {skip}, async (t) => {
  const {run, write} = await app(t, 'library');
  const declaration = (selector, word) =>
    `import * as i0 from '@angular/core';\nexport declare class Tag { static ɵfac: i0.ɵɵFactoryDeclaration<Tag, never>; static ɵcmp: i0.ɵɵComponentDeclaration<Tag, "${selector}", never, {}, {}, never, never, true, never>; }\nexport declare const WORD: '${word}';\n`;
  const code = (selector, word) =>
    `import * as i0 from '@angular/core';\nexport class Tag {\n  static ɵfac = i0.ɵɵngDeclareFactory({minVersion: '12.0.0', version: '22.0.0', ngImport: i0, type: Tag, deps: [], target: i0.ɵɵFactoryTarget.Component});\n  static ɵcmp = i0.ɵɵngDeclareComponent({minVersion: '14.0.0', version: '22.0.0', type: Tag, isStandalone: true, selector: '${selector}', ngImport: i0, template: 'tag', isInline: true});\n}\nexport const WORD = '${word}';\n`;
  const library = async (...version) => {
    // The declarations come through a file that only exports them, as a package's often do.
    await write('node_modules/tags/index.d.ts', `export * from './tag.js';\n`);
    await write('node_modules/tags/index.js', `export * from './tag.js';\n`);
    await write('node_modules/tags/tag.d.ts', declaration(...version));
    await write('node_modules/tags/tag.js', code(...version));
  };
  await write('node_modules/tags/package.json', JSON.stringify({name: 'tags', version: '1.0.0', type: 'module', exports: {'.': {types: './index.d.ts', default: './index.js'}}}));
  await library('x-tag', 'one');
  await write('src/plain.ts', component('Plain', {from: `import {Tag, WORD} from 'tags';`, imports: ['Tag'], template: '`<p>${WORD}</p><x-tag />`'}));
  await run();
  assert.deepEqual((await run()).compiled, []);
  await library('x-tag', 'two');
  const kept = await run();
  assert.equal(kept.whole, false);
  assert.ok(kept.compiled.includes('plain.ts'));
  assert.deepEqual(kept.output, (await run({cache: false})).output);
  await library('y-tag', 'two');
  await assert.rejects(run(), /'x-tag' is not a known element/);
});

test('an NgModule that nothing imports any more declares nothing', {skip}, async (t) => {
  const {run, write} = await app(t, 'dropped');
  await write('src/main.ts', `${APP['src/main.ts']}import './old';\nimport './old.module';\n`);
  await write('src/app.ts', component('App', {selector: 'app-root'}));
  await run();
  await write('src/main.ts', `${APP['src/main.ts']}import './old';\n`);
  for (let i = 0; i < 2; i++) await assert.rejects(run(), /shout/, `build ${i}`);
});

test('an NgModule in a CommonJS file says what its components can use', {skip}, async (t) => {
  const {run, write, root} = await app(t, 'cts');
  const config = JSON.parse(await fs.readFile(path.join(root, 'tsconfig.json'), 'utf8'));
  await write('tsconfig.json', JSON.stringify({...config, compilerOptions: {...config.compilerOptions, module: 'esnext', moduleResolution: 'bundler'}}));
  await fs.rm(path.join(root, 'src/old.module.ts'));
  await write('src/old.module.cts', APP['src/old.module.ts']);
  await write('src/app.ts', APP['src/app.ts'].replace('./old.module', './old.module.cjs'));
  await run();
  await write('src/old.module.cts', APP['src/old.module.ts'].replace('imports: [Shout]', 'imports: []'));
  await assert.rejects(run(), /No pipe found with name 'shout'/);
});

test('a slot that is commented out is no slot', {skip}, async (t) => {
  const {run, write, root} = await app(t, 'comment');
  const config = JSON.parse(await fs.readFile(path.join(root, 'tsconfig.json'), 'utf8'));
  config.angularCompilerOptions = {...config.angularCompilerOptions, extendedDiagnostics: {checks: {controlFlowPreventingContentProjection: 'error'}}};
  await write('tsconfig.json', JSON.stringify(config));
  await write('src/card.html', '<!--<ng-content select="h2" />--><ng-content />');
  await run();
  await write('src/card.html', '<ng-content select="h2" /><ng-content />');
  await assert.rejects(run(), /NG8011/);
});

test('a slot in quotes that have a > before it is no slot', {skip}, async (t) => {
  const {run, write, root} = await app(t, 'quoted');
  const config = JSON.parse(await fs.readFile(path.join(root, 'tsconfig.json'), 'utf8'));
  config.angularCompilerOptions = {...config.angularCompilerOptions, extendedDiagnostics: {checks: {controlFlowPreventingContentProjection: 'error'}}};
  await write('tsconfig.json', JSON.stringify(config));
  await write('src/card.html', `<p title='> <ng-content select="h2" />'></p><ng-content />`);
  await run();
  await write('src/card.html', '<ng-content select="h2" /><ng-content />');
  await assert.rejects(run(), /NG8011/);
});

test('a slot that is written with an escape is a slot', {skip}, async (t) => {
  const {run, write, root} = await app(t, 'escape');
  const config = JSON.parse(await fs.readFile(path.join(root, 'tsconfig.json'), 'utf8'));
  config.angularCompilerOptions = {...config.angularCompilerOptions, extendedDiagnostics: {checks: {controlFlowPreventingContentProjection: 'error'}}};
  await write('tsconfig.json', JSON.stringify(config));
  const card = (template) => write('src/card.ts', component('Card', {template, body: '@Input() size!: string;'}));
  await card("'before'");
  await run();
  for (const template of [String.raw`'\x3cng-content select="h2" />'`, '`' + String.raw`\u003cng-content select="h2" />` + '`']) {
    await card(template);
    await assert.rejects(run(), /NG8011/, template);
  }
});

test('a templateUrl that is written with an escape is one', {skip}, async (t) => {
  const {run, write, root} = await app(t, 'escaped-key');
  const config = JSON.parse(await fs.readFile(path.join(root, 'tsconfig.json'), 'utf8'));
  config.angularCompilerOptions = {...config.angularCompilerOptions, extendedDiagnostics: {checks: {controlFlowPreventingContentProjection: 'error'}}};
  await write('tsconfig.json', JSON.stringify(config));
  for (const key of [String.raw`templ\u0061teUrl`, String.raw`'templ\x61teUrl'`]) {
    await write('src/card.ts', APP['src/card.ts'].replace('templateUrl', () => key));
    await write('src/card.html', '<ng-content />');
    await run();
    await write('src/card.html', '<ng-content select="h2" /><ng-content />');
    await assert.rejects(run(), /NG8011/, key);
  }
});

test('a replaced template is read from its replacement', {skip}, async (t) => {
  const {run, write} = await app(t, 'replaced-template');
  const options = {fileReplacements: [{replace: 'src/card.html', with: 'src/card.prod.html'}]};
  await write('src/card.prod.html', '<ng-content /><i>one</i>');
  await run(options);
  await write('src/card.prod.html', '<ng-content /><i>two</i>');
  assert.deepEqual((await run(options)).output, (await run({...options, cache: false})).output);
});

test('the type-check covers modules that were not compiled', {skip}, async (t) => {
  const {run, write, root} = await app(t, 'check');
  await run();
  await write('src/card.ts', APP['src/card.ts'].replace('size!: string', 'size!: number'));
  await assert.rejects(run(), /Type 'string' is not assignable to type 'number'/);
  await write('src/card.ts', APP['src/card.ts']);
  // A file that nothing imports is only checked.
  await write('src/other.ts', APP['src/other.ts'].replace('{{ n }}', '{{ missing }}'));
  await assert.rejects(run(), /Property 'missing' does not exist/);
  await write('src/other.ts', APP['src/other.ts'].replace("template: '{{ n }}'", "templateUrl: './other.html'"));
  await write('src/other.html', '{{ n }}');
  await run();
  await write('src/other.html', '{{ missing }}');
  await assert.rejects(run(), /Property 'missing' does not exist/);
  await write('src/other.ts', APP['src/other.ts']);
  await run();
  // A block someone deleted is made again.
  const blocks = path.join(root, '.vite/vite-plugin-ngp/type-check/blocks');
  await fs.rm(blocks, {recursive: true});
  const again = await run();
  assert.equal(again.whole, false);
  assert.ok((await fs.readdir(blocks, {recursive: true})).some((file) => /card.*\.ts$/.test(file)));
});

test('a server build checks no types, and the browser build after it finds the errors', {skip}, async (t) => {
  const {root, run, write} = await app(t, 'server');
  await write('src/card.html', '<i>{{ nope }}</i>');
  const ran = async () => (await fs.readdir(path.join(root, '.vite'), {recursive: true})).some((file) => file.endsWith('.tsbuildinfo'));
  // As `vite build --ssr`: the fixture's `build` runs every environment.
  await viteBuild({root, cacheDir: path.join(root, '.vite'), configFile: false, logLevel: 'silent', plugins: ngp({toolchain, ...options}), build: {ssr: 'src/main.ts'}});
  assert.equal(await ran(), false);
  await assert.rejects(run(), /nope/);
  assert.equal(await ran(), true);
});

test('another option, replacement or tsconfig starts over', {skip}, async (t) => {
  const {run, write, root} = await app(t, 'options');
  await run();
  assert.ok((await run({typeCheck: false})).whole, 'an option');
  await write('src/label.prod.ts', `export const LABEL = 'prod';\n`);
  const fileReplacements = [{replace: 'src/label.ts', with: 'src/label.prod.ts'}];
  assert.ok((await run({fileReplacements})).whole);
  const same = await run({fileReplacements});
  assert.deepEqual([same.whole, same.compiled], [false, []]);
  assert.match(JSON.stringify(same.output), /prod/);
  await write('src/label.prod.ts', `export const LABEL = 'staging';\n`);
  const kept = await run({fileReplacements});
  assert.equal(kept.whole, false);
  assert.match(JSON.stringify(kept.output), /staging/, 'the content of a replacement is followed');
  assert.deepEqual(kept.output, (await run({fileReplacements, cache: false})).output);
  const tsconfig = path.join(root, 'tsconfig.json');
  const config = JSON.parse(await fs.readFile(tsconfig, 'utf8'));
  await run();
  await fs.writeFile(tsconfig, JSON.stringify({...config, angularCompilerOptions: {...config.angularCompilerOptions, preserveWhitespaces: true}}));
  assert.ok((await run()).whole, 'a compiler option');
});

test('an inline style is compared by its CSS, whatever changed it', {skip}, async (t) => {
  const {run} = await app(t, 'styles');
  let color = 'red';
  const css = {preprocessorOptions: {scss: {additionalData: (source) => `${source}\np { background: ${color}; }`}}};
  assert.match(JSON.stringify((await run({}, {css})).output), /red/);
  assert.match(JSON.stringify((await run({}, {css})).output), /red/);
  // The function reads as it did, and does something else.
  color = 'lime';
  assert.match(JSON.stringify((await run({}, {css})).output), /lime|#0f0/);
  assert.match(JSON.stringify((await run({}, {css})).output), /lime|#0f0/);
});

for (const ahead of [0, 60_000]) test(`a build keeps nothing when a file changed while it ran${ahead ? ', on a disk with a clock behind' : ''}`, {skip}, async (t) => {
  const {run, write} = await app(t, `changed-${ahead}`);
  const {now} = Date;
  t.mock.method(Date, 'now', () => now() + ahead);
  const open = CompilePool.open;
  t.mock.method(CompilePool, 'open', async (...args) => {
    const pool = await open(...args);
    await write('src/label.ts', APP['src/label.ts'].replace(`'label'`, `'late'`));
    return pool;
  }, {times: 1});
  await run();
  const next = await run();
  assert.ok(next.whole);
  assert.match(JSON.stringify(next.output), /late/);
});

test('closures: imports are followed, and import() is not', {skip}, async (t) => {
  const {root, write} = await app(t, 'closures');
  const {ProgramFiles, hashFiles} = createRequire(import.meta.url)(nativeBindingPath(toolchain));
  const tsconfig = path.join(root, 'tsconfig.lazy.json');
  await write('tsconfig.lazy.json', JSON.stringify({extends: './tsconfig.json', files: ['src/start.ts'], include: []}));
  await write('src/start.ts', `import type {A} from './a';\nexport const load = () => import('./lazy');\nexport type B = import('./b').B;\nexport type {A};\n`);
  await write('src/a.ts', `export interface A {}\n`);
  await write('src/b.ts', `import './cycle';\nexport interface B {}\n`);
  await write('src/cycle.ts', `import './b';\n`);
  await write('src/lazy.ts', `export {};\n`);
  await write('src/url.ts', `import {Component} from '@angular/core';\nconst url = './a.html';\n@Component({templateUrl: url})\nexport class Url {}\n`);
  const closures = async (extra = []) => {
    const program = new ProgramFiles(tsconfig, path.join(root, 'lazy.program'));
    await program.read();
    const {files, hashes, reached} = await program.closures(extra, []);
    program.close();
    return Object.fromEntries(files.map((file, i) => [path.basename(file, '.ts'), {hash: hashes.toString('hex', i * 16, i * 16 + 16), reached: reached[i]}]));
  };
  /** The modules with another closure once `file` has another text. */
  const changed = async (file, text) => {
    const before = await closures();
    await write(file, text ?? `${await fs.readFile(path.join(root, file), 'utf8')}export const more = 1;\n`);
    const after = await closures();
    return Object.keys(after).filter((name) => after[name].hash !== before[name].hash).sort();
  };
  assert.deepEqual(await changed('src/lazy.ts'), ['lazy']);
  assert.deepEqual(await changed('src/a.ts'), ['a', 'start']);
  assert.deepEqual(await changed('src/b.ts'), ['b', 'cycle', 'start']);
  assert.deepEqual(await changed('src/start.ts'), ['start']);
  // What only the module itself can see.
  const b = (body, more = '') => `import './cycle';\nexport interface B {}\n@Component({template: '${more}'})\nexport class Base {\n  label = 'a b';\n  constructor() { this.sum = signal(1); }\n  method(a: string) { ${body} }\n}\n`;
  const SAME = ['b'];
  const ALL = ['b', 'cycle', 'start'];
  assert.deepEqual(await changed('src/b.ts', b('let c = 1; return c;')), ALL);
  assert.deepEqual(await changed('src/b.ts', b(`let c = "{ '"; /* } */ return c + 1;`)), SAME, 'a body');
  assert.deepEqual(await changed('src/b.ts', b('a();')), SAME, 'a statement that is no return');
  assert.deepEqual(await changed('src/b.ts', b('a();').replaceAll('  ', '\t').replace('export class', '// it\'s a "comment"\nexport   class')), SAME, 'comments and layout');
  assert.deepEqual(await changed('src/b.ts', b('a();', '<p>text</p>')), SAME, 'a template');
  // What others can.
  assert.deepEqual(await changed('src/b.ts', b('a();', '<p>text</p><ng-content select="a" />')), ALL, 'a slot');
  assert.deepEqual(await changed('src/b.ts', b('a();', '<!-- <ng-content select="a" /> -->')), ALL, 'a slot in a comment');
  assert.deepEqual(await changed('src/b.ts', b('a();', '<!-- --><ng-content select="a" />')), ALL, 'the same tags, and another slot');
  assert.deepEqual(await changed('src/b.ts', b('return a;')), ALL, 'a return the compiler can evaluate');
  assert.deepEqual(await changed('src/b.ts', b('return a + a;')), ALL);
  assert.deepEqual(await changed('src/b.ts', b('a();')), ALL);
  assert.deepEqual(await changed('src/b.ts', b('a();').replace('signal(1)', '1')), ALL, 'a constructor');
  assert.deepEqual(await changed('src/b.ts', b('a();').replace('signal(1)', '1').replace(`'a b'`, `'a  b'`)), ALL, 'white space in a string');

  const {url, start} = await closures([path.join(root, 'src/url.ts')]);
  assert.match(url.hash, /^0+$/, 'a template it can not name');
  assert.deepEqual([url.reached, start.reached], [0, 1]);

  const file = path.join(root, 'src/a.ts');
  const [one] = [await hashFiles([file, `${file}x`], null)];
  assert.notEqual(one.toString('hex', 0, 16), '0'.repeat(32));
  assert.equal(one.toString('hex', 16), '0'.repeat(32), 'one that is not there');
  assert.equal(await hashFiles([file], Date.now() - 60_000), null, 'changed since');
  assert.ok(await hashFiles([file], Date.now() + 60_000));
});

test('closures: a template is read again once it changes, reported or not', {skip}, async (t) => {
  const {root, write} = await app(t, 'closures-slots');
  const {ProgramFiles} = createRequire(import.meta.url)(nativeBindingPath(toolchain));
  await write('tsconfig.slots.json', JSON.stringify({extends: './tsconfig.json', files: ['src/box.ts'], include: []}));
  await write('src/box.ts', `import {Component} from '@angular/core';\n@Component({selector: 'x-box', templateUrl: './box.html'})\nexport class Box {}\n`);
  await write('src/box.html', '<ng-content select="a" />');
  const open = async () => {
    const program = new ProgramFiles(path.join(root, 'tsconfig.slots.json'), path.join(root, 'slots.program'));
    await program.read();
    return program;
  };
  const hashOf = async (program) => (await program.closures([], [])).hashes.toString('hex');
  const fresh = async () => {
    const program = await open();
    const hash = await hashOf(program);
    program.close();
    return hash;
  };
  // A change within two seconds could leave the same time behind, so until then it's always read.
  await new Promise((resolve) => setTimeout(resolve, 2100));
  const program = await open();
  const first = await hashOf(program);
  assert.equal(await hashOf(program), first);
  // As long as before.
  await write('src/box.html', '<ng-content select="b" />');
  const second = await hashOf(program);
  assert.notEqual(second, first);
  assert.equal(second, await fresh());
  await write('src/box.html', '<ng-content select="a" />');
  assert.equal(await hashOf(program), first);
  await fs.rm(path.join(root, 'src/box.html'));
  assert.match(await hashOf(program), /^0+$/, 'one that is gone');
  program.close();
});

test('closures: after an edit, those that are another come out as from scratch', {skip}, async (t) => {
  const {root, write} = await app(t, 'closures-edits');
  const {ProgramFiles} = createRequire(import.meta.url)(nativeBindingPath(toolchain));
  await write('tsconfig.edits.json', JSON.stringify({extends: './tsconfig.json', files: ['src/page.ts'], include: []}));
  const page = (body, more = '') => `import {Component} from '@angular/core';\nimport {Box} from './box';\n${more}@Component({selector: 'x-page', imports: [Box], template: ''})\nexport class Page {\n  go() { ${body} }\n}\n`;
  const box = (body, url = './box.html') => `import {Component} from '@angular/core';\n@Component({selector: 'x-box', templateUrl: '${url}'})\nexport class Box {\n  go() { ${body} }\n}\n`;
  const files = {'src/page.ts': page('one();'), 'src/box.ts': box('one();'), 'src/box.html': '<p><ng-content /></p>', 'src/other.html': '<p></p>', 'src/late.ts': 'export const late = 1;\n'};
  for (const [file, text] of Object.entries(files)) {
    await write(file, text);
  }
  const open = async () => {
    const program = new ProgramFiles(path.join(root, 'tsconfig.edits.json'), path.join(root, 'edits.program'));
    await program.read();
    return program;
  };
  const asMap = ({files, hashes}) => new Map(files.map((file, i) => [path.basename(file), hashes.toString('hex', i * 16, i * 16 + 16)]));
  const program = await open();
  assert.equal(await program.changedClosures(), null, 'before any were made');
  // A template's tags are only known once its last change is two seconds old.
  await new Promise((resolve) => setTimeout(resolve, 2100));
  let all = asMap(await program.closures([], []));
  /** What the program says of an edit, checked against one that's read from scratch. */
  const edit = async (file, content) => {
    await write(file, content);
    program.updateFileContent([{filePath: path.join(root, file), content}]);
    const changed = await program.changedClosures();
    const now = changed ? new Map([...all, ...asMap(changed)]) : asMap(await program.closures([], []));
    const fresh = await open();
    assert.deepEqual(now, asMap(await fresh.closures([], [])), `${file}: ${content}`);
    fresh.close();
    all = changed ? all : now;
    return changed && [...asMap(changed).keys()].sort();
  };
  assert.deepEqual((await program.changedClosures()).files, []);
  assert.deepEqual(await edit('src/box.ts', box('two();')), ['box.ts'], 'a body');
  assert.deepEqual(await edit('src/page.ts', page('two();')), ['box.ts', 'page.ts'], 'another, and still the first');
  assert.deepEqual(await edit('src/box.ts', box('one();')), ['page.ts'], 'back again');
  assert.deepEqual(await edit('src/box.html', '<b><ng-content /></b>'), ['page.ts'], 'a template with the same slots');
  assert.equal(await edit('src/box.html', '<b><ng-content select="b" /></b>'), null, 'another slot');
  assert.deepEqual(await edit('src/box.ts', box('one();', './other.html')), ['box.ts', 'page.ts'], 'another template');
  assert.deepEqual(await edit('src/box.ts', box('one();', './none.html')), ['box.ts', 'page.ts'], 'one that is not there');
  assert.equal(await edit('src/none.html', '<ng-content />'), null, 'and now it is');
  assert.deepEqual(await edit('src/box.ts', box('one();', './other.html')), ['box.ts', 'page.ts']);
  assert.deepEqual(await edit('src/box.ts', box('return 1;', './other.html')), ['box.ts', 'page.ts'], 'what others can read');
  assert.deepEqual(await edit('src/box.ts', box('return 1;', './other.html') + '// more\n'), ['box.ts', 'page.ts']);
  assert.equal(await edit('src/page.ts', page('two();', `import './late';\n`)), null, 'another import');
  assert.deepEqual(await edit('src/page.ts', page('one();', `import './late';\n`)), ['page.ts']);
  await fs.rm(path.join(root, 'src/late.ts'));
  program.invalidateFiles([{filePath: path.join(root, 'src/late.ts'), updateType: 1}]);
  assert.equal(await program.changedClosures(), null, 'a file that is gone');
  program.close();
});

test('closures: after any edits to files that import each other and NgModules, those that are another come out as from scratch', {skip}, async (t) => {
  const {root, write} = await app(t, 'closures-graph');
  const {ProgramFiles} = createRequire(import.meta.url)(nativeBindingPath(toolchain));
  await write('tsconfig.graph.json', JSON.stringify({extends: './tsconfig.json', files: [], include: ['src/graph/*.ts']}));
  // The same numbers each time, so a failure comes back.
  let seed = 7;
  const upTo = (count) => (seed = (seed * 48271) % 2147483647) % count;
  const COUNT = 24;
  const files = Array.from({length: COUNT}, (_, nth) => ({nth, imports: [upTo(COUNT), upTo(COUNT)], kind: upTo(4), value: 0, body: 0, url: 'a'}));
  const textOf = ({nth, imports, kind, value, body, url}) =>
    `import {Component, Directive, NgModule} from '@angular/core';\n` +
    [...new Set(imports)].filter((other) => other !== nth).map((other) => `import {C${other}} from './f${other}';\n`).join('') +
    `export const v${nth} = ${value};\n` +
    [
      `@NgModule({declarations: [${imports.filter((other) => other !== nth).map((other) => `C${other}`)}]})\n`,
      `@Directive({selector: 'd${nth}', standalone: false})\n`,
      `@Component({selector: 'c${nth}', templateUrl: './${url}.html'})\n`,
      '',
    ][kind] +
    `export class C${nth} {\n  go() { return void ${body}; }\n}\n`;
  await write('src/graph/a.html', '<ng-content />');
  await write('src/graph/b.html', '<p></p>');
  for (const file of files) {
    await write(`src/graph/f${file.nth}.ts`, textOf(file));
  }
  await new Promise((resolve) => setTimeout(resolve, 2100));
  const open = async () => {
    const program = new ProgramFiles(path.join(root, 'tsconfig.graph.json'), path.join(root, 'graph.program'));
    await program.read();
    return program;
  };
  const asMap = ({files, hashes}) => new Map(files.map((file, i) => [path.basename(file), hashes.toString('hex', i * 16, i * 16 + 16)]));
  const program = await open();
  const all = asMap(await program.closures([], []));
  const changes = [(file) => file.value++, (file) => file.body++, (file) => (file.url = file.url === 'a' ? 'b' : 'a'), (file) => (file.kind = upTo(4)), (file) => (file.imports[upTo(2)] = upTo(COUNT))];
  for (let step = 0; step < 120; step++) {
    // Some saves come in pairs.
    for (let n = 0; n <= step % 2; n++) {
      const file = files[upTo(COUNT)];
      changes[upTo(changes.length)](file);
      await write(`src/graph/f${file.nth}.ts`, textOf(file));
      program.updateFileContent([{filePath: path.join(root, `src/graph/f${file.nth}.ts`), content: textOf(file)}]);
    }
    const changed = await program.changedClosures();
    const fresh = await open();
    assert.deepEqual(new Map([...all, ...asMap(changed)]), asMap(await fresh.closures([], [])), `step ${step}`);
    fresh.close();
  }
  program.close();
});

test('closures: a program read without the libraries has the same ones, and the record waits for them', {skip}, async (t) => {
  const {root, write} = await app(t, 'closures-partial');
  const {ProgramFiles} = createRequire(import.meta.url)(nativeBindingPath(toolchain));
  const record = path.join(root, 'partial.program');
  const isRecorded = () => fs.access(record).then(() => true, () => false);
  const open = async (file, isPartial) => {
    const program = new ProgramFiles(path.join(root, 'tsconfig.json'), file);
    await program.read(isPartial);
    return program;
  };
  const closuresOf = async (program) => {
    const {files, hashes, reached} = await program.closures([], []);
    return files.map((file, i) => `${path.relative(root, file)} ${hashes.toString('hex', i * 16, i * 16 + 16)} ${reached[i]}`).sort();
  };
  // A template's slots are only known once its last change is two seconds old.
  await new Promise((resolve) => setTimeout(resolve, 2100));
  const whole = await open(path.join(root, 'whole.program'), false);
  const expected = await closuresOf(whole);
  whole.close();
  assert.ok(expected.length > 8);

  const partial = await open(record, true);
  assert.deepEqual(partial.entryPoints().map((file) => path.basename(file)), ['old.module.ts']);
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(await isRecorded(), false, 'before the libraries are read');
  assert.deepEqual(await partial.changedSince(Date.now() + 60_000), []);
  assert.deepEqual(await closuresOf(partial), expected);
  for (let i = 0; i < 200 && !(await isRecorded()); i++) await new Promise((resolve) => setTimeout(resolve, 20));
  partial.close();
  const again = await open(record, true);
  assert.deepEqual(await closuresOf(again), expected, 'from the record');
  // One of a library counts, from the record too.
  const since = await again.changedSince(0);
  assert.ok(since.some((file) => file.endsWith('.d.ts')));
  again.close();

  // An edit that comes first.
  await fs.rm(record);
  const edited = await open(record, true);
  const text = `${APP['src/label.ts']}import '@angular/common';\n`;
  await write('src/label.ts', text);
  edited.updateFileContent([{filePath: path.join(root, 'src/label.ts'), content: text}]);
  const fresh = await open(path.join(root, 'fresh.program'), false);
  assert.deepEqual(await closuresOf(edited), await closuresOf(fresh));
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(await isRecorded(), false, 'what was read is no longer all from one moment');
  fresh.close();
  edited.close();
});
