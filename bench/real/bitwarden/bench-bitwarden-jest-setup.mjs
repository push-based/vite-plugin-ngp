// Vitest setup file for Bitwarden's specs: runs the setup files the spec's own Jest project names,
// in Jest's order (setupFiles, then setupFilesAfterEnv).
//
// Every app and library in the repository has a jest.config.js, and they differ: most import
// @bitwarden/ui-common/setup-jest (jest-preset-angular's zone setup with errorOnUnknownElements and
// errorOnUnknownProperties) from their test.setup.ts and add their own globals after it, libs/common
// sets window.crypto and custom matchers, the generator libraries have none. vitest.config.ngp.mjs
// runs every in-scope spec in one Vitest project, so this file finds the jest.config.js nearest
// above the spec file, loads it as Jest would (it's CommonJS), and imports the files it lists.
// (bench-jest-projects.mjs in real/shared does the same for Nx's jest.config.ts files.)
//
// First, once per worker, a patch of Node's CommonJS resolver sends `require('@jest/globals')` from
// packages Node loads itself (jest-mock-extended) to bench-bitwarden-jest-globals.cjs; see there.

import * as fs from 'node:fs';
import {createRequire} from 'node:module';
import * as path from 'node:path';
import {fileURLToPath} from 'node:url';
import {expect} from 'vitest';

const root = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);

// Vitest's VM pools, which the bench runs these specs in, refuse module.registerHooks, and the
// node:module a spec file imports is Vitest's stand-in. They resolve a package's require() with
// the worker's real CommonJS resolver, so the patch goes there, once per worker.
const shim = path.join(root, 'bench-bitwarden-jest-globals.cjs');
const nodeModule = process.getBuiltinModule('node:module');
const resolveFilename = nodeModule._resolveFilename;
if (!resolveFilename.__benchJestGlobals) {
  const patched = function (request, parent, ...rest) {
    return request === '@jest/globals' && parent?.filename?.includes('/node_modules/') ? shim : resolveFilename.call(this, request, parent, ...rest);
  };
  patched.__benchJestGlobals = true;
  nodeModule._resolveFilename = patched;
}
const spec = expect.getState().testPath;
if (!spec) throw new Error('bench-bitwarden-jest-setup: no test path in the setup file');

let dir = path.dirname(spec);
while (!fs.existsSync(path.join(dir, 'jest.config.js'))) {
  if (dir === root || dir === path.dirname(dir)) throw new Error(`bench-bitwarden-jest-setup: no jest.config.js above ${spec}`);
  dir = path.dirname(dir);
}
const config = require(path.join(dir, 'jest.config.js'));
for (const entry of [...(config.setupFiles ?? []), ...(config.setupFilesAfterEnv ?? [])]) {
  await import(path.resolve(dir, entry.replace('<rootDir>', dir)));
}
