// `workspaceRoot` makes a module compile to the same code in every project of a workspace, so
// with `cache.dir` the projects compile it once between them (issue #61). These run the two
// projects of test/fixtures/workspace, which import one library from outside their own folders,
// as Vitest runs on one cache directory. Run `pnpm build` first; needs an ngp toolchain build.

import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import * as fs from 'node:fs/promises';
import {createRequire} from 'node:module';
import * as path from 'node:path';
import {test} from 'node:test';
import {promisify} from 'node:util';
import {keyOptions} from '../dist/compiler.js';
import {build, copyFixture, readOutput, recordingLogger, toolchain} from './fixture.mjs';

const vitestBin = path.join(path.dirname(createRequire(import.meta.url).resolve('vitest/package.json')), 'vitest.mjs');

/** Runs the specs of `project`, a folder under `workspace/libs`, with `options` for the plugin. */
async function runProject(workspace, project, options) {
  const root = path.join(workspace, 'libs', project);
  try {
    // Vitest's own module cache inside the copy, so it starts empty: see shared-cache.test.mjs.
    const {stdout, stderr} = await promisify(execFile)(process.execPath, [vitestBin, 'run', '--fsModuleCachePath', path.join(root, '.vitest-cache')], {
      cwd: root,
      env: {...process.env, NO_COLOR: '1', NGP_TOOLCHAIN: toolchain, NGP_OPTIONS: JSON.stringify(options)},
    });
    return {ok: true, output: stdout + stderr};
  } catch (error) {
    return {ok: false, output: `${error.stdout}${error.stderr}`};
  }
}

/** ngp's entries under `dir` whose compiled code defines the component with `selector`. */
async function compiledEntries(dir, selector) {
  const names = (await fs.readdir(dir, {recursive: true})).filter((f) => f.endsWith('.json'));
  const all = await Promise.all(names.map(async (name) => ({file: path.join(dir, name), value: JSON.parse(await fs.readFile(path.join(dir, name), 'utf8'))})));
  return all.filter((e) => Array.isArray(e.value.result?.diagnostics) && e.value.result.code.includes(`selectors: [['${selector}']]`));
}

/**
 * Runs project `a`, marks its compiled entry for the shared badge so a worker that runs it leaves
 * a file behind, then runs project `b`. Resolves to whether `b` ran `a`'s badge, and to the badge
 * entries in the directory afterwards.
 */
async function aThenB(label, optionsFor, prepare = async () => {}, optionsForB = optionsFor) {
  const workspace = await copyFixture('workspace', label);
  const dir = path.join(workspace, 'node_modules/.cache/ngp');
  await prepare(workspace);
  const first = await runProject(workspace, 'a', optionsFor(workspace, dir));
  assert.equal(first.ok, true, first.output);
  const [badge, ...others] = await compiledEntries(dir, 'ui-badge');
  assert.ok(badge && others.length === 0, 'project a compiled the badge once');
  const ranElsewhere = path.join(dir, 'ran-badge-of-a');
  badge.value.result.code += `\nimport {writeFileSync as __ngpMark} from 'node:fs';\n__ngpMark(${JSON.stringify(ranElsewhere)}, '');\n`;
  await fs.writeFile(badge.file, JSON.stringify(badge.value));

  const second = await runProject(workspace, 'b', optionsForB(workspace, dir));
  assert.equal(second.ok, true, second.output);
  return {
    shared: await fs.access(ranElsewhere).then(() => true, () => false),
    badges: await compiledEntries(dir, 'ui-badge'),
    workspace,
  };
}

