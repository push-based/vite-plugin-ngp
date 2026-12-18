import assert from 'node:assert/strict';
import {test} from 'node:test';
import {checkVersion, pickDistTag} from './release-version.mjs';

const ok = (version, angular, branch) => assert.doesNotThrow(() => checkVersion({version, angular, branch}));
const refused = (version, angular, branch, pattern) =>
  assert.throws(() => checkVersion({version, angular, branch}), pattern);

test('main releases the Angular prerelease ngp is built from, and numbered releases on it', () => {
  ok('22.4.0-next.2', '22.4.0-next.2', 'main');
  ok('22.4.0-next.2.1', '22.4.0-next.2', 'main');
  ok('22.4.0-next.2.12', '22.4.0-next.2', 'main');
});

test('main refuses another prerelease than the one ngp is built from', () => {
  refused('22.4.0-next.0', '22.4.0-next.2', 'main', /built from Angular 22\.4\.0-next\.2/);
  refused('22.4.0-next.3', '22.4.0-next.2', 'main', /built from Angular 22\.4\.0-next\.2/);
  refused('22.4.0-rc.0', '22.4.0-next.2', 'main', /built from Angular 22\.4\.0-next\.2/);
  refused('22.4.0-next.2.0', '22.4.0-next.2', 'main', /built from Angular/);
  refused('22.4.0-next.2.a', '22.4.0-next.2', 'main', /built from Angular/);
  refused('22.4.1-next.2', '22.4.0-next.2', 'main', /built from Angular/);
});

test('main refuses releases', () => {
  refused('22.4.0', '22.4.0-next.2', 'main', /so a release is 22\.4\.0-next\.2/);
  refused('22.4.0', '22.4.0', 'main', /main publishes prereleases only/);
});

test("a minor's branch releases that minor, with any patch of ours", () => {
  ok('22.3.0', '22.3.2', '22.3.x');
  ok('22.3.1', '22.3.2', '22.3.x');
  ok('22.3.7', '22.3.4', '22.3.x');
  ok('22.4.0-rc.0', '22.4.0-rc.0', '22.4.x');
  ok('22.4.0-rc.0.1', '22.4.0-rc.0', '22.4.x');
});

test("a minor's branch refuses other minors", () => {
  refused('22.4.0', '22.4.0', '22.3.x', /22\.3\.x releases 22\.3 versions/);
  refused('22.3.0', '22.3.2', '22.4.x', /22\.4\.x releases 22\.4 versions/);
});

test('a version off Angular\'s minor is refused, and says why', () => {
  // Nx's patch bump from the last tag before the first release of a minor.
  refused('0.4.8', '22.3.2', '22.3.x', /first release of a minor gives its version: 22\.3\.0/);
  // Nx's bump for a breaking change.
  refused('23.0.0', '22.3.2', '22.3.x', /breaking change/);
  refused('22.5.0', '22.4.0', '22.4.x', /isn't on Angular 22\.4/);
});

test('a prerelease on a branch built from an Angular release is refused', () => {
  refused('22.3.1-next.0', '22.3.2', '22.3.x', /is a prerelease/);
});

test('other branches never release', () => {
  refused('22.3.1', '22.3.2', 'fix/something', /main or a <major>\.<minor>\.x branch/);
  refused('22.3.1', '22.3.2', 'HEAD', /main or a <major>\.<minor>\.x branch/);
});

test('a release takes latest, and a prerelease next, when they move forward', () => {
  assert.equal(pickDistTag('22.3.0', {latest: '0.4.7'}), 'latest');
  assert.equal(pickDistTag('22.3.1', {latest: '22.3.0', next: '22.4.0-next.2'}), 'latest');
  assert.equal(pickDistTag('22.4.0-next.2', {latest: '22.3.0'}), 'next');
  assert.equal(pickDistTag('22.4.0-next.2.1', {latest: '22.3.0', next: '22.4.0-next.2'}), 'next');
  assert.equal(pickDistTag('22.4.0-next.3', {latest: '22.3.0', next: '22.4.0-next.2.1'}), 'next');
  assert.equal(pickDistTag('22.4.0', {latest: '22.3.4', next: '22.4.0-rc.1'}), 'latest');
  assert.equal(pickDistTag('22.2.0', {}), 'latest');
});

test('a tag never moves backwards: an older line takes its own tag', () => {
  assert.equal(pickDistTag('22.3.5', {latest: '22.4.1'}), 'v22.3-latest');
  assert.equal(pickDistTag('22.4.0-rc.2', {latest: '22.3.4', next: '22.5.0-next.0'}), 'v22.4-next');
  // Publishing the same version again (Publish rerun by hand) doesn't touch the tag either.
  assert.equal(pickDistTag('22.3.1', {latest: '22.3.1'}), 'v22.3-latest');
});
