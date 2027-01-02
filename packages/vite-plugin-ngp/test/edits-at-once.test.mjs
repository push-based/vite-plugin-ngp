// Edits that come right after one another, as from "save all" or a `git switch`. With many, the compiler
// leaves a part of the work to the last of them (`dropChanged` in src/compiler.ts). When the page gets
// that one in place, it's no use to report the others' share with it. So each edit comes with one of a
// template here, with and without enough others. Run `pnpm build` first; needs an ngp toolchain build with the native engine.

import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import {after, before, test} from 'node:test';
import * as path from './paths.mjs';
import {APP, at, cache, EDITS, keep, MODULES, open, Page, restoreApp, root, save, servedAsKept, writeApp} from './session-app.mjs';
import {setTimeout as sleep} from 'node:timers/promises';
import {ServerActivity} from '../dist/type-check.js';

before(writeApp);
after(() => fs.rmSync(root, {recursive: true, force: true}));

/** Templates no component has: they're nothing but more edits. */
const OTHERS = Array.from({length: 10}, (_, i) => [`src/other-${i}.html`, '<p></p>']);
const IN_PLACE = ['src/card.html', APP['src/card.html'].replace('size }}', 'size }} px')];

/** What's on disk at the start, and then the edits, the last of which the page gets in place. */
const CASES = Object.fromEntries(
  Object.entries(EDITS)
    .filter(([, {file}]) => /\.(ts|html)$/.test(file) && file !== IN_PLACE[0])
    .map(([name, {file, edit}]) => [name, {start: {}, edits: [[file, edit(APP[file])]]}]),
);
for (const file of ['src/list.module.ts', 'src/more.module.ts', 'src/item.ts', 'src/mark.ts', 'src/list.ts']) {
  CASES[`the repair of ${path.basename(file)}`] = {start: {[file]: ''}, edits: [[file, APP[file]]]};
}
CASES['a new file, and its import'] = {
  start: {},
  edits: [
    ['src/title-b.ts', APP['src/title.ts'].replace('!', '?')],
    ['src/item.ts', APP['src/item.ts'].replace('./title', './title-b')],
  ],
};
// The NgModule's own module goes on as it was kept after a restart, but no page loads it any more.
CASES['an NgModule that nothing imports now'] = {
  isFirstOnly: true,
  start: {},
  edits: [['src/shell.ts', APP['src/shell.ts'].replace(/import \{ListModule\}.*\n/, '').replace('ListModule, ', '')]],
};
CASES['an NgModule in a file of another name'] = {
  start: {},
  edits: [
    ['src/list-b.module.ts', APP['src/list.module.ts']],
    ['src/shell.ts', APP['src/shell.ts'].replace('./list.module', './list-b.module')],
    ['src/list.module.ts', null],
  ],
};

const serve = (late = [], pauseMs = 1000) => open({cache: cache(), activity: new ServerActivity(pauseMs), onFoundStale: (files) => late.push(...files)});

for (const isKept of [false, true]) {
  test(`edits at once leave nothing on the page as it was, ${isKept ? 'after a restart' : 'in a first start'}`, async (t) => {
    if (isKept) {
      await sleep(200);
      const compiler = await serve([], 50);
      await keep(compiler);
      compiler.close();
      fs.renameSync(at('cache'), at('kept'));
    }
    // Only what was right is kept, so a repair has nothing to find after a restart.
    const cases = Object.entries(CASES).filter(([, {start, isFirstOnly}]) => !isKept || (!isFirstOnly && Object.keys(start).length === 0));
    for (const [name, {start, edits}] of cases) {
      for (const [isLastInPlace, isAsked, isMany] of [[true, false, true], [false, false, true], [true, true, true], [true, false, false], [false, false, false]]) {
        await t.test(`${name}, and a template ${isLastInPlace ? 'after' : 'before'} it${isAsked ? ', with a question in between' : ''}${isMany ? ', of many' : ''}`, async () => {
          fs.rmSync(at('cache'), {recursive: true, force: true});
          if (isKept) {
            fs.cpSync(at('kept'), at('cache'), {recursive: true, preserveTimestamps: true});
          }
          Object.entries(start).forEach(([file, text]) => save(file, text));
          await sleep(20);
          const late = [];
          const compiler = await serve(late);
          try {
            const page = await new Page(compiler).load();
            assert.equal(servedAsKept(compiler).length > 0, isKept);
            const all = [...(isMany ? OTHERS : []), ...(isLastInPlace ? [...edits, IN_PLACE] : [IN_PLACE, ...edits])];
            all.forEach(([file, text]) => save(file, text));
            const answer = Promise.withResolvers();
            const named = await Promise.all(
              all.map(async ([file, text], i) => {
                // The last edit's text comes once the question after the first is answered.
                const content = isAsked && i === all.length - 1 ? answer.promise.then(() => text) : text;
                const {stale} = text === null ? {stale: await compiler.remove(at(file))} : await compiler.update(at(file), content, 'watcher');
                if (isAsked && i === OTHERS.length) {
                  await compiler.analyzer.prepareMetadata(at('src/list.ts'));
                  answer.resolve();
                }
                if (file === IN_PLACE[0]) {
                  compiler.keep(stale);
                  return [at('src/card.ts')];
                }
                const affected = file.endsWith('.ts') ? await compiler.affected(at(file), stale) : stale;
                compiler.told(affected);
                return [...affected, at(file)];
              }),
            );
            await compiler.confirm();
            const stale = new Set([...named.flat(), ...late].map((file) => path.relative(root, file)));
            await page.load([...stale].filter((file) => file.endsWith('.ts') && fs.existsSync(at(file))));
            [...page.modules.keys()].filter((file) => !MODULES.includes(file) || !fs.existsSync(at(file))).forEach((file) => page.modules.delete(file));
            await page.isFresh(name);
          } finally {
            compiler.close();
            [...OTHERS, ...edits].forEach(([file]) => fs.rmSync(at(file), {force: true}));
            restoreApp();
          }
        });
      }
    }
  });
}

test('edits after a restart that change nothing else leave the page as it is', async () => {
  fs.rmSync(at('cache'), {recursive: true, force: true});
  await sleep(200);
  const first = await serve([], 50);
  await keep(first);
  first.close();
  const late = [];
  const compiler = await serve(late);
  try {
    await new Page(compiler).load();
    assert.ok(servedAsKept(compiler).length > 0);
    // List is kept. It's looked at again for the first, and compared with that after the second, which
    // is an NgModule that List has nothing to do with.
    for (const [file, text] of [['src/mark.ts', `// A comment.\n${APP['src/mark.ts']}`], ['src/apart.module.ts', APP['src/more.module.ts'].replace('MoreModule', 'ApartModule').replaceAll('More, Rest', '').replace('[More]', '[]')]]) {
      save(file, text);
      const {stale} = await compiler.update(at(file), text, 'watcher');
      compiler.told(await compiler.affected(at(file), stale));
    }
    await compiler.confirm();
    assert.deepEqual(late, []);
  } finally {
    compiler.close();
    fs.rmSync(at('src/apart.module.ts'), {force: true});
    restoreApp();
  }
});
