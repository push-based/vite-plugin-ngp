# End-to-end benchmark

This measures vite-plugin-ngp against the three other ways to run Angular on Vite or in Angular's own build: the Angular CLI (`ng serve` and `ng build`), Analog's `@analogjs/vite-plugin-angular`, and VoidZero's `@oxc-angular/vite`. It times what a developer waits for, from process start to pixels in a real browser, on the same apps with the same Angular, and records how much memory each tool's processes hold while it does. The results and what they mean are on the docs site's [Performance page](../site/content/performance.md), for the generated apps, and its [Benchmarks page](../site/content/benchmarks.md), for nine real open-source apps against their own build tool. This page is for running it again.

## What it measures

| Metric | From | To |
|---|---|---|
| Dev server, cold start | spawning the dev server, with every cache deleted | the first contentful paint of the rendered app in headless Chrome |
| Dev server, restart | the same, keeping the caches the previous start wrote. That one stays up for 15 seconds after its page has settled: a dev server writes them when nobody is waiting for it | the same |
| Template edit | writing an external template | the new element in the DOM, and whether the page reloaded to get it |
| `.ts` edit | changing a signal's initial value in a page component | the new text in the DOM (every tool reloads the page for this) |
| Production build | spawning the build, with caches deleted | the process exiting |
| Bundle size | the build's output | all JavaScript, and the initial part (what `index.html` loads plus its static imports), raw and gzipped |
| Type error in dev (ngp and the CLI only) | planting `{{ benchMissingN }}` in a template | the dev server's terminal naming `benchMissingN`; then, after removing it, the terminal reporting the app clean |
| Memory | every start, edit series and build | the peak resident memory of the tool's whole process tree, sampled every 100 ms with `ps`, and for a dev server what it holds once the page has rendered and settled, and after the edits |

Memory is the sum of each process's resident set size: the Vite or CLI process plus what it spawned, which is esbuild, the plugin's type checker (tsrs, or `tsgo` in the `ngp-tsgo` variant), Sass's Dart VM and worker processes, depending on the tool. Pages shared between processes count once per process, so a tree's sum is an upper bound. It's the number `top` would add up, and the one a laptop runs out of. Headless Chrome isn't in it. A build's samples also record which programs the peak was made of, such as `node` and `tsrs`, and the report prints that split next to the lowest and highest peak of the series. See [lib/memory.mjs](lib/memory.mjs).

Starts and builds take 1 warm-up and 5 measured runs by default. Edits take 2 warm-ups and 10 measured edits in one dev-server session. Reported numbers are medians. A result whose median absolute deviation exceeds 5% of its median is marked noisy in the report.

Starts and builds run in rounds, one tool after another, so a slow drift in the machine's load spreads across all tools instead of landing on one.

## What has to hold before a number counts

A sample that fails any of these is not timed, and the report marks the tool as failed for that metric.

