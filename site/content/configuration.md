---
title: Configuration
description: Every option vite-plugin-ngp accepts, its default, and when to change it.
---

# Configuration

`ngp()` takes one options object. The package from npm needs none of them, because it carries its own ngp build ([Getting started](getting-started)). The table lists every option and what you get when you leave it out. Each name links to its own section: what the option does, when to change it, and an example where one helps.

## Options

| Option | Type, default | What it does |
|---|---|---|
| [`toolchain`](configuration#toolchain) | `string`<br>Default: the `NGP_TOOLCHAIN` variable, then the ngp build inside the package | Compiles with another ngp build, one you made yourself |
| [`engine`](configuration#engine) | `'native' \| 'wasm'`<br>Default `'native'` | Picks the build of ngp's analyzer: the Node addon, or WebAssembly |
| [`tsconfig`](configuration#tsconfig) | `string`<br>Default `tsconfig.app.json`, else `tsconfig.json` | Names the tsconfig your Angular compiler options come from |
| [`entries`](configuration#entries) | `string[]`<br>Default `src/main.ts` and the server entries that exist | Lists the modules the analyzer starts from |
| [`entryOnlyTsconfig`](configuration#entryonlytsconfig) | `boolean`<br>Default `true` | Gives the analyzer a tsconfig that lists only `entries`, so edits stay fast |
| [`hmr`](configuration#hmr) | `boolean`<br>Default `true` | Updates components in place in the dev server |
| [`i18n`](configuration#i18n) | `I18nOptions`<br>Off by default | Builds one translated folder per locale |
| [`ssr`](configuration#ssr) | `boolean \| SsrOptions`<br>Default `false` | Renders pages on the server, with or without `@angular/ssr` |
| [`typeCheck`](configuration#typecheck) | `boolean`<br>Default `true`, except under Vitest | Type-checks templates and TypeScript with TypeScript 7 |
| [`typeChecker`](configuration#typechecker) | `'tsgo' \| 'tsrs'`<br>Default `'tsgo'` | Picks which TypeScript 7 runs that check |
| [`fileReplacements`](configuration#filereplacements) | `{replace: string; with: string}[]`<br>Default `[]` | Swaps one source file for another, as angular.json does |
| [`budgets`](configuration#budgets) | `Budget[]`<br>Default `[]` | Checks angular.json's size budgets after `vite build` |
| [`assets`](configuration#assets) | `AssetPattern[]`<br>Default `[]` | Copies files into the build and serves them in dev, as angular.json's `assets` does |
| [`serviceWorker`](configuration#serviceworker) | `string \| false`<br>Off by default | Writes `@angular/service-worker`'s `ngsw.json` and worker into `vite build`'s output, as angular.json's `serviceWorker` does |
| [`polyfills`](configuration#polyfills) | `string[]`<br>Default `[]` | Imports packages or files before your app, zone.js among them |
| [`inlineStyleLanguage`](configuration#inlinestylelanguage) | `'css' \| 'scss' \| 'sass' \| 'less'`<br>Default `'css'` | Compiles Sass or Less in components' inline `styles`, as angular.json does |
| [`processInlineCss`](configuration#processinlinecss) | `boolean`<br>Default `true` | Runs PostCSS on plain-CSS inline `styles` and inlines their `@import`s, as the CLI does |
| [`cache`](configuration#cache) | `boolean \| {dir?: string}`<br>Default `true` | Reuses compiled output between builds and test runs |
| [`workspaceRoot`](configuration#workspaceroot) | `string`<br>Default: the folder of your tsconfig | Starts paths in compiled code at the workspace root, so projects share it |
| [`library`](configuration#library) | `boolean \| LibraryOptions`<br>Default `false` | Makes `vite build` build an Angular library as a package, in ng-packagr's layout |
| [`test`](configuration#test) | `TestOptions`<br>Default: `polyfills` on, every other switch off | Switches for specs, applied under Vitest only |

Here is the same list as code, every option at its default. Where a default depends on the project, the comment says how; the literal shown is what an app laid out like `ng new`'s gets in the dev server and `vite build`:

```ts
import {defineConfig} from 'vite';
import {ngp} from '@push-based/vite-plugin-ngp';

export default defineConfig({
  plugins: [
    ngp({
      toolchain: undefined, // NGP_TOOLCHAIN, else the ngp build inside the package
      engine: 'native',
      tsconfig: 'tsconfig.app.json', // else tsconfig.json; under Vitest, tsconfig.spec.json first
      entries: ['src/main.ts'], // plus the server entries that exist (see entries); none under Vitest
      entryOnlyTsconfig: true,
      hmr: true,
      i18n: undefined, // off
      ssr: false,
      typeCheck: true, // false under Vitest
      typeChecker: 'tsgo',
      fileReplacements: [],
      budgets: [],
      assets: [],
      serviceWorker: undefined, // off
      polyfills: [],
      inlineStyleLanguage: 'css',
      processInlineCss: true,
      cache: true,
      workspaceRoot: undefined, // the folder of your tsconfig
      library: false,
      test: {polyfills: true}, // every other switch off
    }),
  ],
});
```

If you have a `vitest.config.ts` as well, Vitest reads it instead of this file: see [One config or two](configuration#one-config-or-two). Every type an option takes, such as `SsrOptions`, is exported from the package, as [below](configuration#what-the-package-exports).

### `toolchain`

- Type: `string`
- Default: the `NGP_TOOLCHAIN` variable, then the ngp build inside the package

A directory holding another ngp build, `preprocessor/` and `engines/`. Leave it unset: the package carries ngp for macOS (arm64 and x64) and Linux (x64 and arm64, glibc), and uses it when neither this nor the variable is set.

You need it only to run a build of ngp you made yourself, from a different Angular commit. A copy of the plugin that carries no ngp build, such as a clone of the repo, stops with `no ngp build found` until you set this or `NGP_TOOLCHAIN`.

### `engine`

- Type: `'native' | 'wasm'`
- Default: `'native'`

Which build of ngp's analyzer to load: the native Node addon, or `'wasm'`. There's no automatic fallback: on a platform the package has no native engine for, the plugin stops and says to set `'wasm'`. Any other value, such as a misspelled `'natve'`, is an error at startup.

**`engine: 'wasm'`** is for platforms without a native build: Alpine and other musl-based Linux, and Linux on a CPU other than x64 or arm64. It works everywhere but Windows, where it reads paths by Unix rules and can't find the app's tsconfig ([#148](https://github.com/push-based/vite-plugin-ngp/issues/148)). The analyzer runs single-threaded. On a real app it took up to twice as long as native, which is why the plugin never switches to it on its own.

### `tsconfig`

- Type: `string`
- Default: `tsconfig.app.json`, else `tsconfig.json`. Under Vitest, `tsconfig.spec.json` first

The tsconfig your Angular compiler options come from, relative to Vite's root. When none of the default files exists and you don't name one, the plugin stops with `no tsconfig found in ...`.

Name it when your app's tsconfig has another name. If Vitest reads the same config, set it only where it applies: `tsconfig: 'tsconfig.app.json'` hands specs a tsconfig that leaves them out ([One config or two](configuration#one-config-or-two)).

### `entries`

- Type: `string[]`
- Default: `src/main.ts`, `src/main.server.ts`, the [`ssr.entry`](configuration#ssr-entry) you name and, with `@angular/ssr`, the [`ssr.server`](configuration#ssr-server) file, `src/server.ts` by default: each if it exists. Under Vitest, none

The modules the analyzer starts from, relative to Vite's root, and the ones `polyfills` and `i18n` are imported into. It finds every other file by following imports. Under Vitest it starts from each spec instead, when Vitest asks for it.

Set it when a module that nothing else imports needs compiling, such as a second entry point. A server entry with another name is already in the default when you name it in `ssr: {entry: ...}`, and so is your `@angular/ssr` server. Setting `entries` replaces the default entirely, existence check included, so list `src/main.ts` and your server entry too:

```ts
ngp({entries: ['src/main.ts', 'src/server.ts', 'src/admin.ts']});
```

Files no entry reaches, directly or through imports, are invisible to the analyzer, and modules missing from `entries` don't get `polyfills` or the `i18n` prelude imported into them.

### `entryOnlyTsconfig`

- Type: `boolean`
- Default: `true`

Give the analyzer a generated tsconfig that extends yours and lists only `entries`, so an edit doesn't get slower as the project grows. The plugin writes it to `vite-plugin-ngp/tsconfig.entry.<hash>.json` in Vite's cache directory.

**`entryOnlyTsconfig: false`** makes the analyzer read every file your tsconfig selects. Use it if a file the analyzer should see isn't reachable from `entries`. Expect edits to get slower as the app grows: about 172 ms per edit at 5,000 components, against 1 ms. A `vite build` then also skips its [analysis ahead of the transforms](how-it-works#compiling-one-module).

The analyzer then gets a generated tsconfig too, `vite-plugin-ngp/tsconfig.full/tsconfig.full.<hash>.json`, which extends yours and restates `files`, `include` and `exclude` as TypeScript resolves them. So inherited lists mean what they mean to `tsc`: `include: ["../src/**/*"]` in `.wxt/tsconfig.json` is your project's `src/`, not a folder next to your project ([#177](https://github.com/push-based/vite-plugin-ngp/issues/177)). On `engine: 'native'` it restates the patterns, so a file you create later is found. On `engine: 'wasm'` it lists the files themselves, because the wasm engine ignores `exclude`; a new file there is seen once something imports it, or after a restart.

### `hmr`

- Type: `boolean`
- Default: `true`

Component HMR in the dev server, for external templates and for inline `template` and `styles` edits: the running component updates in place. Builds and Vitest ignore it. [Component HMR](how-it-works#component-hmr) says what updates in place and what reloads.

**`hmr: false`** makes every edit reload the page. Use it if an in-place update ever leaves a component in a broken state, and tell the maintainers at [PushBased](https://push-based.io/) what you edited, so the rule that let it through can be fixed.

### `i18n`

- Type: `I18nOptions`
- Default: off

Angular i18n: `i18n` attributes and `$localize`. `vite build` writes one folder per locale, translated at build time, and the dev server serves [`devLocale`](configuration#i18n-devlocale).

Set it when your app has translated text. Leave it out while the app has a single language: without it, a `$localize` message needs `@angular/localize/init` imported by the app, as with the CLI. It doesn't work with `@angular/ssr` yet, so not in an app from the `app-ssr` template: the build stops with "i18n with @angular/ssr is not supported yet". A server entry that exports `render(url, document)` does work with it ([Status](status#what-doesnt-work-yet)).

[Internationalization](i18n) walks through marking, extracting and serving.

#### `i18n.sourceLocale`

- Type: `string | {code: string; subPath?: string}`
- Default: `'en-US'`

The language your templates are written in. It's built into a folder of its own, like every other locale, untranslated.

#### `i18n.locales`

- Type: `Record<string, string | string[] | {translation: string | string[]; subPath?: string}>`
- Default: none

Each translated locale's code, and its translation file or files, relative to Vite's root. XLIFF 1.2 and 2.0, XMB/XTB, JSON and ARB are read, as with the Angular CLI. `subPath`, here and in `sourceLocale`, is the locale's output folder and URL segment, and defaults to its code:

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

#### `i18n.devLocale`

- Type: `string`
- Default: the source locale

The locale the dev server serves.

#### `i18n.missingTranslation`

- Type: `'error' | 'warning' | 'ignore'`
- Default: `'warning'`

What to do with a message a translation file lacks.

### `ssr`

- Type: `boolean | SsrOptions`
- Default: `false`

Server rendering. `ssr: true` is `ssr: {}`: every field below at its default. With `@angular/ssr` in your `package.json`, it renders the Angular CLI's way, with `server` as the Express server. Vitest ignores it. [Server rendering](server-rendering) has both ways to render, with and without `@angular/ssr`.

**`ssr: true`** renders every page on the server in the dev server, and makes `vite build` build two bundles below your `build.outDir` (`dist` by default): `<outDir>/client` for the browser and `<outDir>/server/main.server.js` for the server. With `@angular/ssr` in your `package.json`, the entry default-exports the bootstrap function, `vite build` also builds `<outDir>/server/server.js` from `src/server.ts` and prerenders, and the dev server hands requests to `server.ts`, as [Server rendering](server-rendering#with-angular-ssr) describes. Without it, the entry's default export must be `render(url, document)`.

#### `ssr.entry`

- Type: `string`
- Default: `src/main.server.ts`

The server entry, relative to Vite's root. It joins the default [`entries`](configuration#entries), so it gets `zone.js/node` and your other `polyfills` without being listed there. Name it when your server entry has another name: `ssr: {entry: 'src/entry.server.ts'}`.

#### `ssr.server`

- Type: `string`
- Default: `src/server.ts`, if it exists

With `@angular/ssr` only: the Node server, built into `<outDir>/server/server.js`. The dev server hands page requests to its `reqHandler` export. A path you name that doesn't exist stops the plugin; without the default file, `vite build` builds `main.server.js` alone, for a server you bring.

#### `ssr.allowedHosts`

- Type: `string[]`
- Default: `['localhost']`

With `@angular/ssr` only: the hosts the built server renders for, written into its manifest like angular.json's `security.allowedHosts`. Any other `Host` gets a 400. The dev server leaves the check to Vite's `server.allowedHosts`.

Set it to your production domains before you deploy; the list replaces the default. `NG_ALLOWED_HOSTS`, a comma-separated list, adds to it when the server starts.

### `typeCheck`

- Type: `boolean`
- Default: `true`, except under Vitest

Type-check templates and TypeScript with TypeScript 7, in a separate process. The dev server reports errors in the terminal and the overlay after each edit, without holding up transforms or HMR, and `vite build` fails on them. See [Type-checking](type-checking).

**`typeCheck: false`** skips the check in the dev server and in builds. Use it if you already run `tsc` or `ng build` in CI and the dev-server check is too slow on your app, or if your `cacheDir` is outside the project. Builds then succeed with type errors in them. In the other direction, `typeCheck: true` in a config Vitest shares runs the check under Vitest too ([One config or two](configuration#one-config-or-two)).

### `typeChecker`

- Type: `'tsgo' | 'tsrs'`
- Default: `'tsgo'`

Which TypeScript 7 runs the check: `tsgo`, Microsoft's Go port, which the plugin installs, or `tsrs`, Oxc's Rust port, which you install yourself.

**`typeChecker: 'tsrs'`** runs the same check with tsrs, a Rust port of TypeScript 7, after `npm install -D tsrs`. On a 5,000-component app it reported a planted error in 1.02 s against `tsgo`'s 1.36 s; on a small app there's nothing to gain. Take 7.1.0 or newer. See [Checking with tsrs](type-checking#checking-with-tsrs).

### `fileReplacements`

- Type: `{replace: string; with: string}[]`
- Default: `[]`

angular.json's `fileReplacements`, relative to Vite's root. Every import of `replace` gets the content of `with`, in Vite and in ngp's analyzer, in dev and in builds. A `with` file that doesn't exist stops the plugin with the Angular CLI's message.

It's for environment files. The plugin doesn't read Vite's `mode`, so pick the list by it yourself, the way angular.json picks it by configuration:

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

On Windows, a template's `.html` file can't be replaced: ngp's analyzer reads it from the disk, and the plugin warns about such an entry. `ng build` takes scripts and JSON files only, so an `angular.json` has none. Keep the template in a script, and replace that.

### `budgets`

- Type: `Budget[]`
- Default: `[]`

angular.json's `budgets`: size limits checked after `vite build`, with the CLI's types and messages. An error budget fails the build. It takes angular.json's array as it is. These are the ones `ng new` generates:

```ts
ngp({
  budgets: [
    {type: 'initial', maximumWarning: '500kB', maximumError: '1MB'},
    {type: 'anyComponentStyle', maximumWarning: '4kB', maximumError: '8kB'},
  ],
});
```

Each entry is one of angular.json's budgets, with the same fields:

| Field | What it does |
|---|---|
| `type` | What's measured. `initial`: what `index.html` loads before your app runs. `all`: every `.js` and `.css` file together. `allScript`: every `.js` file together. `any`: each file on its own. `anyScript`: each `.js` file on its own. `anyComponentStyle`: each component stylesheet. `bundle`: the chunk named `name` |
| `name` | For `bundle`: the chunk's Rolldown name. Lazy chunks are named after their file; the chunk that holds `src/main.ts` also answers to `main` |
| `maximumWarning`, `maximumError` | Warn, or fail the build, above this size |
| `minimumWarning`, `minimumError` | Warn, or fail the build, below this size |
| `baseline` | A size every other one is counted from: maximums are added to it, minimums subtracted. `{baseline: '500kB', maximumError: '50kB'}` fails above 550 kB |
| `warning`, `error` | With `baseline`: warn, or fail, when the size is this far from the baseline in either direction |

A size is a number with `b`, `kb`, `mb` or `gb`, in any case, in powers of 1,000 as the CLI counts them: `'500kB'`, `'1MB'`. A plain number is bytes, and `'10%'` is a share of `baseline`. Only the browser build is measured, after `vite build`. `styleUrl` files are measured as `ng build` measures them, minified. Inline `styles` are measured as written, so they come out larger. [Budgets](migrating-from-ng-build#budgets) says where the sizes differ from `ng build`'s.

### `assets`

- Type: `AssetPattern[]`
- Default: `[]`

angular.json's `assets`, in its object form: files copied into the build as they are, and served by the dev server from where they are. Use it for what Vite's `public/` folder can't do: files that live next to your sources or in `node_modules`, files that go to a subfolder of the output, and folders you copy only part of.

```ts
ngp({
  assets: [
    {glob: '**/*', input: 'src/assets', output: 'assets'},
    {glob: 'favicon.ico', input: 'src'},
    {glob: '**/*', input: 'node_modules/some-icons/svg', output: 'icons', ignore: ['**/*.md']},
  ],
});
```

A file `<input>/<path>` that `glob` matches is built to `<outDir>/<output>/<path>` and served at `<base><output>/<path>`. The first entry above puts `src/assets/img/logo.svg` at `assets/img/logo.svg`.

| Field | What it does |
|---|---|
| `glob` | The files to copy, as a glob relative to `input`: `**`, `*`, `?`, `[abc]`, `[^abc]` and `{a,b}`. Dot files match |
| `input` | The folder the glob starts in, relative to Vite's root, or absolute. It may be outside the root |
| `output` | The folder the files go to, relative to the build's output folder. Left out, it's the output's root. A `/` at either end changes nothing |
| `ignore` | Globs, relative to `input`, of files to leave out. An entry that names a folder leaves out everything below it |

An entry copies over from angular.json once two things are checked:

- **`input` starts at Vite's root, not at the workspace root.** With `root: 'apps/shop'`, angular.json's `apps/shop/src/assets` is `src/assets`. A path left as it was names a folder that isn't there, and the plugin warns that it copied nothing from it.
- **A string becomes an object.** angular.json also takes a path as a string and works out the output folder from the project's source root, which the plugin doesn't know. So a string is an error that says how to write the entry. With a source root of `src`, `"src/favicon.ico"` is `{glob: 'favicon.ico', input: 'src'}`, and `"src/assets"` is `{glob: '**/*', input: 'src/assets', output: 'assets'}`.

What gets copied follows `@angular/build` 22.3.2, checked by giving its own asset resolver and the plugin's the same folder and seven lists of patterns:

- Dot files and dot folders match, so `.well-known/` and `.htaccess` are copied.
- `.gitkeep`, `.DS_Store` and `Thumbs.db` never are.
- Only files are copied. An empty folder isn't made.
- A symlink below `input` is neither followed nor copied. `input` itself can be one, as a package's folder is under pnpm. `followSymlinks` isn't supported, and setting it to `true` is an error.
- An `input` that isn't a folder copies nothing. The CLI says nothing about it. The plugin warns, because a path left relative to the workspace is the mistake a migration makes.

Where the plugin had to choose, because the CLI's answer depends on which file it happens to write last:

- **Two entries that copy to the same path:** the later entry's file.
- **A path the build writes itself**, such as `index.html` or a chunk: the build's file, and a warning naming the one that wasn't copied. The dev server has no list of what a build would write, so there the copied file is served.
- **A file in `public/` at the same path:** the copied one, in the build and in the dev server.

In `vite build` the files go to the browser build only, also with [`ssr`](configuration#ssr). With [`i18n`](configuration#i18n) every locale's folder gets its own copy, as with `ng build --localize`, and a copied `.html` file is left as it is. A copied `.js` or `.css` file counts toward no [budget](configuration#budgets), as in the CLI. Each copied file is a line in Vite's build log. A [library build](libraries) copies none of them: with [`library`](configuration#library) the package's assets are the ones `ng-package.json` lists.

In the dev server the files aren't copied: a middleware ahead of Vite's own answers `GET` and `HEAD` requests with the file on disk, looked up on each request, so a file you add is served without a restart. It sets `Content-Type` for 30 common extensions and `application/octet-stream` for the rest, sends `Cache-Control: no-cache` and your `server.headers`, and answers a single byte range, which a `<video>` asks for. A copied script or stylesheet is served as written, not transformed as a module of your app. A request with `?import`, which is how Vite marks an import from your code, is left to Vite.

Three limits:

- **`vite build --watch` doesn't watch the files.** An edit to one didn't start a rebuild when we tried it. The next rebuild, started by an edit to a source file, copied the edited file.
- **Extglobs and negation aren't read.** A `glob` such as `!(*.md)` or `*.+(png|jpg)` is an error. Use `{png,jpg}` and `ignore`.
- **Not tried on Windows.** The option's tests run on Linux in CI and ran on macOS when it was written. CI's Windows job doesn't run them.

Under Vitest the option does nothing, since specs load no page.

### `serviceWorker`

- Type: `string | false`
- Default: off

angular.json's `serviceWorker`: the path to `ngsw-config.json`, relative to Vite's root. `vite build` then writes `ngsw.json`, the manifest `@angular/service-worker` reads, into the browser build, and copies `ngsw-worker.js` and `safety-worker.js` next to it. The safety worker is copied a second time as `worker-basic.min.js`, as the CLI does. `false` turns it off, as in angular.json.

```ts
ngp({
  serviceWorker: 'ngsw-config.json',
});
```

The app registers the worker itself, as it does under `ng build`: `provideServiceWorker('ngsw-worker.js', {enabled: !isDevMode()})` from `ng add @angular/pwa`. Install `@angular/service-worker` at the same version as `@angular/core`. The plugin loads the manifest generator that package ships, the one the CLI calls, so the manifest's format is Angular's.

**Change two globs in `ngsw-config.json`.** Vite puts the scripts and styles it builds in `assets/`, and the CLI puts them at the root. The config `ng add @angular/pwa` writes lists `/*.js` and `/*.css`, which match nothing in Vite's output, so the worker would prefetch the page and the favicon but no script. Make them `/assets/*.js` and `/assets/*.css`, or `/**/*.js` and `/**/*.css`.

**With [`ssr`](configuration#ssr), list `/index.csr.html` in a prefetched group,** as the config `ng add @angular/pwa` writes does. The worker answers navigations with that page, and it caches only what a group lists: with `/index.html` alone, a navigation has no page to fall back on when the app is offline.

What goes in the manifest follows `@angular/build` 22.4.0-next.1:

- **Every file in the browser build that a glob matches,** hashed with SHA-1. That includes the files [`assets`](configuration#assets) copies and, with [`ssr`](configuration#ssr), the pages prerendering writes. The worker's own files and `ngsw.json` aren't listed. A file left from an earlier build is, in a folder the build doesn't empty (`build.emptyOutDir: false`): the plugin lists what's on disk, where `ng build` lists what the build wrote.
- **The URLs start at Vite's `base`.** With `base: '/app/'` every URL starts with `/app/`. A relative `base` such as `./` gives `/`, since the manifest needs the path the app is served from. A full URL counts for its path: `https://example.org/app/` gives `/app/`. With a `base` on another origin, such as a CDN, the manifest names paths on the worker's own origin, where the files aren't. Nobody tried that.
- **`index` is the build's page,** whatever the config says, as in the CLI: `index.html`, or with `ssr` `index.csr.html`. That's a copy of the browser build's page from before prerendering, which can write the `/` route over `index.html`. The worker answers navigations with it.
- **With [`i18n`](configuration#i18n) each locale's folder gets its own manifest and worker,** with the locale's path in every URL, as `ng build --localize` writes them. A locale at the root of the output (`subPath: ''`) lists its own files, not the other locales' folders. The build stops when one of those folders is also the build's `assetsDir`, where two locales' files would mix.

The manifest is written once the browser build is on disk, and with `ssr` again once prerendering is done. Each rebuild of `vite build --watch` writes it again, and an edit to `ngsw-config.json` starts one. The dev server writes none, and the option does nothing under Vitest or in a [library build](configuration#library).

What was checked: the repo's tests build an app with each of the four cases above and compare every hash in the manifest with the file on disk. For the build under `base: '/app/'` they also compare each with what `vite preview` sends. They rebuild in watch mode, after an edit to a source file and after one to `ngsw-config.json`. In Chromium, the worker from one of those builds installed, reported `Driver state: NORMAL`, and the app loaded with the server stopped.

Two differences from `ng build` and two limits:

- **The page keeps its `modulepreload` links.** With a service worker, `ng build` stops adding them by default. Vite adds them whatever this option says: set Vite's `build.modulePreload: false` to match. Nobody measured which loads faster with a worker.
- **`ngsw.json`'s `timestamp` changes on every build**, as it does under the CLI, so two builds of the same code don't give the same file.
- **The build's page has to be `index.html`.** The worker answers navigations with it, so a build that writes no `index.html` stops with an error, even when an earlier build left one in the folder.
- **Not tried on Windows.** The tests run on Linux in CI and ran on macOS when the option was written. CI's Windows job doesn't run them.

### `polyfills`

- Type: `string[]`
- Default: `[]`

angular.json's `polyfills`: packages or files imported before your app, at the top of each module in [`entries`](configuration#entries). `zone.js` also makes the plugin rewrite `async`/`await` so zone.js can track it.

It's only needed for apps that still run on zone.js, and for polyfill packages:

```ts
ngp({polyfills: ['zone.js']});
```

On the server, `zone.js` becomes `zone.js/node`. A zoneless app, which is what `ng new` creates since Angular 21, leaves this empty. See [Polyfills and zone.js](migrating-from-ng-build#polyfills-and-zone-js).

Under Vitest there's no entry module, so the plugin imports them from a setup file of its own, ahead of yours, and with `zone.js` it runs every test in zone.js's ProxyZone so `fakeAsync` works. Set the option in the config Vitest reads ([One config or two](configuration#one-config-or-two)). See [Zone.js and fakeAsync](testing#zone-js-and-fakeasync), and [`test.polyfills`](configuration#test-polyfills) to turn it off.

### `inlineStyleLanguage`

- Type: `'css' | 'scss' | 'sass' | 'less'`
- Default: `'css'`

angular.json's `inlineStyleLanguage`: the language your components' inline `styles` are written in. With `'css'` Vite processes them as CSS, which [`processInlineCss`](configuration#processinlinecss) can turn off. With a preprocessor's language, Vite compiles each one before ngp scopes it, under your `css` options, in the dev server, in builds and under Vitest.

**`inlineStyleLanguage: 'scss'`** is what an app made with `ng new --style=scss` has in angular.json. Install the preprocessor, as for `styleUrl` files (`npm install -D sass-embedded`, [or `sass`](styles#which-sass)), and set:

```ts
ngp({inlineStyleLanguage: 'scss'});
```

Sass in `styles` then works, a relative `@use` included, and edits still update the component in place. It costs about a millisecond per inline style, which plain CSS doesn't pay. `<style>` elements in templates stay plain CSS. See [Inline styles](styles#inline-styles).

### `processInlineCss`

- Type: `boolean`
- Default: `true`

Whether plain-CSS inline `styles` go through Vite before ngp scopes them. By default they do, in the dev server and in builds, because that's what `ng serve` and `ng build` do with them. Vite inlines an `@import` of a file, found from the component's folder, and runs your PostCSS config, or Lightning CSS if that's your `css.transformer`.

Without a PostCSS config you won't notice it: a style with no `@import` and no `url()` comes back from Vite untouched, at no cost we could measure.

**`processInlineCss: false`** ships every plain-CSS inline style as you wrote it. Your PostCSS config never sees one, and an `@import` in one is left for the browser:

```ts
ngp({processInlineCss: false});
```

Reach for it when a PostCSS plugin does something to inline styles that you don't want, or costs more time on them than it's worth to you.

With a preprocessor's [`inlineStyleLanguage`](configuration#inlinestylelanguage), inline styles always go through PostCSS and this option changes nothing. See [Plain CSS through Vite](styles#plain-css-through-vite).

### `cache`

- Type: `boolean | {dir?: string}`
- Default: `true`

Keep compiled output between runs. `vite build` and Vitest then skip ngp's code generation, the linker and the build optimizer for every module whose inputs are unchanged, and a restarted dev server skips ngp's code generation and its analysis for the pages it has served before, and answers with [the page's stylesheets as they were](styles#page-stylesheets). A repeated `vite build` also skips the analysis of every module [that nothing changed for](how-it-works#a-repeated-build-compiles-only-what-changed), and doesn't read an unchanged translation file or rewrite an unchanged chunk for zone.js again. `true` keeps it in `vite-plugin-ngp/cache` under Vite's `cacheDir`, and [`{dir}`](configuration#cache-dir) in a directory you name. See [Reusing output between builds](how-it-works#reusing-output-between-builds).

**`cache: false`** compiles every module on every build, test run and dev-server start, as the plugin did before 9 November 2026. Use it to rule the cache out when an output looks stale, and open an issue if that fixes it: a stale hit means the key is missing an input, which is a bug. Deleting `node_modules/.vite/vite-plugin-ngp/cache` has the same effect once. In CI, the cache only helps if its directory is restored between runs, with the project at the same path: every key holds its module's absolute path.

#### `cache.dir`

- Type: `string`
- Default: `vite-plugin-ngp/cache` in Vite's `cacheDir`, a different one for every Vitest project

The output cache's directory, absolute or relative to Vite's root. It's for a workspace with many Vitest projects. Vitest gives every project its own `cacheDir`, so by default each project links every Angular library for itself. With one directory for all of them, a library is linked once and the other projects read it. Build the path from the workspace root, because a relative one resolves from each project's own root and gives each its own directory again:

```ts
ngp({cache: {dir: path.join(workspaceRoot, 'node_modules/.cache/vite-plugin-ngp')}})
```

Give the cache a folder of its own. The plugin refuses a `dir` that is Vite's root or a folder the root is in, such as the workspace root itself, because the entries would land among your sources.

On its own this shares library code only. Your own compiled modules stay per project, because ngp writes paths from the folder of each project's tsconfig into them. [`workspaceRoot`](configuration#workspaceroot) is what lets projects share those too. And the linking alone saves less than it sounds: about a tenth of a second for a project Vitest has never run, in the one case measured. [Sharing one directory between projects](how-it-works#sharing-one-directory-between-projects) has the numbers and what the option leaves on the table.

### `workspaceRoot`

- Type: `string`
- Default: the folder of your tsconfig

The root of the workspace this project is one of, absolute or relative to Vite's root. It's for the same workspace as [`cache.dir`](configuration#cache-dir), and goes next to it. By default ngp writes a class's file into its debug info, and a component's file into its HMR id, as a path from the folder that holds the project's tsconfig. A library file that two projects import then compiles to different code in each, so each compiles it for itself. With `workspaceRoot` those paths start at the workspace root, in every project:

```ts
ngp({
  workspaceRoot,
  cache: {dir: path.join(workspaceRoot, 'node_modules/.cache/vite-plugin-ngp')},
})
```

Two projects then share a compiled module when their compiler options are the same, apart from where each tsconfig sits and where `tsc` would write. Template checks count as options: a project with `strictTemplates` and one without don't share, because an entry holds the module's diagnostics too. Set it in every project of the workspace or in none, since it changes the paths in the code. It has no effect on a project that stands alone, beyond those paths. See [Sharing one directory between projects](how-it-works#sharing-one-directory-between-projects).

### `library`

- Type: `boolean | LibraryOptions`
- Default: `false`

Makes `vite build` build an Angular library, not an app: partially compiled code in `fesm2022/`, declarations in `types/` and a `package.json`, laid out as ng-packagr lays them out, from the library's `ng-package.json`. `true` reads the library from Vite's root. `LibraryOptions` has one field, `project`: the library's folder, absolute or relative to Vite's root, for a config that sits somewhere else.

```ts
ngp({library: {project: 'libs/widgets'}})
```

It changes `vite build` only. In the dev server and under Vitest it does nothing. A library build needs `rolldown-plugin-dts` installed, and reads `tsconfig.lib.prod.json`, `tsconfig.lib.json` or `tsconfig.json` when [`tsconfig`](configuration#tsconfig) isn't set. Of the other options it reads `toolchain`, `engine`, `typeCheck`, `typeChecker`, `inlineStyleLanguage`, `processInlineCss` and `workspaceRoot`. The rest do nothing in it: `entries`, `entryOnlyTsconfig`, `hmr`, `i18n`, `ssr`, `fileReplacements`, `budgets`, `polyfills` and `cache`.

It's new, on `next` only, and was checked on two small libraries. [Building a library](libraries) has the setup, what's written and what wasn't tried.

### `test`

- Type: `TestOptions`
- Default: `polyfills` on, every other switch off

Switches for specs written for TestBed under JIT, for workspaces with many Vitest projects, and for suites that load zone.js themselves. Every switch applies under Vitest only, so the option can sit in a Vite config your builds share. With the defaults, specs compile exactly like the app.

#### `test.jitCompat`

- Type: `boolean`
- Default: off

Specs see what JIT TestBed saw. Libraries are linked for JIT and `ngJitMode` is `true`, so NgModules keep their scopes and `TestBed.overrideComponent`, `overrideModule` and `overrideTemplate` work on components that import one. `@defer` dependencies stay static imports, so class metadata is set without `compileComponents()`, and ng-mocks' `MockComponent()` works with such components. See [Specs written for JIT](testing#specs-written-for-jit).

#### `test.runtimeScopes`

- Type: `boolean`
- Default: off

Drop the template scope errors TestBed resolves at runtime: NG8001 to NG8004 (unknown element, property, reference and pipe) in non-standalone components and in components a spec file declares, and NG8008 (missing required input) in components a spec file declares. They're real errors elsewhere, so leave it off unless specs need it.

#### `test.extendedDiagnostics`

- Type: `'warning'`
- Default: unset: each diagnostic keeps the category your tsconfig gives it

Report Angular's extended diagnostics (NG81xx, NG8011 and NG8021) as warnings in specs, whatever category your tsconfig gives them. A check the tsconfig suppresses stays suppressed. Builds and the dev server still report them as configured. Any other value stops the plugin.

#### `test.externalLibraries`

- Type: `boolean`
- Default: off

Leave Angular's libraries to Node and link each as it loads, from the output cache, so Vitest doesn't transform them once per project. Browser mode ignores it.

It's the third option for a workspace with many Vitest projects, after [`cache.dir`](configuration#cache-dir) and [`workspaceRoot`](configuration#workspaceroot), and the one that saves the most. Vitest transforms every inlined Angular library once per project, after the plugin, so no cache of the plugin's can serve it. With this switch the libraries stay with Node and are linked as they load, from the output cache. On the plugin's fixture a project Vitest has never run then takes 0.34–0.39 s, against 1.05–1.13 s. `vi.mock` then reaches a library only where your own code imports it, and the pool has to be `forks` or `threads`: [Libraries left to Node](testing#libraries-left-to-node) has both, and the numbers.

#### `test.polyfills`

- Type: `boolean`
- Default: `true`

Whether specs get the app's [`polyfills`](configuration#polyfills). By default the plugin imports them ahead of your setup files, and with `zone.js` among them it loads `zone.js/testing`, runs every test in zone.js's ProxyZone, and hands specs that import from `vitest` the wrapped test functions.

`false` is for a suite whose own setup file loads zone.js in an order it depends on, with flags set first or a `jest` global defined before `zone.js/testing`. The plugin then imports nothing and wraps nothing. `polyfills: ['zone.js']` still tells it the app runs on zone.js, so it rewrites `async` functions:

```ts
ngp({polyfills: ['zone.js'], test: {polyfills: false}});
```

`setupTestBed()` works either way. See [Zone.js and fakeAsync](testing#zone-js-and-fakeasync).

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

- **Ignored under Vitest:** `ssr`, `hmr`, `budgets`, `assets` and `library`. Keep them in the shared file.
- **Ignored outside Vitest:** `test`. It can sit in the shared file too.
- **Applied to both:** `fileReplacements`, `inlineStyleLanguage`, `processInlineCss`, `engine`, `toolchain`, `cache` and `workspaceRoot`, which is what you want.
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
  type AssetPattern,
  type LibraryOptions,
  type ExtractOptions,
} from '@push-based/vite-plugin-ngp';
```

| Export | What it is |
|---|---|
| `ngp(options?)` | The plugin. It returns an array of Vite plugins, which goes in `plugins` as it is |
| `NgpPluginOptions` | The options object. Type a config you share between files or projects with it |
| `SsrOptions`, `I18nOptions`, `TestOptions`, `Budget`, `AssetPattern`, `LibraryOptions` | The types of [`ssr`](configuration#ssr), [`i18n`](configuration#i18n), [`test`](configuration#test), each of [`budgets`](configuration#budgets), each of [`assets`](configuration#assets), and [`library`](configuration#library) |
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
| `NG_ALLOWED_HOSTS` | The server `@angular/ssr` builds, when it starts | A comma-separated list of hosts, added to [`ssr.allowedHosts`](configuration#ssr-allowedhosts) |
| `VITEST` | The plugin | Vitest sets it in its own process and every worker, and the plugin takes it to mean it runs under Vitest: no HMR, no `ssr`, the `test` switches on, and the [different defaults](configuration#one-config-or-two). Don't set it yourself |

`NGP_I18N_EXTRACT` is the plugin's own: `extractMessages` sets it while it builds, so the build keeps every message untranslated. Don't set it either.

## Vite settings the plugin reads

The plugin takes these from your Vite config. None of them needs a value for the plugin's sake.

| Setting | What the plugin does with it |
|---|---|
| `root` | Resolves every relative path in its options from it, and looks for your tsconfig there |
| `cacheDir` | Keeps four things below `vite-plugin-ngp/` in it: the output cache, the tsconfig the analyzer reads, what the dev server read of your app's imports, and the type-check's tsconfig and build info. TypeScript resolves the check's `types` entries, such as `vite/client`, from there, so a `cacheDir` outside your project breaks the check for an app that lists `types` |
| `command` | `serve` gets HMR and stylesheets as `<link>`s. `build` gets the output cache, the budgets and the inlined styles. Vitest counts as `serve`, with the cache on, and HMR and `<link>`s off |
| `experimental.bundledDev` | The dev server bundles the app, and templates and styles still update in place. See [Vite's bundled dev mode](how-it-works#bundled-dev-mode) for what you gain and what it costs |
| `build.sourcemap` | When no environment of a `vite build` sets it, or `sourcemap` on a Rolldown output, the plugin generates no source map for the modules it compiles and optimizes. The output cache keeps the two kinds of build apart, so turning it on compiles each module once more |
| `build.outDir` | With `ssr`, the parent of `client/` and `server/`. With `i18n`, the parent of one folder per locale, below each of those |
| `environments.client.build.outDir`, `environments.ssr.build.outDir` | Win over the folders the plugin picks, when you set them |
| `base` | With `@angular/ssr`, the app's base href in the server's manifest. With `i18n`, the plugin sets it to `'./'` for `vite build` and `vite preview`. With `assets`, the start of every copied file's URL in the dev server |
| `server.headers` | With `assets`, sent with every copied file the dev server answers with, as Vite sends them with its own files |
| `server.hmr` | `false`, or `{overlay: false}`, keeps type errors out of the browser's overlay: the plugin leaves its overlay script out of `index.html` |
| `server.allowedHosts` | With `@angular/ssr`, the dev server's `Host` check. `ssr.allowedHosts` only goes into the build |

The plugin doesn't read `mode`. Pick options by it yourself, as [`fileReplacements`](configuration#filereplacements) does.

## When the plugin stops

When an option can't work, the plugin stops Vite as it starts, or as the build starts, with a message that names what to fix and links its entry on [Troubleshooting](troubleshooting#when-vite-starts), which also covers the warnings and errors you meet later.

## What the plugin sets for you

You don't configure these, but they explain what you see when you debug:

- `define`: `ngJitMode`, `ngDevMode`, `ngServerMode`, `ngHmrMode` and `ngI18nClosureMode`, as [How it works](how-it-works) lists.
- `optimizeDeps.rolldownOptions.plugins`: Angular's linker, for the browser's dependency pre-bundling. In the dev server also a plugin that [answers Vite's scan for the packages to bundle](how-it-works#finding-the-packages-to-bundle-ahead).
- With `ssr`, in the dev server: `optimizeDeps` for the `ssr` environment, with discovery on, so the server's Angular libraries are pre-bundled and linked once into `node_modules/.vite/deps_ssr`. Its Rolldown plugins keep everything that isn't an Angular library out of the bundle, bake the server's `define` values in, and delete the bundle's source maps. With `@angular/ssr`, `optimizeDeps.entries` is your server entry and `optimizeDeps.include` lists `@angular/ssr` and `@angular/ssr/node`. See [Server rendering](server-rendering#what-the-plugin-does).
- With `ssr`, in the dev server: `environments.ssr.dev.preTransformRequests: true`, unless you set it, so the modules the server loads next are transformed ahead. The plugin also wraps that environment's `fetchModule`, so the server never gets a module from before an edit. See [The first page](server-rendering#the-first-page).
- In the dev server, every other server environment, such as the Worker environment `@cloudflare/vite-plugin` adds: Angular's linker in that environment's `optimizeDeps.rolldownOptions.plugins`, next to the plugins its owner sets. The rest of its optimizer stays as its owner configured it.
- `build.rolldownOptions.treeshake.manualPureFunctions`: `forwardRef`, so unused `forwardRef(...)` calls can be dropped, as `ng build` does. The rest of the build optimizer is a transform and needs no configuration.
- `resolve.noExternal` in server environments: every `@angular/*` package, plus every package in your `dependencies` or `peerDependencies` that depends on `@angular/core`, so Angular libraries get bundled and linked instead of loaded unlinked by Node. An Angular library under `devDependencies` stays external; add it to `resolve.noExternal` yourself. With `@angular/ssr`, also everything `@angular/ssr` depends on: beasties and its dependencies.
- A dev-server middleware that answers `/@ng/component` requests with component updates, and a small client module, `/@ng/pending-updates`, that asks for the updates a loading page missed.
- In `vite build`, on the native engine and with four cores or more: worker threads, up to half your cores and at most eight, that compile the program your `entries` import before Vite asks for its modules, and a `buildApp` hook that has the browser and the server build share the result. See [A production build compiles on several threads](how-it-works#a-production-build-compiles-on-several-threads).
- With `entryOnlyTsconfig`: the generated tsconfig the analyzer reads, `vite-plugin-ngp/tsconfig.entry.<hash>.json` in Vite's cache directory. It extends yours and lists only `entries`.
- With `entryOnlyTsconfig: false`: `vite-plugin-ngp/tsconfig.full/tsconfig.full.<hash>.json` instead. It extends yours and restates its `files`, `include` and `exclude` as TypeScript resolves them.
- In the dev server, `vite-plugin-ngp/tsconfig.<entry or full>.<hash>.program`: which files import what, and when each last changed, so the next start doesn't read them all again. Deleting it costs you one slower start. See [Analyzing only what the page asks for](how-it-works#analyzing-only-what-the-page-asks-for).
- With `typeCheck`: a folder in Vite's cache directory, holding the type-check blocks, the check's tsconfig and its incremental build info. It's `vite-plugin-ngp/type-check` for a build and `type-check-dev` beside it for the dev server. Two builds at once each get their own, the second with `-2` at the end of its name. In the dev server, a script tag in `index.html` loads `/@ngp/type-check-client.js`, under `base` and from `server.origin` when you set it, which shows type errors in Vite's overlay. It's left out when `server.hmr.overlay` is `false`.
- With Vite's `experimental.bundledDev`, in the dev server: `environments.client.build.rolldownOptions.experimental.devMode.hotUpdate: true`, unless you set it. Rolldown then asks the plugin what an edit changes. Your other plugins' `hotUpdate` hooks, which expect Vite's call and not Rolldown's, aren't called, as without the setting. Also a middleware that answers component stylesheets, the type-check overlay's script inside the bundle instead of in a script tag, and Vite's watcher on `root`. See [Vite's bundled dev mode](how-it-works#bundled-dev-mode).
- A resolver for component stylesheet names in the dev server, like `card.ngp-de07cd19.css`, and a transform that scopes component stylesheets after Vite's CSS plugin has compiled them. See [Component styles](styles).
- It reads `server.origin`: when you set it, a page on another origin loads component stylesheets and the type-check overlay's script from that origin plus `base`, not from its own. See [Pages on another origin](how-it-works#pages-on-another-origin).
- With `ssr`: `builder: {}`, `environments` with `client` first, so the browser bundle is built before the server's, `build.copyPublicDir: false` for the `ssr` environment unless you set it there, `build.outDir` for the `client` environment as `<outDir>/client` and for the `ssr` environment as `<outDir>/server`, unless you set an environment's own `build.outDir`, and a middleware that renders page requests through your server entry. With `@angular/ssr`, the `ssr` environment's input is two generated modules, `main.server` and `server`, that set `@angular/ssr`'s manifests before your code runs, and a `writeBundle` hook writes the manifests and prerenders. Either way, the document the server renders into gets the script [event replay](server-rendering#event-replay) needs, and with a `render` entry `vite build` writes that document as `<outDir>/server/index.server.html`.
- Under Vitest, where `ssr`, `hmr` and the dev-server middleware don't apply:
  - `define`: `ngJitMode` (`true` with `test.jitCompat`, else `false`) and `ngHmrMode: false`, and `ngServerMode` by environment, as [What the plugin does under Vitest](testing#what-the-plugin-does-under-vitest) describes. Vitest's `node` environment is a server environment, so it also gets `resolve.noExternal` as above, unless `test.externalLibraries` is on.
  - `test.server.deps.inline` with every Angular library, from `devDependencies` and `peerDependencies` too, so they get linked.
  - `test.pool: 'vmThreads'` when `test.environment` is `jsdom`, unless your config sets `test.pool` or `isolate: false`, runs in browser mode or turns on `test.externalLibraries`. See [The pool specs run in](testing#the-pool-specs-run-in).
  - With `test.externalLibraries`, no inline list. Instead a setup file, `vite-plugin-ngp/link-libraries.mjs` in Vite's cache directory, goes first in each project's `setupFiles` and links libraries as Node loads them. Browser mode skips it. See [Libraries left to Node](testing#libraries-left-to-node).
  - Angular's linker in `optimizeDeps.rolldownOptions.plugins`, for browser mode's pre-bundling. With `test.jitCompat` it links for JIT, and `optimizeDeps.rolldownOptions.transform.define` sets `ngJitMode: 'true'` so a pre-bundle linked one way isn't reused for the other.
  - A cache key generator that keeps your app's modules out of Vitest's module cache, and a watcher that sends edits to the analyzer, since Vitest turns Vite's HMR off. See [Testing with Vitest](testing).
  - A setup file, `vite-plugin-ngp/vitest-setup-<hash>.mjs` in each project's cache directory, ahead of yours in `setupFiles` and behind `link-libraries.mjs`. It leaves Vitest's `beforeEach` and `afterEach` for [`setupTestBed()`](testing#setup-node-on-the-server-platform), imports the `polyfills`, and for a zone.js app wraps Vitest's test functions. [`test.polyfills: false`](configuration#test-polyfills) leaves only the first.
  - `test.server.deps.inline` with that file and the package's `testing` entries, so they load the same Angular your specs do, and a `resolveId` that resolves what they import, Angular and zone.js, from your project.
  - `optimizeDeps.include` with the package names in `polyfills`, and `zone.js/testing` for a zone.js app, for browser mode's pre-bundling.
  - For a zone.js app, a `resolveId` that sends `vitest` and `vite-plus/test`, imported from your own files, to a module that exports the wrapped `it`, `test` and hooks. See [Zone.js and fakeAsync](testing#zone-js-and-fakeasync).
- With `fileReplacements`: a `load` hook that returns the replacement's content for the replaced file, and watches the replacement.
- With `polyfills`: one import per polyfill at the top of each module in `entries`, and under Vitest the setup file above. With `zone.js`, a `transform` in the dev server and a `renderChunk` in builds that rewrite `async` functions with esbuild. A build keeps the rewritten chunks in the [output cache](configuration#cache) for the next one.
- With `library`, in `vite build` only: `tsconfig`, the library's own; `build.lib` with one entry per entry point of the library, ES modules only, named `fesm2022/<name>.mjs`; `build.outDir` from `ng-package.json`'s `dest` and `build.emptyOutDir` from its `deleteDestPath`, unless you set them; `build.cssTarget`, [the browsers component styles are minified for](libraries#styles), unless you set it; `build.minify: false`, `build.target: 'es2022'`, `build.sourcemap: true` and `build.copyPublicDir: false`; and in `build.rolldownOptions`, every import that isn't a path as `external`, and `treeshake: false`. The plugins listed above for an app's build are left out of it. See [Building a library](libraries#how-it-works).
- In the dev server, unless `cache` is `false`: a middleware ahead of Vite's own that answers with [the page's stylesheets of the last start](styles#page-stylesheets), and a `load` hook that has Vite compile them once the page is there. Neither does anything under Vitest, in Vite's bundled dev mode, or with Vite's `server.hmr: false`.
- With `budgets`: on the browser build, a `transform` that measures each component stylesheet after `vite:css`, and a `generateBundle` hook that checks the sizes and logs the CLI's messages.
- With `assets`: a dev-server middleware, ahead of Vite's own, that answers a request for a copied file's URL with the file on disk, and on the browser build a `generateBundle` hook with `order: 'post'` that emits each file into the bundle under its output path. Nothing under Vitest.
- With `i18n`: any `@angular/localize` entry in `polyfills` is dropped. In the dev server: `optimizeDeps.include` with `@angular/localize`, its `init` entry and the dev locale's data, for the `ssr` environment too when `ssr` is on, and an import added to the top of each entry module that sets up `$localize`. In `vite build` and `vite preview`: `base: './'` and `build.copyPublicDir: false`, because the plugin writes every file below `<outDir>/<locale>/` itself, including the public directory. `vite preview` gets a middleware that serves each locale's `index.html` and redirects `/` to a locale. See [Internationalization](i18n).

To watch the plugin work, set `DEBUG=vite-plugin-ngp`. It logs every module ngp compiles, and how long each took, to stderr. For each template update it also logs how long each step took, from the watcher's report to sending the update:

```text
vite-plugin-ngp hmr src/app/home.ts: watcher 23.8, read 0.2, analyze 0.5, owner 0.0, stat 0.1, class 0.1, emit 2.7, wait 0.1, class 0.4, transform 1.0, send 0.1 ms
```

`watcher` is the time from the template's write to the watcher's report, `stat` reads the write's time, and `wait` is how long the update was held for the rest of its save, up to 50 ms after the write. Most updates aren't held. `class` checks that the class on the page is the latest, before and after that. See [How it works](how-it-works#component-hmr).
