// After an edit the dev server compiles again what the edit can have changed, and keeps the rest
// (`affected` in src/compiler.ts). Here everything it keeps is compared with what a new compiler
// makes of the same files: code, map, diagnostics and type-check block. Run `pnpm build` first;
// needs an ngp toolchain build with the native engine.

import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import {createRequire} from 'node:module';
import * as path from 'node:path';
import {test} from 'node:test';
import {NgpCompiler} from '../dist/compiler.js';
import {CONTROL_METHODS} from '../dist/output-cache.js';
import {toolchain} from './fixture.mjs';

// Inside the repo, so that the app finds Angular in the repo's node_modules.
const tmp = path.join(import.meta.dirname, '.tmp');
fs.mkdirSync(tmp, {recursive: true});
const skip =
  (process.platform === 'win32' && 'the dev server compiles every stale file again on Windows') ||
  (process.env.NGP_COMPILER === 'full-send' && 'full-send compiles every stale file again');

const component = (name, meta, body = '', extra = '') =>
  `import {Component, Input, Output, EventEmitter} from '@angular/core';\n${extra}@Component({selector: 'app-${name.toLowerCase()}', standalone: false, ${meta}})\nexport class ${name} {\n${body}}\n`;

const CARD = component('Card', `template: '<ng-content select="h2" /><ng-content />'`, `  @Input() size: number | string = 1;\n  @Output() picked = new EventEmitter<number>();\n  open() { return 1; }\n`);
const APP = {
  'src/main.ts': `import {CardModule} from './card.module';\nexport const app = CardModule;\n`,
  'src/card.module.ts': `import {NgModule} from '@angular/core';
import {Card} from './card';
import {Page} from './page';
import {Aside} from './aside';
import {Wrong} from './wrong';
import {Tip, Shout} from './tools';
@NgModule({declarations: [Card, Page, Aside, Wrong, Tip, Shout], exports: [Page]})
export class CardModule {}
`,
  'src/card.ts': CARD,
  'src/page.ts': component('Page', `template: '<app-card [size]="2" (picked)="last = $event"><p tip>{{ "a" | shout }}</p></app-card>'`, `  last = 0;\n`),
  // Uses nothing of the module's.
  'src/aside.ts': component('Aside', `template: '<p>{{ title }}</p>'`, `  title = 'x';\n`),
  // Compiled with a diagnostic.
  'src/wrong.ts': component('Wrong', `template: '<app-card [nope]="1" />'`),
  'src/tools.ts': `import {Directive, Input, Pipe} from '@angular/core';
import {TIP} from './names';
@Directive()
export class Base { @Input() tip = ''; }
@Directive({selector: TIP, standalone: false})
export class Tip extends Base {}
@Pipe({name: 'shout', standalone: false})
export class Shout { transform(value: string) { return value + '!'; } }
`,
  'src/names.ts': `export const TIP = '[tip]';\n`,
};

async function app(t) {
  const root = fs.mkdtempSync(path.join(tmp, 'affected-'));
  const write = (file, text) => {
    fs.mkdirSync(path.dirname(path.join(root, file)), {recursive: true});
    fs.writeFileSync(path.join(root, file), text);
  };
  for (const [file, text] of Object.entries(APP)) {
    write(file, text);
  }
  const tsconfig = path.join(root, 'tsconfig.json');
  const compilerOptions = {target: 'ES2022', module: 'preserve', moduleResolution: 'bundler', experimentalDecorators: true, strict: true};
  write('tsconfig.json', JSON.stringify({compilerOptions, angularCompilerOptions: {strictTemplates: true}, files: ['src/main.ts']}));
  let opened = 0;
  const open = () =>
    NgpCompiler.create({toolchainDir: toolchain, tsconfig, analyzerTsconfig: tsconfig, engine: 'native', compiler: 'hybrid', enableHmr: true, programRecord: path.join(root, `record-${opened++}`)});
  const files = Object.keys(APP).map((file) => path.join(root, file));
  const compile = async (compiler, file) => ({
    output: await compiler.transform(file, fs.readFileSync(file, 'utf8')),
    block: (await compiler.typeCheckBlocks([file])).get(file),
  });
  const compiler = await open();
  t.after(() => {
    compiler.close();
    fs.rmSync(root, {recursive: true});
  });
  const served = new Map();
  for (const file of files) {
    served.set(file, await compile(compiler, file));
  }
  /** Edits a file, compiles again what's affected, and resolves to that, every file checked. */
  const edit = async (name, text) => {
    write(name, text);
    const edited = path.join(root, name);
    const {stale} = await compiler.update(edited, text, 'watcher');
    const affected = new Set([edited, ...(await compiler.affected(edited, stale))]);
    const fresh = await open();
    for (const file of files) {
      if (affected.has(file)) {
        served.set(file, await compile(compiler, file));
      } else {
        served.get(file).block = (await compiler.typeCheckBlocks([file])).get(file);
      }
      assert.deepEqual(served.get(file), await compile(fresh, file), path.basename(file));
    }
    fresh.close();
    return [...affected].filter((file) => file !== edited).map((file) => path.basename(file)).sort();
  };
  /** Edits a file, and the browser asks for it before the watcher says so. */
  edit.unreported = async (name, text) => {
    write(name, text);
    const file = path.join(root, name);
    served.set(file, await compile(compiler, file));
  };
  return edit;
}

