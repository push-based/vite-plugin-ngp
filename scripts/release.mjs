// What the Release and Publish workflows run (docs/releasing.md). Two commands:
//
//   node scripts/release.mjs version [--version <v>] [--dry-run] [--branch <name>]
//     Works out the next version with Nx: <v> when given, else from the conventional commits since
//     the last tag on this branch. Refuses it unless it follows the rules in release-version.mjs,
//     then runs `nx release --skip-publish`: CHANGELOG.md, the `release: <v>` commit, the v<v> tag,
//     the push and the GitHub release. With --dry-run it prints all that and changes nothing.
//     --branch stands in for the current branch, to try the rules from another one.
//
//   node scripts/release.mjs dist-tag <v>
//     Prints the npm dist-tag Publish gives <v>, from the plugin's dist-tags on npm now.
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {parseArgs} from 'node:util';
import {checkVersion, pickDistTag} from './release-version.mjs';

const PACKAGE = '@push-based/vite-plugin-ngp';
const root = new URL('..', import.meta.url);

const {positionals, values} = parseArgs({
  allowPositionals: true,
  options: {
    version: {type: 'string'},
    branch: {type: 'string'},
    'dry-run': {type: 'boolean', default: false},
  },
});

const [command, arg] = positionals;

if (command === 'dist-tag') {
  if (!arg) fail('Usage: node scripts/release.mjs dist-tag <version>');
  console.log(pickDistTag(arg.replace(/^v/, ''), npmDistTags()));
} else if (command === 'version') {
  await version();
} else {
  fail('Usage: node scripts/release.mjs version [--version <v>] [--dry-run] | dist-tag <v>');
}

async function version() {
  const {ReleaseClient, release} = await import('nx/release');
  const specifier = values.version?.replace(/^v/, '') || undefined;
  const dryRun = values['dry-run'];
  const branch = values.branch ?? git('rev-parse', '--abbrev-ref', 'HEAD');
  const angular = angularVersion();

  if (branch === 'main' && !/-/.test(angular)) {
    fail(
      `main builds ngp from Angular ${angular}, a release, and main publishes prereleases only. ` +
        'Release from the minor\'s branch, or move main to an Angular prerelease first.',
    );
  }
  if (branch === 'main' && !specifier) {
    fail(
      `main releases a prerelease named after the Angular prerelease ngp is built from (${angular}): ` +
        `run Release with version ${angular}, or ${angular}.1 and so on for further releases on it.`,
    );
  }

  // Nx's own answer first, written nowhere, so a version off the rules never gets a commit or tag.
  // Nx refuses `release.git` for the version step on its own, so this one client reads nx.json's
  // release config without it; `release` below uses nx.json as it is.
  const {git: _git, ...config} = JSON.parse(readFileSync(new URL('nx.json', root), 'utf8')).release;
  const planned = await new ReleaseClient(config, true).releaseVersion({specifier, dryRun: true, verbose: false});
  const next = planned.workspaceVersion;
  if (!next) {
    console.log('No commit since the last release on this branch bumps the version. Nothing to release.');
    return;
  }
  try {
    checkVersion({version: next, angular, branch});
  } catch (error) {
    fail(`Not releasing ${next} from ${branch}: ${error.message}`);
  }
  console.log(`Releasing ${next} from ${branch}, with ngp built from Angular ${angular}.`);

  // Pass Nx's own answer back as the specifier, so the real run can't pick another version.
  await release({specifier: next, skipPublish: true, dryRun, yes: true, verbose: false});
}

function angularVersion() {
  const env = readFileSync(new URL('toolchain/versions.env', root), 'utf8');
  const match = /^ANGULAR_NPM_VERSION=(\S+)$/m.exec(env);
  if (!match) fail('toolchain/versions.env has no ANGULAR_NPM_VERSION.');
  return match[1];
}

function npmDistTags() {
  try {
    return JSON.parse(execFileSync('npm', ['view', PACKAGE, 'dist-tags', '--json'], {encoding: 'utf8'}) || '{}');
  } catch (error) {
    // Before a package's first version npm answers E404: no tags yet.
    if (String(error.stderr ?? error).includes('E404')) return {};
    throw error;
  }
}

function git(...args) {
  return execFileSync('git', args, {encoding: 'utf8', cwd: root}).trim();
}

function fail(message) {
  console.error(message);
  process.exit(1);
}
