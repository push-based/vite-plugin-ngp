---
title: Configuration
description: Every option vite-plugin-ngp accepts, its default, and when to change it.
---

# Configuration

`ngp()` takes one options object. The package from npm needs none of them, because it carries its own ngp build ([Getting started](getting-started)). Here is every option with what you get when you leave it out. Where a default depends on the project, the comment says how; the literal shown is what an app laid out like `ng new`'s gets in the dev server and `vite build`:

```ts
import {defineConfig} from 'vite';
import {ngp} from '@push-based/vite-plugin-ngp';

export default defineConfig({
  plugins: [
    ngp({
      toolchain: undefined, // NGP_TOOLCHAIN, else the ngp build inside the package
      engine: 'native',
      tsconfig: 'tsconfig.app.json', // else tsconfig.json; under Vitest, tsconfig.spec.json first
      entries: ['src/main.ts'], // plus src/main.server.ts and the ssr entry, if they exist; none under Vitest
      entryOnlyTsconfig: true,
      hmr: true,
      i18n: undefined, // off
      ssr: false,
      typeCheck: true, // false under Vitest
      typeChecker: 'tsgo',
      fileReplacements: [],
      budgets: [],
      polyfills: [],
      cache: true,
      workspaceRoot: undefined, // the folder of your tsconfig
      test: {}, // every switch off
    }),
  ],
});
```

