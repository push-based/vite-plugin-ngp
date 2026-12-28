// What setupTestBed() promises, with or without zone.js.
import {Component, inject, NgZone} from '@angular/core';
import {TestBed} from '@angular/core/testing';
import {describe, expect, inject as provided, it} from 'vitest';
import {Clock} from './clock';
import {GREETING} from './greeting';

declare const Zone: unknown;

@Component({selector: 'app-greeter', template: '{{ greeting }}'})
class Greeter {
  readonly greeting = inject(GREETING);
}

describe('setupTestBed', () => {
  it('gives every test the providers from the setup file', () => {
    const fixture = TestBed.createComponent(Greeter);
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toBe('from the setup file');
  });

  // Each of these two configures the module, which Angular refuses once a test before it has
  // created a component, unless TestBed was reset in between.
  it('resets TestBed after a test', () => {
    TestBed.configureTestingModule({providers: [{provide: GREETING, useValue: 'first'}]});
    expect(TestBed.createComponent(Greeter).componentInstance.greeting).toBe('first');
  });

  it('starts the next test on a fresh TestBed', () => {
    TestBed.configureTestingModule({providers: [{provide: GREETING, useValue: 'second'}]});
    expect(TestBed.createComponent(Greeter).componentInstance.greeting).toBe('second');
  });

  // Angular applies the setting when a test configures its module, not before.
  it('fails a test on an element no component knows', () => {
    TestBed.configureTestingModule({});
    TestBed.overrideComponent(Clock, {set: {template: '<app-nobody />'}});
    expect(() => TestBed.createComponent(Clock)).toThrow(/'app-nobody' is not a known element/);
  });

  // With `isolate: false` a later file may get a new document, in a context that keeps TestBed.
  it('attaches the component to the document of this file', () => {
    if (typeof document !== 'undefined') {
      expect(document.body.contains(TestBed.createComponent(Clock).nativeElement)).toBe(true);
    }
  });

  it('uses zone change detection exactly when zone.js is loaded', () => {
    // Zoneless, TestBed provides a NoopNgZone, which isn't an NgZone.
    expect(TestBed.inject(NgZone) instanceof NgZone).toBe(typeof Zone !== 'undefined');
  });

  // `zone` is what the run's config says the app uses, passed through Vitest's `provide`.
  it('has zone.js loaded only for an app that names it in polyfills', () => {
    expect(typeof Zone !== 'undefined').toBe((provided as (key: string) => unknown)('zone'));
  });
});
