// ngp asks about every component a template can use, and the shared analyzer answers without each
// one's own scope until something reads it (src/shared-analyzer.ts). Run `pnpm build` first; needs
// an ngp toolchain build with the native engine.

import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import {createRequire} from 'node:module';
import * as path from 'node:path';
import {test} from 'node:test';
import {NgpCompiler} from '../dist/compiler.js';
import {Declarations} from '../dist/declarations.js';
import {stableJson} from '../dist/output-cache.js';
import {openSharedAnalyzer} from '../dist/shared-analyzer.js';
import {nativeBindingPath} from '../dist/ngp-api.js';
import {fromEngineDeep} from '../dist/windows-paths.js';
import {build, copyFixture, recordingLogger, toolchain} from './fixture.mjs';

/** An app whose components an NgModule declares: each can use every other. */
const MODULE_APP = {
  'src/app.ts': `import {Component} from '@angular/core';
import {CardModule} from './card.module';

@Component({selector: 'app-root', imports: [CardModule], template: '<app-page />'})
export class App {}
`,
  'src/card.module.ts': `import {NgModule} from '@angular/core';
import {Card} from './card';
import {Page} from './page';

@NgModule({declarations: [Card, Page], exports: [Page]})
export class CardModule {}
`,
  'src/card.ts': `import {Component} from '@angular/core';

@Component({selector: 'app-card', standalone: false, template: '<ng-content select="h2" /><ng-content />', styles: ':host { display: block }'})
export class Card {}
`,
  // Two nodes at the root of a control flow block: Angular can't put the h2 in its slot.
  'src/page.ts': `import {Component} from '@angular/core';

@Component({selector: 'app-page', standalone: false, template: '<app-card>@if (true) {<h2>Title</h2><p>Text</p>}</app-card>'})
export class Page {}
`,
};

async function moduleApp(label) {
  const root = await copyFixture('ng-build-app', label);
  for (const [file, content] of Object.entries(MODULE_APP)) {
    await fs.writeFile(path.join(root, file), content);
  }
  // It reads members of the App this replaces.
  await fs.rm(path.join(root, 'src/main.server.ts'));
  return root;
}

test('metadata without scopes is the same metadata once they are read', async (t) => {
  const root = await moduleApp('shared-analyzer');
  const analyzer = openSharedAnalyzer(nativeBindingPath(toolchain), {tsconfigPath: path.join(root, 'tsconfig.json'), optimize: true, enableHmr: false});
  t.after(() => analyzer.close());
  for await (const _ of analyzer.analyzeProgram());
  for (const name of ['page.ts', 'card.ts', 'app.ts', 'card.module.ts']) {
    const file = path.join(root, 'src', name);
    const whole = await analyzer.getMetadataForFile(file);
    const without = await analyzer.getMetadataWithoutScopes(file);
    for (const {component} of without.classes) {
      assert.equal(component?.resolvedDeclarations, undefined);
    }
    assert.deepEqual(JSON.parse(JSON.stringify(analyzer.readScopesLate(file, without))), JSON.parse(JSON.stringify(whole)), name);
  }
  const page = await analyzer.getMetadataForFile(path.join(root, 'src/page.ts'));
  assert.ok(page.classes[0].component.resolvedDeclarations.length >= 2, 'the module’s scope');
});

test('a template is still checked against the slots of a component its NgModule declares', async () => {
  const root = await moduleApp('shared-analyzer-slots');
  const {logger, messages} = recordingLogger();
  await build(root, {}, {logger});
  assert.match([...messages.warnings, ...messages.errors].join('\n'), /NG8011|would not be projected/);
});

