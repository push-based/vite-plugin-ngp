---
title: Benchmark setup, paperless-ngx
description: How the benchmark runs paperless-ngx's UI: its commit, the ng serve and plugin commands, the patch, the stub API, the Jest specs and result files.
---

# paperless-ngx: how the benchmark runs it

[paperless-ngx](https://github.com/paperless-ngx/paperless-ngx) is a document archive, and its UI is an Angular app in `src-ui/` of a Django repo: zoneless, ng-bootstrap, PDF.js, and 37 locales that every build writes. Its numbers are on [Benchmarks on real apps](benchmarks); this page is how they were taken. [How the real-app benchmarks are run](benchmarks-method) has what's common to all nine apps.

| | |
|---|---|
| Source | [paperless-ngx/paperless-ngx](https://github.com/paperless-ngx/paperless-ngx) at [`1d0211b`](https://github.com/paperless-ngx/paperless-ngx/commit/1d0211b162172fa991bd8f9f8d64c138c4dc1d03), in `src-ui/` |
| Built with | Angular CLI, `@angular/build` |
| Its dev server | `ng serve --configuration bench` |
| Its production build | `ng build --configuration production` |
| Components | 119 |
| The page measured | The dashboard of a signed-in superuser with an empty archive |
| Specs | Jest under `ng test`: 200 of 201 spec files |
| Backend | A stub for the Django API and its status WebSocket |
| Measured in | [49340171981](https://github.com/push-based/vite-plugin-ngp/actions/runs/49340171981) on an AMD EPYC 9V74, [48229812167](https://github.com/push-based/vite-plugin-ngp/actions/runs/48229812167) on an AMD EPYC 7763 for the specs in `vmForks` |

## The files

Everything the bench knows about this app is in the repo's `bench/real`:

- [`paperless-ngx.json`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/paperless-ngx.json), the pin: the commit, the install, both tools' commands, the gates and the edited files, each with a note saying why
- [`paperless-ngx.patch`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/paperless-ngx.patch): every change to the app's sources, with its reasons in the header
- [`paperless-ngx/vite.config.ngp.mjs`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/paperless-ngx/vite.config.ngp.mjs): the plugin's setup
- [`paperless-ngx/vitest.config.ngp.mjs`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/paperless-ngx/vitest.config.ngp.mjs): the plugin's side of the specs
- [`paperless-ngx/bench-specs.txt`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/paperless-ngx/bench-specs.txt): the spec files both sides run, and why the rest are left out
- [`paperless-ngx/api-stub.mjs`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/paperless-ngx/api-stub.mjs): the stub backend
- [`paperless-ngx/`](https://github.com/push-based/vite-plugin-ngp/tree/main/bench/real/paperless-ngx): the rest of what's copied into the app

The measurements are in `bench/results`:

- [`ci-paperless-ngx.json`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/results/ci-paperless-ngx.json): every metric
- [`ci-paperless-ngx.production-build.json`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/results/ci-paperless-ngx.production-build.json): the production build again on 21 December 2026, both tools, which replaces the build in the file above
- [`vmforks-paperless-ngx.json`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/results/vmforks-paperless-ngx.json): the specs in Vitest's `vmForks` pool, kept out of the comparison

## Run it

From the repo's `bench/` folder, after `pnpm toolchain`, `pnpm build` and `pnpm install` there:

```bash
node real.mjs paperless-ngx
```

```bash
NGP_TOOLCHAIN="$PWD/../toolchain/out" node run.mjs --apps paperless-ngx --tools ngp,cli
```

[Run it yourself](benchmarks-method#run-it-yourself) has the options, and how to run it on GitHub's runners.

## What the plugin's setup needed

The app's [`vite.config.ngp.mjs`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/paperless-ngx/vite.config.ngp.mjs) has the 37 locales as the plugin's [`i18n` option](i18n) and a proxy to the stub. The rest is the first three changes in the patch.

## What changed in the sources

The [patch](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/paperless-ngx.patch) makes five changes. Both tools build the patched files.

The plugin needs three:

1. **`tsconfig.json`: `baseUrl` becomes a `paths` entry.** The app imports `src/app/...` through `baseUrl`. The plugin type-checks with TypeScript 7, which removed it (TS5102), so the build stops before it starts.
2. **`styles.scss` imports Bootstrap by package path.** The CLI found the old `node_modules/...` path through `baseUrl`, so without it `ng build` fails too.
3. **`tsconfig.app.json` names `@angular/localize` in `types`**, which is what `ng add @angular/localize` writes. This works around a plugin bug: the app gets the `$localize` global's type from a file `tsconfig.app.json` lists in `files`, and the plugin's type-check drops `files`, so every `$localize` is TS2304, 985 errors.

The bench needs two, and they serve only the dev server:

4. **A `bench` configuration in `angular.json`**: en-US only, like `ng serve`'s default, plus a file replacement.
5. **`environment.bench.ts`**, the replacement. It keeps the API and the status socket on the page's own origin, as the production environment does, so both dev servers can proxy them to the stub. The development environment points the UI at Django on `localhost:8000`.

## How its own tool runs

`ng serve --configuration bench` is `pnpm start` with the bench configuration in place of the default one: the same build options and locale, and a proxy config that sends `/api` and `/ws` to the stub. `ng build --configuration production` is the command the app's docs and Dockerfile use. It writes all 37 locales, and so does the plugin's build.

## The stub backend

An app initializer loads `/api/ui_settings/` before the UI bootstraps. [`api-stub.mjs`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/paperless-ngx/api-stub.mjs) answers what the frame and the dashboard ask for: UI settings for a superuser with the tour marked complete, empty lists of saved views, custom fields and tags, zeroed task counts and statistics. It also accepts the `/ws/status/` socket.

## What's rendered and edited

The template edit writes `src/app/components/dashboard/dashboard.component.html`.

The `.ts` edit changes the dashboard's "Welcome to" text, a `$localize` string in `dashboard.component.ts`.

The app has no lazy routes, so the build's boot check navigates through the router to the tags page instead, a second page with its own API call.

## The specs

The app's side is `ng test`, which is `@angular-builders/jest` with jest-preset-angular's zoneless setup on jsdom. It runs with `--coverage=false`, because `angular.json` turns coverage on, and with Jest's cache moved into the app, so a cold run is cold.

The plugin's side is Vitest on jsdom ([`vitest.config.ngp.mjs`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/paperless-ngx/vitest.config.ngp.mjs)) with the [Jest shim](benchmarks-method#specs-arent-edited) ahead of the app's own `setup-jest.ts`. Two things in the config are worth knowing:

- **`dangerouslyIgnoreUnhandledErrors`.** 20 files leave a timer behind that throws after their last test: ng-bootstrap modal transitions, and rxjs rethrowing a subscriber's error. Jest tears the environment down first and never runs them. Vitest runs them, and would fail the run although every test passed.
- **`ngx-ui-tour-core` is inlined by hand**, working around a plugin bug. The plugin looks a library's Angular dependencies up from the library's pnpm symlink, not its real path, misses that one, and Node loads it with a second `@angular/core` (NG0203).

200 of the 201 spec files are in [the list](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/paperless-ngx/bench-specs.txt). The other relies on Jest's `toEqual` ignoring `undefined` array items.

Vitest's default pool builds a fresh jsdom for every spec file, as Jest does, and that's slow in Vitest. [Jest against Vitest's default pool](benchmarks-method#jest-against-vitests-default-pool) says why the comparison stays there anyway.

## What isn't measured

Nothing is structurally missing: every metric has a series on both sides.

A result that was measured and isn't published is listed under [What isn't on this page](benchmarks#what-isnt-on-this-page), with the reason.
