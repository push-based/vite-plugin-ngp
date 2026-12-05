---
title: Coming from Analog
description: How vite-plugin-ngp differs from Analog 3, its compile paths and its ngp mode, how to keep Analog's routes on this compiler, and what to change to leave Analog.
---

# Coming from Analog

You have an Analog app, or you're choosing between Analog and this plugin, and you want to know what changes if you pick vite-plugin-ngp. This page sets the two setups side by side. It compares Analog's own ngp mode with this plugin, shows how to keep Analog's file routes and API routes with this plugin as the compiler, and lists what each Analog feature becomes if you leave Analog.

The short answer: Analog is a meta-framework with a compiler inside, and vite-plugin-ngp is only a compiler. It replaces Analog's `angular()` and nothing else. Analog 3 can run ngp too, as an experimental option. The two differ in how they drive ngp: this plugin analyzes each file when Vite asks for it and type-checks in another process; Analog's ngp mode analyzes the whole program at startup and type-checks each module inside its transform.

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
| Sass in inline `styles` | Yes, with `inlineStylesExtension` | No: inline `styles` are plain CSS |
| Under Vitest | Falls back to `ngtsc`, with a warning, unless you set `jit: false` | ngp, with switches for specs written for JIT ([Testing with Vitest](testing)) |
| Windows | Translates Windows paths at the WebAssembly boundary ([analogjs/analog#2811](https://github.com/analogjs/analog/issues/2811)). Not run here | A native engine on x64; CI builds, tests and serves both templates there ([Status](status)) |
| Other source formats | `api.ngp.registerSourceFormat()` compiles formats like TSRX through ngp | None |

Two of these rows decide most of the difference you'd feel.

**The startup pass.** Analog's ngp mode asks ngp for every file before Vite serves the first one, and streams every file again after each edit. This plugin skips both. Measured here for the Angular CLI's path, which runs the same delta pass, that pass took 465 ms per edit on a 5,000-component app ([How it works](how-it-works#handling-an-edit)). Nobody has timed Analog's ngp mode, here or in Analog's docs, so what it costs Analog is unmeasured.

**Type errors in the dev server.** The same page, with a template that reads a missing field and a field typed `number` given a string, ran under both. Under Analog's ngp mode, the dev server logged both errors from the page's transform, and the route didn't render. Under this plugin, the type-check logged both errors, and the page rendered. Both fail `vite build`. Which you want depends on whether you'd rather be stopped or warned.

## Keeping Analog's routes with this plugin

If you want Analog's file routes, API routes and Nitro server but this plugin's compiler, swap `angular()` for `ngp()` and add `oxc: {}`:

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

**Why `oxc: {}`.** `analog()` excludes every `.ts` file from Vite's own TypeScript transform, because Analog's compiler returns JavaScript ([source](https://github.com/analogjs/analog/blob/2c8d0dabd037dc189636f6f1795171ac59ace518/packages/platform/src/lib/deps-plugin.ts#L25-L50)). This plugin returns TypeScript and leaves stripping the types to Vite. Without `oxc: {}`, `vite build` still works, but the dev server's server rendering fails on the first component with `Parse failure: Expected ';' but found ':'`. Analog keeps any transform setting in your config, and its source comment says to set one when you run another compiler.

**What was checked**, on the scaffolded app with this config:

- `vite build` passes, with the plugin's type-check, and writes Analog's Nitro server. The prerendered `/` and a server-rendered `/about` hydrate in Chrome with no console errors, and the API route `/api/v1/hello` answers.
- In the dev server, `/` renders, a new `src/app/pages/about.page.ts` becomes the `/about` route, and the API route answers.
- A template edit updated the page in place in 62 ms. The counter kept its value, and the page didn't reload.
- A type error in a page file shows in the dev server's terminal and fails `vite build`, though no import reaches page files: Analog loads them with `import.meta.glob`. The plugin type-checks every file your tsconfig includes, and Analog's `tsconfig.app.json` includes `src/app/pages/**/*.page.ts`.

**What wasn't**: Markdown content, Analog's Vitest setup, its i18n, typed routes, deployment presets other than the default Node server, pages in workspace libraries (`additionalPagesDirs`), and anything with `@analogjs/vitest-angular`. Treat those as unknown, and [tell us](https://github.com/push-based/vite-plugin-ngp/issues) what you find.

**What you give up** next to Analog's own compiler: plugins that register with `angular()`'s API, like `@analogjs/tsrx-angular`'s source format, don't see this plugin. And this plugin's own [`ssr`](configuration#ssr) option stays off, because Nitro renders the pages.

## Leaving Analog entirely

To drop Analog and keep a plain Vite app, each of its features becomes something else, or nothing:

| Analog | Here |
|---|---|
| File routes in `src/app/pages` | Routes in `app.routes.ts`, lazy with `loadComponent`. `ngp-generate c orders --route orders` adds one ([Generating code](generating-code#routes)) |
| API routes in `src/server/routes` | Your own handlers in `@angular/ssr`'s Express `server.ts`, or a separate server. Nothing generates them |
| Markdown content (`@analogjs/content`) | Nothing built in |
| SSR, on by default | [`ssr: true`](configuration#ssr), with `@angular/ssr` or a `render` function ([Server rendering](server-rendering)) |
| `prerender.routes`, sitemap | `@angular/ssr`'s server routes with `RenderMode.Prerender`, in `vite build` ([Server rendering](server-rendering#with-angular-ssr)). No sitemap |
| Nitro's deployment presets | None. `@angular/ssr` builds a Node server |
| `i18n` | Angular's build-time i18n, one folder per locale ([Internationalization](i18n)) |
| `@analogjs/vitest-angular` | The plugin itself, under Vitest ([Testing with Vitest](testing)) |
| `angular.json` builders, `ng generate` | `vite`, `vite build`, `vitest`, and [`ngp-generate`](generating-code) |
| Analog's Nx plugin | [Migrating inside Nx](nx) |

And each of `angular()`'s options:

| `angular()` option | Here |
|---|---|
| `tsconfig` | [`tsconfig`](configuration#tsconfig). Both default to `tsconfig.app.json` |
| `disableTypeChecking` | [`typeCheck`](configuration#typecheck), the other way round. On by default here |
| `typeChecker` | [`typeChecker`](configuration#typechecker): `'tsgo'` or `'tsrs'`. No custom command |
| `liveReload` | [`hmr`](configuration#hmr). On by default here |
| `fileReplacements` | [`fileReplacements`](configuration#filereplacements), same shape |
| `include` | [`entries`](configuration#entries), roughly: the modules the analyzer starts from. Files no entry reaches still compile when Vite asks for them |
| `workspaceRoot` | [`workspaceRoot`](configuration#workspaceroot), which here only sets where paths in compiled code start |
| `inlineStylesExtension` | None. Move Sass out of inline `styles` into a `styleUrl` file |
| `jit` | None: always AOT. For specs written for JIT, [`test.jitCompat`](testing#specs-written-for-jit) |
| `fastCompile`, `fastCompileMode`, `compilation` | None: there's one compiler |
| `debug` | `DEBUG=vite-plugin-ngp` ([Configuration](configuration#environment-variables)) |

## Where this page is weak

- **No timings.** Nothing here measures Analog 3, in any mode. The Analog numbers on [Performance](performance) are from 2.8.2-beta.1, on 17 October 2026, before Analog had an ngp mode.
- **One small app.** Every run was on Analog's starter template: two pages and one API route. A real Analog app uses more of the platform than that.
- **Analog moves fast.** It published three betas of 3.1 on 4 December 2026 alone. Anything in the tables can change in its next release.
