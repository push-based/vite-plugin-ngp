// Jasmine on Vitest, for the real apps whose specs are written for Karma and Jasmine. A Vitest
// setup file: it replaces the globals Vitest's `globals: true` defines with Jasmine-shaped ones and
// adds the Jasmine API the specs use, built on Vitest's own expect, vi.fn and fake timers. Both
// apps' vitest.config.ngp.mjs load it before the app's own test.ts. It's the bench's, not the
// plugin's: a team moving off Karma would write the same layer or rewrite the specs.
//
// What it covers, from what DSpace's and Super Productivity's specs call:
// - describe/it/beforeEach/afterEach/beforeAll/afterAll with Jasmine's semantics: a `done`
//   callback (with done.fail), `this` shared by a spec's hooks and body, fit/fdescribe/xit/
//   xdescribe, pending() and fail(). With zone.js loaded, every body runs in a ProxyZone, as
//   zone.js/testing arranges under Jasmine, so fakeAsync and waitForAsync work.
// - Spies: jasmine.createSpy, createSpyObj (methods and properties), spyOn, spyOnProperty, with
//   and.returnValue/returnValues/callFake/callThrough/stub/throwError/resolveTo/rejectWith,
//   withArgs, and calls.count/argsFor/allArgs/all/mostRecent/first/reset/any. A spy is a vi.fn,
//   so Vitest's toHaveBeenCalled* matchers read it; spyOn's are restored after each spec, as
//   Jasmine does.
// - jasmine.any/anything/objectContaining/arrayContaining/arrayWithExactContents/
//   stringMatching/stringContaining/truthy/falsy/empty/notEmpty, jasmine.isSpy, addMatchers,
//   getEnv().allowRespy/addReporter/beforeEach/afterEach, DEFAULT_TIMEOUT_INTERVAL.
// - jasmine.clock() on vi.useFakeTimers: install, uninstall, tick, mockDate, withMock; inside
//   fakeAsync, tick() ticks the fakeAsync zone, as zone.js's Jasmine patch makes it.
// - Matchers Jasmine has and Vitest doesn't, or has with other semantics: toBeTrue, toBeFalse,
//   toHaveBeenCalledOnceWith, toHaveBeenCalledBefore, toHaveSize, toHaveClass, nothing,
//   toBePositiveInfinity, toBeNegativeInfinity, toThrowError(Type, message), toThrowMatching,
//   toContain with Jasmine's deep equality, toMatch with a string as a RegExp, withContext(); and
//   expectAsync with toBeResolved,
//   toBeResolvedTo, toBeRejected, toBeRejectedWith, toBeRejectedWithError, toBePending.
//
// Where it differs: Jasmine runs every file in one page and one random order, Vitest isolates
// each file; Vitest's toEqual ignores undefined properties where Jasmine's doesn't; respying is
// allowed everywhere (Jasmine allows it after getEnv().allowRespy(true), which some files call and
// which in Karma then holds for every later file); DEFAULT_TIMEOUT_INTERVAL is recorded, not
// enforced. A spec that fails under either runner is left out of the bench's list anyway.

import * as vitest from 'vitest';

const {vi, expect, chai} = vitest;
const V = {describe: vitest.describe, it: vitest.it, beforeEach: vitest.beforeEach, afterEach: vitest.afterEach, beforeAll: vitest.beforeAll, afterAll: vitest.afterAll};
const g = globalThis;

// zone.js/testing patches Jasmine itself when it finds a `jasmine` global, through internals this
// layer doesn't have. So an app on zone.js imports zone.js/testing before this file: it then finds
// no Jasmine and only installs fakeAsync and friends, and the app's own import of it later is the
// same module, already evaluated.
const Zone = g.Zone;
if (Zone && !Zone.ProxyZoneSpec) throw new Error('Import zone.js/testing before bench-jasmine.mjs');
const proxyZone = Zone?.ProxyZoneSpec ? Zone.root.fork(new Zone.ProxyZoneSpec()) : null;

