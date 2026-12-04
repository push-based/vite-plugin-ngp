---
title: Benchmarks on real apps
description: vite-plugin-ngp against the Angular CLI on Super Productivity and Nx on Ghostfolio, two open-source apps: time and memory, on GitHub's runners and a laptop.
---

# Benchmarks on real apps

![Each app on GitHub's 4-core runners on 2 December 2026: medians from the tables below, which also have the laptop's. Each row has its own scale, and a shorter bar is better. The last column is how many times lower the plugin's median is than the app's own CLI's.](charts/real-glance.svg)

On GitHub's 4-core runners, vite-plugin-ngp restarts Ghostfolio's dev server in 4.3 seconds where Nx takes 21, and Super Productivity's in 15 seconds where `ng serve` takes 27. A template edit reaches the page in 130 to 190 ms on both apps, in place, where the CLIs take 3.5 to 4.5 seconds. A production build takes 26 seconds against `ng build`'s 49 on Super Productivity, and 18 against Nx's 26 on Ghostfolio. Once the page has rendered after a restart, the plugin's dev server holds 0.9 GB on Ghostfolio and 1.8 GB on Super Productivity, where the CLIs hold 3.6 to 3.7 GB. The cold start of Super Productivity is where the plugin gains least: 21 seconds against 27.

This page is for you if the [Performance page](performance)'s generated apps left you asking what the plugin does to an app with Material, NgRx, a Sass design system and a dozen third-party libraries, and what it costs to get such an app running on it. Every number here was measured on 2 December 2026 with the benchmark in the repo's `bench/` folder, on Angular 22.3.2 and the plugin as it stood after its ngp moved to that release: on GitHub's Ubuntu runners in [one workflow run](https://github.com/push-based/vite-plugin-ngp/actions/runs/46858457522), at commit `fde397d`, and on a laptop the same morning. It replaces a run from 17 October on Angular `22.3.0-next.2`. Every time on this page is longer than it was then, for both tools, and [What moved since October](benchmarks#what-moved-since-october) says what's known about why. The last sections say how it was measured, what the two apps needed, and where these numbers are weak.

## What was measured

Two open-source apps, each at one commit, each under the plugin and under the CLI it's built with:

| App | Built with | Components | What's in it |
|---|---|---:|---|
| [Super Productivity](https://github.com/johannesjo/super-productivity), commit `65145cd` | Angular CLI 22.3.0: `ng serve`, `ng build --configuration production` | 252 | A to-do and time-tracking app. Angular Material, NgRx, ngx-translate, Dexie, Capacitor, a plugin system, three npm-workspace packages compiled from source, a service worker, typia for runtime validation, Sass everywhere. 1,462 TypeScript files in its program |
| [Ghostfolio](https://github.com/ghostfolio/ghostfolio), commit `204f0d8` | Nx 23.3.3 over the same Angular: `nx run client:serve:development-en`, `nx run client:build:production` | 157 | A wealth-management dashboard. Angular Material, Bootstrap's Sass, Chart.js, Ionic, ngx-markdown, 13 locales built from XLIFF, a service worker, a monorepo with `libs/` reached through tsconfig path aliases. 521 TypeScript files in the client's program |

Both apps have every `@angular/*` package pinned to `22.3.2`, the release the plugin's ngp is built from, and keep every other dependency where their lockfile had it, with two exceptions. The packages the Angular CLI releases (`@angular/cli`, `@angular/build`, `@angular-devkit/build-angular`, `@angular/pwa`) are `22.3.0`, the CLI's newest 22.3 release: it doesn't publish every framework patch. And Ghostfolio runs Nx 23.3.3 where its commit has 23.2.1, because Nx 23.2.1 can't start Angular CLI 22.3.0: it imports a path that `@angular-devkit/architect` no longer exports, and every `nx run` stops there. The plugin ran on Vite 8.3.4; each CLI ran from the app's own `node_modules`, as the app's `npm start` would run it.

The plugin's setup for each app is a `vite.config.ngp.mjs` written the way [Migrating from ng build](migrating-from-ng-build) says to, plus a root `index.html` with the stylesheet links and entry script the CLI injects. Nothing in either app changed, apart from one small patch each, described under [What the apps needed](benchmarks#what-the-apps-needed). The configs, the patches and the setup script are in the repo's [bench/real](https://github.com/push-based/vite-plugin-ngp/tree/main/bench/real).

## How it was measured

The harness is the one behind the Performance page, with memory added. For each app and tool, it measures:

| Metric | From | To |
|---|---|---|
| Dev server, cold start | spawning the dev server, with every cache the tool keeps deleted | the first contentful paint of the rendered app in headless Chrome |
| Dev server, restart | the same, keeping the caches the previous start wrote | the same |
| Template edit | writing an external template of the first page | the new element in the DOM, and whether the page reloaded to get it |
| `.ts` edit (Ghostfolio) | changing a string in the landing page's component class | the new text in the DOM |
| Production build | spawning the build, caches deleted | the process exiting, then a boot check and the bundle's size |
| Memory | every start, edit series and build | the peak resident memory of the tool's whole process tree, sampled every 100 ms; for a dev server also what it holds once the page has rendered and settled, and after the edits |

Memory is the sum of each process's resident set: the Vite or CLI process plus what it spawned, which is esbuild, the type-checker, Sass's Dart VM and worker processes, depending on the tool. Pages shared between processes count once per process, so the sum is an upper bound. It's what `top` would add up, and the number a laptop runs out of. Headless Chrome isn't in it.

No number counts unless the app worked. The gate for Super Productivity is its Today view with the side navigation and header rendered; for Ghostfolio, the landing page's heading and the header. No console error, failed request or uncaught exception may occur, with two exceptions the harness knows about: the 401 Ghostfolio's API answers a visitor's `/api/v1/user` with, and the 504 Vite gives a pre-bundled dependency it has just replaced before it reloads the page, in which case the harness times the page that stays. An edit counts once the new content is in the DOM and still there 800 ms later. A build counts if it exits 0 and boots from a static server without errors. The harness was also meant to check that the built app rendered and that a second lazy route rendered after a router navigation, Super Productivity's settings page and Ghostfolio's about page, but until 4 December 2026 a bug made both waits return at once without looking. The builds on this page were checked for errors only; the next run checks the rest. The dev-server and edit checks weren't affected.

Every check passed for both tools on both apps on the runners. On the laptop one sample didn't: the fourth of the plugin's five cold starts of Ghostfolio rendered the page, and Chrome reported no first contentful paint for it. One failed sample fails its series, so both tools' cold starts of Ghostfolio were run again 35 minutes later, all ten samples passed, and the laptop's Ghostfolio cold-start columns are from that second series. Why the paint entry was missing wasn't found.

Each start and build ran once to warm up, then 5 measured times; each edit twice to warm up, then 10 measured times, in one dev-server session. The tables show medians. A number marked ±N% varied by more than 5% from run to run, as median absolute deviation. Starts and builds ran in rounds, one tool after the other, so a drift in the machine lands on both.

Two things the harness does that a developer wouldn't: it runs Nx with its daemon off and `--skip-nx-cache`, so every start and build is its own process and no build is a cache hit, which costs Nx about a second of project-graph work per start; and it runs Ghostfolio against a stub API, because the client fetches `/api/v1/info` before it bootstraps and nothing renders without an answer. The stub serves a saved response from the public instance; both tools proxy `/api` to it the way the app's own `proxy.conf.json` proxies to the real API.

### The machines

| | GitHub Actions | Laptop |
|---|---|---|
| Machine | `ubuntu-latest`, 4 cores and 16 GB. Super Productivity's job landed on an Intel Xeon Platinum 8573C, Ghostfolio's on an AMD EPYC 7763 | Apple M4 Max, 16 cores, 64 GB, macOS 26.7 |
| Who else was on it | nobody | other development sessions, building and testing |
| Disk | the runner's | SSD |
| Node, Chrome | Node 26.12.0, Chrome 158 | Node 26.14.0, Chrome 158 |
| One app per | runner, in parallel | the same machine, one after the other |

The runners are the published numbers: nobody else was using them, and anyone with the repo can rerun the workflow. The laptop numbers show how the same comparison looks on a developer's machine with 4 times the cores, and they're noisier, because other sessions were working on it. Each sample waited for the 1-minute load average to drop below 6 and recorded it. It isn't the laptop the October numbers came from, which was an M2 Max.

## Starting the dev server

From starting the process to the first contentful paint of the rendered app, cold: every cache deleted first.

![Cold start, restart and production build on each app, on GitHub's runners: the plugin in violet, the app's own CLI in gray. Medians of 5 runs.](charts/real-waits.svg)

| Toolchain | Super Productivity, CI | Ghostfolio, CI | Super Productivity, laptop | Ghostfolio, laptop |
|---|---:|---:|---:|---:|
| vite-plugin-ngp | 21.3 s | 6.98 s | 7.11 s | 3.02 s |
| the app's own CLI | 27.4 s | 21.1 s | 11.6 s | 9.10 s |

A restart keeps the caches the previous start wrote, and is what you do every morning:

| Toolchain | Super Productivity, CI | Ghostfolio, CI | Super Productivity, laptop | Ghostfolio, laptop |
|---|---:|---:|---:|---:|
| vite-plugin-ngp | 15.2 s | 4.28 s | 6.36 s | 1.83 s |
| the app's own CLI | 27.2 s | 20.8 s | 11.3 s | 7.05 s |

Ghostfolio shows the pattern from the generated apps: the plugin compiles only what the landing page imports, so it's a third of Nx's cold start and a fifth to a quarter of its restart, on both machines. Nx's cache barely helps a restart, 20.8 seconds against 21.1, because its dev server builds the whole app before it serves anything, and that build is what takes the time. The plugin's server answers its first request after 0.4 to 0.7 seconds in every run; the rest is the browser pulling the page's modules through it.

Super Productivity gains less. On the runner the plugin's cold start is 21.3 seconds against `ng serve`'s 27.4, and the restart 15.2 against 27.2; on the laptop 7.1 against 11.6 and 6.4 against 11.3. What fills the plugin's start on four cores wasn't separated out, and the candidates are known: Vite pre-bundling the app's dependencies through Angular's linker, which is most of the plugin's cold start on the generated apps and which this app, with Material, the CDK, NgRx and Ionic, has far more of; and typia's TypeScript program for the bench's transformer, which took 2.4 seconds and 0.6 GB on a laptop when measured alone in October. A restart skips the pre-bundling. `ng serve` here is a JIT development build, as the app configures it: the CLI compiles no templates at all and leaves that to the browser, and its restart, 27.2 seconds, is no faster than its cold start.

## Editing

From writing a template of the first page to the new element in the page. "in place" means the component updated without a reload. In brackets, the fastest edit.

![Template and .ts edits on each app, on GitHub's runners: medians of 10 edits, with the fastest edit marked by a ring.](charts/real-edits.svg)

| Toolchain | Super Productivity, CI | Ghostfolio, CI | Super Productivity, laptop | Ghostfolio, laptop |
|---|---:|---:|---:|---:|
| vite-plugin-ngp | 189 ms ±25% (118 ms) | 131 ms (123 ms) | 108 ms ±27% (78 ms) | 147 ms (96 ms) |
| the app's own CLI | 4.45 s (4.17 s), reload | 3.49 s (3.37 s) | 1.40 s (1.31 s), reload | 664 ms (640 ms) |

The `.ts` edit, a string changed in the landing page's component class:

| Toolchain | Super Productivity, CI | Ghostfolio, CI | Super Productivity, laptop | Ghostfolio, laptop |
|---|---:|---:|---:|---:|
| vite-plugin-ngp | n/a | 585 ms ±23% (431 ms), reload | n/a | 237 ms ±11% (155 ms), reload |
| the app's own CLI | n/a | 3.80 s (3.72 s), reload | n/a | 753 ms (721 ms), reload |

The plugin's template edit lands in 108 to 189 ms on both apps and both machines, in place, keeping the page's state, and the fastest edits in 78 to 123 ms. That's the same flat number the generated apps gave at 100 and at 5,000 components, because an edit regenerates one component's update and nothing else. The CLIs rebuild the app first. `ng serve` on Super Productivity then reloads the page, 4.5 seconds on the runner, because a JIT build has no component HMR. Nx on Ghostfolio applies the update in place, but after a 3.5-second rebuild on the runner, 0.7 seconds on the laptop.

The `.ts` edit changes a testimonial string in Ghostfolio's landing page component. Every tool reloads the page for a class change: the plugin in 585 ms on the runner, Nx in 3.8 seconds. Super Productivity has no `.ts` edit because its Today view renders no string that lives in a component class; its text comes from translation files.

## Production builds

From starting `vite build` or the CLI's production build to the process exiting, with caches deleted first. Both sides do the whole job: compile, type-check, bundle, minify, write the service worker's manifest, and for Ghostfolio write 14 locales.

| Toolchain | Super Productivity, CI | Ghostfolio, CI | Super Productivity, laptop | Ghostfolio, laptop |
|---|---:|---:|---:|---:|
| vite-plugin-ngp | 25.7 s | 18.3 s | 11.0 s | 8.18 s |
| the app's own CLI | 48.6 s | 26.4 s | 20.3 s | 10.4 s |

Both builds type-check: the plugin with TypeScript 7 in a child process, the CLIs with TypeScript 6 inside their compiler. On Super Productivity the plugin builds in 26 seconds against `ng build`'s 49 on the runner, and 11 against 20 on the laptop. On Ghostfolio the gap is smaller, 18 against 26 on the runner and 8.2 against 10.4 on the laptop, and the two builds aren't quite the same job: Nx's `browser-esbuild` builder bundles and then translates its output 14 times, and so does the plugin's `i18n` option, but the plugin also writes the service worker's manifest for each of the 14 folders through the bench's helper where the CLI does it once, in process.

## Bundle size

All the JavaScript a build writes for one locale, and the initial part: what `index.html` loads plus everything it imports statically, before any lazy route. Gzip at level 9, per file. The figure shows the gzipped sizes; the table has the raw ones and the CSS too.

![JavaScript a production build writes for each app, gzipped, on GitHub's runners: all of it, and the initial part, the plugin in violet and the app's own CLI in gray.](charts/real-bundle.svg)

| App | Toolchain | All JS | gzip | Initial JS | gzip | CSS |
|---|---|---:|---:|---:|---:|---:|
| Super Productivity | vite-plugin-ngp | 8,518 kB | 2,335 kB | 4,587 kB | 1,261 kB | 530 kB |
| Super Productivity | the app's own CLI | 9,240 kB | 2,474 kB | 5,082 kB | 1,319 kB | 502 kB |
| Ghostfolio | vite-plugin-ngp | 4,710 kB | 1,267 kB | 3,166 kB | 805 kB | 119 kB |
| Ghostfolio | the app's own CLI | 4,193 kB | 1,193 kB | 2,418 kB | 661 kB | 124 kB |

Super Productivity's build comes out 8% smaller under the plugin, raw, and 6% smaller gzipped, with a smaller initial bundle too. Ghostfolio's comes out 12% larger raw and 6% larger gzipped, and its initial JavaScript is 31% larger raw, 22% gzipped. That wasn't investigated. The Performance page found the same direction at 5,000 generated components and put it down to Rolldown's chunking, which pulls code that several lazy routes share into the initial chunks where the CLI's esbuild leaves it in a shared lazy chunk; the same explanation would fit here, and it's an inference, not a measurement. Both outputs booted without errors in every run; whether they rendered a lazy route wasn't checked, as [How it was measured](benchmarks#how-it-was-measured) says. The plugin's sizes are within half a percent of October's. The CLIs' output got smaller on both apps, by 3 to 5% gzipped, so the plugin's lead on Super Productivity shrank and its deficit on Ghostfolio grew.

## Memory

The resident memory of each tool's processes, summed over its process tree.

![Memory on GitHub's runners: what each tool's dev server held after a restart and after the edits, and a build's peak. Medians of 5 runs.](charts/real-memory.svg)

### Dev server, cold start

The peak between process start and the rendered page, and in brackets what the server held once the page had rendered and settled.

| Toolchain | Super Productivity, CI | Ghostfolio, CI | Super Productivity, laptop | Ghostfolio, laptop |
|---|---:|---:|---:|---:|
| vite-plugin-ngp | 2.56 GB (2.31 GB settled) | 1.89 GB (1.89 GB settled) | 2.75 GB (2.68 GB settled) | 3.04 GB (2.70 GB settled) |
| the app's own CLI | 3.59 GB (3.55 GB settled) | 3.62 GB (3.61 GB settled) | 3.93 GB (3.93 GB settled) | 3.60 GB (3.60 GB settled) |

### Dev server, restart

| Toolchain | Super Productivity, CI | Ghostfolio, CI | Super Productivity, laptop | Ghostfolio, laptop |
|---|---:|---:|---:|---:|
| vite-plugin-ngp | 1.84 GB (1.83 GB settled) | 1.13 GB (910 MB settled) | 1.95 GB (1.93 GB settled) | 1.21 GB (970 MB settled) |
| the app's own CLI | 3.58 GB (3.56 GB settled) | 3.67 GB (3.66 GB settled) | 3.50 GB (3.44 GB settled) | 2.45 GB (2.45 GB settled) |

### Dev server, after the edits

What the server held after the edit series, 24 edits in one session, and in brackets its peak during them.

| Toolchain | Super Productivity, CI | Ghostfolio, CI | Super Productivity, laptop | Ghostfolio, laptop |
|---|---:|---:|---:|---:|
| vite-plugin-ngp | 1.77 GB (2.84 GB peak) | 989 MB (1.22 GB peak) | 1.88 GB (2.34 GB peak) | 835 MB (1.17 GB peak) |
| the app's own CLI | 3.96 GB (3.96 GB peak) | 3.80 GB (4.16 GB peak) | 3.51 GB (3.57 GB peak) | 2.38 GB (2.59 GB peak) |

### Production build

The peak during the build.

| Toolchain | Super Productivity, CI | Ghostfolio, CI | Super Productivity, laptop | Ghostfolio, laptop |
|---|---:|---:|---:|---:|
| vite-plugin-ngp | 4.12 GB | 2.47 GB | 4.14 GB | 2.56 GB |
| the app's own CLI | 4.09 GB | 3.07 GB | 4.78 GB | 3.96 GB |

While you work, the plugin's dev server holds a quarter to a half of what the CLIs hold: after a restart and the page rendered, 1.8 GB against 3.6 GB on Super Productivity and 0.9 GB against 3.7 GB on Ghostfolio, on the runner, and the edits left it about where it was. Nx's server grew during the edits, to a peak of 4.2 GB on Ghostfolio, where the plugin's peaked at 1.2 GB. On Super Productivity the plugin's peak during the edits was 2.8 GB on the runner, a gigabyte above what it held before and after. The type-check that runs after each edit is the likely source, and the harness can't separate it.

The cold start is where the gap is smallest. On Super Productivity the plugin peaks at 2.6 GB on the runner against `ng serve`'s 3.6, and holds 2.3 GB once the page has rendered against 3.6. On Ghostfolio it peaks at 1.9 GB against Nx's 3.6 on the runner. On the laptop that peak is 3.0 GB, a gigabyte more than on the runner and close to Nx's 3.6: with 16 cores Vite's pre-bundling runs more work at once, and that is a guess from the core counts, not a measurement.

Builds are close on Super Productivity. The plugin's build peaks at 4.1 GB on the runner, and so does `ng build`'s. On Ghostfolio it's 2.5 against 3.1. Part of the plugin's build memory is `tsgo`'s type-check running next to Rolldown, which the harness can't separate.

## What moved since October

This page's first numbers were from 17 October 2026, on Angular `22.3.0-next.2` and the plugin at commit `e401c10`, a few days before 0.2.0. Every time is longer now, for both tools on both apps, on the runners: `ng serve` starts Super Productivity in 27 seconds where it took 17, and `ng build` takes 49 where it took 25. Four things changed at once, and the runs can't separate them:

- **The runners.** October's jobs landed on an AMD EPYC 9V45 and a 9V74. These landed on an Intel Xeon Platinum 8573C and an AMD EPYC 7763, on a newer runner image. The CLIs' own starts and builds took 28 to 95% longer than in October. Nothing suggests the CLIs themselves slowed like that: on the laptop, a faster one than October's, `ng serve` got faster and Nx stayed where it was. So most of the shift is the machine.
- **Angular**, from `22.3.0-next.2` to `22.3.2`, for the framework, both CLIs and the ngp inside the plugin.
- **Nx**, from 23.2.1 to 23.3.3 on Ghostfolio.
- **The plugin**, from `e401c10` to what follows 0.4.3: six weeks of changes.

So compare the two tools within a run, not one run with the other. The plugin's time as a share of the CLI's, then and now:

| | October, CI | December, CI | October, laptop (M2 Max) | December, laptop (M4 Max) |
|---|---:|---:|---:|---:|
| Super Productivity, cold start | 60% | 78% | 52% | 61% |
| Super Productivity, restart | 45% | 56% | 42% | 56% |
| Super Productivity, build | 58% | 53% | 52% | 54% |
| Ghostfolio, cold start | 46% | 33% | 51% | 33% |
| Ghostfolio, restart | 20% | 21% | 22% | 26% |
| Ghostfolio, build | 79% | 69% | 91% | 79% |

Ghostfolio's cold start and build moved the plugin's way on both machines. Super Productivity's dev server moved the other way on both: the plugin's restart was 45% of `ng serve`'s on the runner and is 56% now. The laptops say the same more bluntly. On the faster laptop `ng serve`'s restart fell from 13.7 seconds to 11.3, and the plugin's rose from 5.8 to 6.4. That reads like the plugin's start on this app got slower since October, by a fifth to a third. It isn't proven, because no machine ran both versions, and it isn't located.

One cause is ruled out: the ngp rebuild. On the laptop, the same plugin started and built Super Productivity with the ngp build from `22.3.0-rc.0` and then with the one from `22.3.2`, twice each in turn, three runs per series. In both rounds the newer build was the faster one, by 3 to 5%: a restart took 6.3 and 6.6 seconds with it against 6.6 and 6.9, a cold start 7.0 both times against 7.3 and 7.2, and a build 10.6 and 11.5 seconds against 11.2 and 11.9. So the rebuild didn't slow the plugin down. It may have sped it up a little, and three samples a series on a busy laptop is thin evidence for that. What did change the start on this app is somewhere in six weeks of plugin commits, and finding it means running both ends on one machine.

## What it adds up to

If your app looks like Ghostfolio, an Nx workspace with Material and a few libraries, the plugin changes every number you wait on: a dev server ready in 4.3 seconds instead of 21 on four cores, template edits in 130 ms instead of 3.5 seconds, builds a third faster, and a dev server that holds a quarter of the memory. If it looks like Super Productivity, a large Angular CLI app with a plugin system and compile-time validators, the edits improve as much and the build takes a bit more than half the time. The dev server improves least: a restart in 15 seconds against 27 and a cold start in 21 against 27 on four cores, at 1 GB less memory. And getting the app to run on a per-file compiler at all is a day of work that this page has done for you once.

Neither app ran on the plugin without changes. The changes were the ones any per-file toolchain needs, not ones ngp needs, and the next section lists them.

## What the apps needed

Getting each app to run under the plugin took a day, and most of it wasn't about ngp. It was about moving a whole-program toolchain's assumptions to a per-file one. Every item below is in the app's `vite.config.ngp.mjs` or in a patch with a header saying why, and both tools compiled the patched sources. [What your sources may need](migrating-from-ng-build#what-your-sources-may-need) has the per-file ones written up for your own app: what you see, why, and the fix.

**Type-only re-exports.** Super Productivity re-exports interfaces alongside values in 7 `export { ... } from` statements; Ghostfolio in 1. The CLI compiles with the whole program's types and elides them. A per-file compiler can't tell an interface from a value in another file, compiles the statement to a runtime re-export of nothing, and the browser refuses to link the module, or Rolldown stops the build with "missing export". TypeScript's `isolatedModules` check names every one of them, and its quick fix writes `export type`. The bench applies that fix as a patch, generated by a 60-line script. `ng new` has set `isolatedModules: true` since Angular 19; these apps predate it.

**`emitDecoratorMetadata`.** Both apps still have it on in their tsconfig, a leftover Angular stopped needing years ago. Vite's transform honours it and emits `design:paramtypes` for decorated members, naming parameter types at runtime; types that are interfaces then survive as imports of nothing. Super Productivity's own `@debounce()` method decorators hit this on the first page. The fix is Vite's `oxc.decorator.emitDecoratorMetadata: false`.

**Compile-time transformers.** Super Productivity validates data with typia, whose `typia.assert<T>()` calls are placeholders a TypeScript transformer replaces at compile time, using the type checker. `ts-patch` makes the CLI's compiler run it for free. Nothing on the Vite side runs TypeScript transformers, so the first `typia.createAssert()` throws at startup. The bench adds a Vite plugin that builds a TypeScript program over the app and runs typia's transformer on each module that mentions it, printing TypeScript back out for ngp. That program costs the plugin a few seconds on each start and build of Super Productivity, in the numbers above, and it's typia's cost, not ngp's. unplugin-typia does the same job for Vite users.

**The service worker.** Both apps register `ngsw-worker.js` in production; the CLI writes it and its manifest after the build. The plugin has no option for that, so the bench runs Angular's own `ngsw-config` generator over the output after `vite build`, once per locale folder for Ghostfolio, as the CLI does. Without it the production page logs a failed registration and runs without offline support.

**Stricter checks.** The plugin type-checks with TypeScript 7, which rejects two lines of Super Productivity that TypeScript 6 accepts (`cal.activeDate` inferred as `unknown`); two casts fix them. ngp's type-check blocks report a TS2774 in one Ghostfolio template, `@if (tab.onClick)` over a union type, that ngc's blocks for the same template don't; `$any()` on two expressions takes it out of the check. Which compiler is right there is a question for the two compilers, not this page.

**Smaller things.** tsconfig `paths` become Vite aliases, 12 lines in each config, because Vite doesn't read tsconfig paths. Super Productivity lists `marked-katex-extension` in `externalDependencies` and doesn't install it; Vite's pre-bundling has to resolve every import, so a stub module takes its place and fails where the real import would, at the call. Two of its component stylesheets write `@media (min-width: var(--layout-xs))`, which isn't CSS; Vite's default minifier rejects it and the build uses esbuild's, which lets it through like the CLI. Angular's `assets` list and Sass `includePaths` become 30 lines of Vite config, as the migration page says. Ghostfolio's 13 locales become the plugin's `i18n` option; its Catalan file has two translations the parser can't read in full, which the plugin used to fail on and now reports and builds past, as the CLI does.

## Where these numbers are weak

- **Two apps.** Both are mid-sized, both use Angular Material, and both are the two real apps the [ngp benchmark](https://github.com/push-based/ng-hybrid-preprocessor-bench) had already pinned. An enterprise app with 50 libraries and a thousand components may behave differently, and nothing here says how.
- **The runner's CPU varies.** GitHub assigns each job a machine, and two runs can land on different CPUs. `ng build` of Super Productivity took 25 seconds in October's run and 49 in this one. Two October runs on one day differed by 20 to 25% with nothing changed on the CLI's side. Compare the two tools within a table, not a number here with one on the Performance page or from another run.
- **One run.** Each number is the median of five samples from one job on one runner. Nobody ran the workflow a second time to see how far the medians move.
- **The laptop was busy.** Other sessions were building on it. Samples waited for the 1-minute load average to drop below 6, and recorded it; that keeps them out of the worst spikes, not out of all of them. One of its samples failed a gate for a reason that wasn't found, and that series was run again.
- **Ghostfolio's Nx isn't the one its commit has.** It's 23.3.3, because 23.2.1 can't run Angular CLI 22.3.0. A developer on that commit and Angular 22.3 would have had to make the same move.
- **The plugin's Super Productivity numbers include typia's program.** Several seconds of each start and build build a TypeScript program for typia's transformer, which `ng build` gets from `ts-patch` inside a program it has anyway. The tables can't separate that from ngp.
- **Memory is an upper bound.** Resident set sizes summed over processes count shared pages more than once, and a 100 ms sample can miss a shorter peak.
- **`ng serve` on Super Productivity is a JIT build**, because its development configuration says `aot: false`. That's what its developers run, so that's what was measured, but it makes the CLI's dev server do less compile work than the plugin, which is always AOT, and more work in the browser.
- **Nx ran without its daemon.** A developer's Nx keeps a daemon that saves about a second of project-graph work per start. It's off here so every start is one process.
- **One commit each**, from mid-October 2026, now on an Angular newer than either app had. The apps move fast; the pins don't.

## Run it yourself

From the repo, after `pnpm toolchain` and `pnpm build`:

```bash
cd bench && pnpm install
```

```bash
node real.mjs super-productivity && node real.mjs ghostfolio
```

```bash
NGP_TOOLCHAIN="$PWD/../toolchain/out" node run.mjs --apps super-productivity,ghostfolio --tools ngp,cli,nx
```

```bash
node report.mjs results/*.json
```

The first command clones each app at its commit, pins Angular, installs it with its own lockfile, applies the patch and writes the plugin's config in. On GitHub, the `bench-real` workflow does all of this, one app per runner, and prints the report in the run's summary; "Run workflow" on the Actions tab starts it. The [bench README](https://github.com/push-based/vite-plugin-ngp/tree/main/bench) has every option, and the result files behind this page are in `bench/results/` with the machine, versions, commit and load average of every sample.
