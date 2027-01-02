// An edit that the page gets in place, and then one to something else its parent follows from. The
// analyzer names a file once, and not again until somebody asks about it, so what the first edit
// leaves alone has to go along with the second. In Vite's bundled dev mode: bundled-dev.test.mjs.
// Run `pnpm build` first; needs an ngp toolchain build.

import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import {test} from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {createServer} from 'vite';
import {ngp} from '../dist/index.js';
import {toolchain} from './fixture.mjs';

const CHILD = (text, selector = 'x-child') => `import {Component} from '@angular/core';\n\n@Component({selector: '${selector}', template: '${text}'})\nexport class Child {}\n`;
const WORDS = (text) => `export const WORDS = '<x-child />${text}';\n`;
const FILES = {
  'tsconfig.json': JSON.stringify({compilerOptions: {strict: true, target: 'es2022', module: 'preserve', skipLibCheck: true, types: []}, include: ['src']}),
  'src/main.ts': `import {Parent} from './parent';\n\nconsole.log(Parent);\n`,
  'src/parent.ts': `import {Component} from '@angular/core';\nimport {Child} from './child';\nimport {WORDS} from './words';\n\n@Component({selector: 'x-parent', imports: [Child], template: WORDS})\nexport class Parent {}\n`,
  'src/child.ts': CHILD('child-one'),
  'src/words.ts': WORDS('words-one'),
};

async function served(name, check, files = {}) {
  const root = path.join(import.meta.dirname, '.tmp', `edits-in-a-row-${name}`);
  await fs.rm(root, {recursive: true, force: true});
  await fs.mkdir(path.join(root, 'src'), {recursive: true});
  const write = (file, content) => fs.writeFile(path.join(root, file), content);
  for (const [file, content] of Object.entries({...FILES, ...files})) {
    await write(file, content);
  }
  const server = await createServer({
    root,
    configFile: false,
    logLevel: 'silent',
    cacheDir: path.join(root, '.vite'),
    server: {port: 0, host: '127.0.0.1'},
    optimizeDeps: {noDiscovery: true},
    // A type check asks about every file again, half a second after an edit.
    plugins: [ngp({toolchain, typeCheck: false})],
  });
  try {
    await server.listen();
    /** What the page has of the parent, or the error there is instead. */
    const load = async () => {
      let parent;
      for (const file of ['main', 'parent', 'child', 'words']) {
        const code = await server.transformRequest(`/src/${file}.ts`).then((result) => result.code, (error) => error.message);
        parent = file === 'parent' ? code : parent;
      }
      return parent;
    };
    /** Resolves to that once it has `text`, or after five seconds. */
    const loadUntil = async (text) => {
      for (const end = Date.now() + 5_000; ; await delay(50)) {
        const code = await load();
        if (code.includes(text) || Date.now() > end) {
          return code;
        }
      }
    };
    const sent = [];
    const send = server.environments.client.hot.send;
    server.environments.client.hot.send = function (...args) {
      sent.push(args[0]);
      return send.apply(this, args);
    };
    const inPlace = async () => {
      for (const end = Date.now() + 5_000; !JSON.stringify(sent).includes('angular:component-update'); await delay(10)) {
        assert.ok(Date.now() < end, 'the page gets the first edit in place');
      }
      assert.ok(!sent.some((message) => message?.type === 'full-reload'));
    };
    assert.match(await load(), /words-one/);
    await check({write, loadUntil, inPlace, server, sent});
  } finally {
    await server.close();
  }
}

test('a parent has its template as it is after an in-place edit of its child', async () => {
  await served('template', async ({write, loadUntil, inPlace}) => {
    await write('src/child.ts', CHILD('child-two'));
    await inPlace();
    await delay(60);
    await write('src/words.ts', WORDS('words-two'));
    assert.match(await loadUntil('words-two'), /words-two/);
  });
});

test('a parent is compiled again for a child with another selector after an in-place edit of it', async () => {
  await served('selector', async ({write, loadUntil, inPlace}) => {
    await write('src/child.ts', CHILD('child-two'));
    await inPlace();
    await delay(60);
    await write('src/child.ts', CHILD('child-two', 'x-other'));
    assert.match(await loadUntil('NG8001'), /NG8001/);
    await write('src/child.ts', CHILD('child-two'));
    assert.match(await loadUntil('words-one'), /words-one/);
  });
});

test('the page stays for a save of a file it never loaded, after an in-place edit too', async () => {
  const files = {'src/unused.ts': 'export const UNUSED = 1;\n'};
  await served('unused', async ({write, loadUntil, inPlace, sent}) => {
    await write('src/child.ts', CHILD('child-two'));
    await inPlace();
    await delay(60);
    await write('src/unused.ts', 'export const UNUSED = 2;\n');
    await delay(500);
    assert.ok(!sent.some((message) => message?.type === 'full-reload'));
    // What the in-place edit left is still there for the next edit that counts.
    await write('src/words.ts', WORDS('words-two'));
    assert.match(await loadUntil('words-two'), /words-two/);
  }, files);
});

test('an edit of an .mts file reaches the template made of it', async () => {
  const files = {'src/words.mts': WORDS('words-one'), 'src/parent.ts': FILES['src/parent.ts'].replace('./words', './words.mjs')};
  await served('mts', async ({write, loadUntil, inPlace}) => {
    await write('src/child.ts', CHILD('child-two'));
    await inPlace();
    await delay(60);
    await write('src/words.mts', WORDS('words-two'));
    assert.match(await loadUntil('words-two'), /words-two/);
  }, files);
});

test('two files saved at once are both in their parent', async () => {
  await served('at-once', async ({write, loadUntil}) => {
    await Promise.all([write('src/child.ts', CHILD('child-two')), write('src/words.ts', WORDS('words-two'))]);
    assert.match(await loadUntil('words-two'), /words-two/);
  });
});

test('a dozen templates saved at once, as by a git switch, all get to the page without a warning', async () => {
  const warnings = [];
  const note = (warning) => warnings.push(warning.message);
  process.on('warning', note);
  try {
    await served('many', async ({write, server}) => {
      const names = Array.from({length: 12}, (_, i) => `many${i}`);
      for (const name of names) {
        await write(`src/${name}.html`, 'before');
        await write(`src/${name}.ts`, `import {Component} from '@angular/core';\n\n@Component({selector: 'x-${name}', templateUrl: './${name}.html'})\nexport class Many {}\n`);
        await server.transformRequest(`/src/${name}.ts`);
      }
      await delay(300);
      await Promise.all(names.map((name) => write(`src/${name}.html`, 'after')));
      const left = new Set(names);
      for (const end = Date.now() + 5_000; left.size > 0 && Date.now() < end; await delay(50)) {
        for (const name of left) {
          if ((await server.transformRequest(`/src/${name}.ts`)).code.includes('"after"')) left.delete(name);
        }
      }
      assert.deepEqual([...left], []);
    });
  } finally {
    process.off('warning', note);
  }
  assert.deepEqual(warnings, []);
});