// ---------------------------------------------------------------------------------------------
// Equality, shared by the asymmetric matchers, withArgs and toContain.

const equals = (a, b) => {
  try {
    expect(a).toEqual(b);
    return true;
  } catch {
    return false;
  }
};

const asymmetric = (name, match) => ({$$typeof: Symbol.for('jest.asymmetricMatcher'), asymmetricMatch: match, toString: () => name, toAsymmetricMatcher: () => name});

// ---------------------------------------------------------------------------------------------
// Specs and suites.

let current = null; // the running spec's Vitest context, for pending()
let inBeforeAll = 0;

/** Calls a Jasmine body: `this` is the spec's shared object, and a body with a parameter gets `done`. */
function invoke(fn, self, ctx) {
  if (fn.length === 0) return fn.call(self);
  return new Promise((resolve, reject) => {
    const done = (err) => (err ? reject(err instanceof Error ? err : new Error(String(err))) : resolve());
    done.fail = (err) => reject(err instanceof Error ? err : new Error(err == null ? 'Failed' : String(err)));
    try {
      const r = fn.call(self, done);
      if (r && typeof r.then === 'function') r.then(undefined, reject);
    } catch (e) {
      reject(e);
    }
  });
}

/** A spec body or hook, in the ProxyZone when zone.js is loaded. */
function wrap(fn, kind) {
  if (typeof fn !== 'function') return fn;
  // No parameters: Vitest reads a hook's first parameter as a fixture pattern.
  return function () {
    const ctx = arguments[0];
    const self = ctx?.task ? (ctx.task.jasmineThis ??= {}) : (sharedSuiteThis ??= {});
    const run = () => {
      if (kind === 'it') current = ctx;
      if (kind === 'beforeAll') inBeforeAll++;
      try {
        return invoke(fn, self, ctx);
      } finally {
        if (kind === 'beforeAll') inBeforeAll--;
      }
    };
    return proxyZone ? proxyZone.run(run) : run();
  };
}
let sharedSuiteThis = null;

// Jasmine names a spec "pending" when it has no body; Vitest calls that a todo.
const spec = (vitFn) => (name, fn, timeout) => (fn ? vitFn(name, wrap(fn, 'it'), timeout) : V.it.todo(name));
const suite = (vitFn) => (name, fn) => vitFn(name, () => fn.call({}));
const hook = (vitFn, kind) => (fn, timeout) => vitFn(wrap(fn, kind), timeout);

g.describe = suite(V.describe);
g.fdescribe = suite(V.describe.only);
g.xdescribe = suite(V.describe.skip);
g.it = spec(V.it);
g.fit = spec(V.it.only);
g.xit = spec(V.it.skip);
g.test = g.it;
g.beforeEach = hook(V.beforeEach, 'beforeEach');
g.afterEach = hook(V.afterEach, 'afterEach');
g.beforeAll = hook(V.beforeAll, 'beforeAll');
g.afterAll = hook(V.afterAll, 'afterAll');
g.pending = (reason) => current?.skip(reason);
g.fail = (err) => {
  throw err instanceof Error ? err : new Error(err == null ? 'Failed' : typeof err === 'string' ? err : JSON.stringify(err));
};

// ---------------------------------------------------------------------------------------------
// Spies.

let allowRespy = true;
const installed = []; // {restore, all} for spyOn/spyOnProperty, restored after each spec
const SPY = Symbol('jasmine spy');

