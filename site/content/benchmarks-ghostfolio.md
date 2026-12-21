---
title: Benchmark setup, Ghostfolio
description: How the benchmark runs Ghostfolio: its commit, the Nx and plugin commands, the two-line patch, the stub API, the Jest specs and the result files.
---

# Ghostfolio: how the benchmark runs it

[Ghostfolio](https://github.com/ghostfolio/ghostfolio) is a wealth-management dashboard in an Nx monorepo: Material, Bootstrap's Sass, Chart.js, Ionic and 13 locales. The Angular client is `apps/client`, and it imports `libs/` through tsconfig paths. Its numbers are on [Benchmarks on real apps](benchmarks); this page is how they were taken. [How the real-app benchmarks are run](benchmarks-method) has what's common to all nine apps.

| | |
|---|---|
| Source | [ghostfolio/ghostfolio](https://github.com/ghostfolio/ghostfolio) at [`204f0d8`](https://github.com/ghostfolio/ghostfolio/commit/204f0d857ef258a2c090780bce8b69429a094f95) |
| Built with | Nx 23.3.3 over the Angular CLI |
| Its dev server | `nx run client:serve:development-en` |
| Its production build | `nx run client:build:production` |
| Components | 157 |
| The page measured | The landing page, with its heading and the header |
| Specs | Jest through Nx: 6 spec files, 183 tests |
| Backend | A stub for the API's `/api/v1/info` |
| Measured in | [49340171981](https://github.com/push-based/vite-plugin-ngp/actions/runs/49340171981) on an AMD EPYC 9V45, [48229825156](https://github.com/push-based/vite-plugin-ngp/actions/runs/48229825156) on an AMD EPYC 9V45 for the specs in `vmForks` |

## The files

Everything the bench knows about this app is in the repo's `bench/real`:

- [`ghostfolio.json`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/ghostfolio.json), the pin: the commit, the install, both tools' commands, the gates and the edited files, each with a note saying why
- [`ghostfolio.patch`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/ghostfolio.patch): every change to the app's sources, with its reasons in the header
- [`ghostfolio/vite.config.ngp.mjs`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/ghostfolio/vite.config.ngp.mjs): the plugin's setup
- [`ghostfolio/vitest.config.ngp.mjs`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/ghostfolio/vitest.config.ngp.mjs): the plugin's side of the specs
- [`ghostfolio/bench-specs.txt`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/ghostfolio/bench-specs.txt): the spec files both sides run, and why the rest are left out
- [`ghostfolio/api-stub.mjs`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/ghostfolio/api-stub.mjs): the stub backend
- [`ghostfolio/`](https://github.com/push-based/vite-plugin-ngp/tree/main/bench/real/ghostfolio): the rest of what's copied into the app

The measurements are in `bench/results`:

- [`ci-ghostfolio.json`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/results/ci-ghostfolio.json): every metric
- [`ci-ghostfolio.production-build.json`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/results/ci-ghostfolio.production-build.json): the production build again on 21 December 2026, both tools, which replaces the build in the file above
- [`vmforks-ghostfolio.json`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/results/vmforks-ghostfolio.json): the specs in Vitest's `vmForks` pool, kept out of the comparison

## Run it

From the repo's `bench/` folder, after `pnpm toolchain`, `pnpm build` and `pnpm install` there:

```bash
node real.mjs ghostfolio
```

```bash
NGP_TOOLCHAIN="$PWD/../toolchain/out" node run.mjs --apps ghostfolio --tools ngp,nx
```

[Run it yourself](benchmarks-method#run-it-yourself) has the options, and how to run it on GitHub's runners.

## What the plugin's setup needed

The app's [`vite.config.ngp.mjs`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/ghostfolio/vite.config.ngp.mjs) has:

- tsconfig `paths` as Vite aliases, so `libs/` resolves as it does under Nx.
- The 13 locales as the plugin's [`i18n` option](i18n).
- A proxy to the stub API.
- Decorator metadata off, and the service worker, written by Angular's `ngsw-config` generator after the build ([`bench-ngsw.mjs`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/shared/bench-ngsw.mjs)).

## What changed in the sources

The [patch](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/ghostfolio.patch) changes two files, and `nx serve` and `nx build` compile them too:

1. **`export type` on one re-export statement**, in `libs/common/src/lib/dtos/index.ts`. A per-file compiler can't tell a re-exported interface from a value, and Rolldown stops the build with "missing export".
2. **`$any()` on two expressions** in `page-tabs.component.html`. ngp's type-check blocks report TS2774 for `@if (tab.onClick)` there, and ngc's blocks for the same template don't.

## How its own tool runs

`nx run client:serve:development-en` and `nx run client:build:production`, with Nx's daemon off and `--skip-nx-cache`, so every start and build is its own process and no build is a cache hit.

**Nx is 23.3.3, not the 23.2.1 the commit has.** Nx 23.2.1 can't run Angular CLI 22.3.0: its adapter imports `@angular-devkit/architect/node/index.js`, and architect 0.2203.0 has an `exports` map without that path, so every `nx run` stops with `ERR_PACKAGE_PATH_NOT_EXPORTED`. The pin's `nxVersion` moves `nx` and the `@nx/*` packages; nothing else in the app moves.

## The stub backend

The client fetches `/api/v1/info` before it bootstraps, so without an API nothing renders under any tool. [`api-stub.mjs`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/ghostfolio/api-stub.mjs) answers it from a saved response of the public instance, answers `/api/v1/user` with 401 as the real API does for a visitor, and serves the client's assets. Both tools proxy `/api` and `/assets` to it, as the app's own `proxy.conf.json` does to the real API. The harness ignores the 401.

## What's rendered and edited

The template edit writes `apps/client/src/app/pages/landing/landing-page.html`.

The `.ts` edit changes a testimonial's text in `landing-page.component.ts`, a string the landing page renders from its component class. Ghostfolio is one of three apps with such a string.

## The specs

The client has no spec files at this commit, so [the list](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/ghostfolio/bench-specs.txt) is the six files in `libs/ui` and `libs/common`. Only one renders a component. It's a small suite, and what it measures is mostly each runner's start-up.

Under Nx they run as `nx run-many -t test`, through a wrapper that adds up the per-project Jest summaries. Under Vitest they're one project ([`vitest.config.ngp.mjs`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/ghostfolio/vitest.config.ngp.mjs)) with the [Jest shim](benchmarks-method#specs-arent-edited), and each spec gets the setup files its own `jest.config.ts` names. The config passes `polyfills: ['zone.js']` to the plugin, which then lowers async functions so `fakeAsync` keeps its zone after an `await`.

All 6 files pass on both sides.

## What isn't measured

Nothing is structurally missing: every metric has a series on both sides.

A result that was measured and isn't published is listed under [What isn't on this page](benchmarks#what-isnt-on-this-page), with the reason.
