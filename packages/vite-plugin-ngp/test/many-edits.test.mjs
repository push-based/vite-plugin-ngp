// Many files that change at once, renames among them, as from a `git switch`. The compiler hears of
// them one by one, and the disk is ahead of it, so ngp's analyzer can forget a module without saying
// so (`confirm` in src/compiler.ts). Whatever a page still has afterwards has to be what a new
// compiler makes. Run `pnpm build` first; needs an ngp toolchain build with the native engine.

import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from './paths.mjs';
import {test} from 'node:test';
import {NgpCompiler} from '../dist/compiler.js';
import {toolchain} from './fixture.mjs';

const tmp = path.join(import.meta.dirname, '.tmp');
fs.mkdirSync(tmp, {recursive: true});

/**
 * Three NgModules, each with two components and everything the one before it exports, and four pages
 * that import one each. `renamed` is a component whose file has another name, and the files in
 * `edited` have one more property in their class.
 */
function app(renamed = '', edited = []) {
  const nameOf = (file) => (file === renamed ? `${file}-b` : file);
  const body = (file) => (edited.includes(file) ? ' more = 1; ' : '');
  const files = {};
  for (const i of [0, 1, 2, 3, 4, 5]) {
    const other = `<x-c${i ^ 1} />`;
    files[nameOf(`c${i}`)] = `import {Component} from '@angular/core';\n@Component({selector: 'x-c${i}', standalone: false, template: '${other}'})\nexport class C${i} {${body(`c${i}`)}}\n`;
  }
  for (const i of [0, 1, 2]) {
    const own = [2 * i, 2 * i + 1];
    const imports = own.map((c) => `import {C${c}} from './${nameOf(`c${c}`)}';\n`).join('') + (i ? `import {M${i - 1}} from './m${i - 1}';\n` : '');
    const [declared, before] = [own.map((c) => `C${c}`).join(), i ? `M${i - 1}` : ''];
    files[`m${i}`] = `import {NgModule} from '@angular/core';\n${imports}@NgModule({declarations: [${declared}], imports: [${before}], exports: [${declared}, ${before}]})\nexport class M${i} {${body(`m${i}`)}}\n`;
  }
  for (const i of [0, 1, 2, 3]) {
    const elements = Array.from({length: 2 * (i % 3) + 2}, (_, c) => `<x-c${c} />`).join('');
    files[`page${i}`] = `import {Component} from '@angular/core';\nimport {M${i % 3}} from './m${i % 3}';\n@Component({selector: 'x-page${i}', imports: [M${i % 3}], template: '${elements}'})\nexport class Page${i} {}\n`;
  }
  files['main'] = Object.keys(files).map((file) => `import './${file}';\n`).join('');
  return Object.fromEntries(Object.entries(files).map(([file, text]) => [`${file}.ts`, text]));
}

const BEFORE = app();
const AFTER = app('c1', ['c0', 'c4', 'm1']);
const GONE = 'c1.ts';
const ORDERS = {
  'the new file, then another component': ['c1-b.ts', 'c4.ts', 'c0.ts', 'm0.ts', 'm1.ts', 'c1.ts', 'main.ts'],
  'the new file, then an NgModule': ['c1-b.ts', 'm1.ts', 'c1.ts', 'c0.ts', 'main.ts', 'm0.ts', 'c4.ts'],
  'the new file last': ['main.ts', 'c0.ts', 'c4.ts', 'm1.ts', 'm0.ts', 'c1-b.ts', 'c1.ts'],
  'the deleted file first': ['c1.ts', 'main.ts', 'c0.ts', 'c1-b.ts', 'm1.ts', 'c4.ts', 'm0.ts'],
  'what imports it first': ['m0.ts', 'main.ts', 'c1-b.ts', 'c0.ts', 'c4.ts', 'm1.ts', 'c1.ts'],
};

for (const [what, order] of Object.entries(ORDERS)) {
  test(`a file renamed with other edits, ${what}, leaves nothing as it was`, async (t) => {
    const root = fs.mkdtempSync(path.join(tmp, 'many-edits-'));
    const at = (file) => path.join(root, 'src', file);
    fs.mkdirSync(path.join(root, 'src'));
    Object.entries(BEFORE).forEach(([file, text]) => fs.writeFileSync(at(file), text));
    const tsconfig = path.join(root, 'tsconfig.json');
    fs.writeFileSync(tsconfig, JSON.stringify({compilerOptions: {target: 'ES2022', module: 'preserve', moduleResolution: 'bundler', strict: true}, files: ['src/main.ts']}));
    const found = [];
    const compilers = [];
    const open = async () => {
      const options = {toolchainDir: toolchain, tsconfig, analyzerTsconfig: tsconfig, engine: 'native', enableHmr: true, programRecord: path.join(root, `record-${compilers.length}`)};
      const compiler = await NgpCompiler.create({...options, onFoundStale: (files) => found.push(...files)});
      compilers.push(compiler);
      return compiler;
    };
    t.after(() => {
      compilers.forEach((compiler) => compiler.close());
      fs.rmSync(root, {recursive: true});
    });
    const compile = async (compiler, file) => {
      const result = await compiler.transform(at(file), fs.readFileSync(at(file), 'utf8'));
      return {code: result?.code, diagnostics: result?.diagnostics};
    };

    const compiler = await open();
    const served = new Map();
    for (const file of Object.keys(BEFORE)) {
      served.set(file, await compile(compiler, file));
    }
    Object.entries(AFTER).forEach(([file, text]) => fs.writeFileSync(at(file), text));
    fs.rmSync(at(GONE));

    // As `hotUpdate` does it.
    for (const file of order) {
      if (!(file in AFTER)) {
        const stale = await compiler.remove(at(file));
        compiler.told(stale);
        stale.forEach((f) => served.delete(path.basename(f)));
        continue;
      }
      const {stale} = await compiler.update(at(file), AFTER[file], 'watcher');
      compiler.keep(stale.filter((f) => f !== at(file)));
      const affected = await compiler.affected(at(file), stale);
      compiler.told(affected);
      [at(file), ...affected].forEach((f) => served.delete(path.basename(f)));
    }
    served.delete(GONE);
    const files = Object.keys(AFTER).map(at);
    const blocks = await compiler.typeCheckBlocks(files);
    found.forEach((file) => served.delete(path.basename(file)));

    const fresh = await open();
    for (const file of Object.keys(AFTER)) {
      const expected = await compile(fresh, file);
      assert.deepEqual(served.get(file) ?? (await compile(compiler, file)), expected, `${file}${served.has(file) ? ', which the page kept' : ''}`);
    }
    assert.deepEqual([...blocks].toSorted(), [...(await fresh.typeCheckBlocks(files))].toSorted());
  });
}
