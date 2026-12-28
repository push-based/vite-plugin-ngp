---
title: Benchmark setup, Squidex
description: How the benchmark runs Squidex's frontend: its commit, the ng serve and plugin commands, the stub backend, the ng test specs and the result file.
---

# Squidex: how the benchmark runs it

[Squidex](https://github.com/Squidex/squidex) is a headless CMS, and its frontend is an Angular app in `frontend/` of an ASP.NET repo: zone.js, CodeMirror, and an identity server in front. The plugin needed no source change to run it. Its specs already run on Vitest, so its spec comparison is one test runner fed two ways. Its numbers are on [Benchmarks on real apps](benchmarks); this page is how they were taken. [How the real-app benchmarks are run](benchmarks-method) has what's common to all nine apps.

| | |
|---|---|
| Source | [Squidex/squidex](https://github.com/Squidex/squidex) at [`7b840cc`](https://github.com/Squidex/squidex/commit/7b840ccedcd0b68a0449fede362fe4230622a937), in `frontend/` |
| Built with | Angular CLI, `@angular/build` |
| Its dev server | `ng serve` |
| Its production build | `ng build` |
| Components | 304 |
| The page measured | The apps page of a signed-in user with one app |
| Specs | `ng test`'s unit-test builder, Vitest on jsdom: all 156 spec files |
| Backend | A stub for the ASP.NET backend, including what it injects into `index.html` |
| Measured in | [49340171981](https://github.com/push-based/vite-plugin-ngp/actions/runs/49340171981) on an AMD EPYC 7763 |

## The files

Everything the bench knows about this app is in the repo's `bench/real`:

- [`squidex.json`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/squidex.json), the pin: the commit, the install, both tools' commands, the gates and the edited files, each with a note saying why
- [`squidex.patch`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/squidex.patch): every change to the app's sources, with its reasons in the header
- [`squidex/vite.config.ngp.mjs`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/squidex/vite.config.ngp.mjs): the plugin's setup
- [`squidex/vitest.config.ngp.mjs`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/squidex/vitest.config.ngp.mjs): the plugin's side of the specs
- [`squidex/bench-specs.txt`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/squidex/bench-specs.txt): the spec files both sides run, and why the rest are left out
- [`squidex/api-stub.mjs`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/squidex/api-stub.mjs): the stub backend
- [`squidex/`](https://github.com/push-based/vite-plugin-ngp/tree/main/bench/real/squidex): the rest of what's copied into the app

The measurements are in `bench/results`:

- [`ci-squidex.json`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/results/ci-squidex.json): every metric
- [`ci-squidex.production-build.json`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/results/ci-squidex.production-build.json): the production build again on 21 December 2026, both tools, which replaces the build in the file above

## Run it

From the repo's `bench/` folder, after `pnpm toolchain`, `pnpm build` and `pnpm install` there:

```bash
node real.mjs squidex
```

```bash
NGP_TOOLCHAIN="$PWD/../toolchain/out" node run.mjs --apps squidex --tools ngp,cli
```

[Run it yourself](benchmarks-method#run-it-yourself) has the options, and how to run it on GitHub's runners.

## What the plugin's setup needed

The app's [`vite.config.ngp.mjs`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/squidex/vite.config.ngp.mjs) is a plain setup with a proxy to the stub. Nothing in the app's sources changed for the plugin.

## What changed in the sources

The [patch](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/squidex.patch) makes one change, and it serves only the bench.

`src/index.html` loads `./bench/backend.js`. In a real setup the backend serves `index.html` and injects the English UI texts and the UI options into it. Without the backend nothing does, and a production build, which reads its texts from `window.texts`, throws in its first translated template. The stub serves `backend.js` with what the backend would inject.

## How its own tool runs

`ng serve` is `npm start`, with `--ssl false` and a proxy config that sends the backend's paths to the stub. The app's own setup works the other way round: the backend sits in front and proxies to the dev server. `ng build` is `npm run build`, as the Dockerfile runs it.

## The stub backend

[`api-stub.mjs`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/squidex/api-stub.mjs) serves what the backend injects into `index.html`, the backend's static files, and the API calls the apps page and the dashboard make: one app, no teams, empty news and history, and usage figures for the charts. Its script also leaves a signed-in user in `localStorage`, as signing in would, so the app opens the apps page instead of the login page.

## What's rendered and edited

The template edit writes `src/app/features/apps/pages/apps-page.component.html`.

There's no `.ts` edit. Every string the apps page renders comes from the backend's texts, the API or a template.

The build's boot check opens the app's dashboard through the app card's link. Both the apps page and the dashboard are lazy routes.

## The specs

The app's side is `ng test --watch=false`: `@angular/build`'s unit-test builder bundles each spec with esbuild and runs Vitest 4.0.18 on jsdom.

The plugin's side ([`vitest.config.ngp.mjs`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/squidex/vitest.config.ngp.mjs)) runs Vitest 5.0.4 from the bench's `node_modules`, because Squidex's Vitest 4 runs on Vite 7 and the plugin needs Vite 8. jsdom is the one that Vitest brings, 30.1.2 against the app's 28.0.0. Everything else matches what the builder hands Vitest: jsdom, globals on, isolation off, and its zone.js polyfills and TestBed init, written out in [`bench-test-init.ngp.ts`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/squidex/bench-test-init.ngp.ts) ahead of the app's own setup file.

Every file passes under both, so [the list](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/squidex/bench-specs.txt) has all 156.

The two sides count different numbers of tests. 25 specs import a helper from another spec file, which brings that file's tests along. The builder bundles every spec on its own, so those tests run again in each importer. Vitest with isolation off evaluates the imported spec once per worker.

## What isn't measured

- **A `.ts` edit**, for the reason above.

A result that was measured and isn't published is listed under [What isn't on this page](benchmarks#what-isnt-on-this-page), with the reason.
