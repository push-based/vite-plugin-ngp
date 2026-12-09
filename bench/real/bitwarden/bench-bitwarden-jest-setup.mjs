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
// First, once per worker, a Node module hook sends `require('@jest/globals')` from packages Node
// loads itself (jest-mock-extended) to bench-bitwarden-jest-globals.cjs; see there.

import * as fs from 'node:fs';
import module, {createRequire} from 'node:module';
import * as path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {expect} from 'vitest';

const root = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);

if (!globalThis.__benchJestGlobalsHook) {
  globalThis.__benchJestGlobalsHook = true;
  const shim = pathToFileURL(path.join(root, 'bench-bitwarden-jest-globals.cjs')).href;
  module.registerHooks({
    resolve(specifier, context, next) {
      return specifier === '@jest/globals' && context.parentURL?.includes('/node_modules/') ? {url: shim, shortCircuit: true} : next(specifier, context);
    },
  });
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
