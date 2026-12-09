// What @angular/build's unit-test builder runs before the app's own setup file, written out for
// the plugin's side of the bench (vitest.config.ngp.mjs): the polyfills (Squidex's build has
// zone.js, and the builder adds zone.js/testing), then its TestBed init, from
// @angular/build/src/builders/unit-test/runners/vitest/build-options.js. Squidex has
// @angular/localize installed, so the builder imports its init too.
import '@angular/localize/init';
import 'zone.js';
import 'zone.js/testing';
import {NgModule, provideZoneChangeDetection} from '@angular/core';
import {getTestBed, ɵgetCleanupHook as getCleanupHook, TestComponentRenderer} from '@angular/core/testing';
import {BrowserTestingModule, platformBrowserTesting} from '@angular/platform-browser/testing';
import {ɵgetDOM} from '@angular/common';
import {afterEach, beforeEach} from 'vitest';

declare const Zone: unknown;

beforeEach(getCleanupHook(false));
afterEach(getCleanupHook(true));

// Looks the document up on every call, as the builder's renderer does: with isolate: false a
// cached document goes stale between files on jsdom.
class DynamicDOMTestComponentRenderer extends TestComponentRenderer {
  override insertRootElement(rootElId: string, tagName = 'div') {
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
    providers: [
      ...(typeof Zone !== 'undefined' ? [provideZoneChangeDetection()] : []),
      {provide: TestComponentRenderer, useClass: DynamicDOMTestComponentRenderer},
    ],
  })
  class TestModule {}

  getTestBed().initTestEnvironment([BrowserTestingModule, TestModule], platformBrowserTesting(), {
    errorOnUnknownElements: true,
    errorOnUnknownProperties: true,
  });
}
