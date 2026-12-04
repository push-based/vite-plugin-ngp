// ngp-generate: which files each schematic writes, where, and what the CLI refuses. Whether the
// files compile, type-check and pass their specs is checked on a scaffolded app, in create-ngp's
// app.test.mjs. Run `pnpm build` first.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, relative} from 'node:path';
import {after, describe, it} from 'node:test';

import {camelize, classify, dasherize, plan, write} from '../dist/generate.js';

const CLI = join(import.meta.dirname, '..', 'bin', 'ngp-generate.js');
const work = mkdtempSync(join(tmpdir(), 'ngp-generate-'));
after(() => rmSync(work, {recursive: true, force: true}));

let count = 0;
/** A project folder with `src/<dirs>` in it. */
function project(...dirs) {
  const dir = join(work, `p${count++}`);
  for (const d of dirs) {
    mkdirSync(join(dir, 'src', d), {recursive: true});
  }
  return dir;
}

const names = (dir, files) => files.map((f) => relative(dir, f.path)).sort();

describe('names', () => {
  it('converts as the Angular CLI does', () => {
    assert.equal(dasherize('UserCard'), 'user-card');
    assert.equal(dasherize('user_card'), 'user-card');
    assert.equal(camelize('user-card'), 'userCard');
    assert.equal(classify('user-card'), 'UserCard');
    assert.equal(classify('UserCard'), 'UserCard');
  });
});