function createSpy(name = 'unknown', original) {
  let strategy = () => undefined;
  const byArgs = [];
  const spy = vi.fn(function (...args) {
    const hit = byArgs.find((s) => s.args.length === args.length && equals(args, s.args));
    const fn = hit ? hit.strategy : strategy;
    // `new spy()` calling through to a class constructs it, as Jasmine's spy does.
    if (new.target && fn === original && /^class\b/.test(Function.prototype.toString.call(original))) return Reflect.construct(original, args);
    return fn.apply(this, args);
  });
  spy.mockName?.(name);
  const strategies = (set) => {
    const and = {
      identity: name,
      returnValue: (v) => (set(() => v), spy),
      returnValues: (...vs) => {
        let i = 0;
        return set(() => vs[i++]), spy;
      },
      callFake: (fn) => (set(fn), spy),
      callThrough: () => (set(original ?? (() => undefined)), spy),
      stub: () => (set(() => undefined), spy),
      throwError: (e) => (set(() => {
        throw e instanceof Error ? e : typeof e === 'string' ? new Error(e) : e;
      }), spy),
      resolveTo: (v) => (set(() => Promise.resolve(v)), spy),
      rejectWith: (e) => (set(() => Promise.reject(e)), spy),
      exec: (...a) => strategy(...a),
    };
    return and;
  };
  spy.and = strategies((fn) => (strategy = fn));
  spy.withArgs = (...args) => {
    let entry = byArgs.find((s) => equals(args, s.args));
    if (!entry) byArgs.push((entry = {args, strategy: () => undefined}));
    return {and: strategies((fn) => (entry.strategy = fn))};
  };
  const all = () => spy.mock.calls.map((args, i) => ({object: spy.mock.contexts[i], args, returnValue: spy.mock.results[i]?.value}));
  spy.calls = {
    count: () => spy.mock.calls.length,
    any: () => spy.mock.calls.length > 0,
    argsFor: (i) => spy.mock.calls[i] ?? [],
    thisFor: (i) => spy.mock.contexts[i],
    allArgs: () => spy.mock.calls.slice(),
    all,
    mostRecent: () => all().at(-1),
    first: () => all()[0],
    reset: () => spy.mockClear(),
    saveArgumentsByValue: () => {},
  };
  spy[SPY] = true;
  return spy;
}

const isSpy = (f) => !!f && !!f[SPY];

function spyOn(obj, name) {
  if (obj == null) throw new Error(`could not find an object to spy upon for ${name}()`);
  const existing = obj[name];
  if (isSpy(existing)) {
    if (allowRespy) return existing;
    throw new Error(`${name} has already been spied upon`);
  }
  if (existing === undefined && !(name in obj)) throw new Error(`${name}() method does not exist`);
  const own = Object.getOwnPropertyDescriptor(obj, name);
  const spy = createSpy(name, existing);
  if (own && !own.writable && !own.set && own.configurable) Object.defineProperty(obj, name, {...own, value: spy});
  else obj[name] = spy;
  const restore = () => {
    if (own) Object.defineProperty(obj, name, own);
    else delete obj[name];
  };
  installed.push({restore, all: inBeforeAll > 0});
  return spy;
}

function spyOnProperty(obj, name, access = 'get') {
  let proto = obj;
  let desc;
  while (proto && !(desc = Object.getOwnPropertyDescriptor(proto, name))) proto = Object.getPrototypeOf(proto);
  if (!desc) throw new Error(`${name} property does not exist`);
  if (!desc[access]) throw new Error(`Property ${name} does not have access type ${access}`);
  if (isSpy(desc[access])) {
    if (allowRespy) return desc[access];
    throw new Error(`${name}#${access} has already been spied upon`);
  }
  const own = Object.getOwnPropertyDescriptor(obj, name);
  const spy = createSpy(`${name}#${access}`, desc[access]);
  Object.defineProperty(obj, name, {...desc, configurable: true, [access]: spy});
  installed.push({
    restore: () => {
      if (own) Object.defineProperty(obj, name, own);
      else delete obj[name];
    },
    all: inBeforeAll > 0,
  });
  return spy;
}

function createSpyObj(baseName, methods, props) {
  if (typeof baseName !== 'string') [baseName, methods, props] = ['unknown', baseName, methods];
  const obj = {};
  const methodEntries = Array.isArray(methods) ? methods.map((m) => [m]) : Object.entries(methods ?? {});
  for (const [m, ...value] of methodEntries) {
    obj[m] = createSpy(`${baseName}.${m}`);
    if (value.length) obj[m].and.returnValue(value[0]);
  }
  const propEntries = Array.isArray(props) ? props.map((p) => [p]) : Object.entries(props ?? {});
  for (const [p, ...value] of propEntries) {
    let v = value[0];
    const get = createSpy(`${baseName}.${p}.get`).and.callFake(() => v);
    const set = createSpy(`${baseName}.${p}.set`).and.callFake((nv) => (v = nv));
    Object.defineProperty(obj, p, {get, set, enumerable: true, configurable: true});
  }
  if (!methodEntries.length && !propEntries.length) throw new Error('createSpyObj requires a non-empty array or object of method names to create spies for');
  return obj;
}

