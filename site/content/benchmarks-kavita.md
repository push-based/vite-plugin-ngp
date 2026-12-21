---
title: Benchmark setup, Kavita
description: How the benchmark runs Kavita's web UI: its commit, the ng serve and plugin commands, the one-pipe patch, the stub API and the result file.
---

# Kavita: how the benchmark runs it

[Kavita](https://github.com/Kareadita/Kavita) is a reading server, and its web UI is an Angular app in `UI/Web/` of a .NET repo: zoneless, with Transloco loading translations at runtime, and ng-bootstrap. The plugin needed one source change to run it. Its numbers are on [Benchmarks on real apps](benchmarks); this page is how they were taken. [How the real-app benchmarks are run](benchmarks-method) has what's common to all nine apps.

| | |
|---|---|
| Source | [Kareadita/Kavita](https://github.com/Kareadita/Kavita) at [`1f54e77`](https://github.com/Kareadita/Kavita/commit/1f54e77c40517dc4d4b189ea45eac96833d2fc7b), in `UI/Web/` |
| Built with | Angular CLI, `@angular/build` |
| Its dev server | `ng serve --configuration proxy` |
| Its production build | `ng build --configuration production` |
| Components | 312 |
| The page measured | The login page, where a signed-out visitor lands |
| Specs | None: the UI has no spec files |
| Backend | A stub for the .NET API |
| Measured in | [49340171981](https://github.com/push-based/vite-plugin-ngp/actions/runs/49340171981) on an AMD EPYC 9V45 |

## The files

Everything the bench knows about this app is in the repo's `bench/real`:

- [`kavita.json`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/kavita.json), the pin: the commit, the install, both tools' commands, the gates and the edited files, each with a note saying why
- [`kavita.patch`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/kavita.patch): every change to the app's sources, with its reasons in the header
- [`kavita/vite.config.ngp.mjs`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/kavita/vite.config.ngp.mjs): the plugin's setup
- [`kavita/api-stub.mjs`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/kavita/api-stub.mjs): the stub backend
- [`kavita/`](https://github.com/push-based/vite-plugin-ngp/tree/main/bench/real/kavita): the rest of what's copied into the app

The measurements are in `bench/results`:

- [`ci-kavita.json`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/results/ci-kavita.json): dev server, edits, build
- [`ci-kavita.production-build.json`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/results/ci-kavita.production-build.json): the production build again on 21 December 2026, both tools, which replaces the build in the file above

## Run it

From the repo's `bench/` folder, after `pnpm toolchain`, `pnpm build` and `pnpm install` there:

```bash
node real.mjs kavita
```

```bash
NGP_TOOLCHAIN="$PWD/../toolchain/out" node run.mjs --apps kavita --tools ngp,cli
```

[Run it yourself](benchmarks-method#run-it-yourself) has the options, and how to run it on GitHub's runners.

## What the plugin's setup needed

The app's [`vite.config.ngp.mjs`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/kavita/vite.config.ngp.mjs) is a plain setup with a proxy to the stub API. Beyond it, the plugin needed the one change in the patch.

## What changed in the sources

The [patch](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/kavita.patch) changes one file, and it works around a plugin bug.

`FilterPipe` loses its class type parameter, and its `transform` takes and returns `any[]`. A pipe class with a type parameter fails the plugin's type-check with TS2314, in the line of the type-check block that declares the pipe. ngc writes the same line but drops errors it can't map back to a template; the plugin reports them, so `vite build` fails. With the error dropped, TypeScript treats the unresolved type as `any`, so ngc has always checked this pipe as `FilterPipe<any>`. The patch writes that down: what `ng build` checks doesn't change, and nothing changes at runtime.

## How its own tool runs

`ng serve --configuration proxy` is `npm run start-proxy`'s command, with a proxy config that sends `/api` and `/hubs` to the stub instead of the API on port 5000. `ng build --configuration production` is `npm run prod`'s build, without its `minify-langs` step, which rewrites the copied translation files afterwards and has no counterpart in the plugin's setup.

**The CLI reloads the page for a template edit here.** Kavita's build options set `outputHashing: "all"`, which the development configuration doesn't turn off, and `ng serve` turns HMR off when output is hashed. It says so in a warning when it starts. The bench keeps the app's settings.

## The stub backend

The UI asks the .NET API four things before it shows the login form. [`api-stub.mjs`](https://github.com/push-based/vite-plugin-ngp/blob/main/bench/real/kavita/api-stub.mjs) answers them: not signed in through OIDC, OIDC off, an admin exists, and the locale is English.

## What's rendered and edited

The template edit writes `src/app/registration/user-login/user-login.component.html`.

There's no `.ts` edit. Every string the login page renders comes from Transloco's translation files or from a template.

## What isn't measured

- **The specs.** The web UI has no spec files at this commit; Kavita's tests are the .NET projects for its API.
- **A `.ts` edit**, for the reason above.

A result that was measured and isn't published is listed under [What isn't on this page](benchmarks#what-isnt-on-this-page), with the reason.
