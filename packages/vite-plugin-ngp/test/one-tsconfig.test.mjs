// Vite strips the types of every file with the tsconfig the plugin compiles with, as `ng build` does.
// Left alone it takes the one nearest to each file, so an option of tsconfig.app.json never reached
// the app's own code, and a library's own tsconfig changed how the app compiled it. Uses
// test/fixtures/ng-build-app. Run `pnpm build` first; needs an ngp toolchain build.

import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import {test} from 'node:test';
import {build, resolveConfig} from 'vite';
import {ngp} from '../dist/index.js';
import {copyFixture, toolchain} from './fixture.mjs';

/** The app, with a class of its own and one of a library, whose folder has another tsconfig. */
async function app(t, label) {
  const root = await copyFixture('ng-build-app', label);
  t.after(() => fs.rm(root, {recursive: true, force: true}));
  const files = {
    'tsconfig.app.json': JSON.stringify({extends: './tsconfig.json', compilerOptions: {useDefineForClassFields: false}}),
    'src/own.ts': 'export class Own { own = Date.now(); }\n',
    'src/lib/tsconfig.json': JSON.stringify({compilerOptions: {useDefineForClassFields: true, target: 'ES2022'}}),
    'src/lib/shared.ts': 'export class Shared { shared = Date.now(); }\n',
    'src/fields.ts': "import {Own} from './own';\nimport {Shared} from './lib/shared';\nconsole.log(new Own(), new Shared());\n",
  };
  await fs.mkdir(path.join(root, 'src/lib'), {recursive: true});
  await Promise.all(Object.entries(files).map(([name, text]) => fs.writeFile(path.join(root, name), text)));
  return root;
}

async function fieldsOf(root, config = {}) {
  const result = await build({
    root,
    configFile: false,
    logLevel: 'silent',
    plugins: [ngp({toolchain, typeCheck: false, cache: false, entries: ['src/fields.ts']})],
    build: {write: false, minify: false, rolldownOptions: {input: path.join(root, 'src/fields.ts')}},
    ...config,
  });
  const code = result.output.map((file) => file.code ?? '').join('\n');
  return {own: /this\.own = Date/.test(code) ? 'assigned' : 'defined', shared: /this\.shared = Date/.test(code) ? 'assigned' : 'defined'};
}

test("every file is stripped of its types with the app's tsconfig", async (t) => {
  assert.deepEqual(await fieldsOf(await app(t, 'one-tsconfig')), {own: 'assigned', shared: 'assigned'});
});

test("the app's own choice of tsconfig stands", async (t) => {
  assert.deepEqual(await fieldsOf(await app(t, 'one-tsconfig-own'), {tsconfig: 'src/lib/tsconfig.json'}), {own: 'defined', shared: 'defined'});
});

test('Vite gets the tsconfig the plugin compiles with', async (t) => {
  const root = await app(t, 'one-tsconfig-config');
  const tsconfigOf = async (options) => path.basename((await resolveConfig({root, configFile: false, plugins: [ngp({toolchain, ...options})]}, 'serve')).tsconfig ?? 'none');
  assert.equal(await tsconfigOf({}), 'tsconfig.app.json');
  assert.equal(await tsconfigOf({tsconfig: 'tsconfig.json'}), 'tsconfig.json');
  // Reported when it's read, as before.
  assert.equal(await tsconfigOf({tsconfig: 'missing.json'}), 'none');
});
