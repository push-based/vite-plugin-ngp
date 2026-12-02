// Moves the @angular/* packages the workspace installs to another release, to run the tests on an
// Angular the plugin accepts but the repo doesn't pin. The plugin's peer range stays as it is.
//
//   node packages/vite-plugin-ngp/scripts/use-angular.mjs newest    the newest release in the peer range
//   node packages/vite-plugin-ngp/scripts/use-angular.mjs 22.3.0    that release
//
// It only rewrites package.json files. Afterwards run `pnpm install --no-frozen-lockfile`, then the
// tests, without `pnpm build` or `pnpm toolchain` in between: the point is to run the plugin and
// the ngp build made on the pinned release against another one, as an app on that release does.
// `git checkout` the manifests and pnpm-lock.yaml to go back. ci.yml runs it as its last steps.
import {execFileSync} from 'node:child_process';
import {readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';

const root = join(import.meta.dirname, '..', '..', '..');
// The workspace's own manifests. create-ngp's templates keep the pinned release (check-pins.mjs).
const MANIFESTS = ['package.json', 'packages/vite-plugin-ngp/package.json', 'playground/package.json', 'site/package.json'];
// Packages under @angular/ that angular/angular-cli releases, not angular/angular. The CLI doesn't
// publish every framework patch (there is a framework 22.3.2 and no @angular/ssr 22.3.2), so each
// one moves to the CLI's newest release of the same minor that isn't newer than the framework's.
// Only what the workspace installs is listed; add a name here when a manifest gains one.
const FROM_ANGULAR_CLI = ['@angular/ssr'];

const wanted = process.argv[2];
if (!wanted) {
  console.error('usage: use-angular.mjs <version> | newest');
  process.exit(1);
}
const range = JSON.parse(readFileSync(join(root, 'packages/vite-plugin-ngp/package.json'), 'utf8')).peerDependencies['@angular/compiler'];
const version = wanted === 'newest' ? published(`@angular/compiler@${range}`).sort(compare).at(-1) : wanted;
if (!version) {
  throw new Error(`no @angular/compiler on npm satisfies ${range}`);
}
const fromCli = Object.fromEntries(FROM_ANGULAR_CLI.map((name) => [name, cliRelease(name, version)]));

for (const file of MANIFESTS) {
  const manifest = JSON.parse(readFileSync(join(root, file), 'utf8'));
  for (const field of ['dependencies', 'devDependencies']) {
    for (const name of Object.keys(manifest[field] ?? {})) {
      if (name.startsWith('@angular/')) {
        manifest[field][name] = fromCli[name] ?? version;
      }
    }
  }
  writeFileSync(join(root, file), JSON.stringify(manifest, null, 2) + '\n');
}
console.log(`the framework's @angular/* packages in the workspace are now ${version} (the plugin accepts ${range})`);
for (const [name, cli] of Object.entries(fromCli)) {
  console.log(`${name} is now ${cli}, angular-cli's newest ${minor(version)} release up to ${version}`);
}

/** Every version of a package npm has for a spec such as `name@range`, in no particular order. */
function published(spec) {
  const out = execFileSync('npm', ['view', spec, 'version', '--json'], {encoding: 'utf8'});
  // npm prints nothing when no version matches, and a bare string when exactly one does.
  return out.trim() ? [JSON.parse(out)].flat() : [];
}

/** The newest release of an angular-cli package in the framework release's minor, at or below it. */
function cliRelease(name, framework) {
  const candidates = published(`${name}@>=${minor(framework)}.0-0 <=${framework}`);
  if (candidates.length === 0) {
    throw new Error(`no ${name} on npm in ${minor(framework)} at or below ${framework}`);
  }
  return candidates.sort(compare).at(-1);
}

function minor(version) {
  return version.split('.').slice(0, 2).join('.');
}

/** Orders two versions as semver does: a release after its own prereleases, `rc.0` after `next.4`. */
function compare(a, b) {
  const [coreA, preA] = split(a);
  const [coreB, preB] = split(b);
  for (let i = 0; i < 3; i++) {
    if (coreA[i] !== coreB[i]) {
      return coreA[i] - coreB[i];
    }
  }
  if (!preA || !preB) {
    return (preA ? 0 : 1) - (preB ? 0 : 1);
  }
  for (let i = 0; i < Math.max(preA.length, preB.length); i++) {
    const [x, y] = [preA[i], preB[i]];
    if (x === y) {
      continue;
    }
    if (x === undefined || y === undefined) {
      return x === undefined ? -1 : 1;
    }
    const [nx, ny] = [/^\d+$/.test(x), /^\d+$/.test(y)];
    if (nx && ny) {
      return Number(x) - Number(y);
    }
    // A numeric identifier sorts before a word; two words sort as text.
    return nx !== ny ? (nx ? -1 : 1) : x < y ? -1 : 1;
  }
  return 0;
}

function split(version) {
  const [core, pre] = version.split(/-(.*)/s);
  return [core.split('.').map(Number), pre?.split('.')];
}
