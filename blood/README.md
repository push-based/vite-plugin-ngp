# Full-send in Blood: the pilot

Can a rewrite in [Blood](https://github.com/anomalyco/blood) make Angular's pure-Rust compiler ("full-send") faster?
This is the first crate, `ng-shadow-css`, which scopes component styles. It lives on `bench/blood` only.

## Result

The port gives the same output as Angular's crate and is 14 to 65 times as fast. **That is the algorithm, not the
language:** the same algorithm in Rust is as fast.

One thread, median time for all stylesheets, 30 Dec 2026, Apple M4 Max, Blood 0.0.28:

| | Material: 57 sheets, 368 kB | Generated app: 196 sheets, 15 kB |
|---|---:|---:|
| Angular's crate | 47.2 ms | 10.83 ms |
| Angular's crate, mimalloc | 44.7 ms | 8.99 ms |
| Rust twin | 3.81 ms | 0.189 ms |
| Rust twin, mimalloc | 3.33 ms | **0.145 ms** |
| Blood | **3.13–3.19 ms** | 0.165–0.167 ms |

- Angular's crate runs about 35 backtracking regexes. The port and the twin scan the bytes by hand.
- Against the twin on mimalloc, Blood is 4% faster on large stylesheets and 15% slower on small ones. With 4 threads:
  4% faster and 21% slower.
- Blood does beat Rust on the system allocator, by 13–18% with one thread and by up to half with four. mimalloc gives
  Rust most of that.
- Blood took 14–15% less time than the first twin, which built a new substring searcher on every call; keeping them closed the
  gap. Compare tuned code with tuned code.
- Blood's time includes a copy of the output through the C interface, which matters most for small stylesheets.
- Other programs kept the machine at a load of about 9 of 14 cores. The engines ran in turns, so all had the same load.

Scoping these styles is about 1% of what full-send spends on the generated app, so this crate alone won't show there.

## The same output

- Angular's own tests, unchanged: 142 pass and 2 are ignored, as they are upstream. Ten of them need a callback or a
  function that the C interface doesn't have, so they run on the twin there, and are repeated in Blood in
  `shadow-css/src/rules_tests.blood`.
- `conformance/src/bin/fuzz.rs` compares the port, the twin and Angular's crate on random stylesheets: 2.4 million on the
  final code, no differences. It leaves out what its header lists.

## Run it

You need Blood 0.0.28, and Angular's source from `pnpm toolchain`.

```sh
cd blood/shadow-css
. ./env.sh
blood test . --release
cd conformance
cargo test --release --features blood      # or twin
cargo run --release --features blood --bin fuzz -- 20 1
cargo run --release --features blood,mimalloc --bin bench -- <corpus> 1
```

`corpus.mjs` writes the corpus from an unpacked `@angular/material` package and an app of `bench/`.

# All of full-send

The second question: how fast can the complete full-send get while Angular's source stays as it is? Everything here is
Rust: the binding in `toolchain/fullsend-napi`, and how the engine is built.

The compile takes 31% less time on one thread and 39% less on four. A whole production build takes 11 to 18% less.

The compile alone, generated app (1,089 files), fastest pass, 30 Dec 2026, Apple M4 Max:

| | Before | Tuned | Time | Instructions |
|---|---:|---:|---:|---:|
| 1 thread | 1,049 ms, 363 MB | 729 ms, 462 MB | -31% | -45% |
| 4 threads | 335 ms, 368 MB | 206 ms, 493 MB | -39% | -45% |

`vite build` from start to exit, best of four, the same output files byte for byte:

| | Before | Tuned | |
|---|---:|---:|---:|
| 5,000 components, no type-check, no cache | 3.84 s | 3.28 s | -15% |
| 5,000 components, no type-check, empty cache | 4.62 s | 4.05 s | -12% |
| 5,000 components, type-check, empty cache | 4.89 s | 4.34 s | -11% |
| 5,000 components, type-check, full cache | 4.26 s | 3.49 s | -18% |
| 1,000 components, type-check, empty cache | 1.47 s | 1.30 s | -12% |

The type-check is tsrs. The builds of 5,000 components had four compile threads; the last row had the default number.

- **mimalloc** is the largest part: 32% fewer instructions.
- **Folder listings are remembered** (`cached_fs.rs`), so resolving an import rarely goes to disk. An edit clears them.
- **The plugin gets the part of the analysis it reads** (`metadata.rs`): 7 MB of JSON for 5,000 components instead of 78,
  which Node parsed on its main thread. The output cache's key needs the rest, so Rust adds a hash of it
  (`fingerprint.rs`).
- **Closing the compiler happens on another thread**, which saves about 0.1 s at the end of the larger build.
- **Link-time optimization and a profile** (`bench/build-tuned.sh`) make up the rest.

What it costs: 100 to 125 MB more memory, and an engine that takes two full compiles to build. `build-engines.sh` still
builds the engine without mimalloc or the profile. All of this was measured on macOS only.

On four threads or more, the build waits for the main thread more than for the compiler: Vite, Rolldown and the plugin's
own JavaScript. With a full cache, which skips code generation, 5,000 components still take 3.5 s. What's left in the
engine is spread over the template parser, the pipeline and the analyzer, with no single slow spot.

## A build that compiles its program ahead

The redesign that follows from that last paragraph (`packages/vite-plugin-ngp/src/build-ahead.ts`). The entries' tsconfig
names the program, so a build starts compiling all of it at once instead of waiting for Vite to ask for each module.

- **One compile for both bundles.** Rolldown calls the plugin only for code that mentions Angular or has a decorator.
- **The compiler, the type-check and Rolldown run one after the other.** Rolldown reads the whole program within half a
  second once it gets the modules, and holds it to the end. So it gets none until the compiler has closed and the check
  is through. `memory.rs` has every thread give back what it freed: without that, closing the compiler returned nothing.
- **The type-check has the machine to itself**, reading blocks the engine wrote. With tsrs it writes no build info: a
  warm check of the demo takes as long as one without, and writing it costs 0.7 s.
- **Only plugins that read the output have output hooks.** Rolldown copies every chunk into JavaScript for each of them.
- **Six threads analyze** (`pool.rs`). They share one lock on the table of file names, and sixteen took longer.
- **A module another plugin changed** is compiled from its changed code, and the type-check runs again over that.

The demo ([large-angular-vite-demo](https://github.com/push-based/large-angular-vite-demo), 26,000 modules in each
bundle), type-checked, empty cache, median of three, 30 Dec 2026, Apple M4 Max. Memory is the peak of all processes:

| | Check beside Rolldown | One after the other |
|---|---:|---:|
| Browser bundle | 10.2 s, 5.3 GB | 10.9 s, 3.9 GB |
| Browser and server bundles | 15.2 s, 5.6 GB | 14.9 s, 5.0 GB |

It has a cost: a full-send build no longer caches compiled modules, since reading an entry takes longer than compiling.

## A dev server that analyzes what the page asks for

A page of the demo asks for about 600 of the program's 29,000 files. But to compile a directive or a pipe, ngp's analyzer
has to know which NgModule declares it. For the first one it analyzes the whole program, and keeps the result: 1.7 GB.

- **Only files that import `NgModule` can hold one.** `program.rs` follows the program's imports itself, with ngp's own
  resolver, and parses each file without analyzing it. The files that import `NgModule` become the analyzer's entry
  points through its public API, in the order it would have found them. It then finds the same NgModules. In an app
  without any, it analyzes nothing but what the page asks for.
- **The next start reads almost nothing.** `record.rs` keeps the folder listings and each file's imports in Vite's
  `cacheDir`. A file or folder counts as unchanged when its inode, size and times are the same.
- **On macOS, memory pages are claimed as they fill up** (`memory.rs`). What the walk gave back counted as the process's
  again as soon as the analysis reused a little of it: 236 MB in the engine for 582 compiled files, against 133 MB now
  (local, Apple M4 Max). Linux isn't affected.
- **Edits are followed**, and so are files that come and go: an NgModule that starts or stops declaring a component
  makes that component's file stale.

- **One compiler makes the hot updates too.** An update module lists what its whole import cycle uses, which took a second
  project. A program without NgModules gives the same from the first one, and saves 40 to 50 MB after many edits.
- **A component's scope comes from its NgModule's file**, for its compile and its updates alike, as in the hybrid
  compiler. Before, 314 of OpenProject's 337 components got an update that didn't fit the page.

`few-files.test.mjs` compares it with an analyzer that reads the whole program, at the start and after each kind of
edit. Every file of four apps also compiles to the same metadata, code, diagnostics and type-check block: 26,679 files,
332 of them with a class that an NgModule declares.

## A dev server that doesn't load TypeScript

`typescript`, `@angular/compiler-cli` and `@angular/compiler` take 130 MB, and a dev server held them for a few answers:

- **What the tsconfig says**: the engine reads it itself. The type-check needs the list of files too, and asks a process
  that exits (`tsconfig.ts`). A worker thread doesn't give the memory back.
- **Whether an edit can be applied in place** (`hmr-candidates.ts`): Vite's parser. It's asked before the edited file is
  analyzed, so an edit that needs a reload no longer waits for that.
- **Scoping a component's stylesheet**: Angular's own port in Rust. It gives the same for every stylesheet of the four
  apps. It treats a byte order mark differently, so those stylesheets still go to Angular's JavaScript.
- **Linking**: loaded by the first library to link, which is on a start with no cache.

And once the dev server has been idle for three seconds after a compile, the engine gives back what the compiles left
unused, and forgets the folders it listed and where each import led, as every edit makes it do anyway. mimalloc lets one
thread at a time return pages to the system, so the last to do it waits for the others. The program is a few flat lists:
14,000 allocations on the demo instead of 85,000. On Linux, mimalloc also asked for huge pages, and a 2 MB page that
holds a little counts whole: 50 of the engine's 140 MB on CI (run 52858664384). `build-engines.sh` builds it without
(`MI_NO_THP`). What's left is about 84 MB, of which 33 MB are the analyzer's parse trees and 17 MB four copies of
Angular's DOM schema.

The start page of the demo with a warm cache, main process: 487 MB before, 380 MB now, and 423 MB with `fastCompile`
(local, macOS, Apple M4 Max).

## One question per page

Angular's HMR code has every component import its update module as it loads. The plugin compiles a component again after
an edit, so on the demo's start page 65 requests got 65 empty modules, on every load and on the reload that shows a class
edit. The page now asks once which updates it missed (`component-updates.ts`), and only a component on that list imports
one. The case the call is for still works: a template saved between the fetch of its component and its start.

## Three compilers, three workloads

`bench/full-build` times the demo on GitHub's runners with the released compiler, full-send and Analog's `fastCompile`:
full builds, incremental builds after one page changed, and the dev server. It runs on a push to
`bench/full-send-refresh`, and the tables are in the run's summary. Those are the numbers to quote.

## The same output

- `bench/outputs.mjs`: all 1,089 files the same as from the engine before, with maps, diagnostics and type-check blocks,
  with and without HMR.
- `toolchain/fullsend-napi/smoke.mjs`, against hybrid ngp: 0 failures.
- The plugin's tests with `NGP_COMPILER=full-send`: all pass but two, which look inside the hybrid compiler's analyzer
  (`entry-points.test.mjs`), and five are skipped, for the output cache.
- `bench/with-rolldown.mjs`: Rolldown has a copy of mimalloc too, and on macOS two copies that share a thread-local slot
  crash the process. Ours is built with a slot of its own.

## Run it

```sh
blood/bench/build-tuned.sh <app>
node blood/bench/compare.mjs <app> 3 before=<ng_fullsend.node> tuned=toolchain/out/engines/fullsend-tuned/ng_fullsend.node
```

The app is one that `bench/` generates.