test('a component that a template can use says when it has no slots, and only then', async (t) => {
  const root = await moduleApp('shared-analyzer-slotless');
  const file = (name) => path.join(root, 'src', name);
  await fs.writeFile(file('page.html'), '<app-card />');
  await fs.writeFile(file('page.ts'), MODULE_APP['src/page.ts'].replace(/template: '.*'/, `templateUrl: './page.html'`));
  const analyzer = openSharedAnalyzer(nativeBindingPath(toolchain), {tsconfigPath: path.join(root, 'tsconfig.json'), optimize: true, enableHmr: false});
  t.after(() => analyzer.close());
  const slots = async (of, name) => scopeOf(await analyzer.getMetadataForFile(file(of))).find((declaration) => declaration.name === name).ngContentSelectors ?? null;
  assert.deepEqual(await slots('app.ts', 'Page'), []);
  assert.equal(await slots('page.ts', 'Card'), null, 'ngp has to parse this one');
  assert.deepEqual(await analyzer.getTemplatesWithSlots(file('page.ts')), ['']);
  assert.deepEqual(await analyzer.getTemplatesWithSlots(file('card.ts')), ['<ng-content select="h2" /><ng-content />']);

  await analyzer.updateFileContent([{filePath: file('page.ts'), content: MODULE_APP['src/page.ts'].replace('<app-card>', '<ng-content /><app-card>')}]);
  assert.equal(await slots('app.ts', 'Page'), null, 'after an edit');
});

/** The engine's own analyzer over the app, and the `Declarations` that number what it answers. */
async function numbered(t, label, most) {
  const root = await moduleApp(label);
  const binding = createRequire(import.meta.url)(nativeBindingPath(toolchain));
  const analyzer = new binding.Analyzer({tsconfigPath: path.join(root, 'tsconfig.json'), optimize: true, enableHmr: false});
  t.after(() => analyzer.close?.());
  const declarations = new Declarations(binding, most);
  const file = (name) => path.join(root, 'src', name);
  // The engine's own methods take and give its own spelling, which is another one on Windows.
  const named = (name) => binding.enginePaths([file(name)])[0];
  return {
    file,
    edit: (name, content) => analyzer.updateFileContent([{filePath: named(name), content}]),
    plain: (name) => fromEngineDeep(analyzer.getMetadataForFile(named(name))),
    metadata: (name) => declarations.metadata(analyzer, file(name)),
    hash: (name) => declarations.hash(analyzer, file(name)),
    hashed: (metadata) => declarations.hashed(metadata),
  };
}

const scopeOf = (metadata) => metadata.classes[0].component.resolvedDeclarations;
/** The metadata as ngp reads it: every declaration, and not what a scope's `toJSON` says. */
const written = (metadata) => JSON.stringify({...metadata, classes: metadata.classes.map((cls) => ({...cls, scope: [...(cls.component?.resolvedDeclarations ?? [])], component: {...cls.component, resolvedDeclarations: null}}))});

test('files get one object for a declaration that is equal, and the metadata they had', async (t) => {
  const {plain, metadata} = await numbered(t, 'declarations');
  for (const name of ['page.ts', 'card.ts', 'app.ts', 'card.module.ts', 'page.ts']) {
    assert.equal(written(metadata(name)), written(plain(name)), name);
  }
  const [first, again] = [scopeOf(metadata('page.ts')), scopeOf(metadata('page.ts'))];
  assert.ok(first.length >= 2);
  first.forEach((declaration, index) => assert.equal(declaration, again[index]));
  assert.equal(metadata('no-such-file.ts'), plain('no-such-file.ts') ?? null);
});

test('metadata hashed on the engine’s threads is the same, and can be read once', async (t) => {
  const {plain, metadata, hash, hashed, edit} = await numbered(t, 'declarations-hashed');
  const names = ['page.ts', 'card.ts', 'app.ts', 'card.module.ts', 'page.ts'];
  const waiting = await Promise.all(names.map(hash));
  // Before any of those is read, so this one hands out what they have too.
  const first = scopeOf(metadata('page.ts'));
  const answers = waiting.map(hashed);
  answers.forEach((answer, index) => assert.equal(written(answer), written(plain(names[index])), names[index]));
  scopeOf(answers[0]).forEach((declaration, index) => assert.equal(declaration, first[index]));
  assert.equal(hashed(waiting[0]), null);
  assert.equal(await hash('no-such-file.ts'), null);

  edit('card.ts', MODULE_APP['src/card.ts'].replace('app-card', 'app-panel'));
  assert.equal(written(hashed(await hash('page.ts'))), written(plain('page.ts')));
});

