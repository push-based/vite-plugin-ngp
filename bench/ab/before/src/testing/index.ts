// `@push-based/vite-plugin-ngp/testing`: TestBed on the browser platform, for specs on jsdom,
// happy-dom or in Vitest's browser mode. `./server.ts` is the same on the server platform.

// First, because it loads `@angular/core/testing`, and with it the JIT compiler. Where Node loads
// Angular unlinked, as in Vitest projects that share the root config's server, the platform's
// modules need that compiler the moment they load.
import {initTestBed, type SetupTestBedOptions} from './testbed.js';
import {BrowserTestingModule, platformBrowserTesting} from '@angular/platform-browser/testing';

export type {SetupTestBedOptions} from './testbed.js';

/**
 * Starts TestBed on the browser platform and resets it around every test. Call it once, in a
 * Vitest setup file.
 */
export function setupTestBed(options?: SetupTestBedOptions): void {
  initTestBed(BrowserTestingModule, platformBrowserTesting, options);
}
