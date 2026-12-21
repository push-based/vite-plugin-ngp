---
title: Coming from Analog
description: How vite-plugin-ngp differs from Analog 3, its compile paths and its ngp mode, and how to keep Analog's routes and server with this plugin as the compiler.
---

# Coming from Analog

You have an Analog app, or you're choosing between Analog and this plugin, and you want to know what changes if you pick vite-plugin-ngp. This page sets the two setups side by side. It compares Analog's own ngp mode with this plugin, and shows how to keep Analog's file routes and API routes with this plugin as the compiler. [Migrating from Analog](migrating-from-analog) has the steps to swap the compiler.

The short answer: Analog is a meta-framework with a compiler inside, and vite-plugin-ngp is only a compiler. It replaces Analog's `angular()` and nothing else, so the rest of Analog keeps working on top of it. Analog 3 can run ngp too, as an experimental option. The two differ in how they drive ngp: this plugin analyzes each file when Vite asks for it and type-checks in another process; Analog's ngp mode analyzes the whole program at startup and type-checks each module inside its transform.

Everything about Analog here was read in its source at [`2c8d0da`](https://github.com/analogjs/analog/tree/2c8d0dabd037dc189636f6f1795171ac59ace518), the commit `@analogjs/*` 3.0.1 was published from on 30 November 2026. The runs were done on 4 December 2026, on macOS with Node 26.12.1, Angular 22.3.2, Vite 8.4.1 and vite-plugin-ngp 0.4.4, on an app from `npx create-analog@3.0.1 --template latest`. Analog releases often, so check its [changelog](https://github.com/analogjs/analog/blob/main/CHANGELOG.md) for what moved since.

## Analog is two layers

Since Analog 3, the two layers are two Vite plugins you list yourself:

- **`angular()`, from `@analogjs/vite-plugin-angular`**, compiles your components. It's the layer this plugin replaces.
- **`analog()`, from `@analogjs/platform`**, with `nitro()` from `@analogjs/vite-plugin-nitro`, is the meta-framework. It brings file-based routes from `src/app/pages/**/*.page.ts`, API routes from `src/server/routes` (h3 handlers on Nitro), Markdown content, server rendering (on by default), prerendering with a sitemap, Nitro's deployment presets, typed routes and i18n.

Analog's [v2-to-v3 guide](https://github.com/analogjs/analog/blob/2c8d0dabd037dc189636f6f1795171ac59ace518/apps/docs-analog/src/content/guides/migrating-v2-to-v3.md) made that split, and it says what to do when you don't want Analog's compiler: drop `angular()` from the plugins array. That's what makes [keeping Analog's platform](analog#keeping-analogs-routes-with-this-plugin) possible.

## The two setups side by side

| | Analog 3.0.1 | vite-plugin-ngp |
|---|---|---|
| Start an app | `npm create analog@latest` | `npm create @push-based/ngp@latest` ([Creating an app](creating-an-app)) |
| Packages | `@analogjs/platform`, `@analogjs/vite-plugin-angular`, `@analogjs/vite-plugin-nitro`, `@analogjs/router`, `@analogjs/content`, `@analogjs/vitest-angular`, plus `@angular/build` and `@angular/cli` | `@push-based/vite-plugin-ngp`, plus `@angular/ssr` if you render on the server |
| Vite plugins | `analog()`, `angular()`, `nitro()` | `ngp()` |
| Routes | Files under `src/app/pages`, through `provideFileRouter()` | The Angular Router, with your own `app.routes.ts` |
| Server entry | `main.server.ts` exports `render(App, config)` from `@analogjs/router/server` | `@angular/ssr`'s `server.ts` and `main.server.ts`, or a `render(url, document)` function of your own ([Server rendering](server-rendering)) |
| `angular.json` | Yes, with `@analogjs/platform:vite` and `@analogjs/vitest-angular:test` builders | None. You run `vite`, `vite build` and `vitest` |
| Angular | 20 to 22 | 22.3 only ([Compatibility](compatibility)) |
| Node | `^22.18.0 \|\| ^24.3.0`, in the template's `engines` | 26 or later |

Analog's `render` resolves to a function of `(url, document, serverContext)`. This plugin's contract calls `render(url, document)`, so the first two parameters match. Nobody has run Analog's `render` behind this plugin's server.

## Analog's four compile paths

`angular()` picks one of four compilers. You choose with its options:

- **`ngtsc`, the default.** Angular's compiler-cli builds a TypeScript program of the whole project in `buildStart` and compiles every file ([source](https://github.com/analogjs/analog/blob/2c8d0dabd037dc189636f6f1795171ac59ace518/packages/vite-plugin-angular/src/lib/ngtsc-compile-plugin.ts#L799-L820)). Its transform returns that output, compiled from disk. It keeps the code Vite passes in, and the next recompile reads it ([source](https://github.com/analogjs/analog/blob/2c8d0dabd037dc189636f6f1795171ac59ace518/packages/vite-plugin-angular/src/lib/ngtsc-compile-plugin.ts#L438-L449)). Type-checking is off by default (`disableTypeChecking: true`). Component HMR is on by default since 3.0.
- **`fastCompile: true`.** Analog's own compiler on top of `@angular/compiler`, per file. It never type-checks, and Analog's docs point you to the Angular Language Service instead ([guide](https://github.com/analogjs/analog/blob/2c8d0dabd037dc189636f6f1795171ac59ace518/apps/docs-analog/src/content/guides/angular-compilation.md)).
- **`compilation: 'ngp'`.** ngp, experimental. The [next section](analog#analogs-ngp-mode-and-this-plugin) compares it with this plugin.
- **`angularCompilationPlugin()`**, in place of `angular()`. `@angular/build`'s Compilation API, the one the Angular CLI uses, experimental.

[Compared with alternatives](comparison) sets the default path and `fastCompile` next to `ng serve` and `@oxc-angular/vite`.

## Analog's ngp mode and this plugin

Both run ngp, the Rust analyzer Angular merged in October 2026 plus Angular's own template compiler, so both compile with Angular's code. They differ in where ngp comes from, when it analyzes, and how they type-check.

| | Analog, `compilation: 'ngp'` | vite-plugin-ngp |
|---|---|---|
| Status | "Experimental" in Analog's docs, and off by default | The whole plugin, at 0.4.4 |
| Where ngp comes from | `@angular/ngp`, when you've installed it. Otherwise a build inside the package, from Angular commit [`943ec3b`](https://github.com/angular/angular/commit/943ec3bd8d609212d200158eedc8a513466a8368), of 17 November 2026 | A build inside the package, from Angular's source at the 22.3.2 release |
| Analyzer engine | WebAssembly by default. A native addon only through the `ANALOG_NGP_NATIVE_BINDING` variable | A native addon on macOS, glibc Linux and x64 Windows. WebAssembly with [`engine: 'wasm'`](configuration#engine) |
| Angular it accepts | 22.2 or later, with the bundled build | `22.3.0-rc.0` up to, not including, `22.4.0` |
| When it analyzes | All files at startup: `analyzeOptimized()` in `buildStart`, and `analyzeOptimizedDelta()` after each edit ([source](https://github.com/analogjs/analog/blob/2c8d0dabd037dc189636f6f1795171ac59ace518/packages/vite-plugin-angular/src/lib/ngp-compile-plugin.ts#L706-L723)) | Each file when Vite asks for it. No startup pass and no delta pass ([How it works](how-it-works#handling-an-edit)) |
| Type-checking | On by default. Each module goes to TypeScript 7's language server inside its own transform. In the dev server, a type error fails that module ([source](https://github.com/analogjs/analog/blob/2c8d0dabd037dc189636f6f1795171ac59ace518/packages/vite-plugin-angular/src/lib/ngp-compile-plugin.ts#L740-L765)) | On by default. The whole program goes through TypeScript 7 in a child process. Errors show in the terminal and Vite's overlay, and the page keeps working ([Type-checking](type-checking)) |
| TypeScript 7 | You install `@typescript/native-preview`. Without it, `vite build` stops with `disableTypeChecking: false requires TypeScript 7` | Comes with the plugin |
| Component HMR | Off by default: every edit reloads. With `liveReload: true`, the CLI's rule, and changing a `templateUrl` or `styleUrl` value updates in place too | On by default, with the CLI's rule. Changing a `templateUrl` or `styleUrl` value reloads ([Component HMR](how-it-works#component-hmr)) |
| `styleUrl` files | Run through `vite.preprocessCSS` and handed to ngp, which inlines them into the component | Kept out of the component and served by Vite's CSS pipeline: a `<link>` in the dev server, inlined in builds ([Component styles](styles)) |
| Sass in inline `styles` | Yes, with `inlineStylesExtension` | Yes, with [`inlineStyleLanguage`](configuration#inlinestylelanguage) |
| Under Vitest | Falls back to `ngtsc`, with a warning, unless you set `jit: false` | ngp, with switches for specs written for JIT ([Testing with Vitest](testing)) |
| Windows | Translates Windows paths at the WebAssembly boundary ([analogjs/analog#2811](https://github.com/analogjs/analog/issues/2811)). Not run here | A native engine on x64; CI builds, tests and serves both templates there ([Status](status)) |
| Other source formats | `api.ngp.registerSourceFormat()` compiles formats like TSRX through ngp | None |

Two of these rows decide most of the difference you'd feel.

**The startup pass.** Analog's ngp mode asks ngp for every file before Vite serves the first one, and streams every file again after each edit. This plugin skips both. Measured here for the Angular CLI's path, which runs the same delta pass, that pass took 465 ms per edit on a 5,000-component app ([How it works](how-it-works#handling-an-edit)). Nobody has timed Analog's ngp mode, here or in Analog's docs, so what it costs Analog is unmeasured.

**Type errors in the dev server.** The same page, with a template that reads a missing field and a field typed `number` given a string, ran under both. Under Analog's ngp mode, the dev server logged both errors from the page's transform, and the route didn't render. Under this plugin, the type-check logged both errors, and the page rendered. Both fail `vite build`. Which you want depends on whether you'd rather be stopped or warned.

## Keeping Analog's routes with this plugin

You don't have to choose between Analog's platform and this plugin's compiler. Swap `angular()` for `ngp()` and add `oxc: {}`, and Analog's file routes, page `load` functions, API routes, Markdown content, Nitro and Vitest setup keep working:

```ts title="vite.config.ts"
import {defineConfig} from 'vite';
import analog from '@analogjs/platform';
import nitro from '@analogjs/vite-plugin-nitro';
import {ngp} from '@push-based/vite-plugin-ngp';

export default defineConfig({
  // analog() turns Vite's TypeScript transform off for .ts files; ngp() needs it on
  oxc: {},
  resolve: {mainFields: ['module']},
  plugins: [analog(), ngp(), nitro()],
});
```

[Migrating from Analog](migrating-from-analog) has the steps, why each line is there, what was checked on Analog 3.1.0 and what wasn't, and what you give up next to Analog's own compiler. It covers an Angular CLI app that uses Analog only to run its specs, too.

## Where this page is weak

- **No timings.** Nothing here measures Analog 3, in any mode. The Analog numbers on [Performance](performance) are from 2.8.2-beta.1, a release from before Analog had an ngp mode, measured on 21 December 2026.
- **One small app.** Every run was on Analog's starter template: two pages and one API route. A real Analog app uses more of the platform than that.
- **Analog moves fast.** It published three betas of 3.1 on 4 December 2026 alone. Anything in the tables can change in its next release.
