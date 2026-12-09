---
title: Benchmark setup, Super Productivity
description: How the benchmark runs Super Productivity: its commit, the commands for ng serve and the plugin, the patch, the Karma specs and the result files.
---

# Super Productivity: how the benchmark runs it

[Super Productivity](https://github.com/johannesjo/super-productivity) is a to-do and time-tracking app: Material, NgRx, ngx-translate, Dexie, a plugin system, typia for runtime validation and a service worker. It's the one app here whose dev server is a JIT build, and the one with the most tests, 16,669 of them under Karma. Its numbers are on [Benchmarks on real apps](benchmarks); this page is how they were taken. [How the real-app benchmarks are run](benchmarks-method) has what's common to all nine apps.

| | |
|---|---|
| Source | [johannesjo/super-productivity](https://github.com/johannesjo/super-productivity) at [`65145cd`](https://github.com/johannesjo/super-productivity/commit/65145cdceec75286a32215fc519b5e8e6bb89a70) |
| Built with | Angular CLI, `@angular/build` |
| Its dev server | `ng serve` |
| Its production build | `ng build --configuration production` |
| Components | 252 |
| The page measured | The Today view, with the header or the side navigation |
| Specs | Karma and Jasmine in Chrome: 900 of 923 spec files, 16,669 tests |
| Backend | None needed |
| Measured in | [48178467485](https://github.com/push-based/vite-plugin-ngp/actions/runs/48178467485) on an AMD EPYC 9V45, [48196070280](https://github.com/push-based/vite-plugin-ngp/actions/runs/48196070280) on an Intel Xeon Platinum 8573C for the specs |

## The files

Everything the bench knows about this app is in the repo's `bench/real`:

- [`super-productivity.json`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/super-productivity.json), the pin: the commit, the install, both tools' commands, the gates and the edited files, each with a note saying why
- [`super-productivity.patch`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/super-productivity.patch): every change to the app's sources, with its reasons in the header
- [`super-productivity/vite.config.ngp.mjs`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/super-productivity/vite.config.ngp.mjs): the plugin's setup
- [`super-productivity/vitest.config.ngp.mjs`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/super-productivity/vitest.config.ngp.mjs): the plugin's side of the specs
- [`super-productivity/bench-specs.txt`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/super-productivity/bench-specs.txt): the spec files both sides run, and why the rest are left out
- [`super-productivity/`](https://github.com/push-based/vite-plugin-ngp/tree/main/bench/real/super-productivity): the rest of what's copied into the app

The measurements are in `bench/results`:

- [`ci-super-productivity.json`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/results/ci-super-productivity.json): dev server, edits, build
- [`ci-super-productivity.specs.json`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/results/ci-super-productivity.specs.json): the specs, rerun

## Run it

From the repo's `bench/` folder, after `pnpm toolchain`, `pnpm build` and `pnpm install` there:

```bash
node real.mjs super-productivity
```

```bash
NGP_TOOLCHAIN="$PWD/../toolchain/out" node run.mjs --apps super-productivity --tools ngp,cli
```

[Run it yourself](benchmarks-method#run-it-yourself) has the options, and how to run it on GitHub's runners.

## What the plugin's setup needed

The app's [`vite.config.ngp.mjs`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/super-productivity/vite.config.ngp.mjs) carries over what `angular.json` and the CLI do:

- tsconfig `paths` as Vite aliases, `angular.json`'s `assets` list, and Sass `loadPaths`.
- A stub for an external dependency the app names and doesn't install.
- **typia's compile-time transform.** Super Productivity validates with typia, and `ts-patch` gives `ng build` that transform for free. In the bench it's a Vite plugin that runs typia's TypeScript transformer over a TypeScript program ([`bench-typia.mjs`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/super-productivity/bench-typia.mjs)). Building that program is part of the plugin's start-up time.
- **The service worker.** Angular's own `ngsw-config` generator runs over Vite's output after the build ([`bench-ngsw.mjs`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/shared/bench-ngsw.mjs)).
- esbuild's CSS minifier, and decorator metadata off.

## What changed in the sources

The [patch](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/super-productivity.patch) makes two kinds of change, and `ng serve` and `ng build` compile the patched files too:

1. **`export type` on 7 re-export statements in 5 files.** A per-file compiler can't tell that `export {SomeInterface} from './x'` names a type, compiles it to a runtime re-export of nothing, and the browser refuses to link the module. TypeScript's own quick fix for its `isolatedModules` error (TS1205) wrote them, through [`isolated-modules-fix.mjs`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/isolated-modules-fix.mjs).
2. **Two casts in `datetime-picker.component.ts`.** The plugin type-checks with TypeScript 7, which infers `cal.activeDate` as `unknown` where TypeScript 6 infers `Date`.

## How its own tool runs

`ng serve` and `ng build --configuration production`, from the app's own `node_modules`.

The development configuration says `aot: false`, so **`ng serve` is a JIT build**. That's what the app's developers run, so that's what was measured. It has two effects: the CLI's dev server compiles no templates, where the plugin is always AOT, and a template edit reloads the page, because `ng serve` replaces templates in place only in an AOT build.

## What's rendered and edited

The template edit writes `src/app/features/work-view/work-view.component.html`, the Today view's template.

There's no `.ts` edit. The Today view renders no string literal from a component class; its text comes from translation files. So a class edit couldn't change anything the harness can see.

## The specs

The app's side is `ng test --watch=false` in the Europe/Berlin time zone, which is `npm run test:once`'s command, on `@angular/build:karma`. Its `karma.conf.js` is already a headless Chrome.

The plugin's side is Vitest 5 in browser mode on the same Chrome ([`vitest.config.ngp.mjs`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/super-productivity/vitest.config.ngp.mjs)), with the app's Vite config and typia transform and the [Jasmine shim](benchmarks-method#specs-arent-edited). Two things the config needed:

- `polyfills: ['zone.js']` in the `ngp()` call. It tells the plugin the app runs on zone.js, so it rewrites `async`/`await` into generators as `ng test` does. Without it `fakeAsync` can't flush a native `await`, and 35 spec files failed under Vitest only.
- A long `optimizeDeps.include`. Vite's dependency scan misses what only compiled code imports, here typia's internals and the Angular entry points templates use. So the config lists every `typia/lib/internal/_*` module and [`bench-optimize-deps.txt`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/super-productivity/bench-optimize-deps.txt), the optimizer's metadata after a complete run.

900 of the 923 spec files are in [the list](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/super-productivity/bench-specs.txt), and both sides count 16,669 tests over it. Of the 23 left out:

- 3 fail under Karma only, two of them by throwing between specs.
- 18 fail under Vitest only. Nine look services up by class name, which the plugin's async lowering changes: `DomRendererFactory2` reads `DomRendererFactory22`. Eight are assertions on layout, `-0` or translation keys. One closes the browser page when the whole file runs, and Vitest's run with it.
- 2 were flaky.

[`bench-specs-excluded.txt`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/super-productivity/bench-specs-excluded.txt) has each left-out file's first error per side.

## What isn't measured

- **A `.ts` edit**, for the reason above.

A result that was measured and isn't published yet is listed in the note at the top of [Benchmarks on real apps](benchmarks), with the reason.