1. **The app rendered.** For a generated app: every feature link in the shell and the first lazy route's page heading.
2. **No errors.** No `console.error`, uncaught exception or HTTP error in the page. The one exception is `/favicon.ico`: the generated apps have none and Chrome asks anyway.
3. **The page settled.** If Vite's dependency optimizer reloads the page after its first paint, the harness waits for the reload and times the document that stays. `firstPaint` in the result files keeps the earlier paint.
4. **The edit arrived and stuck.** The marker the edit wrote is in the DOM, and still there 800 ms later.
5. **The build boots.** It exits 0, renders the app from a static server, and renders a second lazy route after a router navigation. Until 4 December 2026 the last two waits returned at once without checking (Puppeteer took the gate's source as an expression whose value, a function, is truthy), so result files from before then checked builds for errors only.
6. **The specs passed.** A spec run counts if it exits 0 and its summary names passed tests and no failed ones. A suite of thousands of tests has a timing-sensitive test or a browser page that closes now and then, on either side, so a failed spec run is retried once; the result file keeps the failure, and the report lists every retry. A second failure in a row fails the series.
7. **The app is unchanged.** A SHA-256 over `src/` before and after every app's run.

## Run it

You need Node 26 (`nvm use` in the repo root), pnpm, Chrome, and an ngp build (`pnpm toolchain` in the repo root, then `pnpm build` for the plugin).

```bash
cd bench && pnpm install
```

```bash
node apps.mjs
```

That writes the three generated apps to `.work/apps.noindex`. Then, from `bench/`:

```bash
NGP_TOOLCHAIN="$PWD/../toolchain/out" node run.mjs --apps standalone-1000-s1 --max-load 6
```

Options: `--apps` (`standalone-100-s1`, `standalone-1000-s1`, `standalone-5000-s1`, and the real apps below), `--tools` (`ngp`, `cli`, `nx`, `analog`, `oxc`, plus the variants below), `--metrics` (`dev-cold`, `dev-warm`, `edit`, `build`, and `typecheck`, which isn't in the default set), `--runs`, `--warmup`, `--edits`, `--edit-warmup`, and `--max-load`, which holds each sample until the 1-minute load average is below that number. Results go to `results/<timestamp>.json` unless `--out` says otherwise. A full run of the generated apps took about an hour on an M2 Max.

```bash
node report.mjs results/*.json
```

That prints the markdown tables. A later file wins over an earlier one for the same app, tool and metric, so you can rerun one series and merge it.

```bash
node charts.mjs --generated results/<generated>.json --real results/ci-super-productivity.json,results/ci-ghostfolio.json
```

That draws the figures on the docs site's Performance and Benchmarks pages into `site/content/charts/`, from the same files: horizontal bars per tool and app on one scale, the plugin's in the brand violet and the others' in gray, with the fastest edit marked on the edit figures and the bundle figures showing gzipped JavaScript, all of it and the initial part. It also draws the figure each page opens with, `glance.svg` and `real-glance.svg`: a row per headline metric with one bar per tool, one under the other from the same edge, each metric on its own scale, and how many times lower the plugin's median is than the CLI's. Every other tool's value is followed by how many times the plugin's it is, and under its axis a figure says that shorter is better and when and on what it was measured: the day, machine, Angular version and plugin commit of the result files you passed. A figure is 552 pixels wide, the docs column's width. The site inlines them, so they take the site's colors and dark theme; [docs/decisions.md](../docs/decisions.md) entries 51, 92, 95 and 99 say why. With `--builds results/<builds>.json`, a run of matched builds (`ngp-tsrs-nocache`, `cli` and `analog-tc` type-checked, `ngp-nocache`, `analog` and `oxc` without), the build figures and the glance figure's build rows come from that file alone, so every build bar ran on one machine. Rerun it whenever the files behind a page change, and commit the SVGs with the page.

## The tools, and how each is set up

Every tool runs from `bench/node_modules` with Angular 22.3.2, the version ngp is built from, and the three Vite plugins with Vite 8.3.4. The Angular CLI's own packages, `@angular/cli` and `@angular/build`, are 22.3.0: the CLI is released from another repo and has no 22.3.2, so 22.3.0 is its newest 22.3 release. Each one gets its README's setup and nothing else, written into the app by [lib/tools.mjs](lib/tools.mjs). The only additions are a separate `cacheDir` and `build.outDir` per tool, so no tool reuses another's dependency cache or output.

| Tool | Dev | Build | Type-checks? |
|---|---|---|---|
| vite-plugin-ngp | `vite` with `ngp({typeChecker: 'tsrs'})` | `vite build` | yes, in a background tsrs process in dev, and before a build finishes |
| Angular CLI | `ng serve` (development) | `ng build` (production) | yes, in both |
| Analog | `vite` with `angular()` and `resolve.mainFields: ['module']` | `vite build` | no: `disableTypeChecking` defaults to true |
| @oxc-angular/vite | `vite` with `angular()` | `vite build` | no, by design |

Six variants are opt-in, for questions the defaults can't answer: `ngp-notc` (`typeCheck: false`, to compare builds with the tools that don't type-check), `ngp-nocache` (`typeCheck: false` and `cache: false`, to see next to `ngp-notc` what writing the output cache costs a cold build), `ngp-tsrs-nocache` (tsrs's type-check with `cache: false`, so a cold build type-checks like `ng build` and writes no cache), `ngp-tsgo` (the plugin's default `typeChecker: 'tsgo'`, to compare its check with tsrs's), `analog-tc` (`disableTypeChecking: false`, to compare type-checked builds with Analog's) and `analog-hmr` (`liveReload: true`, Analog's opt-in component HMR).

Where the setup isn't what a user would get from `npm install`, and why:

- **Analog is 2.8.2-beta.1, patched.** The latest stable, 2.8.1, fails `vite build` on Angular 22.3: its build optimizer calls `@angular/build`'s private `JavaScriptTransformer` without the `initializeHash()` call that 22.2 started to require. 2.8.2-beta.1 adds the call behind a version check, but the check computes the version with `Number('0-next.4')`, which is `NaN` for a prerelease, so it still fails. [patches/](patches) changes that one line to `parseInt`. On a stable Angular 22.2 or later, the unpatched beta would take the same path.
- **The plugin type-checks with tsrs, not its default `tsgo`.** The `ngp` tool on the generated apps and every real app's `vite.config.ngp.mjs` but Bitwarden's set `typeChecker: 'tsrs'`: it's the faster of the two checkers the plugin offers, and the bench measures the plugin at its best documented setup. The bench installs tsrs 0.16.0-ts7.1.0-dev.20260929 and links it into each real app. Bitwarden checks with `tsgo`, because tsrs reports a TS7022 there that fails the build. Results from before 14 Dec 2026 ran `ngp` with `tsgo` and named the tsrs variant `ngp-tsrs`. Specs aren't affected: the plugin doesn't type-check under Vitest.
- **@oxc-angular/vite 0.0.41 targets Angular 22.2.2's output.** It doesn't use Angular's compiler at all, so the Angular version only matters at runtime here.

## Real apps

Nine open-source Angular apps run against their own build tool, with the plugin set up on them the way the docs say to move an app off `ng build`. Each is pinned in [real/](real): `<name>.json` has the repo, the commit, the install command, how its CLI serves and builds it, how the harness tells it rendered, and which files an edit touches, with a `*Notes` field beside each choice saying why. `<name>/` has the files the bench adds to the app, and `<name>.patch` the changes to its sources, each with a header saying why.

| App | Built with | Components | What the plugin's setup needed |
|---|---|---:|---|
| [Super Productivity](https://github.com/johannesjo/super-productivity) `65145cd` | Angular CLI, `ng serve` and `ng build --configuration production` | 252 | tsconfig paths as Vite aliases, angular.json's `assets` list, Sass `loadPaths`, a stub for an uninstalled external dependency, typia's compile-time transform ([bench-typia.mjs](real/super-productivity/bench-typia.mjs)), esbuild's CSS minifier, decorator metadata off, the service worker ([shared/bench-ngsw.mjs](real/shared/bench-ngsw.mjs)) |
| [Ghostfolio](https://github.com/ghostfolio/ghostfolio) `204f0d8` | Nx 23.3.3, `nx run client:serve:development-en` and `nx run client:build:production` | 157 | tsconfig paths as Vite aliases, 13 locales as the `i18n` option, a stub API ([api-stub.mjs](real/ghostfolio/api-stub.mjs)) that both tools talk to, decorator metadata off, the service worker |
| [paperless-ngx](https://github.com/paperless-ngx/paperless-ngx) `1d0211b`, `src-ui/` | Angular CLI, `ng serve` and `ng build --configuration production` | 119 | 37 locales as the `i18n` option, a stub API with the status WebSocket, a `paths` entry for TypeScript 7's removed `baseUrl`, `@angular/localize` in `types` |
| [Squidex](https://github.com/Squidex/squidex) `7b840cc`, `frontend/` | Angular CLI, `ng serve` and `ng build` | 304 | a stub that stands in for the ASP.NET backend, including what it injects into `index.html`; no source change for the plugin |
| [Kavita](https://github.com/Kareadita/Kavita) `1f54e77`, `UI/Web/` | Angular CLI, `ng serve --configuration proxy` and `ng build --configuration production` | 312 | a stub API, and one pipe without its class type parameter (TS2314 in the plugin's type-check) |
| [OpenProject](https://github.com/opf/openproject) `3026e8d`, `frontend/` | Angular CLI on `@angular-builders/custom-esbuild`, `ng serve` and `ng build --configuration production` | 340 | a page standing in for Rails, the Rails translations written without Ruby, esbuild's two plugins as Vite plugins, decorator metadata on, `preserveSymlinks`, a declaration file for ng-dynamic-component, and lazy NgModule-scope imports in the dev server |
| [DSpace](https://github.com/DSpace/dspace-angular) `bc555df` | Angular CLI on `@angular-builders/custom-webpack`, `ng serve` and `ng build --configuration production` | 883 | the Angular 20 to 22.3 upgrade (both tools), DSpace's webpack config as small Vite plugins (decorator registries, copy patterns, Sass resources, compression), the three theme stylesheets built on request, a stub API from saved demo responses |
| [Ever Gauzy](https://github.com/ever-co/ever-gauzy) `e261a55` | Nx 23.3.3 on `@angular-builders/custom-webpack`, `nx serve gauzy` and `nx build gauzy --configuration production` | 1,162 | 36 workspace libraries compiled from source through tsconfig paths, React files in two UI plugins, a default import for `moment` in 65 files, one copy of Angular instead of one per workspace package, HMR off |
| [Bitwarden web vault](https://github.com/bitwarden/clients) `9693c4b`, `apps/web/` | webpack with `@ngtools/webpack`, as its own scripts run it (`bench-webpack.mjs`): the dev server and the production build of the open-source edition | 720 | the upgrade to Angular 22.3 and TypeScript 6 that its migration branch makes, a stub for the server config it asks for, Tailwind through PostCSS, the Rust SDK's WebAssembly, `cssMinify: false` for a Tailwind rule Lightning CSS rejects, HMR off |

```bash
node real.mjs <name>
```

That clones the app at its commit into `.work/real.noindex/<name>`, pins every `@angular/*` package to `22.3.2` and the ones the Angular CLI releases (`@angular/cli`, `@angular/build`, `@angular/pwa`, `@angular/ssr`, `@angular-devkit/build-angular`) to `22.3.0`, runs the app's own install, applies the patch, writes a root `index.html` from the app's own plus the stylesheet links and entry script its CLI injects, and copies `vite.config.ngp.mjs` and its helpers in. A pin can also say:

- `root`: the folder the Angular app is in, for an app inside a larger repo (`src-ui`, `frontend`, `UI/Web`). Git and the patch work on the repo; everything else, paths in the pin included, is relative to `root`.
- `extraPins`: further packages to move with Angular, for a CLI that needs a matching release of something the rules above don't cover (`@angular-devkit/architect`, `@angular-builders/custom-webpack`).
- `nxVersion`: the Nx release to move `nx` and the `@nx/*` packages to.
- `pinWorkspaces`: pin every `package.json` git tracks, peer ranges included, and the root's Yarn `resolutions` and npm `overrides`, for a monorepo whose workspace packages name their own Angular.
- `setup`: commands that run after the copy, for a step that needs a file from `real/<name>/`.
- `stub`: a script that stands in for the app's backend, its port and the paths both tools proxy to it. It answers what the gated pages ask for and logs and 404s anything else.
- `test`: how both sides run the app's specs. `specs` is a list in `real/<name>/` of the spec files that pass under both, with why the rest are left out. `cli` and `ngp` each give a script to run with Node, the arguments to add per spec file, the caches `test-cold` deletes, and two patterns that find the passed and failed counts in the output. An app without specs has `testNotes` instead, saying why.
- `cli.ciSkip`: metrics the app's own CLI can't run on a GitHub runner at all, each with the reason, which the report prints in place of a number. A top-level `ciSkip` skips both tools, for a comparison that has nothing to compare with once one side can't run. Only Ever Gauzy has them: Nx's dev server and its full Jest run need more memory than the runner has.

An app with no `index.html` of its own (OpenProject's pages come from Rails) ships one in `real/<name>/`. Then:

```bash
NGP_TOOLCHAIN="$PWD/../toolchain/out" node run.mjs --apps super-productivity,ghostfolio --tools ngp,cli,nx
```

A real app runs under two tools: the plugin, and the one CLI it's built with (`cli` is the Angular CLI, `nx` is Nx; the harness skips the other). Analog and `@oxc-angular/vite` aren't set up on the real apps.

What each app needed, how its own tool runs, its stub, its specs and what isn't measured are on the app's page of the docs site: [Super Productivity](../site/content/benchmarks-super-productivity.md), [Ghostfolio](../site/content/benchmarks-ghostfolio.md), [Kavita](../site/content/benchmarks-kavita.md), [paperless-ngx](../site/content/benchmarks-paperless-ngx.md), [Squidex](../site/content/benchmarks-squidex.md), [OpenProject](../site/content/benchmarks-openproject.md), [DSpace](../site/content/benchmarks-dspace.md), [Ever Gauzy](../site/content/benchmarks-ever-gauzy.md), [Bitwarden](../site/content/benchmarks-bitwarden.md). When you change a pin, a patch or an app's config, update its page. [How the real-app benchmarks are run](../site/content/benchmarks-method.md) has what's common to all nine: the steps, the gates, the runners and the result files.

What holds across the apps, and why the comparison is fair:

- **Both tools get the same sources, patches included.** The patches are small and mechanical. Super Productivity: `export type` on 7 re-export statements that TypeScript's `isolatedModules` check flags (TS1205), written by TypeScript's own quick fix through [real/isolated-modules-fix.mjs](real/isolated-modules-fix.mjs), because a per-file compiler can't tell a re-exported interface from a value and the browser refuses to link the module; plus two casts TypeScript 7 needs. Ghostfolio: one such `export type`, and `$any()` on two expressions where ngp's type-check blocks report a TS2774 that ngc's don't. `ng build` and `nx build` compile the patched files too.
- **Both tools do the same job.** Where the plugin has no option for something the app's CLI does, the bench adds it next to the plugin, in the app's `vite.config.ngp.mjs`, as a Vite user would: a Vite plugin that runs typia's TypeScript transformer over a TypeScript program (Super Productivity validates with typia, and `ts-patch` gives `ng build` that for free), and Angular's `ngsw-config` after the build for the service worker both apps register. These cost the plugin time that `ng build` also spends; they're in its numbers.
- **Some setups work around plugin bugs, and say so.** Each is in the app's `vite.config.ngp.mjs` or patch, with a comment:
  - a pipe class with a type parameter fails the plugin's type-check with TS2314 (Kavita's patch);
  - an input with a `transform` fails it with TS2339 on `ngAcceptInputType_*` (Ever Gauzy's and OpenProject's patches turn three inputs into setters);
  - ngp's type-check blocks report TS2341 for `private` members a template reads and TS2872 for `@if` over an object literal, where ngc reports nothing (OpenProject's patch);
  - ngp can't read ng-dynamic-component's declarations and drops the scope of every NgModule that imports it (OpenProject's `ng-dynamic-component.ngp.d.ts`);
  - in the dev server, NgModule scopes add import cycles that break at module evaluation (OpenProject's `lazyComponentDependencies()`, and `hmr: false` on Ever Gauzy);
  - the compiler resolves `@angular/router` from a nested workspace copy, and the app stops with NG0309 (Ever Gauzy's `bench-dedupe-angular.mjs` removes the copies, for both tools);
  - the type-check drops the tsconfig's `files`, so a global type only `files` brings in is missing (paperless-ngx's patch names `@angular/localize` in `types`).
- **TypeScript 7 is stricter than 6.** The plugin type-checks with TypeScript 7, which removed `baseUrl` (paperless-ngx), always has `esModuleInterop` on, so `import * as moment` can't be called (Ever Gauzy: a default import, written by [real/namespace-call-fix.mjs](real/namespace-call-fix.mjs) from TypeScript's own quick fix), and rejects a few assignments 6 accepts (OpenProject: one cast). Both tools compile the changed files.
- **Jest suites run under Vitest through one shim, not edited specs.** paperless-ngx, Ghostfolio and Ever Gauzy test with Jest (jest-preset-angular, jsdom). Each app's `vitest.config.ngp.mjs` runs the same spec files on jsdom with Vitest's globals and [shared/bench-jest-compat.mjs](real/shared/bench-jest-compat.mjs): a `jest` global that is Vitest's `vi` plus what it names differently or lacks (`replaceProperty`, Jest's fake-timer set, arrow functions as constructor mocks), `jest.mock` rewritten to `vi.mock` so Vitest hoists it, `@jest/globals`, `fit`/`xit`/`xdescribe`, and Jest's `done` callback, which Vitest 5 dropped. `jest.requireActual` becomes an awaited `vi.importActual` in an async factory. The shim's Vite plugin runs after vite-plugin-ngp, so those factories stay native async functions; lowered for Zone.js, they'd call a helper defined below the hoisted `vi.mock`. jest-preset-angular's `setupZoneTestEnv` and `setupZonelessTestEnv` are mapped to ES module copies ([shared/bench-jest-zone.mjs](real/shared/bench-jest-zone.mjs), [shared/bench-jest-zoneless.mjs](real/shared/bench-jest-zoneless.mjs)) so the app's own setup files run unchanged and TestBed starts on the one linked Angular. Each `real/<name>/bench-specs.txt` lists the files that pass under both runners, with a header saying how it was made and why each excluded file is out; the pin's `test` object says how each side runs them. Coverage is off on both sides, and each runner keeps its default parallelism. Vitest runs in its default pool, which builds a fresh jsdom for every spec file, as Jest does. That's slow in Vitest: building jsdom took 37% of paperless-ngx's run, and Vitest took twice as long as Jest on it (32 against 16 seconds on 4 workers, on the laptop). Its `vmForks` pool shares one jsdom across a worker process's files and took 10 seconds for the same 1,944 tests, but that's less isolation than Jest gives, and Bitwarden's specs don't survive it (279 of 964 files fail). So the comparison stays on the default pool, and `BENCH_VITEST_POOL=vmForks` (the workflow's `vitest_pool` input) measures paperless-ngx and Ghostfolio in `vmForks` for a note on the Benchmarks page; those result files are named `vmforks-<app>.json` so they stay out of the comparison.
- **Karma suites run under Vitest in a browser through one Jasmine shim, not edited specs.** Super Productivity and DSpace test with Karma and Jasmine in Chrome. Their `vitest.config.ngp.mjs` run the same spec files in Vitest's browser mode on the same system Chrome (`CHROME_PATH`, headless, `--no-sandbox`), with the app's test polyfills and `test.ts` as setup files and [shared/bench-jasmine.mjs](real/shared/bench-jasmine.mjs) between them: Jasmine's `describe`/`it` with `done` callbacks and a shared `this`, every body in zone.js's ProxyZone (so `fakeAsync` and `waitForAsync` work), spies on `vi.fn` with Jasmine's `and`/`calls`/`withArgs` (and `spyOn` restored after each spec), `jasmine.createSpyObj`, the asymmetric matchers, `jasmine.clock()` on Vitest's fake timers, `addMatchers` (jasmine-marbles), `expectAsync`, and the matchers Vitest lacks or reads differently (`toBeTrue`, `toHaveBeenCalledOnceWith`, `toHaveSize`, Jasmine's deep `toContain`, `toThrowError(Type, message)`, `withContext`). Their `ngp()` call also gets `polyfills: ['zone.js']`, which adds no import under Vitest but tells the plugin the app runs on zone.js, so it rewrites `async`/`await` into generators as `ng test` does; without it `fakeAsync` can't flush a native `await`, and 35 of Super Productivity's spec files failed under Vitest only. The Karma side runs `ng test` with the app's own karma.conf.js through a `karma.bench.cjs` that adds [shared/bench-karma.cjs](real/shared/bench-karma.cjs): `CHROME_BIN` from `CHROME_PATH`, a headless launcher where the app's isn't, and a reporter line the harness counts. [real/spec-list.mjs](real/spec-list.mjs) made each `bench-specs.txt`: every spec file once on each side (Karma's file per spec comes from [shared/bench-karma-client.js](real/shared/bench-karma-client.js), loaded only then, which also keeps an error thrown between specs from ending Karma's run), the files that pass on both kept, then the list rerun on both sides and anything that failed dropped; `bench-specs-excluded.txt` beside it has each left-out file's first error per side. Two differences stay in the numbers. Vitest isolates each file, so a spec file that imports another spec file's helpers runs that file's tests again; Karma runs them once. And Karma compiles the specs JIT, where Angular 22's `@Component` decorator still defaults to `ChangeDetectionStrategy.Eager`, while the plugin compiles them ahead of time, where the default is OnPush; the specs that only pass one way are out of the list.

## The generated apps

[corpus/generate.mjs](corpus/generate.mjs) is the bench repo's generator, vendored. It writes the same `src/` byte for byte for the same size and seed. It adds the `serve` target `ng new` writes, which the bench repo didn't need, and records in `manifest.json` which files the harness edits: the first route's page component, and the first external template that route renders outside a `@defer` block. The bench repo's [methodology](https://github.com/push-based/ng-hybrid-preprocessor-bench/blob/main/docs/methodology.md#corpus) describes what's in the apps.

## On CI

[.github/workflows/bench-real.yml](../.github/workflows/bench-real.yml) runs the real apps on GitHub's Ubuntu runners, one app per job on its own runner: it builds ngp, installs the app at its commit, runs `run.mjs`, and a last job merges the result files into one report in the run's summary. Start it from the Actions tab ("Run workflow"), or:

```bash
gh workflow run bench-real
```

The harness runs every timed command without the `CI` variable GitHub sets. The Angular CLI turns its persistent build cache off when `CI` is true, so a CLI restart on a runner would be a second cold start, and a developer's machine doesn't set it. Results from before 9 December 2026 were taken with it set: in those, the CLI's restart is a cold start.

It isn't run on every push, because a full run takes one to three hours per app, specs included. The result files behind the Benchmarks page are copied from the run's artifacts into [results/](results) as `ci-<app>.json`; each records the run's URL, the runner's CPU, cores and memory. A rerun of some of an app's metrics goes next to it as `ci-<app>.<what>.json`, such as `ci-bitwarden.specs-cold.json`. That name sorts after the app's main file, and `report.mjs` and `charts.mjs` take the last file's result for each app, tool and metric, so pass them the files in that order: `results/ci-*.json` does.

[.github/workflows/bench-generated.yml](../.github/workflows/bench-generated.yml) runs the generated apps, one app per job on its own runner, so the apps run in parallel. The runners' CPUs differ, so compare the tools at one size, not one size with another. By default that's the production build of the 1,000- and 5,000-component apps under `ngp`, `ngp-notc`, `ngp-nocache`, `cli`, `analog` and `oxc`, for peak memory and what it's made of:

```bash
gh workflow run bench-generated
```

```bash
gh workflow run bench-generated --ref my-branch -f node_options=--max-old-space-size=2048
```

`--ref` measures a branch, and the inputs choose the apps, tools, metrics and runs. A tool can also be a published release of the plugin, `ngp@0.4.0` or `ngp-notc@0.4.0`, to find which release changed a number: [plugins.mjs](plugins.mjs) installs each from npm into `.work/plugins/`, and it runs on the ngp build it carries. The releases before 0.4.3 name one Angular version, and their ngp only loads with that Angular's compiler, so they get it next to them while the app keeps the bench's Angular; read such a row for what the compile cost, not as a build a user would ship. `node_options` sets `BENCH_NODE_OPTIONS`, which reaches every timed command as `NODE_OPTIONS`, and not the harness. It's for questions about Node rather than about a tool: `--max-old-space-size=2048` shows how much of a build's peak a smaller heap limit gives back, and whether the build still finishes. The result file records it, and the report says so under Environment. A pull request that changes the workflow file runs it once with the defaults. A last job merges the result files into one report in the run's summary; each app's result file is in its `bench-generated-<app>` artifact, and all of them in `bench-generated-report`.

When a build got slower and the question is which code did it, the `profile` input names tools to build once more under Node's CPU profiler, after the timed runs:

```sh
gh workflow run bench-generated -f tools=ngp-notc -f runs=1 -f profile=ngp-notc@0.2.0,ngp-notc
```

[profile.mjs](profile.mjs) runs each build with `--cpu-prof` and prints, tool beside tool, the main thread's self time by package, by file and by function, and the inclusive time of the functions in ngp and the plugin. The tables go in the run's summary and the `.cpuprofile` files in the artifact, to open in Chrome's DevTools. A profiled build runs slower than a timed one, and native code such as Rolldown and the analyzer shows only as idle time, so compare the columns and don't quote the seconds.

It started as a way to measure memory, which doesn't depend on what else a machine is doing. Since 21 December 2026 the Performance page's times come from it too: on today's 4-core runners most series vary by under 5% from sample to sample, and the report marks the ones that vary by more, where the [bench repo](https://github.com/push-based/ng-hybrid-preprocessor-bench) had found a 2-core runner's network disk too noisy for the comparison.

## Noise, and what it can't tell you

- **The published numbers come from GitHub's shared runners.** A job gets whichever CPU model is free: one release built the 5,000-component app in 30.5, 35.4 and 45.0 seconds in three runs on 21 December 2026. Compare tools within a run, not one run with another. On your own machine, `--max-load` keeps samples out of the worst load spikes, not out of all of them, and each sample records the load average when it started.
- **The OS file cache is always warm.** Cold means every tool's own caches are gone, not the operating system's. A first start after a reboot would be slower for everyone.
- **Headless Chrome on the same machine.** The browser competes with the dev server for the same cores, as it does on a developer's laptop.
- **Edits are timed with the type-check running.** ngp's and the CLI's dev servers type-check after each edit, in the background. Back-to-back edits can overlap with the previous check.
- **Vite's watcher on macOS reports some writes later than others.** So every Vite toolchain's edit times there come in two groups. The report shows each edit series' fastest sample next to its median for that reason.
- **Runs drift.** The same tool can measure differently an hour later on the same machine. Rounds keep that drift equal across tools within one run.
- **One edit shape per kind.** A template edit that adds an element, and a class edit that changes a string. Other edits, like adding an import, can cost more.
