// What the compiler keeps per file, on an app whose components share one large NgModule scope, the
// shape that ran ThingsBoard out of memory. The analyzer's metadata for each component lists every
// declaration in its scope, ngp kept a copy per file, and the native analyzer kept its answer for
// every file it was asked about. See analyzer-memory.ts and NgpCompiler.evict. The pool and the
// request cap run without ngp; the rest compile a generated app with the ngp build.

import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import {after, before, test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {DeclarationPool, MAX_PENDING_REQUESTS, withDeclarationPool} from '../dist/analyzer-memory.js';
import {NgpCompiler} from '../dist/compiler.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const toolchainDir = process.env.NGP_TOOLCHAIN ?? path.resolve(here, '../../../toolchain/out');

const decl = (name, specifier = './shared') => ({name, selector: name.toLowerCase(), ref: {consumerImport: {specifier, symbol: name}}, fields: [{kind: 'input', input: {name: 'a'}}]});
const metadata = (...declarations) => ({filePath: '/app/x.ts', classes: [{className: 'X', component: {resolvedDeclarations: declarations}}]});

test('the pool gives equal declarations one object, keeps different ones apart, and freezes them', () => {
  const pool = new DeclarationPool();
  const a = pool.intern(metadata(decl('One'), decl('Two')));
  const b = pool.intern(metadata(decl('One'), decl('Two', '../shared')));
  const [aOne, aTwo] = a.classes[0].component.resolvedDeclarations;
  const [bOne, bTwo] = b.classes[0].component.resolvedDeclarations;
  assert.equal(aOne, bOne);
  // The same class imported by a path relative to another file is another declaration.
  assert.notEqual(aTwo, bTwo);
  assert.equal(bTwo.ref.consumerImport.specifier, '../shared');
  assert.equal(pool.size, 3);
  assert.ok(Object.isFrozen(aOne) && Object.isFrozen(aOne.fields[0].input));
  assert.throws(() => {
    aOne.selector = 'changed';
  }, TypeError);
});

test('deferred declarations are pooled too, and metadata without components passes through', () => {
  const pool = new DeclarationPool();
  const deferred = pool.intern({classes: [{component: {resolvedDeferredDeclarations: [decl('One')], resolvedDeferredDeclarationsByBlock: {0: [decl('One')]}}}]});
  const component = deferred.classes[0].component;
  assert.equal(component.resolvedDeferredDeclarations[0], component.resolvedDeferredDeclarationsByBlock[0][0]);
  assert.equal(pool.intern(null), null);
  const plain = {classes: [{className: 'Service'}]};
  assert.equal(pool.intern(plain), plain);
});

test('at most MAX_PENDING_REQUESTS metadata requests are in the analyzer at once', async () => {
  let inFlight = 0;
  let most = 0;
  const engine = {
    async getMetadataForFile(file) {
      inFlight++;
      most = Math.max(most, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 1));
      inFlight--;
      return metadata(decl(path.basename(file, '.ts')));
    },
    other() {
      return this === engine;
    },
  };
  const answered = [];
  const analyzer = withDeclarationPool(engine, new DeclarationPool(), (file) => answered.push(file));
  const files = Array.from({length: MAX_PENDING_REQUESTS * 3}, (_, i) => `/app/f${i}.ts`);
  const results = await Promise.all(files.map((f) => analyzer.getMetadataForFile(f)));
  assert.equal(most, MAX_PENDING_REQUESTS);
  assert.deepEqual(answered.sort(), [...files].sort());
  assert.equal(results[5].classes[0].component.resolvedDeclarations[0].name, 'f5');
  // Everything else reaches the engine as it is.
  assert.equal(analyzer.other(), true);
});

// 30 shared components, all exported by SharedModule, and 30 feature components that import it, so
// every component's scope holds 60 declarations plus CommonModule's.
const N = 30;
let dir;
let tsconfig;
const shared = (i) => path.join(dir, `src/app/s${i}.ts`);
const feature = (i) => path.join(dir, `src/app/f${i}.ts`);
const sharedSource = (i, selector = `s-${i}`) =>
  `import {Component, Input} from '@angular/core';\n@Component({selector: '${selector}', template: '<span>{{a}}</span>', standalone: false})\nexport class S${i} { @Input() a = ''; }\n`;

before(async () => {
  dir = path.join(here, '.tmp', 'compiler-memory');
  await fs.rm(dir, {recursive: true, force: true});
  await fs.mkdir(path.join(dir, 'src/app'), {recursive: true});
  const list = (prefix) => Array.from({length: N}, (_, i) => `${prefix}${i}`);
  for (let i = 0; i < N; i++) {
    await fs.writeFile(shared(i), sharedSource(i));
    await fs.writeFile(
      feature(i),
      `import {Component} from '@angular/core';\n@Component({selector: 'f-${i}', template: '<s-${i} [a]="name"></s-${i}><p *ngIf="name">{{name}}</p>', standalone: false})\nexport class F${i} { name = 'f${i}'; }\n`,
    );
  }
  const imports = (prefix) => list(prefix).map((n) => `import {${n.toUpperCase()}} from './${n}';`).join('\n');
  await fs.writeFile(
    path.join(dir, 'src/app/shared.module.ts'),
    `import {NgModule} from '@angular/core';\nimport {CommonModule} from '@angular/common';\n${imports('s')}\nconst D = [${list('S').join(', ')}];\n@NgModule({declarations: D, imports: [CommonModule], exports: [CommonModule, ...D]})\nexport class SharedModule {}\n`,
  );
  await fs.writeFile(
    path.join(dir, 'src/app/feature.module.ts'),
    `import {NgModule} from '@angular/core';\nimport {SharedModule} from './shared.module';\n${imports('f')}\n@NgModule({declarations: [${list('F').join(', ')}], imports: [SharedModule]})\nexport class FeatureModule {}\n`,
  );
  await fs.writeFile(path.join(dir, 'src/main.ts'), `import {FeatureModule} from './app/feature.module';\nconsole.log(FeatureModule);\n`);
  tsconfig = path.join(dir, 'tsconfig.json');
  await fs.writeFile(
    tsconfig,
    JSON.stringify({compilerOptions: {target: 'ES2022', module: 'es2022', moduleResolution: 'bundler', experimentalDecorators: true, strict: false, skipLibCheck: true}, files: ['src/main.ts']}),
  );
});

