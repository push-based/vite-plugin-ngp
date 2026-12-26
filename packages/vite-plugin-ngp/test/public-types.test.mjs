// The declaration files the package ships may import only what every install has: Node, the
// package's dependencies and its required peers. An optional peer isn't there in an app that
// doesn't use its feature, and that app's type check then fails on the plugin's own types as soon
// as it sets `skipLibCheck: false` (#176). Run `pnpm build` first; needs no ngp build.

import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import {isBuiltin} from 'node:module';
import * as path from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import ts from 'typescript';

const pkgDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(pkgDir, 'dist');
const pkg = JSON.parse(await fs.readFile(path.join(pkgDir, 'package.json'), 'utf8'));

/** `@scope/name/sub` to `@scope/name`, `name/sub` to `name`. */
function packageOf(specifier) {
  return specifier.split('/').slice(0, specifier.startsWith('@') ? 2 : 1).join('/');
}

/** Every module each declaration file names, in an import, an export or an `import()` type. */
async function declaredImports() {
  const imports = [];
  for (const name of await fs.readdir(dist, {recursive: true})) {
    if (!name.endsWith('.d.ts')) {
      continue;
    }
    const {importedFiles} = ts.preProcessFile(await fs.readFile(path.join(dist, name), 'utf8'), true, true);
    imports.push(...importedFiles.map((imported) => ({file: name, specifier: imported.fileName})));
  }
  return imports;
}

test('the declaration files import nothing an install can be without', async () => {
  const optional = Object.entries(pkg.peerDependenciesMeta ?? {}).flatMap(([name, meta]) => (meta.optional ? [name] : []));
  const always = new Set([...Object.keys(pkg.dependencies ?? {}), ...Object.keys(pkg.peerDependencies ?? {}).filter((name) => !optional.includes(name))]);
  const imports = await declaredImports();
  const external = imports.filter(({specifier}) => !specifier.startsWith('.') && !isBuiltin(specifier));

  // The scan finds all three forms: `from 'vite'`, a relative import, and `import("magic-string")`.
  assert.ok(imports.some(({file, specifier}) => file === 'index.d.ts' && specifier === 'vite'));
  assert.ok(imports.some(({file, specifier}) => file === 'index.d.ts' && specifier === './i18n.js'));
  assert.ok(external.some(({specifier}) => specifier === 'magic-string'));
  assert.ok(optional.includes('@angular/localize'), 'this test is about the optional peers, and @angular/localize is one');

  const missing = external.filter(({specifier}) => !always.has(packageOf(specifier)));
  assert.deepEqual(missing, [], `declaration files import packages that aren't dependencies or required peers`);
});

test('every source map carries its sources, because the package ships dist/ without src/', async () => {
  // Vite reads the map of a module it serves, the testing entries for one, and without the
  // sources in it prints "points to missing source files" on every run of an installed package.
  let maps = 0;
  for (const name of await fs.readdir(dist, {recursive: true})) {
    if (!name.endsWith('.js.map')) {
      continue;
    }
    const map = JSON.parse(await fs.readFile(path.join(dist, name), 'utf8'));
    assert.equal(map.sourcesContent?.filter((source) => typeof source === 'string').length, map.sources.length, name);
    maps++;
  }
  assert.ok(maps > 0);
});
