// The compiler, driven with the paths Vite hands a plugin: absolute, with forward slashes on every
// platform. On Windows the engine spells the same files `\\?\D:\...`, and three things went wrong
// when the two spellings met: a component another file imports listened for an HMR id nobody sent
// (#181), an inline template edit that changed the file's length compiled against the old spans
// (#182), and a type-check block imported a child component by `//?/D:/...` (#185). On macOS and
// Linux the two spellings are one, so these hold there either way: CI's windows job is where they
// can fail. Run `pnpm build` first; needs an ngp toolchain build.

import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import {after, before, test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {normalizePath} from 'vite';
import {NgpCompiler} from '../dist/compiler.js';
import {TypeChecker} from '../dist/type-check.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '../../..');
const toolchain = process.env.NGP_TOOLCHAIN ?? path.join(repo, 'toolchain/out');

const MAIN = "import {bootstrapApplication} from '@angular/platform-browser';\nimport {App} from './app';\n\nbootstrapApplication(App);\n";
/** The parent binds to the child's input, which is what puts the child in its type-check block. */
const APP = `import {Component} from '@angular/core';
import {Child} from './child';

@Component({
  selector: 'app-root',
  imports: [Child],
  template: \`
    <nav aria-label="Sections">Sections</nav>
    <app-child [probe]="1" />
  \`,
})
export class App {}
`;
const CHILD = `import {Component, input} from '@angular/core';

@Component({selector: 'app-child', template: '<i>{{ probe() }}</i>'})
export class Child {
  readonly probe = input(0);
}
`;

let root;
let compiler;
/** The three files, as Vite would name them. */
let main;
let app;
let child;

before(async () => {
  // Inside the repo, so Angular resolves from the root node_modules.
  root = await fs.mkdtemp(path.join(here, '.paths-'));
  await fs.mkdir(path.join(root, 'src'));
  await fs.writeFile(
    path.join(root, 'tsconfig.json'),
    JSON.stringify({
      compilerOptions: {strict: true, target: 'ES2022', module: 'preserve', moduleResolution: 'bundler', experimentalDecorators: true, skipLibCheck: true},
      angularCompilerOptions: {strictTemplates: true},
      include: ['src/**/*.ts'],
    }),
  );
  [main, app, child] = ['src/main.ts', 'src/app.ts', 'src/child.ts'].map((file) => normalizePath(path.join(root, file)));
  await fs.writeFile(main, MAIN);
  await fs.writeFile(app, APP);
  await fs.writeFile(child, CHILD);
  const tsconfig = path.join(root, 'tsconfig.json');
  compiler = await NgpCompiler.create({toolchainDir: toolchain, engine: 'native', tsconfig, analyzerTsconfig: tsconfig, enableHmr: true});
});

after(async () => {
  compiler?.close();
  await fs.rm(root, {recursive: true, force: true});
});

/** The HMR id a compiled component listens for, decoded. */
function listensFor(code) {
  const id = /const id = '([^']+)';/.exec(code)?.[1];
  assert.ok(id, `the compiled component declares its HMR id:\n${code}`);
  return decodeURIComponent(id);
}

/** Writes an edit to disk and sends it to the compiler, as the dev server's watcher does. */
async function edit(file, content) {
  await fs.writeFile(file, content);
  return compiler.update(file, content, 'watcher');
}

test('a component listens for the id the plugin sends, whether or not another file imported it first', async () => {
  // In the order a page loads them: the entry, the root component, then the child the root's
  // analysis has already read.
  assert.equal(await compiler.transform(main, MAIN), null);
  const compiledApp = await compiler.transform(app, APP);
  const compiledChild = await compiler.transform(child, CHILD);

  assert.deepEqual(compiledApp.diagnostics, []);
  assert.deepEqual(compiledChild.diagnostics, []);
  assert.equal(listensFor(compiledApp.code), 'src/app.ts@App');
  assert.equal(listensFor(compiledChild.code), 'src/child.ts@Child');
  assert.equal(decodeURIComponent(compiler.componentId(app, 'App')), 'src/app.ts@App');
  assert.equal(decodeURIComponent(compiler.componentId(child, 'Child')), 'src/child.ts@Child');
});

