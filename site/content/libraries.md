---
title: Building a library
description: Build an Angular library with vite build. Partially compiled, in ng-packagr's package layout, from the same ng-package.json, and what's still untested.
---

# Building a library

This page is for you if you publish an Angular library, or build one for another app to install, and want it built by the same tool as your apps. With [`library: true`](configuration#library), `vite build` writes the package ng-packagr writes, from the same `ng-package.json`: partially compiled code in `fesm2022/`, flattened declarations in `types/`, and a `package.json` with `exports` for each entry point.

It's new, and it's on `next` only: ngp got its partial compilation mode in Angular `22.4.0-next.2`, and the 22.3 releases of the plugin don't have it. It was checked on two small libraries. Before you publish a release built with it, build the same commit with ng-packagr and compare the two folders. [Limits](libraries#limits) says what wasn't tried.

A library inside a workspace that only your own apps import needs none of this: point its path at the source and it compiles with the app. See [Buildable and publishable libraries](nx#buildable-and-publishable-libraries).

## Set it up

The library keeps the files ng-packagr reads: `ng-package.json`, `package.json`, and a tsconfig. Install the plugin and the package that flattens the declarations, which only a library build needs:

```sh
npm install -D @push-based/vite-plugin-ngp@next rolldown-plugin-dts@^0.30.0
```

```ts title="vite.config.ts"
import {defineConfig} from 'vite';
import {ngp} from '@push-based/vite-plugin-ngp';

export default defineConfig({
  plugins: [ngp({library: true})],
});
```

```sh
npx vite build
```

The config sits in the library's folder, next to `ng-package.json`. From another folder, such as a workspace root, name the library: `ngp({library: {project: 'libs/widgets'}})`. The package goes to `dest` from `ng-package.json`, `dist` by default, unless you pass `--outDir` or set `build.outDir`.

`library` changes `vite build` only. In the dev server and under Vitest the option does nothing, and the plugin runs as it does for an app. That's meant to let one config build the library and run its specs, but no library's specs were run that way yet: [Testing with Vitest](testing).

## What it writes

For a library named `@acme/widgets` with a secondary entry point in `testing/`:

```text
dist/
  package.json                        yours, with module, typings and exports added
  fesm2022/acme-widgets.mjs           the primary entry point, and its source map
  fesm2022/acme-widgets-testing.mjs   the secondary one
  types/acme-widgets.d.ts             declarations, one file per entry point
  types/acme-widgets-testing.d.ts
  testing/package.json                for bundlers that resolve the subpath from disk
  .npmignore                          keeps testing/package.json out of the published package
  README.md  LICENSE  testing/README.md
```

That library was built both ways, with the plugin and with ng-packagr `22.4.0-next.0`, and the two folders compared by hand, once. The plugin's tests build that library and check the files below, but they don't run ng-packagr:

| | Compared with ng-packagr |
|---|---|
| The list of files | The same |
| `package.json` | The same, minus `"dependencies": {"tslib": "^2.3.0"}` |
| `testing/package.json`, `.npmignore` | The same bytes |
| `fesm2022/*.mjs` | The same code. Only comments, whitespace and quote style differ |
| `types/*.d.ts` | The same declarations. One spells a type `i0.InputSignal<string>` where ng-packagr writes `import("@angular/core").InputSignal<string>` |

- **The code is partially compiled.** Every component is an `ɵɵngDeclareComponent({...})` call with its template still as text. The app that installs the library links it for its own Angular version, as with any library from npm.
- **Nothing is bundled in.** Every import that isn't a relative path stays an import: your dependencies, and the library's other entry points.
- **No `tslib` dependency is added.** ng-packagr adds one because its bundles import TypeScript's helpers from it. These bundles don't import it.
- **Nothing is minified**, and `ngDevMode` isn't replaced. Both are the consuming app's job.

That library has six Angular classes: two components, a directive, a pipe, a service and an NgModule. It has a Sass file with a partial, an inline style, a type-only import, assets, and one secondary entry point. An app is then built against the package, and its type-check rejects a wrong type for one of the library's inputs.

A second library, in a workspace laid out like the Angular CLI's, was compared the same way on 27 December 2026. It has eleven Angular classes, and adds what the first one lacks: a `@defer` block, host directives, i18n messages, a generic component, constructor injection and `@Input` with a `transform`. An app built against that package, with the plugin installed from a tarball by npm, rendered in jsdom. The differences:

- **A lazily loaded chunk has another name.** The `@defer` block's component is in `fesm2022/heavy-<hash>.mjs`, where ng-packagr writes `acme-kit-heavy-<hash>.mjs`. Nothing imports it but the bundle next to it.
- **An enum and a top-level constant are spelled differently**, `var Tone = function(Tone) {...}({})` for `(function(Tone) {...})(Tone || (Tone = {}))` and `var` for `const`.
- **`exports` lists the entry points in another order.**
- **No `.d.ts.map` files.** ng-packagr writes them when the tsconfig sets `declarationMap`. This build doesn't, whatever the tsconfig says.

## What it reads

**`ng-package.json`**, in the library's folder. A missing file means ng-packagr's defaults.

| Option | |
|---|---|
| `dest` | Read. Default `dist`. `build.outDir` wins when you set it |
| `lib.entryFile` | Read. Default `src/public_api.ts` |
| `lib.flatModuleFile` | Read. Default: the package's name without `@`, with `/` as `-` |
| `assets` | Read: a file, a folder, a glob, or `{glob, input, output, ignore}`. `LICENSE` and each entry point's `README.md` are copied too |
| `allowedNonPeerDependencies` | Read. A `dependencies` entry that no pattern here matches stops the build |
| `deleteDestPath` | Read. Default `true`. `build.emptyOutDir` wins when you set it |
| `keepLifecycleScripts` | Read. Without it, `scripts` is dropped from the package's `package.json` |
| `inlineStyleLanguage` | Read, unless the plugin's own [`inlineStyleLanguage`](configuration#inlinestylelanguage) is set |
| `lib.cssUrl`, `lib.styleIncludePaths`, `lib.sass` | Not read. The build warns when one is set. Sass options go in Vite's `css.preprocessorOptions` |
| An `ng-package.js` file, `followSymlinks` in an asset | Not supported |

**`package.json`**, next to it. It needs a `name`. The build copies it, adds `module`, `typings`, `exports` and `sideEffects: false`, sets `type` to `module` if it has none, and drops `scripts`, `devDependencies` and tool configuration, as ng-packagr does. Your own `exports` entries are kept.

**A tsconfig**: the [`tsconfig`](configuration#tsconfig) option, or else `tsconfig.lib.prod.json`, `tsconfig.lib.json` or `tsconfig.json` in Vite's root, the first that exists. `compilationMode` in it doesn't matter: a library build is always partial. Your code is compiled with that file's options, `useDefineForClassFields` among them, even when a `tsconfig.json` sits closer to it. With `project`, the lookup still starts in Vite's root, not in the library's folder, so set `tsconfig: 'libs/widgets/tsconfig.lib.json'` as well.

## Secondary entry points

Every folder below the library's with an `ng-package.json` of its own is a secondary entry point, named after its path: `testing/ng-package.json` makes `@acme/widgets/testing`.

Import one entry point from another by its name, `import {Card} from '@acme/widgets'`, not by a relative path. The name stays an import in the bundle, so the two share one copy of the class. A relative import across entry points wasn't tried.

You don't need a `paths` entry for those names. The build maps each of the library's own entry points to its source, whatever the workspace's `paths` say, so a mapping to `dist/` left from an older build is never read.

## Watch mode

`vite build --watch` builds again when you edit a `.ts` file, a component's template, its `styleUrl` file, or a file one of its styles imports, such as a Sass partial, and writes the edit into the package. A test edits each of the four by itself and reads the bundle. Others edit a file that's only imported for its types, and one that only an inferred type follows from, and read the declarations. A template you delete fails that build with `NG2008`, and the next build after you put it back succeeds.

Two kinds of file aren't watched. An edit to an asset starts no build, though the next build copies it. `package.json` and `ng-package.json` are read once, when the build starts: restart it after you edit one.

## Styles

A component's styles ship inside its code. `styleUrl` files and inline `styles` go through Vite's CSS pipeline, so Sass, Less and PostCSS work as in an app, with [`inlineStyleLanguage`](configuration#inlinestylelanguage) for inline ones. The result is minified with esbuild, which also adds the vendor prefixes your browsers need, such as `-webkit-user-select` for Safari. The browsers are the oldest ng-packagr `22.4.0-next.0` supports by default: Chrome, Edge and Firefox 119, and Safari 17. Set Vite's `build.cssTarget` for others; a browserslist config isn't read.

`url()` references in a stylesheet are left as written. ng-packagr inlines them as data URIs by default (`lib.cssUrl`). If your styles reference files, check them in the built package.

## Type-checking

[`typeCheck`](configuration#typecheck) works as in an app's build: after the modules compile, TypeScript 7 checks your TypeScript and every template, and an error stops the build. A component that your code only imports for its type isn't in the bundle, and its template is checked too. The declarations are written without a type-check of their own, so with `typeCheck: false` a library with type errors still builds.

## In an Nx workspace

A target that runs Vite's CLI, like [the one for an app](nx#nx-targets), is all it takes. The [`convert` generator](converting-a-workspace#libraries) writes it, and the config, from a target that runs ng-packagr: `@nx/angular:package`, or `@angular/build:ng-packagr` in an Angular CLI workspace. One library was built this way inside Nx: the plugin's test converts a fixture workspace and runs `nx run ui:build` through Nx 23.3's CLI, on a library with one component and a Sass stylesheet. Written by hand, the target is:

```json title="libs/widgets/project.json"
{
  "targets": {
    "build": {
      "command": "vite build",
      "options": {"cwd": "libs/widgets"},
      "outputs": ["{workspaceRoot}/dist/libs/widgets"]
    }
  }
}
```

The package goes to `dest` from `ng-package.json`, which is where `nx build` with ng-packagr writes it too, so `outputs` names that folder. The `@nx/vite:build` executor wasn't tried with a library.

## How it works

<details>
<summary>The steps of a library build, and why declarations come from ngp's output</summary>

The build is Vite's library mode with one plugin in it. The app plugins, the linker and the build optimizer among them, are left out of `vite build`: none of what they add belongs in a package another app compiles again.

1. **Entry points.** The plugin reads `ng-package.json`, finds the secondary entry points, and sets `build.lib` with one entry each, ES modules only, everything that isn't a path external, and no tree shaking, since nothing in a library is unused until an app imports it.
2. **Compile.** Each module goes through ngp with `compilationMode: 'partial'`, one at a time like an app's. ngp reads `styleUrl` files itself and hands each to the plugin, which compiles it with Vite and minifies it. Vite never loads a template, a `styleUrl` file or a Sass partial, so in watch mode the plugin adds each to the files the build watches, and tells ngp when one changes: ngp would otherwise hand back the output it has for a component whose `.ts` file is the same.
3. **Declarations.** In partial mode ngp gives every Angular class a typed static field, such as `static ɵcmp: i0.ɵɵComponentDeclaration<Card, 'lib-card', ...>`. A consumer's compiler reads the selector, inputs and outputs from that type, so the declarations have to come from ngp's output, not from your source. TypeScript emits them from a program that reads each compiled module in place of its file, for the entry points and what they reach by relative imports: another library that your tsconfig's `paths` map to its source stays an import by name. Rolldown then flattens each entry point's tree into one file with `rolldown-plugin-dts`, the package ng-packagr uses for the same step.
4. **The package.** `package.json`, the nested ones, `.npmignore` and the assets are written with the bundles.

[Decision 135](https://github.com/push-based/vite-plugin-ngp/blob/main/docs/decisions.md#135-build-libraries-with-ngps-partial-mode-in-ng-packagrs-layout) has the reasoning.

</details>

## Limits

- **Next only.** It needs the ngp built from Angular `22.4.0-next.2` or later. On a 22.3 release of the plugin the option doesn't exist.
- **Checked on two small libraries**, on macOS, with the native engine, and the first once with wasm. Not tried: Windows, a large library, and a package published to npm and installed from there.
- **ngp's partial mode is new.** It has one spec file upstream, and Angular's compliance suite doesn't run it yet. Two comparisons with ng-packagr's output, one on each library, are the evidence there is.
- **An import cycle isn't reported.** When an NgModule-declared component's template uses a component whose file imports it back, ng-packagr stops with `NG3003`. This build writes the package, and whether it works depends on the order the two files end up in.
- **`url()` in styles isn't inlined**, as [Styles](libraries#styles) says.
- **`vite build --watch` doesn't watch assets, `package.json` or `ng-package.json`**, as [Watch mode](libraries#watch-mode) says.
- **No output cache.** [`cache`](configuration#cache) doesn't apply: every library build compiles every module.
- **`rolldown-plugin-dts` `0.30.5` is the one version run.** `0.31` asks for a newer Rolldown than Vite 8.3.4 brings, so the plugin accepts `^0.30.0` only.
- **Not read from an app's options:** `fileReplacements`, `budgets`, `polyfills`, `assets`, `i18n`, `ssr` and `entries` do nothing in a library build. A package's assets are the ones `ng-package.json` lists.
