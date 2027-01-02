---
title: Type-checking
description: How vite-plugin-ngp checks templates and TypeScript with TypeScript 7, where the errors show up, and what it costs.
---

# Type-checking

ngp compiles a module without type-checking it, so a typo in a template compiles fine and fails at runtime. vite-plugin-ngp closes that gap: it checks your templates and your TypeScript with TypeScript 7 (`tsgo`) in a separate process, and reports errors where `ng build` would. This page is for you if you're deciding whether you can drop a separate `tsc` run, or want to know why an error showed up where it did.

## What you see

In the dev server, the first check runs once the server has gone quiet after starting: half a second with no request to answer and no module to compile, which on a big app is once your first page has loaded. After an edit, a check runs once 200 ms have passed without another and the server has been quiet for 100 ms, so an edit that reloads the page is checked when the page is back. Errors appear in the terminal and in Vite's error overlay, at the template line and column:

```text
[vite-plugin-ngp] type-check: 1 error (156 ms)

src/app/pages/overview/overview.html:18:30 - error TS2551: Property 'modee' does not exist on type 'Overview'. Did you mean 'mode'?
  17 |     <div><dt>Angular</dt><dd>{{ angular }}</dd></div>
> 18 |     <div><dt>Mode</dt><dd>{{ modee }}</dd></div>
     |                              ^
```