describe('plan', () => {
  it('writes a component into a folder of its own under src/app, with a spec', () => {
    const dir = project('app');
    const files = plan({schematic: 'component', name: 'UserCard', project: dir});
    assert.deepEqual(names(dir, files), [
      'src/app/user-card/user-card.css',
      'src/app/user-card/user-card.html',
      'src/app/user-card/user-card.spec.ts',
      'src/app/user-card/user-card.ts',
    ]);
    const ts = files.find((f) => f.path.endsWith('user-card.ts')).content;
    assert.match(ts, /selector: 'app-user-card'/);
    assert.match(ts, /templateUrl: '\.\/user-card\.html'/);
    assert.match(ts, /styleUrl: '\.\/user-card\.css'/);
    assert.match(ts, /export class UserCard \{\}/);
    assert.match(files.find((f) => f.path.endsWith('.spec.ts')).content, /from 'vitest'/);
  });

  it('writes everything else flat, with the CLI file names', () => {
    const dir = project('app');
    const all = ['service', 'directive', 'pipe', 'guard', 'interceptor', 'resolver'].flatMap((schematic) =>
      plan({schematic, name: 'auth', project: dir, skipTests: true}),
    );
    assert.deepEqual(names(dir, all), [
      'src/app/auth-guard.ts',
      'src/app/auth-interceptor.ts',
      'src/app/auth-pipe.ts',
      'src/app/auth-resolver.ts',
      'src/app/auth.ts',
      'src/app/auth.ts',
    ]);
    const content = all.map((f) => f.content).join('\n');
    assert.match(content, /export const authGuard: CanActivateFn = \(route, state\) =>/);
    assert.match(content, /export const authInterceptor: HttpInterceptorFn/);
    assert.match(content, /export const authResolver: ResolveFn<boolean>/);
    assert.match(content, /export class AuthPipe implements PipeTransform/);
    assert.match(content, /name: 'auth'/);
    assert.match(content, /selector: '\[appAuth\]'/);
  });

  it('puts folders in the name under the source root, and honours --flat and --no-flat', () => {
    const dir = project('app');
    assert.deepEqual(names(dir, plan({schematic: 'component', name: 'admin/UserCard', project: dir, flat: true, skipTests: true})), [
      'src/app/admin/user-card.css',
      'src/app/admin/user-card.html',
      'src/app/admin/user-card.ts',
    ]);
    assert.deepEqual(names(dir, plan({schematic: 'service', name: 'auth', project: dir, flat: false})), [
      'src/app/auth/auth.spec.ts',
      'src/app/auth/auth.ts',
    ]);
  });

  it('inlines the template and styles, or leaves styles out', () => {
    const dir = project('app');
    const inline = plan({schematic: 'component', name: 'a', project: dir, inlineTemplate: true, inlineStyle: true, skipTests: true});
    assert.deepEqual(names(dir, inline), ['src/app/a/a.ts']);
    assert.match(inline[0].content, /template: `<p>a works!<\/p>`/);
    assert.match(inline[0].content, /styles: ``/);
    const none = plan({schematic: 'component', name: 'b', project: dir, style: 'none', skipTests: true});
    assert.deepEqual(names(dir, none), ['src/app/b/b.html', 'src/app/b/b.ts']);
    assert.doesNotMatch(none.find((f) => f.path.endsWith('.ts')).content, /style/);
  });

  it('takes the style from src/styles.*, and the lib prefix and src/lib in a library', () => {
    const app = project('app');
    writeFileSync(join(app, 'src', 'styles.scss'), '');
    assert.ok(plan({schematic: 'component', name: 'a', project: app}).some((f) => f.path.endsWith('a.scss')));
    const lib = project('lib');
    const files = plan({schematic: 'component', name: 'button', project: lib, skipTests: true});
    assert.deepEqual(names(lib, files), ['src/lib/button/button.css', 'src/lib/button/button.html', 'src/lib/button/button.ts']);
    assert.match(files.find((f) => f.path.endsWith('button.ts')).content, /selector: 'lib-button'/);
  });

  it('writes a guard of each type', () => {
    const dir = project('app');
    const guard = plan({schematic: 'guard', name: 'unsaved', project: dir, implements: 'CanDeactivate', skipTests: true})[0];
    assert.match(guard.content, /CanDeactivateFn<unknown> = \(component, currentRoute, currentState, nextState\)/);
  });

  it('refuses a bad name, a project without src, and an existing file', () => {
    const dir = project('app');
    assert.throws(() => plan({schematic: 'component', name: '1st', project: dir}), /isn't a name/);
    assert.throws(() => plan({schematic: 'component', name: '../x', project: dir}), /isn't a name/);
    assert.throws(() => plan({schematic: 'component', name: 'x', project: join(work, 'nowhere')}), /has no src folder/);
    write(plan({schematic: 'service', name: 'auth', project: dir}));
    const before = readFileSync(join(dir, 'src/app/auth.ts'), 'utf8');
    assert.throws(() => plan({schematic: 'service', name: 'auth', project: dir}), /Not overwriting .*auth\.ts, .*auth\.spec\.ts/);
    assert.equal(readFileSync(join(dir, 'src/app/auth.ts'), 'utf8'), before);
  });
});

describe('CLI', () => {
  const run = (cwd, ...args) => spawnSync(process.execPath, [CLI, ...args], {cwd, encoding: 'utf8'});

  it('writes files and lists them, from the project folder or with --project', () => {
    const dir = project('app');
    const result = run(dir, 'c', 'user-card');
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /CREATE src\/app\/user-card\/user-card\.ts \(\d+ bytes\)/);
    assert.ok(readFileSync(join(dir, 'src/app/user-card/user-card.ts'), 'utf8'));
    const other = run(work, 'g', 'auth', '--project', relative(work, dir), '--implements', 'CanMatch');
    assert.equal(other.status, 0, other.stderr);
    assert.match(readFileSync(join(dir, 'src/app/auth-guard.ts'), 'utf8'), /CanMatchFn/);
  });

  it('writes nothing with --dry-run', () => {
    const dir = project('app');
    const result = run(dir, 'service', 'auth', '--dry-run');
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /CREATE src\/app\/auth\.ts/);
    assert.throws(() => readFileSync(join(dir, 'src/app/auth.ts')));
  });

  it('says what is wrong and exits 1', () => {
    const dir = project('app');
    for (const [args, message] of [
      [['widget', 'x'], /unknown schematic 'widget'/],
      [['component'], /a component needs a name/],
      [['component', 'a', 'b'], /one name at a time/],
      [['component', 'a', '--style', 'styl'], /unknown --style 'styl'/],
      [['guard', 'a', '--implements', 'CanLoad'], /unknown --implements 'CanLoad'/],
      [['component', 'a', '--nope'], /Unknown option '--nope'/],
    ]) {
      const result = run(dir, ...args);
      assert.equal(result.status, 1, args.join(' '));
      assert.match(result.stderr, message);
    }
    assert.equal(run(dir).status, 1);
    assert.equal(run(dir, '--help').status, 0);
  });
});
