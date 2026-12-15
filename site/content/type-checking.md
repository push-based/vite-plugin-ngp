---
title: Type-checking
description: How vite-plugin-ngp checks templates and TypeScript with TypeScript 7, where the errors show up, and what it costs.
---

# Type-checking

ngp compiles a module without type-checking it, so a typo in a template compiles fine and fails at runtime. vite-plugin-ngp closes that gap: it checks your templates and your TypeScript with TypeScript 7 (`tsgo`) in a separate process, and reports errors where `ng build` would. This page is for you if you're deciding whether you can drop a separate `tsc` run, or want to know why an error showed up where it did.

## What you see

In the dev server, the first check runs once the server has gone quiet after starting: half a second with no request to answer and no module to compile, which on a big app is once your first page has loaded. After that, a check runs 300 ms after each edit. Errors appear in the terminal and in Vite's error overlay, at the template line and column:

```text
[vite-plugin-ngp] type-check: 1 error (156 ms)

src/app/pages/overview/overview.html:18:30 - error TS2551: Property 'modee' does not exist on type 'Overview'. Did you mean 'mode'?
  17 |     <div><dt>Angular</dt><dd>{{ angular }}</dd></div>
> 18 |     <div><dt>Mode</dt><dd>{{ modee }}</dd></div>
     |                              ^
```

The check never holds anything up. Your edit is compiled and sent to the page first, and template edits still update in place. Errors are reported when they change, so an unrelated edit doesn't print the same list again. When you fix the last one, the terminal says `type-check: no errors` and the overlay closes. A page you open later shows the current errors straight away.

The overlay needs a script the plugin adds to the page, at `base` + `@ngp/type-check-client.js`, with [`server.origin`](https://vite.dev/config/server-options#server-origin) in front when you set it. A page that doesn't go through Vite's HTML transform, like one your own backend renders, doesn't get the tag, and its errors show in the terminal only. See [Pages on another origin](how-it-works#pages-on-another-origin).

`vite build` runs the same check and fails if there's any error, with the same list. On this site and on the repo's playground, 4 and 19 components when this was measured, the check adds about 110 ms to the build.

## What it checks

The same things `ng build` checks:

- Your TypeScript, with your tsconfig's options, including `strict` and `noUnusedLocals`.
- Every component's template, with your `strictTemplates` setting: bindings, inputs, outputs, pipes, control flow and host bindings.

It checks every `.ts` file your tsconfig includes, not just the pages you've opened. An error in a lazy route you haven't visited still shows up.

Turn it off with [`typeCheck: false`](configuration). It's also off by default when Vitest runs the plugin.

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

The plugin lists tsrs only as an optional peer dependency, so your app picks the version; the plugin was written against 0.16.0-ts7.1.0-dev.20260929. Without it, the check reports one error naming the option and the install command, in the terminal and the overlay in dev, and `vite build` fails with it. Each checker keeps its own incremental build info, so switching never reads the other's.

**What it buys.** On the latest run, on a 4-core GitHub runner on 14 December 2026, tsrs named a planted error on the 5,000-component app in 894 ms against `tsgo`'s 1.94 s, and a build peaked at 4.97 GB against 5.76 ([Performance](performance#on-a-github-runner-14-december)). The table is the earlier laptop run. On the repo's bench, from writing a template type error until the dev server's terminal names it, and from removing it until the terminal reports the app clean. Medians of 20 edits per app after 2 warm-ups, in the full run behind the [Performance](performance#type-errors-in-the-dev-server) page on the evening of 17 October 2026 on an M2 Max, with the result in `bench/results/2026-10-17-rerun-generated.json`, tsrs 0.16.0-ts7.1.0-dev.20260929 against `tsgo` 7.0.2:

| | 100 components | 1,000 | 5,000 | playground (21) |
|---|---:|---:|---:|---:|
| `tsgo`, error shown | 496 ms | 638 ms | 1.36 s | 500 ms |
| `tsrs`, error shown | 484 ms | 557 ms | 1.02 s | 479 ms |
| `tsgo`, error cleared | 502 ms | 548 ms | 1.36 s | 498 ms |
| `tsrs`, error cleared | 483 ms | 500 ms ±6% | 1.02 s | 477 ms |

At 5,000 components tsrs takes about 0.34 s off every check, a quarter of the time from edit to error; at 1,000 components about 60 ms. On the small apps the two are within 20 ms of each other: there the 300 ms wait before the check and the watcher's own delay are most of the half second, and the check itself is a tenth of a second or two with either. Expect the gap to show on apps where the check itself takes a second or more, and not before. The same run put the two side by side on every other metric: starts, edits and builds came out within the run-to-run drift of each other, and the one other difference is memory. The dev server's peak during the edit series at 5,000 components was 2.0 GB with tsrs against 2.5 GB with `tsgo`, and a production build's peak 4.4 GB against 4.8 ([Performance](performance#memory)).

**Where it's weak.**

- **It's pre-1.0.** tsrs is a port in progress, with issues disabled on its repository. It tracks TypeScript 7.1's development branch where `tsgo` is pinned at 7.0.2, so a diagnostic can differ between the two: the same code can pass one and fail the other, or get a different message. The plugin's tests only pin the four planted errors. It has happened on a real app: on [Bitwarden's web vault](benchmarks-bitwarden), tsrs reports TS7022 on a field `tsgo` accepts, and `vite build` fails with it. If tsrs reports an error `tsgo` doesn't, go back to `tsgo`.
- **No Intel Mac.** tsrs ships its binary in a per-platform package: macOS on Apple silicon, and Linux x64 and arm64, glibc and musl. On an Intel Mac the check reports that the platform isn't supported.
- **Another binary.** The package is a Node launcher plus a native binary, 24 MB on macOS arm64, next to the 26 MB `tsgo` the plugin already installs.
- **The check is still whole-program.** tsrs changes the process that runs it, not the shape: every check still loads the whole program, and the 300 ms wait before it starts is the same.

