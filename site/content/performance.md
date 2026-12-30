---
title: Performance
description: How fast vite-plugin-ngp starts, updates and builds Angular apps of 100 to 5,000 components next to ng serve, Analog and @oxc-angular/vite, and the memory used.
---

# Performance

![At 5,000 components, the largest generated app: medians from the tables below, on GitHub's 4-core runners in December 2026. Each metric has its own scale, the tools' bars start from the same edge, and a shorter bar is better. The last column is how many times lower the plugin's median is than the Angular CLI's.](charts/glance.svg)

Generated Angular apps of 100 to 5,000 components, under four toolchains, on GitHub's 4-core runners on 21 December 2026, on Angular 22.3.2. At 5,000 components, from the medians in the tables below:

| At 5,000 components | vite-plugin-ngp | Angular CLI | Analog | `@oxc-angular/vite` ⚠︎ |
|---|---:|---:|---:|---:|
| [Dev server, cold start](performance#starting-the-dev-server) | 2.54 s | 44.7 s | 9.27 s | 2.25 s |
| [Dev server, restart](performance#starting-the-dev-server) | 1.16 s | 42.2 s | 7.75 s | 869 ms |
| [Template edit](performance#template-edits) | 73 ms | 3.58 s | 4.40 s ±7%, reload | 11 ms ±10% |
| [Production build](performance#production-builds), type-checked | 23.9 s | 46.3 s | 46.2 s | can't type-check |
| [Production build](performance#production-builds), no type-check | 22.9 s | can't skip it | 29.7 s | 3.93 s |
| [Dev server memory](performance#memory), restarted | 964 MB | 5.39 GB | 1.44 GB | 399 MB |

- **The dev server is where the plugin changes most.** It shows the first page 2.5 seconds after you start it, where `ng serve` takes 45 seconds, and 1.2 seconds after a restart, where `ng serve` takes 42. A template edit reaches the page in 73 ms, where `ng serve` takes 3.6 seconds and Analog reloads the page in 4.4.
- **It holds under a fifth of the memory.** Once the page is up after a restart, the plugin's dev server holds 1.0 GB where `ng serve` holds 5.4 GB.
- **A type-checked production build takes half the time** of `ng build` and of Analog with its type-check on: 23.9 seconds against 46.3 and 46.2.
- **Without type-checking, its build takes 23% less time than Analog's**: 22.9 seconds against 29.7, and every one of its five builds was faster than every one of Analog's.
- **`@oxc-angular/vite` is faster and lighter at everything**, but it uses its own compiler instead of Angular's, can't type-check, and its builds don't split `@defer` blocks into their own chunks.

> [!NOTE]
> The plugin here is the `22.3.x` branch at commit `3a497f6`: release 22.3.0 plus the four build changes of 21 December ([Changelog](changelog)). It checks types with [tsrs](type-checking#checking-with-tsrs), which you turn on and install yourself; its default is `tsgo`, which the tables list too. In the table above its production builds ran with its output cache off, `cache: false`, so a cold build doesn't also write a cache it never reads; [Production builds](performance#production-builds) has the default too. Each app size ran on a runner of its own, with a different CPU, so compare toolchains within one column, not one app size with another. Earlier on 21 December this page showed release 22.3.0's builds, 33.4 s type-checked and 28.9 s without; the result files of every earlier run are still in `bench/results/`.

> [!WARNING]
> ⚠︎ marks `@oxc-angular/vite` in every table and figure. It's an experiment, not a tool to move an app to: VoidZero built it to show that Angular could compile in Rust, and the launch post called it "an experiment for research purposes". It's missing features Angular's compiler has, such as giving `@defer` blocks their own chunks. It passed every check on these generated apps, but don't expect a real app to behave as it does under `ng build`, and its README says it's "actively seeking maintainers", so don't count on fixes. Read its numbers as what a compiler written in Rust can reach, not as a tool you can rely on. [Comparison](comparison#maturity-and-installing-it) has more.

This page is for you if you're deciding whether to try vite-plugin-ngp instead of the Angular CLI or Analog, and want to know what you'd gain and what you'd give up. The apps here are generated; [Benchmarks on real apps](benchmarks) measures nine open-source apps against their own build tool on the same kind of runner.

| | |
|---|---|
| Measured | 21 December 2026, in [one run](https://github.com/push-based/vite-plugin-ngp/actions/runs/50843340837) of the benchmark in the repo's `bench/` folder |
| Machines | GitHub's Ubuntu runners, 4 cores and 16 GB, one per app: an AMD EPYC 9V74 for 100 components, an AMD EPYC 9V45 for 1,000 and an Intel Xeon 6975P-C for 5,000 |
| Versions | Angular 22.3.2 and Vite 8.3.4. The plugin at commit `3a497f6` on `22.3.x`, which is release 22.3.0 plus the four build changes of 21 December |
| Figures | Each shows the medians its table lists. The plugin's bar is violet, every other tool's gray |
| How | [What was measured](performance#what-was-measured) |
| Caveats | [Where these numbers are weak](performance#where-these-numbers-are-weak) |

## What was measured

Four toolchains, each with its own README's setup and nothing else, on the same apps, with the same Angular, plus a few variants of the plugin and Analog that each answer one question:

| Toolchain | Version | Type-checks? |
|---|---|---|
| vite-plugin-ngp | `3a497f6` | yes, with [`typeChecker: 'tsrs'`](type-checking#checking-with-tsrs): in a background process in dev, and before `vite build` finishes |
| vite-plugin-ngp, `typeChecker: 'tsgo'` | `3a497f6` | yes, with `tsgo`, the plugin's default |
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

![Cold start to first contentful paint: medians of 5 runs per tool and app, GitHub's runners, 21 December 2026.](charts/dev-cold.svg)

| Toolchain | 100 | 1,000 | 5,000 |
|---|---:|---:|---:|
| vite-plugin-ngp | 952 ms | 1.18 s | 2.54 s |
| vite-plugin-ngp, `typeChecker: 'tsgo'` | 947 ms | 1.21 s | 2.55 s |
| `ng serve` | 3.63 s | 11.2 s ±6% | 44.7 s |
| Analog | 1.90 s | 3.17 s | 9.27 s |
| `@oxc-angular/vite` ⚠︎ | 598 ms | 936 ms | 2.25 s |

That's a cold start: every cache the toolchain keeps was deleted first. A restart keeps those caches, and is what you do every morning:

![Restart to first contentful paint, with the caches kept: medians of 5 runs.](charts/dev-warm.svg)

| Toolchain | 100 | 1,000 | 5,000 |
|---|---:|---:|---:|
| vite-plugin-ngp | 680 ms | 716 ms | 1.16 s |
| vite-plugin-ngp, `typeChecker: 'tsgo'` | 686 ms | 724 ms | 1.16 s |
| `ng serve` | 3.42 s | 11.0 s | 42.2 s |
| Analog | 1.70 s | 2.71 s | 7.75 s |
| `@oxc-angular/vite` ⚠︎ | 429 ms | 490 ms | 869 ms |

- **`ng serve` and Analog compile the whole program before the first page.** vite-plugin-ngp compiles only what the first page imports.
- **At 5,000 components the plugin is 18 times faster than `ng serve` cold, and 36 times faster on a restart.** The CLI's cache barely helps a restart: 42.2 against 44.7 seconds. Against Analog, the plugin is 3.6 times faster cold and 6.7 times on a restart.
- **Most of the 1.4 seconds between the plugin's cold start and its restart is Vite pre-bundling Angular's packages**, which a restart skips.
- **The type-check doesn't hold up the first page.** With it off, the cold start at 5,000 components was 2.55 seconds against 2.54, and `tsgo` and tsrs are within 0.1 seconds of each other at every size. The first check waits until the dev server has gone idle ([Type-checking](type-checking#what-you-see)).

## Template edits

From writing an external template to the new element in the page. "reload" means the toolchain reloaded the page to show it; every other edit updated the component in place. In brackets, the fastest edit.

![Template edit to the DOM: medians of 10 edits per tool and app, with the fastest edit marked by a ring.](charts/edit-template.svg)

| Toolchain | 100 | 1,000 | 5,000 |
|---|---:|---:|---:|
| vite-plugin-ngp | 66 ms (62 ms) | 60 ms (59 ms) | 73 ms (68 ms) |
| vite-plugin-ngp, `typeChecker: 'tsgo'` | 66 ms (61 ms) | 61 ms (60 ms) | 75 ms ±7% (69 ms) |
| `ng serve` | 242 ms (234 ms) | 784 ms ±7% (718 ms) | 3.58 s (3.39 s) |
| Analog, default | 308 ms (291 ms), reload | 854 ms (826 ms), reload | 4.40 s ±7% (3.82 s), reload |
| `@oxc-angular/vite` ⚠︎ | 10 ms ±10% (8 ms) | 7 ms (7 ms) | 11 ms ±10% (9 ms) |

- **The plugin updates a template in 60 to 73 ms at every size**, because an edit regenerates only the edited component's update.
- **`ng serve` rebuilds**, and takes 3.6 seconds at 5,000 components.
- **Analog reloads the page by default**, in 4.4 seconds at 5,000 components. Its opt-in component HMR didn't work on the generated apps.
- **`@oxc-angular/vite` updates in about 10 ms.** Most of the gap was a wait the plugin chose: until 30 December 2026 it held every template update until 50 ms after the template was written, in case the same save also changed the component's class. Now it only holds one that reads a member the class doesn't have ([How it works](how-it-works#component-hmr)). These numbers are from before that.

<details>
<summary>Analog with its HMR turned on</summary>

Analog's component HMR is off by default, and turning it on didn't work here, in a run on 16 October with the same Analog version. With `liveReload: true`, Analog logged an update for every template edit on the generated apps and the page never changed: the browser never asked for the component's new code. On a small hand-written app, this repo's demo app, which the bench also ran at the time, template edits did update in place, but a `.ts` edit that changed a class field was sent as an update instead of a reload, so the page kept the old value. Those were the only checks that failed, so `liveReload: true` has no row in the tables.

</details>

## `.ts` edits

Changing a signal's initial value in the first route's page component. Every toolchain reloads the page for this, because a class change can't be applied to a running component.

![.ts edit to the DOM: medians of 10 edits, with the fastest edit marked by a ring.](charts/edit-ts.svg)

| Toolchain | 100 | 1,000 | 5,000 |
|---|---:|---:|---:|
| vite-plugin-ngp | 117 ms (110 ms) | 111 ms (104 ms) | 169 ms ±5% (159 ms) |
| vite-plugin-ngp, `typeChecker: 'tsgo'` | 117 ms (112 ms) | 117 ms ±5% (106 ms) | 250 ms ±35% (150 ms) |
| `ng serve` | 316 ms (307 ms) | 817 ms (793 ms) | 3.65 s (3.55 s) |
| Analog | 292 ms (287 ms) | 842 ms ±6% (776 ms) | 4.34 s ±9% (3.81 s) |
| `@oxc-angular/vite` ⚠︎ | 103 ms (99 ms) | 92 ms ±6% (85 ms) | 132 ms ±8% (121 ms) |

The reload includes fetching and running every module the page needs again. The plugin is 14 to 37 ms behind `@oxc-angular/vite` here, and 22 times faster than `ng serve` at 5,000 components. With `tsgo` its `.ts` edit at 5,000 components took 250 ms with a wide spread, from 150 ms up, against 169 with tsrs.

## Type errors in the dev server

Only vite-plugin-ngp and `ng serve` type-check in the dev server. This times planting a template type error until the terminal names it, and then removing it until the terminal reports the app clean. The plugin is here twice: with tsrs, and with `tsgo`, its default.

| Toolchain | 100 | 1,000 | 5,000 |
|---|---:|---:|---:|
| vite-plugin-ngp, error shown | 379 ms | 467 ms | 870 ms |
| vite-plugin-ngp, error cleared | 377 ms | 467 ms | 870 ms |
| with `tsgo`, error shown | 434 ms | 681 ms | 1.90 s |
| with `tsgo`, error cleared | 434 ms | 684 ms | 1.91 s |
| `ng serve`, error shown | 211 ms | 689 ms | 3.19 s |
| `ng serve`, error cleared | 224 ms | 730 ms | 3.41 s |

- **On the smallest app `ng serve` reports first**, because the plugin waits 300 ms after an edit before it checks.
- **From 1,000 components the plugin reports first with tsrs**: at 5,000, in 0.9 seconds, where `ng serve` takes 3.2. With `tsgo` it's level with `ng serve` at 1,000 components, 681 against 689 ms, and first at 5,000, in 1.9 seconds.
- **tsrs halves the wait at 5,000 components** against `tsgo`. On the small app the two are within 60 ms, because there the 300 ms wait is most of the time.
- **Neither holds up the page**: the template update arrives in about 70 ms, and the type error after it.

## Production builds

From starting `vite build` or `ng build` to the process exiting, with caches deleted first. Analog ran twice: by default, without type-checking, and with `disableTypeChecking: false`. The plugin's output cache was off, `cache: false`, in the first two tables, so every tool there does the same work; the third has its default. Every build of one app ran on one runner.

![Production build, process start to exit, at 5,000 components: type-checked builds, and builds without type-checking. Medians of 5 builds, one runner, 21 December 2026.](charts/build.svg)

Type-checked:

| Toolchain | 100 | 1,000 | 5,000 |
|---|---:|---:|---:|
| vite-plugin-ngp, `cache: false` | 1.66 s | 5.00 s | 23.9 s |
| `ng build` | 3.57 s | 9.88 s | 46.3 s |
| Analog, `disableTypeChecking: false` | 3.19 s | 9.76 s | 46.2 s |

Without type-checking:

| Toolchain | 100 | 1,000 | 5,000 |
|---|---:|---:|---:|
| vite-plugin-ngp, `typeCheck: false`, `cache: false` | 1.56 s | 4.79 s | 22.9 s |
| Analog, default | 2.66 s | 6.62 s | 29.7 s |
| `@oxc-angular/vite` ⚠︎ | 430 ms | 928 ms ±5% | 3.93 s |

- **Type-checked, the plugin takes about half the time of `ng build` and of Analog at every size**: at 5,000 components, 23.9 seconds against 46.3 and 46.2. Every one of its five builds was faster than every one of theirs, at each size.
- **The type-check costs Analog 16.5 seconds at 5,000 components, and the plugin 1.0.** The plugin checks in a separate process, tsrs, while Rolldown builds; Analog's checks inside its compile.
- **Without type-checking the plugin is 23% faster than Analog at 5,000 components**, 22.9 seconds against 29.7, with the plugin's five builds between 22.2 and 23.8 and Analog's between 28.4 and 30.0. At 1,000 components it's 28% faster and at 100, 41%.
- **Release 22.3.0 tied Analog here.** On a runner with the same CPU model that morning it built the 5,000-component app in 28.9 seconds without type-checking and 33.4 with, where Analog took 28.6 and 44.3. The difference is four changes to the build made that day, which the [Changelog](changelog) lists.
- **`@oxc-angular/vite` builds 5,000 components in 3.9 seconds**, about 6 times faster than the plugin, because its compiler is Rust from end to end. ngp's analyzer is Rust too, but its code generation is Angular's template compiler, in TypeScript.

The plugin's other settings, on the same runners:

| vite-plugin-ngp | 100 | 1,000 | 5,000 |
|---|---:|---:|---:|
| `tsgo`, cache on: the default | 1.78 s | 5.59 s | 27.4 s |
| tsrs, cache on | 1.70 s | 5.28 s | 25.2 s |
| tsrs, `cache: false` | 1.66 s | 5.00 s | 23.9 s |
| `typeCheck: false`, cache on | 1.64 s | 5.05 s | 24.5 s |
| `typeCheck: false`, `cache: false` | 1.56 s | 4.79 s | 22.9 s |

- **With its defaults, `tsgo` and the cache on, the plugin builds the 5,000-component app in 27.4 seconds**, two fifths less than `ng build`'s 46.3.
- **By default the plugin keeps what a build compiled**, so the next build skips ngp's code generation, the linker and the build optimizer for every unchanged module ([How it works](how-it-works#reusing-output-between-builds)). Writing that cache cost the cold build 1.3 to 1.6 seconds at 5,000 components. The bench deletes every cache before every build, so it doesn't measure what the cache saves the build after.
- **tsrs takes 2.2 seconds off the default build at 5,000 components**, 25.2 against 27.4.

<details>
<summary>Where a build's time goes</summary>

The same run built the 5,000-component app once more under Node's CPU profiler, for the plugin with `typeCheck: false` and `cache: false`, and for Analog's default. A profiled build runs slower than a timed one, so these are shares of the busiest thread's time, not seconds to compare with the tables.

- **The plugin's own code is under 2% of its build.** About half is Angular's template compiler, and a fifth is ngp's JavaScript, half of which is the calls into its native analyzer. The rest is the garbage collector, V8 and Rolldown's JavaScript side.
- **In Analog's build, TypeScript is 46%** and Angular's template compiler a quarter.
- **The plugin spends about 40% more time in Angular's template compiler than Analog does.** ngp parses every template a second time for its type-check block, whether or not the build checks types, which is the likely reason; that wasn't separated out.

</details>

## Bundle size

All the JavaScript a build writes, and the initial part: what `index.html` loads plus everything it imports statically, before any lazy route. Gzip at level 9, per file. The figures show the gzipped sizes; the table has the raw ones too. The plugin's bundles are the same bytes as release 22.3.0's.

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
| vite-plugin-ngp | 392 MB (425 MB peak) | 630 MB (630 MB peak) | 964 MB (964 MB peak) |
| vite-plugin-ngp, `typeChecker: 'tsgo'` | 391 MB (422 MB peak) | 632 MB (632 MB peak) | 977 MB (977 MB peak) |
| `ng serve` | 748 MB (748 MB peak) | 1.70 GB (1.70 GB peak) | 5.39 GB (5.39 GB peak) |
| Analog | 464 MB (464 MB peak) | 624 MB (624 MB peak) | 1.44 GB (1.44 GB peak) |
| `@oxc-angular/vite` ⚠︎ | 270 MB (270 MB peak) | 301 MB (301 MB peak) | 399 MB (400 MB peak) |

After the edit series, 24 template and `.ts` edits in one session, and in brackets the peak during them:

| Toolchain | 100 | 1,000 | 5,000 |
|---|---:|---:|---:|
| vite-plugin-ngp | 361 MB (451 MB peak) | 637 MB (758 MB peak) | 1.87 GB (2.22 GB peak) |
| vite-plugin-ngp, `typeChecker: 'tsgo'` | 351 MB (480 MB peak) | 633 MB (898 MB peak) | 1.85 GB (3.06 GB peak) |
| `ng serve` | 894 MB (895 MB peak) | 2.21 GB (2.21 GB peak) | 5.87 GB (6.07 GB peak) |
| Analog | 781 MB (781 MB peak) | 1.26 GB (2.38 GB peak) | 2.38 GB (3.23 GB peak) |
| `@oxc-angular/vite` ⚠︎ | 268 MB (274 MB peak) | 301 MB (329 MB peak) | 381 MB (409 MB peak) |

A cold start peaks higher for every tool, because Vite's pre-bundling and the CLI's first compile run then: 1.54 GB for the plugin at 5,000 components, 5.60 GB for `ng serve`, 2.14 GB for Analog and 1.04 GB for `@oxc-angular/vite`.

![Peak memory of a production build at 5,000 components, type-checked and without type-checking: medians of 5 builds, one runner, 21 December 2026.](charts/memory-build.svg)

| At 5,000 components | Type-checked | No type-check |
|---|---:|---:|
| vite-plugin-ngp, `cache: false` | 3.77 GB | 3.67 GB |
| `ng build` | 4.42 GB | can't skip it |
| Analog | 3.96 GB | 3.52 GB |
| `@oxc-angular/vite` ⚠︎ | can't type-check | 1.65 GB |
| vite-plugin-ngp, default: `tsgo`, cache on | 5.04 GB | |

- **The dev server is where the difference is.** `ng serve` holds the whole compiled program: 5.4 GB after a restart at 5,000 components, and 5.9 GB after the edits.
- **The plugin holds what the browser has asked for**: 1.0 GB after a restart at 5,000 components, less than Analog's 1.4 GB for the same page without a type-checker, and 1.9 GB after the edits where Analog holds 2.4.
- **`tsgo` costs more memory during edits**: the same edits peak at 3.1 GB with `tsgo` against 2.2 with tsrs.
- **Type-checked with tsrs, the plugin's build holds the least of the three**: 3.77 GB against 3.96 for Analog and 4.42 for `ng build`. tsrs is 0.4 GB of that, and the plugin's Node process 3.4 GB.
- **Without type-checking it holds 0.15 GB more than Analog**, 3.67 GB against 3.52.
- **With its defaults the plugin's build holds the most**, 5.04 GB: `tsgo` holds 1.2 GB of it where tsrs holds 0.4, and the cache write adds about 0.3 GB to the Node process.
- **`@oxc-angular/vite` holds 0.4 GB or less in the dev server at every size**, with no type-checker and a compiler that keeps no program.

## What it adds up to

- **If your app is large and you use `ng serve`**, the dev server is where the plugin changes the most: a dev server that's ready in under 3 seconds instead of 45, template edits in 73 ms instead of 3.6 seconds, and under a fifth of the memory, with type-checking kept.
- **If you use Analog**, the plugin starts 3.6 times faster at 5,000 components and updates templates in place by default, where Analog reloads. A type-checked build takes half the time, and a build without type-checking 23% less.
- **Builds improve less than the dev server**: half of `ng build`'s time with tsrs, and three fifths with the default `tsgo`, with the same output size. With tsrs a build holds 0.65 GB less than `ng build`; with `tsgo`, 0.6 GB more.
- **Checking with tsrs instead of `tsgo`** halves the wait for a type error on a large app, lowers the memory during edits, and takes 2 seconds and 0.9 GB off a 5,000-component build. It's opt-in, and pre-1.0 ([Type-checking](type-checking#checking-with-tsrs)).
- **`@oxc-angular/vite` beats the plugin on every time and memory figure here.** What you give up for that is Angular's own compiler, type-checking, and code-splitting for `@defer`. The plugin's output is Angular's compiler's output, byte for byte the same as a full ngp build.

## Where these numbers are weak

- **Four-core runners, a different CPU per app.** Each app size ran on its own runner, so a column of a table compares toolchains on one machine, and a row across app sizes doesn't show how a tool grows with the app. Shared runners also vary from run to run: Analog's default build at 5,000 components took 28.6 seconds in a run that morning and 29.7 in this one, on the same CPU model.
- **The plugin isn't a release.** It's the `22.3.x` branch at `3a497f6`, which is release 22.3.0 plus the four build changes of 21 December. Release 22.3.0 builds slower: 33.4 seconds type-checked and 28.9 without at 5,000 components, in that morning's run.
- **The plugin checks with tsrs here, not its default.** tsrs is opt-in and pre-1.0. The tables list `tsgo` beside it, for the dev server and for builds with the cache on; a type-checked build with `tsgo` and the cache off wasn't measured.
- **`ng build` kept its cache on.** It writes `.angular/cache` during a cold build by default, as the plugin writes its output cache, and the bench didn't turn the CLI's off. The plugin's builds in the first two tables had theirs off.
- **Cold builds only.** Every cache was deleted before every build, so the second build of the day, where the plugin's cache and the CLI's pay off, wasn't measured.
- **Generated apps.** They're realistic in shape, but they're not your app: no third-party libraries beyond Angular, no large stylesheets, a global stylesheet of a few lines. None of them is hand-written. [Benchmarks on real apps](benchmarks) has nine open-source apps, up to 1,162 components.
- **Cold means the toolchains' caches, not the operating system's.** The file system cache was warm for every run. A first start after a reboot would be slower for everyone.
- **One kind of edit each.** Adding an element to a template, and changing a string in a class. An edit that adds an import or a new component can cost more, and wasn't measured.
- **Linux only.** The runners are Ubuntu. On macOS, Vite's file watcher reports some writes later than others, so every Vite toolchain's edits there can take longer than these. How much wasn't measured on a runner.
- **Memory is an upper bound.** Resident set sizes summed over processes count shared pages more than once, and a 100 ms sample can miss a shorter peak.
- **Analog was patched.** Its latest stable release, 2.8.1, can't build on Angular 22.3: its build optimizer calls a private `@angular/build` API that now needs an initialization call. 2.8.2-beta.1 adds that call, behind a version check that reads Angular's prerelease version as `NaN` and so still fails. A one-line `parseInt` patch fixes the check. On a stable Angular release, the beta should work unpatched. Not measured.
- **`@oxc-angular/vite` targets Angular 22.2.2.** It doesn't use Angular's compiler, so the Angular version only matters at runtime here, and every app rendered and passed every check.

## Run it yourself

The harness is in `bench/` in the repo, with a [README](https://github.com/push-based/vite-plugin-ngp/tree/main/bench) on how to run it: one command sets up the apps, one runs the benchmark, one prints these tables from its result files, and one draws the figures. The `bench-generated` workflow runs it on GitHub's runners. The result files behind this page are in `bench/results/`, `2026-12-21-runner-22.3.x-standalone-*.json`, with the machine, versions, commit and load average of every sample.
