// Vitest setup file for an Nx workspace's specs (Ghostfolio, Ever Gauzy): runs the setup files the
// spec's own Jest project names.
//
// Under Nx every workspace project has a jest.config.ts, and their setupFilesAfterEnv can differ
// (Ever Gauzy: most start the zone test env from their own src/test-setup.ts, some with
// errorOnUnknownElements, some add the workspace's jest.angular-defaults.ts, desktop-ui-lib also
// stubs the Electron bridge). An app's vitest.config.ngp.mjs runs every in-scope spec in one Vitest
// project, so this file finds the jest.config.ts nearest above the spec file and imports the files
// its setupFilesAfterEnv lists, in order, as Jest would.

import * as fs from 'node:fs';
import * as path from 'node:path';
import {fileURLToPath} from 'node:url';
import {expect} from 'vitest';

const root = path.dirname(fileURLToPath(import.meta.url));
const spec = expect.getState().testPath;
if (!spec) throw new Error('bench-jest-projects: no test path in the setup file');

let dir = path.dirname(spec);
while (!fs.existsSync(path.join(dir, 'jest.config.ts'))) {
  if (dir === root || dir === path.dirname(dir)) throw new Error(`bench-jest-projects: no jest.config.ts above ${spec}`);
  dir = path.dirname(dir);
}
const config = fs.readFileSync(path.join(dir, 'jest.config.ts'), 'utf8');
const list = config.match(/setupFilesAfterEnv:\s*\[([^\]]*)\]/)?.[1] ?? '';
for (const [, entry] of list.matchAll(/'([^']+)'/g)) {
  await import(path.resolve(entry.replace('<rootDir>', dir)));
}
