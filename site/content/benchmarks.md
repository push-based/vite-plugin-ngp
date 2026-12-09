---
title: Benchmarks on real apps
description: vite-plugin-ngp against each app's own build tool on nine open-source Angular apps, on GitHub's runners: dev server, edits, builds, specs and memory.
---

# Benchmarks on real apps

![Each app on GitHub's 4-core runners, December 2026: medians from the tables below. Each metric has its own scale, the plugin's bar sits over the app's own tool's, and a shorter bar is better. The last column is how many times lower the plugin's median is than the app's own tool's.](charts/real-glance.svg)

Nine open-source Angular apps, each under vite-plugin-ngp and under the tool its developers build it with, on GitHub's 4-core runners. What the plugin changed, from the medians in the tables below:

| | With the plugin | Apps |
|---|---|---:|
| [Dev server restart](benchmarks#starting-the-dev-server) | 1.7 to 15 times faster | 7 |
| [Template edit](benchmarks#editing) | 68 to 160 ms, in place, where the apps' own tools take 1.0 to 3.4 s | 6 |
| [Production build](benchmarks#production-builds) | from even to 7.3 times faster | 9 |
| [Whole spec suite](benchmarks#running-the-specs) | 1.5 to 2 times faster | 3 |
| [Dev server memory](benchmarks#memory) | a third to three fifths of the other tool's | 7 |
| [Bundle size](benchmarks#bundle-size), gzipped | within 5% on six apps, 6 to 9% smaller on two, 6% larger on one | 9 |

> [!NOTE]
> **Some comparisons aren't on this page.** Every one where the plugin came out slower is being measured again before it's published: OpenProject's dev server, the spec suites of Super Productivity, paperless-ngx and DSpace, and Ghostfolio's warm spec run. Others wait on a plugin fix, or the app's own tool doesn't fit on a runner. An empty cell or a missing row is one of these, and [What isn't on this page](benchmarks#what-isnt-on-this-page) lists each one and why.

This page is for you if you have a large Angular app and want to know what moving it to the plugin would change. These are real apps, with Material, NgRx, Tailwind, Nebular, Rust compiled to WebAssembly, seven different backends and up to 1,162 components. The [Performance page](performance) compares more tools, on generated apps.

| | |
|---|---|
| Measured | 8 and 9 December 2026, with the benchmark in the repo's `bench/` folder |
| Versions | Angular 22.3.2, and the plugin as released in 0.4.7 |
| Machines | GitHub's Ubuntu runners, 4 cores and 16 GB, one app per runner: [one workflow run](https://github.com/push-based/vite-plugin-ngp/actions/runs/48178467485) and seven reruns of one app or one kind of metric each, listed under [The runners](benchmarks-method#the-runners) |
| How | [How the real-app benchmarks are run](benchmarks-method) has every step |
| What moving cost | [What the apps needed](benchmarks-method#what-the-apps-needed), and a page per app, linked from the table below |
| Caveats | [Where these numbers are weak](benchmarks#where-these-numbers-are-weak) |

## What was measured

Nine apps, each at one commit, each under the plugin and under the tool its developers build it with. An app's name links to its page: its commit, the commands both tools run, its files, and what it needed.

| App | What it is | Built with | Components | Specs |
|---|---|---|---:|---|
| [Super Productivity](benchmarks-super-productivity) | A to-do and time-tracking app | Angular CLI, `@angular/build` | 252 | Karma |
| [Ghostfolio](benchmarks-ghostfolio) | A wealth-management dashboard in an Nx monorepo | Nx 23.3.3 over the Angular CLI | 157 | Jest |
| [Kavita](benchmarks-kavita) | A reading server's UI, in a .NET repo | Angular CLI, `@angular/build` | 312 | none in its UI |
| [paperless-ngx](benchmarks-paperless-ngx) | A document archive's UI, in a Django repo | Angular CLI, `@angular/build` | 119 | Jest under `ng test` |
| [Squidex](benchmarks-squidex) | A headless CMS's UI, in an ASP.NET repo | Angular CLI, `@angular/build` | 304 | `ng test`'s Vitest |
| [OpenProject](benchmarks-openproject) | A project-management app's frontend, in a Rails monorepo | Angular CLI on `@angular-builders/custom-esbuild` | 340 | `ng test`'s Vitest, in a browser |
| [DSpace](benchmarks-dspace) | A repository platform's UI | Angular CLI on `@angular-builders/custom-webpack` | 883 | Karma |
| [Ever Gauzy](benchmarks-ever-gauzy) | A business-management platform in an Nx monorepo | Nx 23.3.3 on `@angular-builders/custom-webpack` | 1,162 | Jest |
| [Bitwarden web vault](benchmarks-bitwarden) | A password manager's web vault, in an Nx monorepo | webpack with `@ngtools/webpack` | 720 | Jest |

Each app is its upstream repo at one commit, moved to Angular `22.3.2`, the release the plugin's ngp is built from, with a `vite.config.ngp.mjs` written the way [Migrating from ng build](migrating-from-ng-build) says to. Everything else an app needed is a patch with a header saying why, and both tools compile the patched sources. The seven apps that show nothing without their backend talk to a small stub in its place.

## How it was measured

In short: the harness starts each tool the way the app's own scripts do, loads the app in headless Chrome, and times what a developer waits for. [How the real-app benchmarks are run](benchmarks-method) has every step, the runs and machines behind each result file, and how to run an app yourself.

| Metric | From | To |
|---|---|---|
| Dev server, cold start | spawning the dev server, with every cache the tool keeps deleted | the first contentful paint of the rendered app |
| Dev server, restart | the same, keeping the caches the previous start wrote | the same |
| Template edit | writing an external template of the first page | the new element in the DOM |
| Production build | spawning the build, caches deleted | the process exiting |
| Specs, cold and warm | spawning the test runner over the spec files that pass under both runners | the process exiting |
| Memory | every start, edit series, build and spec run | the peak resident memory of the tool's whole process tree |

- **No number counts unless the app worked**: its first page rendered with what makes it that page, with no console error or failed request, and a build has to boot. [When a number counts](benchmarks-method#when-a-number-counts)
- **The tables show medians**: of 5 starts, builds or spec runs after one warm-up, and of 10 edits after two. A number marked ±N% varied by more than 5% from run to run, as median absolute deviation. [How many samples](benchmarks-method#how-many-samples)
- **Both sides run the same spec files**, unedited, in the same kind of environment: jsdom against jsdom, Chrome against Chrome. [The specs](benchmarks-method#the-specs)
- **GitHub's `ubuntu-latest` runners**: 4 cores and 16 GB, one app per runner. [The runners](benchmarks-method#the-runners)

## Starting the dev server

From starting the process to the first contentful paint of the rendered app.

![Cold start, restart and production build on each app, on GitHub's runners: the plugin in violet, the app's own tool in gray. Medians of 5 runs.](charts/real-waits.svg)

Cold, with every cache deleted first:

| App | vite-plugin-ngp | the app's own tool |
|---|---:|---:|
| Super Productivity | 11.6 s | 17.5 s |
| Ghostfolio | 4.72 s | 15.8 s |
| Kavita | 6.15 s | 18.8 s |
| paperless-ngx | 4.95 s | 9.01 s |
| Squidex | 6.37 s | 22.4 s |
| DSpace | 16.6 s | 149.7 s |
| Bitwarden | 9.58 s | 69.7 s |

Restarted, keeping the caches the previous start wrote. It's what you do every morning:

| App | vite-plugin-ngp | the app's own tool |
|---|---:|---:|
| Super Productivity | 9.59 s | 16.2 s |
| Ghostfolio | 2.92 s | 11.8 s |
| Kavita | 3.57 s | 16.7 s |
| paperless-ngx | 3.83 s | 7.62 s |
| Squidex | 4.33 s | 22.1 s |
| DSpace | 8.44 s | 124.0 s |
| Bitwarden | 7.84 s | 45.0 s |

- **The plugin compiles only what the first page imports.** The CLIs compile the whole app before they serve anything. So the plugin gains most where the first page is a small part of a large app.
- **DSpace is the extreme.** Webpack takes two and a half minutes to build all 883 components cold and two minutes with its cache. The plugin paints the home page in 17 seconds cold and 8.4 restarted, 15 times faster.
- **Squidex, Kavita and Ghostfolio restart 4 to 5 times faster**, and paperless-ngx twice as fast.
- **Super Productivity gains least, 1.7 times.** The plugin's start there carries Vite pre-bundling a long list of dependencies through Angular's linker and building typia's TypeScript program, and `ng serve` is a JIT build that compiles no templates at all, as the app configures it.
- **OpenProject isn't here yet.** Its dev-server numbers are being measured again. Its frontend is an NgModule app loaded almost whole by every page, so compiling on demand has little to skip there.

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

- **68 to 160 ms, in place, on the six apps where the plugin's HMR works.** The page keeps its state: one component's update is regenerated and nothing else. The CLIs take 1.0 to 3.4 seconds.
- **`ng serve` reloads the page on Super Productivity and Kavita**, losing whatever state it had. That comes from the apps' own settings, which the bench keeps.
- **DSpace and Bitwarden have no row.** DSpace's webpack takes 10 seconds and reloads, and on both apps the plugin's side waits on a fix ([What isn't on this page](benchmarks#what-isnt-on-this-page)).

<details>
<summary>Why <code>ng serve</code> reloads on those two apps</summary>

- **Super Productivity**: its development configuration is a JIT build (`aot: false`), and `ng serve` replaces templates in place only in an AOT build.
- **Kavita**: its build options set `outputHashing: "all"`, which the development configuration it serves with doesn't turn off, and `ng serve` turns HMR off when output is hashed. It says so in a warning when it starts.

Changing that one setting for development should give either app the CLI's template HMR, though the bench didn't try it. The edit would then skip the reload, but the CLI would still rebuild, as it does on the other four apps.

</details>

### `.ts` edits

Changing a string in a component class the first page renders. Every tool reloads the page for a class change.

| App | vite-plugin-ngp | the app's own tool |
|---|---:|---:|
| Ghostfolio | 361 ms | 1.28 s |
| paperless-ngx | 455 ms | 2.15 s |
| OpenProject | 3.04 s | 4.89 s |

Only these three apps have such a string. On the others, every string the first page renders comes from translation files, the API or a template. On OpenProject the reload pulls the whole eager app again. DSpace's `.ts` edits ran in the same session as its failed template edits and failed with them.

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

- **The plugin's build is faster on every app**, and both sides type-check: the plugin with TypeScript 7 in a child process, the CLIs with TypeScript 6 inside their compiler.
- **The gap is widest against webpack**: 7.3 times on Bitwarden, 4.3 on DSpace, 2.8 on Ever Gauzy.
- **Against the esbuild-based CLI it's 1.5 to 1.9 times** on Super Productivity, Ghostfolio, Kavita and Squidex.
- **Two are close**: paperless-ngx, which writes 37 locales on both sides, and OpenProject, where the plugin's build holds 7.7 GB against `ng build`'s 5.5.

## Running the specs

The spec files that pass under both runners, under the app's own runner and under Vitest with the plugin. Cold deletes every cache both runners keep; warm keeps them.

![The specs on each app with specs, on GitHub's runners: cold and warm, Vitest with the plugin in violet and the app's own runner in gray. Medians of 5 runs.](charts/real-specs.svg)

| App | Runner | Tests | Cold | Warm |
|---|---|---:|---:|---:|
| Ghostfolio | Vitest, jsdom | 183 | 6.84 s | — |
| | Jest through Nx | 183 | 10.4 s | — |
| Squidex | Vitest, jsdom | 1,838 | 13.3 s | 12.2 s |
| | `ng test`: Vitest, jsdom | 1,789 | 25.9 s | 26.1 s |
| OpenProject | Vitest, browser | 5,754 | 123.2 s | 118.3 s |
| | `ng test`: Vitest, browser | 5,754 | 216.4 s | 217.7 s |

- **About twice as fast on Squidex and OpenProject**, cold and warm. Both sides there are the same Vitest, and the difference is the compile in front of it.
- **1.5 times faster on Ghostfolio**, cold, against Jest through Nx.
- **The other comparisons are being measured again**: Super Productivity's, paperless-ngx's and DSpace's suites, and Ghostfolio's warm run.

On Squidex the test counts differ by about 50 from run to run on both sides, because some of its spec files import others, and Vitest runs an imported file's tests again.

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

- **All the JavaScript, gzipped, is within 5% of the other build's on six apps**, and 6 to 9% smaller under the plugin on Super Productivity and OpenProject.
- **The initial JavaScript is within 4% of the other tool's or smaller** everywhere but Ghostfolio, and 16% smaller on Ever Gauzy.
- **Ghostfolio is the exception**: its build is 6% larger gzipped under the plugin, and its initial JavaScript 22% larger. That wasn't investigated.
- **DSpace's CSS is 31% smaller under the plugin**, 825 against 1,193 kB, which wasn't looked into either.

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
| OpenProject | — | — | 5.84 GB | 5.95 GB | 7.71 GB | 5.54 GB |
| DSpace | 1.36 GB | 3.78 GB | — | — | 3.41 GB | 4.51 GB |
| Ever Gauzy | — | — | — | — | 10.3 GB | 8.48 GB |
| Bitwarden | 2.04 GB | 3.82 GB | — | — | 6.86 GB | 9.54 GB |

- **While you work, the plugin's dev server holds a third to three fifths of what the app's own tool holds**, on seven of the apps, because it has compiled only what you've opened. OpenProject's restart is being measured again.
- **Builds are where the plugin can hold more.** It peaks higher than the app's own tool on four apps: Ever Gauzy at 10.3 GB against 8.5, OpenProject at 7.7 against 5.5, Squidex at 3.5 against 2.4, paperless-ngx slightly.
- **Spec runs, cold, peaked at 1.7 to 7.7 GB on both sides.** The plugin's Vitest held 1.7 GB less than `ng test` on OpenProject.

A cold start peaks higher than a restart for both tools; the result files have those peaks too.

<details>
<summary>Why the plugin's build can hold more</summary>

The plugin's build runs the type-check in a child process next to Rolldown, and on an NgModule app ngp holds each component's whole compilation scope while it compiles it. The largest app tried, ThingsBoard, with 1,400 components in NgModules that share a module of about 500 declarations, ran out of memory under 0.4.7 and isn't on this page; [pull request #187](https://github.com/push-based/vite-plugin-ngp/pull/187) keeps ngp's memory flat on such apps.

</details>

## What it adds up to

- **A large app on webpack**, like DSpace, Ever Gauzy or Bitwarden: the plugin changes everything you wait on. A dev server ready in seconds instead of minutes, and builds 3 to 7 times faster.
- **An app on the esbuild-based CLI with lazy routes**, like Ghostfolio, Kavita and Squidex: a restart is 4 to 5 times faster, edits take a tenth of a second instead of one to two, and builds are a third to half faster.
- **An app whose first page loads nearly all of it**, like OpenProject: edits are still 20 times faster.
- **A spec suite that already runs on `ng test`'s Vitest**, as on Squidex and OpenProject: moving it to the plugin halves its time. The suites on Karma and Jest are being measured again.

Getting each app to run under the plugin took a day or two. [What the apps needed](benchmarks-method#what-the-apps-needed) says where that went.

## What isn't on this page

A row where either side failed, couldn't run, or ran only through a workaround for a plugin bug doesn't compare the tools, so it isn't in the tables or figures. Neither is a comparison that's being measured again.

| Not here | Why |
|---|---|
| OpenProject's dev-server start and restart | **Being measured again.** The plugin came out slower, and the comparison is being rerun on the runners before it's published |
| The spec suites of Super Productivity, paperless-ngx and DSpace, and Ghostfolio's warm spec run | **Being measured again**, for the same reason |
| DSpace's template edits | **Waiting on a plugin fix**, [#186](https://github.com/push-based/vite-plugin-ngp/pull/186), which isn't released |
| Bitwarden's template edits | **Waiting on a plugin fix.** In the version measured, the plugin's HMR breaks on Bitwarden's NgModule scopes, which add import cycles that fail at module evaluation, so the bench runs it with HMR off. Every edit then reloads the page, 3.9 seconds against webpack's reload at 7.9, which measures a workaround, not the plugin's edit path. The fix for [#198](https://github.com/push-based/vite-plugin-ngp/issues/198) isn't released, and Bitwarden hasn't been run with it ([Status](status#where-its-weakest)) |
| Ever Gauzy's dev server, edits and specs | **The app's own tool doesn't fit on a runner.** Nx's dev server peaks at 21 to 25 GB and its Jest run near 30 GB, and a runner has 16 |
| Bitwarden's specs | **The app's own runner is flaky.** Jest failed one of its 15,953 tests now and then, in two of six cold runs and in the warm series, so its series never completes |
| Kavita's specs | **Nothing to measure.** Its UI has no spec files |
| ThingsBoard, the largest app tried | **Waiting on plugin fixes**: [#187](https://github.com/push-based/vite-plugin-ngp/pull/187), [#189](https://github.com/push-based/vite-plugin-ngp/pull/189) and [#190](https://github.com/push-based/vite-plugin-ngp/pull/190) |

## Where these numbers are weak

- **One run each.** Each number is the median of five samples from one job on one runner. Nobody ran the workflow a second time to see how far the medians move.
- **The runner's CPU varies.** GitHub assigns each job a machine, and the jobs here landed on six CPU models. Compare the two tools within a row, not one app's row with another's, and not a number here with one from another run.
- **Four cores.** A developer's laptop has more, and the full spec runs came out differently on 16 cores. The dev-server and build comparisons held up on a laptop in the page's earlier runs; the spec comparison hasn't been run on a quiet laptop.
- **Comparisons are missing**, among them every one where the plugin came out slower. [What isn't on this page](benchmarks#what-isnt-on-this-page) lists them.
- **Stubs stand in for seven backends.** They answer what the measured page asks for, quickly. A real backend's latency would add the same time to both tools' first paint.
- **Memory is an upper bound.** Resident set sizes summed over processes count shared pages more than once, and a 100 ms sample can miss a shorter peak.
- **`ng serve` on Super Productivity is a JIT build**, because its development configuration says `aot: false`. That's what its developers run, so that's what was measured, but it makes the CLI's dev server do less compile work than the plugin, which is always AOT.
- **One commit each**, from October to December 2026, on an Angular newer than some of the apps had. The apps move fast; the pins don't.

The page's previous run, on 2 December, had the CLIs' restarts wrong on the runners. [What changed since 2 December](benchmarks-method#what-changed-since-2-december) has what that was and what it moved.

## Run it yourself

Each app's page has the two commands that set it up and run it, and [Run it yourself](benchmarks-method#run-it-yourself) has the options. On GitHub's runners, the `bench-real` workflow runs every app on its own runner and merges the results into a report in the run's summary.