test('an edit nobody else can see leaves the other components of the NgModule alone', {skip}, async (t) => {
  const edit = await app(t);
  const rest = ['card.module.ts', 'wrong.ts'];
  const only = (affected, what) => assert.deepEqual(affected.filter((file) => !rest.includes(file)), [], what);
  only(await edit('src/card.ts', `// A line above\n${CARD}`), 'a class that moved');
  only(await edit('src/card.ts', CARD.replace('return 1', 'return 2')), 'a method’s body');
  only(await edit('src/card.ts', CARD.replace('open()', 'close() {}\n  open()')), 'a new public method');
  only(await edit('src/card.ts', CARD), 'and back');
});

test('an edit others can see compiles them again', {skip}, async (t) => {
  const edit = await app(t);
  const page = (affected, what) => assert.ok(affected.includes('page.ts'), what);
  page(await edit('src/card.ts', CARD.replace('app-card', 'app-panel')), 'a selector');
  page(await edit('src/card.ts', CARD), 'and back');
  page(await edit('src/card.ts', CARD.replace('@Input()', `@Input('width')`)), 'an input’s name');
  page(await edit('src/card.ts', CARD.replace('@Input()', '@Input({required: true})')), 'a required input');
  page(await edit('src/card.ts', CARD.replace('@Output() picked', '@Output() chosen')), 'an output');
  page(await edit('src/card.ts', CARD.replace('  open()', `  writeValue() {}\n  registerOnChange() {}\n  registerOnTouched() {}\n  open()`)), 'a form control');
  page(await edit('src/card.ts', CARD.replace('<ng-content />', '')), 'its slots');
  page(await edit('src/card.ts', CARD), 'and back');
  page(await edit('src/names.ts', `export const TIP = '[hint]';\n`), 'a constant in a selector');
  page(await edit('src/names.ts', APP['src/names.ts']), 'and back');
  page(await edit('src/tools.ts', APP['src/tools.ts'].replace(`@Input() tip`, `@Input('tipText') tip`)), 'an inherited input');
  page(await edit('src/tools.ts', APP['src/tools.ts'].replace(`name: 'shout'`, `name: 'yell'`)), 'a pipe’s name');
  page(await edit('src/tools.ts', APP['src/tools.ts']), 'and back');
  await edit('src/card.module.ts', APP['src/card.module.ts'].replace('Aside, Wrong', 'Wrong, Aside'));
});

test('a second edit of the same file is compared with the first', {skip}, async (t) => {
  const edit = await app(t);
  await edit('src/card.ts', CARD.replace('app-card', 'app-panel'));
  assert.deepEqual((await edit('src/card.ts', `// Moved\n${CARD.replace('app-card', 'app-panel')}`)).includes('aside.ts'), false);
  assert.ok((await edit('src/card.ts', CARD)).includes('page.ts'));
});

test('an edit reaches what another edit that nobody reported yet has made stale', {skip}, async (t) => {
  const edit = await app(t);
  await edit.unreported('src/tools.ts', `${APP['src/tools.ts']}// One\n`);
  assert.ok((await edit('src/card.ts', CARD.replace('app-card', 'app-panel'))).includes('page.ts'));
  assert.ok((await edit('src/card.ts', CARD)).includes('page.ts'), 'and the next one');
});

test('Angular asks for no public method besides a form control’s', () => {
  const read = (file) => fs.readFileSync(file, 'utf8');
  const compilerDir = path.dirname(createRequire(import.meta.url).resolve('@angular/compiler/package.json'));
  const preprocessor = path.join(toolchain, 'preprocessor/src');
  const sources = [path.join(compilerDir, 'fesm2022/compiler.mjs'), ...fs.globSync('**/*.js', {cwd: preprocessor}).map((file) => path.join(preprocessor, file))];
  // Handed from the metadata to the compiler, and then looked up by name.
  const uses = sources.flatMap((file) => read(file).split('\n').filter((line) => line.includes('publicMethods')));
  assert.ok(uses.length > 0);
  const asked = uses.flatMap((line) => [...line.matchAll(/publicMethods\.has\('(\w+)'\)/g)].map(([, name]) => name));
  assert.deepEqual([...new Set(asked)].sort(), [...CONTROL_METHODS].sort());
  for (const line of uses.filter((line) => !line.includes('.has('))) {
    assert.match(line.trim(), /^publicMethods: (classMeta\.publicMethods \?\? \[\]|new Set\(decl\.publicMethods \?\? \[\]\)),$/);
  }
});
