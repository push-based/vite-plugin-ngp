// `vite build --watch` of an app: what starts a build, and what it writes. Run `pnpm build` first.

import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import {test} from 'node:test';
import {createBuilder} from 'vite';
import {ngp} from '../dist/index.js';
import {toolchain} from './fixture.mjs';

const tmp = path.join(import.meta.dirname, '.tmp');

const FILES = {
  'main.ts': `import {App} from './app';\nconsole.log(App);\n`,
  'app.ts': `import {Component} from '@angular/core';
import {Child} from './child';
@Component({selector: 'app-root', imports: [Child], templateUrl: './app.html', styleUrl: './app.scss'})
export class App {}
`,
  'app.html': '<p>template 0</p><app-child />\n',
  'app.scss': 'p { --sheet: 0; }\n',
  'child.ts': `import {Component} from '@angular/core';
import {TEXT} from './text';
@Component({selector: 'app-child', template: '<i>' + TEXT + '</i>', styles: '@use "./partial"; i { width: partial.$value; }'})
export class Child {}
`,
  'text.ts': `export const TEXT = 'constant 0';\n`,
  '_partial.scss': '$value: 10px;\n',
};

/** Builds `FILES` and watches them. */
async function watch(t) {
  await fs.mkdir(tmp, {recursive: true});
  const root = await fs.mkdtemp(path.join(tmp, 'watch-'));
  const write = (file, text) => fs.writeFile(path.join(root, 'src', file), text);
  await fs.mkdir(path.join(root, 'src'));
  await fs.writeFile(
    path.join(root, 'tsconfig.json'),
    JSON.stringify({compilerOptions: {strict: true, target: 'ES2022', module: 'preserve', moduleResolution: 'bundler', skipLibCheck: true, types: []}, include: ['src/**/*.ts']}),
  );
  for (const [file, text] of Object.entries(FILES)) await write(file, text);
  const builder = await createBuilder({
    root,
    cacheDir: path.join(root, '.vite'),
    configFile: false,
    logLevel: 'silent',
    plugins: [ngp({toolchain, inlineStyleLanguage: 'scss'})],
    build: {watch: {}, minify: false, rolldownOptions: {input: path.join(root, 'src/main.ts'), output: {entryFileNames: 'main.js'}}},
  });
  const watcher = await builder.build(builder.environments.client);
  t.after(async () => {
    await watcher.close();
    await fs.rm(root, {recursive: true, maxRetries: 5});
  });
  const finished = [];
  let resume = null;
  watcher.on('event', (event) => {
    if (event.code === 'END' || event.code === 'ERROR') {
      finished.push(event);
      resume?.();
    }
  });
  /** The next build to finish, or null when none does in ten seconds. */
  const next = async () => {
    if (finished.length === 0) {
      const {promise, resolve} = Promise.withResolvers();
      const timer = setTimeout(resolve, 10_000);
      resume = resolve;
      await promise;
      clearTimeout(timer);
      resume = null;
    }
    return finished.shift() ?? null;
  };
  const bundle = async () => {
    const files = await fs.readdir(path.join(root, 'dist'), {recursive: true});
    return (await Promise.all(files.filter((file) => /\.(js|css)$/.test(file)).map((file) => fs.readFile(path.join(root, 'dist', file), 'utf8')))).join('\n');
  };
  /** Saves a file, and waits for a build that `is` as it should be. A watcher can report one save twice. */
  const edit = async (file, text, is) => {
    finished.length = 0;
    await write(file, text);
    for (let builds = 0; ; builds++) {
      const event = await next();
      assert.ok(event, builds === 0 ? `no build followed an edit of ${file}` : `the build has the old ${file}`);
      if (await is(event)) return event;
    }
  };
  assert.equal((await next())?.code, 'END');
  return {
    bundle,
    edit: (file, text, expected) => edit(file, text, async ({code}) => code === 'END' && expected.test(await bundle())),
    fail: async (file, text, expected) => assert.match(`${(await edit(file, text, ({code}) => code === 'ERROR')).error}`, expected),
  };
}

test('each file of a component starts a build by itself', async (t) => {
  const {bundle, edit} = await watch(t);
  assert.match(await bundle(), /template 0/);
  await edit('app.html', '<p>template 1</p><app-child />\n', /template 1/);
  await edit('app.scss', 'p { --sheet: 1; }\n', /--sheet: ?1/);
  await edit('_partial.scss', '$value: 11px;\n', /width: ?11px/);
  await edit('text.ts', `export const TEXT = 'constant 1';\n`, /constant 1/);
  const code = await bundle();
  assert.match(code, /template 1/);
  assert.match(code, /--sheet: ?1/);
});

test('a build that failed is made again once the file is repaired', async (t) => {
  const {edit, fail} = await watch(t);
  await fail('app.html', '<p>template 1</p><app-none />\n', /app-none/);
  await edit('app.html', '<p>template 2</p><app-child />\n', /template 2/);
});
