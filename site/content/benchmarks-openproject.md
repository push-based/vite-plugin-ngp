---
title: Benchmark setup, OpenProject
description: How the benchmark runs OpenProject's frontend: its commit, the commands, the page standing in for Rails, the patch, the browser specs and the result file.
---

# OpenProject: how the benchmark runs it

[OpenProject](https://github.com/opf/openproject) is a project-management app, and its frontend is an NgModule app in `frontend/` of a Rails monorepo. It has no `index.html` and no router. Rails renders every page and links the CLI's assets, and the app registers custom elements that Rails pages place where they need them. So almost every page loads almost the whole frontend, which leaves compiling on demand little to skip. Its numbers are on [Benchmarks on real apps](benchmarks); this page is how they were taken. [How the real-app benchmarks are run](benchmarks-method) has what's common to all nine apps.

| | |
|---|---|
| Source | [opf/openproject](https://github.com/opf/openproject) at [`3026e8d`](https://github.com/opf/openproject/commit/3026e8dfdfc0f12acb75308ddd0831979f197110), in `frontend/` |
| Built with | Angular CLI on `@angular-builders/custom-esbuild` |
| Its dev server | `ng serve` |
| Its production build | `ng build --configuration production` |
| Components | 340 |
| The page measured | A page cut down from the Rails layout: the global search and two date pickers |
| Specs | `ng test`'s unit-test builder, Vitest in Chrome: 440 of 443 spec files, 5,754 tests |
| Backend | A stub that stands in for Rails and the API |
| Measured in | [49340171981](https://github.com/push-based/vite-plugin-ngp/actions/runs/49340171981) on an AMD EPYC 9V74 |

## The files

Everything the bench knows about this app is in the repo's `bench/real`:

- [`openproject.json`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/openproject.json), the pin: the commit, the install, both tools' commands, the gates and the edited files, each with a note saying why
- [`openproject.patch`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/openproject.patch): every change to the app's sources, with its reasons in the header
- [`openproject/vite.config.ngp.mjs`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/openproject/vite.config.ngp.mjs): the plugin's setup
- [`openproject/vitest.config.ngp.mjs`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/openproject/vitest.config.ngp.mjs): the plugin's side of the specs
- [`openproject/bench-specs.txt`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/openproject/bench-specs.txt): the spec files both sides run, and why the rest are left out
- [`openproject/api-stub.mjs`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/openproject/api-stub.mjs): the stub backend
- [`openproject/`](https://github.com/push-based/vite-plugin-ngp/tree/main/bench/real/openproject): the rest of what's copied into the app

The measurements are in `bench/results`:

- [`ci-openproject.json`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/results/ci-openproject.json): every metric
- [`ci-openproject.production-build.json`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/results/ci-openproject.production-build.json): the production build again on 21 December 2026, both tools, which replaces the build in the file above

## Run it

From the repo's `bench/` folder, after `pnpm toolchain`, `pnpm build` and `pnpm install` there:

```bash
node real.mjs openproject
```

```bash
NGP_TOOLCHAIN="$PWD/../toolchain/out" node run.mjs --apps openproject --tools ngp,cli
```

[Run it yourself](benchmarks-method#run-it-yourself) has the options, and how to run it on GitHub's runners.

## What the plugin's setup needed

This app needed the most setup outside its sources. In [`real/openproject/`](https://github.com/push-based/vite-plugin-ngp/tree/main/bench/real/openproject):

- **A page standing in for Rails.** [`bench/index.html`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/openproject/bench/index.html) is cut down from the Rails layout, with the global search, two date pickers and a Stimulus controller. Both tools serve the assets under `/assets/frontend/`, as Rails' dev setup does.
- **The Rails translations, written without Ruby.** `src/locales/en.json` is gitignored and written by the Rails server. [`bench-locales.mjs`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/openproject/bench-locales.mjs) writes the same file from the YAML, and neither tool compiles without it.
- **The app's two esbuild plugins as Vite plugins**, in [`bench-openproject-plugins.mjs`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/openproject/bench-openproject-plugins.mjs).
- Decorator metadata on, and `preserveSymlinks`, because Rails modules' frontends are symlinked into `src/`.

Two more items work around plugin bugs:

- **A declaration file for ng-dynamic-component.** ngp can't read that package's declarations and silently drops the scope of every NgModule that imports it. [`ng-dynamic-component.ngp.d.ts`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/openproject/ng-dynamic-component.ngp.d.ts) stands in.
- **Lazy NgModule-scope imports in the dev server.** NgModule scopes add import cycles that break at module evaluation, and `lazyComponentDependencies()` in the plugins file defers them.

## What changed in the sources

The [patch](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/openproject.patch) has six groups of changes, none of which changes what the app or a spec does. Both tools compile the patched files.

1. **Two components move their inline Sass to a stylesheet file.** The CLI needs the move too once `@angular/build` is pinned to 22.3.0.
2. **`spot.scss` imports its fonts by the path its load path resolves**, so Vite rebases the `url()`s in the imported file.
3. **One `import type`** for Moment's type, which a per-file compiler otherwise keeps as a value import because decorator metadata names it.
4. **Template code ngc accepts and the plugin's type-check doesn't.** Four members that templates read become `protected` instead of `private` (TS2341). Three templates that alias an object literal with `@if ({...}; as context)` use a `@let` instead (TS2872). One input with a `transform` becomes a setter (TS2339 on `ngAcceptInputType_*`).
5. **Three casts** TypeScript 7 needs and TypeScript 6 doesn't. Two of them it needs or not by the order it reads the files in. [TypeScript 7 is stricter](migrating-from-ng-build#typescript-7-is-stricter)
6. **One spec casts a matcher argument**, twice. Without it `ng test` fails to build any spec at all on the pinned versions; the plugin's side passes either way.

## How its own tool runs

`ng serve` with `--serve-path /assets/frontend` and a proxy to the stub, and `ng build --configuration production --named-chunks --source-map`, as the app's build script passes them. The build also gets `--index bench/index.html`, so the CLI writes the bench page and the harness can boot the build. The CLI runs with an 8 GB heap.

## The stub backend

[`api-stub.mjs`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/openproject/api-stub.mjs) serves the bench page at `/bench/` with the asset tags Rails writes in development, and answers what the page asks for at boot: the configuration with the user's preferences, and the working days the date pickers read.

## What's rendered and edited

The template edit writes `src/app/core/global_search/input/global-search-input.component.html`.

The `.ts` edit changes the search button's translation key in `global-search-input.component.ts`, so the button's tooltip shows the missing-translation text.

The page's gate waits for components from three NgModules to render inside the custom elements. The custom elements alone would pass with an empty NgModule scope, which is how ngp first rendered them.

There's no router, so no lazy route. The build's boot check waits for a Stimulus controller instead, which the app loads with `import()` when the page first uses it.

## The specs

Both sides are the same Vitest 5.1.1 in browser mode, in the same installed Chrome, headless.

The app's side is `ng test --watch=false --headless` on the custom-esbuild unit-test builder. The plugin's side merges the app's own `vitest-base.config.ts` into [`vitest.config.ngp.mjs`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/openproject/vitest.config.ngp.mjs), which carries over what the builder does that Vite doesn't: the global stylesheets on the test page, its `mainFields`, production's `environment.prod.ts`, and the TestBed init with the app's providers file.

It also sets three things for the plugin:

- `test.jitCompat` and `test.runtimeScopes`, for specs written for JIT. 24 files use TestBed's overrides, and 73 declare components in the testing module.
- `optimizeDeps.entries` over `src/main.ts` and the NgModules. A run loads modules that no spec's source imports, Vite's scan of the specs misses their dependencies, and each one found mid-run reloads the page and fails the files in flight.
- `nestedHmrInitializers()`, working around a plugin bug: a host component declared inside a `describe` keeps an HMR import that nothing serves.

440 of the 443 files are in [the list](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/openproject/bench-specs.txt). The 3 left out fail on the plugin's side only, on one plugin bug: a service whose class decorator returns a subclass overflows the stack in its factory.

## What isn't measured

Nothing is structurally missing: every metric has a series on both sides.

A result that was measured and isn't published is listed under [What isn't on this page](benchmarks#what-isnt-on-this-page), with the reason.
