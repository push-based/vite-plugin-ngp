---
title: Benchmark setup, Bitwarden web vault
description: How the benchmark runs Bitwarden's web vault: its commit, the webpack and plugin commands, the Angular 22.3 upgrade, the Jest specs and the result files.
---

# Bitwarden web vault: how the benchmark runs it

[Bitwarden](https://github.com/bitwarden/clients)'s web vault is `apps/web` in an Nx monorepo that also holds the browser extension, the desktop app and the CLI. It's an NgModule app with hash routing, Tailwind, and Bitwarden's Rust SDK as WebAssembly, and it compiles its libraries from `libs/` through tsconfig paths. Its build is webpack with `@ngtools/webpack`, not an Angular CLI builder. It was on Angular 21.2 at its commit, so both tools build an upgraded copy. The bench covers the open-source build. Its numbers are on [Benchmarks on real apps](benchmarks); this page is how they were taken. [How the real-app benchmarks are run](benchmarks-method) has what's common to all nine apps.

| | |
|---|---|
| Source | [bitwarden/clients](https://github.com/bitwarden/clients) at [`9693c4b`](https://github.com/bitwarden/clients/commit/9693c4bff544b0d732514ecf453194668513965b) |
| Built with | webpack with `@ngtools/webpack` |
| Its dev server | webpack's dev server, as `build:oss:watch` runs it |
| Its production build | webpack, as `dist:oss:selfhost` runs it |
| Components | 720 |
| The page measured | The log-in page, where a signed-out visitor lands |
| Specs | Jest: 964 of 1,001 spec files in scope |
| Backend | A stub for the server config the app asks for |
| Measured in | [49519756672](https://github.com/push-based/vite-plugin-ngp/actions/runs/49519756672) on an AMD EPYC 9V74, [48229480644](https://github.com/push-based/vite-plugin-ngp/actions/runs/48229480644) on an Intel Xeon 6975P-C for the specs, cold, [48229493096](https://github.com/push-based/vite-plugin-ngp/actions/runs/48229493096) on an AMD EPYC 9V45 for the specs, warm |

## The files

Everything the bench knows about this app is in the repo's `bench/real`:

- [`bitwarden.json`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/bitwarden.json), the pin: the commit, the install, both tools' commands, the gates and the edited files, each with a note saying why
- [`bitwarden.patch`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/bitwarden.patch): every change to the app's sources, with its reasons in the header
- [`bitwarden/vite.config.ngp.mjs`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/bitwarden/vite.config.ngp.mjs): the plugin's setup
- [`bitwarden/vitest.config.ngp.mjs`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/bitwarden/vitest.config.ngp.mjs): the plugin's side of the specs
- [`bitwarden/bench-specs.txt`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/bitwarden/bench-specs.txt): the spec files both sides run, and why the rest are left out
- [`bitwarden/api-stub.mjs`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/bitwarden/api-stub.mjs): the stub backend
- [`bitwarden/`](https://github.com/push-based/vite-plugin-ngp/tree/main/bench/real/bitwarden): the rest of what's copied into the app

The measurements are in `bench/results`:

- [`ci-bitwarden.json`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/results/ci-bitwarden.json): dev server, edits, build
- [`ci-bitwarden.production-build.json`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/results/ci-bitwarden.production-build.json): the production build again on 21 December 2026, both tools, which replaces the build in the file above
- [`ci-bitwarden.specs-cold.json`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/results/ci-bitwarden.specs-cold.json): the specs, cold
- [`ci-bitwarden.specs-warm.json`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/results/ci-bitwarden.specs-warm.json): the specs, warm

## Run it

From the repo's `bench/` folder, after `pnpm toolchain`, `pnpm build` and `pnpm install` there:

```bash
node real.mjs bitwarden
```

```bash
NGP_TOOLCHAIN="$PWD/../toolchain/out" node run.mjs --apps bitwarden --tools ngp,cli
```

[Run it yourself](benchmarks-method#run-it-yourself) has the options, and how to run it on GitHub's runners.

## What the plugin's setup needed

The app's [`vite.config.ngp.mjs`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/bitwarden/vite.config.ngp.mjs) carries the webpack config over:

- **Tailwind through PostCSS**, as the app's own setup has it.
- **The Rust SDK's WebAssembly.** A small plugin instantiates the file and exports its exports.
- The dev server's proxy: the same prefixes to the same targets.
- `cssMinify: false`, for a Tailwind rule Lightning CSS rejects.
- **`hmr: false`**, working around a plugin bug. With HMR on, ngp lists every component in a component's NgModule scope as a dependency, used or not, and imports each one's file. Two components in one scope then import each other, and the app doesn't start. A template edit then reloads the page, as it does under webpack's dev server, which runs with `hot: false`.

## What changed in the sources

The [patch](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/bitwarden.patch) has four parts, limited to what the web vault compiles. Both tools build the patched files. Only part 4 changes what the app does, and only on `http://127.0.0.1`.

1. **The upgrade to Angular 22.3 and TypeScript 6**, which both tools need: 321 files. Most of it is `ng update`'s migrations, with `ChangeDetectionStrategy.Eager` on every component that set no strategy. The rest is `baseUrl`, Babel 8, CDK 22 and ngx-toastr 20.
2. **114 re-exports of types in 50 files move to `export type`.** A per-file compiler can't tell a type from a value across files, and the browser asks a module for an export it doesn't have. [`isolated-modules-fix.mjs`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/isolated-modules-fix.mjs) wrote them.
3. **Workarounds for the type-check of plugin 0.4.7**, which reports 49 errors in templates that ngc compiles without one, in 20 files. Eight inputs with a `transform` become setters; a few members templates read become public; five templates use `$any()`; one `@if` with an object literal uses `@let`. One of the files is for TypeScript 7.1, which the plugin checks with since 2 January 2027: a field declares its type (TS7022).
4. **`ApiService.fetch` lets `http://127.0.0.1` through.** It refuses a URL that isn't `https://` outside development, and the harness serves the production builds over plain HTTP.

The pin's `extraPins` moves the packages that go with the upgrade: `@ngtools/webpack`, TypeScript 6, Babel 8 and a few libraries.

## How its own tool runs

[`bench-webpack.mjs`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/bitwarden/bench-webpack.mjs) runs webpack-cli from `apps/web` as the app's own scripts do. The dev server is `build:oss:watch`, on HTTP instead of the config's HTTPS. The build is `dist:oss:selfhost`, what the self-hosted Docker image builds. Both run with the 8 GB heap the repo's `.npmrc` sets: webpack's dev server runs out of heap at Node's default.

webpack's dev server reloads the page on an edit; its config sets `hot: false`.

## The stub backend

[`api-stub.mjs`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/bitwarden/api-stub.mjs) answers `GET /api/config`, the one request the log-in and invite pages make, as a self-hosted server with no feature flags. Both dev servers proxy `/api` to it, as a developer points the web vault at a local server.

## What's rendered and edited

The template edit writes the log-in component's template in `libs/auth`.

There's no `.ts` edit. Every string the log-in page renders comes from the locale's `messages.json`, from a template, or from `process.env`.

The build's boot check opens the emergency-access invite page, the one lazy route a signed-out visitor can open. The app routes by hash, so the check navigates the way the invitation email's link does.

## The specs

The app's side is Jest from the repo root, as `npm test` runs it, through [`bench-jest.mjs`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/bitwarden/bench-jest.mjs). The root `jest.config.js` lists every app's and library's config as a project, and keeps its 8 workers.

The scope is the 1,001 spec files of `apps/web` and the 25 libraries it imports whose specs run on jsdom. The browser extension, desktop app and CLI are left out, and so are libraries whose Jest environment is Node.

The plugin's side is one Vitest project over the same 26 Jest projects ([`vitest.config.ngp.mjs`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/bitwarden/vitest.config.ngp.mjs)), on jsdom with the [Jest shim](benchmarks-method#specs-arent-edited), each spec's own project's setup files, the plugin's `jitCompat` and `runtimeScopes`, zone.js as a polyfill, and every Angular library in `node_modules` inlined.

964 files are in [the list](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/bitwarden/bench-specs.txt), which gives each left-out file's reason. Jest fails 1 and skips 2. Vitest fails 33, all of them runner or shim differences: `jest.spyOn` on `jest-mock-extended` mocks, timeouts, and CommonJS `require` of a sibling file. One that passes on both is out because Vitest rewrites its Jest snapshot file in its own format.

## What isn't measured

- **The licensed build.** The bench covers the open-source edition, not `bit-web`.
- **A `.ts` edit**, for the reason above.
- **A template edit in place.** With HMR off, every edit reloads the page under both tools, so the edit series measures a workaround, not the plugin's edit path.

A result that was measured and isn't published is listed under [What isn't on this page](benchmarks#what-isnt-on-this-page), with the reason.
