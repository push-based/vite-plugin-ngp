// The unscoped create-ngp runs @push-based/create-ngp: same arguments, same output, same files.
// Both commands run without prompts and without an install, so this is quick.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync, readFileSync, readdirSync} from 'node:fs';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {describe, it} from 'node:test';

const UNSCOPED = join(import.meta.dirname, '..', 'index.js');
const SCOPED = join(import.meta.dirname, '..', '..', 'create-ngp', 'index.js');
const own = JSON.parse(readFileSync(join(import.meta.dirname, '..', 'package.json'), 'utf8'));
const scopedPkg = JSON.parse(readFileSync(join(import.meta.dirname, '..', '..', 'create-ngp', 'package.json'), 'utf8'));

/** Every file under `dir` with its contents, by relative path. */
function tree(dir, prefix = '') {
  return Object.fromEntries(
    readdirSync(join(dir, prefix), {withFileTypes: true}).flatMap((e) =>
      e.isDirectory() ? Object.entries(tree(dir, join(prefix, e.name))) : [[join(prefix, e.name), readFileSync(join(dir, prefix, e.name), 'utf8')]],
    ),
  );
}

/** Runs a bin in a new directory, and reports what it printed with that directory taken out. */
function run(cli, args) {
  const cwd = mkdtempSync(join(tmpdir(), 'create-ngp-unscoped-'));
  const result = spawnSync(process.execPath, [cli, ...args], {cwd, encoding: 'utf8', env: {...process.env, npm_config_user_agent: 'npm/11.6.0 node/v26.0.0'}});
  const clean = (s) => s.replaceAll(cwd, '<cwd>');
  return {cwd, status: result.status, stdout: clean(result.stdout), stderr: clean(result.stderr)};
}

describe('create-ngp (unscoped)', () => {
  it('resolves @push-based/create-ngp from this package, as an installed copy does', () => {
    const resolved = createRequire(UNSCOPED).resolve('@push-based/create-ngp/package.json');
    assert.equal(JSON.parse(readFileSync(resolved, 'utf8')).name, '@push-based/create-ngp');
  });

  it('depends on @push-based/create-ngp at its own version', () => {
    // pnpm pack and pnpm publish write workspace:* as the exact version, and Nx releases both at one.
    assert.equal(own.dependencies['@push-based/create-ngp'], 'workspace:*');
    assert.equal(own.version, scopedPkg.version);
    assert.deepEqual(own.engines, scopedPkg.engines);
    assert.deepEqual(Object.keys(own.bin), Object.keys(scopedPkg.bin));
  });

  for (const template of ['app', 'app-ssr']) {
    it(`writes the same ${template} as @push-based/create-ngp, with the same output`, () => {
      const args = ['--no-interactive', '--template', template, 'shop'];
      const unscoped = run(UNSCOPED, args);
      const scoped = run(SCOPED, args);
      assert.equal(unscoped.status, 0, unscoped.stderr);
      assert.equal(scoped.status, 0, scoped.stderr);
      assert.equal(unscoped.stdout, scoped.stdout);
      assert.equal(unscoped.stderr, scoped.stderr);
      const files = tree(join(unscoped.cwd, 'shop'));
      assert.deepEqual(files, tree(join(scoped.cwd, 'shop')));
      assert.equal(JSON.parse(files['package.json']).devDependencies['@push-based/vite-plugin-ngp'], own.version);
    });
  }

  it('prints the same help', () => {
    const unscoped = run(UNSCOPED, ['--help']);
    assert.equal(unscoped.status, 0);
    assert.match(unscoped.stdout, /^Usage: create-ngp/);
    assert.equal(unscoped.stdout, run(SCOPED, ['--help']).stdout);
  });

  it('fails the same way on an unknown template', () => {
    const unscoped = run(UNSCOPED, ['--no-interactive', '--template', 'nope']);
    const scoped = run(SCOPED, ['--no-interactive', '--template', 'nope']);
    assert.equal(unscoped.status, 1);
    assert.equal(unscoped.status, scoped.status);
    assert.equal(unscoped.stdout + unscoped.stderr, scoped.stdout + scoped.stderr);
  });
});
