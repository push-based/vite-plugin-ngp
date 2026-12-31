// ngp asks about every component a template can use, and the shared analyzer answers without each
// one's own scope until something reads it (src/shared-analyzer.ts). Run `pnpm build` first; needs
// an ngp toolchain build with the native engine.

import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import {test} from 'node:test';
import {openSharedAnalyzer} from '../dist/shared-analyzer.js';
import {nativeBindingPath} from '../dist/ngp-api.js';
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
