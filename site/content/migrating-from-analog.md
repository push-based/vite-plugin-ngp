---
title: Migrating from Analog
description: Swap Analog's compiler for vite-plugin-ngp and keep the rest of Analog, its file routes, API routes, content, Nitro and Vitest setup.
---

# Migrating from Analog

Moving from Analog to vite-plugin-ngp means swapping one Vite plugin. Analog's Angular compiler, `angular()` from `@analogjs/vite-plugin-angular`, becomes `ngp()`. The rest of Analog stays: file routes, page `load` functions, API routes, Markdown content, Nitro, prerendering, the `angular.json` builders and `@analogjs/vitest-angular`. You don't rewrite your app, and you don't leave Analog.

That works because Analog 3 is two plugins. `angular()` compiles your components; `analog()`, with `nitro()`, is the meta-framework. Analog's own [v2-to-v3 guide](https://github.com/analogjs/analog/blob/2c8d0dabd037dc189636f6f1795171ac59ace518/apps/docs-analog/src/content/guides/migrating-v2-to-v3.md) says to drop `angular()` from the plugins array when you want another compiler. [Coming from Analog](analog#analog-is-two-layers) has more on the split.

Analog's compiler turns up in one of two places. Find yours:

- **Analog is your app's framework.** Your `vite.config.ts` lists `analog()`, `angular()` and `nitro()`. [Swapping the compiler in an Analog app](migrating-from-analog#swapping-the-compiler-in-an-analog-app) changes four lines of it.
- **Analog only runs your specs.** The app builds with `ng build` or Nx, and a `vite.config.mts` uses `angular()` only so Vitest can compile your components. That's what `ng g @analogjs/vitest-angular:setup` writes. [Swapping the compiler for your specs](migrating-from-analog#swapping-the-compiler-for-your-specs) changes that one file, and `ng build` and `ng serve` don't change at all.

