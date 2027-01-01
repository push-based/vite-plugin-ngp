// The app and the page that the tests of a dev server's start share (kept-session.test.mjs,
// start-threads.test.mjs). Each test file is a process of its own, and gets a folder of its own.

import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {NgpCompiler} from '../dist/compiler.js';
import {OutputCache} from '../dist/output-cache.js';
import {ServerActivity} from '../dist/type-check.js';
import {toolchain} from './fixture.mjs';

const tmp = path.join(import.meta.dirname, '.tmp');
fs.mkdirSync(tmp, {recursive: true});
export const skip = process.platform === 'win32' && 'the native engine reads the whole program on Windows';

export const component = (name, more, body = '', imports = '') =>
  `import {Component, Input} from '@angular/core';\n${imports}@Component({selector: 'x-${name.toLowerCase()}', ${more}})\nexport class ${name} {${body}}\n`;

export const APP = {
  'src/main.ts': `import {Shell} from './shell';\nexport const app = Shell;\n`,
  'src/shell.ts': component('Shell', `imports: [ListModule, Card], templateUrl: './shell.html'`, '', `import {Card} from './card';\nimport {ListModule} from './list.module';\n`),
  // With a warning, which follows from the slot in another component's template.
  'src/shell.html': `<x-card [size]="1">@if (true) {<b>in</b><b>to</b>}</x-card><x-list />\n`,
  // Standalone, with a slot, and a style that reads another file.
  'src/card.ts': component('Card', `templateUrl: './card.html', styles: ['@use palette;']`, ` @Input() size = 0; `),
  'src/card.html': `<i>{{ size }}</i><ng-content select="b" />\n`,
  'src/palette.txt': `b { color: red }`,
  // Declared by an NgModule, which sets their scope.
  'src/list.module.ts': `import {NgModule} from '@angular/core';\nimport {Item} from './item';\nimport {List} from './list';\nimport {Mark} from './mark';\nimport {MoreModule} from './more.module';\n@NgModule({declarations: [List, Item, Mark], imports: [MoreModule], exports: [List]})\nexport class ListModule {}\n`,
  'src/list.ts': component('List', `standalone: false, templateUrl: './list.html'`, ` names = ['a']; `),
  'src/list.html': `<x-item mark *ngFor="let name of names" [name]="name" />\n`,
  'src/item.ts': component('Item', `standalone: false, template: '{{ name }} ' + TITLE`, ` @Input() name = ''; `, `import {TITLE} from './title';\n`),
  'src/title.ts': `import {WORD} from './word';\nexport const TITLE = WORD + '!';\n`,
  'src/word.ts': `export const WORD = 'hello';\n`,
  'src/more.module.ts': `import {NgModule} from '@angular/core';\nimport {More, Rest} from './more';\n@NgModule({declarations: [More, Rest], exports: [More]})\nexport class MoreModule {}\n`,
  'src/more.ts': `import {Directive} from '@angular/core';\n@Directive({selector: '[more]', standalone: false})\nexport class More {}\n@Directive({selector: '[rest]', standalone: false})\nexport class Rest {}\n`,
  'src/mark.ts': `import {Directive} from '@angular/core';\n@Directive({selector: '[mark]', standalone: false})\nexport class Mark {}\n`,
};

export const root = path.join(tmp, `session-${process.pid}`);
export const at = (file) => path.join(root, file);
export const MODULES = Object.keys(APP).filter((file) => file.endsWith('.ts'));
export const cache = () => new OutputCache(at('cache'), 'test');
export const save = (file, text) => {
  fs.mkdirSync(path.dirname(at(file)), {recursive: true});
  text === null ? fs.rmSync(at(file)) : fs.writeFileSync(at(file), text);
};

/** What `inlineStyleLanguage` does, with a file it reads. */
const preprocessInlineStyle = async ({css}) =>
  css.includes('palette') ? {css: fs.readFileSync(at('src/palette.txt'), 'utf8'), dependencies: [at('src/palette.txt')]} : {css, dependencies: []};

export async function open(options = {}) {
  const tsconfig = at('tsconfig.json');
  return NgpCompiler.create({toolchainDir: toolchain, engine: 'native', tsconfig, analyzerTsconfig: tsconfig, enableHmr: true, programRecord: at('cache/app.program'), preprocessInlineStyle, ...options});
}
export const openServer = async () => {
  // A file as young as the server could have changed after it was read.
  await sleep(20);
  return open({cache: cache(), activity: new ServerActivity(1000)});
};

/** What Vite has of each module. */
export class Page {
  modules = new Map();

  /** `plugin` is what another Vite plugin makes of a module before ngp has it. */
  constructor(compiler, isPart = false, plugin = (file, code) => code) {
    this.compiler = compiler;
    this.isPart = isPart;
    this.plugin = plugin;
  }

