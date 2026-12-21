---
title: Performance
description: How fast vite-plugin-ngp starts, updates and builds Angular apps of 100 to 5,000 components next to ng serve, Analog and @oxc-angular/vite, and the memory used.
---

# Performance

![At 5,000 components, the largest generated app: medians from the tables below, on GitHub's 4-core runners in December 2026. Each metric has its own scale, the tools' bars start from the same edge, and a shorter bar is better. The last column is how many times lower the plugin's median is than the Angular CLI's.](charts/glance.svg)

Generated Angular apps of 100 to 5,000 components, under four toolchains, on GitHub's 4-core runners in December 2026, on Angular 22.3.2. At 5,000 components, from the medians in the tables below:

| At 5,000 components | vite-plugin-ngp | Angular CLI | Analog | `@oxc-angular/vite` ⚠︎ |
|---|---:|---:|---:|---:|
| [Dev server, cold start](performance#starting-the-dev-server) | 2.57 s | 42.2 s | 9.01 s | 2.35 s |
| [Dev server, restart](performance#starting-the-dev-server) | 1.16 s | 38.7 s | 7.65 s | 896 ms |
| [Template edit](performance#template-edits) | 73 ms ±6% | 3.42 s | 4.40 s ±7%, reload | 10 ms ±5% |
| [Production build](performance#production-builds), type-checked | 33.4 s | 44.3 s | 44.3 s | can't type-check |
| [Production build](performance#production-builds), no type-check | 28.9 s | can't skip it | 28.6 s | 3.81 s |
| [Dev server memory](performance#memory), restarted | 1,004 MB | 5.26 GB | 1.45 GB | 386 MB |

- **The dev server is where the plugin changes most.** It shows the first page 2.6 seconds after you start it, where `ng serve` takes 42 seconds, and 1.2 seconds after a restart, where `ng serve` takes 39. A template edit reaches the page in 73 ms, where `ng serve` takes 3.4 seconds and Analog reloads the page in 4.4.
- **It holds a fifth of the memory.** Once the page is up after a restart, the plugin's dev server holds 1.0 GB where `ng serve` holds 5.3 GB.
- **A type-checked production build takes a quarter less time** than `ng build` and than Analog with its type-check on: 33.4 seconds against 44.3 for both.
- **Without type-checking, it builds as fast as Analog**: 28.9 seconds against 28.6, inside each other's spread.
- **`@oxc-angular/vite` is faster and lighter at everything**, but it uses its own compiler instead of Angular's, can't type-check, and its builds don't split `@defer` blocks into their own chunks.

> [!NOTE]
> The plugin here checks types with [tsrs](type-checking#checking-with-tsrs), which you turn on and install yourself; its default is `tsgo`, which the tables list too. Its production builds ran with its output cache off, `cache: false`, so a cold build doesn't also write a cache it never reads; [Production builds](performance#production-builds) has the default too. Each app size ran on a runner of its own, with a different CPU, so compare toolchains within one column, not one app size with another. Until 21 December this page showed a run on a laptop from 17 October 2026, on older versions; its result files are still in `bench/results/`.

> [!WARNING]
> ⚠︎ marks `@oxc-angular/vite` in every table and figure. It's an experiment, not a tool to move an app to: VoidZero built it to show that Angular could compile in Rust, and the launch post called it "an experiment for research purposes". It's missing features Angular's compiler has, such as giving `@defer` blocks their own chunks. It passed every check on these generated apps, but don't expect a real app to behave as it does under `ng build`, and its README says it's "actively seeking maintainers", so don't count on fixes. Read its numbers as what a compiler written in Rust can reach, not as a tool you can rely on. [Comparison](comparison#maturity-and-installing-it) has more.

This page is for you if you're deciding whether to try vite-plugin-ngp instead of the Angular CLI or Analog, and want to know what you'd gain and what you'd give up. The apps here are generated; [Benchmarks on real apps](benchmarks) measures nine open-source apps against their own build tool on the same kind of runner.

| | |
|---|---|
| Measured | Production builds and their memory on 21 December 2026 ([the run](https://github.com/push-based/vite-plugin-ngp/actions/runs/50776913734)), and everything else on 14 December ([the run](https://github.com/push-based/vite-plugin-ngp/actions/runs/49340178483)), with the benchmark in the repo's `bench/` folder |
| Machines | GitHub's Ubuntu runners, 4 cores and 16 GB, one per app: an AMD EPYC 7763 for 100 components, an Intel Xeon 6975P-C for 1,000, an AMD EPYC 9V45 for 5,000, and an Intel Xeon 6975P-C for the builds of 21 December |
| Versions | Angular 22.3.2 and Vite 8.3.4. The plugin at release 22.3.0 for the builds, and on 14 December at commit `f3c606e`, which is 0.4.7 plus what merged since |
| Figures | Each shows the medians its table lists. The plugin's bar is violet, every other tool's gray |
| How | [What was measured](performance#what-was-measured) |
| Caveats | [Where these numbers are weak](performance#where-these-numbers-are-weak) |

## What was measured

Four toolchains, each with its own README's setup and nothing else, on the same apps, with the same Angular, plus a few variants of the plugin and Analog that each answer one question:

| Toolchain | Version | Type-checks? |
|---|---|---|
| vite-plugin-ngp | 22.3.0, and `f3c606e` on 14 December | yes, with [`typeChecker: 'tsrs'`](type-checking#checking-with-tsrs): in a background process in dev, and before `vite build` finishes |
| vite-plugin-ngp, `typeChecker: 'tsgo'` | `f3c606e`, 14 December only | yes, with `tsgo`, the plugin's default |
| Angular CLI, `ng serve` and `ng build` | `@angular/build` 22.3.0 | yes, always |
| Analog, `@analogjs/vite-plugin-angular` | 2.8.2-beta.1, with a one-line patch (see [below](performance#where-these-numbers-are-weak)) | not by default: `disableTypeChecking` is on. Its builds were also measured with it off |
| `@oxc-angular/vite` ⚠︎ | 0.0.41 | no, by design |

- **The apps.** Generated Angular CLI workspaces of 100, 1,000 and 5,000 components, the same ones the [ngp benchmark](https://github.com/push-based/ng-hybrid-preprocessor-bench) uses: standalone components with signals, control flow, `@defer`, pipes and directives, half of them with external templates.
- **Vite.** The three Vite plugins ran on Vite 8.3.4.
- **Samples.** Each start and build ran once to warm up, then 5 measured times. Each edit ran twice to warm up, then 10 measured times. The tables show medians. A number marked ±N% varied by more than 5% from run to run, as median absolute deviation.
- **Memory.** Recorded for every start, edit series and build: the resident memory of the tool's whole process tree, sampled every 100 ms. The [Memory](performance#memory) section has it.

### When a number counts

No number counts unless the app worked:

- **The page rendered.** The shell rendered every feature link and the first lazy route rendered its heading in headless Chrome, with no console errors, failed requests or exceptions.
- **The edit arrived and stuck.** An edit counts only once the new content is in the DOM and still there 800 ms later.
- **The build works.** A build counts only if it exits 0, boots from a static server without errors, renders, and renders the last lazy route after a router navigation.

Every check passed for every toolchain on every app. The one failure, in an earlier run, was Analog with its opt-in HMR turned on, described under [Template edits](performance#template-edits).

## Starting the dev server

From starting the process to the first contentful paint of the rendered app.

![Cold start to first contentful paint: medians of 5 runs per tool and app, GitHub's runners, 14 December 2026.](charts/dev-cold.svg)

| Toolchain | 100 | 1,000 | 5,000 |
|---|---:|---:|---:|
| vite-plugin-ngp | 1.26 s | 1.19 s | 2.57 s |
| vite-plugin-ngp, `typeChecker: 'tsgo'` | 1.24 s | 1.19 s | 2.64 s |
| `ng serve` | 4.90 s | 11.5 s | 42.2 s |
| Analog | 2.57 s | 3.26 s | 9.01 s |
| `@oxc-angular/vite` ⚠︎ | 814 ms | 881 ms | 2.35 s |

That's a cold start: every cache the toolchain keeps was deleted first. A restart keeps those caches, and is what you do every morning:

![Restart to first contentful paint, with the caches kept: medians of 5 runs.](charts/dev-warm.svg)

| Toolchain | 100 | 1,000 | 5,000 |
|---|---:|---:|---:|
| vite-plugin-ngp | 864 ms | 746 ms | 1.16 s |
| vite-plugin-ngp, `typeChecker: 'tsgo'` | 893 ms | 748 ms | 1.18 s |
| `ng serve` | 4.63 s | 11.2 s | 38.7 s |
| Analog | 2.25 s | 2.86 s | 7.65 s |
| `@oxc-angular/vite` ⚠︎ | 535 ms | 501 ms | 896 ms |

- **`ng serve` and Analog compile the whole program before the first page.** vite-plugin-ngp compiles only what the first page imports.
- **At 5,000 components the plugin is 16 times faster than `ng serve` cold, and 33 times faster on a restart.** The CLI's cache barely helps a restart: 38.7 against 42.2 seconds. Against Analog, the plugin is 3.5 times faster cold and 6.6 times on a restart.
- **Most of the 1.4 seconds between the plugin's cold start and its restart is Vite pre-bundling Angular's packages**, which a restart skips.
- **The type-check doesn't hold up the first page.** With it off, the cold start at 5,000 components was 2.55 seconds against 2.57, and `tsgo` and tsrs are within 0.1 seconds of each other at every size. The first check waits until the dev server has gone idle ([Type-checking](type-checking#what-you-see)).

## Template edits

From writing an external template to the new element in the page. "reload" means the toolchain reloaded the page to show it; every other edit updated the component in place. In brackets, the fastest edit.

![Template edit to the DOM: medians of 10 edits per tool and app, with the fastest edit marked by a ring.](charts/edit-template.svg)

| Toolchain | 100 | 1,000 | 5,000 |
|---|---:|---:|---:|
| vite-plugin-ngp | 70 ms (66 ms) | 63 ms (62 ms) | 73 ms ±6% (62 ms) |
| vite-plugin-ngp, `typeChecker: 'tsgo'` | 71 ms (67 ms) | 62 ms (60 ms) | 73 ms (69 ms) |
| `ng serve` | 270 ms (259 ms) | 780 ms (761 ms) | 3.42 s (3.27 s) |
| Analog, default | 355 ms (332 ms), reload | 929 ms (904 ms), reload | 4.40 s ±7% (3.80 s), reload |
| `@oxc-angular/vite` ⚠︎ | 12 ms ±8% (10 ms) | 8 ms ±7% (7 ms) | 10 ms ±5% (9 ms) |

- **The plugin updates a template in 63 to 73 ms at every size**, because an edit regenerates only the edited component's update.
- **`ng serve` rebuilds**, and takes 3.4 seconds at 5,000 components.
- **Analog reloads the page by default**, in 4.4 seconds at 5,000 components. Its opt-in component HMR didn't work on the generated apps.
- **`@oxc-angular/vite` updates in about 10 ms.** Most of the gap is a wait the plugin chooses: it holds a template update until 50 ms after the template was written, in case the same save also changes the component's class ([How it works](how-it-works#component-hmr)).

<details>
<summary>Analog with its HMR turned on</summary>

Analog's component HMR is off by default, and turning it on didn't work here, in a run on 16 October with the same Analog version. With `liveReload: true`, Analog logged an update for every template edit on the generated apps and the page never changed: the browser never asked for the component's new code. On a small hand-written app, this repo's demo app, which the bench also ran at the time, template edits did update in place, but a `.ts` edit that changed a class field was sent as an update instead of a reload, so the page kept the old value. Those were the only checks that failed, so `liveReload: true` has no row in the tables.

</details>

## `.ts` edits

Changing a signal's initial value in the first route's page component. Every toolchain reloads the page for this, because a class change can't be applied to a running component.

![.ts edit to the DOM: medians of 10 edits, with the fastest edit marked by a ring.](charts/edit-ts.svg)

| Toolchain | 100 | 1,000 | 5,000 |
|---|---:|---:|---:|
| vite-plugin-ngp | 145 ms (131 ms) | 115 ms (107 ms) | 226 ms (187 ms) |
| vite-plugin-ngp, `typeChecker: 'tsgo'` | 147 ms (135 ms) | 113 ms (108 ms) | 352 ms ±14% (250 ms) |
| `ng serve` | 375 ms (357 ms) | 880 ms (861 ms) | 3.69 s (3.58 s) |
| Analog | 336 ms (328 ms) | 915 ms (878 ms) | 4.24 s ±9% (3.72 s) |
| `@oxc-angular/vite` ⚠︎ | 123 ms (118 ms) | 98 ms (91 ms) | 145 ms ±5% (137 ms) |

The reload includes fetching and running every module the page needs again. The plugin is 17 to 81 ms behind `@oxc-angular/vite` here, and 16 times faster than `ng serve` at 5,000 components. With `tsgo` its `.ts` edit at 5,000 components took 352 ms with a wide spread, against 226 with tsrs.

## Type errors in the dev server

Only vite-plugin-ngp and `ng serve` type-check in the dev server. This times planting a template type error until the terminal names it, and then removing it until the terminal reports the app clean. The plugin is here twice: with tsrs, and with `tsgo`, its default.

| Toolchain | 100 | 1,000 | 5,000 |
|---|---:|---:|---:|
| vite-plugin-ngp, error shown | 397 ms | 468 ms | 894 ms |
| vite-plugin-ngp, error cleared | 396 ms | 463 ms | 924 ms |
| with `tsgo`, error shown | 482 ms | 675 ms | 1.94 s |
| with `tsgo`, error cleared | 477 ms | 670 ms | 1.93 s |
| `ng serve`, error shown | 245 ms | 698 ms | 3.19 s |
| `ng serve`, error cleared | 259 ms | 755 ms | 3.35 s |

- **On the smallest app `ng serve` reports first**, because the plugin waits 300 ms after an edit before it checks.
- **From 1,000 components the plugin reports first**: at 5,000, in 0.9 seconds with tsrs and 1.9 with `tsgo`, where `ng serve` takes 3.2.
- **tsrs halves the wait at 5,000 components** against `tsgo`. On the small app the two are within 90 ms, because there the 300 ms wait is most of the time.
- **Neither holds up the page**: the template update arrives in about 70 ms, and the type error after it.

## Production builds

From starting `vite build` or `ng build` to the process exiting, with caches deleted first. The plugin's output cache was off, `cache: false`, and Analog ran twice: by default, without type-checking, and with `disableTypeChecking: false`. Every build in the figure and the first table ran on one runner on 21 December.

![Production build, process start to exit, at 5,000 components: type-checked builds, and builds without type-checking. Medians of 5 builds, one runner, 21 December 2026.](charts/build.svg)

| At 5,000 components | Type-checked | No type-check |
|---|---:|---:|
| vite-plugin-ngp, `cache: false` | 33.4 s | 28.9 s |
| `ng build` | 44.3 s | can't skip it |
| Analog | 44.3 s | 28.6 s |
| `@oxc-angular/vite` ⚠︎ | can't type-check | 3.81 s |
| vite-plugin-ngp, default: cache on | 35.8 s | |

- **Type-checked, the plugin takes a quarter less time than `ng build` and than Analog**: 33.4 seconds against 44.3 for each. Every one of its five builds was faster than every one of theirs.
- **The type-check costs Analog 15.7 seconds, and the plugin 4.5.** The plugin checks in a separate process, tsrs, while Rolldown builds; Analog's checks inside its compile.
- **Without type-checking the plugin and Analog tie**: 28.9 against 28.6 seconds, with the plugin's five builds between 28.4 and 29.2 and Analog's between 27.9 and 29.0.
- **`@oxc-angular/vite` builds 5,000 components in 3.8 seconds**, about 7.5 times faster than anything else, because its compiler is Rust from end to end. ngp's analyzer is Rust too, but its code generation is Angular's template compiler, in TypeScript.
- **By default the plugin keeps what a build compiled**, so the next build skips ngp's code generation, the linker and the build optimizer for every unchanged module ([How it works](how-it-works#reusing-output-between-builds)). Writing that cache cost the cold build 2.4 seconds here, 35.8 against 33.4. The bench deletes every cache before every build, so it doesn't measure what the cache saves the build after.

The 14 December run built the two smaller apps too, each on a runner of its own, with the plugin's cache on when it type-checked:

| Toolchain | 100 | 1,000 |
|---|---:|---:|
| vite-plugin-ngp, cache on | 2.66 s | 8.59 s |
| vite-plugin-ngp, `typeCheck: false`, `cache: false` | 2.27 s | 6.75 s |
| `ng build` | 4.68 s | 11.3 s |
| Analog, default | 3.55 s | 7.51 s |
| `@oxc-angular/vite` ⚠︎ | 570 ms | 1.04 s |

- **On the smaller apps the plugin is faster than Analog without type-checking**, by 1.3 seconds at 100 components and 0.8 at 1,000, and faster than `ng build` with it, even with the cache write.

<details>
<summary>Where a build's time goes</summary>

In a build of the 5,000-component app without type-checking, profiled on a laptop on 16 October 2026, 14.6 of 16.6 seconds went to transforming modules, most of it ngp's code generation, and Rolldown's rendering and minifying took the remaining 2. That profile is older than the runner numbers above and hasn't been repeated on a runner.

</details>

## Bundle size

All the JavaScript a build writes, and the initial part: what `index.html` loads plus everything it imports statically, before any lazy route. Gzip at level 9, per file. The figures show the gzipped sizes; the table has the raw ones too. From the 14 December run.

![All the JavaScript a production build writes, gzipped, per tool and app: the output of the last of the 5 measured builds.](charts/bundle.svg)

![The initial JavaScript, gzipped: what the browser downloads before any lazy route.](charts/bundle-initial.svg)

| App | Toolchain | All JS | gzip | Initial JS | gzip |
|---|---|---:|---:|---:|---:|
| 100 | vite-plugin-ngp | 426 kB | 127 kB | 235 kB | 72 kB |
| 100 | `ng build` | 424 kB | 129 kB | 250 kB | 78 kB |
| 100 | Analog | 425 kB | 127 kB | 235 kB | 72 kB |
| 100 | `@oxc-angular/vite` ⚠︎ | 502 kB | 132 kB | 346 kB | 105 kB |
| 1,000 | vite-plugin-ngp | 2,020 kB | 526 kB | 249 kB | 76 kB |
| 1,000 | `ng build` | 1,996 kB | 523 kB | 254 kB | 78 kB |
| 1,000 | Analog | 2,008 kB | 522 kB | 249 kB | 76 kB |
| 1,000 | `@oxc-angular/vite` ⚠︎ | 1,965 kB | 383 kB | 360 kB | 110 kB |
| 5,000 | vite-plugin-ngp | 9,299 kB | 2,341 kB | 315 kB | 97 kB |
| 5,000 | `ng build` | 9,082 kB | 2,271 kB | 271 kB | 81 kB |
| 5,000 | Analog | 9,239 kB | 2,324 kB | 316 kB | 98 kB |
| 5,000 | `@oxc-angular/vite` ⚠︎ | 8,574 kB | 1,506 kB | 425 kB | 129 kB |

- **The plugin's output is within about 3% of `ng build`'s in total, gzipped, at every size**, because it runs the CLI's build optimizer on Angular's own compiler output.
- **At 5,000 components its initial JavaScript is 16 kB larger gzipped than `ng build`'s.** Analog's is the same size as the plugin's, and both bundle with Rolldown, so that's likely Rolldown's chunking rather than the compiler.
- **`@oxc-angular/vite`'s total looks a third smaller at 5,000 components, and that's not a saving.** Its build doesn't give `@defer` blocks their own chunks: the deferred component's code sits in its route's chunk, so the build writes 892 files where the plugin writes 1,884, and fewer, larger files compress better. Its initial JavaScript is 33–46% larger than the plugin's, gzipped.

## Memory

The resident memory of each toolchain's processes, summed over its process tree and sampled every 100 ms: the Vite or CLI process plus what it spawned, which is esbuild, the type-checker, Sass's Dart VM and worker processes, depending on the tool. Shared pages count once per process, so a sum is an upper bound. It's what `top` would add up, and the number a laptop runs out of. Headless Chrome isn't in it.

![Dev server memory after a restart, once the page had rendered and settled: medians of 5 runs.](charts/memory-dev.svg)

What the dev server held once the page had rendered after a restart, and in brackets its peak between the process start and that point:

| Toolchain | 100 | 1,000 | 5,000 |
|---|---:|---:|---:|
| vite-plugin-ngp | 372 MB (406 MB peak) | 609 MB (609 MB peak) | 1,004 MB (1,004 MB peak) |
| vite-plugin-ngp, `typeChecker: 'tsgo'` | 376 MB (452 MB peak) | 604 MB (604 MB peak) | 1,009 MB (1,009 MB peak) |
| `ng serve` | 755 MB (755 MB peak) | 1.71 GB (1.71 GB peak) | 5.26 GB (5.26 GB peak) |
| Analog | 471 MB (471 MB peak) | 627 MB (627 MB peak) | 1.45 GB (1.45 GB peak) |
| `@oxc-angular/vite` ⚠︎ | 264 MB (264 MB peak) | 304 MB (304 MB peak) | 386 MB (386 MB peak) |

After the edit series, 24 template and `.ts` edits in one session, and in brackets the peak during them:

| Toolchain | 100 | 1,000 | 5,000 |
|---|---:|---:|---:|
| vite-plugin-ngp | 356 MB (430 MB peak) | 636 MB (760 MB peak) | 1.86 GB (2.21 GB peak) |
| vite-plugin-ngp, `typeChecker: 'tsgo'` | 367 MB (475 MB peak) | 635 MB (909 MB peak) | 2.20 GB (2.97 GB peak) |
| `ng serve` | 908 MB (908 MB peak) | 2.26 GB (2.27 GB peak) | 5.62 GB (5.67 GB peak) |
| Analog | 786 MB (786 MB peak) | 1.36 GB (2.37 GB peak) | 2.38 GB (3.23 GB peak) |
| `@oxc-angular/vite` ⚠︎ | 243 MB (263 MB peak) | 288 MB (314 MB peak) | 376 MB (410 MB peak) |

A cold start peaks higher for every tool, because Vite's pre-bundling and the CLI's first compile run then: 1.55 GB for the plugin at 5,000 components, 5.44 GB for `ng serve`, 2.16 GB for Analog and 1.04 GB for `@oxc-angular/vite`.

![Peak memory of a production build at 5,000 components, type-checked and without type-checking: medians of 5 builds, one runner, 21 December 2026.](charts/memory-build.svg)

| At 5,000 components | Type-checked | No type-check |
|---|---:|---:|
| vite-plugin-ngp, `cache: false` | 4.94 GB | 4.40 GB |
| `ng build` | 4.40 GB | can't skip it |
| Analog | 3.94 GB | 3.49 GB |
| `@oxc-angular/vite` ⚠︎ | can't type-check | 1.64 GB |

- **The dev server is where the difference is.** `ng serve` holds the whole compiled program: 5.3 GB after a restart at 5,000 components, and 5.6 GB after the edits.
- **The plugin holds what the browser has asked for**: 1.0 GB after a restart at 5,000 components, less than Analog's 1.5 GB for the same page without a type-checker, and 1.9 GB after the edits where Analog holds 2.4.
- **`tsgo` costs more memory during edits**: the same edits peak at 3.0 GB with `tsgo` against 2.2 with tsrs.
- **The plugin's builds hold the most.** Type-checked, it peaks at 4.9 GB against 4.4 for `ng build` and 3.9 for Analog. tsrs is 0.4 GB of that, and the plugin's Node process alone is 4.5 GB. Without type-checking it's 4.4 GB against Analog's 3.5.
- **`@oxc-angular/vite` holds under 0.4 GB in the dev server at every size**, with no type-checker and a compiler that keeps no program.

## What it adds up to

- **If your app is large and you use `ng serve`**, the dev server is where the plugin changes the most: a dev server that's ready in under 3 seconds instead of 40, template edits in 73 ms instead of 3.4 seconds, and a fifth of the memory, with type-checking kept.
- **If you use Analog**, the plugin starts 3.5 times faster at 5,000 components and updates templates in place by default, where Analog reloads. A type-checked build takes a quarter less time; without type-checking, the two build at the same speed.
- **Builds improve less than the dev server**: a quarter less time than `ng build`, with the same output size, at about half a gigabyte more peak memory.
- **Checking with tsrs instead of `tsgo`** halves the wait for a type error on a large app and lowers the memory during edits. It's opt-in, and pre-1.0 ([Type-checking](type-checking#checking-with-tsrs)).
- **`@oxc-angular/vite` beats the plugin on every time and memory figure here.** What you give up for that is Angular's own compiler, type-checking, and code-splitting for `@defer`. The plugin's output is Angular's compiler's output, byte for byte the same as a full ngp build.

## Where these numbers are weak

- **Four-core runners, a different CPU per app.** Each app size ran on its own runner, and the build run on another, so a column of a table compares toolchains on one machine, and a row across app sizes doesn't show how a tool grows with the app. Shared runners also vary from run to run: the plugin's default build at 5,000 components took 36.9 seconds on 14 December and 35.8 on 21 December, on different CPUs.
- **The plugin checks with tsrs here, not its default.** tsrs is opt-in and pre-1.0. With `tsgo`, the tables that list it show the dev server; a type-checked build with `tsgo` and the cache off wasn't measured, and with the cache on it took 39.7 seconds on 14 December against 36.9 with tsrs.
- **`ng build` kept its cache on.** It writes `.angular/cache` during a cold build by default, as the plugin writes its output cache, and the bench didn't turn the CLI's off. The plugin's builds in the first table had theirs off.
- **Cold builds only.** Every cache was deleted before every build, so the second build of the day, where the plugin's cache and the CLI's pay off, wasn't measured.
- **Generated apps.** They're realistic in shape, but they're not your app: no third-party libraries beyond Angular, no large stylesheets, a global stylesheet of a few lines. None of them is hand-written. [Benchmarks on real apps](benchmarks) has nine open-source apps, up to 1,162 components.
- **Cold means the toolchains' caches, not the operating system's.** The file system cache was warm for every run. A first start after a reboot would be slower for everyone.
- **One kind of edit each.** Adding an element to a template, and changing a string in a class. An edit that adds an import or a new component can cost more, and wasn't measured.
- **Linux only.** The runners are Ubuntu. On macOS, Vite's file watcher reports a write after either about 10–35 ms or about 113 ms, unpredictably, so every Vite toolchain's edits there take up to 100 ms longer some of the time. That was measured on a laptop in October 2026, not here.
- **Memory is an upper bound.** Resident set sizes summed over processes count shared pages more than once, and a 100 ms sample can miss a shorter peak.
- **Analog was patched.** Its latest stable release, 2.8.1, can't build on Angular 22.3: its build optimizer calls a private `@angular/build` API that now needs an initialization call. 2.8.2-beta.1 adds that call, behind a version check that reads Angular's prerelease version as `NaN` and so still fails. A one-line `parseInt` patch fixes the check. On a stable Angular release, the beta should work unpatched. Not measured.
- **`@oxc-angular/vite` targets Angular 22.2.2.** It doesn't use Angular's compiler, so the Angular version only matters at runtime here, and every app rendered and passed every check.

## Run it yourself

The harness is in `bench/` in the repo, with a [README](https://github.com/push-based/vite-plugin-ngp/tree/main/bench) on how to run it: one command sets up the apps, one runs the benchmark, one prints these tables from its result files, and one draws the figures. The `bench-generated` workflow runs it on GitHub's runners. The result files behind this page are in `bench/results/`, `2026-12-14-runner-standalone-*.json` and `2026-12-21-runner-builds-5000.json`, with the machine, versions, commit and load average of every sample.
