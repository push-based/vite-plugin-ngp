---
title: Benchmark setup, DSpace
description: How the benchmark runs DSpace's UI: its commit, the webpack and plugin commands, the Angular 22.3 upgrade, the stub API, the Karma specs and results.
---

# DSpace: how the benchmark runs it

[DSpace](https://github.com/DSpace/dspace-angular) is a repository platform's UI: 883 standalone components on zone.js, a theme system that subclasses components, and server rendering in production. It builds with webpack, through `@angular-builders/custom-webpack` and its own webpack config. It was on Angular 20 at its commit, so both tools build an upgraded copy. Its numbers are on [Benchmarks on real apps](benchmarks); this page is how they were taken. [How the real-app benchmarks are run](benchmarks-method) has what's common to all nine apps.

| | |
|---|---|
| Source | [DSpace/dspace-angular](https://github.com/DSpace/dspace-angular) at [`bc555df`](https://github.com/DSpace/dspace-angular/commit/bc555df39ac93d89927b275436577059981ad7a7) |
| Built with | Angular CLI on `@angular-builders/custom-webpack` |
| Its dev server | `ng serve --configuration development` |
| Its production build | `ng build --configuration production` |
| Components | 883 |
| The page measured | The home page for a visitor: the theme's news, five communities and the recent submissions |
| Specs | Karma and Jasmine in Chrome: 741 of 960 spec files |
| Backend | A stub for the Java REST API, from saved responses of the public demo |
| Measured in | [49340171981](https://github.com/push-based/vite-plugin-ngp/actions/runs/49340171981) on an AMD EPYC 7763 |

## The files

Everything the bench knows about this app is in the repo's `bench/real`:

- [`dspace.json`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/dspace.json), the pin: the commit, the install, both tools' commands, the gates and the edited files, each with a note saying why
- [`dspace.patch`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/dspace.patch): every change to the app's sources, with its reasons in the header
- [`dspace/vite.config.ngp.mjs`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/dspace/vite.config.ngp.mjs): the plugin's setup
- [`dspace/vitest.config.ngp.mjs`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/dspace/vitest.config.ngp.mjs): the plugin's side of the specs
- [`dspace/bench-specs.txt`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/dspace/bench-specs.txt): the spec files both sides run, and why the rest are left out
- [`dspace/api-stub.mjs`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/dspace/api-stub.mjs): the stub backend
- [`dspace/`](https://github.com/push-based/vite-plugin-ngp/tree/main/bench/real/dspace): the rest of what's copied into the app

The measurements are in `bench/results`:

- [`ci-dspace.json`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/results/ci-dspace.json): every metric
- [`ci-dspace.production-build.json`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/results/ci-dspace.production-build.json): the production build again on 21 December 2026, both tools, which replaces the build in the file above

## Run it

From the repo's `bench/` folder, after `pnpm toolchain`, `pnpm build` and `pnpm install` there:

```bash
node real.mjs dspace
```

```bash
NGP_TOOLCHAIN="$PWD/../toolchain/out" node run.mjs --apps dspace --tools ngp,cli
```

[Run it yourself](benchmarks-method#run-it-yourself) has the options, and how to run it on GitHub's runners.

## What the plugin's setup needed

The app's [`vite.config.ngp.mjs`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/dspace/vite.config.ngp.mjs) carries DSpace's webpack config over as small Vite plugins:

- **The decorator registries.** DSpace generates them with a script. Its webpack config reruns the script before every rebuild; the Vite config reruns it in the background, on `.ts` changes only, since a template can't change the registries.
- Copy patterns, Sass resources and compression.
- **The three theme stylesheets, built on request.**
- `process.env` defines, and the imports themed components load through.

## What changed in the sources

The [patch](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/dspace.patch) is the Angular 20 to 22.3 upgrade beyond the package versions. Nothing in it is for the plugin alone, and both tools build the patched sources.

- The decorator-registry script and `tsconfig.json` are fixed for TypeScript 6: a callback's type, `baseUrl`, and `strict` and `strictTemplates` set to false explicitly, since both became defaults and the app was written without them.
- `provideZoneChangeDetection` keeps zone.js change detection, as `ng update`'s migration writes it.
- One subclass stops injecting `ComponentFactoryResolver`, which Angular 22 removed. [`bench-angular22-libs.mjs`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/dspace/bench-angular22-libs.mjs) patches two libraries in `node_modules` that use removed APIs.
- A few lines the newer toolchain rejects or breaks on.

The patch leaves out `ng update`'s `ChangeDetectionStrategy.Eager` migration, so components without a strategy are OnPush under both tools.

## How its own tool runs

`ng serve --configuration development` is `npm run start:dev`'s command without its wrapper. `ng build --configuration production` is the browser half of `npm run build:prod`.

DSpace's webpack config reruns its decorator-registry script, about 2 seconds of ts-node, before every rebuild. So each `ng serve` edit waits for it, a template edit included. That gap is part of the edit times, as it is for DSpace's developers.

## The stub backend

[`api-stub.mjs`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/dspace/api-stub.mjs) answers what the home page and the community list ask for, from responses saved once from the public demo. The UI calls it cross-origin at the base URL in its config, as it calls the real API, so the dev servers need no proxy. The demo answers 404 and 401 for a few requests a visitor makes; the stub answers the same, and the pin's `ignoreHttp` lists them.

## What's rendered and edited

The template edit writes `src/app/home-page/home-page.component.html`.

The `.ts` edit changes a translation key in a navbar menu provider, which the page then shows as the key itself. Every string the home page renders comes from a translation file, the API or a template, and a key is the nearest thing a class puts on the page. The provider is an injectable, not a component, so both tools reload.

## The specs

The app's side is `ng test --source-map=true --watch=false --configuration test`, which is `npm test`'s command, on `@angular-builders/custom-webpack:karma`. [`karma.bench.cjs`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/dspace/karma.bench.cjs) swaps its headed Chrome for a headless one.

The plugin's side is Vitest 5 in browser mode on the same Chrome ([`vitest.config.ngp.mjs`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/dspace/vitest.config.ngp.mjs)), with the [Jasmine shim](benchmarks-method#specs-arent-edited). It reuses the app's Vite config with `tsconfig.spec.json`, the test configuration's environment file, and the plugin's `jitCompat`, `runtimeScopes` and `extendedDiagnostics: 'warning'`. Three dependencies only compiled code imports are in `optimizeDeps.include`: found mid-run, Vite re-optimizes and reloads the browser, and Vitest's run doesn't survive it.

741 of the 960 spec files are in [the list](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/dspace/bench-specs.txt). Of the 219 left out:

- 178 fail under both runners, mostly what the Angular 22.3 upgrade broke: NG0100, and inputs read before they're set.
- 21 fail under Karma only, mostly errors leaking between files in its one shared page.
- 19 fail under Vitest only: ten NG0100s from the [Eager and OnPush difference](benchmarks-method#specs-arent-edited), three that call CommonJS `require()`, which webpack bundles and Vite doesn't, and six assertions or TypeErrors.
- 1 was flaky.

Over the list Karma counts 4,623 tests and Vitest 5,566. The difference is spec files imported by other spec files. [`bench-specs-excluded.txt`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/dspace/bench-specs-excluded.txt) has each left-out file's first error per side.

## What isn't measured

- **The server build.** DSpace renders on the server in production, through its Express `server.ts`. The bench measures the browser app only: `ng serve` and `ng build` without the server build, against the plugin's dev server and `vite build`.

A result that was measured and isn't published is listed under [What isn't on this page](benchmarks#what-isnt-on-this-page), with the reason.
