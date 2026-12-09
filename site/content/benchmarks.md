---
title: Benchmarks on real apps
description: vite-plugin-ngp against each app's own build tool on nine open-source Angular apps, on GitHub's runners: dev server, edits, builds, specs and memory.
---

# Benchmarks on real apps

![Each app on GitHub's 4-core runners, December 2026: medians from the tables below. Each row has its own scale, and a shorter bar is better. The last column is how many times lower the plugin's median is than the app's own tool's.](charts/real-glance.svg)

On nine open-source Angular apps, on GitHub's 4-core runners, vite-plugin-ngp restarts the dev server 1.7 to 15 times faster than the app's own build tool on seven of them, and 9% slower on the eighth, OpenProject. Nx couldn't run its dev server on the ninth, Ever Gauzy, in a runner's 16 GB. A template edit reaches the page in 68 to 160 ms, in place, on the six apps where HMR works, where their tools take 1.0 to 10 seconds. A production build is faster on every app, from even on OpenProject to 7.3 times on Bitwarden, whose webpack build takes four minutes. Running a whole spec suite is the mixed part. On a runner's four cores Vitest with the plugin was faster than the app's own runner on three of the seven apps with specs and slower on three, and on Bitwarden Jest failed a test now and then; the losses come from how Vitest isolates each spec file, not from the plugin's compile.

