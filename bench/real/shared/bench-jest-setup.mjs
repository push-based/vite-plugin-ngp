// The `jest` global for Jest specs under Vitest; see bench-jest-compat.mjs. Runs first in every
// spec file, before the app's own setup.

import {vi} from 'vitest';

// Jest's modern fake timers fake everything below; Vitest's default leaves out nextTick and
// queueMicrotask. Faking nextTick breaks Vitest's own runner, so only queueMicrotask is added.
const JEST_TO_FAKE = ['Date', 'hrtime', 'performance', 'queueMicrotask', 'requestAnimationFrame', 'cancelAnimationFrame', 'requestIdleCallback', 'cancelIdleCallback', 'setImmediate', 'clearImmediate', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'];

// Jest calls a mock's implementation with the receiver `new` gave it, so an arrow function works as
// a constructor's mock and whatever object it returns is the instance. Vitest constructs the
// implementation, and an arrow function can't be constructed. Arrow implementations given through
// `jest` get a plain function around them, which `new` can call.
const constructible = (impl) => (typeof impl === 'function' && !impl.prototype ? function (...args) {
  return impl.apply(this, args);
} : impl);
const jestMock = (mock) => {
  for (const key of ['mockImplementation', 'mockImplementationOnce']) {
    const original = mock[key];
    mock[key] = (impl) => (original.call(mock, constructible(impl)), mock);
  }
  return mock;
};

const extras = {
  fn: (impl) => jestMock(vi.fn(constructible(impl))),
  spyOn: (...args) => jestMock(vi.spyOn(...args)),
  /** Jest's replaceProperty: sets a property, and restoreAllMocks puts it back. */
  replaceProperty(obj, key, value) {
    const had = Object.prototype.hasOwnProperty.call(obj, key);
    const original = obj[key];
    obj[key] = value;
    const restore = () => (had ? (obj[key] = original) : delete obj[key]);
    replaced.push(restore);
    const handle = {replaceValue: (v) => ((obj[key] = v), handle), restore};
    return handle;
  },
  useFakeTimers(config) {
    const {legacyFakeTimers, advanceTimers, doNotFake = [], now, timerLimit} = config ?? {};
    if (legacyFakeTimers) throw new Error('bench-jest-setup: legacy fake timers are not supported');
    return vi.useFakeTimers({
      toFake: JEST_TO_FAKE.filter((t) => !doNotFake.includes(t)),
      ...(now !== undefined ? {now} : {}),
      ...(timerLimit !== undefined ? {loopLimit: timerLimit} : {}),
      ...(advanceTimers ? {shouldAdvanceTime: true, advanceTimeDelta: typeof advanceTimers === 'number' ? advanceTimers : 20} : {}),
    });
  },
  restoreAllMocks() {
    while (replaced.length) replaced.pop()();
    return vi.restoreAllMocks();
  },
  retryTimes() {},
};
const replaced = [];

globalThis.jest = new Proxy(vi, {
  get(target, key) {
    if (key in extras) return extras[key];
    const v = Reflect.get(target, key);
    return typeof v === 'function' ? v.bind(target) : v;
  },
});

// Jest's `done` callback. A test or hook whose function takes a parameter gets `done`, and Jest
// waits until it's called; `done(error)` and `done.fail(error)` fail it. Vitest 5 passes its test
// context there instead and throws when a spec calls it, so the test ends before its assertions
// run. The globals are wrapped to give such a function a promise that settles on `done`.
const withDone = (fn) => {
  if (typeof fn !== 'function' || fn.length === 0) return fn;
  return function () {
    return new Promise((resolve, reject) => {
      const done = (error) => (error ? reject(error instanceof Error ? error : new Error(String(error))) : resolve());
      done.fail = (error) => reject(error instanceof Error ? error : new Error(String(error ?? 'done.fail()')));
      try {
        const r = fn.call(this, done);
        if (r && typeof r.then === 'function') r.then(undefined, reject);
      } catch (error) {
        reject(error);
      }
    });
  };
};
// Jest's focused and skipped aliases, which Vitest's globals leave out (zone.js/testing patches them).
Object.assign(globalThis, {fit: globalThis.it.only, xit: globalThis.it.skip, xtest: globalThis.test.skip, fdescribe: globalThis.describe.only, xdescribe: globalThis.describe.skip});
const wrapTest = (t) =>
  new Proxy(t, {
    apply: (target, self, [name, fn, ...rest]) => Reflect.apply(target, self, [name, withDone(fn), ...rest]),
    get: (target, key) => {
      const v = Reflect.get(target, key);
      if (key === 'each' && typeof v === 'function') return (...table) => v.apply(target, table);
      return ['only', 'skip', 'concurrent', 'sequential', 'fails'].includes(key) && typeof v === 'function' ? wrapTest(v) : v;
    },
  });
// Vitest's `each` finds its test or suite through `this`. zone.js/testing calls it with its own
// wrapper as `this` (Jest's doesn't care), so each `each` is pinned to its own chain.
for (const name of ['describe', 'fdescribe', 'xdescribe']) {
  const suite = globalThis[name];
  const each = suite?.each;
  if (typeof each === 'function') suite.each = (...table) => each.apply(suite, table);
}
for (const name of ['it', 'test', 'fit', 'xit', 'xtest']) if (typeof globalThis[name] === 'function') globalThis[name] = wrapTest(globalThis[name]);
for (const name of ['beforeEach', 'afterEach', 'beforeAll', 'afterAll']) {
  const hook = globalThis[name];
  if (typeof hook === 'function') globalThis[name] = (fn, ...rest) => hook(withDone(fn), ...rest);
}