## How it works

ngp can turn each component file into a **type-check block**: plain TypeScript that calls every expression in the template against the component's types. After each expression, a comment like `/*42,47*/` records where it came from in the template.

The plugin asks ngp for the block of every component file, and only regenerates the blocks of files an edit touched. It writes them into Vite's cache directory, with a tsconfig that extends yours and adds the blocks. A block imports your component from your own source file, so TypeScript checks your real code, and its errors in `.ts` files are already in the right place.

Then it runs `tsgo` on that tsconfig, in a child process. For an error inside a block, it finds the nearest span comment, using the same rule as Angular's compiler, and reports the error at that place in the template. Errors Angular's compiler drops are dropped too, by its rules: those that only exist because of how blocks are written, like their functions never being called; those under an ignore marker, which a static attribute such as `<app-child fixed>` gets when `strictTemplates` is off; those with no span to place them; and a private member read on `this`, which a template or host binding may use. Until 9 December 2026 the plugin dropped only the first kind, so an app without `strictTemplates`, such as ThingsBoard, failed `vite build` on 80 errors `ng build` doesn't report, most of them `ngAcceptInputType_*` members ngp names for inputs with a `transform`.

## Where it's weak

- **Every check is a whole-program check.** `tsgo` keeps an incremental cache between runs, but each run still loads the whole program. On the repo's playground, 19 components at the time, a check takes 100–250 ms in the dev server. On a 5,000-component app, a planted template error reached the terminal 1.36 s after the edit, 300 ms of it the wait before the check starts, and 1.02 s with tsrs. `ng serve` took 1.66 s for the same error ([Performance](performance#type-errors-in-the-dev-server)). So on a large app expect errors a second or two after the edit, not milliseconds.
- **The first errors come after the first page.** The first check generates every component's block on Vite's thread, one file at a time, and that used to run while your first page was compiling. On Super Productivity, 252 components, the blocks took 0.67 s of the thread and everything the page needed waited behind them. So the first check now waits until the server has been idle for half a second. Measured on 17 October 2026 on a laptop, warm restarts of that app, medians of 5: first paint went from 6.72 s to 6.00 s, and the first error report moved from 7.1 s after the start to 8.9 s, since the check now starts after the page instead of alongside it. On the generated 5,000-component app, with the plugin before and after the change as two tools in the same run on 18 October, a cold start to first paint went from 1.84 s to 1.70 s, every sample of the old plugin slower than every sample of the new; a restart, which paints at about 640 ms, before the old one-second delay ever fired, didn't move. An app that never leaves the server idle, say one polling a file it serves every few hundred milliseconds, gets its first check 60 s after the start instead. Checks after edits are unchanged.
- **Your Vite cache directory has to be inside the project.** The check's tsconfig lives there, and TypeScript resolves `types` entries like `vite/client` from it. The default, `node_modules/.vite`, works. If you set `cacheDir` outside the project and your tsconfig lists `types`, every check fails with TS2688.
- **One position differs from `ng build`.** A template given as an expression, like `template: TEMPLATE`, gets its errors at that expression, not inside the string.
- **It installs TypeScript 7's binary for your machine.** The plugin lists TypeScript 7.0.2's 20 platform packages, `@typescript/typescript-<platform>-<arch>`, as optional dependencies, and your package manager installs the one that matches your OS and CPU: 26 MB on macOS arm64. The plugin runs that binary directly. It doesn't install the `typescript@7` package, so the app's `typescript` stays 6.0 and pnpm finds no second TypeScript to resolve the plugin's peer to. If TypeScript 7 has no binary for your platform, or you install with `--omit=optional` or `--no-optional`, every check reports one error that names the missing package. Set `typeCheck: false` there.
