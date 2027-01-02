// The analyzer reads a generated tsconfig that lists only the entry points (decision 4 in
// docs/decisions.md). This checks that every playground module compiles to the same output with
// it as with the app's own tsconfig. Run `pnpm build` first; needs an ngp toolchain build.

import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import {syncBuiltinESMExports} from 'node:module';
import * as os from 'node:os';
import * as path from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {NgpCompiler} from '../dist/compiler.js';
import {writeEntryTsconfig} from '../dist/entry-tsconfig.js';
import {TypeChecker} from '../dist/type-check.js';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const playground = path.join(repo, 'playground');
const toolchainDir = process.env.NGP_TOOLCHAIN ?? path.join(repo, 'toolchain/out');

async function compileAll(analyzerTsconfig, files) {
  const tsconfig = path.join(playground, 'tsconfig.app.json');
  const compiler = await NgpCompiler.create({toolchainDir, engine: 'native', tsconfig, analyzerTsconfig, enableHmr: false});
  const out = new Map();
  try {
    for (const file of files) {
      const result = await compiler.transform(file, await fs.readFile(file, 'utf8'));
      out.set(file, result?.code ?? null);
    }
  } finally {
    compiler.close();
  }
  return out;
}

test('a cache folder that cannot be written is named, with what to do about it', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vite-plugin-ngp-'));
  t.after(() => fs.rm(dir, {recursive: true, force: true}));
  const tsconfig = path.join(dir, 'tsconfig.json');
  await fs.writeFile(tsconfig, '{"files": []}');
  const outDir = path.join(dir, 'cache');
  await fs.writeFile(outDir, 'a file, where the folder should be');
  const isExplained = (error) => error.message.includes(`Can't write to ${outDir} (`) && /Set Vite's `cacheDir`/.test(error.message);
  await assert.rejects(writeEntryTsconfig({tsconfig, entries: [path.join(dir, 'main.ts')], outDir}), isExplained);
  const checker = new TypeChecker({tsconfig, outDir, cwd: dir});
  await assert.rejects(checker.check(new Map()), isExplained);
  checker.close();
});

test('entry-only tsconfig compiles every playground module identically', async () => {
  const files = (await fs.readdir(path.join(playground, 'src'), {recursive: true}))
    .filter((f) => f.endsWith('.ts'))
    .map((f) => path.join(playground, 'src', f))
    .sort();
  const entryTsconfig = await writeEntryTsconfig({
    tsconfig: path.join(playground, 'tsconfig.app.json'),
    entries: [path.join(playground, 'src/main.ts')],
    outDir: await fs.mkdtemp(path.join(os.tmpdir(), 'vite-plugin-ngp-')),
  });

  const full = await compileAll(path.join(playground, 'tsconfig.app.json'), files);
  const entryOnly = await compileAll(entryTsconfig, files);

  for (const file of files) {
    if ((await fs.readFile(file, 'utf8')).includes('@Component(')) {
      assert.ok(full.get(file), `expected ngp to compile ${path.relative(playground, file)}`);
    }
  }
  for (const file of files) {
    assert.equal(entryOnly.get(file), full.get(file), path.relative(playground, file));
  }
});

// Under Vitest the analyzer starts with no entries and reads each file when it's first compiled
// (decision 24). The output has to match a full build anyway, specs included.
test('an analyzer with no entries compiles every playground module identically', async () => {
  const files = (await fs.readdir(path.join(playground, 'src'), {recursive: true}))
    .filter((f) => f.endsWith('.ts'))
    .map((f) => path.join(playground, 'src', f))
    .sort();
  const noEntries = await writeEntryTsconfig({
    tsconfig: path.join(playground, 'tsconfig.spec.json'),
    entries: [],
    outDir: await fs.mkdtemp(path.join(os.tmpdir(), 'vite-plugin-ngp-')),
  });

  const full = await compileAll(path.join(playground, 'tsconfig.spec.json'), files);
  const onDemand = await compileAll(noEntries, files);

  assert.ok(full.get(path.join(playground, 'src/app/pages/components/rating.spec.ts')), 'expected ngp to compile the spec host component');
  for (const file of files) {
    assert.equal(onDemand.get(file), full.get(file), path.relative(playground, file));
  }
});

// In a dev server that renders pages, the browser's and the server's compiler are created
// together and write the same file.
test('two writers of the same tsconfig at once both get it', async () => {
  const outDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vite-plugin-ngp-'));
  const options = {tsconfig: path.join(playground, 'tsconfig.app.json'), entries: [path.join(playground, 'src/main.ts')], outDir};
  const files = await Promise.all(Array.from({length: 8}, () => writeEntryTsconfig(options)));
  assert.equal(new Set(files).size, 1, 'one file, named by its content');
  assert.deepEqual(JSON.parse(await fs.readFile(files[0], 'utf8')).files, options.entries);
  assert.deepEqual(await fs.readdir(outDir), [path.basename(files[0])], 'no partial file is left behind');
});

