// The TestBed init that @angular/build's unit-test builder runs before the app's own setup files,
// written out for the plugin's side of the bench (vitest.config.ngp.mjs), from
// @angular/build/src/builders/unit-test/runners/vitest/build-options.js, with angular.json's
// providersFile (src/test-providers.ts, zoneless change detection) as the builder imports it.
// OpenProject's polyfills have no zone.js, so the builder adds no zone.js/testing either, and
// @angular/localize isn't installed, so there's no localize init.
import {NgModule} from '@angular/core';
import {getTestBed, ɵgetCleanupHook as getCleanupHook, TestComponentRenderer} from '@angular/core/testing';
import {BrowserTestingModule, platformBrowserTesting} from '@angular/platform-browser/testing';
import {ɵgetDOM} from '@angular/common';
import {afterEach, beforeEach} from 'vitest';
import providers from './src/test-providers';

beforeEach(getCleanupHook(false));
afterEach(getCleanupHook(true));

class DynamicDOMTestComponentRenderer extends TestComponentRenderer {
  override insertRootElement(rootElId:string, tagName = 'div') {
    this.removeAllRootElements();
    const doc = ɵgetDOM().getDefaultDocument();
    if (doc?.body) {
      const rootElement = doc.createElement(tagName);
      rootElement.setAttribute('id', rootElId);
      doc.body.appendChild(rootElement);
    }
  }

  override removeAllRootElements() {
    const dom = ɵgetDOM();
    const doc = dom.getDefaultDocument();
    if (doc && typeof doc.querySelectorAll === 'function') {
      for (const root of Array.from(doc.querySelectorAll('[id^=root]'))) dom.remove(root);
    }
  }
}

const ANGULAR_TESTBED_SETUP = Symbol.for('@angular/cli/testbed-setup');
const g = globalThis as Record<symbol, unknown>;
if (!g[ANGULAR_TESTBED_SETUP]) {
  g[ANGULAR_TESTBED_SETUP] = true;

  @NgModule({
    providers: [...providers, {provide: TestComponentRenderer, useClass: DynamicDOMTestComponentRenderer}],
  })
  class TestModule {}

  getTestBed().initTestEnvironment([BrowserTestingModule, TestModule], platformBrowserTesting(), {
    errorOnUnknownElements: true,
    errorOnUnknownProperties: true,
  });
}
