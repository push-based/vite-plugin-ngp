// Removes the extra copies of Angular that Yarn's nohoist leaves in the install, wherever they
// match the copy at node_modules/@angular/<name> to the version. Node then resolves every
// `@angular/*` import to that one copy, as tsconfig.base.json's `paths` already tell TypeScript to.
//
// Why: package.json's `workspaces.nohoist: ["**/@angular*/**"]` gives each workspace under apps/
// and packages/, and each library that depends on Angular, its own copy of @angular/core,
// @angular/router and the rest: 79 copies of @angular/core after install. ngc follows `paths` and
// sees one RouterModule. vite-plugin-ngp's compiler resolves `@angular/router` from
// packages/ui-core/shared/ to packages/ui-core/node_modules/@angular/router instead, so the shared
// module's RouterModule is a second class with a second RouterOutlet. AppComponent then lists
// RouterOutlet twice in its `dependencies`, Vite dedupes both to one class at runtime, and Angular
// stops at NG0309 "Directive RouterOutlet matches multiple times". A plugin bug: the compiler
// should resolve the way tsc does, `paths` first. Remove this step when it does.
//
// Both tools run on the deduped install, so they compile the same code. Copies of another version
// (a CLI's own @angular/build) stay.
//
// Usage: node bench-dedupe-angular.mjs   (from the workspace root)

import * as fs from 'node:fs';
import * as path from 'node:path';
import {execFileSync} from 'node:child_process';

const root = process.cwd();
const version = (dir) => {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).version;
  } catch {
    return undefined;
  }
};
const hoisted = path.join(root, 'node_modules', '@angular');
const want = Object.fromEntries(fs.readdirSync(hoisted).map((name) => [name, version(path.join(hoisted, name))]));

let removed = 0;
let kept = 0;
const list = (dir) => {
  try {
    return fs.readdirSync(dir, {withFileTypes: true}).filter((e) => e.isDirectory() || e.isSymbolicLink());
  } catch {
    return [];
  }
};
// node_modules/<pkg>/node_modules/..., the way Yarn nests a package's own dependencies.
const visitNodeModules = (nm) => {
  for (const e of list(nm)) {
    if (e.name === '@angular' && nm !== path.join(root, 'node_modules')) {
      for (const {name} of list(path.join(nm, e.name))) {
        const copy = path.join(nm, e.name, name);
        if (want[name] && version(copy) === want[name]) {
          fs.rmSync(copy, {recursive: true, force: true});
          removed++;
        } else kept++;
      }
    } else if (e.name.startsWith('@')) for (const p of list(path.join(nm, e.name))) visitPackage(path.join(nm, e.name, p.name));
    else if (!e.name.startsWith('.')) visitPackage(path.join(nm, e.name));
  }
};
const visitPackage = (dir) => {
  const nm = path.join(dir, 'node_modules');
  if (fs.existsSync(nm) && !fs.lstatSync(dir).isSymbolicLink()) visitNodeModules(nm);
};
// The workspaces: every directory with a package.json that git tracks, the root among them.
const manifests = execFileSync('git', ['ls-files', '--', 'package.json', '*/package.json'], {cwd: root, encoding: 'utf8'});
for (const m of manifests.split('\n').filter(Boolean)) visitPackage(path.join(root, path.dirname(m)));
console.log(`removed ${removed} nested @angular copies that match the hoisted ones; kept ${kept}`);
