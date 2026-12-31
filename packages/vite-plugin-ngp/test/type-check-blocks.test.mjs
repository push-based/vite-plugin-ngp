// Type-check blocks in one folder (decision 149 in docs/decisions.md): their relative imports become
// absolute, in ngp's own lines and in a component's source that a block repeats.
// Run `pnpm build` first; the end-to-end test needs an ngp toolchain build.

import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {NgpCompiler} from '../dist/compiler.js';
import {TypeChecker} from '../dist/type-check.js';
import {blockPathIn, withAbsoluteImports} from '../dist/type-check-blocks.js';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const toolchainDir = process.env.NGP_TOOLCHAIN ?? path.join(repo, 'toolchain/out');

test('two components with the same file name have a block each', () => {
  const [a, b] = ['/app/a/list.component.ts', '/app/b/list.component.ts'].map((file) => blockPathIn('/blocks', file));
  assert.match(a.split(path.sep).join('/'), /^\/blocks\/list\.component\.[0-9a-f]{16}\.ngtypecheck\.ts$/);
  assert.notEqual(a, b);
});

test('makes every kind of relative import absolute, and nothing else', {skip: process.platform === 'win32'}, () => {
  const text = [
    "import * as i0 from './app';",
    "import * as i1 from '../shared';",
    "import * as i2 from '@angular/core';",
    "import {a, type B} from './a';",
    'import "./side-effect";',
    "import old = require('./old');",
    "export * from '.';",
    "export {c} from '..';",
    "type D = import('./d').D;",
    "type E = typeof import(/* why */ '../e');",
    "const f = () => import('./f');",
    "declare module './g' {}",
    "const text = `import * as i0 from './app'; import './text'`;",
    "// import {no} from './comment';",
    "const é = 'ü'; export {h} from './h';",
  ].join('\n');
  assert.deepEqual(withAbsoluteImports(text, '/src/app/app.ts').split('\n'), [
    'import * as i0 from "/src/app/app";',
    'import * as i1 from "/src/shared";',
    "import * as i2 from '@angular/core';",
    'import {a, type B} from "/src/app/a";',
    'import "/src/app/side-effect";',
    'import old = require("/src/app/old");',
    'export * from "/src/app/";',
    'export {c} from "/src/";',
    'type D = import("/src/app/d").D;',
    'type E = typeof import(/* why */ "/src/e");',
    'const f = () => import("/src/app/f");',
    'declare module "/src/app/g" {}',
    "const text = `import * as i0 from './app'; import './text'`;",
    "// import {no} from './comment';",
    'const é = \'ü\'; export {h} from "/src/app/h";',
  ]);
});

for (const checker of ['tsgo', 'tsrs']) {
  test(`checks a block that repeats its component's source, and one that imports through rootDirs, with ${checker}`, async (t) => {
    const dir = await fs.mkdtemp(path.join(repo, 'node_modules/.cache-type-check-blocks-'));
    t.after(() => fs.rm(dir, {recursive: true, force: true}));
    const write = async (name, text) => {
      await fs.mkdir(path.dirname(path.join(dir, name)), {recursive: true});
      await fs.writeFile(path.join(dir, name), text);
    };
    const tsconfig = path.join(dir, 'tsconfig.json');
    await write(
      'tsconfig.json',
      JSON.stringify({
        compilerOptions: {strict: true, target: 'ES2022', module: 'preserve', skipLibCheck: true, types: [], rootDirs: ['src', 'generated']},
        angularCompilerOptions: {strictTemplates: true},
        include: ['src/**/*.ts', 'generated/**/*.ts'],
      }),
    );
    await write('src/shared/model.ts', 'export interface Model {name: string}\nexport default class Base {base = 1;}\n');
    await write('src/feature/index.ts', 'export const label = {text: "x"};\n');
    // Only the rootDirs lead from src/feature to this one.
    await write('generated/feature/badge.ts', "import {Component, input} from '@angular/core';\n@Component({selector: 'x-badge', template: ''})\nexport class Badge {\n  readonly count = input.required<number>();\n}\n");
    // Not exported, so nothing can import it, and its block has to have the class.
    await write(
      'src/feature/hidden.ts',
      `import {Component} from '@angular/core';
import Base, {type Model} from '../shared/model';
import {label} from '.';
import {Badge} from './badge';
@Component({selector: 'x-hidden', imports: [Badge], template: \`
  {{ model.nam }} {{ label.text }} {{ label.txt }} {{ base }}
  <x-badge count="no" />\`})
class Hidden extends Base {
  model: Model = {name: './shared'};
  label = label;
  later = () => import('../shared/model');
}
export const hidden = [Hidden];
`,
    );
    await write('src/feature/shown.ts', "import {Component} from '@angular/core';\nimport {Badge} from './badge';\n@Component({selector: 'x-shown', imports: [Badge], template: '<x-badge count=\"no\" />'})\nexport class Shown {}\n");

    const compiler = await NgpCompiler.create({toolchainDir, engine: 'native', tsconfig, analyzerTsconfig: tsconfig, enableHmr: false});
    t.after(() => compiler.close());
    const outDir = path.join(dir, 'node_modules/.vite/type-check');
    const typeChecker = new TypeChecker({tsconfig, outDir, cwd: dir, checker});
    const blocks = await compiler.typeCheckBlocks(await typeChecker.programFiles());
    assert.match(blocks.get(path.join(dir, 'src/feature/hidden.ts')), /class Hidden extends Base/, 'the block repeats the source');
    const {diagnostics} = await typeChecker.check(blocks);
    assert.deepEqual(
      diagnostics.map((d) => `${path.relative(dir, d.file ?? '')}:${d.line}:${d.column} ${d.code}`),
      ['src/feature/hidden.ts:6:12 TS2551', 'src/feature/hidden.ts:6:45 TS2551', 'src/feature/hidden.ts:7:12 TS2322', 'src/feature/shown.ts:3:72 TS2322'],
    );
    const written = await fs.readdir(path.join(outDir, 'blocks'), {recursive: true});
    assert.deepEqual(written.map((name) => name.replace(/\.[0-9a-f]{16}\./, '.')).sort(), ['badge.ngtypecheck.ts', 'hidden.ngtypecheck.ts', 'shown.ngtypecheck.ts']);
  });
}
