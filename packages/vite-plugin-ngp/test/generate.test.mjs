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

describe('library', () => {
  /** A monorepo root as create-ngp writes it: a package.json and a tsconfig.base.json. */
  function workspace(name = 'shop', base = {compilerOptions: {strict: true}}) {
    const dir = join(work, `w${count++}`);
    mkdirSync(join(dir, 'apps/web/src/app'), {recursive: true});
    writeFileSync(join(dir, 'package.json'), JSON.stringify({name}));
    writeFileSync(join(dir, 'tsconfig.base.json'), typeof base === 'string' ? base : JSON.stringify(base));
    return dir;
  }

  it('writes libs/<name> with a component, and maps @<scope>/<name> in tsconfig.base.json', () => {
    const dir = workspace();
    const files = plan({schematic: 'library', name: 'Cart', project: join(dir, 'apps/web')});
    assert.deepEqual(names(dir, files), [
      'libs/cart/src/index.ts',
      'libs/cart/src/lib/cart/cart.css',
      'libs/cart/src/lib/cart/cart.html',
      'libs/cart/src/lib/cart/cart.spec.ts',
      'libs/cart/src/lib/cart/cart.ts',
      'libs/cart/src/test-setup.ts',
      'libs/cart/tsconfig.json',
      'libs/cart/vitest.config.ts',
      'tsconfig.base.json',
    ]);
    const base = files.find((f) => f.path.endsWith('tsconfig.base.json'));
    assert.equal(base.update, true);
    assert.deepEqual(JSON.parse(base.content), {compilerOptions: {strict: true, paths: {'@shop/cart': ['./libs/cart/src/index.ts']}}});
    assert.equal(files.find((f) => f.path.endsWith('index.ts')).content, "export * from './lib/cart/cart';\n");
    assert.match(files.find((f) => f.path.endsWith('cart.ts')).content, /selector: 'lib-cart'/);
    assert.match(files.find((f) => f.path.endsWith('vitest.config.ts')).content, /tsconfigPaths: true/);
  });

  it('takes a scoped root name as it is, and --import-path over both', () => {
    assert.ok(JSON.parse(plan({schematic: 'library', name: 'a', project: workspace('@acme/shop')}).at(-1).content).compilerOptions.paths['@acme/a']);
    const custom = plan({schematic: 'library', name: 'a', project: workspace(), importPath: '@x/y'}).at(-1);
    assert.deepEqual(Object.keys(JSON.parse(custom.content).compilerOptions.paths), ['@x/y']);
  });

  it('refuses outside a monorepo, a taken import path, folders, and a tsconfig.base.json with comments', () => {
    assert.throws(() => plan({schematic: 'library', name: 'a', project: project('app')}), /A library needs a monorepo/);
    const taken = workspace('shop', {compilerOptions: {paths: {'@shop/a': ['./elsewhere.ts']}}});
    assert.throws(() => plan({schematic: 'library', name: 'a', project: taken}), /already maps @shop\/a/);
    assert.throws(() => plan({schematic: 'library', name: 'x/a', project: workspace()}), /straight under libs/);
    assert.throws(() => plan({schematic: 'library', name: 'a', project: workspace('shop', '{ // no\n }')}), /Is there a comment in it\?/);
  });

  it('writes and lists the update from the CLI', () => {
    const dir = workspace();
    const result = spawnSync(process.execPath, [CLI, 'lib', 'cart'], {cwd: dir, encoding: 'utf8'});
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /CREATE libs\/cart\/src\/index\.ts/);
    assert.match(result.stdout, /UPDATE tsconfig\.base\.json/);
    assert.match(readFileSync(join(dir, 'tsconfig.base.json'), 'utf8'), /"@shop\/cart"/);
  });
});

