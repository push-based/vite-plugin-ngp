// jest-preset-angular's setup-env/zoneless, as an ES module for Vitest: the same TestBed setup
// (BrowserTestingModule, zoneless change detection, an ErrorHandler that rethrows). The original
// is CommonJS that require()s @angular/core, which under Vitest would load a second, unlinked copy
// of Angular from Node. An app's vitest.config.ngp.mjs aliases the package path here, so the app's
// own Jest setup file runs unchanged.

import {COMPILER_OPTIONS, ErrorHandler, NgModule, provideZonelessChangeDetection} from '@angular/core';
import {getTestBed} from '@angular/core/testing';
import {BrowserTestingModule, platformBrowserTesting} from '@angular/platform-browser/testing';

class ZonelessTestModule {}
NgModule({
  providers: [
    provideZonelessChangeDetection(),
    {provide: ErrorHandler, useValue: {handleError: (e) => {
      throw e;
    }}},
  ],
})(ZonelessTestModule);

export function setupZonelessTestEnv(options) {
  // jest-preset-angular still reads the deprecated globalThis.ngJest, ahead of the argument.
  const {extraProviders = [], ...testEnvironmentOptions} = globalThis.ngJest?.testEnvironmentOptions ?? options ?? {};
  getTestBed().initTestEnvironment(
    [BrowserTestingModule, ZonelessTestModule],
    platformBrowserTesting([{provide: COMPILER_OPTIONS, useValue: {}, multi: true}, ...extraProviders]),
    testEnvironmentOptions,
  );
}
