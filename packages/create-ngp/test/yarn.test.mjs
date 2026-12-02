// Runs the packed scaffolder the way `yarn create @push-based/ngp` does under Yarn 2 and later,
// then installs, builds and tests the app with Yarn. `yarn dlx` installs the scaffolder under
// Plug'n'Play and runs it from its zip, where only the reads Yarn's own `fs` patch covers can see
// the templates. The app then installs with the `.yarnrc.yml` the template carries.
//
// Needs Yarn 2 or later on PATH (Yarn 1 runs the scaffolder from an ordinary folder), the
// network, and for the build an ngp build: NGP_TOOLCHAIN, or the repo's toolchain/out.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {after, before, describe, it} from 'node:test';

const pkgDir = join(import.meta.dirname, '..');
const repo = join(pkgDir, '..', '..');
const pluginDir = join(repo, 'packages', 'vite-plugin-ngp');
const yarn = spawnSync('yarn', ['--version'], {encoding: 'utf8'});
const major = yarn.status === 0 ? Number(yarn.stdout.trim().split('.')[0]) : 0;
const toolchain = process.env.NGP_TOOLCHAIN ?? (existsSync(join(repo, 'toolchain', 'out')) ? join(repo, 'toolchain', 'out') : undefined);
// Yarn 4.19 refuses a version npm has had for less than a day (npmMinimalAgeGate, 1440 minutes by
// default), and the templates pin the newest Angular patch, which can be younger than that: the
// install stopped at `@angular/common@npm:22.3.2: All versions satisfying "22.3.2" are quarantined`
// the day after 22.3.2 came out. This test is about the scaffolder, so the gate is off here.
const env = {...process.env, ...(toolchain ? {NGP_TOOLCHAIN: toolchain} : {}), CI: 'true', YARN_NPM_MINIMAL_AGE_GATE: '0'};

/** Runs a command to completion and fails the test with its output if it fails. */
function sh(cwd, command, args) {
  const result = spawnSync(command, args, {cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024});
  assert.equal(result.status, 0, `${command} ${args.join(' ')} failed in ${cwd}:\n${result.stdout}\n${result.stderr}`);
  return result.stdout;
}

/** Packs a package of this repo into `dir` and returns the tarball's path. */
function pack(from, dir) {
  sh(from, 'pnpm', ['pack', '--pack-destination', dir, '--config.ignore-scripts=true']);
  return join(dir, readdirSync(dir).find((f) => f.endsWith('.tgz')) ?? '');
}

describe('yarn create', {skip: major < 2 && 'needs Yarn 2 or later on PATH'}, () => {
  const work = mkdtempSync(join(tmpdir(), 'create-ngp-yarn-'));
  const dir = join(work, 'shop');
  after(() => rmSync(work, {recursive: true, force: true}));

  before(() => {
    const tarball = pack(pkgDir, mkdtempSync(join(work, 'scaffolder-')));
    const stdout = sh(work, 'yarn', ['dlx', '-q', '-p', `@push-based/create-ngp@file:${tarball}`, 'create-ngp', 'shop', '--no-interactive', '--template', 'app-ssr']);
    assert.match(stdout, /yarn install\n\s+yarn dev/);
  });

  it('scaffolds from the zip Yarn runs the package from', () => {
    for (const file of ['.gitignore', '.yarnrc.yml', 'src/main.ts', 'src/server.ts', 'public/favicon.svg', 'vite.config.ts']) {
      assert.ok(existsSync(join(dir, file)), file);
    }
    assert.equal(JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).name, 'shop');
  });

  it('installs with node_modules, builds and passes its spec', {skip: !toolchain && 'no ngp build: run `pnpm toolchain`, or set NGP_TOOLCHAIN'}, () => {
    const pkgPath = join(dir, 'package.json');
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
    pkg.devDependencies['@push-based/vite-plugin-ngp'] = `file:${pack(pluginDir, mkdtempSync(join(work, 'plugin-')))}`;
    writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n');

    // CI=true makes Yarn refuse to write the lockfile a new app needs.
    sh(dir, 'yarn', ['install', '--no-immutable']);
    assert.ok(existsSync(join(dir, 'node_modules', '@angular', 'core')), 'packages are in node_modules, not zips');
    sh(dir, 'yarn', ['build']);
    assert.match(readFileSync(join(dir, 'dist', 'client', 'index.html'), 'utf8'), /ng-server-context="ssg"/, 'the home page is prerendered');
    assert.match(sh(dir, 'yarn', ['test']), /1 passed/);
  });
});
