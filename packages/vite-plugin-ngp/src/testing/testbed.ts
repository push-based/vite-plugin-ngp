import {provideZoneChangeDetection, ɵɵdefineInjector, ɵɵdefineNgModule, type PlatformRef, type Type} from '@angular/core';
import {getTestBed, ɵgetCleanupHook as getCleanupHook} from '@angular/core/testing';
import {seeTroubleshooting} from '../troubleshooting.js';

/**
 * What `setupTestBed()` takes. Declared without Angular's types, because the plugin doesn't list
 * `@angular/core` as a dependency: `providers` are Angular providers, and the rest is Angular's
 * `TestEnvironmentOptions`.
 */
export interface SetupTestBedOptions {
  /** Providers every test gets, as if each `TestBed.configureTestingModule` listed them. */
  providers?: readonly unknown[];
  /** Whether a test fails on an element no component or schema knows. Defaults to `true`. */
  errorOnUnknownElements?: boolean;
  /** Whether a test fails on a property binding no component or schema knows. Defaults to `true`. */
  errorOnUnknownProperties?: boolean;
  /** Angular's teardown options. By default the test module is destroyed after each test. */
  teardown?: {destroyAfterEach: boolean; rethrowErrors?: boolean};
}

/** Set once TestBed has its platform in this context. */
const READY = Symbol.for('vite-plugin-ngp:testbed');
/**
 * Vitest's `beforeEach` and `afterEach`, which the plugin's own setup file leaves here ahead of
 * every other setup file (`../vitest-setup.ts`). Importing them from `vitest` here would resolve
 * from this package instead of from the app, and under Vite+ the app has no `vitest` to find.
 */
const HOOKS = Symbol.for('vite-plugin-ngp:vitest');

type Hook = (fn: () => void) => void;

declare const Zone: unknown;

/**
 * Starts TestBed on `platform` with `platformModule`, once per context, and registers Angular's
 * cleanup hooks for the test file being collected.
 */
export function initTestBed(platformModule: unknown, platform: () => unknown, options: SetupTestBedOptions = {}): void {
  // Angular registers these two itself, but only when `beforeEach` is a global as its testing
  // module loads, and Vitest's globals are off by default. They sit outside the guard because a
  // hook belongs to one test file: with `isolate: false` this runs again for every file in a
  // context that already has its platform.
  const context = globalThis as {[READY]?: boolean; [HOOKS]?: {beforeEach: Hook; afterEach: Hook}};
  const hooks = context[HOOKS];
  if (!hooks) {
    throw new Error('[vite-plugin-ngp] setupTestBed() runs in a Vitest setup file, with ngp() in the plugins of the Vitest config' + seeTroubleshooting('setup-testbed-outside-vitest'));
  }
  hooks.beforeEach(getCleanupHook(false));
  hooks.afterEach(getCleanupHook(true));

  if (context[READY]) {
    return;
  }
  context[READY] = true;

  const {providers = [], ...environment} = options;
  // An NgModule as the compiler would emit it, so the package needs no decorator and no JIT.
  class TestSetupModule {
    static ɵfac = () => new TestSetupModule();
    static ɵmod = ɵɵdefineNgModule({type: TestSetupModule});
    static ɵinj = ɵɵdefineInjector({
      // The app runs on zone.js when something loaded it: the plugin does, ahead of the setup
      // files, when `polyfills` names it. TestBed is zoneless unless told otherwise.
      providers: [...(typeof Zone === 'undefined' ? [] : [provideZoneChangeDetection()]), ...providers],
    });
  }
  getTestBed().initTestEnvironment([platformModule as Type<unknown>, TestSetupModule], platform() as PlatformRef, {
    errorOnUnknownElements: true,
    errorOnUnknownProperties: true,
    ...environment,
  });
}