g.spyOn = spyOn;
g.spyOnProperty = spyOnProperty;
g.spyOnAllFunctions = (obj) => {
  for (let p = obj; p && p !== Object.prototype; p = Object.getPrototypeOf(p)) {
    for (const k of Object.getOwnPropertyNames(p)) {
      const d = Object.getOwnPropertyDescriptor(p, k);
      if (k !== 'constructor' && typeof d.value === 'function' && d.writable && !isSpy(obj[k])) spyOn(obj, k);
    }
  }
  return obj;
};

// Jasmine removes a spec's spies when the spec ends, and a beforeAll's when the file does. This
// hook is registered first, and Vitest runs afterEach hooks in reverse, so it runs last.
V.afterEach(() => {
  for (let i = installed.length - 1; i >= 0; i--) {
    if (installed[i].all) continue;
    installed[i].restore();
    installed.splice(i, 1);
  }
  current = null;
});

// ---------------------------------------------------------------------------------------------
// The clock.

const fakeAsyncZone = () => Zone?.current.get('FakeAsyncTestZoneSpec');
const clock = {
  install() {
    vi.useFakeTimers({now: Date.now(), toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date']});
    return clock;
  },
  uninstall() {
    vi.useRealTimers();
  },
  tick(ms = 0) {
    const fa = fakeAsyncZone();
    if (fa) return fa.tick(ms);
    vi.advanceTimersByTime(ms);
  },
  mockDate(date) {
    const fa = fakeAsyncZone();
    if (fa) return fa.setFakeBaseSystemTime((date ?? new Date()).getTime());
    vi.setSystemTime(date ?? new Date());
  },
  withMock(fn) {
    clock.install();
    try {
      fn();
    } finally {
      clock.uninstall();
    }
  },
  autoTick() {},
};
V.afterEach(() => vi.useRealTimers());

// ---------------------------------------------------------------------------------------------
// The jasmine namespace.

const reporters = [];
const jasmine = {
  createSpy,
  createSpyObj,
  isSpy,
  clock: () => clock,
  any: (c) => expect.any(c),
  anything: () => expect.anything(),
  objectContaining: (o) => expect.objectContaining(o),
  arrayContaining: (a) => expect.arrayContaining(a),
  stringMatching: (s) => expect.stringMatching(s),
  stringContaining: (s) => expect.stringContaining(s),
  arrayWithExactContents: (a) =>
    asymmetric(`arrayWithExactContents(${a})`, (o) => Array.isArray(o) && o.length === a.length && a.every((x) => o.some((y) => equals(y, x)))),
  mapContaining: (m) => asymmetric('mapContaining', (o) => o instanceof Map && [...m].every(([k, v]) => o.has(k) && equals(o.get(k), v))),
  setContaining: (s) => asymmetric('setContaining', (o) => o instanceof Set && [...s].every((v) => [...o].some((x) => equals(x, v)))),
  truthy: () => asymmetric('truthy', (o) => !!o),
  falsy: () => asymmetric('falsy', (o) => !o),
  empty: () => asymmetric('empty', (o) => (o?.length ?? o?.size ?? Object.keys(o ?? {}).length) === 0),
  notEmpty: () => asymmetric('notEmpty', (o) => (o?.length ?? o?.size ?? Object.keys(o ?? {}).length) > 0),
  addMatchers: (matchers) => addMatchers(matchers),
  addCustomEqualityTester: () => {},
  pp: (v) => {
    try {
      return JSON.stringify(v);
    } catch {
      return String(v);
    }
  },
  MAX_PRETTY_PRINT_DEPTH: 8,
  getEnv: () => env,
  _timeout: 5000,
  get DEFAULT_TIMEOUT_INTERVAL() {
    return this._timeout;
  },
  set DEFAULT_TIMEOUT_INTERVAL(v) {
    this._timeout = v;
  },
};
const env = {
  allowRespy: (v) => void (allowRespy = v || true),
  configure: () => {},
  addReporter: (r) => {
    reporters.push(r);
    if (r.specStarted) V.beforeEach(() => r.specStarted({}));
    if (r.specDone) V.afterEach(() => r.specDone({status: 'passed'}));
    if (r.suiteStarted) V.beforeAll(() => r.suiteStarted({}));
    if (r.suiteDone) V.afterAll(() => r.suiteDone({}));
  },
  beforeEach: (fn) => g.beforeEach(fn),
  afterEach: (fn) => g.afterEach(fn),
  beforeAll: (fn) => g.beforeAll(fn),
  afterAll: (fn) => g.afterAll(fn),
  topSuite: () => ({description: 'top', children: []}),
};
g.jasmine = jasmine;

// ---------------------------------------------------------------------------------------------
// Matchers.

const describeValue = (v) => {
  try {
    return typeof v === 'string' ? JSON.stringify(v) : (JSON.stringify(v) ?? String(v));
  } catch {
    return String(v);
  }
};

function addMatchers(matchers) {
  const util = {equals, contains: (h, n) => (Array.isArray(h) ? h.some((x) => equals(x, n)) : String(h).includes(n)), pp: jasmine.pp, buildFailureMessage: (name, isNot, actual) => `Expected ${describeValue(actual)} ${isNot ? 'not ' : ''}${name}`};
  const out = {};
  for (const [name, factory] of Object.entries(matchers)) {
    out[name] = function (actual, ...expected) {
      const m = factory(util, []);
      if (this.isNot && m.negativeCompare) {
        const r = m.negativeCompare(actual, ...expected);
        return {pass: !r.pass, message: () => r.message ?? `Expected ${describeValue(actual)} not ${name}`};
      }
      const r = m.compare(actual, ...expected);
      return {pass: r.pass, message: () => r.message ?? `Expected ${describeValue(actual)} ${this.isNot ? 'not ' : ''}${name} ${expected.map(describeValue).join(', ')}`};
    };
  }
  expect.extend(out);
}

const calls = (spy) => spy.mock.calls;
expect.extend({
  toBeTrue: (a) => ({pass: a === true, message: () => `Expected ${describeValue(a)} to be true`}),
  toBeFalse: (a) => ({pass: a === false, message: () => `Expected ${describeValue(a)} to be false`}),
  toBePositiveInfinity: (a) => ({pass: a === Infinity, message: () => `Expected ${a} to be Infinity`}),
  toBeNegativeInfinity: (a) => ({pass: a === -Infinity, message: () => `Expected ${a} to be -Infinity`}),
  nothing: () => ({pass: true, message: () => ''}),
  toHaveSize: (a, n) => {
    const size = a instanceof Map || a instanceof Set ? a.size : (a?.length ?? Object.keys(a ?? {}).length);
    return {pass: size === n, message: () => `Expected size ${size} to be ${n}`};
  },
  toHaveClass: (el, cls) => ({pass: !!el?.classList?.contains(cls), message: () => `Expected element to have class ${cls}`}),
  toHaveBeenCalledOnceWith(spy, ...args) {
    const c = calls(spy);
    return {pass: c.length === 1 && equals(c[0], args), message: () => `Expected spy to have been called once with ${describeValue(args)}, it was called ${c.length} times: ${describeValue(c)}`};
  },
  toHaveBeenCalledBefore(spy, other) {
    const a = spy.mock.invocationCallOrder[0];
    const b = other.mock.invocationCallOrder[0];
    return {pass: a !== undefined && b !== undefined && a < b, message: () => 'Expected spy to have been called before the other'};
  },
  toHaveBeenCalledAfter(spy, other) {
    const a = spy.mock.invocationCallOrder.at(-1);
    const b = other.mock.invocationCallOrder[0];
    return {pass: a !== undefined && b !== undefined && a > b, message: () => 'Expected spy to have been called after the other'};
  },
  toContain(actual, item) {
    const pass = typeof actual === 'string' ? actual.includes(item) : actual != null && typeof actual[Symbol.iterator] === 'function' ? [...actual].some((x) => equals(x, item)) : false;
    return {pass, message: () => `Expected ${describeValue(actual)} ${this.isNot ? 'not ' : ''}to contain ${describeValue(item)}`};
  },
  toThrowError(fn, type, message) {
    if (typeof type !== 'function') [type, message] = [Error, type];
    let thrown;
    let threw = false;
    try {
      fn();
    } catch (e) {
      threw = true;
      thrown = e;
    }
    const typeOk = threw && thrown instanceof type;
    const msgOk = message === undefined || (message instanceof RegExp ? message.test(thrown?.message) : thrown?.message === message);
    return {pass: threw && typeOk && msgOk, message: () => `Expected function to throw ${type.name}${message !== undefined ? ` with message ${describeValue(String(message))}` : ''}, it threw ${threw ? describeValue(String(thrown?.message ?? thrown)) : 'nothing'}`};
  },
  // Jasmine's toMatch makes a RegExp of a string, and tests whatever it's given.
  toMatch(actual, expected) {
    const re = expected instanceof RegExp ? expected : new RegExp(expected);
    return {pass: re.test(actual), message: () => `Expected ${describeValue(actual)} ${this.isNot ? 'not ' : ''}to match ${re}`};
  },
  toThrowMatching(fn, predicate) {
    try {
      fn();
    } catch (e) {
      return {pass: !!predicate(e), message: () => `Expected the thrown ${describeValue(String(e?.message ?? e))} to match`};
    }
    return {pass: false, message: () => 'Expected function to throw'};
  },
});

// expect(x).withContext('...').toBe(y): the context is only for the message.
chai.util.addMethod(chai.Assertion.prototype, 'withContext', function () {});

// expectAsync(promise).toBeResolved() and friends.
const settle = (p) => Promise.resolve(p).then((value) => ({ok: true, value}), (error) => ({ok: false, error}));
function expectAsync(promise, not = false) {
  const check = (pass, msg) => {
    if (pass === not) throw new Error(`Expected a promise ${not ? 'not ' : ''}${msg}`);
  };
  const api = {
    get not() {
      return expectAsync(promise, !not);
    },
    withContext: () => api,
    toBeResolved: async () => check((await settle(promise)).ok, 'to be resolved'),
    toBeRejected: async () => check(!(await settle(promise)).ok, 'to be rejected'),
    toBeResolvedTo: async (v) => {
      const r = await settle(promise);
      check(r.ok && equals(r.value, v), `to be resolved to ${describeValue(v)}, got ${r.ok ? describeValue(r.value) : `a rejection: ${r.error}`}`);
    },
    toBeRejectedWith: async (v) => {
      const r = await settle(promise);
      check(!r.ok && equals(r.error, v), `to be rejected with ${describeValue(v)}, got ${r.ok ? 'a resolution' : describeValue(r.error)}`);
    },
    toBeRejectedWithError: async (type, message) => {
      if (typeof type !== 'function') [type, message] = [Error, type];
      const r = await settle(promise);
      const e = r.error;
      const msgOk = message === undefined || (message instanceof RegExp ? message.test(e?.message) : e?.message === message);
      check(!r.ok && e instanceof type && msgOk, `to be rejected with ${type.name}${message !== undefined ? `: ${message}` : ''}, got ${r.ok ? 'a resolution' : String(e?.message ?? e)}`);
    },
    toBePending: async () => {
      const marker = {};
      const r = await Promise.race([Promise.resolve(promise).then(() => 1, () => 1), Promise.resolve(marker)]);
      check(r === marker, 'to be pending');
    },
  };
  return api;
}
g.expectAsync = expectAsync;
