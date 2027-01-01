---
title: How the real-app benchmarks are run
description: How the benchmark sets up each real app, what it times, when a number counts, which machines ran it, and how to run one app yourself.
---

# How the real-app benchmarks are run

This page is for you if you read a number on [Benchmarks on real apps](benchmarks) and want to know what produced it, or want to run one of the apps yourself. The results are on that page. Each app has a page of its own with its commit, its files and what it needed, listed under [The apps](benchmarks-method#the-apps).

No app is a fork or a branch. Each one is its upstream repo at one commit, plus three things from this repo's [bench/real](https://github.com/push-based/vite-plugin-ngp/tree/main/bench/real):

| File | What it is |
|---|---|
| `<app>.json`, the pin | The repo and commit, the install command, how the app's own tool serves and builds it, how the harness tells the page rendered, and which files an edit touches. A `*Notes` field beside each choice says why |
| `<app>.patch` | Every change to the app's sources, with a header that numbers each change and gives its reason |
| `<app>/` | The files the bench adds to the app: `vite.config.ngp.mjs`, the Vitest config, the stub backend, the list of spec files |

One script puts them together, the same way on a laptop and on GitHub's runners.

## The steps

For each app, in order:

1. **Set the app up.** [`real.mjs`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real.mjs) clones it at its commit, moves it to the Angular release the plugin's ngp is built from, runs the app's own install, applies the patch and copies the plugin's setup in. [Setting an app up](benchmarks-method#setting-an-app-up), and [What the apps needed](benchmarks-method#what-the-apps-needed) for what that took
2. **Start a stub backend**, for the apps that show nothing without their API. [The stub backends](benchmarks-method#the-stub-backends)
3. **Run both tools over the same sources**: the plugin, and the tool the app's developers build it with. [The two tools](benchmarks-method#the-two-tools)
4. **Time what a developer waits for**, and record the memory each tool held. [What's timed](benchmarks-method#whats-timed)
5. **Check the app worked** before a sample counts. [When a number counts](benchmarks-method#when-a-number-counts)
6. **Write a result file**, which the tables and figures are drawn from. [The result files](benchmarks-method#the-result-files)

## The apps

Each page has the app's commit, the commands both tools run, links to its pin, patch, configs and result files, and what the plugin's setup needed.

| App | Its own tool | Components | Specs |
|---|---|---:|---|
| [Super Productivity](benchmarks-super-productivity) | Angular CLI, `@angular/build` | 252 | Karma, in Chrome |
| [Ghostfolio](benchmarks-ghostfolio) | Nx over the Angular CLI | 157 | Jest through Nx |
| [Kavita](benchmarks-kavita) | Angular CLI, `@angular/build` | 312 | none in its UI |
| [paperless-ngx](benchmarks-paperless-ngx) | Angular CLI, `@angular/build` | 119 | Jest under `ng test` |
| [Squidex](benchmarks-squidex) | Angular CLI, `@angular/build` | 304 | `ng test`: Vitest on jsdom |
| [OpenProject](benchmarks-openproject) | Angular CLI on `custom-esbuild` | 340 | `ng test`: Vitest in Chrome |
| [DSpace](benchmarks-dspace) | Angular CLI on `custom-webpack` | 883 | Karma, in Chrome |
| [Ever Gauzy](benchmarks-ever-gauzy) | Nx on `custom-webpack` | 1,162 | Jest through Nx |
| [Bitwarden web vault](benchmarks-bitwarden) | webpack with `@ngtools/webpack` | 720 | Jest |

## Setting an app up

`node real.mjs <name>` does five things:

1. Clones the app at the pin's commit.
2. Pins every `@angular/*` package to `22.3.2`, the release the plugin's ngp is built from, and the packages the Angular CLI releases (`@angular/cli`, `@angular/build`, `@angular/pwa`, `@angular/ssr`, `@angular-devkit/build-angular`) to `22.3.0`, the CLI's newest 22.3 release.
3. Runs the app's own install.
4. Applies the patch.
5. Writes a root `index.html` from the app's own, with the stylesheet links and entry script its CLI injects, and copies `vite.config.ngp.mjs` and its helpers in.

Every other dependency stays where the app's lockfile had it, except where the CLI needs a matching release. Ghostfolio and Ever Gauzy move to Nx 23.3.3, because the Nx releases at their commits can't start Angular CLI 22.3. DSpace and Bitwarden were on older Angular at their commits; their patches carry what `ng update` and the CLI need on 22.3.

The plugin's setup is a `vite.config.ngp.mjs` written the way [Migrating from ng build](migrating-from-ng-build) says to, with one addition: it checks types with [tsrs](type-checking#checking-with-tsrs) in place of the default `tsgo`. Bitwarden's keeps `tsgo`, because tsrs reports a type error on its sources that stops the build. Everything else an app needed is in its patch, and **both tools compile the patched sources**. So a change made for the plugin, such as `export type` on a re-export, is also in what `ng build` builds.

Where the plugin has no option for something the app's CLI does, the bench adds it next to the plugin in the app's Vite config, as a Vite user would: typia's compile-time transform on Super Productivity, Angular's `ngsw-config` after the build for a service worker. Those cost the plugin time the CLI also spends, and they're in its numbers.

## What the apps needed

Getting each app to run under the plugin took a day or two, and most of it wasn't about ngp. It was about moving a whole-program toolchain's assumptions to a per-file one. Every item below is in the app's `vite.config.ngp.mjs` or in a patch with a header saying why, and each app's page lists its own. [What your sources may need](migrating-from-ng-build#what-your-sources-may-need) has the per-file rules.

**Type-only re-exports.** Re-exports of interfaces alongside values (`export { A, B } from`) compile to runtime re-exports of nothing under a per-file compiler, which can't tell an interface from a value in another file. `export type` fixes them: 7 statements in Super Productivity, 1 in Ghostfolio, more in the larger apps.

**What the CLI does after compiling.** The service worker and its manifest, which the CLI writes after the build, come from Angular's own `ngsw-config` generator run over Vite's output. typia's compile-time transformer, which Super Productivity's CLI runs through `ts-patch`, is a Vite plugin in the bench. Bitwarden's PostCSS and Tailwind setup carries over as Vite's.

**Stricter checks.** The plugin type-checks with TypeScript 7, which removed `baseUrl` and always has `esModuleInterop` on, so `import * as moment` can't be called (65 files in Ever Gauzy). ngp's type-check blocks also report a few errors ngc's don't, such as TS2341 on `private` members a template reads; [pull request #190](https://github.com/push-based/vite-plugin-ngp/pull/190) drops the ones Angular's compiler drops.

**Plugin bugs.** Some setups work around bugs in the plugin, and say so: a pipe class with a type parameter (Kavita), inputs with a `transform` (Ever Gauzy, OpenProject, Bitwarden), NgModule scopes that add import cycles in the dev server (OpenProject, and HMR off on Ever Gauzy and Bitwarden), a nested copy of `@angular/router` (Ever Gauzy), and a library whose declarations ngp can't read (OpenProject). Each app's page says where its own are worked around.

**Smaller things.** tsconfig `paths` become Vite aliases. Packages a CLI build never resolves, because no code path imports them, get a stub for Vite's pre-bundling. A few component stylesheets use Sass features Angular's compiler handles and Vite's Sass call needs told about. The plugin's side compiles Sass with [`sass-embedded`](styles#which-sass), which `@angular/build` installs next to `sass`. With `sass` alone it's slower.

## The stub backends

Seven apps show nothing without their backend: Kavita (.NET), paperless-ngx (Django), Squidex (ASP.NET), OpenProject (Rails), DSpace (Java), Ever Gauzy (NestJS) and Bitwarden (.NET). Ghostfolio needs its API's `/api/v1/info` before it bootstraps.

Each app's `api-stub.mjs` stands in. It answers what the measured pages ask for, from a saved response where the app has a public instance, and logs and 404s anything else. Both tools reach it the way the app's own dev setup reaches the real backend: through the dev server's proxy, or directly where the app calls its API directly.

A real backend's latency would add the same time to both tools' first paint.

## The two tools

Each app runs under the plugin and under the one tool its developers build it with: the Angular CLI, Nx, or webpack. Analog and `@oxc-angular/vite` aren't set up on the real apps; the [generated apps](performance) compare those.

Each tool runs from the app's own `node_modules`, with the command the app's `npm start` and build scripts run. The pin's `cli.dev` and `cli.build` have the exact arguments, with notes on anything the bench changes, such as a proxy config that points at the stub.

The CLIs run as the apps configure them. Super Productivity's `ng serve` is a JIT build, because its development configuration says `aot: false`. Kavita's `ng serve` reloads on a template edit, because its build options hash the output.

Three things differ from what a developer would run:

- **Nx runs without its daemon, and with `--skip-nx-cache`,** so every start, build and spec run is its own process and nothing is a cache hit. It costs Nx about a second of project-graph work per start.
- **Every timed command runs without the `CI` variable** GitHub sets. The Angular CLI turns its persistent build cache off when it sees `CI=true`, which no developer's machine sets. The run of 2 December didn't do this, and its CLI restarts were second cold starts; [What changed since 2 December](benchmarks-method#what-changed-since-2-december) has what that moved.
- **Ever Gauzy's Nx gets a 24 GB heap**, twice what its scripts give it, because at 12 GB a cold `nx serve` runs out of heap after compiling. [Ever Gauzy's page](benchmarks-ever-gauzy#what-isnt-measured) has what that means on a 16 GB runner.

## What's timed

| Metric | From | To |
|---|---|---|
| Dev server, cold start | spawning the dev server, with every cache the tool keeps deleted | the first contentful paint of the rendered app in headless Chrome |
| Dev server, restart | the same, keeping the caches the previous start wrote, which stayed up for 15 seconds after its page had settled | the same |
| Template edit | writing an external template of the first page | the new element in the DOM, and whether the page reloaded to get it |
| `.ts` edit | changing a string in a component class of the first page, on the three apps that render one | the new text in the DOM |
| Type error | writing a type error into a template of the first page | the dev server's terminal naming it |
| Production build | spawning the build, caches deleted | the process exiting, then a boot check and the bundle's size |
| Specs, cold | spawning the test runner over the spec files that pass under both runners, caches deleted | the process exiting |
| Specs, warm | the same, keeping the caches the previous run wrote | the same |
| Memory | every start, edit series, build and spec run | the peak resident memory of the tool's whole process tree, sampled every 100 ms; for a dev server also what it holds once the page has rendered and settled, and after the edits |

Cold means the tool's own caches are gone. The pin lists them for each side under `caches`.

Memory is the sum of each process's resident set: the Vite, CLI or test-runner process plus what it spawned, which is esbuild, the type-checker, Sass's Dart VM, worker processes and, for a spec run in a browser, Chrome. Pages shared between processes count once per process, so the sum is an upper bound. It's what `top` would add up, and the number a machine runs out of. The headless Chrome that loads the dev server's page isn't in it.

Bundle size is all the JavaScript a build writes for one locale, and the initial part: what `index.html` loads plus everything it imports statically. Gzip at level 9, per file.

## When a number counts

No number counts unless the app worked. A sample that fails a check isn't timed, and the report marks the tool as failed for that metric.

- **The page rendered.** Each app has a gate, a function in its pin: its first page rendered with what makes it that page, such as Super Productivity's Today view with its navigation, Ghostfolio's landing heading, or Bitwarden's log-in form.
- **Nothing went wrong on the way.** No console error, failed request or uncaught exception. A pin lists the few requests that fail under the real backend too, such as Ghostfolio's 401 for a visitor.
- **The edit arrived and stuck.** The new content is in the DOM, and still there 800 ms later.
- **The build boots.** It exits 0, boots from a static server without errors, and renders a lazy route after a router navigation where the app has one.
- **The specs passed.** A spec run exits 0 and its summary names passed tests and no failed ones.
- **The app is unchanged.** A SHA-256 over the app's sources before and after its run.

If Vite's dependency optimizer reloads the page once on a cold start, because its first scan missed a dependency, the harness times the document that stays.

## How many samples

Each start and build ran once to warm up, then 5 measured times. Each edit ran twice to warm up, then 10 measured times, in one dev-server session. Each spec series ran once to warm up, then 5 times.

The tables show medians. A number marked ±N% varied by more than 5% from run to run, as median absolute deviation. Starts and builds ran in rounds, one tool after the other, so a drift in the machine lands on both.

## The specs

Each side runs the same spec files: the ones that pass under both runners, listed in the app's `bench-specs.txt`. The list's header says how it was made and why each excluded file is out. For the two Karma apps, [`spec-list.mjs`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/spec-list.mjs) made it: every spec file ran once on each side, the files that passed on both were kept, then the list ran again on both sides and anything that failed was dropped.

The app's own runner runs them the way its `npm test` does. The plugin's side is Vitest 5 with the plugin in the same kind of environment: jsdom against jsdom, a real Chrome against Vitest's browser mode in the same Chrome. Coverage is off on both sides, and each runner keeps its default parallelism. [Testing](testing) is how you'd set the plugin up for specs yourself.

| App's own runner | Apps | The plugin's side |
|---|---|---|
| Karma and Jasmine, in Chrome | Super Productivity, DSpace | Vitest's browser mode in the same Chrome, through a Jasmine shim |
| Jest, on jsdom | Ghostfolio, paperless-ngx, Ever Gauzy, Bitwarden | Vitest on jsdom, through a Jest shim |
| `ng test`'s unit-test builder: Vitest on jsdom | Squidex | Vitest on jsdom |
| `ng test`'s unit-test builder: Vitest in Chrome | OpenProject | Vitest in the same Chrome |

### Specs aren't edited

Specs written for Jest and Jasmine run under Vitest through two shims in the bench, so a spec file is the same file on both sides.

- [`bench-jest-compat.mjs`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/shared/bench-jest-compat.mjs) gives Jest specs a `jest` global that is Vitest's `vi` plus what it names differently or lacks, rewrites `jest.mock` to `vi.mock` so Vitest hoists it, and brings back Jest's `done` callback, which Vitest 5 dropped.
- [`bench-jasmine.mjs`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/shared/bench-jasmine.mjs) gives Karma specs Jasmine's `describe` and `it`, its spies on top of `vi.fn`, `jasmine.clock()`, and the matchers Vitest lacks. It runs every body in zone.js's ProxyZone, so `fakeAsync` and `waitForAsync` work.

Two differences stay in the Karma numbers. Vitest isolates each file, so a spec file that imports another spec file's helpers runs that file's tests again, where Karma runs them once. And Karma compiles the specs JIT, where a component without a strategy is `Eager`, while the plugin compiles them ahead of time, where it's OnPush. The specs that only pass one way are out of the list.

### Jest against Vitest's default pool

Against Jest, Vitest runs in its default pool, `forks`, which gives every spec file a fresh jsdom, as Jest does. Each app's config names it, because the plugin picks `vmThreads` for a config that doesn't ([The pool specs run in](testing#the-pool-specs-run-in)). It does that by starting a new process for every file, where Jest reuses its worker processes.

Vitest's `vmForks` pool shares one jsdom across a worker's files instead. That's faster and isolates less than Jest, and Bitwarden's specs don't pass in it: 279 of its 964 files fail. So the comparison stays on the default pool. The workflow's `vitest_pool` input measures paperless-ngx and Ghostfolio in `vmForks` separately, into result files named `vmforks-<app>.json` that stay out of the comparison.

### One runner, fed two ways

Squidex's and OpenProject's `ng test` already run Vitest. Angular's unit-test builder bundles every spec with esbuild first and hands Vitest the bundles, where the plugin compiles each file as Vitest asks for it. Squidex keeps the setting `ng test` gives Vitest, isolation off, on both sides.

### Retries

A suite of thousands of tests has a timing-sensitive test or a browser page that closes now and then, on either side. So a failed spec run is retried once, the result file keeps the failure, and a second failure in a row fails the series.

## The runners

`ubuntu-latest`: 4 cores and 16 GB, one app per runner, nothing else on it. The [`bench-real`](https://github.com/push-based/vite-plugin-ngp/blob/main/.github/workflows/bench-real.yml) workflow builds ngp, sets the app up at its commit and runs the harness, and a last job merges the result files into one report in the run's summary. It runs on demand, not on every push, because a full run takes one to three hours per app.

GitHub assigns each job a machine. These are the runs behind the published numbers. Run 49340171981 is from 14 December 2026, runs 49519756672 and 49542694149 from 15 December, run 50843347409, every app's production build, from 21 December, and the others from 8 and 9 December:

| Result file | Run | CPU |
|---|---|---|
| Super Productivity | [49340171981](https://github.com/push-based/vite-plugin-ngp/actions/runs/49340171981) | Intel Xeon 6973P-C |
| Ghostfolio | [49340171981](https://github.com/push-based/vite-plugin-ngp/actions/runs/49340171981) | AMD EPYC 9V45 |
| Kavita | [49340171981](https://github.com/push-based/vite-plugin-ngp/actions/runs/49340171981) | AMD EPYC 9V45 |
| paperless-ngx | [49340171981](https://github.com/push-based/vite-plugin-ngp/actions/runs/49340171981) | AMD EPYC 9V74 |
| Squidex | [49340171981](https://github.com/push-based/vite-plugin-ngp/actions/runs/49340171981) | AMD EPYC 7763 |
| OpenProject | [49340171981](https://github.com/push-based/vite-plugin-ngp/actions/runs/49340171981) | AMD EPYC 9V74 |
| DSpace | [49340171981](https://github.com/push-based/vite-plugin-ngp/actions/runs/49340171981) | AMD EPYC 7763 |
| Ever Gauzy | [49542694149](https://github.com/push-based/vite-plugin-ngp/actions/runs/49542694149) | AMD EPYC 9V74 |
| Bitwarden | [49519756672](https://github.com/push-based/vite-plugin-ngp/actions/runs/49519756672) | AMD EPYC 9V74 |
| Super Productivity, production build | [50843347409](https://github.com/push-based/vite-plugin-ngp/actions/runs/50843347409) | Intel Xeon 6973P-C |
| Ghostfolio, production build | [50843347409](https://github.com/push-based/vite-plugin-ngp/actions/runs/50843347409) | Intel Xeon Platinum 8573C |
| Kavita, production build | [50843347409](https://github.com/push-based/vite-plugin-ngp/actions/runs/50843347409) | AMD EPYC 7763 |
| paperless-ngx, production build | [50843347409](https://github.com/push-based/vite-plugin-ngp/actions/runs/50843347409) | AMD EPYC 9V45 |
| Squidex, production build | [50843347409](https://github.com/push-based/vite-plugin-ngp/actions/runs/50843347409) | AMD EPYC 9V74 |
| OpenProject, production build | [50843347409](https://github.com/push-based/vite-plugin-ngp/actions/runs/50843347409) | Intel Xeon 6975P-C |
| DSpace, production build | [50843347409](https://github.com/push-based/vite-plugin-ngp/actions/runs/50843347409) | AMD EPYC 7763 |
| Ever Gauzy, production build | [50843347409](https://github.com/push-based/vite-plugin-ngp/actions/runs/50843347409) | AMD EPYC 9V74 |
| Bitwarden, production build | [50843347409](https://github.com/push-based/vite-plugin-ngp/actions/runs/50843347409) | AMD EPYC 9V45 |
| Bitwarden, specs cold | [48229480644](https://github.com/push-based/vite-plugin-ngp/actions/runs/48229480644) | Intel Xeon 6975P-C |
| Bitwarden, specs warm | [48229493096](https://github.com/push-based/vite-plugin-ngp/actions/runs/48229493096) | AMD EPYC 9V45 |
| paperless-ngx, `vmForks` | [48229812167](https://github.com/push-based/vite-plugin-ngp/actions/runs/48229812167) | AMD EPYC 7763 |
| Ghostfolio, `vmForks` | [48229825156](https://github.com/push-based/vite-plugin-ngp/actions/runs/48229825156) | AMD EPYC 9V45 |
| Ghostfolio and paperless-ngx, specs in `forks` | [51916715407](https://github.com/push-based/vite-plugin-ngp/actions/runs/51916715407) | AMD EPYC 9V74 |
| Ghostfolio and paperless-ngx, specs in `vmForks` | [51916724555](https://github.com/push-based/vite-plugin-ngp/actions/runs/51916724555) | Intel Xeon Platinum 8573C, Intel Xeon 6975P-C |
| Ghostfolio and paperless-ngx, specs in `vmThreads` | [51916733652](https://github.com/push-based/vite-plugin-ngp/actions/runs/51916733652) | AMD EPYC 9V45, AMD EPYC 7763 |

Node 26.12.0 on all of them, and Chrome 158, or 159 in the run of 21 December. The plugin ran on Vite 8.3.4 and Vitest 5.0.4, on Angular 22.3.2. In the run of 14 December it's the repo at commit `f3c606e`, which is 0.4.7 plus what merged since, checking types with [tsrs](type-checking#checking-with-tsrs). In the two of 15 December it's the same plugin code, at `945b2ae` with tsrs for Ever Gauzy and at `c4d8b7d` with `tsgo` for Bitwarden. In the run of 21 December it's the `22.3.x` branch at `3a497f6`, which is release 22.3.0 plus that day's four build changes, with tsrs on eight apps and `tsgo` on Bitwarden. In the others it's as released in 0.4.7, checking with `tsgo`, its default.

Compare the two tools within a row, not one app's row with another's: the jobs landed on six CPU models. An app's production build and its other metrics come from different runs, so they may not share a CPU either. [Where these numbers are weak](benchmarks#where-these-numbers-are-weak) has the rest of the caveats.

## What changed since 2 December

The results page's previous run, on 2 December 2026, measured two of these apps, Super Productivity and Ghostfolio, on the runners and on a laptop. Its CLI restarts were wrong: GitHub sets `CI=true`, the Angular CLI turns its persistent build cache off when it sees that, and the harness passed the variable on. Every CLI restart on the runners was a second cold start, which is why `ng serve`'s restart of Super Productivity, 27.2 seconds, was no faster than its cold start. The laptop's numbers weren't affected, since it doesn't set the variable.

With the cache on, the CLIs' restarts are up to 25% faster than their cold starts, and on Squidex and OpenProject about the same. Ghostfolio's Nx restart is 11.8 seconds where the last run had 21, and the plugin's restart is 4 times faster where the last run said 5. Super Productivity's `ng serve` restarts in 16.2 seconds against the plugin's 9.6, where the last run had 27 against 15. Part of that move is the runners: these jobs landed on other CPUs, and both tools' times moved. Within one run, the plugin's restart is 25% of Nx's on Ghostfolio and 59% of `ng serve`'s on Super Productivity, where the last run had 21% and 56%.

## What changed since 8 December

The run of 14 December measured the nine apps again, with the plugin checking types with tsrs. Seven finished. Bitwarden's build failed on a type error only tsrs reports, so it ran again on 15 December with `tsgo`, without its specs. Ever Gauzy's runner shut down before its results were saved, so its dev server and builds ran again on 15 December, with tsrs.

Raw times moved with the runners: paperless-ngx's job got a slower CPU, and both tools took about 70% longer. How many times faster the plugin is than the app's own tool can be compared between runs:

| App | Build, 8 December | 14–15 December | Restart, 8 December | 14–15 December |
|---|---:|---:|---:|---:|
| Super Productivity | 1.87× | 2.21× | 1.69× | 1.68× |
| Ghostfolio | 1.47× | 1.65× | 4.02× | 4.04× |
| Kavita | 1.89× | 2.11× | 4.68× | 4.52× |
| paperless-ngx | 1.15× | 1.16× | 1.99× | 2.00× |
| Squidex | 1.67× | 2.24× | 5.10× | 5.13× |
| OpenProject | 1.03× | 1.23× | 0.92× | 1.30× |
| DSpace | 4.29× | 4.42× | 14.69× | 14.37× |
| Ever Gauzy | 2.84× | 3.19× | — | — |
| Bitwarden | 7.30× | 7.74× | 5.74× | 5.37× |

Builds gained on all nine. Two changes can be behind that and the runs don't separate them: tsrs, on every app but Bitwarden, and the plugin turning off ngp's rebuild bookkeeping in a build that runs once ([How it works](how-it-works#compiling-one-module)). Why OpenProject's dev server went from slower than `ng serve` to faster isn't known.

The run also repeated the spec comparisons that had come out slower under the plugin and were held back. They came out slower again, so they're published.

## The result files

Each run writes one JSON file, and the published ones are in [bench/results](https://github.com/push-based/vite-plugin-ngp/tree/main/bench/results), copied from the workflow run's artifacts:

- `ci-<app>.json` is an app's main run.
- `ci-<app>.<what>.json` is a rerun of some of its metrics, such as `ci-bitwarden.specs-cold.json`, or `ci-<app>.production-build.json`, every app's build under both tools on 21 December. It sorts after the main file, and the later file wins for the same app, tool and metric.
- `vmforks-<app>.json` is the separate `vmForks` measurement.
- `pools-<pool>-<app>.json` are the three runs of 26 December 2026 that time Ghostfolio's and paperless-ngx's specs in `forks`, `vmForks` and `vmThreads` at one commit. The Testing page's [table of pools](testing#the-pool-specs-run-in) comes from them, and they stay out of the comparison too.

A file records the run's URL, the runner's CPU, cores and memory, Node, Chrome and package versions, the plugin's commit, and every sample of every series, the failed ones with their errors. The results page's tables and figures come from these files: `node report.mjs results/ci-*.json` prints the tables, and `node charts.mjs` draws the figures.

## Run it yourself

You need Node 26, pnpm, Chrome, and an ngp build: `pnpm toolchain` in the repo root, then `pnpm build` for the plugin. From the repo:

```bash
cd bench && pnpm install
```

Set an app up. This clones it into `bench/.work/real.noindex/<name>` and installs it:

```bash
node real.mjs ghostfolio
```

Run both tools over it. `cli` is the Angular CLI or webpack and `nx` is Nx; the harness skips the one the app isn't built with:

```bash
NGP_TOOLCHAIN="$PWD/../toolchain/out" node run.mjs --apps ghostfolio --tools ngp,cli,nx
```

`--metrics` takes `dev-cold`, `dev-warm`, `edit`, `build`, `typecheck`, `test-cold` and `test-warm`, and the default leaves `typecheck` and the two spec metrics out. Then print the tables:

```bash
node report.mjs results/*.json
```

Or run it where the published numbers were taken, on GitHub's runners. The workflow's inputs choose the apps, the metrics and the number of runs:

```bash
gh workflow run bench-real -f apps=ghostfolio
```

The bench's [README](https://github.com/push-based/vite-plugin-ngp/tree/main/bench#real-apps) has every option, and what a pin can say if you want to add an app.
