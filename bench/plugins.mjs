// Installs published releases of the plugin into .work/plugins/<version>, for the `ngp@<version>`
// and `ngp-notc@<version>` tools (lib/tools.mjs): the way to find which release changed a number.
//
// Each release is installed with npm and without its peers, so it resolves Vite, TypeScript and
// Angular from bench/node_modules, as the other tools do, and runs on the ngp build it carries.
// The exception is a release that names one Angular version rather than a range, as the releases
// before 0.4.3 do: its ngp only loads with that Angular's compiler, so it gets `@angular/compiler`
// and `@angular/compiler-cli` at that version next to it. The app still runs on the bench's
// Angular, so such a release's row says what its compiler needed, not that its output is right.
//
// Usage: node plugins.mjs 0.3.0,0.4.7
//        node plugins.mjs ngp-notc@0.3.0,ngp@0.4.7,cli    (a --tools list: other tools are skipped)

import {execFileSync} from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {BENCH} from './lib/apps.mjs';
import {PLUGINS_DIR, RELEASE_TOOL} from './lib/tools.mjs';

const BENCH_ANGULAR = JSON.parse(fs.readFileSync(path.join(BENCH, 'node_modules/@angular/compiler/package.json'), 'utf8')).version;

const versions = new Set();
for (const item of (process.argv[2] ?? '').split(',').map((s) => s.trim())) {
  const version = RELEASE_TOOL.exec(item)?.[2] ?? (/^\d+\.\d+\.\d+(?:-[\w.]+)?$/.test(item) ? item : null);
  if (version) versions.add(version);
}
if (versions.size === 0) console.log('no published release named, nothing to install');

for (const version of versions) {
  const dir = path.join(PLUGINS_DIR, version);
  fs.rmSync(dir, {recursive: true, force: true});
  fs.mkdirSync(dir, {recursive: true});
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({name: `bench-plugin-${version}`, private: true}, null, 2) + '\n');
  // Its own .npmrc: npm reads the nearest one, and bench/'s is pnpm's.
  fs.writeFileSync(path.join(dir, '.npmrc'), 'legacy-peer-deps=true\naudit=false\nfund=false\n');
  execFileSync('npm', ['install', '--no-package-lock', `@push-based/vite-plugin-ngp@${version}`], {cwd: dir, stdio: 'inherit'});
  const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'node_modules/@push-based/vite-plugin-ngp/package.json'), 'utf8'));
  const angular = pkg.peerDependencies?.['@angular/compiler'] ?? '';
  const pinned = /^\d+\.\d+\.\d+(?:-[\w.]+)?$/.test(angular) && angular !== BENCH_ANGULAR;
  if (pinned) execFileSync('npm', ['install', '--no-package-lock', `@angular/compiler@${angular}`, `@angular/compiler-cli@${angular}`], {cwd: dir, stdio: 'inherit'});
  console.log(`vite-plugin-ngp ${pkg.version}${pinned ? `, with Angular ${angular}'s compiler` : ''} -> ${path.relative(process.cwd(), dir)}`);
}
