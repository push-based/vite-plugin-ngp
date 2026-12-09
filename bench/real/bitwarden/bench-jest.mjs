// Runs Bitwarden's own spec runner the way `npm test` does: Jest from the repository root, with the
// root jest.config.js and its projects (each app and library has its own jest.config.js, most on
// jest-preset-angular). The harness passes the spec files; Jest runs each one in the project whose
// roots hold it.
//
//   node bench-jest.mjs <spec file>...
//
// What it adds to `npm test`, all of it command-line options:
// - --runTestsByPath, so each argument is a file, not a regular expression over every path.
// - --coverage=false: the root config collects coverage (collectCoverage: true), which the bench
//   turns off on both sides.
// - --cacheDirectory .jest-cache, so the harness can clear the transform cache for a cold run.
//   Jest's default is a folder under the OS's temp directory.
// - --ci, so a missing snapshot fails instead of being written.

import {createRequire} from 'node:module';
import * as path from 'node:path';
import {fileURLToPath} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const jest = createRequire(import.meta.url).resolve('jest/bin/jest');
const specs = process.argv.slice(2);
if (!specs.length) throw new Error('Usage: node bench-jest.mjs <spec file>...');

process.chdir(here);
process.argv = [process.argv[0], jest, '--ci', '--coverage=false', '--cacheDirectory', path.join(here, '.jest-cache'), '--runTestsByPath', ...specs];
await import(jest);