test('metadata hashed before the declarations were let go of is asked for again', async (t) => {
  const {plain, metadata, hash, hashed} = await numbered(t, 'declarations-hashed-most', 1);
  const waiting = await hash('page.ts');
  metadata('card.ts');
  assert.equal(hashed(waiting), null);
  assert.equal(written(hashed(await hash('page.ts'))), written(plain('page.ts')));
});

test('the JSON of a scope changes when a declaration in it does', async (t) => {
  const {plain, metadata, edit} = await numbered(t, 'declarations-json');
  const before = JSON.stringify(metadata('page.ts'));
  assert.equal(JSON.stringify(metadata('page.ts')), before);
  const key = stableJson(metadata('page.ts'));
  assert.equal(stableJson(plain('page.ts')), key, 'the cache’s key has the declarations, not their numbers');

  // Moves the class, which the analysis has and the cache's key leaves out.
  edit('card.ts', `// A comment\n${MODULE_APP['src/card.ts']}`);
  const moved = JSON.stringify(metadata('page.ts'));
  assert.notEqual(moved, before);
  assert.equal(stableJson(metadata('page.ts')), key);

  edit('card.ts', MODULE_APP['src/card.ts'].replace('app-card', 'app-panel'));
  assert.notEqual(JSON.stringify(metadata('page.ts')), moved);
  assert.notEqual(stableJson(metadata('page.ts')), key);
  assert.equal(written(metadata('page.ts')), written(plain('page.ts')));
});

test('declarations are let go of past the most to keep, and no two scopes then share their JSON', async (t) => {
  const {plain, metadata} = await numbered(t, 'declarations-most', 1);
  const [page, card] = [metadata('page.ts'), metadata('card.ts')];
  assert.notEqual(scopeOf(page)[0], scopeOf(metadata('page.ts'))[0]);
  assert.notEqual(JSON.stringify(page), JSON.stringify(metadata('page.ts')));
  assert.equal(written(card), written(plain('card.ts')));
  assert.equal(written(metadata('page.ts')), written(plain('page.ts')));
});

test('ngp forgets no module that another one is being compiled with', async (t) => {
  const root = await copyFixture('ng-build-app', 'shared-analyzer-side-by-side');
  const card = MODULE_APP['src/card.ts'].replace(' standalone: false,', '');
  await fs.writeFile(path.join(root, 'src/card.ts'), card.replace(/, styles: '.*?'/, ''));
  await fs.writeFile(path.join(root, 'src/note.ts'), card.replace('app-card', 'app-note').replace('class Card', 'class Note'));
  const page = MODULE_APP['src/page.ts'].replace('standalone: false,', 'imports: [Card, Note],').replace('</app-card>', '</app-card><app-note />');
  await fs.writeFile(path.join(root, 'src/page.ts'), `import {Card} from './card';\nimport {Note} from './note';\n${page}`);
  const tsconfig = path.join(root, 'tsconfig.json');
  const analyzer = openSharedAnalyzer(nativeBindingPath(toolchain), {tsconfigPath: tsconfig, optimize: true, enableHmr: false});
  t.after(() => analyzer.close());
  for await (const _ of analyzer.analyzeProgram());
  // In a build this asks the main thread.
  const preprocessInlineStyle = async ({css}) => {
    await new Promise((resolve) => setTimeout(resolve, 2));
    return {css, dependencies: []};
  };
  const compiler = await NgpCompiler.create({toolchainDir: toolchain, engine: 'native', tsconfig, analyzerTsconfig: tsconfig, enableHmr: false, oneShot: true, sharedAnalyzer: analyzer.id, preprocessInlineStyle});
  const compile = (name) => compiler.compileFromDisk(path.join(root, 'src', name), path.join(root, 'blocks', name));
  // The page finds that ngp knows the card's slots, and waits for the note's style before it takes
  // them. By then the card is done. How far that has to be ahead is up to ngp.
  for (let ahead = 0; ahead < 20; ahead++) {
    await compile('note.ts');
    const done = compile('card.ts');
    for (let i = 0; i < ahead; i++) await null;
    const {result} = await compile('page.ts');
    assert.deepEqual(result.diagnostics.map(({code}) => code), [8011], `the card started ${ahead} steps ahead`);
    await done;
  }
});