describe('--route', () => {
  const ROUTES = `import type { Routes } from '@angular/router';

export const routes: Routes = [
  { path: '', loadComponent: () => import('./home').then((m) => m.Home) },
];
`;

  it("adds a lazy route at the end of app.routes.ts's routes", () => {
    const dir = project('app');
    writeFileSync(join(dir, 'src/app/app.routes.ts'), ROUTES);
    const files = plan({schematic: 'component', name: 'admin/UserList', project: dir, route: '/users/'});
    const routes = files.find((f) => f.path.endsWith('app.routes.ts'));
    assert.equal(routes.update, true);
    assert.equal(
      routes.content,
      ROUTES.replace(
        '];',
        "  { path: 'users', loadComponent: () => import('./admin/user-list/user-list').then((m) => m.UserList) },\n];",
      ),
    );
  });

  it('adds the comma the last route lacks, and skips brackets in strings and comments', () => {
    const dir = project('app');
    writeFileSync(join(dir, 'src/app/app.routes.ts'), "export const routes = [\n  // a ] in a comment\n  { path: ']', redirectTo: '/' }\n];\n");
    const routes = plan({schematic: 'component', name: 'a', project: dir, route: 'a'}).find((f) => f.update);
    assert.match(routes.content, /redirectTo: '\/' },\n  \{ path: 'a', loadComponent: \(\) => import\('\.\/a\/a'\)/);
  });

  it('refuses a taken path, another schematic, and a routes file it cannot read', () => {
    const dir = project('app');
    writeFileSync(join(dir, 'src/app/app.routes.ts'), ROUTES);
    assert.throws(() => plan({schematic: 'component', name: 'a', project: dir, route: ''}), /already has a route at ''/);
    assert.throws(() => plan({schematic: 'service', name: 'a', project: dir, route: 'a'}), /--route is for a component/);
    writeFileSync(join(dir, 'src/app/app.routes.ts'), 'export default [];\n');
    assert.throws(() => plan({schematic: 'component', name: 'a', project: dir, route: 'a'}), /Can't find `export const routes/);
    assert.throws(() => plan({schematic: 'component', name: 'a', project: project('app'), route: 'a'}), /--route needs .*app\.routes\.ts/);
  });
});

describe('exports from a library', () => {
  it("adds the new file to src/index.ts, once, and not with export: false or outside src/lib", () => {
    const lib = project('lib');
    writeFileSync(join(lib, 'src/index.ts'), "export * from './lib/ui/ui';\n");
    const files = plan({schematic: 'component', name: 'card', project: lib});
    assert.equal(files.find((f) => f.update).content, "export * from './lib/ui/ui';\nexport * from './lib/card/card';\n");
    assert.equal(plan({schematic: 'pipe', name: 'price', project: lib}).find((f) => f.update).content.split('\n').at(-2), "export * from './lib/price-pipe';");
    assert.equal(plan({schematic: 'component', name: 'card', project: lib, export: false}).some((f) => f.update), false);
    writeFileSync(join(lib, 'src/index.ts'), "export * from './lib/card/card';");
    assert.equal(plan({schematic: 'component', name: 'card', project: lib}).some((f) => f.update), false, 'already exported');

    const app = project('app');
    writeFileSync(join(app, 'src/index.ts'), '');
    assert.equal(plan({schematic: 'component', name: 'card', project: app}).some((f) => f.update), false);
  });
});

describe('application', () => {
  function workspace(scripts = {build: 'vite build apps/web'}) {
    const dir = join(work, `w${count++}`);
    mkdirSync(dir, {recursive: true});
    writeFileSync(join(dir, 'package.json'), JSON.stringify({name: 'shop', scripts}));
    writeFileSync(join(dir, 'tsconfig.base.json'), '{}');
    return dir;
  }

  it("writes apps/<name> as create-ngp's apps/web, and its scripts", () => {
    const dir = workspace();
    const files = plan({schematic: 'application', name: 'Admin', project: dir});
    const paths = names(dir, files);
    assert.ok(paths.includes('apps/admin/src/main.ts') && paths.includes('apps/admin/vite.config.ts') && paths.includes('apps/admin/src/app/app.spec.ts'));
    assert.match(files.find((f) => f.path.endsWith('index.html')).content, /<title>admin<\/title>/);
    assert.deepEqual(JSON.parse(files.find((f) => f.update).content).scripts, {
      build: 'vite build apps/web',
      'dev:admin': 'vite dev apps/admin',
      'build:admin': 'vite build apps/admin',
      'preview:admin': 'vite preview apps/admin',
    });
  });

  it('writes vp scripts after vp migrate, and refuses taken scripts, folders and no monorepo', () => {
    const vp = plan({schematic: 'application', name: 'admin', project: workspace({build: 'vp build apps/web'})});
    assert.equal(JSON.parse(vp.find((f) => f.update).content).scripts['dev:admin'], 'vp dev apps/admin');
    assert.throws(() => plan({schematic: 'application', name: 'admin', project: workspace({'dev:admin': 'x'})}), /already has dev:admin/);
    assert.throws(() => plan({schematic: 'application', name: 'x/admin', project: workspace()}), /straight under apps/);
    assert.throws(() => plan({schematic: 'application', name: 'admin', project: project('app')}), /An application needs a monorepo/);
  });

  it("is in step with create-ngp's templates", () => {
    const result = spawnSync(process.execPath, [join(import.meta.dirname, '..', 'scripts', 'application-files.mjs'), '--check'], {encoding: 'utf8'});
    assert.equal(result.status, 0, result.stderr);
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