This page is for you if you have a large Angular app and want to know what moving it to the plugin would change, and what it costs to get there. The [Performance page](performance) measures generated apps; these are real ones, with Material, NgRx, Tailwind, Nebular, Rust compiled to WebAssembly, seven different backends and up to 1,162 components. Every number here was measured on 8 and 9 December 2026 with the benchmark in the repo's `bench/` folder, on Angular 22.3.2 and the plugin as released in 0.4.7, on GitHub's Ubuntu runners in [one workflow run](https://github.com/push-based/vite-plugin-ngp/actions/runs/48178467485) and seven reruns of one app or one kind of metric each, listed under [The runners](benchmarks#the-runners). The last sections say what the apps needed, what changed since the page's last run, and where these numbers are weak.

## What was measured

Nine apps, each at one commit, each under the plugin and under the tool its developers build it with:

| App | Built with | Components | What's in it |
|---|---|---:|---|
| [Super Productivity](https://github.com/johannesjo/super-productivity) `65145cd` | Angular CLI, `@angular/build` | 252 | A to-do and time-tracking app: Material, NgRx, ngx-translate, Dexie, a plugin system, typia for runtime validation, a service worker. Karma specs |
| [Ghostfolio](https://github.com/ghostfolio/ghostfolio) `204f0d8` | Nx 23.3.3 over the Angular CLI | 157 | A wealth-management dashboard in an Nx monorepo: Material, Bootstrap's Sass, Chart.js, Ionic, 13 locales, `libs/` through tsconfig paths. Jest specs |
| [Kavita](https://github.com/Kareadita/Kavita) `1f54e77`, `UI/Web/` | Angular CLI, `@angular/build` | 312 | A reading server's UI in a .NET repo: zoneless, Transloco, ng-bootstrap. No specs in its UI |
| [paperless-ngx](https://github.com/paperless-ngx/paperless-ngx) `1d0211b`, `src-ui/` | Angular CLI, `@angular/build` | 119 | A document archive's UI in a Django repo: zoneless, ng-bootstrap, PDF.js, 37 locales. Jest specs under `ng test` |
| [Squidex](https://github.com/Squidex/squidex) `7b840cc`, `frontend/` | Angular CLI, `@angular/build` | 304 | A headless CMS's UI in an ASP.NET repo: zone.js, CodeMirror, an identity server in front. Specs on `ng test`'s Vitest |
| [OpenProject](https://github.com/opf/openproject) `3026e8d`, `frontend/` | Angular CLI on `@angular-builders/custom-esbuild` | 340 | A project-management app's frontend in a Rails monorepo: NgModules, custom elements placed by Rails pages, no router of its own. Specs on `ng test`'s Vitest, in a browser |
| [DSpace](https://github.com/DSpace/dspace-angular) `bc555df` | Angular CLI on `@angular-builders/custom-webpack` | 883 | A repository platform's UI: standalone components, zone.js, a theme system that subclasses components, server rendering in production. Karma specs |
| [Ever Gauzy](https://github.com/ever-co/ever-gauzy) `e261a55` | Nx 23.3.3 on `@angular-builders/custom-webpack` | 1,162 | A business-management platform in an Nx monorepo: NgModules, Nebular, 36 workspace libraries compiled from source, two UI plugins written in React. Jest specs |
| [Bitwarden web vault](https://github.com/bitwarden/clients) `9693c4b`, `apps/web/` | webpack with `@ngtools/webpack` | 720 | A password manager's web vault in an Nx monorepo: NgModules, Tailwind, Bitwarden's Rust SDK as WebAssembly, libraries from `libs/` through tsconfig paths. Jest specs |

Each app has every `@angular/*` package pinned to `22.3.2`, the release the plugin's ngp is built from, and the packages the Angular CLI releases (`@angular/cli`, `@angular/build`, `@angular-devkit/build-angular`) at `22.3.0`, the CLI's newest 22.3 release. Every other dependency stays where the app's lockfile had it, except where the CLI needs a matching release: Nx 23.3.3 on Ghostfolio and Ever Gauzy, whose commits have Nx releases that can't start Angular CLI 22.3. DSpace and Bitwarden were on older Angular at their commits; their patches carry what `ng update` and the CLI need on 22.3, and both tools build the patched sources. Each tool runs from the app's own `node_modules`, the way its `npm start` would.

The plugin's setup for each app is a `vite.config.ngp.mjs` written the way [Migrating from ng build](migrating-from-ng-build) says to, plus a root `index.html` with what the CLI injects. Everything else the app needed is a patch with a header saying why, and both tools compile the patched sources. [What the apps needed](benchmarks#what-the-apps-needed) sums them up. The configs, the patches and the setup script are in the repo's [bench/real](https://github.com/push-based/vite-plugin-ngp/tree/main/bench/real), and the bench's [README](https://github.com/push-based/vite-plugin-ngp/tree/main/bench#real-apps) has each app's notes in full.

Kavita, paperless-ngx, Squidex, OpenProject, DSpace, Ever Gauzy and Bitwarden show nothing without their backend, which is .NET, Django, ASP.NET, Rails, Java, NestJS and .NET. The harness runs a small stub in its place that answers what the measured page asks for, and both tools proxy to it the way the app's own dev setup proxies to the real backend. Ghostfolio needs its API's `/api/v1/info` before it bootstraps, and gets a stub too.

## How it was measured

The harness is the one behind the Performance page. For each app and tool, it measures:

| Metric | From | To |
|---|---|---|
| Dev server, cold start | spawning the dev server, with every cache the tool keeps deleted | the first contentful paint of the rendered app in headless Chrome |
| Dev server, restart | the same, keeping the caches the previous start wrote | the same |
| Template edit | writing an external template of the first page | the new element in the DOM, and whether the page reloaded to get it |
| `.ts` edit | changing a string in a component class of the first page, on the three apps that render one | the new text in the DOM |
| Production build | spawning the build, caches deleted | the process exiting, then a boot check and the bundle's size |
| Specs, cold | spawning the test runner over the spec files that pass under both runners, caches deleted | the process exiting |
| Specs, warm | the same, keeping the caches the previous run wrote | the same |
| Memory | every start, edit series, build and spec run | the peak resident memory of the tool's whole process tree, sampled every 100 ms; for a dev server also what it holds once the page has rendered and settled, and after the edits |

Memory is the sum of each process's resident set: the Vite, CLI or test-runner process plus what it spawned, which is esbuild, the type-checker, Sass's Dart VM, worker processes and, for a spec run in a browser, Chrome. Pages shared between processes count once per process, so the sum is an upper bound. It's what `top` would add up, and the number a machine runs out of. The headless Chrome that loads the dev server's page isn't in it.

No number counts unless the app worked. Each app has a gate: its first page rendered with what makes it that page (Super Productivity's Today view with its navigation, Ghostfolio's landing heading, Bitwarden's log-in form), and no console error, failed request or uncaught exception. An edit counts once the new content is in the DOM and still there 800 ms later. A build counts if it exits 0, boots from a static server without errors, and renders a lazy route after a router navigation where the app has one. A spec run counts if it exits 0 and its summary names passed tests and no failed ones.

Each start and build ran once to warm up, then 5 measured times; each edit twice to warm up, then 10 measured times, in one dev-server session; each spec series once to warm up, then 5 times. The tables show medians. A number marked ±N% varied by more than 5% from run to run, as median absolute deviation. Starts and builds ran in rounds, one tool after the other, so a drift in the machine lands on both.

### The specs

Each side runs the same spec files: the ones that pass under both runners, listed in the app's `bench-specs.txt` with every file left out and why. The app's own runner runs them the way its `npm test` does: Karma in Chrome for Super Productivity and DSpace, Jest on jsdom for Ghostfolio, paperless-ngx, Ever Gauzy and Bitwarden, and `ng test`'s unit-test builder for Squidex (Vitest on jsdom) and OpenProject (Vitest in Chrome). The plugin's side is Vitest 5 with the plugin in the same kind of environment: jsdom against jsdom, a real Chrome against Vitest's browser mode in the same Chrome. Specs written for Jest and Jasmine run under Vitest through two shims in the bench, not edited, so a spec file is the same file on both sides. [Testing](testing) is how you'd set the plugin up for specs yourself.

Against Jest, Vitest runs in its default pool, which builds a fresh jsdom for every spec file, as Jest does. In Vitest, building it was more than a third of paperless-ngx's run. Vitest's `vmForks` pool shares one jsdom across a worker's files instead, which is faster and isolates less than Jest; [Running the specs](benchmarks#running-the-specs) gives its numbers, and Bitwarden's specs don't pass in it. Squidex keeps the setting `ng test` gives Vitest, isolation off, on both sides.

Two of the comparisons are of one test runner fed two ways. Squidex's and OpenProject's `ng test` already run Vitest: Angular's unit-test builder bundles every spec with esbuild first and hands Vitest the bundles, where the plugin compiles each file as Vitest asks for it.

A suite of thousands of tests has a timing-sensitive test or a browser page that closes now and then, on either side. So a failed spec run is retried once, the result file keeps the failure, and a second failure in a row fails the series. One series needed a retry: the plugin's cold run of Super Productivity, whose browser page closed once.

### What the harness does that a developer wouldn't

- **Nx runs without its daemon, and with `--skip-nx-cache`,** so every start, build and spec run is its own process and nothing is a cache hit. It costs Nx about a second of project-graph work per start.
- **Every timed command runs without the `CI` variable** GitHub sets. The Angular CLI turns its persistent build cache off when it sees `CI=true`, which no developer's machine sets. The page's last run, on 2 December, didn't do this, and its CLI restarts were second cold starts; [What changed since 2 December](benchmarks#what-changed-since-2-december) has what that moved.
- **Ever Gauzy's Nx gets a 24 GB heap**, twice what its scripts give it, because at 12 GB a cold `nx serve` runs out of heap after compiling. At 24 GB it peaks at 21 to 25 GB on a laptop, which no GitHub runner has: on a runner it took the machine down five minutes into its first start, and so did Nx's Jest run over the app's specs, which peaks near 30 GB. So on the runners Nx doesn't start Ever Gauzy's dev server and doesn't run its full spec suite. The plugin's side of the full suite didn't run either, since it has nothing to compare with; the single spec file ran on both.

### The runners

`ubuntu-latest`: 4 cores and 16 GB, one app per runner, nothing else on it. GitHub assigns each job a machine:

| Result file | Run | CPU |
|---|---|---|
| Super Productivity | [48178467485](https://github.com/push-based/vite-plugin-ngp/actions/runs/48178467485) | AMD EPYC 9V45 |
| Super Productivity, specs | [48196070280](https://github.com/push-based/vite-plugin-ngp/actions/runs/48196070280) | Intel Xeon Platinum 8573C |
| Ghostfolio | [48178467485](https://github.com/push-based/vite-plugin-ngp/actions/runs/48178467485) | Intel Xeon 6975P-C |
| Kavita | [48178467485](https://github.com/push-based/vite-plugin-ngp/actions/runs/48178467485) | AMD EPYC 9V45 |
| paperless-ngx | [48178467485](https://github.com/push-based/vite-plugin-ngp/actions/runs/48178467485) | AMD EPYC 9V45 |
| Squidex | [48178467485](https://github.com/push-based/vite-plugin-ngp/actions/runs/48178467485) | AMD EPYC 7763 |
| OpenProject | [48178467485](https://github.com/push-based/vite-plugin-ngp/actions/runs/48178467485) | Intel Xeon Platinum 8370C |
| DSpace | [48178467485](https://github.com/push-based/vite-plugin-ngp/actions/runs/48178467485) | AMD EPYC 9V74 |
| Ever Gauzy | [48195800128](https://github.com/push-based/vite-plugin-ngp/actions/runs/48195800128) | AMD EPYC 7763 |
| Bitwarden | [48198245717](https://github.com/push-based/vite-plugin-ngp/actions/runs/48198245717) | AMD EPYC 9V74 |
| Bitwarden, specs cold | [48229480644](https://github.com/push-based/vite-plugin-ngp/actions/runs/48229480644) | Intel Xeon 6975P-C |
| Bitwarden, specs warm | [48229493096](https://github.com/push-based/vite-plugin-ngp/actions/runs/48229493096) | AMD EPYC 9V45 |
| paperless-ngx, `vmForks` | [48229812167](https://github.com/push-based/vite-plugin-ngp/actions/runs/48229812167) | AMD EPYC 7763 |
| Ghostfolio, `vmForks` | [48229825156](https://github.com/push-based/vite-plugin-ngp/actions/runs/48229825156) | AMD EPYC 9V45 |

Node 26.12.0 and Chrome 158 on all of them. The plugin ran on Vite 8.3.4 and Vitest 5.0.4.

## Starting the dev server

From starting the process to the first contentful paint of the rendered app, cold: every cache deleted first.

![Cold start, restart and production build on each app, on GitHub's runners: the plugin in violet, the app's own tool in gray. Medians of 5 runs.](charts/real-waits.svg)

| App | vite-plugin-ngp | the app's own tool |
|---|---:|---:|
| Super Productivity | 11.6 s | 17.5 s |
| Ghostfolio | 4.72 s | 15.8 s |
| Kavita | 6.15 s | 18.8 s |
| paperless-ngx | 4.95 s | 9.01 s |
| Squidex | 6.37 s | 22.4 s |
| OpenProject | 33.9 s | 28.9 s |
| DSpace | 16.6 s | 149.7 s |
| Ever Gauzy | 36.3 s | not run: needs more than 16 GB |
| Bitwarden | 9.58 s | 69.7 s |

A restart keeps the caches the previous start wrote, and is what you do every morning:

| App | vite-plugin-ngp | the app's own tool |
|---|---:|---:|
| Super Productivity | 9.59 s | 16.2 s |
| Ghostfolio | 2.92 s | 11.8 s |
| Kavita | 3.57 s | 16.7 s |
| paperless-ngx | 3.83 s | 7.62 s |
| Squidex | 4.33 s | 22.1 s |
| OpenProject | 31.4 s | 28.8 s |
| DSpace | 8.44 s | 124.0 s |
| Ever Gauzy | 32.7 s | not run: needs more than 16 GB |
| Bitwarden | 7.84 s | 45.0 s |

The plugin compiles only what the first page imports, and the CLIs compile the whole app before they serve anything. So the plugin gains most where the first page is a small part of a large app. DSpace is the extreme: webpack takes two and a half minutes to build all 883 components cold and two minutes with its cache, and the plugin paints the home page in 17 seconds cold and 8.4 restarted, 15 times faster. Squidex, Kavita and Ghostfolio restart 4 to 5 times faster, paperless-ngx twice as fast, Super Productivity 1.7 times. Super Productivity gains least among these: the plugin's start there carries Vite pre-bundling a long list of dependencies through Angular's linker and building typia's TypeScript program, and `ng serve` is a JIT build that compiles no templates at all, as the app configures it.

OpenProject is the one app where the plugin is slower, 34 seconds cold against `ng serve`'s 29 and 31 restarted against 29. Its frontend is an NgModule app loaded almost whole by every page: Rails pages place its custom elements anywhere, so nearly every component is in the first page's module graph, and the plugin compiles each one as the browser asks for it. The plugin's server answers its first request in half a second; the rest is the browser pulling the app's modules through it, each compiled on the way. Where an app has no lazy boundary, compiling on demand has nothing to skip. The gap is in when the page first paints, though, more than when it's done: `ng serve` paints almost six seconds before the page's content is in place, the plugin one second. Timed to the content, the two are even cold, 34.9 seconds against 34.6, and the plugin is 5% slower restarted, 32.4 against 30.9. Ever Gauzy is an NgModule app too, and the plugin paints its sign-in page in 36 seconds cold and 33 restarted, where Nx can't serve it at all within 16 GB.

## Editing

Writing a template of the first page, until the new element is in the DOM. Each edit adds a marker element; the harness waits until it's there and still there 800 ms later.

![Template and .ts edit to DOM on each app, on GitHub's runners: the plugin in violet, the app's own tool in gray, the fastest edit marked. Medians of 10 edits.](charts/real-edits.svg)

| App | vite-plugin-ngp | the app's own tool |
|---|---:|---:|
| Super Productivity | 135 ms ±16% (fastest 90 ms) | 2.12 s, reload |
| Ghostfolio | 108 ms (102 ms) | 991 ms |
| Kavita | 68 ms (65 ms) | 2.05 s, reload |
| paperless-ngx | 68 ms (66 ms) | 1.75 s |
| Squidex | 122 ms ±12% (79 ms) | 1.53 s |
| OpenProject | 160 ms ±23% (120 ms) | 3.36 s |
| DSpace | failed: a plugin bug, fixed since | 9.98 s, reload |
| Ever Gauzy | 4.36 s ±6%, reload | not run: needs more than 16 GB |
| Bitwarden | 3.92 s, reload | 7.85 s ±7%, reload |

On the six apps where its HMR works, the plugin's template edit lands in 68 to 160 ms, in place, keeping the page's state: one component's update is regenerated and nothing else. The CLIs take 1.0 to 3.4 seconds, and reload the page on Super Productivity and Kavita, losing whatever state it had. DSpace's webpack takes 10 seconds and reloads.

DSpace's edits failed under the plugin. The edited template belongs to two components, the home page and a theme's subclass of it, and the plugin sent each edit to only one of them, a different one from edit to edit. [Pull request #186](https://github.com/push-based/vite-plugin-ngp/pull/186) fixes it; with the fix, on a laptop, all 10 edits landed in place in 65 to 129 ms. The runner's numbers will be here once it's released.

Ever Gauzy and Bitwarden run with HMR off, because the plugin's HMR breaks on their NgModule scopes: the scope adds import cycles that fail at module evaluation ([Status](status)). With HMR off an edit reloads the page, which then compiles what it needs again: 4.4 seconds on Ever Gauzy, where Nx can't be measured, and 3.9 seconds on Bitwarden, where webpack's dev server reloads too and takes 7.9.

The `.ts` edit changes a string in a component class the first page renders. Every tool reloads the page for a class change. Three apps have such a string: Ghostfolio, where the plugin takes 361 ms against Nx's 1.28 s; paperless-ngx, 455 ms against 2.15 s; and OpenProject, 3.04 against 4.89 seconds, where the reload pulls the whole eager app again. On the others, every string the first page renders comes from translation files, the API or a template. DSpace's `.ts` edits ran in the same session as its failed template edits and failed with them.

## Production builds

From starting the build to the process exiting, with caches deleted first. Both sides do the whole job: compile, type-check, bundle, minify, and whatever else the app's build does, such as the service worker's manifest and every locale.

| App | vite-plugin-ngp | the app's own tool |
|---|---:|---:|
| Super Productivity | 17.8 s | 33.3 s ±6% |
| Ghostfolio | 13.1 s | 19.2 s |
| Kavita | 10.9 s | 20.5 s |
| paperless-ngx | 16.0 s | 18.4 s |
| Squidex | 15.5 s | 25.8 s |
| OpenProject | 49.9 s | 51.2 s |
| DSpace | 38.9 s | 167.1 s |
| Ever Gauzy | 102.7 s | 291.8 s |
| Bitwarden | 33.6 s | 245.0 s |

Both sides type-check: the plugin with TypeScript 7 in a child process, the CLIs with TypeScript 6 inside their compiler. The plugin's build is faster on every app. The gap is widest against webpack: 7.3 times on Bitwarden, 4.3 on DSpace, 2.8 on Ever Gauzy. Against the esbuild-based CLI it's 1.5 to 1.9 times on Super Productivity, Ghostfolio, Kavita and Squidex, and close on paperless-ngx, which writes 37 locales on both sides, and on OpenProject, where the plugin's build holds 7.7 GB against `ng build`'s 5.5.

## Running the specs

The spec files that pass under both runners, under the app's own runner and under Vitest with the plugin. Cold deletes every cache both runners keep; warm keeps them.

![The specs on each app with specs, on GitHub's runners: cold and warm, Vitest with the plugin in violet and the app's own runner in gray. Medians of 5 runs.](charts/real-specs.svg)

| App | Runner | Tests | Cold | Warm |
|---|---|---:|---:|---:|
| Super Productivity | Vitest, browser | 16,669 | 263.5 s | failed |
| | Karma | 16,669 | 160.4 s | 156.1 s |
| Ghostfolio | Vitest, jsdom | 183 | 6.84 s | 6.73 s |
| | Jest through Nx | 183 | 10.4 s | 5.23 s |
| paperless-ngx | Vitest, jsdom | 1,944 | 90.7 s | 87.9 s |
| | Jest through `ng test` | 1,944 | 59.0 s | 53.2 s |
| Squidex | Vitest, jsdom | 1,838 | 13.3 s | 12.2 s |
| | `ng test`: Vitest, jsdom | 1,789 | 25.9 s | 26.1 s |
| OpenProject | Vitest, browser | 5,754 | 123.2 s | 118.3 s |
| | `ng test`: Vitest, browser | 5,754 | 216.4 s | 217.7 s |
| DSpace | Vitest, browser | 5,566 | 195.0 s | 183.7 s |
| | Karma | 4,623 | 131.9 s | 56.1 s |
| Ever Gauzy | Vitest, jsdom | 5,188 | not run on a runner | not run on a runner |
| | Jest through Nx | 5,188 | needs more than 16 GB | needs more than 16 GB |
| Bitwarden | Vitest, jsdom | 15,953 | 656.9 s | 640.9 s |
| | Jest | 15,953 | failed | failed |

Running every spec file is mixed, and it depends on the machine more than anything else on this page. On the runners the plugin is faster on OpenProject and Squidex, about twice as fast cold and warm, where both sides are the same Vitest and the difference is the compile in front of it, and on Ghostfolio cold. It's slower on paperless-ngx, 91 seconds against Jest's 59, on Super Productivity cold, 264 against Karma's 160, and on DSpace, 195 against 132 cold and 184 against 56 warm. On Bitwarden, Jest failed one of its 15,953 tests in two of its six cold runs and again in its warm series, so by the page's rule it has no number. Its four cold runs that passed took 740 to 765 seconds, against the plugin's 657.

Two things drive the losses, and neither is the plugin's compile:

- **In browser mode, every spec file gets its own iframe,** which loads Angular and the test setup again. Karma runs every file in one page and loads them once. On the laptop, with Vitest held to four workers like a runner, Super Productivity took 50 seconds against Karma's 72, and Vitest used 274 CPU-seconds to do it. On four fast cores the parallel pages win; on a runner's four slower vCPUs the repeated work loses. Karma's warm runs on DSpace also reuse webpack's cache, 132 seconds down to 56, where Vitest's barely move, 195 to 184: no cache removes the per-file work.
- **On jsdom, Vitest's default pool builds a fresh jsdom for every spec file,** as Jest does, and in Vitest that's more than a third of paperless-ngx's run. On the laptop the plugin's side took 31.5 seconds against Jest's 16, and the plugin's transform was 7 to 8% of it.

Vitest's `vmForks` pool shares one jsdom across a worker's files, which Jest doesn't do, and it turns both Jest comparisons around. Measured in separate runs, paperless-ngx took 63 seconds cold and 58 warm against Jest's 106 and 95 in the same run, and Ghostfolio 2.2 and 2.0 against 8.9 and 3.4. Bitwarden's specs don't pass in it. Jest's own time moved with the runner's CPU, 59 seconds cold on paperless-ngx on the main run's AMD EPYC 9V45 and 106 on the `vmForks` run's older EPYC 7763, so compare two numbers from the same run, not across runs.

On a runner, Vitest's browser page closed partway through 4 of the 22 full runs of Super Productivity across two attempts, each time in a different spec file; in the laptop's runs it didn't. The cold series passed with one retry; the warm one failed twice in a row, so it has no number. Vitest counts more tests than Karma on DSpace, 5,566 against 4,623, because some of its spec files import others, and Vitest runs an imported file's tests again where Karma's single bundle runs them once. On Squidex the counts differ by about 50 from run to run on both sides for the same reason.

## Bundle size

All the JavaScript a build writes for one locale, and the initial part: what `index.html` loads plus everything it imports statically, before any lazy route. Gzip at level 9, per file.

![JavaScript a production build writes for each app, gzipped, on GitHub's runners: all of it, and the initial part, the plugin in violet and the app's own tool in gray.](charts/real-bundle.svg)

| App | Toolchain | All JS | gzip | Initial JS | gzip | CSS |
|---|---|---:|---:|---:|---:|---:|
| Super Productivity | vite-plugin-ngp | 8,518 kB | 2,335 kB | 4,587 kB | 1,261 kB | 530 kB |
| Super Productivity | the app's own tool | 9,240 kB | 2,474 kB | 5,082 kB | 1,319 kB | 502 kB |
| Ghostfolio | vite-plugin-ngp | 4,710 kB | 1,267 kB | 3,166 kB | 805 kB | 119 kB |
| Ghostfolio | the app's own tool | 4,193 kB | 1,193 kB | 2,418 kB | 661 kB | 124 kB |
| Kavita | vite-plugin-ngp | 19,452 kB | 4,531 kB | 1,875 kB | 522 kB | 492 kB |
| Kavita | the app's own tool | 19,448 kB | 4,512 kB | 1,905 kB | 503 kB | 484 kB |
| paperless-ngx | vite-plugin-ngp | 5,413 kB | 1,505 kB | 3,125 kB | 834 kB | 270 kB |
| paperless-ngx | the app's own tool | 5,454 kB | 1,517 kB | 3,166 kB | 846 kB | 274 kB |
| Squidex | vite-plugin-ngp | 17,904 kB | 4,627 kB | 2,077 kB | 546 kB | 808 kB |
| Squidex | the app's own tool | 17,993 kB | 4,668 kB | 2,094 kB | 559 kB | 816 kB |
| OpenProject | vite-plugin-ngp | 17,525 kB | 4,797 kB | 6,958 kB | 1,608 kB | 2,122 kB |
| OpenProject | the app's own tool | 18,478 kB | 5,262 kB | 6,786 kB | 1,626 kB | 2,174 kB |
| DSpace | vite-plugin-ngp | 6,374 kB | 2,065 kB | 2,600 kB | 731 kB | 825 kB |
| DSpace | the app's own tool | 6,501 kB | 1,980 kB | 2,685 kB | 753 kB | 1,193 kB |
| Ever Gauzy | vite-plugin-ngp | 28,696 kB | 7,075 kB | 3,906 kB | 971 kB | 2,860 kB |
| Ever Gauzy | the app's own tool | 30,205 kB | 7,057 kB | 4,783 kB | 1,153 kB | 2,832 kB |
| Bitwarden | vite-plugin-ngp | 29,477 kB | 8,080 kB | 8,256 kB | 2,540 kB | 301 kB |
| Bitwarden | the app's own tool | 28,833 kB | 7,901 kB | 9,076 kB | 2,639 kB | 280 kB |

Gzipped, the two builds are within 5% of each other on six apps, and the plugin's is 6 to 9% smaller on Super Productivity and OpenProject. Its initial JavaScript is within 4% of the other tool's or smaller everywhere but Ghostfolio, and 16% smaller on Ever Gauzy. DSpace's CSS is 31% smaller under the plugin, 825 against 1,193 kB, which wasn't looked into. Ghostfolio is the exception: its build is 6% larger gzipped, and its initial JavaScript 22% larger. That wasn't investigated either.

## Memory

The resident memory of each tool's processes, summed over its process tree.

![Memory on GitHub's runners: what each tool's dev server held after a restart and after the edits, and a build's peak. Medians of 5 runs.](charts/real-memory.svg)

What the dev server held once the page had rendered after a restart, its peak during the edit series, and a production build's peak:

| App | Dev server, restarted | | During the edits, peak | | Build, peak | |
|---|---:|---:|---:|---:|---:|---:|
| | **plugin** | **own tool** | **plugin** | **own tool** | **plugin** | **own tool** |
| Super Productivity | 1.90 GB | 3.17 GB | 2.32 GB | 3.28 GB | 4.15 GB | 4.10 GB |
| Ghostfolio | 0.91 GB | 2.23 GB | 1.22 GB | 3.38 GB | 2.48 GB | 2.84 GB |
| Kavita | 1.07 GB | 2.51 GB | 1.74 GB | 3.09 GB | 2.90 GB | 3.22 GB |
| paperless-ngx | 0.89 GB | 1.75 GB | 1.02 GB | 2.27 GB | 2.84 GB | 2.62 GB |
| Squidex | 0.79 GB | 2.48 GB | 1.12 GB | 3.18 GB | 3.45 GB | 2.44 GB |
| OpenProject | 4.13 GB | 3.77 GB | 5.84 GB | 5.95 GB | 7.71 GB | 5.54 GB |
| DSpace | 1.36 GB | 3.78 GB | failed | 5.36 GB | 3.41 GB | 4.51 GB |
| Ever Gauzy | 3.02 GB | not run | 3.87 GB | not run | 10.3 GB | 8.48 GB |
| Bitwarden | 2.04 GB | 3.82 GB | 3.33 GB | 5.79 GB | 6.86 GB | 9.54 GB |

While you work, the plugin's dev server holds a third to three fifths of what the app's own tool holds on seven of the apps, because it has compiled only what you've opened. OpenProject is the exception again: its first page holds nearly the whole app, and the plugin's server holds a little more than `ng serve`'s after a restart, 4.1 against 3.8 GB. A cold start peaks higher than a restart for both tools; the result files have those peaks too.

Builds are where the plugin can hold more. It peaks higher than the app's own tool on four apps: Ever Gauzy at 10.3 GB against 8.5, OpenProject at 7.7 against 5.5, Squidex at 3.5 against 2.4, paperless-ngx slightly. The plugin's build runs the type-check in a child process next to Rolldown, and on an NgModule app ngp holds each component's whole compilation scope while it compiles it. The largest app tried, ThingsBoard, with 1,400 components in NgModules that share a module of about 500 declarations, ran out of memory under 0.4.7 and isn't on this page; [pull request #187](https://github.com/push-based/vite-plugin-ngp/pull/187) keeps ngp's memory flat on such apps.

Spec runs, cold, peaked at 1.7 to 7.7 GB on both sides, and neither side was lower on every app: the plugin's Vitest held 1.7 GB less than `ng test` on OpenProject and 0.8 GB more than Karma on Super Productivity. Bitwarden's Jest peaked at 12.8 to 13.5 GB in the cold runs that passed, close to a runner's 16, against Vitest's 3.5 GB.

## What changed since 2 December

The page's previous run, on 2 December 2026, measured two of these apps, Super Productivity and Ghostfolio, on the runners and on a laptop. Its CLI restarts were wrong: GitHub sets `CI=true`, the Angular CLI turns its persistent build cache off when it sees that, and the harness passed the variable on. Every CLI restart on the runners was a second cold start, which is why `ng serve`'s restart of Super Productivity, 27.2 seconds, was no faster than its cold start. The laptop's numbers weren't affected, since it doesn't set the variable.

With the cache on, the CLIs' restarts are up to 25% faster than their cold starts, and on Squidex and OpenProject about the same. Ghostfolio's Nx restart is 11.8 seconds where the last run had 21, and the plugin's restart is 4 times faster where the last run said 5. Super Productivity's `ng serve` restarts in 16.2 seconds against the plugin's 9.6, where the last run had 27 against 15. Part of that move is the runners: these jobs landed on other CPUs, and both tools' times moved. Within one run, the plugin's restart is 25% of Nx's on Ghostfolio and 59% of `ng serve`'s on Super Productivity, where the last run had 21% and 56%.

## What it adds up to

If your app is a large Angular app on webpack, like DSpace, Ever Gauzy or Bitwarden, the plugin changes everything you wait on: a dev server ready in seconds instead of minutes, builds 3 to 7 times faster, and a dev server that fits in a laptop's memory where Nx needs more than 16 GB. If it's on the esbuild-based CLI with lazy routes, like Ghostfolio, Kavita and Squidex, a restart is 4 to 5 times faster, edits take a tenth of a second instead of one to two, and builds are a third to half faster. If its first page loads nearly the whole app, like OpenProject, the dev server gains nothing, and edits are still 20 times faster.

Specs are the mixed part. On a runner's four cores a whole suite under Vitest with the plugin was faster on OpenProject, Squidex and Ghostfolio and slower on paperless-ngx, Super Productivity and DSpace, because Vitest isolates every spec file, with an iframe or a fresh jsdom each, and Karma's single page doesn't. If your specs survive a shared window, Vitest's `vmForks` pool turns the jsdom comparisons around, and on four fast laptop cores Super Productivity's browser-mode suite came out ahead. Vitest's browser mode also closed its page on a runner now and then.

## What the apps needed

Getting each app to run under the plugin took a day or two, and most of it wasn't about ngp. It was about moving a whole-program toolchain's assumptions to a per-file one. Every item below is in the app's `vite.config.ngp.mjs` or in a patch with a header saying why. [What your sources may need](migrating-from-ng-build#what-your-sources-may-need) has the per-file rules.

**Type-only re-exports.** Re-exports of interfaces alongside values (`export { A, B } from`) compile to runtime re-exports of nothing under a per-file compiler, which can't tell an interface from a value in another file. `export type` fixes them: 7 statements in Super Productivity, 1 in Ghostfolio, more in the larger apps.

**What the CLI does after compiling.** The service worker and its manifest, which the CLI writes after the build, come from Angular's own `ngsw-config` generator run over Vite's output. typia's compile-time transformer, which Super Productivity's CLI runs through `ts-patch`, is a Vite plugin in the bench. Bitwarden's PostCSS and Tailwind setup carries over as Vite's.

**Stricter checks.** The plugin type-checks with TypeScript 7, which removed `baseUrl` and always has `esModuleInterop` on, so `import * as moment` can't be called (65 files in Ever Gauzy). ngp's type-check blocks also report a few errors ngc's don't, such as TS2341 on `private` members a template reads; [pull request #190](https://github.com/push-based/vite-plugin-ngp/pull/190) drops the ones Angular's compiler drops.

**Plugin bugs.** Some setups work around bugs in the plugin, and say so: a pipe class with a type parameter (Kavita), inputs with a `transform` (Ever Gauzy, OpenProject, Bitwarden), NgModule scopes that add import cycles in the dev server (OpenProject, and HMR off on Ever Gauzy and Bitwarden), a nested copy of `@angular/router` (Ever Gauzy), and a library whose declarations ngp can't read (OpenProject). The bench's [README](https://github.com/push-based/vite-plugin-ngp/tree/main/bench#real-apps) lists each with where it's worked around.

**Smaller things.** tsconfig `paths` become Vite aliases. Packages a CLI build never resolves, because no code path imports them, get a stub for Vite's pre-bundling. A few component stylesheets use Sass features Angular's compiler handles and Vite's Sass call needs told about.

## Where these numbers are weak

- **One run each.** Each number is the median of five samples from one job on one runner. Nobody ran the workflow a second time to see how far the medians move.
- **The runner's CPU varies.** GitHub assigns each job a machine, and the jobs here landed on six CPU models. Compare the two tools within a row, not one app's row with another's, and not a number here with one from another run.
- **Four cores.** A developer's laptop has more, and the full spec runs came out differently on 16 cores. The dev-server and build comparisons held up on a laptop in the page's earlier runs; the spec comparison hasn't been run on a quiet laptop.
- **Ever Gauzy has no Nx dev-server or full spec numbers**, because Nx doesn't fit in a runner's memory. What the plugin's dev server does there is measured; what it's compared to isn't.
- **DSpace has no edit numbers for the plugin**, because of a bug fixed in [#186](https://github.com/push-based/vite-plugin-ngp/pull/186) but not released. ThingsBoard, the largest app tried, isn't here at all, because it needs [#187](https://github.com/push-based/vite-plugin-ngp/pull/187), [#189](https://github.com/push-based/vite-plugin-ngp/pull/189) and [#190](https://github.com/push-based/vite-plugin-ngp/pull/190).
- **Stubs stand in for seven backends.** They answer what the measured page asks for, quickly. A real backend's latency would add the same time to both tools' first paint.
- **Memory is an upper bound.** Resident set sizes summed over processes count shared pages more than once, and a 100 ms sample can miss a shorter peak.
- **`ng serve` on Super Productivity is a JIT build**, because its development configuration says `aot: false`. That's what its developers run, so that's what was measured, but it makes the CLI's dev server do less compile work than the plugin, which is always AOT.
- **One commit each**, from October to December 2026, on an Angular newer than some of the apps had. The apps move fast; the pins don't.

## Run it yourself

From the repo, after `pnpm toolchain` and `pnpm build`:

```bash
cd bench && pnpm install
```

```bash
node real.mjs ghostfolio
```

```bash
NGP_TOOLCHAIN="$PWD/../toolchain/out" node run.mjs --apps ghostfolio --tools ngp,cli,nx
```

```bash
node report.mjs results/*.json
```

Or on GitHub's runners: the `bench-real` workflow runs every app on its own runner and merges the results into a report in the run's summary.