test('with workspaceRoot and one cache.dir, the second project reads the library the first one compiled', async () => {
  const {shared, badges} = await aThenB('shared', (workspace, dir) => ({cache: {dir}, workspaceRoot: workspace}));
  assert.equal(shared, true, "project b ran project a's compiled badge");
  assert.equal(badges.length, 1, 'and compiled none of its own');
  // The path ngp writes into the code is the same from either project: from the workspace root.
  assert.match(badges[0].value.result.code, /filePath: ['"]libs\/ui\/src\/badge\.ts['"]/);
});

test('workspaceRoot may be relative to Vite\'s root', async () => {
  const {shared, badges} = await aThenB('relative', (workspace, dir) => ({cache: {dir}, workspaceRoot: '../..'}));
  assert.equal(shared, true);
  assert.match(badges[0].value.result.code, /filePath: ['"]libs\/ui\/src\/badge\.ts['"]/);
});

test('without workspaceRoot each project compiles the library for itself: its code names the project', async () => {
  const {shared, badges} = await aThenB('per-project', (workspace, dir) => ({cache: {dir}}));
  assert.equal(shared, false);
  assert.equal(badges.length, 2);
});

test('projects whose template checks differ do not share: the entry holds the diagnostics', async () => {
  const {shared, badges} = await aThenB('checks', (workspace, dir) => ({cache: {dir}, workspaceRoot: workspace}), async (workspace) => {
    const tsconfig = path.join(workspace, 'libs/b/tsconfig.json');
    const config = JSON.parse(await fs.readFile(tsconfig, 'utf8'));
    config.angularCompilerOptions.strictTemplates = false;
    await fs.writeFile(tsconfig, JSON.stringify(config));
  });
  assert.equal(shared, false);
  assert.equal(badges.length, 2);
});

test('projects whose plugin options change the code do not share: test.jitCompat', async () => {
  const shared = (workspace, dir) => ({cache: {dir}, workspaceRoot: workspace});
  const {shared: read, badges} = await aThenB('jit', shared, undefined, (workspace, dir) => ({...shared(workspace, dir), test: {jitCompat: true}}));
  assert.equal(read, false);
  assert.equal(badges.length, 2);
});

test('projects whose options differ only where ngp\'s output doesn\'t, and in their order, share', async () => {
  const {shared, badges} = await aThenB('neutral-options', (workspace, dir) => ({cache: {dir}, workspaceRoot: workspace}), async (workspace) => {
    // b lists its options in another order, as a different `extends` chain would merge them,
    // and changes options that only `tsc` reads.
    const tsconfig = path.join(workspace, 'libs/b/tsconfig.json');
    const config = JSON.parse(await fs.readFile(tsconfig, 'utf8'));
    const reversed = Object.fromEntries(Object.entries(config.compilerOptions).reverse());
    config.compilerOptions = {...reversed, strict: false, noUnusedLocals: true, target: 'ES2017', useDefineForClassFields: true, types: []};
    await fs.writeFile(tsconfig, JSON.stringify(config));
  });
  assert.equal(shared, true, "project b ran project a's compiled badge");
  assert.equal(badges.length, 1);
});

test('the key leaves out the options that only say where a tsconfig is, and those ngp\'s output ignores', () => {
  const options = {strictTemplates: true, paths: {'@ui/*': ['libs/ui/src/*']}, configFilePath: '/w/libs/a/tsconfig.json', basePath: '/w/libs/a', genDir: '/w/libs/a', outDir: '/w/dist', rootDir: '/w/libs/a'};
  assert.deepEqual(keyOptions(options), {paths: {'@ui/*': ['libs/ui/src/*']}, strictTemplates: true});
  const neutral = {strict: true, strictNullChecks: true, target: 9, lib: ['lib.es2022.d.ts'], types: ['node'], useDefineForClassFields: false, skipLibCheck: true};
  assert.deepEqual(keyOptions({...neutral, experimentalDecorators: true, resolveJsonModule: true}), {experimentalDecorators: true, resolveJsonModule: true}, 'the two TypeScript options that stay');
});

test('the key is the same whatever order the options come in, nested objects too', () => {
  const a = keyOptions({strictTemplates: true, extendedDiagnostics: {defaultCategory: 'error', checks: {invalidBananaInBox: 'warning', nullishCoalescingNotNullable: 'suppress'}}});
  const b = keyOptions({extendedDiagnostics: {checks: {nullishCoalescingNotNullable: 'suppress', invalidBananaInBox: 'warning'}, defaultCategory: 'error'}, strictTemplates: true});
  assert.equal(JSON.stringify(a), JSON.stringify(b));
});

test('workspaceRoot has to be a path', async () => {
  const {ngp} = await import('../dist/index.js');
  for (const workspaceRoot of ['', ' ', 3, null]) {
    assert.throws(() => ngp({toolchain, workspaceRoot}), /workspaceRoot must be a path/, JSON.stringify(workspaceRoot));
  }
});

test('a production build is the same with workspaceRoot, and the type-check still finds a template error', async () => {
  const root = await copyFixture('ng-build-app', 'workspace-root');
  const output = async () => (await readOutput(path.join(root, 'dist'))).sort((x, y) => x.name.localeCompare(y.name));

  await build(root, {cache: false});
  const plain = await output();
  // The paths ngp writes from the root are in debug info and HMR ids, and a build has neither.
  await build(root, {cache: false, workspaceRoot: '..'});
  assert.deepEqual(await output(), plain);

  // The type-check blocks import the app's sources by path: a root above the app must not move them.
  const app = path.join(root, 'src/app.ts');
  await fs.writeFile(app, (await fs.readFile(app, 'utf8')).replace('{{ status }}', '{{ statu }}'));
  const {logger} = recordingLogger();
  await assert.rejects(build(root, {cache: false, workspaceRoot: '..'}, {logger}), /src\/app\.ts[\s\S]*Property 'statu' does not exist/);
});

test('under Vitest, workspaceRoot goes into server.fs.allow, next to Vite\'s own default', async () => {
  const {normalizePath, resolveConfig, searchForWorkspaceRoot} = await import('vite');
  const {ngp} = await import('../dist/index.js');
  const workspace = await copyFixture('workspace', 'fs-allow');
  const root = path.join(workspace, 'libs/a');
  const allowed = async (options) => {
    process.env.VITEST = 'true';
    try {
      // `build`: a resolved `serve` config would start the plugin's dev-server work.
      const config = await resolveConfig({root, configFile: false, cacheDir: path.join(root, '.vite'), logLevel: 'silent', plugins: ngp({toolchain, cache: false, ...options})}, 'build');
      return config.server.fs.allow;
    } finally {
      delete process.env.VITEST;
    }
  };
  // ngp loads a library's stylesheet as `<file>?inline` from outside the project: Vite serves it
  // only from a folder in this list.
  // Vite stores each entry with forward slashes, on Windows too.
  const viteDefault = normalizePath(searchForWorkspaceRoot(root));
  const withRoot = await allowed({workspaceRoot: '../..'});
  assert.ok(withRoot.includes(normalizePath(workspace)), withRoot.join(', '));
  assert.ok(withRoot.includes(viteDefault), 'an allow list replaces Vite\'s default, so it stays in');
  assert.deepEqual(await allowed({}), [viteDefault], 'without workspaceRoot, Vite\'s default alone');
});
