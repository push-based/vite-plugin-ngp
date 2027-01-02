// A file that gets another name only in case. macOS and Windows take both for one file, and so does
// ngp's analyzer, which keeps the name it knew. Run `pnpm build` first; needs an ngp toolchain build.

import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import {test} from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {createServer} from 'vite';
import {ngp} from '../dist/index.js';
import {toolchain} from './fixture.mjs';

const ignoresCase = existsSync(path.join(import.meta.dirname, 'FIXTURE.MJS'));
const PARENT = (child) => `import {Component} from '@angular/core';\nimport {Child} from './${child}';\n\n@Component({selector: 'x-parent', imports: [Child], template: '<x-child />'})\nexport class Parent {}\n`;
const CHILD = (text) => `import {Component} from '@angular/core';\n\n@Component({selector: 'x-child', template: '${text}'})\nexport class Child {}\n`;
const FILES = {
  'tsconfig.json': JSON.stringify({compilerOptions: {strict: true, target: 'es2022', module: 'preserve', skipLibCheck: true, types: []}, include: ['src']}),
  'src/main.ts': `import {Parent} from './parent';\n\nconsole.log(Parent);\n`,
  'src/parent.ts': PARENT('child'),
  'src/child.ts': CHILD('one'),
};

test('the page gets the edits of a file that was renamed in case only', {skip: !ignoresCase && 'this disk tells the two names apart'}, async () => {
  const root = path.join(import.meta.dirname, '.tmp', 'renamed-in-case');
  await fs.rm(root, {recursive: true, force: true});
  await fs.mkdir(path.join(root, 'src'), {recursive: true});
  const write = (file, content) => fs.writeFile(path.join(root, file), content);
  for (const [file, content] of Object.entries(FILES)) {
    await write(file, content);
  }
  const server = await createServer({
    root,
    configFile: false,
    logLevel: 'silent',
    cacheDir: path.join(root, '.vite'),
    server: {port: 0, host: '127.0.0.1'},
    optimizeDeps: {noDiscovery: true},
    plugins: [ngp({toolchain, typeCheck: false})],
  });
  try {
    await server.listen();
    const load = async (name) => {
      for (const file of ['main', 'parent']) {
        await server.transformRequest(`/src/${file}.ts`);
      }
      return (await server.transformRequest(`/src/${name}.ts`)).code;
    };
    const ids = (code) => [...code.matchAll(/const id = "([^"]+)"/g)].map(([, id]) => id);
    assert.deepEqual(ids(await load('child')), ['src%2Fchild.ts%40Child']);

    await fs.rename(path.join(root, 'src/child.ts'), path.join(root, 'src/Child.ts'));
    await write('src/parent.ts', PARENT('Child'));
    let found = [];
    for (const end = Date.now() + 15_000; !found.includes('src%2FChild.ts%40Child') && Date.now() < end; await delay(50)) {
      found = ids(await load('Child').catch(() => ''));
    }
    assert.deepEqual(found, ['src%2FChild.ts%40Child']);

    const sent = [];
    const {hot} = server.environments.client;
    const {send} = hot;
    hot.send = function (...args) {
      sent.push(args[0]?.data?.id);
      return send.apply(this, args);
    };
    await delay(100);
    await write('src/Child.ts', CHILD('two'));
    for (const end = Date.now() + 5_000; sent.length === 0 && Date.now() < end; await delay(50));
    assert.deepEqual(sent, ['src%2FChild.ts%40Child']);
    assert.match(await load('Child'), /two/);
  } finally {
    await server.close();
  }
});