test('a tsconfig that Windows won’t let two compilers write at once is there for both', async (t) => {
  const outDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vite-plugin-ngp-'));
  const {rename} = fs;
  const write = (entry) => writeEntryTsconfig({tsconfig: path.join(playground, 'tsconfig.app.json'), entries: [entry], outDir});
  const refuse = (code) => Object.assign(new Error(code), {code});
  let calls = 0;
  const mocked = (implementation) => {
    t.mock.method(fs.default, 'rename', implementation);
    syncBuiltinESMExports();
  };
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });

  // The other compiler is reading the file, and lets go of it.
  mocked((from, to) => (++calls < 3 ? Promise.reject(refuse('EPERM')) : rename(from, to)));
  const first = await write('/app/main.ts');
  assert.equal(calls, 3);
  assert.deepEqual(JSON.parse(await fs.readFile(first, 'utf8')).files, ['/app/main.ts']);

  // The other compiler gets there first.
  mocked(async (from, to) => {
    await fs.copyFile(from, to);
    throw refuse('EPERM');
  });
  const second = await write('/app/other.ts');
  assert.deepEqual(JSON.parse(await fs.readFile(second, 'utf8')).files, ['/app/other.ts']);
  assert.deepEqual((await fs.readdir(outDir)).sort(), [first, second].map((file) => path.basename(file)).sort(), 'no partial file is left');

  mocked(() => Promise.reject(refuse('ENOSPC')));
  await assert.rejects(write('/app/third.ts'), {code: 'ENOSPC'});
});

test('a tsconfig that says the same is left as it is, and a damaged one is replaced', async () => {
  const outDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ngp-entry-'));
  try {
    const options = {tsconfig: '/app/tsconfig.json', entries: ['/app/src/main.ts'], outDir};
    const file = await writeEntryTsconfig(options);
    const [{ino}, text] = [await fs.stat(file), await fs.readFile(file, 'utf8')];
    assert.equal(await writeEntryTsconfig(options), file);
    assert.equal((await fs.stat(file)).ino, ino);
    await fs.writeFile(file, text.slice(0, 10));
    assert.equal(await writeEntryTsconfig(options), file);
    assert.equal(await fs.readFile(file, 'utf8'), text);
  } finally {
    await fs.rm(outDir, {recursive: true});
  }
});

test('the paths of an extended tsconfig are found whatever its comments say', async () => {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'vite-plugin-ngp-')));
  const write = (file, text) => fs.writeFile(path.join(dir, file), text);
  await write('base.json', JSON.stringify({compilerOptions: {paths: {'@app/*': ['${configDir}/src/*']}}}));
  await write('plain.json', JSON.stringify({$schema: 'https://json.schemastore.org/tsconfig'}));
  const tsconfig = path.join(dir, 'tsconfig.json');
  let asked = 0;
  const config = {options: async () => (asked++, {paths: {'@app/*': [`${dir}/src/*`]}})};
  const isAsked = async (text) => {
    asked = 0;
    await write('tsconfig.json', text);
    await writeEntryTsconfig({tsconfig, config, entries: [path.join(dir, 'main.ts')], outDir: path.join(dir, 'out')});
    return asked > 0;
  };
  for (const comment of ['', '// "extends": "./plain.json"\n', '/* "extends": "./plain.json" */']) {
    assert.ok(await isAsked(`${comment}{"extends": "./base.json"}`), comment);
  }
  // That takes a load of TypeScript, which an app without one doesn't pay for.
  assert.equal(await isAsked('// "extends": "./base.json"\n{"extends": "./plain.json"}'), false);
  // JSON may escape what it likes.
  await write('od]d.json', '{}');
  await write('base.jsonc', await fs.readFile(path.join(dir, 'base.json')));
  await write('bare', await fs.readFile(path.join(dir, 'base.json')));
  for (const extended of ['["./plain.json", "./od]d.json", "./base.json"]', String.raw`".\/base.json"`, String.raw`".\u002fbase.json"`, String.raw`[".\/plain.json", ".\/base"]`, '"./base.jsonc"', '"./bare"']) {
    assert.ok(await isAsked(`{"extends": ${extended}}`), extended);
  }
  assert.equal(await isAsked(String.raw`{"extends": ".\/plain.json"}`), false);
  // TypeScript names the files of a circle.
  await write('circle.json', '{"extends": "./tsconfig.json"}');
  assert.equal(await isAsked('{"extends": "./circle.json"}'), false);
});
