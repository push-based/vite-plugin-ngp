import {NgZone} from '@angular/core';
import {fakeAsync, TestBed, tick, waitForAsync} from '@angular/core/testing';
import {Clock} from './clock';

/** Vitest's test functions, as one spec gets them from the globals and the other from an import. */
export interface Api {
  describe: (name: string, body: () => void) => void;
  it: {(name: string, body: () => unknown): void; each: (cases: number[]) => (name: string, body: (value: number) => void) => void};
  beforeEach: (body: () => unknown) => void;
  expect: (value: unknown) => {toBe(expected: unknown): void};
}

/** Seven tests that pass only when each runs in zone.js's ProxyZone, on zone change detection. */
export function zoneCases({describe, it, beforeEach, expect}: Api): void {
  describe('a zone.js app', () => {
    let ticks = 0;

    beforeEach(
      fakeAsync(() => {
        setTimeout(() => ticks++, 5);
        tick(5);
      }),
    );

    it(
      'runs fakeAsync in a hook and in a test',
      fakeAsync(() => {
        let done = false;
        setTimeout(() => (done = true), 10);
        tick(10);
        expect(done).toBe(true);
        expect(ticks > 0).toBe(true);
      }),
    );

    it(
      'keeps fakeAsync in charge after an await',
      fakeAsync(() => {
        const fixture = TestBed.createComponent(Clock);
        void fixture.componentInstance.load();
        tick(50);
        fixture.detectChanges();
        expect(fixture.nativeElement.textContent).toBe('loaded');
      }),
    );

    it(
      'waits for a timer in waitForAsync',
      waitForAsync(() => {
        setTimeout(() => expect(ticks > 0).toBe(true), 5);
      }),
    );

    it('detects changes when a timer fires in the zone', async () => {
      const fixture = TestBed.createComponent(Clock);
      fixture.autoDetectChanges();
      TestBed.inject(NgZone).run(() => fixture.componentInstance.later());
      await new Promise((resolve) => setTimeout(resolve, 150));
      await fixture.whenStable();
      expect(fixture.nativeElement.textContent).toBe('timer');
    });

    it('gives TestBed a real NgZone', () => {
      // Zoneless, TestBed provides a NoopNgZone, which isn't an NgZone.
      expect(TestBed.inject(NgZone) instanceof NgZone).toBe(true);
    });

    it.each([1, 2])('keeps it.each, case %s', (value) => {
      expect(value > 0).toBe(true);
    });
  });
}