Both end with a list of checks that prove the swap worked. [Migrating with an AI assistant](migrating-from-analog#migrating-with-an-ai-assistant) has a prompt for each.

## Before you start

- **Node 26.** The plugin needs Node 26 or later. Analog's template asks for `^22.18.0 || ^24.3.0` in `engines`: change it to `">=26"`.
- **Angular 22.3.** The plugin accepts Angular 22.3 only ([Compatibility](compatibility)). Analog's template writes `^22.0.0`, which installs the newest 22.x, and once 22.4 is out that's a version the plugin refuses. Pin each `@angular/*` package to `~22.3.2`, except `@angular/build` and `@angular/cli`: the Angular CLI releases those, and they're `~22.3.0`.
- **TypeScript 6.** Keep `typescript` at `~6.0.0`, which Analog's template writes and the plugin accepts.
- **Commit first**, so you can compare the two compilers.

Then install the plugin, and run `npm install` again for the pins:

```bash
npm install --save-exact -D @push-based/vite-plugin-ngp@0.4.7
```

**Check:** `npm ls @angular/core vite` lists one `@angular/core` at 22.3.x and one Vite 8. If you use pnpm or Yarn, the same packages apply with `pnpm add` or `yarn add`.

## Swapping the compiler in an Analog app

### The app this was checked on

On 13 December 2026, on macOS on an Apple M4 Max with Node 26.15.0: an app from `npx create-analog@latest --template latest`, which installed Analog 3.1.0. The starter has one page, one API route and one spec, so before the swap we added what a real Analog app uses:

- an `about` page with `routeMeta`, rendering a component with a `templateUrl`, a `styleUrl`, a signal input and an output;
- a `products/[productId]` page with a `load` function in `[productId].server.ts`, read with `injectLoad`;
- a Markdown post in `src/content`, rendered by a `blog/[slug]` page with `injectContent` and `<analog-markdown>`;
- `prerender.routes` for three routes, and a spec that clicks the component and snapshots its fixture.

Under Analog's compiler, all of it built, prerendered, served and passed its specs. After the swap it ran on vite-plugin-ngp 0.4.7, Angular 22.3.3, Vite 8.4.2 and Vitest 5.1.2, and the same checks passed. The swap changed two files: `vite.config.ts` and `package.json`.

### Swap the plugin in vite.config.ts

Analog's template writes this config:

```ts title="vite.config.ts (Analog)"
/// <reference types="vitest" />
import { defineConfig } from 'vite';
import analog from '@analogjs/platform';
import angular from '@analogjs/vite-plugin-angular';
import nitro from '@analogjs/vite-plugin-nitro';

export default defineConfig(({ mode }) => ({
  build: { target: ['es2020'] },
  resolve: { mainFields: ['module'] },
  plugins: [analog(), angular(), nitro()],
  test: {
    globals: true,
    environment: 'jsdom',
    setupFiles: ['src/test-setup.ts'],
    include: ['**/*.spec.ts'],
    reporters: ['default'],
  },
}));
```

Change the import and the plugin call, and add two lines:

```ts title="vite.config.ts"
/// <reference types="vitest" />
import { defineConfig } from 'vite';
import analog from '@analogjs/platform';
import nitro from '@analogjs/vite-plugin-nitro';
import { ngp } from '@push-based/vite-plugin-ngp';

export default defineConfig(({ mode }) => ({
  // analog() turns Vite's TypeScript transform off for .ts files; ngp() needs it on.
  oxc: {},
  build: { target: ['es2020'] },
  resolve: { mainFields: ['module'] },
  plugins: [analog(), ngp(), nitro()],
  test: {
    globals: true,
    // Load Analog's setup files through Vite, so they use the specs' copy of Angular.
    server: { deps: { inline: ['@analogjs/vitest-angular'] } },
    environment: 'jsdom',
    setupFiles: ['src/test-setup.ts'],
    include: ['**/*.spec.ts'],
    reporters: ['default'],
  },
}));
```

What each change does:

- **`ngp()` takes `angular()`'s place** in the list. Keep the options you pass to `analog()` and `nitro()` as they are. If you passed options to `angular()`, [`angular()`'s options](migrating-from-analog#angular-s-options) says what each one becomes.
- **`oxc: {}` turns Vite's TypeScript transform back on.** `analog()` takes every `.ts` file out of it, because Analog's compiler returns JavaScript ([source](https://github.com/analogjs/analog/blob/2c8d0dabd037dc189636f6f1795171ac59ace518/packages/platform/src/lib/deps-plugin.ts#L25-L50)). `ngp()` returns TypeScript and leaves stripping the types to Vite. Without the line, `vite build` still worked, but the dev server answered every page with a 500 and `Parse failure: Expected ';' but found ':'`. Analog keeps any transform setting you write, and its source comment says to set one when you run another compiler.
- **The `inline` line is for the specs.** Without it, every spec file failed with `Need to call TestBed.initTestEnvironment() first`. [Swap the plugin in vite.config.mts](migrating-from-analog#swap-the-plugin-in-vite-config-mts) explains why.

Everything else stays as it is: page files, `main.server.ts`, API routes, content, `angular.json`, the tsconfigs, `src/test-setup.ts` and the scripts. `@analogjs/vite-plugin-angular` stays installed, because `@analogjs/platform` depends on it, but nothing imports it any more.

If your specs use NgModules or `fakeAsync`, [Specs with NgModules need two switches](migrating-from-analog#specs-with-ngmodules-need-two-switches) and [Zone.js and fakeAsync](migrating-from-analog#zone-js-and-fakeasync) apply to an Analog app as well.

### Expect type errors Analog never showed you

Analog's default compiler doesn't type-check unless you set `disableTypeChecking: false` ([Compared with alternatives](comparison#template-type-checking)). The plugin type-checks your templates and code in the dev server and in `vite build`, and a type error fails the build.

It checks every file `tsconfig.app.json` includes, and Analog's includes `src/app/pages/**/*.page.ts`. So page files are checked even though no import reaches them; Analog loads them with `import.meta.glob`. A page whose template read a missing field showed `TS2339` in the dev server's terminal, and `vite build` stopped on it.

The checked app had no type errors, but an app that never ran a type-check may have many. To build while you work through them, set `ngp({ typeCheck: false })` for now ([`typeCheck`](configuration#typecheck)), and take it out once they're fixed.

### Check the app

Run these in order. Each line says what you should see:

1. `npx vitest run`: the same number of tests pass as under Analog, and no snapshot changes. In the checked app the fixture snapshot came out unchanged.
2. `npm run build`: `[vite-plugin-ngp] type-check: no errors`, then `The '@analogjs/platform' server has been successfully built.` Each prerendered route has its content in `dist/analog/public/<route>/index.html`.
3. `npm run preview`, then in another terminal:
   - `curl localhost:3000/` and each other page: the page's content is in the HTML, not an empty `<app-root>`.
   - `curl localhost:3000/api/...` for each API route: the same JSON as under Analog's compiler.
4. `npm run dev` and open http://localhost:5173: each page renders, the browser console has no errors, and links between pages navigate without a full reload.
5. With the dev server open, edit a component's template and save: the page updates in place, and a counter or form keeps its value. In the checked app that took 99 ms, in one run.
6. If you use them, `npx ng build` and `npx ng test`. Analog's builders read the same `vite.config.ts`, so in the checked app they ran on the plugin too.

### What was checked, and what wasn't

**Checked**, in the dev server and in the build, with Chrome driven by Playwright:

- Every page rendered on the server and hydrated, with no console errors or warnings. In the dev server, Angular's hydration log listed every page's components; a production build doesn't log it. Clicks on the component counted, and its `styleUrl` color applied.
- The `load` function's data, the Markdown post and the API route answered as under Analog's compiler. Client-side navigation didn't reload the page.
- In the dev server, a new `src/app/pages/contact.page.ts` became the `/contact` route without a restart.
- A template edit updated the page in place and kept the counter's value.

**Not checked**: typed routes, Analog's i18n, server functions and form actions, content routes (Markdown files under `src/app/pages`), deployment presets other than the default Node server, pages in workspace libraries (`additionalPagesDirs`), Analog's Nx plugin, and an app on Zone.js. Treat those as unknown, and [tell us](https://github.com/push-based/vite-plugin-ngp/issues) what you find.

### What you give up

- **`angular()`'s plugin API.** Plugins that register with it, like `@analogjs/tsrx-angular`'s source format, don't see `ngp()`.
- **Analog's other compile paths**: `fastCompile`, `compilation: 'ngp'` and `angularCompilationPlugin()`. There's one compiler here. [Coming from Analog](analog#analogs-ngp-mode-and-this-plugin) compares Analog's ngp mode with this plugin.
- **Older Angular and Node.** Analog takes Angular 20 to 22. The plugin takes Angular 22.3 and Node 26.

The plugin's own [`ssr`](configuration#ssr) option stays off, because Nitro renders the pages.

## Swapping the compiler for your specs

You have an Angular CLI app whose specs run under Vitest through Analog. `ng test` runs the `@analogjs/vitest-angular:test` builder, or a script runs `vitest`, and both read this file, as `ng g @analogjs/vitest-angular:setup` writes it:

```ts title="vite.config.mts (Analog)"
/// <reference types="vitest" />
import { defineConfig } from 'vite';
import angular from '@analogjs/vite-plugin-angular';
import viteTsConfigPaths from 'vite-tsconfig-paths';

export default defineConfig(({ mode }) => ({
  plugins: [angular(), viteTsConfigPaths()],
  test: {
    globals: true,
    environment: 'jsdom',
    setupFiles: ['src/test-setup.ts'],
    include: ['**/*.spec.ts'],
    reporters: ['default'],
  },
  define: {
    'import.meta.vitest': mode !== 'production',
  },
}));
```

Only Vitest reads that file. `ng build` and `ng serve` run the Angular CLI's own builder and never see it, so the app's build stays exactly as it is, and this is the only file that has to change.

### The suite this was checked on

On 7 December 2026, on macOS on an Apple M4 Max with Node 26: an app from `ng new` with Angular CLI 22.3.0, zoneless, set up with `ng g @analogjs/vitest-angular:setup` from `@analogjs/vitest-angular` 3.0.1. Next to the generated `app.spec.ts`, we added the specs a real suite has:

- a component with a `templateUrl`, a `styleUrl`, a signal input and an output, clicked through, and a snapshot of its fixture;
- a service that calls `HttpClient`, against `HttpTestingController`;
- a lazy route with a parameter, through `RouterTestingHarness`;
- a non-standalone component in an NgModule, rendered through a host declared in the spec, and again with `TestBed.overrideComponent` and a template that uses `*ngIf`.

A second copy of the app switched to Zone.js with Analog's Zone.js setup, and added specs with `fakeAsync` and `tick`, `fakeAsync` and `flush`, and `waitForAsync`. Before the swap, every spec passed under Analog, through both `vitest run` and `ng test`: 8 tests, and 11 with Zone.js. After it, they ran on vite-plugin-ngp 0.4.6, Vitest 5.1.2 and Vite 8.4.1.

### Swap the plugin in vite.config.mts

With the plugin installed, as in [Before you start](migrating-from-analog#before-you-start), change the import and the plugin call, and add one line to `test`:

```ts title="vite.config.mts"
/// <reference types="vitest" />
import { defineConfig } from 'vite';
import { ngp } from '@push-based/vite-plugin-ngp';
import viteTsConfigPaths from 'vite-tsconfig-paths';

export default defineConfig(({ mode }) => ({
  plugins: [ngp(), viteTsConfigPaths()],
  test: {
    globals: true,
    // Load Analog's setup files through Vite, so they use the specs' copy of Angular.
    server: { deps: { inline: ['@analogjs/vitest-angular'] } },
    environment: 'jsdom',
    setupFiles: ['src/test-setup.ts'],
    include: ['**/*.spec.ts'],
    reporters: ['default'],
  },
  define: {
    'import.meta.vitest': mode !== 'production',
  },
}));
```

**The `inline` line matters.** Without it, every spec file failed with `Need to call TestBed.initTestEnvironment() first`. The plugin has Vitest send Angular's packages through Vite, where it links them. It does that for every package that declares a dependency on `@angular/core`, and `@analogjs/vitest-angular` doesn't declare one. So Node loaded Analog's setup file with a second copy of `@angular/core/testing`, and the setup file initialized a TestBed the specs never saw. Inlined, it shares the specs' copy.

Leave `src/test-setup.ts` and the `angular.json` test target as they are. `ng test` runs Analog's builder, which only starts Vitest with this config, so it ran the same specs, with the same results, as `npx vitest run`. `@analogjs/vite-plugin-angular` stays installed, because `@analogjs/vitest-angular` lists it as a peer dependency, but nothing imports it any more.

With this change, every spec in the zoneless suite passed except the two NgModule ones, and the fixture snapshot came out unchanged.

### Specs with NgModules need two switches

Under Analog, both NgModule specs passed. Under the plugin, their spec file didn't compile, failing with `NG8001: 'app-legacy' is not a known element`. With `test.runtimeScopes` on, it compiled, and both tests failed: the host rendered nothing, with `NG0304: 'app-legacy' is not a known element` on the console, and the overridden template logged `NG0303: Can't bind to 'ngIf'`. With `test.jitCompat` on as well, both passed:

```ts title="vite.config.mts"
plugins: [ngp({ test: { runtimeScopes: true, jitCompat: true } }), viteTsConfigPaths()],
```

The plugin compiles specs ahead of time, like the app, and ahead-of-time code drops what TestBed needs to resolve an NgModule's scope at runtime. `runtimeScopes` stops the compiler failing on scopes only TestBed knows, and `jitCompat` keeps the NgModule scopes in the compiled code. [Specs written for JIT](testing#specs-written-for-jit) explains both, and what each costs. Turn them on only if your specs need them: a suite of standalone components passed without either.

### Snapshots

Analog's zoneless setup file imports two snapshot helpers: `setup-snapshots`, which prints a fixture as its DOM, and `setup-serializers`, which takes Angular's generated attributes and comments out of DOM snapshots. With both still imported, the fixture snapshot was the same under the plugin as under Analog.

One case differs. Analog's Zone.js setup imports `setup-zone`, which brings `setup-snapshots` but not `setup-serializers`, and there a snapshot of the component with a `styleUrl` gained `_ngcontent-*` attributes: under Analog the component rendered without them in specs, under the plugin with them, as it does in the app. Adding `import '@analogjs/vitest-angular/setup-serializers';` to the setup file made the snapshot match again.

### Zone.js and fakeAsync

Keep Analog's Zone.js setup file as it is:

```ts title="src/test-setup.ts"
import '@angular/compiler';
import '@analogjs/vitest-angular/setup-zone';
import '@analogjs/vitest-angular/setup-serializers';
import { setupTestBed } from '@analogjs/vitest-angular/setup-testbed';

setupTestBed({ zoneless: false });
```

With it, and the `inline` line, `fakeAsync` with `tick`, `fakeAsync` with `flush`, and `waitForAsync` passed under the plugin. `setup-zone` wraps Vitest's global `describe`, `it` and hooks so each test runs in Zone.js's ProxyZone, which `fakeAsync` needs. Zone.js's own `zone.js/testing` does that for Jasmine, Jest and Mocha, not for Vitest.

Since 25 December 2026 the plugin does that wrapping itself, for an app with `zone.js` in `polyfills`, and Analog's file works on top of it: run by hand, 21 of the plugin's zone.js and TestBed specs passed with `setup-zone`'s patch applied after the plugin's own setup, 21 of 21 with `globals: true`. So you can keep the file, and you no longer have to. Two things the plugin's wrapping covers that `setup-zone` doesn't: specs that import `it` from `vitest` with `globals: false`, and the parts of Vitest's API beyond `each`, `only`, `skip` and `todo`, such as `test.extend` and `it(name, options, body)`.

To move off Analog's setup file later, the setup file becomes the plugin's own, and `polyfills: ['zone.js']` in `ngp()` loads zone.js:

```ts title="src/test-setup.ts"
import { setupTestBed } from '@push-based/vite-plugin-ngp/testing';

setupTestBed();
```

That's a second step, not part of the swap, and it wasn't run on the Analog suite measured here. If your snapshots rely on Analog's `setup-snapshots` and `setup-serializers`, keep those two imports. [Zone.js and fakeAsync](testing#zone-js-and-fakeasync) says what the plugin does and where it's weak.

### Check the specs

1. `npx vitest run`: the same number of tests pass as under Analog.
2. `npx ng build`: builds as before.
3. `npx ng serve`: serves as before. Nothing in it changed.
4. `npx ng test`: reports what `npx vitest run` does.

From here, [Testing with Vitest](testing) applies to your suite like any other.

## Migrating with an AI assistant

Every page of these docs is also plain markdown, at its URL with `.md` instead of the trailing slash, and [`llms.txt`](https://push-based.github.io/vite-plugin-ngp/llms.txt) lists them all. An assistant that can fetch URLs can follow this page directly. Start it with the prompt for your case.

**Analog is the app's framework:**

```text
Swap this Analog app's Angular compiler for @push-based/vite-plugin-ngp, and keep the rest of Analog.
Follow "Before you start" and "Swapping the compiler in an Analog app" in
https://push-based.github.io/vite-plugin-ngp/migrating-from-analog.md, in order.
Change only package.json and vite.config.ts. Don't remove any @analogjs package, and don't
touch page files, API routes, content, main.server.ts, angular.json or the test setup file.
Before you start, run the specs and the build, and note the results.
When you're done, run every command in "Check the app" and report each result.
```

**Analog only runs the specs:**

```text
Swap the Angular compiler in this project's Vitest config from Analog's to @push-based/vite-plugin-ngp.
Follow "Before you start" and "Swapping the compiler for your specs" in
https://push-based.github.io/vite-plugin-ngp/migrating-from-analog.md, in order.
Don't change how the app builds: ng build and ng serve must work as before.
Keep @analogjs/vitest-angular, its setup file and the ng test builder.
Before you start, run the specs and note how many pass.
Don't update snapshots without showing me the diff first.
When you're done, run every command in "Check the specs" and report each result.
```

What to watch for, from what this page's own swaps ran into:

- **It must not leave Analog.** If it removes an `@analogjs` package, rewrites routes or replaces the server, it has misread this page. The swap changes `angular()` and nothing else.
- **It must not turn a switch on to make one failing spec pass without saying so.** `runtimeScopes` can hide a real error in a non-standalone component. Ask which spec needed it.
- **It must not accept snapshot changes blindly.** The swap left the checked snapshots unchanged, so any difference needs a reason.
- **It must not turn the type-check off to finish.** `typeCheck: false` is for working through errors, not for the result.

## angular()'s options

If you passed options to `angular()`, here's what each becomes on `ngp()`:

| `angular()` option | Here |
|---|---|
| `tsconfig` | [`tsconfig`](configuration#tsconfig). Both default to `tsconfig.app.json` |
| `disableTypeChecking` | [`typeCheck`](configuration#typecheck), the other way round. On by default here |
| `typeChecker` | [`typeChecker`](configuration#typechecker): `'tsgo'` or `'tsrs'`. No custom command |
| `liveReload` | [`hmr`](configuration#hmr). On by default here |
| `fileReplacements` | [`fileReplacements`](configuration#filereplacements), same shape |
| `include` | [`entries`](configuration#entries), roughly: the modules the analyzer starts from. Files no entry reaches still compile when Vite asks for them |
| `workspaceRoot` | [`workspaceRoot`](configuration#workspaceroot), which here only sets where paths in compiled code start |
| `inlineStylesExtension` | [`inlineStyleLanguage`](configuration#inlinestylelanguage): `'scss'`, `'sass'` or `'less'` |
| `jit` | None: always AOT. For specs written for JIT, [`test.jitCompat`](testing#specs-written-for-jit) |
| `fastCompile`, `fastCompileMode`, `compilation` | None: there's one compiler |
| `debug` | `DEBUG=vite-plugin-ngp` ([Configuration](configuration#environment-variables)) |

## Where this page is weak

- **One small app.** The Analog app had Analog's starter plus three pages, one post and two specs. A real Analog app uses more of the platform, and the features under [What was checked, and what wasn't](migrating-from-analog#what-was-checked-and-what-wasnt) are untried.
- **One small suite.** The specs swap ran on 11 tests of one generated app. A real suite has mocks, harnesses from Angular CDK, browser mode or coverage, and none of those were in it. Nx workspaces that run Analog's Vitest setup through `@nx/vitest` weren't tried; the config change should be the same, since it's the same `vite.config.mts`.
- **No timings.** The one number, a template edit in 99 ms, is a single run on one laptop. Nothing here compares the speed of the app, or of the specs, under the two compilers.
- **Pinned versions.** The app ran on Analog 3.1.0 and vite-plugin-ngp 0.4.7, the specs suite on Analog 3.0.1 and vite-plugin-ngp 0.4.6. Analog releases often, and either side can change what a step needs.

Found a step that's wrong for your app? [Open an issue](https://github.com/push-based/vite-plugin-ngp/issues) with what you ran and what you saw.
