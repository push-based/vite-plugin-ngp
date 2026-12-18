// The rules a release's version and npm dist-tag follow (docs/releasing.md, decision 106). No I/O
// here: scripts/release.mjs reads the branch, the Angular version and npm's dist-tags, and the
// tests in release-version.test.mjs pin each rule.
//
// A version is `<Angular major>.<Angular minor>.<our patch>`. `main` publishes prereleases named
// after the Angular prerelease ngp is built from (22.4.0-next.2, then 22.4.0-next.2.1); each
// `<major>.<minor>.x` branch publishes that minor's RCs and releases.
import {createRequire} from 'node:module';

// semver comes with nx, which the workspace installs; the root package doesn't depend on it.
const require = createRequire(createRequire(import.meta.url).resolve('nx'));
const semver = require('semver');

/** `22.3.x` for a minor's branch, `main` for next. Any other branch doesn't release. */
const MINOR_BRANCH = /^(\d+)\.(\d+)\.x$/;

/**
 * Throws, with the rule that failed, unless `version` may be released from `branch` while ngp is
 * built from Angular `angular` (ANGULAR_NPM_VERSION in toolchain/versions.env).
 */
export function checkVersion({version, angular, branch}) {
  const v = semver.parse(version);
  if (!v) throw new Error(`${version} isn't a semver version.`);
  const a = semver.parse(angular);
  if (!a) throw new Error(`Angular's version ${angular} isn't a semver version.`);

  if (v.major !== a.major || v.minor !== a.minor) {
    throw new Error(
      `${version} isn't on Angular ${a.major}.${a.minor}, which this branch builds ngp from ` +
        `(${angular}). A release's major and minor are Angular's. ` +
        (v.major > a.major
          ? 'A breaking change bumps the major in Nx; it belongs on main, released with the next Angular minor.'
          : `The first release of a minor gives its version: ${a.major}.${a.minor}.0 or Angular's prerelease.`),
    );
  }

  if (a.prerelease.length) {
    const ours = v.prerelease;
    const theirs = a.prerelease;
    const sameAsAngular = v.patch === a.patch && theirs.every((part, i) => ours[i] === part);
    const extra = ours.slice(theirs.length);
    const extraOk = extra.length === 0 || (extra.length === 1 && Number.isInteger(extra[0]) && extra[0] > 0);
    if (!sameAsAngular || !extraOk) {
      throw new Error(
        `ngp is built from Angular ${angular}, so a release is ${angular}, or ${angular}.1, ` +
          `${angular}.2 and so on for further releases on it, not ${version}.`,
      );
    }
  } else if (v.prerelease.length) {
    throw new Error(`${version} is a prerelease, but ngp is built from Angular ${angular}, a release.`);
  }

  if (branch === 'main') {
    if (!v.prerelease.length) {
      throw new Error(
        `main publishes prereleases only. ${version} is a release: release it from ${v.major}.${v.minor}.x.`,
      );
    }
    return;
  }
  const m = MINOR_BRANCH.exec(branch);
  if (!m) throw new Error(`Releases come from main or a <major>.<minor>.x branch, not ${branch}.`);
  if (Number(m[1]) !== v.major || Number(m[2]) !== v.minor) {
    throw new Error(`${branch} releases ${m[1]}.${m[2]} versions, not ${version}.`);
  }
}

/**
 * The one dist-tag Publish gives `version` (trusted publishing sets one tag, at publish time).
 * `tags` is the package's current dist-tags, `{}` before its first version. A release takes
 * `latest` and a prerelease `next`, unless that tag already points higher; then it takes its
 * line's tag, `v22.3-latest` or `v22.4-next`, so no tag ever moves backwards.
 */
export function pickDistTag(version, tags) {
  const v = semver.parse(version);
  if (!v) throw new Error(`${version} isn't a semver version.`);
  const channel = v.prerelease.length ? 'next' : 'latest';
  const current = tags[channel];
  if (!current || semver.gt(version, current)) return channel;
  return `v${v.major}.${v.minor}-${channel}`;
}