  async load(files = MODULES.filter((file) => fs.existsSync(at(file)))) {
    await Promise.all(
      files.map(async (file) => {
        const result = await this.compiler.transform(at(file), this.plugin(file, fs.readFileSync(at(file), 'utf8')));
        const {cached, ...rest} = result ?? {};
        this.modules.set(file, rest);
      }),
    );
    return this;
  }

  /** An edit, as `hotUpdate` handles it. */
  async edit(file, text) {
    save(file, text);
    let stale;
    if (file.endsWith('.txt')) {
      stale = this.compiler.inlineStyleOwners(at(file));
    } else if (text === null) {
      stale = await this.compiler.remove(at(file));
      this.modules.delete(file);
    } else {
      ({stale} = await this.compiler.update(at(file), text, 'watcher'));
      stale = file.endsWith('.ts') ? [...(await this.compiler.affected(at(file), stale)), at(file)] : [...stale, await this.compiler.componentForTemplate(at(file))];
    }
    const names = [...new Set(stale)].filter(Boolean).map((path_) => path.relative(root, path_)).filter((name) => fs.existsSync(at(name)));
    // Vite asks again for what it has, so a file outside the page isn't compiled.
    await this.load(names.filter((name) => this.modules.has(name) || !this.isPart));
    return names;
  }

  async contents() {
    const files = [...this.modules.keys()].sort();
    const blocks = await this.compiler.typeCheckBlocks(files.map(at));
    return Object.fromEntries(files.map((file) => [file, {...this.modules.get(file), block: blocks.get(at(file)) ?? null}]));
  }

  /** Without what the page has it from. */
  async isFresh(message) {
    const fresh = await open();
    try {
      assert.deepEqual(await this.contents(), await (await new Page(fresh).load()).contents(), message);
    } finally {
      fresh.close();
    }
  }
}

export const servedAsKept = ({session}) => [...session.served].map((file) => path.relative(root, file)).sort();

/** Runs a server until it has kept its page. */
export async function keep(compiler, files, plugin) {
  const page = await new Page(compiler, false, plugin).load(files);
  const {keeper} = compiler;
  for (let i = 0; i < 200 && keeper.running; i++) {
    await sleep(100);
  }
  assert.ok(!keeper.running, 'the server never got quiet');
  return page;
}

export function restoreApp() {
  for (const [file, text] of Object.entries(APP)) {
    if (!fs.existsSync(at(file)) || fs.readFileSync(at(file), 'utf8') !== text) {
      save(file, text);
    }
  }
}

export function writeApp() {
  Object.entries(APP).forEach(([file, text]) => save(file, text));
  save('tsconfig.json', JSON.stringify({compilerOptions: {target: 'es2022', module: 'preserve', moduleResolution: 'bundler', strict: true}, files: ['src/main.ts']}));
}

/** Each is the first edit after a start, which is when the analyzer knows nothing. `changes` are modules it has to report. */
export const EDITS = {
  'a comment': {file: 'src/card.ts', edit: (text) => `// one\n${text}`, changes: ['src/card.ts']},
  'an input under another name': {file: 'src/card.ts', edit: (text) => text.replaceAll('size', 'width'), changes: ['src/card.ts', 'src/shell.ts']},
  'another selector in an NgModule': {file: 'src/item.ts', edit: (text) => text.replace('x-item', 'y-item'), changes: ['src/item.ts', 'src/list.ts']},
  'a constant two files away from the decorator': {file: 'src/word.ts', edit: (text) => text.replace('hello', 'bye'), changes: ['src/item.ts']},
  'a declaration less in an NgModule': {file: 'src/list.module.ts', edit: (text) => text.replace(', Mark]', ']'), changes: ['src/list.module.ts']},
  'an export more in an NgModule that another imports': {file: 'src/more.module.ts', edit: (text) => text.replace('[More]', '[More, Rest]'), changes: ['src/more.module.ts', 'src/list.module.ts']},
  'a directive that becomes standalone': {file: 'src/mark.ts', edit: (text) => text.replace('false', 'true'), changes: ['src/mark.ts']},
  'a template': {file: 'src/list.html', edit: (text) => `${text}<x-item [name]="names[0]" />`, changes: ['src/list.ts']},
  'a template with an error': {file: 'src/card.html', edit: (text) => `${text}{{ none }`, changes: ['src/card.ts']},
  'a file that an inline style reads': {file: 'src/palette.txt', edit: () => 'b { color: blue }', changes: ['src/card.ts']},
  'a deleted file': {file: 'src/title.ts', edit: () => null, changes: ['src/item.ts']},
};
