// What the analyzer leaves out after a file it couldn't read is repaired, and the plugin makes up for
// (decisions 164 and 165 in docs/decisions.md). These compare the whole page with a server that starts
// after the repair. Run `pnpm build` first; needs an ngp toolchain build.

import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import {after, before, test} from 'node:test';
import {APP, at, MODULES, openServer, Page, restoreApp, root, save, skip, writeApp} from './session-app.mjs';

before(writeApp);
after(() => fs.rmSync(root, {recursive: true, force: true}));

const BREAKS = {
  'an empty file': () => '',
  'a syntax error': (text) => text.replace('@', '@@('),
  'a class that is not exported': (text) => text.replaceAll('export class', 'class'),
  'a class without its decorator': (text) => text.replaceAll(/@(NgModule|Component|Directive)\(\{.*?\}\)\n/gs, ''),
};

for (const [name, breaks] of Object.entries(BREAKS)) {
  test(`repairing ${name} leaves nothing on the page as it was`, {skip}, async () => {
    for (const file of ['src/list.module.ts', 'src/more.module.ts', 'src/item.ts', 'src/mark.ts', 'src/list.ts']) {
      const broken = breaks(APP[file]);
      assert.notEqual(broken, APP[file]);
      for (const isBrokenAtStart of [true, false]) {
        fs.rmSync(at('cache'), {recursive: true, force: true});
        save(file, isBrokenAtStart ? broken : APP[file]);
        const compiler = await openServer();
        try {
          const page = await new Page(compiler).load();
          if (!isBrokenAtStart) {
            await page.edit(file, broken);
            await page.isFresh(`${file} broken`);
          }
          await page.edit(file, APP[file]);
          await page.isFresh(`${file} repaired, broken ${isBrokenAtStart ? 'at the start' : 'by an edit'}`);
        } finally {
          compiler.close();
          restoreApp();
        }
      }
    }
  });
}

test('modules asked for together after an edit are all as the edit left them', {skip}, async () => {
  const declares = async ({analyzer}) => {
    const answers = await Promise.all(
      MODULES.map(async (file) => {
        await analyzer.prepareMetadata(at(file));
        return [file, await analyzer.getMetadataForFile(at(file))];
      }),
    );
    return Object.fromEntries(answers.flatMap(([file, metadata]) => metadata.classes.flatMap(({component}) => (component?.standalone === false ? [[file, !!component.declaringNgModule]] : []))));
  };
  const compiler = await openServer();
  const file = at('src/mark.ts');
  try {
    for (let round = 0; round < 20; round++) {
      await compiler.analyzer.updateFileContent([{filePath: file, content: ''}]);
      assert.deepEqual(await declares(compiler), {'src/list.ts': false, 'src/item.ts': false}, `round ${round}, broken`);
      await compiler.analyzer.updateFileContent([{filePath: file, content: APP['src/mark.ts']}]);
      assert.deepEqual(await declares(compiler), {'src/list.ts': true, 'src/item.ts': true}, `round ${round}, repaired`);
    }
  } finally {
    compiler.close();
  }
});
