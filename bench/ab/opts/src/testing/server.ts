// `@push-based/vite-plugin-ngp/testing/server`: TestBed on the server platform, for specs in Node
// on Domino, the DOM Angular renders with on the server.

// Domino's `Element`, `Node`, `Event` and the rest as globals. First, so they exist before any
// other Angular module loads. It's imported for what it does, under a name, because TypeScript
// copies `import '...'` into the declaration file, where an app without `@angular/platform-server`
// would fail on it (test/public-types.test.mjs).
import * as dominoGlobals from '@angular/platform-server/init';
// Ahead of the platform's modules, because it loads `@angular/core/testing`, and with it the JIT
// compiler. Where Node loads Angular unlinked, as in Vitest projects that share the root config's
// server, the platform's modules need that compiler the moment they load.
import {initTestBed, type SetupTestBedOptions} from './testbed.js';
import {platformServerTesting, ServerTestingModule} from '@angular/platform-server/testing';

export type {SetupTestBedOptions} from './testbed.js';

/**
 * Starts TestBed on the server platform and resets it around every test. Call it once, in a
 * Vitest setup file, and import this module before any other that loads Angular.
 */
export function setupTestBed(options?: SetupTestBedOptions): void {
  // Keeps the import above in the compiled module.
  void dominoGlobals;
  initTestBed(ServerTestingModule, platformServerTesting, options);
}
