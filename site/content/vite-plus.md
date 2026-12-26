---
title: Using Vite+
description: Start an Angular app on vite-plugin-ngp with vp create @push-based/ngp, move one with vp migrate, and what vp check, vp test and the rest do with Angular.
---

# Using Vite+

[Vite+](https://viteplus.dev) is one command, `vp`, over Vite, Vitest, Oxlint, Oxfmt and a package manager. For an Angular app on this plugin it changes three things: you run `vp dev`, `vp build` and `vp test` instead of `vite` and `vitest`; config files and specs import from `vite-plus` and `vite-plus/test`; and the `vite` package in `node_modules` is Vite+'s own build of Vite, `@voidzero-dev/vite-plus-core`, under the name `vite`. The plugin runs on it unchanged. Everything on this page was checked with Vite+ 1.6.0 on macOS with Node 26, on 16 November 2026, and the sections on jsdom, browser mode and Nx on 4 December 2026.

## Create a new app

```bash
vp create @push-based/ngp
```

vp downloads `@push-based/create-ngp` from npm and runs it. It asks for a directory and a template, and writes the app. Then vp does its own setup: `git init`, an `AGENTS.md`, pre-commit hooks, the install, and a format pass. When it's done:

```bash
cd ngp-app
```

```bash
vp dev
```

Without Vite+, the same scaffolder runs through npm, pnpm, Yarn or bun, and stops once the files are written. [Creating an app](creating-an-app) has those commands, every option, and what each file the templates write is for.

### Pass the directory and the template

vp passes the scaffolder only what comes after `--`. A directory written before it is an error in 1.6.0:

```bash
vp create @push-based/ngp -- my-app --template app-ssr
```

To run without a single prompt, in CI say, both need telling. vp's `--no-interactive` goes before `--` and the scaffolder's after, because vp doesn't pass its own on:

```bash
vp create @push-based/ngp --no-interactive -- my-app --no-interactive --template app
```

[Creating an app](creating-an-app#options) lists every option the scaffolder takes.

### A monorepo

`--monorepo` puts the app in `apps/web` of a monorepo, next to a library in `libs/ui`, as [Creating an app](creating-an-app#the-monorepo-layout) describes:

```bash
vp create @push-based/ngp -- my-app --monorepo
```

vp's rewrite turns its scripts into `vp dev apps/web`, `vp build apps/web` and `vp test run`, so `vp run dev` starts the app, and `vp dev apps/web` does the same directly. The layout has one `package.json`, so to vp it's one package, not a workspace of several: `vp run -r` has nothing to fan out over. That was checked through `vp migrate`, which makes the same rewrite, with Vite+ 1.6.0 on 4 December 2026: `vp check`, `vp build` and `vp test` pass, and `vp dev apps/web` serves the library's component compiled. `vp create` with `--monorepo` can only be run once the scaffolder that has it is on npm.

## The templates

`vp create` writes the same two templates, `app` and `app-ssr`, as `npm create`. [Creating an app](creating-an-app#the-templates) describes both, file by file.

One of their files matters more under Vite+: `pnpm-workspace.yaml`. The plugin depends on esbuild, which has an install script it doesn't need, and pnpm 11 and later stop the install over a build script nobody approved or denied. Vite+ 1.6.0 installs with pnpm 12, so without the file, which denies the script, `vp create` would stop at the install. Keep it.

## What vp changes after the template

The scaffolder writes a plain Vite project, and then vp rewrites it the way `vp migrate` rewrites any Vite project. You'll find:

- `vite-plus` in `devDependencies`, and `vite` pointing at `@voidzero-dev/vite-plus-core` through a pnpm catalog and an override in `pnpm-workspace.yaml`.
- Scripts that call `vp dev`, `vp build`, `vp preview` and `vp test run`, plus `"prepare": "vp config"`.
- Imports from `vite-plus` in `vite.config.ts` and `vitest.config.ts`, and from `vite-plus/test` in the spec. The setup file calls the plugin's `setupTestBed()` and imports nothing from Vitest, so it stays as it is. `vitest` leaves `devDependencies`.
- `plugins: lazyPlugins(() => [ngp()])`, and `fmt`, `lint` and `staged` blocks, in `vite.config.ts`.
- `AGENTS.md`, `.vite-hooks/`, and a format pass with Oxfmt's defaults.

Two of these are worth knowing about:

**Keep `vite` in `package.json`.** The plugin imports from `vite`, so it needs a package by that name. vp's rewrite points `vite` at Vite+'s build only when the project already declares `vite`, which is why the template does. A Vite+ project with no `vite` entry fails to load the plugin.

**Oxfmt's defaults use double quotes.** The template is written in Angular's style, single quotes, and the format pass turns them into double quotes. To keep single quotes, set it in `vite.config.ts` and format again:

```ts title="vite.config.ts"
export default defineConfig({
  fmt: { singleQuote: true },
  // ...
});
```

```bash
vp fmt
```

## Move an existing app to Vite+

An app set up as [Getting started](getting-started) describes moves with one command, in its root:

```bash
vp migrate
```

It makes the rewrite listed above: `vite-plus` added, `vite` aliased, scripts and imports changed, `lazyPlugins`, and the `fmt`, `lint` and `staged` blocks. Your `vitest.config.ts` stays, with its import changed to `vite-plus`. Then:

1. **Check that `vite` is still in `package.json`**, as `npm:@voidzero-dev/vite-plus-core@<version>` or through `catalog:`. Getting started has you install `vite`, so it is, unless you removed it.
2. **With pnpm 11 or later, deny esbuild's install script** if the install stops at "Ignored build scripts: esbuild". Vite+ 1.6.0 installs with pnpm 12. In `pnpm-workspace.yaml`:

   ```yaml title="pnpm-workspace.yaml"
   allowBuilds:
     esbuild: false
   ```

   Then run `vp install` again. esbuild comes with the plugin, which doesn't need the script.
3. **Format once:** `vp check --fix`. `vp migrate` doesn't format, and Oxfmt's defaults differ from Angular's style, so `vp check` fails on formatting until you do. Set `fmt.singleQuote` first if you want to keep single quotes.
4. **Run `vp build` and `vp test`.**

With npm, `vp migrate` writes the alias as an `overrides` entry in `package.json`, and the install accepts it with no peer warning. With pnpm it goes in `pnpm-workspace.yaml`, with a `peerDependencyRules` entry that lets the alias stand in for `vite`.

### From ng build

Move the app off `ng build` first, with [Migrating from ng build](migrating-from-ng-build), then run `vp migrate` on the Vite project that leaves you. `vp migrate` converts Vite and Vitest projects, so it can't do the first step for you. Nobody has yet run it on an app that still has `angular.json`; delete that, and the `ng` scripts, once nothing uses them. If you use Husky, it stays: Vite+'s [migration guide](https://viteplus.dev/guide/migrate) says `vp migrate` leaves Husky's hooks, scripts and dependencies unchanged and warns, and you move them to its `.vite-hooks` by hand.

## The toolchain with Angular

| Command | What it does with an Angular app |
|---|---|
| `vp dev`, `vp build`, `vp preview` | Run Vite+'s Vite with the plugin, exactly as `vite` does. The plugin's type-check runs in both, and its errors fail `vp build` |
| `vp test` | Runs Vitest 5.1, bundled with Vite+ 1.6.0. Specs import from `vite-plus/test`; the [setup](testing#setup-node-on-the-server-platform) is unchanged, and so is the setup file. jsdom and browser mode work too, with the provider imported from Vite+: see [Specs on jsdom and in a browser](vite-plus#specs-on-jsdom-and-in-a-browser) |
| `vp check` | Formats with Oxfmt, lints with Oxlint, and type-checks `.ts` files with TypeScript 7. It doesn't check templates: a misspelled property in `app.html` passes `vp check` and fails `vp build`, from the plugin's check |
| `vp lint`, `vp fmt` | The lint and format halves of `vp check`, on their own. Oxlint has no Angular rules; decorators and signals lint clean |
| `vpx ngp-extract-i18n` | Extracts messages, as `ngp-extract-i18n` does. The `i18n` option's per-locale build works under `vp build` |
| `vpx ngp-generate` | Writes a component, service or other building block, as `ng generate` does. Vite+ has generators of its own, `vp create vite:generator`, but they need a monorepo and write new packages, not files into an app. The files come out in single quotes; `vp check --fix` reformats them. See [Generating code](generating-code) |
| `vp pack` | Doesn't apply. It builds libraries, and the plugin compiles apps only, with or without Vite+: see [Status](status#what-doesnt-work-yet) |

## Specs on jsdom and in a browser

The templates run specs in Node on the server platform. The [jsdom](testing#setup-jsdom) and [browser-mode](testing#setup-browser-mode) setups on the Testing page work under `vp test` too, with one change: the Playwright provider comes from `vite-plus/test/browser-playwright`. The setup file is the Testing page's, since `setupTestBed()` takes Vitest's hooks from the plugin, whichever package they come from. Checked on the `app` template after `vp migrate`, with Vite+ 1.6.0 on 4 December 2026, and in CI on every push.

Add the packages with `vp add`. Give `@vitest/browser-playwright` the Vitest version Vite+ bundles, which `vp --version` lists: 5.1.0 in Vite+ 1.6.0. Another version runs, but the install reports an unmet peer.

```bash
vp add -D jsdom@30.1.2 @vitest/browser-playwright@5.1.0 playwright
```

```bash
vpx playwright install chromium
```

One `vitest.config.ts` can run the spec both ways, a [Vitest project](https://vitest.dev/guide/projects) each:

```ts title="vitest.config.ts"
import { defineConfig } from 'vite-plus';
import { playwright } from 'vite-plus/test/browser-playwright';
import { ngp } from '@push-based/vite-plugin-ngp';

export default defineConfig({
  plugins: [ngp()],
  test: {
    projects: [
      { extends: true, test: { name: 'jsdom', environment: 'jsdom', setupFiles: ['src/test-setup.browser.ts'] } },
      {
        extends: true,
        test: {
          name: 'browser',
          setupFiles: ['src/test-setup.browser.ts'],
          browser: { enabled: true, headless: true, provider: playwright(), instances: [{ browser: 'chromium' }] },
        },
      },
    ],
  },
});
```

```ts title="src/test-setup.browser.ts"
import { setupTestBed } from '@push-based/vite-plugin-ngp/testing';

setupTestBed();
```

`vp test run` then runs the template's spec on jsdom and in headless Chromium, and `vp check` type-checks both files against Vite+'s types. Keep the server-platform project next to them if your app renders on the server; [Which to pick](testing#which-to-pick) weighs the three.

An app that had these setups before Vite+ needs nothing by hand. `vp migrate` rewrites `@vitest/browser-playwright` in the import to `vite-plus/test/browser-playwright`, moves the package to 5.1.0 through the pnpm catalog, and keeps `vitest` in `devDependencies`, at 5.1.0 through the catalog too. On an app with all three projects, the server platform, jsdom and Chromium all passed after the migration, and so did `vp check`.

An app on zone.js adds `polyfills: ['zone.js']` to `ngp()` in that config, as without Vite+, and `fakeAsync` works in specs that import `it` from `vite-plus/test`: CI runs one on jsdom and in Chromium on every push. [Zone.js and fakeAsync](testing#zone-js-and-fakeasync) has what the plugin does for it.

Browser mode on Firefox and WebKit, and happy-dom, weren't tried, with Vite+ or without it.

## Server rendering under Vite+

Nothing changes. With `ngp({ ssr: true })`, `vp dev` renders every page on the server, and `vp build` writes `dist/client` and `dist/server`, as [Server rendering](server-rendering) describes. In the `app-ssr` template, `vp build` also prerenders, and `node dist/server/server.js` runs the built Express server.

## In an Nx workspace

One app in an Nx workspace runs under Vite+, through `vp` and through `nx`, with one target to fix. This was checked once, by hand, on 4 December 2026: a new Nx 24.1 workspace (`create-nx-workspace` with pnpm and no preset), `@nx/vite` and `@nx/vitest` added, and the `app` template as a package under `packages/`. Then `vp migrate` at the workspace root.

`vp migrate` treats the workspace as one project. It adds `vite-plus` and the `vite` alias at the root, writes a root `vite.config.ts` with the `fmt`, `lint` and `staged` blocks, replaces Prettier with Oxfmt, and rewrites the app's scripts and imports as on a single app. It installs with the workspace's own pnpm, here 10. It keeps `vitest` at the root, which has `@nx/vitest`, at the version Vite+ bundles. After `vp check --fix`:

| Command | Under Vite+ |
|---|---|
| `vp build`, `vp test`, `vp dev` in the app | Work. A template error fails `vp build` with TypeScript's message |
| `vp run -r build` at the root, `vp check` | Work |
| `nx build`, `nx test`, `nx dev` | Work, because Nx runs the app's `build`, `test` and `dev` scripts, which now call `vp`. A template error fails `nx build` |
| `nx run <app>:test-ci--src/app/app.spec.ts` | Works. `@nx/vitest` splits specs into one target each and runs `vitest`, which the root still has. `nx test-ci` itself wants Nx Cloud |
| `nx serve` | Fails with `vite: command not found` |

`nx serve` fails because `@nx/vite` infers it as the command `vite`, and Vite+'s build of Vite has no `vite` command. A script in the app's `package.json` replaces the inferred target, so add one:

```json title="packages/web/package.json"
"serve": "vp dev"
```

Two things went wrong with or without Vite+, so they're Nx's and the template's, not Vite+'s. Nx cached neither `nx build` nor `nx test`: the template's scripts take the place of the targets `@nx/vite` infers, and Nx doesn't cache a script unless `targetDefaults` in `nx.json` says `cache: true`, with `outputs` for the build. And the `typecheck` target `@nx/js` infers runs `tsc --build --emitDeclarationOnly`, which fails on the template's tsconfig files with TS5069; the plugin's type-check in `nx build` checks the app and its templates anyway.

That was one app and no libraries. A workspace with Angular libraries through tsconfig paths, as [Migrating inside an Nx workspace](nx) describes, hasn't been run under Vite+.

## Limits

- **The command is `vp create @push-based/ngp`.** A bare `vp create ngp` resolves to another package name, and the template isn't in `vp create --list`. Both need a change in Vite+ itself.
- **Not tried under Vite+:** an Nx workspace with libraries. One app in a new Nx workspace [works](vite-plus#in-an-nx-workspace).
- **Windows:** CI runs the plugin on x64 Windows with Vite, not with Vite+. See [Status](status).
