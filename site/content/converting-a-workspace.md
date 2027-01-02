---
title: Converting a workspace
description: A generator for Nx and the Angular CLI that moves build, dev-server and unit-test targets to Vite and Vitest with the plugin, and names what it left.
---

# Converting a workspace

Your app builds with `@angular/build:application`, is served by its dev server, and is tested through `@angular/build:unit-test`, or through the `@nx/angular` executors of the same names. None of them reads a `vite.config`, so the plugin can't compile for them. The `convert` generator reads what each of those targets says and writes the Vite and Vitest setup that says the same with the plugin: the config, the page or the setup file, the target or the script, and the packages. The old target is deleted. With `--keepLegacy` it stays under another name instead, so both run on the same sources while you compare.

This page is for you if you have such targets and want them on the plugin. [Build and dev-server targets](converting-a-workspace#build-and-dev-server-targets) come first, then [unit-test targets](converting-a-workspace#unit-test-targets). A target on webpack, Karma or Jest isn't converted, and a library's build converts only on a release of the plugin that can [build a library](https://push-based.github.io/vite-plugin-ngp/next/libraries/), which the 22.3 releases can't. Each half says what stays, and the report names it per project. To do the same by hand, or to see why a line is in a config the generator wrote, read [Migrating from ng build](migrating-from-ng-build), [Migrating inside an Nx workspace](nx) and [Testing with Vitest](testing).

## Run it

Install the plugin, then run the generator at the root of the workspace. It ships in the plugin's package, for both tools:

```bash
# Nx
npm install -D @push-based/vite-plugin-ngp
nx g @push-based/vite-plugin-ngp:convert --dry-run

# Angular CLI
npm install -D @push-based/vite-plugin-ngp
ng g @push-based/vite-plugin-ngp:convert --dry-run
```

`--dry-run` prints what would change and writes nothing. Run it without the flag when the report reads right. The generator then adds the packages the new config needs to `package.json` and runs your package manager's install.

| Option | What it does |
|---|---|
| `--project=<name>` | Converts one project, or several with a comma between the names. The name can also be the first argument: `nx g @push-based/vite-plugin-ngp:convert ui`. Without it, every project with a target to convert is converted |
| `--targets=<kinds>` | `test` converts the unit-test targets only, `build` the build targets and the dev-server targets that serve them. Without it, both |
| `--keepLegacy` | Keeps each old target beside the new one, as `build-legacy`, `serve-legacy` and `test-legacy`. Without it the old target is deleted, and your version control has what it said. `--keep-legacy` under the Angular CLI. See [Keeping the old targets](converting-a-workspace#keeping-the-old-targets) |
| `--skipInstall` | Writes `package.json` and leaves the install to you. `--skip-install` under the Angular CLI |
| `--dry-run` | Nx's and the Angular CLI's own flag: prints the changes and writes nothing |

The report says what it did, per project, and what it didn't:

```text
Converted 1 unit-test target to Vitest with vite-plugin-ngp:
  - app: Vitest runs its specs, and `test` is out of angular.json
Converted 1 build target to Vite with vite-plugin-ngp:
  - app: Vite builds and serves it, and `build` and `serve` are out of angular.json
To check:
  - app: src/index.html isn't read any more: Vite builds from the index.html in its folder, which has the stylesheets and the entry in it. Delete it once nothing else names it
Wrote vitest.config.mts, src/test-setup.ts, index.html, vite.config.mts, angular.json, package.json.
Added to package.json: @push-based/vite-plugin-ngp 22.4.0-next.2.4, vite ^8.3.0.
Run them with: npm test (`ng test` has no target left).
Build and serve with: npm run build, npm start.
What to check after a conversion: https://push-based.github.io/vite-plugin-ngp/converting-a-workspace/
```

`To check` lists what it converted with a difference you should know about. When something stayed, the report has one more part, `Left 2 as they are`, with the reason for each project it didn't touch. In `package.json` it changes only the lines it adds or replaces. `vitest` on version 4 moves to 5, which the plugin's setup needs, and so do the packages released with it, such as `@vitest/coverage-v8` and `@vitest/ui`. A package with versions of its own, `@vitest/eslint-plugin` for one, stays where it is.

## Build and dev-server targets

A project's build target converts when it runs the application builder (`@angular/build:application`, `@angular-devkit/build-angular:application` or `@nx/angular:application`) or `browser-esbuild`. The dev-server target that serves it converts with it. Both go into one `vite.config.mts` in the project's folder, which becomes Vite's root, and an app gets its `index.html` there too. For an app as `ng new` leaves it, on Sass, the config is:

```ts title="vite.config.mts"
import {ngp} from '@push-based/vite-plugin-ngp';
import {defineConfig} from 'vite';

// The build and dev server of app. Written by `ng g @push-based/vite-plugin-ngp:convert` from what
// the `build` and `serve` targets in angular.json said. A configuration there is a mode here:
// `vite build --mode <configuration>`.
export default defineConfig(({mode}) => ({
  build: {
    outDir: 'dist/app/browser',
    sourcemap: mode === 'development',
    minify: mode !== 'development',
    license: mode !== 'development',
  },
  server: {
    port: 4200,
  },
  plugins: [
    ngp({
      inlineStyleLanguage: 'scss',
      budgets: mode === 'development' ? [] : [{type: 'initial', maximumWarning: '500kB', maximumError: '1MB'}],
    }),
  ],
}));
```

### What the new config keeps

| The old target said | The new config says |
|---|---|
| `browser`, or `main` under `browser-esbuild` | The `<script type="module">` in `index.html`. Also the plugin's [`entries`](configuration#entries), when the file isn't `src/main.ts` |
| `index` | The page, copied to the project's folder: [The page Vite builds from](converting-a-workspace#the-page-vite-builds-from) |
| `styles` | `<link rel="stylesheet">` tags in that page, in the order listed. With a stylesheet outside the project's folder, one module script in the page imports them all instead: a file outside Vite's root has no URL to link to |
| `scripts` | Copied as they are, with the plugin's [`assets`](configuration#assets): to `scripts/` in the output, with a `<script src>` in the page for each, in the order listed and ahead of the entry. One with `inject: false` goes to the output's root under its own name, for the code that loads it. A path that isn't in the workspace is looked up in `node_modules` |
| `deployUrl` | `experimental.renderBuiltUrl`, which puts the URL in front of every file the build names |
| `tsConfig` | The plugin's [`tsconfig`](configuration#tsconfig). Left out when it's `tsconfig.app.json` in the project's folder, which the plugin finds itself |
| `polyfills`, `inlineStyleLanguage`, `fileReplacements`, `budgets` | The plugin's options of the same names, with paths from the project's folder |
| `assets` | The plugin's [`assets`](configuration#assets). A string becomes the glob the builder reads it as: `"src/assets"` is `{glob: '**/*', input: 'src/assets', output: 'assets'}`. One whole folder copied to the output's root, `public` first, is Vite's `publicDir` instead |
| `serviceWorker`, and browser-esbuild's `serviceWorker: true` with `ngswConfigPath` | The plugin's [`serviceWorker`](configuration#serviceworker), naming the same `ngsw-config.json`, from the project's folder. The application builder's `true` is `src/ngsw-config.json`. browser-esbuild's `true` without `ngswConfigPath` builds no worker, so the Vite config has none, and a line under `To check` says so. The file itself isn't changed: when it lists `/*.js` or `/*.css`, which match nothing in Vite's `assets/` folder, a line under `To check` says to make them `/assets/*.js` and `/assets/*.css` |
| `outputPath` | `build.outDir`: `<outputPath>/browser` for the application builder, and `dist/<project>/browser` when unset. For a project in a folder of its own also `build.emptyOutDir`, which Vite wants said for an output folder outside its root |
| `baseHref` | `base`, and `<base href="%BASE_URL%">` in the page |
| `sourceMap`, `optimization`, `extractLicenses`, `deleteOutputPath` | `build.sourcemap`, `build.minify` and `build.cssMinify`, `build.license`, `build.emptyOutDir`. The licenses go where Vite writes them, `.vite/license.md` in the output, and not to `3rdpartylicenses.txt` |
| `define`, `preserveSymlinks`, `conditions`, `externalDependencies` | `define`, `resolve.preserveSymlinks`, `resolve.conditions`, `build.rolldownOptions.external` |
| `stylePreprocessorOptions` | `css.preprocessorOptions`: `includePaths` as Sass's `loadPaths`, and as Less's `paths` when Less is installed, and `sass` as written |
| `localize`, with the project's `i18n` block | The plugin's [`i18n`](i18n): the locales that configuration builds, each with its files and `subPath`, and `i18nMissingTranslation` |
| `server`, `ssr`, `outputMode: "server"` | The plugin's [`ssr`](server-rendering), with `security.allowedHosts`. `environments.client` and `environments.ssr` name the old `browser/` and `server/` folders, where a `server.ts` written for `ng build` looks for the browser's files |
| `paths` or `emitDecoratorMetadata` in the tsconfig | `resolve: {tsconfigPaths: true}`, and `oxc.decorator` with the metadata off: see [Decorator metadata](migrating-from-ng-build#decorator-metadata) |
| The dev server's `port`, `host`, `open`, `headers`, `allowedHosts` | `server.port` and the others of the same names. The port is written as 4200 when the target names none, because Vite's own is 5173 |
| `ssl` with `sslKey` and `sslCert` | `server.https`, which reads both files |
| `proxyConfig` | `server.proxy` and `preview.proxy`. A JSON file is written into the config as Vite takes it: `/api/**` becomes `/api`, the array form becomes one key per `context`, `pathRewrite` becomes a `rewrite` function and `logLevel` is dropped. A script is imported as it is, and the report says so, since those three are then yours to change: [The proxy](migrating-from-ng-build#the-proxy) |
| `hmr: false`, `poll`, `watch: false`, `prebundle.exclude` | The plugin's [`hmr: false`](configuration#hmr), `server.watch`, `optimizeDeps.exclude` |

- **Paths start at the project's folder.** That's Vite's root. A file elsewhere in the workspace is written as `join(workspace, '…')`.
- **Classic scripts aren't bundled.** `ng build` joined `scripts` into one file, minified it and gave it a hash. Vite bundles modules only, so each script is copied under its own name, unminified. The page loads them without `defer`: Vite moves the entry's tag to the head, and a deferred script further down would run after the app it used to run ahead of.
- **`deployUrl` rests on an option Vite calls experimental,** and the dev server doesn't read it. The page's own `scripts/` tags don't get the URL in front.
- **What one run does isn't in the config.** `watch`, `progress`, `verbose`, `statsJson` and `namedChunks` are flags of Vite's CLI or have no counterpart.
- **Some options convert with a line under `To check`.** `aot: false`, `webWorkerTsConfig`, `crossOrigin`, `buildLibsFromSource: false`, an `outputHashing` other than `all`, and the dev server's own `define`, `liveReload: false`, `servePath`, `prebundle: false` and `ssl` without a key each get one, with what takes its place.

### A configuration is a mode

The old target had one set of options per configuration. A Vite config has one per mode, so each configuration becomes the mode of its name, and what it set differently is an expression in `mode`:

```ts
fileReplacements: mode === 'development' ? [] : [{replace: 'src/environments/environment.ts', with: 'src/environments/environment.prod.ts'}],
```

`vite build` builds what `ng build` built, the default configuration. `vite build --mode staging` is `ng build --configuration staging`. A mode that names no configuration gets the default one's settings. The dev server runs in the mode `development`, which is the configuration `ng serve` served in a new app; where the dev-server target served another, the new command says so, as in `vite --mode production`.

A target without a `defaultConfiguration` built its options alone. `vite build` runs in the mode `production`, so where a configuration has that name, the new target and scripts run `vite build --mode default` to build the options alone, and the report says it.

A configuration can't change which entry, page, stylesheets, scripts or server entry the app has, because those are in `index.html` and in the app's layout, and not in a setting. A target whose configurations differ there is left as it is.

### The page Vite builds from

`ng build` reads `src/index.html` and adds the stylesheets and the entry script as it builds. Vite builds from an `index.html` in its root that already has them. So the generator copies the page to the project's folder and adds what the old target added: a `<link>` for each of `styles` and the entry `<script type="module">`. With a `baseHref` in any configuration, the page's `<base>` becomes `<base href="%BASE_URL%">`, which Vite fills in from `base`.

The old page stays where it was. Nothing reads it once the old target is gone, and the report says to delete it when nothing else names it. With `--keepLegacy` the old target still builds from it, so a change to one page is yours to make in the other. An `index.html` already in the project's folder that isn't the target's page stops the project.

### Build targets in an Nx workspace

Each converted target is written in full in its `project.json`, under the name it had:

```json title="apps/shop/project.json"
{
  "targets": {
    "build": {
      "cache": true,
      "executor": "nx:run-commands",
      "options": {"command": "vite build", "cwd": "{projectRoot}"},
      "configurations": {
        "production": {},
        "development": {"command": "vite build --mode development"}
      },
      "defaultConfiguration": "production",
      "dependsOn": ["^build"],
      "inputs": ["production", "^production"],
      "outputs": ["{workspaceRoot}/dist/apps/shop"]
    },
    "serve": {
      "executor": "nx:run-commands",
      "options": {"command": "vite", "cwd": "{projectRoot}"},
      "configurations": {
        "production": {"command": "vite --mode production"},
        "development": {}
      },
      "defaultConfiguration": "development",
      "continuous": true
    }
  }
}
```

- **`nx build shop --configuration development` still works.** Every configuration of the old target is one of the new target's, with the command for its mode.
- **The target keeps when the old one ran and what it left.** `cache`, `dependsOn`, `inputs`, `outputs`, `parallelism` and `continuous` are the old target's, whether it set them itself or took them from `nx.json`. `{options.outputPath}` in `outputs` is written out as the folder, since the new target has no such option, and a target without `outputs` gets the folder Nx took from `outputPath`. In `inputs`, `vite` and the plugin take the place of the builder's packages.
- **`nx.json` keeps its defaults.** The old executor's default, `"@nx/angular:application": {…}`, stays there for the projects that still run it. Delete it when none does. The one edit a build makes to `nx.json` is with `--keepLegacy`: a default written for the target's name, `"build": {…}`, is copied to `build-legacy`, so the old target resolves to what it was.
- **`dependsOn: ["^build"]` is carried over as it was.** With `buildLibsFromSource: false` it built the libraries the old target read from `dist/`. The app now compiles them from their source, and the dependency is yours to drop: [Buildable and publishable libraries](nx#buildable-and-publishable-libraries).
- **A default in `nx.json` that would give the new target options stops the project,** as it does for a test target: one for `nx:run-commands` with options, or one for `build` with options and no executor. The report says which.
- **With `@nx/vite/plugin` registered,** Nx infers targets from the new `vite.config.mts` as well. The report says so and asks you to look at `nx show project <name>`. It wasn't tried.

### Build targets in an Angular CLI workspace

The `build` and `serve` targets are taken out of `angular.json`, and the scripts in `package.json` run Vite, because the Angular CLI has no builder that runs a command. `ng build` and `ng serve` then have no target for that project.

| The script ran | It runs now |
|---|---|
| `ng serve`, `ng build` | `vite`, `vite build`. For a project below the workspace root, with its folder: `vite build projects/admin`. A call without a project's name is the project's when the Angular CLI would pick it: it's the only one with the target, or the one at the workspace root |
| `--configuration staging`, `-c staging`, `ng run app:build:staging` | `--mode staging` |
| `--watch` on a build, `--port`, `--host` and `--open` on the dev server | The same flags |
| `npm run codegen && ng build && cp -r dist/app ../server` | `npm run codegen && vite build && cp -r dist/app ../server`: each call for the project among commands joined by `&&` |
| A call with another flag, such as `--stats-json` or `--proxy-config` | Itself. The script stays as it is, and the report names it with the commands that run Vite |

A project without a script for one of the two gets one: `build` and `start`, or `build:<project>` and `start:<project>` when the workspace has several projects. A name that's taken is left alone, and the report then gives the `npx vite` command.

### Libraries

A build target that runs ng-packagr (`@angular/build:ng-packagr`, `@angular-devkit/build-angular:ng-packagr`, `@nx/angular:package` or `@nx/angular:ng-packagr-lite`) converts to the plugin's [library build](https://push-based.github.io/vite-plugin-ngp/next/libraries/), in a release of the plugin that has one: `22.4.0-next.2.5` and later, which is `next` today. The library build needs the partial compilation mode ngp has from Angular 22.4, so the plugin's 22.3 releases don't have it. The generator looks for it in the plugin it's part of. Without it, as on 22.3, the target stays as it is, and the report says why:

```text
Left 1 as it is:
  - ui: `build`: it builds a library with ng-packagr, and this release of the plugin has no `library` option to build one with: it comes with the plugin for Angular 22.4
```

With it, on `next`, the config is short, because the library build reads `ng-package.json` and the library's `package.json` itself:

```ts title="libs/ui/vite.config.mts"
import {join} from 'node:path';
import {ngp} from '@push-based/vite-plugin-ngp';
import {defineConfig} from 'vite';

const workspace = join(import.meta.dirname, '../..');

// The package build of ui. Written by `nx g @push-based/vite-plugin-ngp:convert` from what
// the `build` target in libs/ui/project.json said. A configuration there is a mode here:
// `vite build --mode <configuration>`.
export default defineConfig(({mode}) => ({
  root: import.meta.dirname,
  cacheDir: join(workspace, 'node_modules/.vite', 'ui'),
  resolve: {tsconfigPaths: true},
  plugins: [
    ngp({
      library: true,
      tsconfig: mode === 'development' ? 'tsconfig.lib.json' : 'tsconfig.lib.prod.json',
    }),
  ],
}));
```

- **The target's `tsConfig` is the plugin's `tsconfig`,** by mode where the configurations differ. `project` is `library: {project}` when `ng-package.json` isn't in the project's folder. A target that names no tsconfig gets none in the config when the project's folder has one the library build finds itself, and otherwise the one beside `ng-package.json`.
- **What the package then is, and how it differs from ng-packagr's,** is on [Building a library](https://push-based.github.io/vite-plugin-ngp/next/libraries/#what-it-writes): build with both and compare the two folders before you publish from the new target.
- **`lib.styleIncludePaths` in `ng-package.json` goes to Sass as `loadPaths`** in the config's `css.preprocessorOptions`, since the library build doesn't read include paths from that file.
- **`rolldown-plugin-dts` is added to `package.json`.** The library build flattens the declarations with it.
- **The package goes where it went:** `dest` in `ng-package.json`, which is what the Nx target's `outputs` named.
- **`@nx/angular:ng-packagr-lite` converts with a line under `To check`.** It built a library incrementally for an app that read it from `dist/`. The new target writes the whole package, which an app on the plugin doesn't need: it compiles the library from its source.
- **`@angular/build:library` and `@nx/angular:library` don't convert.** They find the entry points in `package.json`'s `exports`, and the library build reads an `ng-package.json`. `ng generate library` writes `@angular/build:library` as of Angular CLI 22.4.0-next.1, so a library made with it stays on its builder ([#297](https://github.com/push-based/vite-plugin-ngp/issues/297)).

### Targets that read a converted one

Other targets name the build target or the dev server: a unit-test target builds with `build`, `extract-i18n` reads it, an e2e target starts `serve`. Before it converts, the generator looks through every target of every project for an option that names one of them, as `shop:build` or `shop:build:development`.

| A target that stays names a converted one | What happens |
|---|---|
| With `--keepLegacy` | The reference is rewritten to the old target's new name, `shop:build-legacy:development`, and the target runs as it did |
| A unit-test target converted in the same run | Nothing: it no longer reads the build target |
| A builder of Angular's, such as a `unit-test` target the generator left alone | The build isn't converted, and the report names the target. Angular's builders read the options of the target they name, which would be gone |
| `extract-i18n` | The build converts. The report says the target reads nothing any more, and that [`ngp-extract-i18n`](i18n) extracts the messages |
| `@nx/web:file-server`, in Nx | The build converts, and the target gets `staticFilePath`, the folder it used to take from `outputPath` |
| Another executor, in Nx | The build converts, since the new target has the old one's name and still runs. The report asks you to check that the executor reads none of the old options |
| Another builder, in an Angular CLI workspace | The build isn't converted: the target it names would be gone |

So `--targets=build` alone converts nothing for an app whose `unit-test` target stays, unless you pass `--keepLegacy`: that builder builds with the `build` target's options even when it doesn't name the target. Convert both kinds in one run, which is the default.

### What stops a build target

A target that says something a Vite config can't is left exactly as it is, and nothing is written for its project. The report names the project and the reason:

| The target has | Why it stays |
|---|---|
| A webpack builder: `@angular-devkit/build-angular:browser`, `@nx/angular:webpack-browser` | Its options are webpack's. Move it to the application builder first, with `ng update @angular/cli --name use-application-builder` |
| `loader` | A Vite config says it with `?raw`, `?url` and `assetsInclude`, in the importing file ([#291](https://github.com/push-based/vite-plugin-ngp/issues/291)) |
| `scripts` with `inject: false` and a `bundleName` other than the file's name, or two scripts with one file name | A script is copied under its own name, to one folder |
| `subresourceIntegrity`, `security.autoCsp`, `appShell` | The plugin writes none of them ([#293](https://github.com/push-based/vite-plugin-ngp/issues/293), [#294](https://github.com/push-based/vite-plugin-ngp/issues/294), [#295](https://github.com/push-based/vite-plugin-ngp/issues/295)) |
| A `serviceWorker` config that doesn't exist or isn't JSON | The plugin's build would stop on it |
| `outputMode: "static"`, or `prerender` without `ssr` | The plugin prerenders as part of a server build ([#295](https://github.com/push-based/vite-plugin-ngp/issues/295)) |
| `ssr` with `localize`, `ssr.platform: "neutral"`, `prerender.routesFile`, or `ssr` without `@angular/ssr` installed | [Server rendering](server-rendering) and [Status](status) say what the plugin renders. More than one locale with `@angular/ssr` is [#296](https://github.com/push-based/vite-plugin-ngp/issues/296) |
| `styles` with `inject: false`, `index: false`, an `index.output` other than `index.html` | Vite builds one page, `index.html`, with every stylesheet it names |
| `plugins`, `indexHtmlTransformer`, `esbuildMiddleware` (`@nx/angular`) | They name code for esbuild and the old dev server |
| Configurations that differ in `browser`, `index`, `styles`, `scripts` or `ssr`, or several default configurations | [A configuration is a mode](converting-a-workspace#a-configuration-is-a-mode) |
| An entry outside the project's folder, or an entry, page, tsconfig or proxy file that doesn't exist | The page can't load it, or there is nothing to read |
| An `assets` entry with `followSymlinks` | The plugin's `assets` doesn't follow them |
| A proxy path with a glob in the middle, such as `/api/*/items` | It has no prefix or regular expression the generator can write for Vite |
| An option the generator doesn't know | A newer builder may have added it, and dropping it would change the build |
| A `vite.config` in the project's folder already, an `index.html` there that isn't the target's page, or a target named `build-legacy` with `--keepLegacy` | The generator overwrites nothing of yours |
| A folder it shares with a project converted in the same run | A folder holds one `vite.config.mts` |

To convert such a project anyway, take the option out of the target, do by hand what the table or [Migrating from ng build](migrating-from-ng-build) says takes its place, and run the generator again. A project with several build targets gets its `build` target converted, or the first one a builder above runs, and the report names the others: a project has one Vite config.

### What changes for your app

The generator aims at the same app from the same sources. These differ from `ng build` all the same:

- **File names.** Vite puts a hash in every file name and writes scripts and styles to `assets/`. A script that looks for `main-*.js` in the output won't find it.
- **Global stylesheets are separate requests in the dev server,** and one stylesheet in a build, as before.
- **The plugin's own differences from `ng build` apply:** [What your sources may need](migrating-from-ng-build#what-your-sources-may-need) and [Status](status).

## Unit-test targets

A target converts when it runs `@angular/build:unit-test` or `@nx/angular:unit-test` on the Vitest runner. That builder bundles the specs with esbuild and runs the bundle in Vitest, so it never reads a `vite.config`. A target on Karma or Jest isn't converted; [Testing with Vitest](testing) has the setup to write for those.

### What a converted target keeps

The generator reads the target's options, the defaults `nx.json` gives it, and the build target it names in `buildTarget`, as the builder does. Each of these lands in the new config:

| The old target said | The new config says |
|---|---|
| `tsConfig`, or `tsconfig.spec.json` in the project | The plugin's [`tsconfig`](configuration#tsconfig) |
| `polyfills`, or the build target's | The plugin's [`polyfills`](configuration#polyfills). With `zone.js` in them, `fakeAsync` and `waitForAsync` work: see [Zone.js and fakeAsync](testing#zone-js-and-fakeasync) |
| No `polyfills` anywhere, with zone.js installed | `polyfills: ['zone.js']`, because the builder loads zone.js then too. The report asks you to take it out if the project is zoneless |
| `@angular/localize` installed | `@angular/localize/init` among the polyfills, as the builder imports it |
| `include`, `exclude` | `test.include` and `test.exclude`, from the project's folder. The builder reads them from the source root, and takes a pattern that starts at the workspace root too: `src/app/**/*.spec.ts` stays what it was. In `include` a folder becomes the specs in it, and `app/cart.ts` becomes `app/cart.spec.ts` when that file exists, as the builder resolves them. `exclude` is copied as written |
| `setupFiles` | `test.setupFiles`, after the file that starts TestBed |
| `providersFile` | A setup file of the project's own, which passes the file's default export to [`setupTestBed({providers})`](testing#setup-node-on-the-server-platform) |
| `browsers`, `headless` | `test.browser` with Playwright. `ChromeHeadless` and Karma's other names become Playwright's. With `headless` unset, the builder is headless on CI only, which is Vitest's default, so the config leaves it out. Without `browsers`, `headless` means nothing to the builder or the config |
| The build target's `styles`, in a browser | `test.setupFiles`. The builder links global stylesheets into the page in a browser and not on jsdom, and Vitest takes a stylesheet as a setup file |
| No `browsers` | `environment: 'jsdom'`, or `'happy-dom'` when that's installed, as the builder picks |
| `isolate` unset or `false` | `isolate: false`. The builder runs the spec files of a worker in one context, and Vitest's default is a context each |
| `isolate: true` | Nothing: a context for each spec file is Vitest's default. On jsdom the plugin then picks the pool, [`vmThreads`](testing#the-pool-specs-run-in), where the files of a worker share a window. Set `pool: 'forks'` for a window each |
| `coverage` and the `coverage*` options | `test.coverage`. `coverageExclude` keeps Vitest's default excludes behind it, as the builder does |
| Nothing: the builder picks the coverage provider | `coverage.provider: 'istanbul'` where the builder runs Istanbul: for a browser that isn't Chromium, and with `@vitest/coverage-istanbul` installed when the specs run in a browser or v8's package isn't installed. Elsewhere v8, Vitest's own pick. The package for the provider is added when a target turns coverage on |
| Nothing: the builder always does it | `coverage.reportsDirectory`: `coverage/<project>` at the workspace root, where the builder writes, also for `vitest --coverage`. Checked on a new app: both wrote `coverage/<project>` |
| `reporters`, `outputFile`, `filter` | `test.reporters`, `test.outputFile`, `test.testNamePattern` |
| The build target's `inlineStyleLanguage`, `stylePreprocessorOptions.includePaths`, `define`, `fileReplacements`, `preserveSymlinks` | The plugin's [`inlineStyleLanguage`](configuration#inlinestylelanguage) and [`fileReplacements`](configuration#filereplacements), and Vite's `css.preprocessorOptions`, `define` and `resolve.preserveSymlinks`. The include paths go to Sass as `loadPaths`, and to Less as `paths` when Less is installed |
| A library's `ng-package.json`: `inlineStyleLanguage`, `lib.styleIncludePaths` | The same two places. The builder reads that file for a library built with ng-packagr |
| `paths` in the tsconfig | `resolve: {tsconfigPaths: true}` |
| `emitDecoratorMetadata` in the tsconfig | `oxc.decorator`, with the metadata off: see [Decorator metadata](migrating-from-ng-build#decorator-metadata) |

Three things are in every config the generator writes, because the builder does them without being asked:

- **`globals: true`.** Specs written for the builder call `describe`, `it` and `expect` without importing them.
- **`css: true`.** The builder compiles each component's `styleUrl` file. Vitest empties stylesheet files unless told not to, and a spec that looks at what CSS hides then fails: on the 202 projects below, 11 tests in 7 projects did until the generator wrote it. With stylesheets compiled, a `@use` of [a Sass file a package doesn't export](styles#unexported-sass-files) fails the spec file, and the generator doesn't write the fix for it.
- **A setup file that calls [`setupTestBed()`](testing#setup-node-on-the-server-platform).** It starts TestBed once, resets it around every test, and fails a test on an unknown element or property, as the builder's does.

`watch`, `ui`, `debug` and the other options that only say how one run goes aren't settings of a config. Pass them to Vitest: `vitest --ui`, `nx test shop --watch`. A target's `configurations` aren't either, apart from the default one, which is read with `options`: the report names the others under `To check`, and a flag or a Vitest mode takes their place.

### In an Nx workspace

Nx gets one config for every project, at the workspace root, and one target default:

```json title="nx.json"
{
  "targetDefaults": {
    "test": {
      "cache": true,
      "executor": "nx:run-commands",
      "options": {"command": "vitest run", "env": {"TEST_PROJECT": "{projectRoot}"}},
      "inputs": [
        "default",
        "^default",
        "{workspaceRoot}/vitest.config.mts",
        "{workspaceRoot}/vitest.setup.ts",
        {"externalDependencies": ["vitest", "vite", "@push-based/vite-plugin-ngp", "jsdom"]}
      ]
    }
  }
}
```

```json title="libs/ui/project.json"
{
  "targets": {
    "test": {}
  }
}
```

A project's `test` target is empty: the default has all of it, in the place the old default had in `nx.json`. The options the old target set, `polyfills` and `providersFile` for this one, are in the config now. `cache`, `inputs`, `outputs`, `dependsOn` and `parallelism` are the old default's, with the two files the generator writes and the packages a run depends on added to the inputs. A target that wasn't cached before isn't cached now. A default without `inputs` ran on Nx's own, every file of the project and of what it depends on, which the new one writes out as `default` and `^default`. Packages your inputs named stay, apart from the builder's. A project that set one of the five on its own target keeps it there, and a project the default never applied to says so: `"test": {"cache": false}`. Comments and formatting in `nx.json` and each `project.json` stay as they were.

The config reads the project from `TEST_PROJECT`. What most projects' targets agreed on is written once, and a project that set something else gets a line in a table:

```ts title="vitest.config.mts"
import {join} from 'node:path';
import {ngp} from '@push-based/vite-plugin-ngp';
import {defineConfig} from 'vitest/config';

const workspace = import.meta.dirname;
const project = process.env['TEST_PROJECT'];
if (!project) {
  throw new Error('Run the tests through Nx: nx test <project>');
}
const root = join(workspace, project);

/** What a project's old target set that most others didn't. */
const PROJECTS: Record<string, {polyfills?: string[]; setupFiles?: string[]}> = {
  'libs/ui': {polyfills: [], setupFiles: ['src/test-setup.ts']},
};
const own = PROJECTS[project] ?? {};

export default defineConfig({
  root,
  cacheDir: join(workspace, 'node_modules/.vite', project),
  resolve: {tsconfigPaths: true},
  plugins: [
    ngp({
      polyfills: own.polyfills ?? ['zone.js'],
      inlineStyleLanguage: 'scss',
      // One compiled copy of a library for every project that imports it.
      workspaceRoot: workspace,
      cache: {dir: join(workspace, 'node_modules/.cache/vite-plugin-ngp')},
    }),
  ],
  test: {
    globals: true,
    css: true,
    environment: 'jsdom',
    isolate: false,
    include: ['src/**/*.spec.ts', 'src/**/*.test.ts'],
    setupFiles: own.setupFiles ?? [join(workspace, 'vitest.setup.ts')],
    coverage: {reportsDirectory: join(workspace, 'coverage', process.env['NX_TASK_TARGET_PROJECT'] ?? project)},
  },
});

// What the generator read from the old targets. It reads these lines when it converts another
// project, and writes the config again from them: leave them as they are.
// settings {"tsconfig":"project:tsconfig.spec.json","polyfills":["package:zone.js"],"inlineStyleLanguage":"scss", …}
// project "libs/ui" {"polyfills":[],"setupFiles":["project:src/test-setup.ts"],"providersFile":"project:src/test-providers.ts"}
```

The comment lines at the end are the generator's record of what it read: one line for what most projects set, and one for each project that differs. The old targets are gone, so a later run that converts another project reads these lines to write the config again for all of them. A project without a line runs on what most projects set, which is also what the config gives a library you add later with `"test": {}`. With the lines deleted, or one of them changed into something the generator doesn't write, a later run leaves the config as it is and the report prints what each newly converted project set, for you to put in.

One file for the whole workspace is a choice: 200 projects with a config each is 200 files that say the same thing, and a setting you change later would change in 200 places. `workspaceRoot` and `cache.dir` are there because every project then reads what another compiled: [One output cache for the workspace](nx#one-output-cache-for-the-workspace) says what each shares.

Things to know:

- **Convert one project first.** `--project=ui` gives that project the whole target in its `project.json` and leaves `nx.json`'s default with the others. When a later run converts the last of them, the target moves to `nx.json` and each project's goes back to `{}`. A test in the repo checks that one project at a time ends in the same files as all at once, byte for byte, for projects that share one default and one target name. Where they don't, the two can differ in which file says a setting and not in what Nx runs: another test converts 400 generated workspaces both ways, with the old targets deleted and with them kept, and compares every target as Nx resolves it, before and after.
- **The default stays where a `test` target isn't the generator's to read.** A `test` script or an `nx.targets` entry in the `package.json` of a package your package manager's workspaces list, a project in an `angular.json`, or a plugin in `nx.json` that infers one, such as `@nx/jest/plugin`, gives a project a `test` target no `project.json` shows. `nx.json`'s default is theirs too, so it stays, and every converted project gets the whole target instead. It also stays with a plugin the generator doesn't know, a local one for example, because any plugin can infer such a target: the report names the plugin.
- **A default that stays can't have options without an executor.** Nx gives the options and configurations of a default like `"test": {"options": {"watch": false}}` to every `test` target, and to one that runs a command it passes them as flags: `vitest run --watch=false`. Where other projects keep such a default, the generator converts none and says so. Give the default the `executor` its options are for, and run it again. A default for `nx:run-commands` with options stops it the same way, and so does a `test` default of your own that runs `vitest run`: only a command with `TEST_PROJECT` in its `env` is the generator's. What else a default that stays would add, the new target says away: `"cache": false` or `"dependsOn": []` where the old target had neither.
- **A default written as a list or under a pattern isn't read.** Nx 23 takes a list of entries with filters where a default was one object, and a key such as `test*`. A project such a default covers is left as it is.
- **Projects in `angular.json` are `ng g`'s.** `nx g` reads `project.json` files. Where an Nx workspace keeps projects in `angular.json`, the report counts their unit-test targets and names the command.
- **Folders it doesn't look in:** `node_modules`, folders whose name starts with a dot, and `dist`, `tmp` and `coverage` at the workspace root.
- **Every project in the config runs the same way:** all on jsdom or happy-dom, or all in the same browsers. A project whose `browsers` or `headless` differs from most is left as it is, and the report names it.
- **A project's own `tsconfig.json` has to extend the base** for the aliases in `tsconfig.base.json` to resolve. Vite reads `paths` from the `tsconfig.json` nearest the importing file. Nx writes that file for every project; a project without one fails with "Failed to resolve import".
- **Edit the config freely.** A later run changes `vitest.config.mts` only while it's still what the generator wrote. After an edit of yours it stays as it is, and the report prints what each newly converted project sets that the others don't, as a line for the `PROJECTS` table. Adding the line isn't always enough: the config also has to read that setting from `own`, as a generated config does with `own.polyfills ?? ['zone.js']`. Two things are no edit. A formatter's pass over the file isn't: blanks, the kind of quote, brackets around an expression, trailing commas and semicolons don't count, so a config Prettier rewrote on a commit hook is still written again. Neither is a project you delete from the workspace, or put back on its old target: the next run writes the config for the projects that run it then. It names a line it took out, because a project you moved to another folder loses its line the same way and runs on what most projects set until you add it under the new folder.
- **Change the command if you need to.** `npx vitest run`, `NODE_OPTIONS=--max-old-space-size=8192 vitest run` or a script of yours that calls Vitest is still the generator's target to a later run. It knows its target by `nx:run-commands` and `TEST_PROJECT`, which the config can't run without, and it leaves the command as you wrote it.
- **A default for the builder itself is yours to delete.** A workspace that keys a default by executor, `"@nx/angular:unit-test": {…}`, keeps that entry in `nx.json`, since a project the generator doesn't read may still run the builder. When no `project.json` does any more, the report says so.
- **A root `vitest.config` of your own is left alone.** The generator then writes `vitest.ngp.config.mts` and `vitest.ngp.setup.ts`, and the targets run `vitest run --config vitest.ngp.config.mts`. It picks that name as well where `nx.json` registers `@nx/vitest`: that plugin loads every `vitest.config` in the workspace to infer targets, and the generator's config throws without a project. With `vitest.config.mts` at the root, Nx 24.1 with the plugin stopped at "Failed to process project graph"; with the other name it loaded. A `vitest.ngp.config.mts` that isn't the generator's stops the run.

### In an Angular CLI workspace

Each project gets its own `vitest.config.mts` in its folder and a `test-setup.ts` in its source root, or `test-setup.testbed.ts` where that name is taken. In `angular.json` the `test` target is taken out, with a comment on the lines right above it, and everything else in the file stays as it was. No target replaces it, because the Angular CLI has no builder that runs a command, so the scripts in `package.json` take over:

| Workspace | Scripts |
|---|---|
| One project | `test` is `vitest`, which watches in a terminal and runs once on CI, as `ng test` did. It's `vitest run` where the script was `ng test --no-watch` or the target says `watch: false` |
| Several | `test` runs each project in turn, in `angular.json`'s order: `vitest run && vitest run --root projects/lib`. `test:<project>` runs one and watches |
| A project left on `ng test`, on Karma for one | `test` ends with it, called as the script called it: `vitest run && ng test`, or `vitest run && ng test --no-watch` |

A `test` script that says more than `ng test` is yours and stays. So does one you changed after a run: a later run rewrites the script only while it's exactly what the generator wrote for the projects converted before. A `test:<project>` script that was there stays too, and the report then gives the `npx vitest` command instead of its name. The report names every script of yours that still calls `ng test`, which no longer runs the converted projects, and gives the command that does, such as `vitest run --root projects/lib`.

A later run knows a converted project by the `vitest.config.mts` in its folder, whose first comment names the project. Convert one project, try it, and run the generator again for the rest: the `test` script then runs all of them. One thing is lost with the old target: a project converted alone, whose target said `watch: false`, gets a `test:<project>` script that watches once a second project joins.

### What stops a unit-test target

A target with something the generator can't carry over into a config is left exactly as it is, and nothing is written for that project. The report names the project and the reason:

| The target has | Why it stays |
|---|---|
| `runner: "karma"` | Only the Vitest runner converts. Specs written for Jasmine need changes no generator should guess |
| `runnerConfig` | It names a Vitest config of its own, which can't be merged into the one the generator writes |
| `plugins` or `indexHtmlTransformer` (`@nx/angular:unit-test`) | They name esbuild plugins and a transformer for the builder, which Vite doesn't run |
| A browser Playwright doesn't run, or a provider other than Playwright | Playwright is the only provider the generator writes |
| An option the generator doesn't know | A newer builder may have added it, and dropping it would change what the specs see |
| No tsconfig: no `tsConfig`, and neither `tsconfig.spec.json` nor `tsconfig.json` in the project's folder | The plugin needs one to compile the specs |
| A `vitest.config` in the project's folder already (Angular CLI), or a target named `test-legacy` with `--keepLegacy` | The generator overwrites nothing of yours |
| The same folder as another project (Angular CLI) | A folder holds one `vitest.config.mts`. The first project that converts gets it |
| A default in `nx.json` written as a list or under a pattern (Nx) | The generator reads a default written as one object, under a target's name or an executor's |

Some things convert with a line under `To check` instead: the build target's `loader`, `conditions` and `externalDependencies`, which [Where every option goes](migrating-from-ng-build#where-every-option-goes) places in a Vite config; `browserViewport`, which is `viewport` on a browser instance; configurations other than the default; and a second unit-test target in one project, which stays as it is because a project has one set of settings.

### What changes for your specs

The generator aims at the same tests passing. Three things differ from the builder all the same:

- **`fakeAsync` and `waitForAsync` work.** Under `@angular/build:unit-test` 22.4.0-next.1 with Vitest 5.1.2 and zone.js 0.16.4, three of seven specs of a new zone.js app failed with "Expected to be running in 'ProxyZone'". After the conversion all seven passed.
- **Specs aren't type-checked.** The builder type-checks what it bundles. Vitest strips types, so a type error in a spec no longer fails the run; template errors still do. Run `tsc` on the specs in CI: see [Limits](testing#limits).
- **The plugin's own differences from JIT and from `ng build` apply:** [Specs written for JIT](testing#specs-written-for-jit) and [What your sources may need](migrating-from-ng-build#what-your-sources-may-need).

## Keeping the old targets

`--keepLegacy` renames each old target instead of deleting it: `test` becomes `test-legacy`, `build` becomes `build-legacy` and `serve` becomes `serve-legacy`. In Nx the new target goes in the old one's place. Use it to run the two side by side, on the same sources, before you trust the new one.

- **Nx.** `nx test-legacy ui` runs what `nx test ui` ran before. The default the old target had in `nx.json` moves to `test-legacy` with it, or is copied there while other projects still use it, so the old target resolves to exactly what it was. A project that already has a target named `test-legacy` is left as it is.
- **Angular CLI.** `test:legacy` is `ng run <project>:test-legacy`, or `test:<project>:legacy` with several projects. `build:legacy` and `start:legacy` run the old build and dev server the same way.
- **What named the old target follows it.** `serve-legacy` serves `build-legacy`, and a unit-test or e2e target that stays reads the old target under its new name: [Targets that read a converted one](converting-a-workspace#targets-that-read-a-converted-one).
- **An app has two pages then.** The old target builds from `src/index.html` and Vite from the copy in the project's folder. A page that is already in the project's folder can't be both, and stops the project.

Each run decides for the targets it converts, so one project can keep its old target while the rest don't. When the new targets do what the old ones did and CI runs them, delete the `-legacy` targets, their default in `nx.json`, and the `:legacy` scripts. Nothing the generator wrote refers to them, and a later run doesn't need them.

## What it was checked on

- **[large-angular-vite-demo](https://github.com/push-based/large-angular-vite-demo)**, an Nx 24.1 workspace on Angular 22.3 with 708 projects, 202 of them with a `@nx/angular:unit-test` target once its own migration is undone. A dry run took 8.4 seconds on an Apple M4 Max. With `--keepLegacy` the real run converted all 202 and wrote 205 files, and every `project.json` came out byte for byte as the one that workspace's authors wrote by hand, who kept the old targets. Without the flag it converted the same 202 and wrote four files: the config, the setup file, `nx.json` and the one `project.json` whose target had options, since the other 201 targets were `{}` already. The config is the same file either way, and its record is two lines: what most projects set, and the one project that differs. `package.json` wasn't touched: everything was installed. A second real run took 8.5 seconds. With the generated config, `nx run-many -t test` passed all 202 projects, 1,702 spec files and 8,588 tests, in 4 minutes 33 seconds with four projects at a time and Nx's cache off. That run had the old targets kept. Without them the config is the same file, and it was run three times on a machine busy with other work: one, one and five projects failed, each on tests that timed out, and each of those projects passed when run again on its own.
- **A new `ng new` app on zone.js**, with Angular CLI 22.4.0-next.1: the seven specs above, with the old target kept and with it deleted, and in Chromium nine of nine, two of them reading a component stylesheet and the global one through `getComputedStyle`. The old target passed six of the nine there.
- **By hand:** the Angular CLI 22.3.2 and Nx 24.2.1, with `--dry-run`, one project and then the rest; and Nx 24.1.1 with `@nx/vitest` registered, where the project graph loads after the conversion and a second run changes nothing. The repo's tests run the generator through Nx 23.3's CLI and through a stand-in for the Angular CLI's tree, then run the converted specs. Configs the generator wrote were run through Prettier 3.6 with six sets of options, and each still counted as unedited in the next run.

For build and dev-server targets:

- **The repo's tests** convert three fixture workspaces and then run Vite on what was written. An app as `ng new` leaves it: `vite build` in both modes, checked for the file replacement, the global stylesheet, both asset folders, the source maps and the `define`, and the dev server for the page, a module and the assets. An Nx app, through Nx 23.3's CLI: `nx run shop:build` with `cwd: '{projectRoot}'`, a Sass include path, a stylesheet outside the app's folder and a JSON proxy file. An app on `@angular/ssr`: the build prerenders, and the built `server.js` answers a route rendered on request and serves the browser's files from `browser/`.
- **A library**, on `next` only, in the same Nx fixture: its `@nx/angular:package` target converts, and `nx run ui:build` writes the package to `dest`, with a partially compiled component that has its Sass stylesheet in it, and the flattened declarations. That's one library with one component. An Angular CLI library's config is only read back in a test, and not built.
- **A new app, through the Angular CLI itself**, once by hand, with the plugin's `next` release: `ng new` with Angular CLI 22.4.0-next.1 on Angular 22.4.0-next.2, Sass, with a library from `ng generate library` beside it. `ng g @push-based/vite-plugin-ngp:convert` converted the app's build and dev server and both projects' tests, left the library's `@angular/build:library` target with its reason, and rewrote the `start`, `build` and `watch` scripts. `npm run build` then built the app in both modes with Vite 8.4.6, `npm test` passed the three specs, and the dev server answered the page, its modules, the stylesheet and the favicon. It found one bug, since fixed: with the library in the workspace, `ng build` in a script wasn't read as the app's.
- **`scripts` and `deployUrl`**, in the `ng new` fixture: the build copies both kinds of script without a warning from Vite, the dev server serves them, and `vite build --mode cdn` puts the URL in front of the entry and the stylesheet in the page.
- **Read, not built:** the generator was run on four workspaces without writing, to see what it converts. [Kavita](https://github.com/Kareadita/Kavita)'s app converts, with five of its seven scripts that call `ng build` or `ng serve`; the two with `--stats-json` and `--proxy-config` stay. [Ghostfolio](https://github.com/ghostfolio/ghostfolio)'s client stops on `serviceWorker` and [paperless-ngx](https://github.com/paperless-ngx/paperless-ngx)'s app on `loader`. On [large-angular-vite-demo](https://github.com/push-based/large-angular-vite-demo), with `--keepLegacy` and a library build assumed, it planned all 707 library targets, each on `@nx/angular:ng-packagr-lite`, in 4.4 to 4.8 seconds over three runs on an Apple M4 Max. Without `--keepLegacy` it planned 506 and left 201, whose kept `test-legacy` target reads `build`. None of the four was built from what the generator wrote.
- **200 generated targets** with random options and configurations: each mode of the written config has what that configuration's options say.

Not checked: Windows, happy-dom, and the install step under pnpm and Yarn. Browsers were run through Playwright's Chromium only. For a build: no existing app with its own history was built from a config the generator wrote, only fixtures and a new one. `i18n` and a proxy file that is a script were only read back from the config, a classic script wasn't run in a browser ahead of an app, and nothing was run under `@nx/vite/plugin`. [#300](https://github.com/push-based/vite-plugin-ngp/issues/300) lists these checks.
