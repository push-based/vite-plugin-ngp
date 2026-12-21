---
title: Benchmark setup, Ever Gauzy
description: How the benchmark runs Ever Gauzy: its commit, the Nx and plugin commands, the patch, the stub API, and what a 16 GB runner can't measure.
---

# Ever Gauzy: how the benchmark runs it

[Ever Gauzy](https://github.com/ever-co/ever-gauzy) is a business-management platform in an Nx monorepo, and the largest app here: 1,162 components in NgModules, on Nebular, with 36 workspace libraries compiled from source and two UI plugins written in React. Its web app is `apps/gauzy`, built with webpack through `@angular-builders/custom-webpack`. It's also the app where the comparison is thinnest, because its own tool needs more memory than a GitHub runner has. Its numbers are on [Benchmarks on real apps](benchmarks); this page is how they were taken. [How the real-app benchmarks are run](benchmarks-method) has what's common to all nine apps.

| | |
|---|---|
| Source | [ever-co/ever-gauzy](https://github.com/ever-co/ever-gauzy) at [`e261a55`](https://github.com/ever-co/ever-gauzy/commit/e261a553759e19bf4534b82edc08c5489130fc88) |
| Built with | Nx 23.3.3 on `@angular-builders/custom-webpack` |
| Its dev server | `nx serve gauzy` |
| Its production build | `nx build gauzy --configuration production` |
| Components | 1,162 |
| The page measured | The sign-in page, where a signed-out visitor lands |
| Specs | Jest through Nx: 580 of 582 spec files in scope |
| Backend | A stub for the NestJS API |
| Measured in | [49542694149](https://github.com/push-based/vite-plugin-ngp/actions/runs/49542694149) on an AMD EPYC 9V74, [48207394480](https://github.com/push-based/vite-plugin-ngp/actions/runs/48207394480) on an Intel Xeon 6975P-C for the specs |

## The files

Everything the bench knows about this app is in the repo's `bench/real`:

- [`ever-gauzy.json`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/ever-gauzy.json), the pin: the commit, the install, both tools' commands, the gates and the edited files, each with a note saying why
- [`ever-gauzy.patch`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/ever-gauzy.patch): every change to the app's sources, with its reasons in the header
- [`ever-gauzy/vite.config.ngp.mjs`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/ever-gauzy/vite.config.ngp.mjs): the plugin's setup
- [`ever-gauzy/vitest.config.ngp.mjs`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/ever-gauzy/vitest.config.ngp.mjs): the plugin's side of the specs
- [`ever-gauzy/bench-specs.txt`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/ever-gauzy/bench-specs.txt): the spec files both sides run, and why the rest are left out
- [`ever-gauzy/api-stub.mjs`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/ever-gauzy/api-stub.mjs): the stub backend
- [`ever-gauzy/`](https://github.com/push-based/vite-plugin-ngp/tree/main/bench/real/ever-gauzy): the rest of what's copied into the app

The measurements are in `bench/results`:

- [`ci-ever-gauzy.json`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/results/ci-ever-gauzy.json): dev server, build
- [`ci-ever-gauzy.production-build.json`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/results/ci-ever-gauzy.production-build.json): the production build again on 21 December 2026, both tools, which replaces the build in the file above
- [`ci-ever-gauzy.specs.json`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/results/ci-ever-gauzy.specs.json): the specs: no series completed

## Run it

From the repo's `bench/` folder, after `pnpm toolchain`, `pnpm build` and `pnpm install` there:

```bash
node real.mjs ever-gauzy
```

```bash
NGP_TOOLCHAIN="$PWD/../toolchain/out" node run.mjs --apps ever-gauzy --tools ngp,nx
```

[Run it yourself](benchmarks-method#run-it-yourself) has the options, and how to run it on GitHub's runners.

## What the plugin's setup needed

The app's [`vite.config.ngp.mjs`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/ever-gauzy/vite.config.ngp.mjs) has:

- **36 workspace libraries compiled from source**, through tsconfig `paths` as Vite aliases.
- **React files** in two UI plugins.
- **`hmr: false`**, working around a plugin bug. With HMR on, ngp lists every component in a component's NgModule scope as a dependency, used or not, and imports each one's file. The import cycles that adds break at module evaluation. A template edit then reloads the page.

One more workaround runs at setup, for both tools. The workspace puts a copy of each `@angular` package under every workspace package, and the plugin's compiler resolves `@angular/router` to a nested copy instead of the root's. The app then lists `RouterOutlet` twice and stops at NG0309. [`bench-dedupe-angular.mjs`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/ever-gauzy/bench-dedupe-angular.mjs) removes the copies that match the root's version.

## What changed in the sources

The [patch](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/ever-gauzy.patch) makes five mechanical changes, none of which changes what the app does. Both tools compile the patched files.

1. **A default import for `moment` in 65 files.** The repo calls the namespace, `moment()`, which TypeScript 6 allows with `esModuleInterop` off. The plugin type-checks with TypeScript 7, where it's always on: 382 errors. TypeScript's own quick fix wrote the change, through [`namespace-call-fix.mjs`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/namespace-call-fix.mjs).
2. **Three React files import the React types they name.** TypeScript 7 resolves the global `React` namespace to preact's.
3. **`export type` in four files** that re-export interfaces next to values.
4. **`version.ts` imports `package.json`** instead of calling `require()`, which a browser ES module can't run.
5. **Three inputs with a `transform` become setters**, working around a plugin bug: TS2339 on `ngAcceptInputType_*` in every template that binds one.

## How its own tool runs

`nx serve gauzy` and `nx build gauzy --configuration production`, as the repo's scripts run them, with Nx's daemon off and `--skip-nx-cache`. Two things differ from the scripts:

- **Nx gets twice the heap.** At the repo's 12 GB, a cold `nx serve` prints "Compiled successfully" after about 100 seconds and runs out of heap seconds later. At 24 GB it answers, and peaks near 21 GB of resident memory.
- **The build runs with `--excludeTaskDependencies`.** Without it Nx first builds the 36 libraries with ng-packagr, into outputs the app's build never reads. One of those builds also rewrites the environment files, so the sources would change during the run.

Nx is 23.3.3, not the commit's 23.3.0, which can't run Angular CLI 22.3.0.

## The stub backend

The app checks `GET /api` before it renders, and shows a server-down page without a 200. [`api-stub.mjs`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/ever-gauzy/api-stub.mjs) answers that and the eight requests the sign-in and register pages make, as a fresh API answers a visitor. The app calls it directly, at the URL the install writes into the environment files.

## What's rendered and edited

The template edit writes the sign-in component's template in `packages/ui-auth`.

There's no `.ts` edit. Every string the sign-in page renders comes from the translation files or from a template.

## The specs

The monorepo has 3,269 spec files. [The list](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/ever-gauzy/bench-specs.txt) draws on the 582 in `apps/gauzy` and the 34 Angular workspace projects its sources import, which is the code the bench compiles for serve and build. The NestJS API, the desktop apps and the Node libraries are left out: they test code the web app never loads.

Nx runs them as `nx run-many -t test`, through a wrapper that adds up the per-project Jest summaries. Vitest runs them as one project ([`vitest.config.ngp.mjs`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/ever-gauzy/vitest.config.ngp.mjs)) with the [Jest shim](benchmarks-method#specs-arent-edited). The config:

- passes `polyfills: ['zone.js']` to the plugin, so it lowers async functions and `fakeAsync` still finds its zone after an `await`;
- inlines 87 Angular libraries, working around a plugin limit: it only finds Angular libraries the root depends on, and the rest load unlinked with a second `@angular/core`;
- turns `import * as` of moment and dayjs into default imports for Vitest's Node interop, and points `@tiptap/html` at its browser build, because its Node build needs happy-dom;
- sets `dangerouslyIgnoreUnhandledErrors` for 26 errors thrown after tests that pass.

580 of the 582 are in the list. One waits one `setTimeout` for a scroll that hasn't happened yet under Vitest. The other times a validator, and fails under either runner when the machine is loaded.

## What isn't measured

On a GitHub runner, only the production build compares the two tools. The pin's `ciSkip` says why, and the report prints the reason in place of a number.

- **Nx's dev server, and so the edits.** It peaks at 21 to 25 GB on a laptop, and a runner has 16. On a runner it took the machine down five minutes into its first start.
- **The specs.** Nx's Jest run over the list peaks near 30 GB over 116 processes on a laptop, and took the runner down during its first cold run. With no Nx number to compare, the plugin's side isn't run either.
- **A `.ts` edit**, for the reason above.

A result that was measured and isn't published is listed under [What isn't on this page](benchmarks#what-isnt-on-this-page), with the reason.
