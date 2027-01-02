// The app's tsconfig as the plugin reads it, in this process and in one of its own, and what a dev
// server gets by without loading.

import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from './paths.mjs';
import {test} from 'node:test';
import {pathToFileURL} from 'node:url';
import {OutputCache} from '../dist/output-cache.js';
import {Tsconfig} from '../dist/tsconfig.js';

function app(t) {
  const root = path.resolve(fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ngp-tsconfig-'))));
  t.after(() => fs.rmSync(root, {recursive: true, force: true}));
  const write = (file, content) => {
    fs.mkdirSync(path.dirname(path.join(root, file)), {recursive: true});
    fs.writeFileSync(path.join(root, file), typeof content === 'string' ? content : JSON.stringify(content));
  };
  write('tsconfig.base.json', {compilerOptions: {target: 'es2022', paths: {'@lib/*': ['./libs/*']}}, angularCompilerOptions: {supportJitMode: false}});
  write('tsconfig.json', {extends: './tsconfig.base.json', compilerOptions: {rootDirs: ['./src', './gen']}, include: ['src']});
  write('src/a.ts', 'export {};');
  return {root, write, tsconfig: path.join(root, 'tsconfig.json')};
}

test('a process of its own reads the same as this one', async (t) => {
  const {root, tsconfig} = app(t);
  const [here, apart] = await Promise.all([new Tsconfig(tsconfig).read(), new Tsconfig(tsconfig, true).read()]);
  assert.deepEqual(apart, JSON.parse(JSON.stringify(here)));
  assert.equal(apart.options.supportJitMode, false);
  assert.deepEqual(apart.options.rootDirs, [path.join(root, 'src'), path.join(root, 'gen')]);
  assert.deepEqual(apart.rootNames, [path.join(root, 'src/a.ts')]);
  assert.deepEqual(apart.configFiles.toSorted(), [path.join(root, 'tsconfig.base.json'), tsconfig]);
});

test('reads once, and again after an edit to a config it extends or a new file', async (t) => {
  const {root, write, tsconfig} = app(t);
  const config = new Tsconfig(tsconfig);
  const first = await config.read();
  assert.equal(await config.read(), first);

  write('tsconfig.base.json', {angularCompilerOptions: {supportJitMode: true}});
  fs.utimesSync(path.join(root, 'tsconfig.base.json'), new Date(), new Date(Date.now() + 5000));
  const second = await config.read();
  assert.equal(second.options.supportJitMode, true);

  write('src/b.ts', 'export {};');
  assert.equal(await config.read(), second);
  config.filesChanged();
  assert.deepEqual((await config.read()).rootNames, ['a', 'b'].map((name) => path.join(root, `src/${name}.ts`)));
});

test('reads again after a save in the same moment, and after one while it was read', async (t) => {
  const {write, tsconfig} = app(t);
  const config = new Tsconfig(tsconfig);
  const save = (strictTemplates) => {
    write('tsconfig.json', {angularCompilerOptions: {strictTemplates}, include: ['src']});
    fs.utimesSync(tsconfig, 1_000, 1_000);
  };
  save(true);
  assert.equal((await config.read()).options.strictTemplates, true);
  save(false);
  assert.equal((await config.read()).options.strictTemplates, false);

  // In a process of its own, which has read it some time before its answer is here.
  for (const after of [0, 100, 200, 300]) {
    save(true);
    const apart = new Tsconfig(tsconfig, true);
    const reading = apart.read();
    await new Promise((resolve) => setTimeout(resolve, after));
    save(false);
    await reading;
    assert.equal((await apart.read()).options.strictTemplates, false, `a save ${after} ms into it`);
  }
});

test('the next server has the options without a process, until something they came from changes', async (t) => {
  const {root, write, tsconfig} = app(t);
  write('node_modules/@config/strict/package.json', {name: '@config/strict', version: '1.0.0'});
  write('node_modules/@config/strict/tsconfig.json', {angularCompilerOptions: {strictTemplates: true}});
  write('tsconfig.json', {extends: ['./tsconfig.base.json', '@config/strict/tsconfig.json'], include: ['src']});
  const cache = new OutputCache(path.join(root, 'cache'), 'test');
  /** What a new server gets, and whether it took a process. `read` is what starts one. */
  const start = async () => {
    const config = new Tsconfig(tsconfig, true, cache);
    let reads = 0;
    const read = config.read.bind(config);
    config.read = () => (reads++, read());
    const options = await config.options();
    await cache.settled();
    // As one that never saw the cache has them.
    assert.deepEqual(options, JSON.parse(JSON.stringify(await new Tsconfig(tsconfig).options())));
    return {options, reads};
  };
  const changes = {
    'the config itself': () => write('tsconfig.json', {extends: ['./tsconfig.base.json', '@config/strict/tsconfig.json'], include: ['src'], compilerOptions: {target: 'es2023'}}),
    'one it extends': () => write('tsconfig.base.json', {angularCompilerOptions: {supportJitMode: true}}),
    'one from a package': () => write('node_modules/@config/strict/tsconfig.json', {angularCompilerOptions: {strictTemplates: false}}),
    'where that package has it': () => {
      write('node_modules/@config/strict/package.json', {name: '@config/strict', version: '1.0.0', exports: {'./tsconfig.json': './other.json'}});
      write('node_modules/@config/strict/other.json', {angularCompilerOptions: {strictInjectionParameters: true}});
    },
    'a config that is gone': () => fs.rmSync(path.join(root, 'node_modules/@config'), {recursive: true}),
    'one that is back': () => {
      write('node_modules/@config/strict/package.json', {name: '@config/strict', version: '1.0.0'});
      write('node_modules/@config/strict/tsconfig.json', {angularCompilerOptions: {strictTemplates: true}});
    },
  };
  assert.equal((await start()).reads, 1);
  assert.equal((await start()).reads, 0);
  for (const [what, change] of Object.entries(changes)) {
    change();
    assert.equal((await start()).reads, 1, what);
    assert.equal((await start()).reads, 0, `${what}, once more`);
  }
  // Which files it includes isn't one of its options.
  write('src/b.ts', 'export {};');
  assert.equal((await start()).reads, 0);
});

test('loading the plugin loads neither TypeScript nor compiler-cli', () => {
  // `require.cache` lists CommonJS, TypeScript among it, and a load hook sees every ES module.
  const script = `
    import {registerHooks, createRequire} from 'node:module';
    const urls = [];
    registerHooks({load: (url, context, next) => (urls.push(url), next(url, context))});
    const {angular, ngp} = await import(${JSON.stringify(pathToFileURL(path.resolve(import.meta.dirname, '../dist/index.js')).href)});
    (ngp ?? angular)();
    console.log(JSON.stringify([...urls, ...Object.keys(createRequire(import.meta.url).cache)].filter((url) => /[\\\\/](?:typescript|@angular[\\\\/]compiler-cli)[\\\\/]/.test(url))));
  `;
  assert.deepEqual(JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', script], {encoding: 'utf8'})), []);
});
