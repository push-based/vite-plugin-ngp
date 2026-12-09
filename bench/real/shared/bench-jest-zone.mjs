// jest-preset-angular's setup-env/zone, as an ES module for Vitest: Zone.js and zone.js/testing,
// then TestBed on the browser platform with zone change detection. The original is CommonJS that
// require()s @angular/core, which under Vitest would load a second, unlinked copy of Angular from
// Node. An app's vitest.config.ngp.mjs aliases the package path here, so the app's own setup files
// run unchanged.
//
// zone.js/testing patches the test globals when it finds a global `jest`, which
// bench-jest-setup.mjs defines first: each describe and test runs in a ProxyZone, so fakeAsync,
// tick and flush work as they do under Jest.

import 'zone.js';
import 'zone.js/testing';
import {COMPILER_OPTIONS, NgModule, provideZoneChangeDetection} from '@angular/core';
import {getTestBed} from '@angular/core/testing';
import {BrowserTestingModule, platformBrowserTesting} from '@angular/platform-browser/testing';

class ZoneTestModule {}
NgModule({providers: [provideZoneChangeDetection()]})(ZoneTestModule);

export function setupZoneTestEnv(options) {
  // jest-preset-angular still reads the deprecated globalThis.ngJest, ahead of the argument.
  const {extraProviders = [], ...testEnvironmentOptions} = globalThis.ngJest?.testEnvironmentOptions ?? options ?? {};
  getTestBed().initTestEnvironment(
    [BrowserTestingModule, ZoneTestModule],
    platformBrowserTesting([{provide: COMPILER_OPTIONS, useValue: {}, multi: true}, ...extraProviders]),
    testEnvironmentOptions,
  );
}