after(async () => {
  await fs.rm(dir, {recursive: true, force: true});
});

const create = (evictAfter) => NgpCompiler.create({toolchainDir, engine: 'native', tsconfig, analyzerTsconfig: tsconfig, enableHmr: true, evictAfter});

/** Compiles every component, features first as a page would ask for them, and the type-check blocks. */
async function compileAll(compiler) {
  const files = [...Array.from({length: N}, (_, i) => feature(i)), ...Array.from({length: N}, (_, i) => shared(i))];
  const outputs = new Map();
  for (const file of files) {
    const result = await compiler.transform(file, await fs.readFile(file, 'utf8'));
    outputs.set(file, {code: result?.code, diagnostics: result?.diagnostics.map((d) => d.messageText)});
  }
  const blocks = await compiler.typeCheckBlocks(files);
  return {outputs, blocks};
}

test('every component shares its scope with the others, declaration by declaration', async () => {
  const compiler = await create();
  try {
    const one = await compiler.analyzer.getMetadataForFile(feature(1));
    const two = await compiler.analyzer.getMetadataForFile(feature(2));
    const scope = (m) => m.classes[0].component.resolvedDeclarations;
    assert.ok(scope(one).length >= 2 * N, `a scope of ${scope(one).length}`);
    const s5 = (m) => scope(m).find((d) => d.name === 'S5');
    assert.equal(s5(one), s5(two));
  } finally {
    compiler.close();
  }
});

test('ngp keeps a compiled file\'s parsed templates and none of its bindings', async () => {
  const compiler = await create();
  try {
    await compileAll(compiler);
    // Through ngp's cache directly: if a later ngp renames it, releaseBindings falls back to
    // dropping the whole entry, which bounds memory too but costs a metadata request each time.
    for (const hybrid of [compiler.hybrid, compiler.typeCheckHybrid]) {
      const analysis = hybrid.fileCache.get(feature(3));
      assert.ok(analysis.parsedTemplates.size > 0);
      assert.equal(analysis.preparedTcbData, undefined);
      assert.equal(analysis.tcb, undefined);
    }
  } finally {
    compiler.close();
  }
});

test('evicting the analyzer\'s answers every few files changes no output, type-check block or diagnostic', async () => {
  const never = await create(Infinity);
  const often = await create(5);
  try {
    const expected = await compileAll(never);
    const actual = await compileAll(often);
    assert.deepEqual(actual.outputs, expected.outputs);
    assert.deepEqual(actual.blocks, expected.blocks);
    assert.ok(actual.blocks.size >= 2 * N);
  } finally {
    never.close();
    often.close();
  }
});

test('an edit after evictions makes its dependents stale, and they compile against it', async () => {
  const compiler = await create(5);
  try {
    await compileAll(compiler);
    const renamed = sharedSource(4, 's-four');
    await fs.writeFile(shared(4), renamed);
    const {stale} = await compiler.update(shared(4), renamed, 'watcher');
    assert.ok(stale.includes(feature(4)), `stale: ${stale.map((f) => path.basename(f))}`);
    const result = await compiler.transform(feature(4), await fs.readFile(feature(4), 'utf8'));
    assert.ok(result.diagnostics.some((d) => /'s-4' is not a known element/.test(d.messageText)), JSON.stringify(result.diagnostics));
  } finally {
    await fs.writeFile(shared(4), sharedSource(4));
    compiler.close();
  }
});

test('a save the watcher hasn\'t reported yet stays out of the analyzer through an eviction', async () => {
  const compiler = await create(5);
  try {
    await compileAll(compiler);
    // Saved, not yet reported. An eviction makes the analyzer read files from disk again.
    const renamed = sharedSource(6, 's-six');
    await fs.writeFile(shared(6), renamed);
    for (let i = 0; i < 6; i++) {
      await compiler.analyzer.getMetadataForFile(shared(i + 6));
    }
    await compiler.typeCheckBlocks([]);
    const before = await compiler.transform(feature(6), await fs.readFile(feature(6), 'utf8'));
    assert.deepEqual(before.diagnostics, []);
    // The report then goes through as for any edit.
    const {stale} = await compiler.update(shared(6), renamed, 'watcher');
    assert.ok(stale.includes(feature(6)), `stale: ${stale.map((f) => path.basename(f))}`);
    const afterEdit = await compiler.transform(feature(6), await fs.readFile(feature(6), 'utf8'));
    assert.ok(afterEdit.diagnostics.some((d) => /'s-6' is not a known element/.test(d.messageText)), JSON.stringify(afterEdit.diagnostics));
  } finally {
    await fs.writeFile(shared(6), sharedSource(6));
    compiler.close();
  }
});
