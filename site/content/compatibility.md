---
title: Compatibility
description: Which Angular, Vite, TypeScript and Node versions each release of vite-plugin-ngp accepts, and how each range was checked.
---

# Compatibility

This page says which versions the plugin accepts, and which of them were run. Read it before you install, and again before you move Angular.

It describes `main`, the plugin's next line, which is built on Angular's newest prerelease. For Angular 22.3, install the plugin's `latest` release instead: [Angular, by plugin version](compatibility#angular-by-plugin-version) has its range.

## What the package accepts

These are the plugin's peer dependencies and its `engines` field, as its `package.json` on `main` declares them. Your package manager checks them on install.

| | Accepts | The repo runs on |
|---|---|---|
| Angular (`@angular/compiler`, `@angular/compiler-cli`, and `@angular/localize` if you use [i18n](i18n)) | exactly `22.4.0-next.2` | `22.4.0-next.2`, the release its ngp build is made from |
| Vite | `^8.3.0` | 8.3.4 |
| TypeScript | `>=6.0 <6.1` | 6.0.3 |
| Node | `>=26.0.0` | 26 |
| tsrs, only with [`typeChecker: 'tsrs'`](type-checking#checking-with-tsrs) | `>=0.16.0-0` | `0.16.0-ts7.1.0-dev.20260929` |
| rolldown-plugin-dts, only to [build a library](libraries) | `^0.30.0` | 0.30.5 |
| `@angular/service-worker`, only with [`serviceWorker`](configuration#serviceworker) | exactly `22.4.0-next.2` | `22.4.0-next.2` |

**A prerelease accepts one Angular release.** Each prerelease of the plugin carries ngp built from one Angular prerelease, and nobody has run it on another. Angular's prereleases change ngp from one to the next, so `22.4.0-next.3` needs a plugin release of its own.

`@angular/localize`, `@angular/service-worker`, tsrs and rolldown-plugin-dts are optional peers: an app that doesn't use i18n, `serviceWorker` or `typeChecker: 'tsrs'`, and isn't a library, doesn't install them. rolldown-plugin-dts stops at `0.30` because `0.31` asks for Rolldown `^1.5.0`, and Vite 8.3.4 brings 1.2.14; `0.30.5` is the only version a library was built with. The package's type declarations import none of the four, so such an app type-checks with `skipLibCheck: false` too. A test reads every declaration file the package ships and fails on an import of anything but Node, a dependency or a required peer.

Keep every `@angular/*` package in your app on one version. That's Angular's rule, not the plugin's: `@angular/compiler` writes instructions for the `@angular/core` of the same release. `@angular/ssr` is the exception, because the Angular CLI releases it and doesn't publish every framework release. There's no `@angular/ssr@22.4.0-next.2`; its newest 22.4 prerelease, `22.4.0-next.1`, accepts `^22.4.0-next.0`, and the repo runs it next to `22.4.0-next.2`.

## Angular, by plugin version

Each plugin release carries one ngp build, made from one Angular commit. The middle column is what that release installs with. From 22.3.0 on, a release's first two numbers are the Angular minor it accepts: [Versions and releases](versions) explains the numbering.

| Plugin | Angular it accepts | ngp built from |
|---|---|---|
| 22.4.0-next.2 | exactly `22.4.0-next.2` | `22.4.0-next.2` |
| 22.3.0 | `22.3.0-rc.0` up to, not including, `22.4.0` | `22.3.2` |
| 0.4.4 to 0.4.7 | `22.3.0-rc.0` up to, not including, `22.4.0` | `22.3.2` |
| 0.4.2, 0.4.3 | `22.3.0-rc.0` up to, not including, `22.4.0` | `22.3.0-rc.0` |
| 0.4.0, 0.4.1 | exactly `22.3.0-rc.0` | `22.3.0-rc.0` |
| 0.3.0 | exactly `22.3.0-next.4` | `22.3.0-next.4` |
| 0.2.0 | exactly `22.3.0-next.2` | `22.3.0-next.2` |

## How `22.4.0-next.2` was checked

On 18 December 2026 ngp was built from Angular commit [`7450d55`](https://github.com/angular/angular/commit/7450d550b5c02fa36f915849469bf4d785826986), which the `22.4.0-next.2` tag points at, with the same Rust (1.96.0) and wasm-bindgen (0.2.121) as the build from `22.3.2`. Every `@angular/*` package in the repo moved to `22.4.0-next.2`, and `@angular/ssr` to `22.4.0-next.1`. The plugin's source didn't change. Then the repo's checks ran on one laptop, an Apple M4 Max on macOS with Node 26:

| Check | Result |
|---|---|
| The plugin's tests | 268 of 268 pass |
| create-ngp's tests: both templates scaffolded, installed from npm, built, tested and served, as plain Vite, as a monorepo and after `vp migrate` | 38 of 38 pass |
| The playground's specs under Vitest | 33 of 33 pass |
| The playground's production build, with server rendering and two locales | builds |
| The docs site's build, which compiles its own pages with the plugin | builds |

- **Nothing in the plugin had to change.** Between `22.3.2` and `22.4.0-next.2`, 149 files in ngp's source differ. ngp now exports more, among it a hook that transforms component stylesheets and a host interface that lets a bundler supply module resolutions and source text. Every method the plugin calls still takes the arguments it did; the analyzer's file arguments also accept virtual module ids now, which the plugin doesn't use.
- **Two dev-server tests failed once, under load.** In a second full run, with the laptop's load average at 10, one test in `hmr-outside-root` and one in `server-origin` failed. Both passed in the first run and in five runs of their own afterwards.

## Where `22.4.0-next.2` is weak

- **It's a prerelease.** Angular changes ngp between prereleases, and the plugin uses ngp below its intended surface, so the next one can break it. Each one gets its own build and its own run before a plugin release takes it.
- **One laptop and the repo's own apps.** The runs above are from one machine, on the playground, the scaffolder's templates and the docs site. No larger app was built on `22.4.0-next.2`: the [benchmarks](benchmarks) still run on `22.3.2`, and Ghostfolio and Super Productivity were last built on `22.3.2`.
- **Vite, TypeScript and Node are ranges nobody swept.** The repo runs one version of each, the one in the table.

## How the 22.3 range was checked

This is the range of plugin 0.4.2 to 0.4.7. The runs below used the ngp build from `22.3.2`, which 0.4.4 to 0.4.7 carry.

On 2 December 2026 the plugin and its ngp were built once, on `22.3.2`, and then run on each Angular release below without rebuilding either: the plugin's own tests, the playground's specs under Vitest, and the playground's production build with server rendering and two locales. ngp sat inside the workspace, so it loaded the `@angular/compiler` under test, as it does from your `node_modules`.

| Angular | Plugin tests | Playground specs | Playground build |
|---|---|---|---|
| `22.2.7` | 95 of 177 pass | fail | fails |
| `22.3.0-rc.0` | 177 of 177 pass | 33 of 33 pass | builds |
| `22.3.0` | 177 of 177 pass | 33 of 33 pass | builds |
| `22.3.2` | 177 of 177 pass, in each of 26 runs | 33 of 33 pass | builds |

Each release ran once, and `22.3.2` 25 more times for the tests alone. `@angular/ssr` was the Angular CLI's newest release up to each one: `22.2.7`, `22.3.0-rc.0`, `22.3.0`, and `22.3.0` again under `22.3.2`, because there is no `22.3.2` of it. The CLI releases `@angular/ssr` and doesn't publish every framework patch. `@angular/ssr@22.3.0` accepts any Angular 22, so your app can pair them the same way, and CI's last steps do.

Two larger apps were then built once on `22.3.2` with the same build, set up as the [benchmarks](benchmarks) set them up and with the framework's `@angular/*` packages moved from `22.3.0-rc.0` to `22.3.2`: Ghostfolio (157 components, 13 locales) and Super Productivity (252 components). Both built, and the type-check found no errors in either. That's a build that exits clean, not an app someone clicked through.

**The lower end is measured.** ngp imports names from `@angular/compiler` that first shipped in `22.3.0-rc.0`. On `22.2.7` loading ngp stops with `The requested module '@angular/compiler' does not provide an export named 'PotentialTopLevelReadsVisitor'`. The build from `22.3.2` imports one name the build from `22.3.0-rc.0` didn't, `TmplAstBoundDeferredTrigger`, and `22.3.0-rc.0` exports it, so the lower end stayed where it was. The `22.3.0` prereleases from `next.0` to `next.4` weren't run again: they failed the same way with the older build, which imported fewer names.

**The upper end is a bet.** `22.3.2` is the newest Angular release, so nothing above it has been tried, and the range takes in the 22.3 patches that don't exist yet. This page used to justify that with "Angular keeps patches to fixes". That's true of what your app installs and not of ngp: between `22.3.0-rc.0` and `22.3.2`, 16 commits changed ngp's own source, a new module resolution cache among them. None of that can reach you through a patch, because ngp comes inside the plugin. What a patch can break is narrower: the `@angular/compiler` your app installs isn't a public API, ngp imports several dozen names from it, and a patch that renames one stops ngp from loading. So far none has. The build from `22.3.0-rc.0` ran on `22.3.0` and on `22.3.2`, and the build from `22.3.2` runs on the two releases before it. The range stops before 22.4 because both moves the plugin made inside the 22.3 prereleases broke something: one changed how the analyzer treats a file that comes back after a delete, the other made a type-check call async and added a cache the plugin had to clear.

**Plugin 0.4.2 and 0.4.3** carry the ngp build from `22.3.0-rc.0`. It was run the same way on 25 November 2026: `22.3.0-rc.0` and `22.3.0` passed (145 of 145 tests at the time, 33 of 33 specs, the build), and `22.3.0-next.4` failed 60 of the 145. On 2 December it ran once on `22.3.2`: 177 of 177, 33 of 33, and the build.

## Where the 22.3 range is weak

- **A flaky test passed, and nobody knows why it failed.** One test starts a dev server in middleware mode and asks for a page. In November it got a 404 in 3 of 25 runs on `22.3.0`, and the cause was never found. On `22.3.2` it passed in all 26 runs. Nothing changed since is known to explain that, so it may come back. If your own server hosts Vite in middleware mode, try it before you rely on it.
- **A 22.3 patch can still break it.** CI runs the plugin's tests, the playground's specs and its build on the newest release in the range, on every change to the repo. Between an Angular patch and the next CI run, nobody has run that patch. If one fails for you, pin the last Angular this page lists as run, and [open an issue](https://github.com/push-based/vite-plugin-ngp/issues).
- **One machine, and mostly one app.** The runs above are from one laptop, an Apple M4 Max on macOS. CI repeats the pinned release and the newest one on Linux, and nothing runs `22.3.0-rc.0` or `22.3.0` there. The playground is small, and the two larger apps were built on `22.3.2` only.