The files you edited are checked first, and the whole app right after: see [After an edit](type-checking#after-an-edit).

The check never holds anything up. Your edit is compiled and sent to the page first, and template edits still update in place. If you save again while a check is running, the plugin pauses it until your edit is on the page, then lets it go on. Windows can't pause a process, so there the check gets the lowest priority, and what your edit leaves of the processor. Errors are reported when they change, so an unrelated edit doesn't print the same list again. When you fix the last one, the terminal says `type-check: no errors` and the overlay closes. A page you open later shows the current errors straight away.

The overlay needs a script the plugin adds to the page, at `base` + `@ngp/type-check-client.js`, with [`server.origin`](https://vite.dev/config/server-options#server-origin) in front when you set it. A page that doesn't go through Vite's HTML transform, like one your own backend renders, doesn't get the tag, and its errors show in the terminal only. See [Pages on another origin](how-it-works#pages-on-another-origin).

`vite build` runs the same check and fails if there's any error, with the same list. It comes with the browser's bundle: a server bundle you build by itself, with `vite build --ssr`, isn't checked. On this site and on the repo's playground, 4 and 19 components when this was measured, the check adds about 110 ms to the build.

## What it checks

The same things `ng build` checks:

- Your TypeScript, with your tsconfig's options, including `strict` and `noUnusedLocals`.
- Every component's template, with your `strictTemplates` setting: bindings, inputs, outputs, pipes, control flow and host bindings.

It checks every `.ts` file your tsconfig selects, through `files` or `include` and in the configs it extends, and what those import. That's not just the pages you've opened. An error in a lazy route you haven't visited still shows up.

Turn it off with [`typeCheck: false`](configuration). It's also off by default when Vitest runs the plugin.

## After an edit

An edit can break a file you didn't touch: rename a field, and the component that used it no longer compiles. Only a check of the whole app finds that, and the checker has to read every file of the app for it, even with its cache. So the dev server checks twice after an edit:

1. **The files you edited, with what they import.** What that finds is shown at once.
2. **The whole app, in the background.** It runs after every edit, and its answer replaces the first one.

From the save until the terminal names the error, in a demo of 26,000 files on GitHub's runners with 4 cores (medians of 20 edits on five runners, [run 53227744455](https://github.com/push-based/vite-plugin-ngp/actions/runs/53227744455)):

| | Error shown |
|---|---:|
| `tsgo`, whole app only | 5.59 s |
| `tsgo`, edited files first | 0.56 s |
| `tsrs`, whole app only | 1.83 s |
| `tsrs`, edited files first | 0.44 s |

- **300 ms of each is the wait before a check starts,** which lets your page load first.
- **An error in another file takes as long as before,** and so does the processor time of an edit. On that demo `tsgo` uses 14 s of it and 1.6 GB of memory for both checks, which is why a check that's running is [paused](type-checking#what-you-see) while your next edit is on its way to the page.
- **In a small app there's one check.** When the files you edited lead to half of your app, or there are more than 32 of them, checking them first would save nothing. The same goes for a file you just created, until the whole app was checked with it, and for the [wasm engine](configuration#engine).

`vite build` checks the whole app, every time. So does a dev server that starts again.

## Angular's extended diagnostics

Since Angular `22.3.0-next.3`, ngp also runs Angular's [extended diagnostics](https://angular.dev/extended-diagnostics), the NG81xx template checks `ng build` reports: a signal interpolated without being invoked (NG8109), a number bound to a CSS length (NG8119), `*ngIf` with neither `NgIf` nor `CommonModule` imported (NG8103), a banana-in-a-box (NG8101), an unused standalone import (NG8113), and the rest.

These come out of the compile, not the `tsgo` pass, so you get them with [`typeCheck: false`](configuration) too, and you see them as soon as the module is compiled rather than after the next check:

```text
10:42:07 AM [vite] warning: NG8109: count is a function and should be invoked: count()}. Find more at https://v22.angular.dev/extended-diagnostics/NG8109
  Plugin: vite-plugin-ngp
  File: /Users/you/app/src/app/counter.ts
```

When the check fires in an external template, the message starts with the template's path, line and column, relative to the project root: `src/app/counter.html:41:7: NG8109: count is a function…`. Vite places a plugin's warning by an offset into the module it's compiling, the `.ts` file, and that offset can't point into another file, so the plugin writes the location into the message instead. It reads the same under the dev server, `vite build` and Vitest.

They're warnings, so they don't fail `vite build`. Your tsconfig's `angularCompilerOptions.extendedDiagnostics` decides that, the same way it does under `ng build`: `defaultCategory` makes the lot errors or suppresses them, and `checks` sets one at a time.

```json title="tsconfig.json"
{
  "angularCompilerOptions": {
    "extendedDiagnostics": {
      "defaultCategory": "error",
      "checks": {"interpolatedSignalNotInvoked": "suppress"}
    }
  }
}
```

An extended diagnostic set to `error` fails the build like any other compile error, and under Vitest the spec file that imports the component, unless you set [`test.extendedDiagnostics`](testing#specs-written-for-jit). The checks need `strictTemplates`, which is on unless you set it to `false`: without it only NG8113 runs, as under `ng build`. A check name or category that doesn't exist, or `extendedDiagnostics` next to `strictTemplates: false`, fails the dev server and the build at startup with Angular's own message, where ngp on its own would have turned every extended check off without a word.

## Checking with tsrs

`tsgo` is what the plugin installs and runs. `typeChecker: 'tsrs'` runs the same check with [tsrs](https://github.com/oxc-project/tsrs) instead: the Oxc project's Rust port of the TypeScript 7 compiler, with tsc's command line and tsc's output. The plugin hands it the tsconfig it writes for `tsgo`, unchanged, and reads the same `file(line,col): error TSxxxx: message` lines, so errors land in the same places. The repo's end-to-end test plants the same errors and runs against both.

Install tsrs in your app, then name it:

```bash
npm install -D tsrs
```

```ts title="vite.config.ts"
ngp({typeChecker: 'tsrs'})
```

The plugin lists tsrs only as an optional peer dependency, so your app picks the version; its tests run on 7.1.2. Take 7.1.0, the first stable release, or a newer one: [a preview reported errors that weren't there](type-checking#a-preview-of-tsrs-can-report-false-errors). Without it, the check reports one error naming the option and the install command, in the terminal and the overlay in dev, and `vite build` fails with it. Each checker keeps its own incremental build info, so switching never reads the other's.

**What it buys.** On the repo's bench, from writing a template type error until the dev server's terminal names it, and from removing it until the terminal reports the app clean. Medians of 10 edits per app after 2 warm-ups, on GitHub's 4-core runners on 21 December 2026, one runner per app, with the results in `bench/results/2026-12-21-runner-22.3.x-standalone-*.json` ([Performance](performance#type-errors-in-the-dev-server)):

| | 100 components | 1,000 | 5,000 |
|---|---:|---:|---:|
| `tsgo`, error shown | 434 ms | 681 ms | 1.90 s |
| `tsrs`, error shown | 379 ms | 467 ms | 870 ms |
| `tsgo`, error cleared | 434 ms | 684 ms | 1.91 s |
| `tsrs`, error cleared | 377 ms | 467 ms | 870 ms |

At 5,000 components tsrs takes about a second off every check, half the time from edit to error; at 1,000 components about 200 ms, and at 100 about 55. On the small apps the 300 ms wait before the check is most of the time. The same run put the two side by side on the other metrics: starts and template edits came out within 0.1 seconds of each other, and the differences are memory and builds. The dev server's peak during the edit series at 5,000 components was 2.2 GB with tsrs against 3.1 GB with `tsgo`, and a production build, with the plugin's cache on, peaked at 4.13 GB against 5.04 and took 25.2 s against 27.4 ([Performance](performance#production-builds)).

**Where it's weak.**

- **It's a port.** tsrs 7.1.2 follows TypeScript 7.1.2, which `tsgo` is pinned at, but you can install another, and issues are disabled on its repository. So a diagnostic can differ between the two. The plugin's tests only pin a few planted errors. On the eight real apps we compared on 2 January 2027, both 7.1.2 found the same errors. If tsrs reports an error `tsgo` doesn't, go back to `tsgo`.
- **Another binary.** The package is a Node launcher plus a native binary, 25 MB on macOS arm64, next to the 29 MB `tsgo` the plugin already installs.
- **The wait before a check is the same.** tsrs changes the process that runs the check, not when it starts: 300 ms after your last edit.

### A preview of tsrs can report false errors

tsrs 0.16.0-ts7.1.0-dev.20260929, the version this plugin was tested with until 31 December 2026, can report a type error in correct code when the machine is busy. It happens rarely, and the next check comes out right. We ran it without the plugin on OpenProject's frontend, on GitHub's four-core runners with every core loaded: 3 of 630 checks had an error the others didn't. 7.1.0 and 7.1.1 gave the same answer in all 480 checks each. That doesn't prove they always do. If a build fails with an error that a second build doesn't have, check which tsrs you have with `npx tsrs --version`.

## How it works

ngp can turn each component file into a **type-check block**: plain TypeScript that calls every expression in the template against the component's types. After each expression, a comment like `/*42,47*/` records where it came from in the template.

The plugin asks ngp for the block of every component file, and only regenerates the blocks of files an edit touched. By the time ngp has compiled a module it has already written the module's block, to report the template's own errors, and the plugin takes that one instead of asking for a second. The dev server does so too since 31 December 2026, and keeps the block with the module in the [output cache](how-it-works#reusing-output-between-builds) for the next start. On GitHub runners with 4 cores, a restarted server then uses 27% less processor time on openproject until its first check is done, 30% less on kavita and 25% less on paperless-ngx, and holds 10 to 16% less memory after it ([run 53015101270](https://github.com/push-based/vite-plugin-ngp/actions/runs/53015101270)). The files your page doesn't use have blocks too, and since the same day the dev server keeps those as well, so a restart doesn't analyze a file just to check it. On GitHub runners with 4 cores, that took a restarted server on Squidex from 753 to 554 MB and from 6.5 to 4.1 s of processor time, until the first check is done ([run 53039684848](https://github.com/push-based/vite-plugin-ngp/actions/runs/53039684848)). It writes them into Vite's cache directory, with a tsconfig that extends yours and adds the blocks. A block imports your component from your own source file, so TypeScript checks your real code, and its errors in `.ts` files are already in the right place.

Then it runs `tsgo` on that tsconfig, in a child process. For an error inside a block, it finds the nearest span comment, using the same rule as Angular's compiler, and reports the error at that place in the template. Errors that only exist because of how blocks are written, like their functions never being called, are dropped, as `ng build` drops them.

## Where it's weak

- **An error in another file takes a check of the whole app.** Rename a field, and the component that used it shows its error only once TypeScript has read the whole program. On the repo's playground, 19 components at the time, that takes 100–250 ms. On a 5,000-component app, such an error reached the terminal 1.36 s after the edit, 300 ms of it the wait before the check starts, and 1.02 s with tsrs. `ng serve` took 1.66 s ([Performance](performance#type-errors-in-the-dev-server)). Those were measured when every check was of the whole app.
- **The first errors come after the first page.** The first check generates every component's block on Vite's thread, one file at a time, and that used to run while your first page was compiling, so everything the page needed waited behind the blocks. So the first check now waits until the server has been idle for half a second. The first page comes sooner and the first error report later, since the check starts after the page instead of alongside it. How much sooner hasn't been measured on a runner. An app that never leaves the server idle, say one polling a file it serves every few hundred milliseconds, gets its first check 60 s after the start instead. Checks after edits are unchanged.
- **Your Vite cache directory has to be inside the project.** The check's tsconfig lives there, and TypeScript resolves `types` entries like `vite/client` from it. The default, `node_modules/.vite`, works. If you set `cacheDir` outside the project and your tsconfig lists `types`, every check fails with TS2688.
- **One position differs from `ng build`.** A template given as an expression, like `template: TEMPLATE`, gets its errors at that expression, not inside the string.
- **It installs TypeScript 7's binary for your machine.** The plugin lists TypeScript 7.1.2's 21 platform packages, `@typescript/typescript-<platform>-<arch>`, as optional dependencies, and your package manager installs the one that matches your OS and CPU: 29 MB on macOS arm64. The plugin runs that binary directly. It doesn't install the `typescript@7` package, so the app's `typescript` stays 6.0 and pnpm finds no second TypeScript to resolve the plugin's peer to. If TypeScript 7 has no binary for your platform, or you install with `--omit=optional` or `--no-optional`, every check reports one error that names the missing package. Set `typeCheck: false` there.
