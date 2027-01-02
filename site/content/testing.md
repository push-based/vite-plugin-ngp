---
title: Testing with Vitest
description: Run Angular TestBed specs under Vitest, compiled AOT by vite-plugin-ngp one spec at a time: in Node on the server platform's DOM, on jsdom, or in a browser.
---

# Testing with Vitest

vite-plugin-ngp runs your Angular specs under Vitest with TestBed. It compiles them ahead of time with ngp, the same way it compiles your app in the dev server. A run compiles only the specs you asked for and what they import: run one spec, and ngp compiles that spec's components, not the whole app. Specs run one of three ways: in Node on Domino, the DOM Angular renders with on the server, which is the default here; on jsdom; or in a real Chromium through Vitest's browser mode. Setup is the plugin in `vitest.config.ts` plus a setup file that calls `setupTestBed()`, and the playground runs its specs all three ways. An app from [`npm create @push-based/ngp`](creating-an-app) comes with the server-platform setup below, and under Vite+ [`vp test`](vite-plus#the-toolchain-with-angular) runs it unchanged.

This page is for someone who already builds an app with the plugin and wants to test it. If your specs run through `@angular/build:unit-test` or `@nx/angular:unit-test` today, the [`convert` generator](converting-a-workspace) writes the jsdom or browser setup below from what that target says. It covers the three setups, which to pick, what an app on zone.js needs, what the plugin changes when Vitest runs it, and what hasn't been tried yet.

## Setup: Node on the server platform

Install Vitest. No DOM package: the specs run in Node, on the DOM Angular renders with on the server. The repo's playground uses this version:

```bash
pnpm add -D vitest@5.0.4
```

`ServerTestingModule` imports `@angular/platform-browser-dynamic/testing`, which `@angular/platform-server` doesn't list as a dependency. An app that renders on the server has it installed already; otherwise add it at your Angular version. npm prints a deprecation notice for it, which is Angular's: the package is deprecated for apps, and `ServerTestingModule` still imports it.

```bash
pnpm add -D @angular/platform-browser-dynamic@22.3.0
```

`vitest.config.ts`, next to your `vite.config.ts`:

```ts
import {defineConfig} from 'vitest/config';
import {ngp} from '@push-based/vite-plugin-ngp';

export default defineConfig({
  plugins: [ngp()],
  test: {
    environment: 'node',
    setupFiles: ['src/test-setup.ts'],
  },
});
```

Leave out `ssr`: the plugin ignores it under Vitest anyway. Vitest reads this file instead of `vite.config.ts`, so options you set there, such as `fileReplacements`, don't reach specs from here. Merge the two to share them, as [One config or two](configuration#one-config-or-two) shows.

`src/test-setup.ts` is two lines:

```ts
import {setupTestBed} from '@push-based/vite-plugin-ngp/testing/server';

setupTestBed();
```

Keep that import first. Before it loads anything else from Angular, the module copies Domino's `Element`, `Node`, `Event` and the rest onto `globalThis`, the same way the server entry gets them, so a spec can write `new Event('click')` and `instanceof HTMLElement`. `document` and `window` stay undefined: each TestBed gets its own document, as each server render does.

`setupTestBed()` then does what the CLI's `unit-test` builder does before your specs run:

- **It starts TestBed on the platform, once.** With `isolate: false`, where a worker keeps TestBed between spec files, the later files find it started and don't start it again.
- **It resets TestBed around every test.** Angular registers that reset itself, but only when `beforeEach` is a global, and Vitest's globals are off by default. Without it every test in a file shares one TestBed, and the second `configureTestingModule` fails with "the test module has already been instantiated".
- **It turns on `errorOnUnknownElements` and `errorOnUnknownProperties`,** so a template that uses an element or a property nothing declares fails its test instead of logging. Angular applies the two when a test calls `TestBed.configureTestingModule`, not before.
- **It provides zone change detection when zone.js is loaded,** and leaves TestBed zoneless otherwise. [Zone.js and fakeAsync](testing#zone-js-and-fakeasync) has the rest of what a zone.js app needs, which is one option.

It takes four options:

| Option | Default | What it does |
|---|---|---|
| `providers` | `[]` | Providers every test gets, as if each `configureTestingModule` listed them |
| `errorOnUnknownElements` | `true` | `false` logs an unknown element instead of failing the test |
| `errorOnUnknownProperties` | `true` | `false` logs an unknown property binding instead of failing the test |
| `teardown` | Angular's own: destroy the test module after each test | Angular's `teardown` option, passed to `initTestEnvironment` |

```ts
setupTestBed({providers: [provideHttpClient(), provideHttpClientTesting()]});
```

Call it in a setup file of a Vitest config that has `ngp()` in its plugins. The plugin hands it Vitest's `beforeEach` and `afterEach`, so the same file works under Vite+, where they come from `vite-plus/test`.

<details>
<summary>The same setup written by hand</summary>

This is what the page documented before 25 December 2026, and it still works. It leaves out the two strict settings, the providers, the zone.js check and the guard for `isolate: false`:

```ts
import '@angular/platform-server/init';
import {getTestBed} from '@angular/core/testing';
import {platformServerTesting, ServerTestingModule} from '@angular/platform-server/testing';
import {afterEach} from 'vitest';

getTestBed().initTestEnvironment(ServerTestingModule, platformServerTesting());

afterEach(() => getTestBed().resetTestingModule());
```

</details>

TestBed runs zoneless, Angular's default, unless your app is on zone.js. Wait for rendering with `await fixture.whenStable()`.

If you keep a `tsconfig.spec.json`, the plugin reads your Angular compiler options from it under Vitest, and from `tsconfig.app.json` otherwise. Add a script:

```json
"test": "vitest run"
```

### Why the server platform

An app that renders on the server runs every component twice: once in Node on Domino, once in the browser. A spec on jsdom checks the browser half only. It passes on a component that reads `window` in its constructor, and the first `vite build` with `ssr: true` finds out. On the server platform the same spec fails where the component does, with the same error the server would give, so a green run means the component renders on both sides. That's the trade: Domino is a smaller DOM than jsdom, and the gaps below are the price.

It's also faster. Vitest builds a jsdom window per test file, and that was most of a warm run. On an M2 Max, measured on 6 November 2026, the playground's 11 tests take 0.58–0.61 s warm on Node, against 1.1–1.3 s on jsdom measured with the earlier setup.

An app that never renders on the server loses nothing by testing this way, but it can keep jsdom, or go to a real browser: [Setup: jsdom](testing#setup-jsdom) and [Setup: browser mode](testing#setup-browser-mode) have those, and [Which to pick](testing#which-to-pick) compares them.

## Writing specs

Specs are ordinary TestBed specs. The DOM is Domino's: query it, read it, click it and dispatch events on it as in a browser, with the few gaps in [Domino's gaps](testing#dominos-gaps). A component with a signal input and a two-way `model()`, from the playground:

```ts
@Component({
  imports: [Rating],
  template: `<app-rating [(value)]="score" [max]="4" /><output>{{ score() }}</output>`,
})
class Host {
  readonly score = signal(2);
}

it('writes a click back to the parent through [(value)]', async () => {
  const fixture = TestBed.createComponent(Host);
  await fixture.whenStable();
  fixture.nativeElement.querySelectorAll('app-rating button')[3].click();
  await fixture.whenStable();
  expect(fixture.nativeElement.querySelector('output').textContent).toBe('4');
});
```

The host component is declared in the spec, and ngp compiles it ahead of time like any other component. A service spec needs nothing special: `TestBed.inject(ToastService)`, with `vi.useFakeTimers()` for its timeouts. Routed components work with `RouterTestingHarness` and your real routes, lazy `loadComponent` routes included:

```ts
TestBed.configureTestingModule({providers: [provideRouter(routes, withComponentInputBinding())]});
const harness = await RouterTestingHarness.create();
await harness.navigateByUrl('/router/signals');
```

TestBed overrides work too. `TestBed.overrideComponent(Rating, {set: {template: '...'}})` recompiles that one component with the JIT compiler, which `@angular/core/testing` always loads. ngp emits the class metadata that needs, in `ɵsetClassMetadata` calls, and they run because `ngDevMode` stays on in tests. An override of a component that imports an NgModule, such as `CommonModule`, needs [`test.jitCompat`](testing#specs-written-for-jit) as well.

The playground's specs are in its `src/` folder, next to the files they test: a component spec, a service spec and a routed spec, 11 tests in all. Its two setup files are in `src/testing/`: one for the server platform, and one that the jsdom and Chromium projects share.

## What the plugin does under Vitest

The plugin knows Vitest is running from the `VITEST` environment variable, and changes seven things from how it works in the dev server. In browser mode, where Vite serves the specs to a browser, only the first, third, fifth and sixth apply: Angular's libraries are pre-bundled by Vite's dependency optimizer and linked there, as in the dev server.

**Specs compile on demand.** In the dev server, ngp's analyzer starts from `src/main.ts`. Under Vitest it starts from nothing. Vitest asks for a spec, the plugin compiles it, and the analyzer follows that spec's imports. So a run filtered to one file compiles only that file's dependency tree. To see it, set `DEBUG=vite-plugin-ngp`:

```bash
DEBUG=vite-plugin-ngp pnpm vitest run --project server src/app/pages/components/rating.spec.ts
```

```text
vite-plugin-ngp unchanged src/testing/server.ts (2.2 ms)
vite-plugin-ngp compiled src/app/pages/components/rating.spec.ts (20.3 ms)
vite-plugin-ngp compiled src/app/pages/components/rating.ts (15.4 ms)
vite-plugin-ngp compiled src/app/ui/icon.ts (2.5 ms)
```

That's 3 of the playground's 29 modules. All three specs together load 10. The repo has a test that checks the list for two filtered runs.

**Angular libraries get linked.** Vitest leaves `node_modules` to Node, which would load Angular's packages partially compiled, and they'd need the JIT compiler. The plugin adds every `@angular/*` package to `test.server.deps.inline`, plus every package in `dependencies`, `devDependencies` or `peerDependencies` that depends on `@angular/core`. Vitest then sends them through Vite, where the linker runs. That also keeps one copy of `@angular/core`. With [`test.externalLibraries`](testing#libraries-left-to-node) they stay with Node instead, and a hook links them as they load.

**Libraries are cached, your code isn't.** Vitest 5 caches transformed modules on disk, keyed by each file's own content. That's wrong for a component: its compiled code also depends on its template, its styles and the components it imports, so a template edit would come back stale. The plugin keeps your app's `.ts` files out of that cache. Linked libraries stay in it, and linking is the slow part. On an M2 Max, measured on 6 November 2026, the playground's 11 tests take 1.5 s with an empty cache, and 0.58–0.61 s after that. Since 9 November 2026 your own modules have a cache of their own, the plugin's, whose key covers the template, the stylesheets and the used components' public shape ([Reusing output between builds](how-it-works#reusing-output-between-builds)). A run compiles only what changed since the last one; the analyzer still looks at every module a run imports.

**No HMR, no SSR.** Compiled components carry no HMR code, and the `ssr` option is ignored. `ngDevMode` stays on, as in the dev server, and `ngJitMode` is `false`, unless [`test.jitCompat`](testing#specs-written-for-jit) is on. `ngServerMode` follows Vitest's environment: `true` under `node`, where Vitest runs specs in a server environment, undefined under jsdom, which Vitest treats as a client, and `false` in browser mode. So on the server platform Angular takes the same code paths it takes in `main.server.ts`, and in a browser the ones it takes in `main.ts`.

**Watch mode follows edits Angular cares about.** `vitest` without `run` reruns the specs that depend on what you saved. Edit a template, and the plugin tells Vitest its component changed, so that component's specs rerun with the new template. That holds for a template outside Vitest's root too, like a library's in `libs/ui` next to the app: Vitest watches only its root, so the plugin adds each such template to its watcher when it compiles the component, and a test edits one under `vitest` and sees the spec rerun. A file read empty in the middle of a save waits for the save to finish, up to 100 ms, as Vite's dev server does, so a spec never reruns against a template the save hadn't written yet. Edit a child component, and the parents that use it are compiled again too, so a renamed input fails the parent's spec with `NG8002: Can't bind to 'eyebrow'` instead of passing on stale code. A file you create or delete counts as an edit of what imports it, so a spec that failed for a missing file reruns once it's there.

**Polyfills come from a setup file.** The dev server and the build import [`polyfills`](configuration#polyfills) at the top of each entry module, and a spec run has no entry module. So the plugin writes a setup file of its own into Vite's cache directory and puts it ahead of yours in every project. It imports each polyfill in order, as the CLI's `unit-test` builder does with the build target's. Where there's no DOM, which is Vitest's `node` environment, it imports what a server entry gets instead: `zone.js/node` for `zone.js`, and `@angular/localize/init`. With the [`i18n`](configuration#i18n) option it imports `@angular/localize/init` too, so components with `i18n` text find `$localize`. The same file leaves Vitest's `beforeEach` and `afterEach` where `setupTestBed()` picks them up. [`test.polyfills: false`](configuration#test-polyfills) keeps the file from importing anything.

**Specs on jsdom run in Vitest's `vmThreads` pool.** Vitest's own default, `forks`, sets up the test environment again for every spec file, and with jsdom that's a new window each time. `vmThreads` sets it up once per worker and runs each file in a new VM context on it. The plugin sets `test.pool` to `vmThreads` when `test.environment` is `jsdom` and your config doesn't choose a pool. Specs in any other environment keep Vitest's pool, `node` and happy-dom among them, because [a zone.js app's specs fail there in a vm pool](testing#zone-js-and-fakeasync). The plugin also leaves the pool alone in three cases: you set `test.pool`, you set `isolate: false`, which asks for one context per worker and which a vm pool doesn't do, or you turned on [`test.externalLibraries`](testing#libraries-left-to-node). `--pool forks` on the command line wins over it too. [The pool specs run in](testing#the-pool-specs-run-in) has what it costs and how to go back.

## Zone.js and fakeAsync

An app on zone.js says so in `polyfills`, in the Vitest config as in the Vite config:

```ts title="vitest.config.ts"
ngp({polyfills: ['zone.js']});
```

That's the whole setup. `fakeAsync`, `tick`, `flush` and `waitForAsync` then work in your specs, and components get zone change detection. From that one option the plugin does five things for specs:

- **It loads zone.js ahead of your setup files:** `zone.js`, or `zone.js/node` where there's no DOM, then `zone.js/testing`.
- **It runs every test and hook in zone.js's ProxyZone,** which `fakeAsync` and `waitForAsync` look for. `zone.js/testing` does that for Jasmine, Jest and Mocha, not for Vitest. The plugin's setup file wraps Vitest's `it`, `test`, `beforeEach`, `afterEach`, `beforeAll` and `afterAll`, so the body you pass them runs in that zone. Everything else about them stays Vitest's: `it.each`, `it.skip.each`, `test.fails`, `test.extend` and its fixtures, `it(name, options, body)`.
- **It gives specs that import from `vitest` the wrapped functions.** A setup file can replace Vitest's globals, and Vitest's globals are off by default: a spec that starts with `import {it} from 'vitest'` gets a function no setup file can reach. So the plugin resolves `vitest` in your own files to a module that exports the wrapped six, and everything else as it is. Under Vite+ it does the same for `vite-plus/test`.
- **It rewrites `async` functions** so zone.js sees what runs after an `await`, as the CLI does for a zone.js app. Without that, `fakeAsync` after an `await` fails with "Expected to be running in ProxyZone". On Super Productivity's Karma specs, run under Vitest for the [real-app benchmarks](benchmarks#running-the-specs), it made 35 of 44 failures pass.
- **`setupTestBed()` provides zone change detection,** because zone.js is loaded when it runs.

A zoneless app gets none of this: without `zone.js` in `polyfills`, nothing loads it. One case sits between the two. An app whose `polyfills` name a file counts as a zone.js app, as it does in builds, since the file may import zone.js: its `async` functions are rewritten, and where the file loaded no zone.js its specs get Vitest's own functions back.

One thing changes in how a spec waits. Under zone change detection a fixture renders when the spec calls `fixture.detectChanges()`, or after `fixture.autoDetectChanges()`, as under `ng test`. `await fixture.whenStable()` alone renders nothing there: the repo's zone.js specs failed on it until they called `detectChanges()`.

The repo's tests run seventeen specs that pass only in the ProxyZone and on zone change detection. Seven are what a zone.js app does: `fakeAsync` in a `beforeEach` and in a test, `fakeAsync` after an `await`, `waitForAsync`, a timer inside `NgZone.run`, TestBed's `NgZone` being a real one, and an `it.each` with two cases. Ten go through the rest of Vitest's API: a body after its options, a test and a hook from `test.extend` with a fixture, `it.concurrent.each`, `test.fails`, a class as a test's name, a class among the cases of an `it.each` table, `it.fn`, a suite whose body is `async`, and a call through `apply()` and through `call()`, which is how a patch on top of the plugin's reaches Vitest. They run once on Vitest's globals and once on imports from `vitest`, on Vitest 5.0.4 with zone.js 0.16.3, and all pass in each of these:

- on jsdom in `vmThreads`, the plugin's default, and in `forks`, `threads` and `vmForks`;
- with `isolate: false` and one worker for every file;
- with [`test.externalLibraries`](testing#libraries-left-to-node);
- in Node on the server platform;
- in Chromium through browser mode;
- with `globals: false`, where only the importing spec runs;
- with Vite+ installed beside a Vitest of the project's own, which is the one that runs.

Under Vite+, CI runs one `fakeAsync` spec that imports `it` from `vite-plus/test`, on jsdom and in Chromium. Run by hand, not in the repo's tests, an earlier thirteen of the seventeen also passed on zone.js 0.15.1, on jsdom and on the server platform. Angular 22 accepts zone.js 0.15 and 0.16.

<details>
<summary>Why the plugin doesn't load zone.js's own patch for Vitest</summary>

zone.js has had one since 0.16.2, `zone.js/plugins/vitest-patch`. The plugin loaded it at first, and these runs on Vitest 5.0.4 with zone.js 0.16.3 are why it stopped:

- The patch replaces the global `it` and `test` with functions that have ten of Vitest's modifiers and nothing else. `test.extend`, `test.fails`, `test.scoped` and chains like `it.skip.each` are `undefined` on them, so a spec that uses one fails with a `TypeError` before any test runs.
- It wraps the second argument, so the body of `it(name, {timeout: 5000}, body)` runs outside the ProxyZone, and `fakeAsync` in it fails with "Expected to be running in 'ProxyZone'".
- It runs a suite's body in a zone that forbids promises, so `describe('...', async () => {...})`, which Vitest takes, throws "Cannot call Promise.then from within a sync test".
- It patches globals only, and only when a global named `vitest` exists.
- zone.js 0.15 and 0.16.0 to 0.16.1 don't have it.

The plugin's wrapper is a `Proxy` over each of Vitest's own functions. A call passes through with its body wrapped: the last function among its arguments, unless the first argument is a list, which is how `each` and `for` take their cases. Whatever the call returns that is a function, such as what `it.each(cases)` or `test.extend(fixtures)` return, is wrapped the same way. The wrapped body reports the original's source, because Vitest reads the fixtures a test uses from it.

</details>

Where it's weak:

- **A suite's body runs outside any test zone,** as in plain Vitest. zone.js's patches for Jasmine and Jest fail a `describe` that starts async work, and this doesn't.
- **A test with fixtures can't take the function `fakeAsync` returns,** as its body or as a hook around it. Vitest reads the parameters of the body and of every hook around a test made with `test.extend`, and stops at that function's `...args`, with "The 1st argument inside a fixture must use object destructuring pattern". That's Vitest and Angular without the plugin too. Call `fakeAsync` inside the body, `({answer}) => fakeAsync(() => {...})()`, which passed here, and put such tests in a suite without `fakeAsync` hooks.
- **The plugin's setup file has to run first.** Vitest runs setup files in the order of the list unless you set `sequence.setupFiles: 'parallel'`. With that setting the specs above still passed in three runs of three, and nothing guarantees the order any more.
- **zone.js loads before your setup files.** A suite that sets zone.js flags first, `__Zone_disable_*` and the like, lists that file ahead of `zone.js` in `polyfills`, as angular.json does. A suite whose own setup loads zone.js in an order it depends on sets [`test: {polyfills: false}`](configuration#test-polyfills) and keeps doing so: the plugin then loads nothing and wraps nothing, and still rewrites `async` functions.
- **Off jsdom, zone.js fails in a vm pool.** On the server platform `zone.js/node` patches `process.nextTick`, which every spec file of a worker shares in `vmThreads` and `vmForks`, and the second file a worker runs stops with "Zone is not defined". With one worker, the specs above failed in both pools in three runs of three, and passed in `forks` and `threads`. On happy-dom 21.0.4 they failed the same way in both vm pools, three of three, and passed in `forks`. The plugin picks a vm pool for jsdom only, so this takes a `pool` of your own. On jsdom the same specs pass in both vm pools with one worker.
- **Analog's `setup-zone` isn't needed any more.** A setup file that still imports `@analogjs/vitest-angular/setup-zone` keeps working with `globals: true`, as far as that file goes: it replaces the globals with functions that have `each`, `only`, `skip` and `todo`. Run by hand with that file's patch on top of the plugin's, the seven specs of a zone.js app passed on Vitest's globals and on imports, with seven TestBed specs: 21 of 21, also with one worker for every file. Specs that import from `vitest` don't go through Analog's patch. With `globals: false` that file fails on its own, as it did before.

## Specs written for JIT

Specs written for Karma or Jest ran on the JIT compiler, which resolves a component's scope at runtime. Under the plugin they compile ahead of time, like the app, and a few things JIT allowed stop working. The `test` option turns back on what a suite like that needs, one switch at a time. Each switch applies under Vitest only, and is off unless you set it:

```ts title="vitest.config.ts"
ngp({test: {jitCompat: true}});
```

**`jitCompat`: TestBed overrides see NgModules.** `TestBed.overrideComponent`, `overrideModule` and `overrideTemplate` recompile a class with JIT, and JIT reads the scope of every NgModule the class imports. Ahead-of-time code drops those scopes: the linker strips them from libraries, and `ngJitMode: false` strips them from your own NgModules. So an overridden template that uses `*ngIf` from `CommonModule` renders nothing, with `NG0303: Can't bind to 'ngIf' since it isn't a known property of 'p'` on the console. With `jitCompat`, libraries are linked in JIT mode and `ngJitMode` is `true`, and the override works. It costs a little more linked code per NgModule, in specs only.

`jitCompat` also keeps `@defer` dependencies as static imports. Ahead of time, a component used only inside `@defer` becomes a dynamic import, and the component that defers it gets its decorator metadata asynchronously (`ɵsetClassMetadataAsync`). TestBed resolves that only in `compileComponents()`, so a spec that overrides the component without calling it fails with `Component 'Dashboard' has unresolved metadata`, and ng-mocks' `MockComponent()`, which reads the metadata at once, fails too. JIT loaded these dependencies eagerly, and with `jitCompat` so does the plugin. The `@defer` blocks themselves still work: placeholders, triggers, and stepping through states with `DeferBlockBehavior.Manual` and `fixture.getDeferBlocks()`. What a spec can no longer see is the lazy loading itself. ngp keeps dependencies static only when it compiles for HMR, so specs compile that way, and the plugin removes the HMR code that comes with it. It goes into the plugin's cache key, and into Vitest's for linked libraries, so turning it on or off never serves a module linked the other way. In browser mode it reaches Vite's dependency pre-bundling too.

Leave it off if no spec overrides a component that imports an NgModule: without it, specs run the code your app ships.

**`extendedDiagnostics: 'warning'`: extended checks warn instead of failing a spec.** Specs go through the same compiler as your app, so Angular's [extended diagnostics](type-checking#angulars-extended-diagnostics) run on them, which JIT never did. If your tsconfig sets `extendedDiagnostics.defaultCategory: "error"` for the build, an unused standalone import (NG8113) in a component fails every spec file that imports it, and the spec file runs no tests. With the switch, each one is a warning in the Vitest output, and the build and the dev server still report it as your tsconfig says. A check your tsconfig suppresses stays suppressed. The switch covers every check `extendedDiagnostics.checks` accepts, including the two outside the NG81xx range: `controlFlowPreventingContentProjection` (NG8011) and `deferTriggerMisconfiguration` (NG8021).

You may not need the switch. Under Vitest the plugin reads `tsconfig.spec.json` first, so `"extendedDiagnostics": {"defaultCategory": "warning"}` there does the same, without code. That stops working when a check is set to `error` on its own, under `checks`, since a single check wins over `defaultCategory`. The switch covers that case too. It changes only how a diagnostic is reported, not the compiled code, so it doesn't touch the cache.

**`runtimeScopes`: scope errors TestBed resolves at runtime are dropped.** Compiling one file can't see two scopes that only exist when a spec runs:

- A **non-standalone** component gets its scope from its NgModule, or from `TestBed.configureTestingModule({declarations: [...]})`.
- A component **declared in a spec file**, a test host, often gets its imports or its template from `TestBed.overrideComponent`.

For these, ngp reports NG8001 to NG8004 (unknown element, property, reference and pipe), and NG8008 (missing required input) for a test host whose real template comes from an override. Each one fails the spec file. With `runtimeScopes`, the plugin drops NG8001 to NG8004 in those two kinds of component, and NG8008 in spec-declared ones. A spec file is one named `*.spec.ts` or `*.test.ts`, as in Vitest's default `include`.

**Leave `runtimeScopes` off unless your specs need it.** These are real errors everywhere else, and the switch can hide a real one: an unknown element at runtime is only logged (NG0304) unless you set `errorOnUnknownElements` in `configureTestingModule`, so a misspelled selector in a non-standalone component can pass a spec. A standalone component outside a spec file keeps every error, switch or not. The switch changes what's reported, not the compiled code, so it doesn't touch the cache. If only a few specs need it, migrating their hosts to standalone components is the cleaner fix.

## Libraries left to Node

By default the plugin has Vitest inline every Angular library, so the linker sees them. Vitest then transforms each one for its module runner and keeps the result in its own cache, which is keyed on the project. In one project that's paid once. In a workspace with hundreds of Vitest projects, every project pays it for every library, `@angular/core` included, and nothing the plugin caches can stand in for it, because it happens after the plugin.

`test.externalLibraries` takes the libraries out of Vitest's hands:

```ts
ngp({test: {externalLibraries: true}})
```

The libraries then stay external: Node loads them itself, as it loads `rxjs`. A setup file the plugin adds ahead of yours registers a Node module hook (`module.registerHooks`), and the hook swaps a partially compiled module's source for its linked code as Node loads it. The linked code comes from the plugin's [output cache](how-it-works#reusing-output-between-builds), under the same key the inlined path uses, so projects that share a `cache.dir` link each library once between them. Nothing in Vitest is patched or replaced: the hook is Node's own API, and the setup file goes in through Vitest's plugin hook.

What it saves, on an M4 Max on 26 November 2026: three specs of the plugin's own Vitest fixture, five runs of each case, both columns in one session, all projects on one `cache.dir`.

| | Inlined, the default | `externalLibraries` |
|---|---:|---:|
| The first project, on an empty directory | 1.11–1.16 s | 0.63–0.64 s |
| A second project Vitest has never run | 1.05–1.13 s | 0.34–0.39 s |
| That project again | 0.45–0.50 s | 0.30–0.34 s |

The middle row is the workspace case: a project's first run costs what its tenth does, because Vitest has nothing of the libraries to rebuild. The playground's 33 specs pass with it in all three of its projects.

What changes for your specs:

- **`vi.mock` reaches a library only where your own code imports it.** That's how Vitest treats every external module. An import from one library to another isn't mocked. If a project's specs depend on that, leave the switch off for that project. Don't inline one library on its own: the others would still load their own copy of it from Node, and Angular breaks with two copies of a package.
- **The globals are real globals.** For code that goes through Vite the plugin defines `ngJitMode` and `ngServerMode` at compile time. The libraries no longer go through Vite, so the setup file sets both on `globalThis` before Angular loads: `ngJitMode` to `false`, or `true` with `jitCompat`, and `ngServerMode` to `true` where there's no `document` yet, which is Vitest's `node` environment.
- **`jitCompat` works with it.** The hook links for JIT then, as the transform does.
- **Libraries are linked in every project.** Projects that share the root config's server, as `test.projects` with `extends: true` do, don't get the plugin's inline list, so by default Node loads their libraries unlinked ([issue #56](https://github.com/push-based/vite-plugin-ngp/issues/56)). The setup file is added per project, so with this switch they load linked code too.

Where it's weak:

- **It needs pool `forks` or `threads`.** `vmThreads` and `vmForks` load external modules themselves, past the hook, so the plugin stops with an error there.
- **Browser mode ignores it.** Vite pre-bundles the libraries for the browser, linked, as in the dev server.
- **A worker that misses loads the linker.** That's about 0.2 s, once per worker, for the first project to meet a library. After that every worker reads the cache. With `cache: false` every worker links what it loads, on every run.
- **It's measured on one small fixture,** not on a workspace with hundreds of projects, and the playground's three projects are the only other thing it has run on.
- **Your own code that isn't Angular still goes through Vitest once per project.** A plain TypeScript file, a utility or a service with no decorator, is transformed by Vite and kept in Vitest's cache, which is per project. That's the cheap part of a run, since it's only type-stripping, but a cache that Vitest shared between projects would save it and this doesn't.
- **A library has to load in Node as it is.** Left to Node, a library's own imports are resolved by Node, not by Vite. One that only works after Vite has resolved or transformed something in it, an alias or a CSS import, has to stay inlined, and then the switch is the wrong tool for that project.

## Domino's gaps

Domino is the DOM `@angular/platform-server` renders with, and it implements what rendering needs, not what a browser has. Three things the playground's specs ran into, with what to write instead:

- **`querySelectorAll` with a plain tag or class selector returns a collection you can't spread.** Domino answers `querySelectorAll('a')` through `getElementsByTagName`, whose result has no `Symbol.iterator`; a selector with a combinator, like `'app-rating button'`, gets a real `NodeList`. `Array.from(root.querySelectorAll('a'))` works for both, and on jsdom.
- **`new MouseEvent('mouseenter')` has no type.** Domino's `MouseEvent` constructor ignores its arguments, so the event dispatches to nobody. `new Event('mouseenter')` reaches an `(mouseenter)` listener. `element.click()` dispatches a real click.
- **No layout, no `getComputedStyle`, no `IntersectionObserver`.** Nothing is measured on the server, so a component that needs those is a component you can't render on the server either, and the spec tells you.

`fixture.nativeElement.textContent`, `querySelector`, attributes, `classList`, `dispatchEvent` and `click()` work as in the browser.

## Setup: jsdom

For an app that only runs in the browser, jsdom gives it a browser-shaped DOM in Node, and it was the setup documented before 6 November 2026. Install it, set `environment: 'jsdom'`, and start TestBed on the browser platform, with `setupTestBed` from the entry without `/server`:

```bash
pnpm add -D jsdom@30.1.2
```

```ts
import {setupTestBed} from '@push-based/vite-plugin-ngp/testing';

setupTestBed();
```

Everything else on this page applies the same way, [`setupTestBed()`'s options](testing#setup-node-on-the-server-platform) included. Under Vite+ the file is the same: see [Specs on jsdom and in a browser](vite-plus#specs-on-jsdom-and-in-a-browser).

A jsdom suite is where the pool matters most: see [The pool specs run in](testing#the-pool-specs-run-in).

## The pool specs run in

Unless your config says otherwise, specs on jsdom run in Vitest's `vmThreads` pool ([What the plugin does under Vitest](testing#what-the-plugin-does-under-vitest)). The plugin goes by the config's `test.environment`, so a spec file that names its environment in a `@vitest-environment` comment gets the pool of the config's. It's there for speed. Vitest's default pool builds a new jsdom window for every spec file; a vm pool builds one per worker and runs each file in a fresh VM context on it.

The specs of two apps that test on jsdom, each timed in three pools on 26 December 2026, on 4-core GitHub runners. Each run got a runner of its own with its own CPU, so every row has Jest's time on that same runner beside it, and the last column is the one to compare down the table:

| App | Pool | Cold | Warm | Jest, same runner | Against Jest, cold |
|---|---|---:|---:|---:|---|
| Ghostfolio, 183 tests | `forks`, Vitest's default | 7.81 s | 7.70 s | 11.7 s cold, 6.14 s warm | 1.5 times faster |
| | `vmForks` | 3.40 s | 3.12 s | 13.0 s, 6.58 s | 3.8 times faster |
| | `vmThreads` | 2.33 s | 2.16 s | 9.56 s, 4.01 s | 4.1 times faster |
| paperless-ngx, 1,944 tests | `forks`, Vitest's default | 123.9 s | 121.0 s | 78.7 s, 70.7 s | 1.6 times slower |
| | `vmForks` | 43.2 s | 38.9 s | 68.7 s, 61.0 s | 1.6 times faster |
| | `vmThreads` | 63.8 s | 56.6 s | 108.7 s, 93.9 s | 1.7 times faster |

- **A vm pool turns a loss against Jest into a win** on paperless-ngx, and more than doubles the lead on Ghostfolio.
- **`vmThreads` and `vmForks` can't be told apart here.** Against Jest on their own runners they come out at 1.7 and 1.6 times on paperless-ngx and 4.1 and 3.8 on Ghostfolio, which is inside what one runner differs from the next.
- **A vm pool holds more memory on the larger suite.** A cold run's whole process tree peaked at 2.60 GB in `forks`, 3.69 GB in `vmForks` and 3.36 GB in `vmThreads` on paperless-ngx. On Ghostfolio it went the other way: 1.73, 1.15 and 1.03 GB.
- **Two of paperless-ngx's warm runs in `vmForks` ended with no test run** and passed when run again.

Medians of five runs each, from process start to exit; cold deletes every cache first. The runs are [51916715407](https://github.com/push-based/vite-plugin-ngp/actions/runs/51916715407) for `forks`, [51916724555](https://github.com/push-based/vite-plugin-ngp/actions/runs/51916724555) for `vmForks` and [51916733652](https://github.com/push-based/vite-plugin-ngp/actions/runs/51916733652) for `vmThreads`, and [how the apps are measured](benchmarks-method#jest-against-vitests-default-pool) says what Jest's side is.

What it costs:

- **Your spec files share a window.** Jest gives each file its own jsdom, and so does Vitest's default pool. In a vm pool, what one file leaves on `window` or `document`, a redefined `location` or a stubbed `matchMedia`, the next file in that worker sees. Bitwarden's suite fails 279 of its 964 files that way in `vmForks`.
- **A spec that changes `process.env.TZ` fails.** In a worker thread that doesn't change the time zone. `process.chdir()` isn't there either. `pool: 'vmForks'` keeps the speed and runs on processes.
- **Vitest warns that the vm pools can leak memory** and break `instanceof` checks against Node's built-in objects.

To go back to Vitest's own default, name it:

```ts
export default defineConfig({
  plugins: [ngp()],
  test: {pool: 'forks'},
});
```

Do that when a suite that passed before fails on one of the three above and you'd rather not fix the specs. A suite that was already on `isolate: false`, a pool of its own or `test.externalLibraries` runs as it did, and so do specs in the `node` environment or on happy-dom.

## Setup: browser mode

Vitest's browser mode runs each spec file in a real browser that Playwright drives, so the DOM is Chromium's, with layout, `getComputedStyle` and every event a user can send. Install the provider and Playwright, and download a browser once:

```bash
pnpm add -D @vitest/browser-playwright@5.0.4 playwright
npx playwright install chromium
```

In `vitest.config.ts`, turn the browser on instead of naming an environment:

```ts
import {playwright} from '@vitest/browser-playwright';

export default defineConfig({
  plugins: [ngp()],
  test: {
    setupFiles: ['src/test-setup.ts'],
    browser: {enabled: true, headless: true, provider: playwright(), instances: [{browser: 'chromium'}]},
  },
});
```

The setup file is the jsdom one: `setupTestBed()` from `@push-based/vite-plugin-ngp/testing`, on the browser's own DOM. Nothing in the specs changes. In this mode the plugin treats the run as a browser: Angular's libraries come pre-bundled and linked through Vite's dependency optimizer, as in the dev server, and `ngServerMode` is `false`.

On CI, install the browser before the tests. The repo's workflow runs `npx playwright install --with-deps chromium` on Ubuntu.

Under Vite+, import `playwright` from `vite-plus/test/browser-playwright`, and install `@vitest/browser-playwright` at the Vitest version Vite+ bundles, 5.1.0 in Vite+ 1.6.0. [Specs on jsdom and in a browser](vite-plus#specs-on-jsdom-and-in-a-browser) has the config.

## Which to pick

The playground runs its 11 tests all three ways, with a [Vitest project](https://vitest.dev/guide/projects) per setup in one `vitest.config.ts`, so `vitest run` covers all three and `vitest run --project browser` one of them. Measured on an M2 Max on 6 November 2026, warm, as the median of three `vitest run --project` runs:

| Setup | DOM | Warm run | Catches |
|---|---|---|---|
| Node on the server platform | Domino | 0.42 s | Code that can't render on the server |
| jsdom | jsdom | 0.78 s | Most browser DOM use, no layout |
| Browser mode | Chromium | 0.85 s | Everything a browser does, layout included |

Pick the server platform if your app renders on the server, or might: it's the fastest, and it fails the way the server would. Pick browser mode when a spec needs layout, real focus handling or a browser-only API; it costs a browser download and about a second of startup per run. jsdom sits between the two, and is the right choice for a browser-only app whose specs already pass there. Nothing stops you running two or all three, as the playground does: the specs are the same files.

## Limits

- **Browser mode has been tried on Chromium only.** Firefox and WebKit should work the same way through Playwright, and happy-dom like jsdom, but nobody has run them.
- **`fakeAsync` and `waitForAsync` need zone.js.** They work in an app with `zone.js` in `polyfills`: see [Zone.js and fakeAsync](testing#zone-js-and-fakeasync). The setups above are zoneless unless you add it: use Vitest's fake timers and `await fixture.whenStable()` there.
- **`setupTestBed()` in browser mode under a strict install is untried.** The package's testing entries import `@angular/core` and `@angular/platform-browser`, which it doesn't list as peers. In Node the plugin resolves them from your project. In browser mode Vite pre-bundles the entries from the package's own folder, which finds Angular in a flat or hoisted `node_modules`, pnpm's default included, and wasn't tried with pnpm's `hoist: false`. The setup written by hand has no such import.
- **No type-checking.** Vitest strips types without checking them, as Vite does. Template errors ngp finds, like the `NG8002` above, do fail the spec file, but type errors elsewhere in a spec don't. Run `tsc` on your specs separately.
- **Your code is analyzed again on every run.** The plugin's cache skips ngp's code generation for an unchanged module, but the analyzer still reads every module a run imports, to compute the key. In the playground compiling cost 2–20 ms per module before the cache; what a run saves on a large app hasn't been measured under Vitest.
- **By default every Vitest project transforms Angular's libraries for itself.** Vitest's module cache is keyed on the project, and the plugin's output cache sits in a directory per project, because Vitest gives each project its own `cacheDir`. In a workspace with many projects, three options change that. `cache: {dir}` lets them share the linking: about 0.1 s of the roughly 0.75 s a project's first run costs over its second, in the one case measured. [`test.externalLibraries`](testing#libraries-left-to-node) removes most of the rest, which is Vitest's own transform of the libraries. And `workspaceRoot` lets projects with the same compiler options share the modules they compile from your own libraries. See [Sharing one directory between projects](how-it-works#sharing-one-directory-between-projects).
- **Coverage hasn't been tried.** ngp returns source maps, so `@vitest/coverage-v8` should map back to your files, but nobody has checked.
