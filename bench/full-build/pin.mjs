// Puts the marketplace app on the packed plugin and the Angular prerelease full-send is built for.
// node pin.mjs <app checkout> <plugin tarball>, then `npm install --force` in the checkout.
import * as fs from 'node:fs';
import * as path from 'node:path';
import {useDemo} from './app.mjs';

const [app, tarball] = process.argv.slice(2);
const ANGULAR = '22.4.0-next.1';
useDemo(app);
const file = path.join(app, 'package.json');
const pkg = JSON.parse(fs.readFileSync(file, 'utf8'));
for (const deps of [pkg.dependencies, pkg.devDependencies]) {
  for (const name of Object.keys(deps)) {
    if (name.startsWith('@angular/')) deps[name] = ANGULAR;
  }
}
pkg.devDependencies['@push-based/vite-plugin-ngp'] = `file:${path.resolve(tarball)}`;
pkg.devDependencies['tsrs'] = '7.1.0';
fs.writeFileSync(file, JSON.stringify(pkg, null, 2) + '\n');
