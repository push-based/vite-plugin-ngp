// `vite build --watch` of an app: what starts a build, and what it writes. Run `pnpm build` first.

import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import {test} from 'node:test';
import {setTimeout as sleep} from 'node:timers/promises';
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

/** Builds `FILES` and watches them. With `server`, `main.server.ts` too, as a bundle of its own, or 'alone' as `vite build --ssr` does. */
async function watch(t, {files = {}, server = false, builder: shares, ...options} = {}) {
  await fs.mkdir(tmp, {recursive: true});
  const root = await fs.mkdtemp(path.join(tmp, 'watch-'));
  const write = (file, text) => fs.writeFile(path.join(root, 'src', file), text);
  await fs.mkdir(path.join(root, 'src'));
  await fs.writeFile(
    path.join(root, 'tsconfig.json'),
    JSON.stringify({compilerOptions: {strict: true, target: 'ES2022', module: 'preserve', moduleResolution: 'bundler', skipLibCheck: true, types: []}, include: ['src/**/*.ts']}),
  );
  for (const [file, text] of Object.entries({...FILES, ...files})) await write(file, text);
  /** For each build, how many modules it took from the one before. */
  const kept = [];
  const names = server === 'alone' ? ['ssr'] : server ? ['client', 'ssr'] : ['client'];
  const config = (outDir, watch) => ({
    root,
    cacheDir: path.join(root, watch ? '.vite' : '.fresh'),
    configFile: false,
    logLevel: 'silent',
    plugins: [
      ngp({toolchain, inlineStyleLanguage: 'scss', ...(server ? {entries: ['src/main.ts', 'src/main.server.ts']} : {}), ...options}),
      {
        name: 'note-kept',
        async buildEnd(error) {
          const {api} = this.environment.plugins.find(({name}) => name === 'vite-plugin-ngp');
          const {program} = error ? {} : await api.getCompiler(this.environment.config.consumer);
          kept.push(`${this.environment.name}: ${program?.kept?.size ?? 0}`);
        },
      },
    ],
    build: {outDir, watch, minify: false, ...(server === 'alone' ? {ssr: true} : {}), rolldownOptions: {input: path.join(root, 'src/main.ts'), output: {entryFileNames: 'main.js'}}},
    ...(server === true
      ? {environments: {ssr: {resolve: {noExternal: true}, build: {outDir: `${outDir}-server`, rolldownOptions: {input: path.join(root, 'src/main.server.ts'), output: {entryFileNames: 'server.js'}}}}}, builder: shares ?? {}}
      : {}),
  });
  const builder = await createBuilder(config('dist', {}), null);
  const watchers = [];
  for (const name of names) watchers.push(await builder.build(builder.environments[name]));
  t.after(async () => {
    await Promise.all(watchers.map((watcher) => watcher.close()));
    await fs.rm(root, {recursive: true, maxRetries: 5});
  });
  const finished = [];
  let resume = null;
  for (const watcher of watchers) {
    watcher.on('event', (event) => {
      if (event.code === 'END' || event.code === 'ERROR') {
        finished.push(event);
        resume?.();
      }
    });
  }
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
  /** What's in the folder, which a build empties first. */
  const bundle = async (outDir = 'dist') => {
    const files = await fs.readdir(path.join(root, outDir), {recursive: true});
    return (await Promise.all(files.sort().filter((file) => /\.(js|css)$/.test(file)).map((file) => fs.readFile(path.join(root, outDir, file), 'utf8').catch(() => '')))).join('\n');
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
  for (const _ of watchers) assert.equal((await next())?.code, 'END');
  return {
    bundle,
    kept,
    root,
    next,
    /** Whether the bundles are what a build that starts from nothing writes. */
    async isFresh() {
      const fresh = await createBuilder(config('fresh', null), null);
      for (const name of names) await fresh.build(fresh.environments[name]);
      for (const outDir of server === true ? ['', '-server'] : ['']) {
        const expected = await bundle(`fresh${outDir}`);
        // A save that was reported twice has another build running.
        for (let tries = 0; tries < 20 && (await bundle(`dist${outDir}`)) !== expected; tries++) await sleep(100);
        assert.equal(await bundle(`dist${outDir}`), expected);
      }
    },
    edit: (file, text, expected) => edit(file, text, async ({code}) => code === 'END' && expected.test(await bundle())),
    fail: async (file, text, expected) => assert.match(`${(await edit(file, text, ({code}) => code === 'ERROR')).error}`, expected),
  };
}

test('each file of a component starts a build by itself', async (t) => {
  const {bundle, edit, isFresh, kept} = await watch(t);
  assert.match(await bundle(), /template 0/);
  await edit('app.html', '<p>template 1</p><app-child />\n', /template 1/);
  await edit('app.scss', 'p { --sheet: 1; }\n', /--sheet: ?1/);
  await edit('_partial.scss', '$value: 11px;\n', /width: ?11px/);
  await edit('text.ts', `export const TEXT = 'constant 1';\n`, /constant 1/);
  const code = await bundle();
  assert.match(code, /template 1/);
  assert.match(code, /--sheet: ?1/);
  await isFresh();
  // Each took from the one before what its edit didn't change.
  assert.equal(kept[0], 'client: 0');
  assert.ok(kept.filter((build) => build !== 'client: 0').length >= 3, `${kept}`);
});

test('a build that failed is made again once the file is repaired', async (t) => {
  const {edit, fail, isFresh} = await watch(t);
  await fail('app.html', '<p>template 1</p><app-none />\n', /app-none/);
  await fail('app.html', '<p>template 1</p>{{ nothing }}\n', /nothing/);
  await edit('app.html', '<p>template 2</p><app-child />\n', /template 2/);
  await isFresh();
});

const FAILURES = {
  'a syntax error': ['text.ts', 'export const TEXT = ;'],
  'an import of nothing': ['main.ts', `import './nowhere';`],
  'a stylesheet that is cut off': ['app.scss', 'p { --sheet: 0; '],
  'a wrong closing tag': ['child.ts', FILES['child.ts'].replace('</i>', '</b>')],
};
for (const [what, [file, broken]] of Object.entries(FAILURES))
  test(`after ${what}, a build has what was saved beside the repair`, async (t) => {
    const {edit, fail, isFresh, root} = await watch(t);
    await fail(file, broken, /./);
    await fs.writeFile(path.join(root, 'src/app.html'), '<p>template 1</p><app-child />\n');
    await edit(file, FILES[file], /template 1/);
    await isFresh();
  });

test('an old type error is gone from the next build', async (t) => {
  // Without a component: one that's compiled again has its types checked again anyway.
  const {edit, fail} = await watch(t, {files: {'main.ts': `import {TEXT} from './text';\nconsole.log(TEXT);\n`}});
  await fail('text.ts', `export const TEXT: number = 'constant 1';\n`, /TS2322/);
  await edit('text.ts', `export const TEXT = 'constant 2';\n`, /constant 2/);
});

test('a build checks the template of a component that was added and that nothing imports', async (t) => {
  const {fail, root} = await watch(t);
  await fs.writeFile(path.join(root, 'src/alone.ts'), `import {Component} from '@angular/core';\n@Component({selector: 'app-alone', template: '{{ nome }}'})\nexport class Alone {}\n`);
  await fail('app.html', '<p>template 1</p><app-child />\n', /nome/);
});

test('a build finds the type errors of a file that was added since the first one', async (t) => {
  const {edit, fail, root, isFresh} = await watch(t);
  const added = (input) => `import {Component} from '@angular/core';\n@Component({selector: 'app-added', template: '{{ ${input} }}'})\nexport class Added { name = 'added 1'; }\n`;
  await fs.writeFile(path.join(root, 'src/added.ts'), added('nome'));
  const app = FILES['app.ts'].replace('[Child]', '[Child, Added]').replace(`\n@Component`, `\nimport {Added} from './added';\n@Component`);
  // The class first: a build may start between the two, and the template alone fails on `app-added`.
  await fs.writeFile(path.join(root, 'src/app.ts'), app);
  await fail('app.html', '<app-added /><app-child />\n', /nome/);
  await edit('added.ts', added('name'), /added 1/);
  // An error in the template's types alone, in a module nothing was compiled for again.
  await fail('child.ts', FILES['child.ts'].replace('export class Child {}', 'export class Child { n: number = "text"; }'), /TS2322/);
  await edit('child.ts', FILES['child.ts'], /constant 0/);
  await isFresh();
});

for (const [how, builder] of [['', {}], [', from one config', {sharedConfigBuild: true}]])
test(`a server bundle follows an edit beside the browser’s${how}`, async (t) => {
  const {bundle, edit, isFresh, next} = await watch(t, {server: true, builder, files: {'main.server.ts': `import {App} from './app';\nexport const server = ['server 0', App];\n`}});
  const until = async (outDir, expected) => {
    while (!expected.test(await bundle(outDir))) assert.ok(await next(), `${outDir} never had ${expected}`);
  };
  for (const version of [1, 2]) {
    await edit('app.html', `<p>template ${version}</p><app-child />\n`, new RegExp(`template ${version}`));
    await until('dist-server', new RegExp(`template ${version}`));
  }
  // The browser's bundle doesn't have this file, so only the server's is made again.
  await edit('main.server.ts', `import {App} from './app';\nexport const server = ['server 1', App];\n`, /template 2/);
  await until('dist-server', /server 1/);
  await isFresh();
});

test('a server bundle by itself takes the unchanged modules from the build before', async (t) => {
  const {edit, isFresh, kept} = await watch(t, {server: 'alone'});
  await edit('app.html', '<p>template 1</p><app-child />\n', /template 1/);
  await isFresh();
  assert.ok(kept.some((build) => build !== 'ssr: 0'), `${kept}`);
});

test('with the cache off, and with types unchecked', async (t) => {
  const {edit, isFresh} = await watch(t, {cache: false, typeCheck: false});
  await edit('app.html', '<p>template 1</p><app-child />\n', /template 1/);
  await edit('text.ts', `export const TEXT = 'constant 1';\n`, /constant 1/);
  await isFresh();
});
