// findAngularLibraries decides which packages a server environment bundles (and links) instead of
// leaving them to Node. Checked against a fake node_modules.

import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import {test} from 'node:test';
import {appPackageJson, findAngularLibraries, packagePathPattern, packagePattern} from '../dist/angular-libraries.js';
import {usesAngularSsr} from '../dist/angular-ssr.js';

async function writePackage(dir, pkg) {
  await fs.mkdir(dir, {recursive: true});
  await fs.writeFile(path.join(dir, 'package.json'), JSON.stringify(pkg));
}

test('finds Angular libraries, directly and through other Angular libraries', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ngp-libs-'));
  const modules = path.join(root, 'node_modules');
  await writePackage(root, {
    dependencies: {'@angular/core': '*', '@ngrx/store': '*', 'ui-kit': '*', rxjs: '*', missing: '*'},
  });
  await writePackage(path.join(modules, '@angular/core'), {peerDependencies: {rxjs: '*'}});
  await writePackage(path.join(modules, '@ngrx/store'), {peerDependencies: {'@angular/core': '*'}});
  // Reached only through ui-kit, and installed under it, as npm does on a version conflict.
  await writePackage(path.join(modules, 'ui-kit'), {dependencies: {'@angular/core': '*', 'ui-icons': '*', tslib: '*'}});
  await writePackage(path.join(modules, 'ui-kit/node_modules/ui-icons'), {peerDependencies: {'@angular/core': '*'}});
  await writePackage(path.join(modules, 'rxjs'), {dependencies: {tslib: '*'}});
  await writePackage(path.join(modules, 'tslib'), {});

  assert.deepEqual(findAngularLibraries(root), ['@ngrx/store', 'ui-icons', 'ui-kit']);
});

test("an app without a package.json of its own takes the nearest one above, as in a monorepo's apps/web", async () => {
  const workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'ngp-libs-'));
  const root = path.join(workspace, 'apps/web');
  await fs.mkdir(root, {recursive: true});
  await writePackage(workspace, {dependencies: {'ui-kit': '*', '@angular/ssr': '*'}});
  await writePackage(path.join(workspace, 'node_modules/ui-kit'), {peerDependencies: {'@angular/core': '*'}});

  assert.equal(appPackageJson(root), path.join(workspace, 'package.json'));
  assert.deepEqual(findAngularLibraries(root), ['ui-kit']);
  assert.equal(usesAngularSsr(root), true);
  // Its own wins, when it has one.
  await writePackage(root, {dependencies: {}});
  assert.deepEqual(findAngularLibraries(root), []);
  assert.equal(usesAngularSsr(root), false);
});

test('packagePattern matches a package and its subpaths only', () => {
  const pattern = packagePattern('@ngrx/store');
  assert.ok(pattern.test('@ngrx/store'));
  assert.ok(pattern.test('@ngrx/store/testing'));
  assert.ok(!pattern.test('@ngrx/store-devtools'));
  assert.ok(!pattern.test('x@ngrx/store'));
});

test('devDependencies count only when asked for', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ngp-libs-'));
  await writePackage(root, {dependencies: {'ui-kit': '*'}, devDependencies: {'@testing-library/angular': '*'}});
  await writePackage(path.join(root, 'node_modules/ui-kit'), {peerDependencies: {'@angular/core': '*'}});
  await writePackage(path.join(root, 'node_modules/@testing-library/angular'), {peerDependencies: {'@angular/core': '*'}});

  assert.deepEqual(findAngularLibraries(root), ['ui-kit']);
  assert.deepEqual(findAngularLibraries(root, {devDependencies: true}), ['@testing-library/angular', 'ui-kit']);
});

test('peerDependencies count, as in a monorepo project that lists nothing else', async () => {
  const workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'ngp-libs-'));
  const root = path.join(workspace, 'libs/ui');
  await writePackage(workspace, {dependencies: {'@angular/core': '*', '@ngrx/store': '*', rxjs: '*'}});
  await writePackage(path.join(workspace, 'node_modules/@ngrx/store'), {peerDependencies: {'@angular/core': '*'}});
  await writePackage(path.join(workspace, 'node_modules/rxjs'), {});
  await writePackage(root, {peerDependencies: {'@ngrx/store': '*', rxjs: '*'}});

  // On the server, and under Vitest.
  assert.deepEqual(findAngularLibraries(root), ['@ngrx/store']);
  assert.deepEqual(findAngularLibraries(root, {devDependencies: true}), ['@ngrx/store']);
});

test('packagePathPattern matches files inside a package, at any depth of node_modules', () => {
  const pattern = packagePathPattern('@ngrx/store');
  assert.ok(pattern.test('/app/node_modules/@ngrx/store/fesm2022/ngrx-store.mjs'));
  assert.ok(pattern.test('/app/node_modules/ui-kit/node_modules/@ngrx/store/index.mjs'));
  assert.ok(pattern.test('C:\\app\\node_modules\\@ngrx\\store\\index.mjs'));
  assert.ok(!pattern.test('/app/node_modules/@ngrx/store-devtools/index.mjs'));
  assert.ok(!pattern.test('/app/src/@ngrx/store/index.ts'));
});
