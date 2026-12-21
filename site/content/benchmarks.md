---
title: Benchmarks on real apps
description: vite-plugin-ngp against each app's own build tool on nine open-source Angular apps, on GitHub's runners: dev server, edits, builds, specs and memory.
---

# Benchmarks on real apps

![Each app on GitHub's 4-core runners, December 2026: medians from the tables below. Each metric has its own scale, the plugin's bar sits over the app's own tool's, and a shorter bar is better. The last column is how many times lower the plugin's median is than the app's own tool's.](charts/real-glance.svg)

Nine open-source Angular apps, each under vite-plugin-ngp and under the tool its developers build it with, on GitHub's 4-core runners. What the plugin changed, from the medians in the tables below:

| | With the plugin | Apps |
|---|---|---:|
| [Dev server restart](benchmarks#starting-the-dev-server) | 1.3 to 14 times faster | 8 |
| [Template edit](benchmarks#editing) | 64 to 123 ms, in place, where the apps' own tools take 0.9 to 3.1 s | 6 |
| [Production build](benchmarks#production-builds) | 1.3 to 8.1 times faster | 9 |
| [Whole spec suite](benchmarks#running-the-specs) | about twice as fast against `ng test`'s Vitest (2 apps), **1.5 to 3.3 times slower** against Karma (2), and against Jest (2) slower in three of four runs | 6 |
| [Dev server memory](benchmarks#memory) | a third to three fifths of the other tool's on seven apps, 9% more on OpenProject | 8 |
| [Bundle size](benchmarks#bundle-size), gzipped | within 5% on six apps, 6 to 9% smaller on two, 6% larger on one | 9 |

> [!NOTE]
> **The plugin isn't faster at everything.** It runs four of the six spec suites slower than the app's own runner, at least when warm, and on OpenProject its build holds more memory. Until 15 December this page left the slower spec runs out, to be measured again. They came out slower again, so they're in the tables now.
>
> **Every app was measured again on 14 and 15 December, and every app's production build once more on 21 December**, after four changes to the plugin's build ([Changelog](changelog)). Eight check types with [tsrs](type-checking#checking-with-tsrs), and Bitwarden with `tsgo`. [What isn't on this page](benchmarks#what-isnt-on-this-page) lists every missing row and why.

This page is for you if you have a large Angular app and want to know what moving it to the plugin would change. These are real apps, with Material, NgRx, Tailwind, Nebular, Rust compiled to WebAssembly, seven different backends and up to 1,162 components. The [Performance page](performance) compares more tools, on generated apps.

| | |
|---|---|
| Measured | 14 December 2026, and 15 December for Ever Gauzy and Bitwarden. Production builds, their memory and bundle sizes on 21 December, both tools again. With the benchmark in the repo's `bench/` folder |
| Versions | Angular 22.3.2. The plugin at commit `f3c606e`, which is 0.4.7 plus what merged since (the same plugin code at `945b2ae` for Ever Gauzy and `c4d8b7d` for Bitwarden). For the builds of 21 December, the `22.3.x` branch at `3a497f6`: release 22.3.0 plus that day's four build changes |
| Type-check | [`typeChecker: 'tsrs'`](type-checking#checking-with-tsrs), which you turn on and install yourself. The plugin's default is `tsgo`, which Bitwarden ran |
| Machines | GitHub's Ubuntu runners, 4 cores and 16 GB, one app per runner: [one workflow run](https://github.com/push-based/vite-plugin-ngp/actions/runs/49340171981) for seven of the apps, the two runs listed under [The runners](benchmarks-method#the-runners), and [one run](https://github.com/push-based/vite-plugin-ngp/actions/runs/50843347409) for the builds of 21 December |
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
| Super Productivity | 11.2 s | 17.5 s |
| Ghostfolio | 4.85 s | 15.4 s |
| Kavita | 5.48 s | 17.4 s |
| paperless-ngx | 8.63 s | 15.5 s |
| Squidex | 6.49 s | 22.7 s |
| OpenProject | 22.8 s | 25.8 s |
| DSpace | 22.0 s | 191.1 s |
| Bitwarden | 11.3 s | 83.3 s |

Restarted, keeping the caches the previous start wrote. It's what you do every morning:

| App | vite-plugin-ngp | the app's own tool |
|---|---:|---:|
| Super Productivity | 10.3 s | 17.3 s |
| Ghostfolio | 2.84 s | 11.5 s |
| Kavita | 3.26 s | 14.7 s |
| paperless-ngx | 6.66 s | 13.3 s |
| Squidex | 4.38 s | 22.5 s |
| OpenProject | 19.9 s | 25.9 s |
| DSpace | 11.4 s | 163.1 s |
| Bitwarden | 9.90 s ±6% | 53.2 s ±8% |

- **The plugin compiles only what the first page imports.** The CLIs compile the whole app before they serve anything. So the plugin gains most where the first page is a small part of a large app.
- **DSpace is the extreme.** Webpack takes over three minutes to build all 883 components cold and 2.7 minutes with its cache. The plugin paints the home page in 22 seconds cold and 11.4 restarted, 14 times faster.
- **Squidex, Kavita and Ghostfolio restart 4 to 5 times faster**, and paperless-ngx twice as fast.
- **Super Productivity gains 1.7 times.** The plugin's start there carries Vite pre-bundling a long list of dependencies through Angular's linker and building typia's TypeScript program, and `ng serve` is a JIT build that compiles no templates at all, as the app configures it.
- **OpenProject gains least, and it's the least certain row.** It starts 1.1 times faster cold and 1.3 times faster restarted. On 8 December the plugin was the slower of the two there, by 17% cold and 9% restarted. The plugin, the type-checker and the runner's CPU have all changed since, and nobody has separated them. Its frontend is an NgModule app loaded almost whole by every page, so compiling on demand has little to skip.

## Editing

Writing a template of the first page, until the new element is in the DOM. Each edit adds a marker element; the harness waits until it's there and still there 800 ms later.

![Template and .ts edit to DOM on each app, on GitHub's runners: the plugin in violet, the app's own tool in gray, the fastest edit marked. Medians of 10 edits.](charts/real-edits.svg)

| App | vite-plugin-ngp | the app's own tool |
|---|---:|---:|
| Super Productivity | 97 ms (fastest 93 ms) | 2.25 s, reload |
| Ghostfolio | 97 ms (92 ms) | 935 ms |
| Kavita | 64 ms (63 ms) | 1.89 s, reload |
| paperless-ngx | 76 ms (74 ms) | 2.93 s |
| Squidex | 85 ms (82 ms) | 1.59 s |
| OpenProject | 123 ms ±20% (94 ms) | 3.12 s |

- **64 to 123 ms, in place, on the six apps where the plugin's HMR works.** The page keeps its state: one component's update is regenerated and nothing else. The CLIs take 0.9 to 3.1 seconds.
- **`ng serve` reloads the page on Super Productivity and Kavita**, losing whatever state it had. That comes from the apps' own settings, which the bench keeps.
- **DSpace and Bitwarden have no row.** DSpace's webpack takes 13 seconds and reloads, and on both apps the plugin's side waits on a fix ([What isn't on this page](benchmarks#what-isnt-on-this-page)).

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
| Ghostfolio | 331 ms ±26% | 1.20 s |
| paperless-ngx | 843 ms ±7% | 3.60 s |
| OpenProject | 2.23 s | 4.34 s |

Only these three apps have such a string. On the others, every string the first page renders comes from translation files, the API or a template. On OpenProject the reload pulls the whole eager app again. DSpace's `.ts` edits ran in the same session as its failed template edits and failed with them.

## Type errors in the dev server

Planting a type error in a template of the first page, until the dev server's terminal names it. Medians of 10.

| App | vite-plugin-ngp, with tsrs | the app's own tool |
|---|---:|---:|
| Ghostfolio | 454 ms | 728 ms |
| Kavita | 636 ms | 1.61 s |
| paperless-ngx | 571 ms | 1.77 s |
| Squidex | 653 ms | 1.32 s |
| OpenProject | 884 ms | 2.85 s |

- **The plugin names the error in 0.5 to 0.9 seconds**, 1.6 to 3.2 times sooner than the app's own tool. 300 ms of that is the wait before each check starts.
- **Clearing it takes about as long** on both sides.
- **Two apps have no row.** Super Productivity's `ng serve` never reported the error, and on DSpace the harness waits for a line its webpack build doesn't print. The plugin reported it in 790 and 804 ms there.

## Production builds

From starting the build to the process exiting, with caches deleted first. Both sides do the whole job: compile, type-check, bundle, minify, and whatever else the app's build does, such as the service worker's manifest and every locale.

| App | vite-plugin-ngp | the app's own tool |
|---|---:|---:|
| Super Productivity | 15.9 s | 40.8 s |
| Ghostfolio | 11.5 s | 21.2 s |
| Kavita | 12.0 s | 32.5 s |
| paperless-ngx | 16.8 s | 21.3 s |
| Squidex | 8.38 s | 22.3 s |
| OpenProject | 25.0 s | 36.8 s |
| DSpace | 42.5 s | 207.9 s |
| Ever Gauzy | 56.7 s | 237.4 s |
| Bitwarden | 24.9 s | 202.1 s |

- **The plugin's build is faster on every app**, and both sides type-check: the plugin with TypeScript 7 in a child process (`tsgo` on Bitwarden, tsrs on the rest), the CLIs with TypeScript 6 inside their compiler.
- **The gap is widest against webpack**: 8.1 times on Bitwarden, 4.9 on DSpace, 4.2 on Ever Gauzy.
- **Against the esbuild-based CLI it's 1.8 to 2.7 times** on Super Productivity, Ghostfolio, Kavita and Squidex.
- **Two are closer**: paperless-ngx, 1.3 times, which writes 37 locales on both sides, and OpenProject, 1.5 times, where the plugin's build holds 6.8 GB against `ng build`'s 5.6.
- **These are from 21 December, both tools on one runner per app**, after four changes to the plugin's build. The runners weren't the ones of 14 December, so compare the two columns, not this table with an earlier one: on 14 December the gaps were 1.2 to 7.7 times, and every app's gap is wider now.

## Running the specs

The spec files that pass under both runners, under the app's own runner and under Vitest with the plugin. Cold deletes every cache both runners keep; warm keeps them.

![The specs on each app with specs, on GitHub's runners: cold and warm, Vitest with the plugin in violet and the app's own runner in gray. Medians of 5 runs.](charts/real-specs.svg)

| App | Runner | Tests | Cold | Warm |
|---|---|---:|---:|---:|
| Super Productivity | Vitest, browser | 16,669 | 201.4 s | 193.3 s |
| | Karma, in Chrome | 16,669 | 125.2 s | 123.2 s |
| Ghostfolio | Vitest, jsdom | 183 | 6.52 s | 6.34 s |
| | Jest through Nx | 183 | 10.3 s | 4.31 s |
| paperless-ngx | Vitest, jsdom | 1,944 | 159.2 s | 153.4 s |
| | Jest under `ng test` | 1,944 | 101.0 s | 90.2 s |
| Squidex | Vitest, jsdom | 1,886 | 14.2 s | 12.7 s |
| | `ng test`: Vitest, jsdom | 1,820 | 26.8 s | 26.4 s |
| OpenProject | Vitest, browser | 5,754 | 108.3 s | 105.0 s |
| | `ng test`: Vitest, browser | 5,754 | 180.7 s | 185.2 s |
| DSpace | Vitest, browser | 5,566 | 275.7 s | 258.7 s |
| | Karma, in Chrome | 4,623 | 179.0 s | 77.4 s |

- **1.7 to 2.1 times faster on Squidex and OpenProject**, cold and warm. Both sides there are the same Vitest, and the difference is the compile in front of it.
- **Slower than Karma**: 1.6 times on Super Productivity, and 1.5 times cold and 3.3 times warm on DSpace. Karma loads one bundle into one page, where Vitest gives every spec file a page context of its own.
- **Mixed against Jest.** On Ghostfolio the plugin is 1.6 times faster cold and 1.5 times slower warm. On paperless-ngx it's 1.6 times slower cold and 1.7 times slower warm. Both run in Vitest's default pool, which starts a process for every spec file; [Jest against Vitest's default pool](benchmarks-method#jest-against-vitests-default-pool) has why.

The test counts differ where spec files import others, because Vitest runs an imported file's tests again. On Squidex that happens on both sides, and the count moves from run to run. On DSpace only the plugin's side does it, so it runs about 940 more tests than Karma from the same files.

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
| Super Productivity | 1.90 GB | 3.11 GB | 2.06 GB | 3.33 GB | 2.85 GB | 4.21 GB |
| Ghostfolio | 909 MB | 2.23 GB | 1.06 GB | 3.34 GB | 2.12 GB | 3.15 GB |
| Kavita | 1.02 GB | 2.51 GB | 1.40 GB | 3.08 GB | 2.07 GB | 3.17 GB |
| paperless-ngx | 880 MB | 1.66 GB | 1,010 MB | 2.30 GB | 2.28 GB | 2.88 GB |
| Squidex | 767 MB | 2.48 GB | 1,007 MB | 3.20 GB | 1.86 GB | 2.41 GB |
| OpenProject | 4.06 GB | 3.72 GB | 5.40 GB | 5.02 GB | 6.75 GB | 5.57 GB |
| DSpace | 1.11 GB | 3.69 GB | — | — | 2.59 GB | 4.21 GB |
| Ever Gauzy | — | — | — | — | 7.54 GB | 7.97 GB ±6% |
| Bitwarden | 2.00 GB | 4.09 GB ±5% | — | — | 5.60 GB | 10.6 GB |

- **While you work, the plugin's dev server holds a third to three fifths of what the app's own tool holds**, on seven of the apps, because it has compiled only what you've opened. OpenProject's page loads nearly the whole app, and there the plugin holds more: 4.1 GB against 3.7.
- **Builds hold less on eight apps and more on OpenProject**, at 6.8 GB against 5.6. The build column is from 21 December: against 14 December the plugin's builds hold 0.2 to 1.2 GB less on eight apps and 0.2 GB more on OpenProject. Ever Gauzy's is close: Nx's builds there peaked anywhere from 7.5 to 9.0 GB, and the plugin's between 7.3 and 7.7.
- **Spec runs, cold, peaked at 1.7 to 8.1 GB.** The plugin's Vitest held 1.9 GB less than `ng test` on OpenProject, and 1.5 GB more than Karma on Super Productivity.

A cold start peaks higher than a restart for both tools; the result files have those peaks too.

<details>
<summary>Why the plugin's build can hold more</summary>

The plugin's build runs the type-check in a child process next to Rolldown, and on an NgModule app ngp holds each component's whole compilation scope while it compiles it. The largest app tried, ThingsBoard, with 1,400 components in NgModules that share a module of about 500 declarations, ran out of memory under 0.4.7 and isn't on this page. There's no fix for that yet.

</details>

## What it adds up to

- **A large app on webpack**, like DSpace, Ever Gauzy or Bitwarden: the plugin changes everything you wait on. A dev server ready in seconds instead of minutes, and builds 4 to 8 times faster.
- **An app on the esbuild-based CLI with lazy routes**, like Ghostfolio, Kavita and Squidex: a restart is 4 to 5 times faster, edits take a tenth of a second instead of one to two, and builds are 1.8 to 2.7 times faster.
- **An app whose first page loads nearly all of it**, like OpenProject: edits are still 25 times faster, but the dev server starts only a little sooner and holds as much memory as `ng serve`, or more.
- **A spec suite that already runs on `ng test`'s Vitest**, as on Squidex and OpenProject: moving it to the plugin cuts its time by 40 to 50%.
- **A spec suite on Karma or Jest**: don't move it for speed. It ran slower under the plugin on three of the four apps, and on the fourth only the cold run was faster.

Getting each app to run under the plugin took a day or two. [What the apps needed](benchmarks-method#what-the-apps-needed) says where that went.

## What isn't on this page

A row where either side failed, couldn't run, or ran only through a workaround for a plugin bug doesn't compare the tools, so it isn't in the tables or figures.

| Not here | Why |
|---|---|
| DSpace's template edits | **Waiting on a plugin fix**, [#186](https://github.com/push-based/vite-plugin-ngp/pull/186), which isn't released |
| Bitwarden's template edits | **Waiting on a plugin fix.** The plugin's HMR breaks on Bitwarden's NgModule scopes, which add import cycles that fail at module evaluation, so the bench runs it with HMR off. Every edit then reloads the page, 4.1 seconds against webpack's reload at 8.0, which measures a workaround, not the plugin's edit path. The fix for [#198](https://github.com/push-based/vite-plugin-ngp/issues/198) isn't released, and Bitwarden hasn't been run with it ([Status](status#where-its-weakest)) |
| Ever Gauzy's dev server, edits and specs | **The app's own tool doesn't fit on a runner.** Nx's dev server peaks at 21 to 25 GB and its Jest run near 30 GB, and a runner has 16 |
| Bitwarden's specs | **The app's own runner is flaky.** Jest failed one of its 15,953 tests now and then, in two of six cold runs and in the warm series, so its series never completes. That was on 8 and 9 December; the run of 15 December left the specs out |
| Kavita's specs | **Nothing to measure.** Its UI has no spec files |
| ThingsBoard, the largest app tried | **Runs out of memory** under 0.4.7, and there's no fix yet. Its build also waits on [#189](https://github.com/push-based/vite-plugin-ngp/pull/189) and [#190](https://github.com/push-based/vite-plugin-ngp/pull/190) |

## Where these numbers are weak

- **One run each.** Each number is the median of five samples from one job on one runner. The run of 8 December measured the same apps with an older plugin and `tsgo`, so the difference between the two isn't only noise, and it isn't only tsrs either.
- **The plugin's type-checker isn't its default.** Eight apps check with tsrs. With `tsgo`, expect builds to take a little longer and hold more: on the generated 5,000-component app, 27.4 s and 5.0 GB against 25.2 s and 4.1 ([Performance](performance#production-builds)).
- **tsrs failed on one app.** It reports a type error (TS7022) on Bitwarden's sources that `tsgo` doesn't, with the same plugin code on the same commit, and that stops the plugin's build. So Bitwarden stays on `tsgo`.
- **The runner's CPU varies.** GitHub assigns each job a machine, and the jobs here landed on four CPU models. Compare the two tools within a row, not one app's row with another's, and not a number here with one from another run. paperless-ngx's times are about 70% higher than on 8 December for both tools, because its job got a slower CPU.
- **Four cores.** A developer's laptop has more, and the full spec runs came out differently on 16 cores. The dev-server and build comparisons held up on a laptop in the page's earlier runs; the spec comparison hasn't been run on a quiet laptop.
- **Comparisons are missing.** [What isn't on this page](benchmarks#what-isnt-on-this-page) lists them.
- **Stubs stand in for seven backends.** They answer what the measured page asks for, quickly. A real backend's latency would add the same time to both tools' first paint.
- **Memory is an upper bound.** Resident set sizes summed over processes count shared pages more than once, and a 100 ms sample can miss a shorter peak.
- **`ng serve` on Super Productivity is a JIT build**, because its development configuration says `aot: false`. That's what its developers run, so that's what was measured, but it makes the CLI's dev server do less compile work than the plugin, which is always AOT.
- **One commit each**, from October to December 2026, on an Angular newer than some of the apps had. The apps move fast; the pins don't.

The page's previous run, on 2 December, had the CLIs' restarts wrong on the runners. [What changed since 2 December](benchmarks-method#what-changed-since-2-december) has what that was and what it moved.

## Run it yourself

Each app's page has the two commands that set it up and run it, and [Run it yourself](benchmarks-method#run-it-yourself) has the options. On GitHub's runners, the `bench-real` workflow runs every app on its own runner and merges the results into a report in the run's summary.