test('a type-check block imports a child component by a relative path', async () => {
  const blocks = await compiler.typeCheckBlocks([app, child]);
  const imports = (file) => [...blocks.get(file).matchAll(/^import \* as \w+ from '([^']+)';$/gm)].map((m) => m[1]);

  assert.deepEqual(imports(app), ['./app', './child', '@angular/core']);
  assert.deepEqual(imports(child), ['./child', '@angular/core']);
});

test('the type check passes on a parent that binds a child\'s input, from the tsconfig\'s file list', async () => {
  const checker = new TypeChecker({tsconfig: path.join(root, 'tsconfig.json'), outDir: path.join(root, '.type-check'), cwd: root});
  // The tsconfig's files, spelled as the platform spells a path: with backslashes on Windows.
  const files = await checker.programFiles();
  assert.deepEqual(files.map((file) => normalizePath(file)).toSorted(), [app, child, main].toSorted());

  const blocks = await compiler.typeCheckBlocks(files);
  assert.deepEqual([...blocks.keys()].toSorted(), [app, child].toSorted(), 'one block per component file, by the path Vite knows it by');
  const {diagnostics} = await checker.check(blocks);
  assert.deepEqual(diagnostics, []);

  // A block asked for by the tsconfig's spelling is generated again once an edit makes it stale.
  await edit(child, CHILD.replaceAll('probe', 'value'));
  const after = await compiler.typeCheckBlocks(files);
  assert.notEqual(after.get(app), blocks.get(app), 'the parent\'s block follows the child\'s edit');
  await edit(child, CHILD);
  assert.equal((await compiler.typeCheckBlocks(files)).get(app), blocks.get(app));
});

test('an inline template edit that makes the file longer or shorter compiles the file as it now is', async () => {
  const longer = APP.replace('<app-child', '<p>some text</p>\n    <app-child');
  const shorter = APP.replace('aria-label="Sections"', 'aria-label="Section"');
  assert.equal(longer.length, APP.length + '<p>some text</p>\n    '.length);
  assert.equal(shorter.length, APP.length - 1);

  for (const [content, marker] of [
    [longer, 'some text'],
    [shorter, '"Section"'],
    [APP, '"Sections"'],
  ]) {
    const {stale} = await edit(app, content);
    assert.deepEqual(stale, [app], 'the edited file is stale, by the path Vite knows it by');

    const compiled = await compiler.transform(app, content);
    assert.deepEqual(compiled.diagnostics, []);
    assert.match(compiled.code, /^export class App \{/m, 'the class starts where it starts in the new content');
    assert.ok(compiled.code.includes(marker), `the compiled template has ${marker}`);
    assert.match(compiled.code, /app-child/, 'and still ends after the child element');
  }
});

test('an inline template edit gets an update module, under the id the component listens for', async () => {
  const edited = APP.replace('>Sections<', '>Every section<');
  const {previous} = await edit(app, edited);
  assert.equal(previous, APP);

  const updates = await compiler.inlineHmrUpdates(app, previous, edited);
  assert.equal(updates?.length, 1);
  assert.equal(decodeURIComponent(updates[0].id), 'src/app.ts@App');
  assert.match(updates[0].code, /Every section/);

  await edit(app, APP);
});

test('an edit to a child reports its parent stale, by the paths Vite knows them by', async () => {
  // The analyzer knows who uses the child once it has analyzed the parent as it now is.
  assert.deepEqual((await compiler.transform(app, APP)).diagnostics, []);

  const {stale} = await edit(child, CHILD.replaceAll('probe', 'value'));
  assert.deepEqual(stale.toSorted(), [app, child].toSorted());

  // The parent still binds `probe`, which the child no longer has.
  const compiled = await compiler.transform(app, APP);
  assert.deepEqual(compiled.diagnostics.map((d) => d.code), [8002]);

  await edit(child, CHILD);
  assert.deepEqual((await compiler.transform(app, APP)).diagnostics, []);
});
