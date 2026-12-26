import {NgZone} from '@angular/core';
import {fakeAsync, TestBed, tick, waitForAsync} from '@angular/core/testing';
import {Clock} from './clock';

/** Vitest's test functions, as one spec gets them from the globals and the other from an import. */
export interface Api {
  describe: (name: string, body: () => unknown) => void;
  // Vitest's own type, loosely: the cases below go through its modifiers.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  it: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  test: any;
  beforeEach: (body: () => unknown) => void;
  expect: (value: unknown) => {toBe(expected: unknown): void};
}

/** Whether the caller runs in the zone `fakeAsync` and `waitForAsync` look for. */
const inProxyZone = () => (globalThis as unknown as {Zone: {current: {get(key: string): unknown}}}).Zone.current.get('ProxyZoneSpec') != null;

/**
 * Seventeen tests that pass only when each runs in zone.js's ProxyZone, on zone change detection,
 * and one without a body. The last ten go through parts of Vitest's API that zone.js's own patch for Vitest drops or misses.
 */
export function zoneCases({describe, it, test, beforeEach, expect}: Api): void {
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

    it.each([1, 2])('keeps it.each, case %s', (value: number) => {
      expect(value > 0).toBe(true);
    });

    it(
      'runs a body that follows its options',
      {timeout: 5000},
      fakeAsync(() => {
        let done = false;
        setTimeout(() => (done = true), 10);
        tick(10);
        expect(done).toBe(true);
      }),
    );

    it.concurrent.each([1])('keeps chained modifiers, case %s', async () => {
      expect(inProxyZone()).toBe(true);
    });

    test.fails('keeps test.fails', () => {
      // Passes when the body throws, which it does only in the zone.
      if (inProxyZone()) {
        throw new Error('as the test expects');
      }
    });

    // A case can be a class or a function, and is not the body.
    it.each`
      component | text
      ${Clock}  | ${'idle'}
    `('keeps a class among the cases of a table, $text', ({component, text}: {component: typeof Clock; text: string}) => {
      expect(component).toBe(Clock);
      expect(new component().text).toBe(text);
      expect(inProxyZone()).toBe(true);
    });

    it('keeps a property of Vitest\'s that a proxy has to return as it is', () => {
      expect(typeof it.fn).toBe('function');
    });

    // As a patch on top of this one calls them, Analog's for one.
    it.each.apply(it, [[1]])('runs a body that came through apply(), case %s', () => {
      expect(inProxyZone()).toBe(true);
    });

    it.call(undefined, 'runs a body that came through call()', () => {
      expect(inProxyZone()).toBe(true);
    });

    // A class as the name is not the body, and a test without one keeps its name.
    it(Clock);

    it(Clock, ({task}: {task: {name: string; suite: {tasks: {name: string; mode: string}[]}}}) => {
      expect(task.name).toBe('Clock');
      expect(task.suite.tasks.filter((sibling) => sibling.name === 'Clock').length).toBe(2);
      expect(inProxyZone()).toBe(true);
    });
  });

  // A suite of its own: Vitest reads the parameters of every hook around a test with fixtures, and
  // stops at the ones of the function fakeAsync() returns.
  describe('a test with fixtures', () => {
    const withAnswer = test.extend({answer: async ({}, use: (value: number) => Promise<void>) => use(42)});

    withAnswer.beforeEach(({answer}: {answer: number}) => {
      expect(answer).toBe(42);
      expect(inProxyZone()).toBe(true);
    });

    withAnswer('runs a test from test.extend, with its fixture', ({answer}: {answer: number}) => {
      expect(answer).toBe(42);
      expect(inProxyZone()).toBe(true);
    });
  });

  // Vitest takes an async suite, and zone.js's patch for Vitest throws on its first await.
  describe('a suite that awaits', async () => {
    await Promise.resolve();

    it('registers its tests', () => {
      expect(inProxyZone()).toBe(true);
    });
  });
}