If you have a `vitest.config.ts` as well, Vitest reads it instead of this file: see [One config or two](configuration#one-config-or-two).

## Options

| Option | Type, default | What it does |
|---|---|---|
| `toolchain` | `string`<br>Default: the `NGP_TOOLCHAIN` variable, then the ngp build inside the package | A directory holding another ngp build, `preprocessor/` and `engines/`. Leave it unset: the package carries ngp for macOS (arm64 and x64) and Linux (x64 and arm64, glibc), and uses it when neither this nor the variable is set. You need it only to run a build of ngp you made yourself, from a different Angular commit. |
| `engine` | `'native' \| 'wasm'`<br>Default `'native'` | Which build of ngp's analyzer to load: the native Node addon, or `'wasm'`. There's no automatic fallback: on a platform the package has no native engine for, the plugin stops and says to set `'wasm'`. Any other value, such as a misspelled `'natve'`, is an error at startup. |
| `tsconfig` | `string`<br>Default `tsconfig.app.json`, else `tsconfig.json`. Under Vitest, `tsconfig.spec.json` first | The tsconfig your Angular compiler options come from, relative to Vite's root. |
| `entries` | `string[]`<br>Default `src/main.ts`, `src/main.server.ts` and the `ssr` entry, each if it exists. Under Vitest, none | The modules the analyzer starts from, and the ones `polyfills` and `i18n` are imported into. It finds every other file by following imports. Setting it replaces the default. |
| `entryOnlyTsconfig` | `boolean`<br>Default `true` | Give the analyzer a generated tsconfig that lists only `entries`. |
| `hmr` | `boolean`<br>Default `true` | Component HMR in the dev server, for external templates and for inline `template` and `styles` edits. Builds and Vitest ignore it. |
| `i18n` | `I18nOptions`<br>Off by default | Angular i18n: `sourceLocale`, `locales`, `devLocale` and `missingTranslation`. `vite build` writes one translated folder per locale, and the dev server serves `devLocale`. Not with `@angular/ssr` yet: the two together stop the build. See [Internationalization](i18n). |
| `ssr` | `boolean \| SsrOptions`<br>Default `false` | Server rendering. `true` uses `src/main.server.ts` as the server entry, and `{entry: 'path'}` names another. With `@angular/ssr` in your `package.json`, it renders the Angular CLI's way: `server` is the Express server, default `src/server.ts` when it exists, and `allowedHosts` the hosts the built server renders for, default `['localhost']`. Vitest ignores it. See [Server rendering](server-rendering). |
| `typeCheck` | `boolean`<br>Default `true`, except under Vitest | Type-check templates and TypeScript with TypeScript 7, in a separate process. The dev server reports errors in the terminal and the overlay, and `vite build` fails on them. See [Type-checking](type-checking). |
| `typeChecker` | `'tsgo' \| 'tsrs'`<br>Default `'tsgo'` | Which TypeScript 7 runs the check: `tsgo`, Microsoft's Go port, which the plugin installs, or `tsrs`, Oxc's Rust port, which you install yourself. See [Checking with tsrs](type-checking#checking-with-tsrs). |
| `fileReplacements` | `{replace: string; with: string}[]`<br>Default `[]` | angular.json's `fileReplacements`, relative to Vite's root. Every import of `replace` gets the content of `with`, in Vite and in ngp's analyzer, in dev and in builds. |
| `budgets` | `Budget[]`<br>Default `[]` | angular.json's `budgets`: size limits checked after `vite build`, with the CLI's types and messages. An error budget fails the build. |
| `polyfills` | `string[]`<br>Default `[]` | angular.json's `polyfills`: packages or files imported before your app. `zone.js` also makes the plugin rewrite `async`/`await` so zone.js can track it. |
| `cache` | `boolean \| {dir?: string}`<br>Default `true` | Keep compiled output between runs. `vite build` and Vitest then skip ngp's code generation, the linker and the build optimizer for every module whose inputs are unchanged. `true` keeps it under Vite's `cacheDir`, and `{dir: 'path'}` in a directory you name, which the projects of a workspace can share. The dev server never uses it. See [Reusing output between builds](how-it-works#reusing-output-between-builds). |
| `workspaceRoot` | `string`<br>Default: the folder of your tsconfig | The root of the workspace this project is one of, absolute or relative to Vite's root. ngp then writes paths in compiled code from there, so a module compiles to the same code in every project, and projects on one `cache.dir` with the same compiler options compile it once between them. See [Sharing one directory between projects](how-it-works#sharing-one-directory-between-projects). |
| `test` | `TestOptions`<br>Default: every switch off | Switches for specs written for TestBed under JIT, and for workspaces with many Vitest projects. They apply under Vitest only, so the option can sit in a Vite config your builds share. [`test`](configuration#test) below lists them. |

## Nested options

Four options take an object or a list of objects. Every type here is exported from the package, as [below](configuration#what-the-package-exports).

### ssr

`ssr: true` is `ssr: {}`: every field at its default.

| Field | Type, default | What it does |
|---|---|---|
| `entry` | `string`<br>Default `src/main.server.ts` | The server entry, relative to Vite's root. It joins the default `entries` |
| `server` | `string`<br>Default `src/server.ts`, if it exists | With `@angular/ssr` only: the Node server, built into `<outDir>/server/server.js`. The dev server hands page requests to its `reqHandler` export. A path you name that doesn't exist stops the plugin; without the default file, `vite build` builds `main.server.js` alone, for a server you bring |
| `allowedHosts` | `string[]`<br>Default `['localhost']` | With `@angular/ssr` only: the hosts the built server renders for, written into its manifest like angular.json's `security.allowedHosts`. Any other `Host` gets a 400. `NG_ALLOWED_HOSTS` adds to the list when the server starts. The dev server leaves the check to Vite's `server.allowedHosts` |

[Server rendering](server-rendering) has both ways to render, with and without `@angular/ssr`.

### i18n

| Field | Type, default | What it does |
|---|---|---|
| `sourceLocale` | `string \| {code: string; subPath?: string}`<br>Default `'en-US'` | The language your templates are written in. It's built into a folder of its own, like every other locale, untranslated |
| `locales` | `Record<string, string \| string[] \| {translation: string \| string[]; subPath?: string}>`<br>Default: none | Each translated locale's code, and its translation file or files, relative to Vite's root. XLIFF 1.2 and 2.0, XMB/XTB, JSON and ARB are read, as with the Angular CLI |
| `devLocale` | `string`<br>Default: the source locale | The locale the dev server serves |
| `missingTranslation` | `'error' \| 'warning' \| 'ignore'`<br>Default `'warning'` | What to do with a message a translation file lacks |

`subPath` is the locale's output folder and URL segment, and defaults to its code:

```ts
ngp({
  i18n: {
    sourceLocale: 'en-US',
    locales: {
      de: 'src/locale/messages.de.xlf',
      'fr-CA': {translation: 'src/locale/messages.fr-CA.xlf', subPath: 'fr'},
    },
  },
});
```

[Internationalization](i18n) walks through marking, extracting and serving.

### test

Every switch applies under Vitest only, and is off by default.

| Field | Type | What it does |
|---|---|---|
| `jitCompat` | `boolean` | Specs see what JIT TestBed saw. Libraries are linked for JIT and `ngJitMode` is `true`, so NgModules keep their scopes and `TestBed.overrideComponent`, `overrideModule` and `overrideTemplate` work on components that import one. `@defer` dependencies stay static imports, so class metadata is set without `compileComponents()`, and ng-mocks' `MockComponent()` works with such components. See [Specs written for JIT](testing#specs-written-for-jit) |
| `runtimeScopes` | `boolean` | Drop the template scope errors TestBed resolves at runtime: NG8001 to NG8004 (unknown element, property, reference and pipe) in non-standalone components and in components a spec file declares, and NG8008 (missing required input) in components a spec file declares. They're real errors elsewhere, so leave it off unless specs need it |
| `extendedDiagnostics` | `'warning'` | Report Angular's extended diagnostics (NG81xx, NG8011 and NG8021) as warnings in specs, whatever category your tsconfig gives them. A check the tsconfig suppresses stays suppressed. Any other value stops the plugin |
| `externalLibraries` | `boolean` | Leave Angular's libraries to Node and link each as it loads, from the output cache, so Vitest doesn't transform them once per project. For a workspace with many Vitest projects. `vi.mock` then reaches a library only where your own code imports it. Needs pool `forks` or `threads`; browser mode ignores it. See [Libraries left to Node](testing#libraries-left-to-node) |

### budgets

Each entry is one of angular.json's budgets, with the same fields:

| Field | What it does |
|---|---|
| `type` | What's measured. `initial`: what `index.html` loads before your app runs. `all`: every `.js` and `.css` file together. `allScript`: every `.js` file together. `any`: each file on its own. `anyScript`: each `.js` file on its own. `anyComponentStyle`: each component stylesheet. `bundle`: the chunk named `name` |
| `name` | For `bundle`: the chunk's Rolldown name. Lazy chunks are named after their file; the chunk that holds `src/main.ts` also answers to `main` |
| `maximumWarning`, `maximumError` | Warn, or fail the build, above this size |
| `minimumWarning`, `minimumError` | Warn, or fail the build, below this size |
| `baseline` | A size every other one is counted from: maximums are added to it, minimums subtracted. `{baseline: '500kB', maximumError: '50kB'}` fails above 550 kB |
| `warning`, `error` | With `baseline`: warn, or fail, when the size is this far from the baseline in either direction |

A size is a number with `b`, `kb`, `mb` or `gb`, in any case, in powers of 1,000 as the CLI counts them: `'500kB'`, `'1MB'`. A plain number is bytes, and `'10%'` is a share of `baseline`. Only the browser build is measured, after `vite build`. [Budgets](migrating-from-ng-build#budgets) says where the sizes differ from `ng build`'s.

## When to change them

**`engine: 'wasm'`** is for platforms without a native build: Alpine and other musl-based Linux, Linux on a CPU other than x64 or arm64, and Windows outside WSL. It works everywhere, but the analyzer runs single-threaded. On a real app it took up to twice as long as native, which is why the plugin never switches to it on its own.

**`entries`** needs every module that nothing else imports, such as a second entry point. A server entry with another name is already in the default when you name it in `ssr: {entry: ...}`. Setting `entries` replaces the default entirely, existence check included, so list `src/main.ts` and your server entry too: `entries: ['src/main.ts', 'src/server.ts', 'src/admin.ts']`. Files no entry reaches, directly or through imports, are invisible to the analyzer, and modules missing from `entries` don't get `polyfills` or the `i18n` prelude imported into them.

**`entryOnlyTsconfig: false`** makes the analyzer read your tsconfig as it is. Use it if a file the analyzer should see isn't reachable from `entries`. Expect edits to get slower as the app grows: about 172 ms per edit at 5,000 components, against 1 ms.

**`ssr: true`** renders every page on the server in the dev server, and makes `vite build` build two bundles below your `build.outDir` (`dist` by default): `<outDir>/client` for the browser and `<outDir>/server/main.server.js` for the server. With `@angular/ssr` in your `package.json`, the entry default-exports the bootstrap function, `vite build` also builds `<outDir>/server/server.js` from `src/server.ts` and prerenders, and the dev server hands requests to `server.ts`, as [Server rendering](server-rendering#with-angular-ssr) describes. Without it, the entry's default export must be `render(url, document)`.

**`ssr: {allowedHosts: [...]}`** lists the hosts a built `@angular/ssr` server renders for, replacing the default `['localhost']`. Set it to your production domains; any other `Host` gets a 400. `NG_ALLOWED_HOSTS` adds to it when the server starts.

**`cache: false`** compiles every module on every build and test run, as the plugin did before 9 November 2026. Use it to rule the cache out when a build's output looks stale, and open an issue if that fixes it: a stale hit means the key is missing an input, which is a bug. Deleting `node_modules/.vite/vite-plugin-ngp/cache` has the same effect once. In CI, the cache only helps if its directory is restored between runs, with the project at the same path: every key holds its module's absolute path.

**`cache: {dir}`** keeps the output cache in a directory you name, absolute or relative to Vite's root. It's for a workspace with many Vitest projects. Vitest gives every project its own `cacheDir`, so by default each project links every Angular library for itself. With one directory for all of them, a library is linked once and the other projects read it. Build the path from the workspace root, because a relative one resolves from each project's own root and gives each its own directory again:

```ts
ngp({cache: {dir: path.join(workspaceRoot, 'node_modules/.cache/vite-plugin-ngp')}})
```

Give the cache a folder of its own. The plugin refuses a `dir` that is Vite's root or a folder the root is in, such as the workspace root itself, because the entries would land among your sources.

On its own this shares library code only. Your own compiled modules stay per project, because ngp writes paths from the folder of each project's tsconfig into them. `workspaceRoot`, below, is what lets projects share those too. And the linking alone saves less than it sounds: about a tenth of a second for a project Vitest has never run, in the one case measured. [Sharing one directory between projects](how-it-works#sharing-one-directory-between-projects) has the numbers and what the option leaves on the table.

**`workspaceRoot`** is for the same workspace, next to `cache: {dir}`. By default ngp writes a class's file into its debug info, and a component's file into its HMR id, as a path from the folder that holds the project's tsconfig. A library file that two projects import then compiles to different code in each, so each compiles it for itself. With `workspaceRoot` those paths start at the workspace root, in every project:

```ts
ngp({
  workspaceRoot,
  cache: {dir: path.join(workspaceRoot, 'node_modules/.cache/vite-plugin-ngp')},
})
```

Two projects then share a compiled module when their compiler options are the same, apart from where each tsconfig sits and where `tsc` would write. Template checks count as options: a project with `strictTemplates` and one without don't share, because an entry holds the module's diagnostics too. Set it in every project of the workspace or in none, since it changes the paths in the code. It has no effect on a project that stands alone, beyond those paths.

**`test: {externalLibraries: true}`** is the third option for that workspace, and the one that saves the most. Vitest transforms every inlined Angular library once per project, after the plugin, so no cache of the plugin's can serve it. With this switch the libraries stay with Node and are linked as they load, from the output cache. On the plugin's fixture a project Vitest has never run then takes 0.34–0.39 s, against 1.05–1.13 s. It changes what `vi.mock` reaches and needs pool `forks` or `threads`: [Libraries left to Node](testing#libraries-left-to-node) has both, and the numbers.

**`typeCheck: false`** skips the check in the dev server and in builds. Use it if you already run `tsc` or `ng build` in CI and the dev-server check is too slow on your app, or if your `cacheDir` is outside the project. Builds then succeed with type errors in them.

**`typeChecker: 'tsrs'`** runs the same check with tsrs, a pre-1.0 Rust port of TypeScript 7, after `npm install -D tsrs`. On a 5,000-component app it reported a planted error in 1.02 s against `tsgo`'s 1.36 s; on a small app there's nothing to gain. No package for Intel Macs. See [Checking with tsrs](type-checking#checking-with-tsrs).

**`fileReplacements`** is for environment files. Pick the list by Vite's `mode`, the way angular.json picks it by configuration:

```ts
export default defineConfig(({mode}) => ({
  plugins: [
    ngp({
      fileReplacements:
        mode === 'production' ? [{replace: 'src/environments/environment.ts', with: 'src/environments/environment.prod.ts'}] : [],
    }),
  ],
}));
```

The replacement's relative imports resolve from the replaced file's directory, unlike under the CLI. [Migrating from ng build](migrating-from-ng-build#file-replacements) explains why.

**`budgets`** takes angular.json's array as it is. These are the ones `ng new` generates:

```ts
ngp({
  budgets: [
    {type: 'initial', maximumWarning: '500kB', maximumError: '1MB'},
    {type: 'anyComponentStyle', maximumWarning: '4kB', maximumError: '8kB'},
  ],
});
```

`styleUrl` files are measured as `ng build` measures them, minified. Inline `styles` are measured as written, so they come out larger. See [Budgets](migrating-from-ng-build#budgets).

**`polyfills`** is only needed for apps that still run on zone.js, and for polyfill packages:

```ts
ngp({polyfills: ['zone.js']});
```

On the server, `zone.js` becomes `zone.js/node`. A zoneless app, which is what `ng new` creates since Angular 21, leaves this empty. See [Polyfills and zone.js](migrating-from-ng-build#polyfills-and-zone-js).

**`i18n`** is for apps with translated text. `locales` maps each locale code to its translation file, for example `{de: 'src/locale/messages.de.xlf'}`. Leave it out while the app has a single language: without it, a `$localize` message needs `@angular/localize/init` imported by the app, as with the CLI. It doesn't work with `@angular/ssr` yet, so not in an app from the `app-ssr` template: the build stops with "i18n with @angular/ssr is not supported yet". A server entry that exports `render(url, document)` does work with it ([Status](status#what-doesnt-work-yet)).

**`hmr: false`** makes every edit reload the page. Use it if an in-place update ever leaves a component in a broken state, and tell the maintainers at [PushBased](https://push-based.io/) what you edited, so the rule that let it through can be fixed.

## One config or two

When a project has both a `vite.config.ts` and a `vitest.config.ts`, Vitest reads only `vitest.config.ts`. Apps from [`create-ngp`](creating-an-app), and the setup on [Testing with Vitest](testing#setup-node-on-the-server-platform), have both files, each with its own `ngp()`. So an option you add to `vite.config.ts` doesn't reach your specs. On an app from `create-ngp` 0.4.3, with `fileReplacements` set in `vite.config.ts` only, a spec that imported the replaced file got the original under Vitest 5.0.4: `expected 'original' to be 'replaced'`.

To share the options, merge `vite.config.ts` into `vitest.config.ts`, and keep only Vitest's settings there:

```ts title="vitest.config.ts"
import {defineConfig, mergeConfig} from 'vitest/config';
import viteConfig from './vite.config';

export default mergeConfig(
  viteConfig,
  defineConfig({
    test: {
      environment: 'node',
      setupFiles: ['src/test-setup.ts'],
    },
  }),
);
```

Don't call `ngp()` in this file too: the merged config already has the plugin, and a second call adds it twice. If `vite.config.ts` exports a function, as it does when you pick options by `mode`, call it: `defineConfig((env) => mergeConfig(viteConfig(env), defineConfig({test: {...}})))`.

The other way is one file: move the `test` block into `vite.config.ts`, add `/// <reference types="vitest/config" />` at its top so TypeScript knows the block, and delete `vitest.config.ts`. Both ways made the spec above pass.

Sharing is safe for most options, because the plugin knows when it runs under Vitest:

- **Ignored under Vitest:** `ssr`, `hmr` and `budgets`. Keep them in the shared file.
- **Ignored outside Vitest:** `test`. It can sit in the shared file too.
- **Applied to both:** `fileReplacements`, `engine`, `toolchain`, `cache` and `workspaceRoot`, which is what you want.
- **A different default under Vitest:** `tsconfig`, where Vitest looks for `tsconfig.spec.json` first; `entries`, none; and `typeCheck`, off. Setting one of these in the shared file sets it for specs too. `tsconfig: 'tsconfig.app.json'` hands specs a tsconfig that leaves them out, and `typeCheck: true` runs the type-check under Vitest too. Set them where they apply, or leave them out.

## What the package exports

```ts
import {
  ngp,
  extractMessages,
  type NgpPluginOptions,
  type SsrOptions,
  type I18nOptions,
  type TestOptions,
  type Budget,
  type ExtractOptions,
} from '@push-based/vite-plugin-ngp';
```

| Export | What it is |
|---|---|
| `ngp(options?)` | The plugin. It returns an array of Vite plugins, which goes in `plugins` as it is |
| `NgpPluginOptions` | The options object. Type a config you share between files or projects with it |
| `SsrOptions`, `I18nOptions`, `TestOptions`, `Budget` | The [nested options](configuration#nested-options) |
| `extractMessages(options?)` | What the `ngp-extract-i18n` command runs, for a script of your own. It resolves to `{outFile, messages}`: the file it wrote and how many messages are in it |
| `ExtractOptions` | `extractMessages`'s options, below |

A workspace whose projects share their cache settings can keep them in one typed file:

```ts title="ngp.shared.ts"
import * as path from 'node:path';
import {fileURLToPath} from 'node:url';
import type {NgpPluginOptions} from '@push-based/vite-plugin-ngp';

const workspaceRoot = path.dirname(fileURLToPath(import.meta.url));

export const shared: NgpPluginOptions = {
  workspaceRoot,
  cache: {dir: path.join(workspaceRoot, 'node_modules/.cache/vite-plugin-ngp')},
};
```

`extractMessages` takes the command's options as an object:

| Field | Default | What it does |
|---|---|---|
| `root` | The current directory | The Vite project root |
| `configFile` | Vite's own lookup in `root` | The Vite config to build with |
| `format` | `'xlf'` | `'xlf'` (XLIFF 1.2), `'xlf2'`, `'xmb'`, `'json'` or `'arb'` |
| `outFile` | `src/locale/messages.<extension>` | Where to write, relative to `root` |
| `duplicates` | `'warning'` | `'error'`, `'warning'` or `'ignore'`, for two messages with one id and different text |

```ts
import {extractMessages} from '@push-based/vite-plugin-ngp';

const {outFile, messages} = await extractMessages({format: 'xlf2'});
console.log(`${messages} messages in ${outFile}`);
```

## Environment variables

| Variable | Read by | What it does |
|---|---|---|
| `NGP_TOOLCHAIN` | The plugin | A directory holding an ngp build, used when the `toolchain` option isn't set, ahead of the build inside the package |
| `DEBUG` | The plugin | `DEBUG=vite-plugin-ngp`, alone or in a comma-separated list, logs every module ngp compiles and each template update's timings to stderr. See [below](configuration#what-the-plugin-sets-for-you) |
| `NG_ALLOWED_HOSTS` | The server `@angular/ssr` builds, when it starts | A comma-separated list of hosts, added to [`ssr.allowedHosts`](configuration#ssr) |
| `VITEST` | The plugin | Vitest sets it in its own process and every worker, and the plugin takes it to mean it runs under Vitest: no HMR, no `ssr`, the `test` switches on, and the [different defaults](configuration#one-config-or-two). Don't set it yourself |

`NGP_I18N_EXTRACT` is the plugin's own: `extractMessages` sets it while it builds, so the build keeps every message untranslated. Don't set it either.

## Vite settings the plugin reads

The plugin takes these from your Vite config. None of them needs a value for the plugin's sake.

| Setting | What the plugin does with it |
|---|---|
| `root` | Resolves every relative path in its options from it, and looks for your tsconfig there |
| `cacheDir` | Keeps three things below `vite-plugin-ngp/` in it: the output cache, the tsconfig the analyzer reads, and the type-check's tsconfig and build info. TypeScript resolves the check's `types` entries, such as `vite/client`, from there, so a `cacheDir` outside your project breaks the check for an app that lists `types` |
| `command` | `serve` gets HMR and stylesheets as `<link>`s. `build` gets the output cache, the budgets and the inlined styles. Vitest counts as `serve`, with the cache on, and HMR and `<link>`s off |
| `build.outDir` | With `ssr`, the parent of `client/` and `server/`. With `i18n`, the parent of one folder per locale, below each of those |
| `environments.client.build.outDir`, `environments.ssr.build.outDir` | Win over the folders the plugin picks, when you set them |
| `base` | With `@angular/ssr`, the app's base href in the server's manifest. With `i18n`, the plugin sets it to `'./'` for `vite build` and `vite preview` |
| `server.hmr` | `false`, or `{overlay: false}`, keeps type errors out of the browser's overlay: the plugin leaves its overlay script out of `index.html` |
| `server.allowedHosts` | With `@angular/ssr`, the dev server's `Host` check. `ssr.allowedHosts` only goes into the build |

The plugin doesn't read `mode`. Pick options by it yourself, as [`fileReplacements`](configuration#when-to-change-them) does.

## When the plugin stops

When an option can't work, the plugin stops Vite as it starts, or as the build starts, with one of these messages. Each names what to fix:

| The message says | Because |
|---|---|
| `engine must be 'native' or 'wasm'` | `engine` has another value |
| `typeChecker must be 'tsgo' or 'tsrs'` | `typeChecker` has another value |
| `test.extendedDiagnostics must be 'warning'` | `test.extendedDiagnostics` has another value |
| `cache.dir must be a path`, `workspaceRoot must be a path` | The option isn't a string |
| `cache.dir is ..., which holds Vite's root` | The cache would land among your sources. Name a folder for the cache alone |
| `no tsconfig found in ...` | None of the files `tsconfig` defaults to exists, and you didn't name one |
| `has no native ngp engine for ...` | The package has no native engine for this platform. Set `engine: 'wasm'` |
| `no ngp build found` | This copy of the plugin carries no ngp build: a clone of the repo, say. Set `toolchain` or `NGP_TOOLCHAIN` |
| `ssr.server is ..., and ... does not exist` | `ssr.server` names a missing file |
| `i18n with @angular/ssr is not supported yet` | Both are on. Use a `render(url, document)` server entry, or drop one |
| `test.externalLibraries needs pool 'forks' or 'threads'` | The Vitest project runs in another pool, such as `vmThreads` or `vmForks` |
| `The ... path in file replacements does not exist.` | A `fileReplacements` entry's `with` file is missing. The message is the Angular CLI's |

## What the plugin sets for you

You don't configure these, but they explain what you see when you debug:

- `define`: `ngJitMode`, `ngDevMode`, `ngServerMode`, `ngHmrMode` and `ngI18nClosureMode`, as [How it works](how-it-works) lists.
- `optimizeDeps.rolldownOptions.plugins`: Angular's linker, for the browser's dependency pre-bundling.
- With `ssr`, in the dev server: `optimizeDeps` for the `ssr` environment, with discovery on, so the server's Angular libraries are pre-bundled and linked once into `node_modules/.vite/deps_ssr`. Its Rolldown plugins keep everything that isn't an Angular library out of the bundle, bake the server's `define` values in, and delete the bundle's source maps. With `@angular/ssr`, `optimizeDeps.entries` is your server entry and `optimizeDeps.include` lists `@angular/ssr` and `@angular/ssr/node`. See [Server rendering](server-rendering#what-the-plugin-does).
- In the dev server, every other server environment, such as the Worker environment `@cloudflare/vite-plugin` adds: Angular's linker in that environment's `optimizeDeps.rolldownOptions.plugins`, next to the plugins its owner sets. The rest of its optimizer stays as its owner configured it.
- `build.rolldownOptions.treeshake.manualPureFunctions`: `forwardRef`, so unused `forwardRef(...)` calls can be dropped, as `ng build` does. The rest of the build optimizer is a transform and needs no configuration.
- `resolve.noExternal` in server environments: every `@angular/*` package, plus every package in your `dependencies` that depends on `@angular/core`, so Angular libraries get bundled and linked instead of loaded unlinked by Node. An Angular library under `devDependencies` stays external; add it to `resolve.noExternal` yourself. With `@angular/ssr`, also everything `@angular/ssr` depends on: beasties and its dependencies.
- A dev-server middleware that answers `/@ng/component` requests with component updates.
- With `entryOnlyTsconfig`: the generated tsconfig the analyzer reads, `vite-plugin-ngp/tsconfig.entry.<hash>.json` in Vite's cache directory. It extends yours and lists only `entries`.
- With `typeCheck`: a `vite-plugin-ngp/type-check` folder in Vite's cache directory, holding the type-check blocks, the check's tsconfig and its incremental build info. In the dev server, a script tag in `index.html` loads `/@ngp/type-check-client.js`, which shows type errors in Vite's overlay. It's left out when `server.hmr.overlay` is `false`.
- A resolver for component stylesheet names in the dev server, like `card.ngp-de07cd19.css`, and a transform that scopes component stylesheets after Vite's CSS plugin has compiled them. See [Component styles](styles).
- With `ssr`: `builder: {}`, `build.outDir` for the `client` environment as `<outDir>/client` and for the `ssr` environment as `<outDir>/server`, unless you set an environment's own `build.outDir`, and a middleware that renders page requests through your server entry. With `@angular/ssr`, the `ssr` environment's input is two generated modules, `main.server` and `server`, that set `@angular/ssr`'s manifests before your code runs, and a `writeBundle` hook writes the manifests and prerenders. Either way, the document the server renders into gets the script [event replay](server-rendering#event-replay) needs, and with a `render` entry `vite build` writes that document as `<outDir>/server/index.server.html`.
- Under Vitest, where `ssr`, `hmr` and the dev-server middleware don't apply:
  - `define`: `ngJitMode` (`true` with `test.jitCompat`, else `false`) and `ngHmrMode: false`, and `ngServerMode` by environment, as [What the plugin does under Vitest](testing#what-the-plugin-does-under-vitest) describes. Vitest's `node` environment is a server environment, so it also gets `resolve.noExternal` as above, unless `test.externalLibraries` is on.
  - `test.server.deps.inline` with every Angular library, from `devDependencies` too, so they get linked.
  - With `test.externalLibraries`, no inline list. Instead a setup file, `vite-plugin-ngp/link-libraries.mjs` in Vite's cache directory, goes first in each project's `setupFiles` and links libraries as Node loads them. Browser mode skips it. See [Libraries left to Node](testing#libraries-left-to-node).
  - Angular's linker in `optimizeDeps.rolldownOptions.plugins`, for browser mode's pre-bundling. With `test.jitCompat` it links for JIT, and `optimizeDeps.rolldownOptions.transform.define` sets `ngJitMode: 'true'` so a pre-bundle linked one way isn't reused for the other.
  - A cache key generator that keeps your app's modules out of Vitest's module cache, and a watcher that sends edits to the analyzer, since Vitest turns Vite's HMR off. See [Testing with Vitest](testing).
- With `fileReplacements`: a `load` hook that returns the replacement's content for the replaced file, and watches the replacement.
- With `polyfills`: one import per polyfill at the top of each module in `entries`. With `zone.js`, a `transform` in the dev server and a `renderChunk` in builds that rewrite `async` functions with esbuild.
- With `budgets`: on the browser build, a `transform` that measures each component stylesheet after `vite:css`, and a `generateBundle` hook that checks the sizes and logs the CLI's messages.
- With `i18n`: any `@angular/localize` entry in `polyfills` is dropped. In the dev server: `optimizeDeps.include` with `@angular/localize`, its `init` entry and the dev locale's data, for the `ssr` environment too when `ssr` is on, and an import added to the top of each entry module that sets up `$localize`. In `vite build` and `vite preview`: `base: './'` and `build.copyPublicDir: false`, because the plugin writes every file below `<outDir>/<locale>/` itself, including the public directory. `vite preview` gets a middleware that serves each locale's `index.html` and redirects `/` to a locale. See [Internationalization](i18n).

To watch the plugin work, set `DEBUG=vite-plugin-ngp`. It logs every module ngp compiles, and how long each took, to stderr. For each template update it also logs how long each step took, from the watcher's report to sending the update:

```text
vite-plugin-ngp hmr src/app/home.ts: watcher 111.8, read 0.1, analyze 0.6, owner 0.0, stat 0.1, wait 0.2, class 0.1, emit 3.3, transform 0.5, send 0.1 ms
```

`watcher` is the time from the template's write to the watcher's report, `stat` reads the write's time, and `wait` is what was left of the 50 ms after it. See [How it works](how-it-works#component-hmr).
