// The type-check runs TypeScript 7's native binary from `@typescript/typescript-<platform>-<arch>`,
// which the plugin lists as optional dependencies instead of depending on the `typescript@7`
// launcher. These tests keep the 21 pins on one version and check the binary they resolve to.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import * as fs from 'node:fs';
import {createRequire} from 'node:module';
import {test} from 'node:test';
import {tsgoBin} from '../dist/type-check.js';

const require = createRequire(import.meta.url);
const pkg = require('../package.json');
const pins = pkg.optionalDependencies ?? {};

// The platforms `typescript@7.1.2` lists in its own optionalDependencies. When the pins move to a
// new TypeScript 7, compare this with `npm view typescript@<version> optionalDependencies`.
const PLATFORMS = [
  'aix-ppc64',
  'android-arm64',
  'darwin-arm64',
  'darwin-x64',
  'freebsd-arm64',
  'freebsd-x64',
  'linux-arm',
  'linux-arm64',
  'linux-loong64',
  'linux-mips64el',
  'linux-ppc64',
  'linux-riscv64',
  'linux-s390x',
  'linux-x64',
  'netbsd-arm64',
  'netbsd-x64',
  'openbsd-arm64',
  'openbsd-x64',
  'sunos-x64',
  'win32-arm64',
  'win32-x64',
];

test('pins every TypeScript 7 platform package, all to one exact version', () => {
  assert.deepEqual(Object.keys(pins).sort(), PLATFORMS.map((p) => `@typescript/typescript-${p}`).sort());
  const versions = new Set(Object.values(pins));
  assert.equal(versions.size, 1, `the platform packages are pinned to different versions: ${[...versions].join(', ')}`);
  assert.match([...versions][0], /^7\.\d+\.\d+$/);
});

test('depends on no `typescript` package of its own', () => {
  // pnpm 11 and later link any copy of `typescript` the plugin depends on, alias or not, under the
  // name `typescript` inside the plugin, and resolve its TypeScript 6 peer to it.
  for (const field of ['dependencies', 'optionalDependencies']) {
    for (const [name, spec] of Object.entries(pkg[field] ?? {})) {
      assert.notEqual(name, 'typescript', `${field} lists typescript`);
      assert.doesNotMatch(String(spec), /^npm:typescript@/, `${field}.${name} is an alias of typescript`);
    }
  }
});

test('resolves the binary for this platform, at the pinned version', () => {
  const name = `@typescript/typescript-${process.platform}-${process.arch}`;
  const installed = require(`${name}/package.json`);
  assert.equal(installed.version, pins[name]);
  assert.deepEqual([installed.os, installed.cpu], [[process.platform], [process.arch]]);
  const exe = tsgoBin();
  assert.ok(fs.existsSync(exe.replace(/^\\\\\?\\/, '')), exe);
  assert.equal(execFileSync(exe, ['--version'], {encoding: 'utf8'}).trim(), `Version ${pins[name]}`);
});

test('names the missing package and why', () => {
  // A platform with a pin whose package this install doesn't have: optional dependencies were omitted.
  const other = process.platform === 'aix' ? ['sunos', 'x64'] : ['aix', 'ppc64'];
  assert.throws(() => tsgoBin(...other), (error) => {
    assert.match(error.message, new RegExp(`@typescript/typescript-${other.join('-')}`));
    assert.match(error.message, /optional dependency/);
    return true;
  });
  // A platform TypeScript 7 publishes nothing for.
  assert.throws(() => tsgoBin('plan9', 'x64'), (error) => {
    assert.match(error.message, /@typescript\/typescript-plan9-x64/);
    assert.match(error.message, /publishes no binary for plan9-x64/);
    return true;
  });
});
