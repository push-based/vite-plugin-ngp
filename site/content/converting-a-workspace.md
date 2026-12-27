---
title: Converting a workspace
description: A generator for Nx and the Angular CLI that moves unit-test targets to Vitest with vite-plugin-ngp, and names every target it left alone.
---

# Converting a workspace

Your specs run through `@angular/build:unit-test`, or `@nx/angular:unit-test` in an Nx workspace. That builder bundles the specs with esbuild and runs the bundle in Vitest, so it never reads a `vite.config`, and the plugin can't compile for it. The `convert` generator reads what each of those targets says and writes the Vitest setup that says the same with the plugin: the config, the setup file, the target or the script, and the packages. The old target is deleted. With `--keepLegacy` it stays under another name instead, so both run on the same sources while you compare.

This page is for you if you have such a target and want it on the plugin. It moves test targets only. `build` and `serve` are still done by hand: [Migrating from ng build](migrating-from-ng-build) and [Migrating inside an Nx workspace](nx) say how. A target on Karma or Jest isn't converted either; [Testing with Vitest](testing) has the setup to write for those.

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
| `--project=<name>` | Converts one project, or several with a comma between the names. The name can also be the first argument: `nx g @push-based/vite-plugin-ngp:convert ui`. Without it, every project with a unit-test target is converted |
| `--keepLegacy` | Keeps each old target beside the new one, as `test-legacy` for a target named `test`. Without it the old target is deleted, and your version control has what it said. `--keep-legacy` under the Angular CLI. See [Keeping the old targets](converting-a-workspace#keeping-the-old-targets) |
| `--skipInstall` | Writes `package.json` and leaves the install to you. `--skip-install` under the Angular CLI |
| `--dry-run` | Nx's and the Angular CLI's own flag: prints the changes and writes nothing |

The report says what it did, per project, and what it didn't:

```text
Converted 2 unit-test targets to Vitest with vite-plugin-ngp:
  - shop, ui: `test` runs Vitest now
Wrote vitest.config.mts, vitest.setup.ts, libs/ui/src/test-setup.ts, nx.json, apps/shop/project.json, libs/ui/project.json.
Run them with: nx test shop.
What to check after a conversion: https://push-based.github.io/vite-plugin-ngp/converting-a-workspace/
```

It has up to three more parts: `Left 2 as they are`, with the reason for each project it didn't touch; `To check`, for what it converted with a difference you should know about; and `Added to package.json`. In `package.json` it changes only the lines it adds or replaces. `vitest` on version 4 moves to 5, which the plugin's setup needs, and so do the packages released with it, such as `@vitest/coverage-v8` and `@vitest/ui`. A package with versions of its own, `@vitest/eslint-plugin` for one, stays where it is.

## What a converted target keeps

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

## In an Nx workspace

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

## In an Angular CLI workspace

Each project gets its own `vitest.config.mts` in its folder and a `test-setup.ts` in its source root, or `test-setup.testbed.ts` where that name is taken. In `angular.json` the `test` target is taken out, with a comment on the lines right above it, and everything else in the file stays as it was. No target replaces it, because the Angular CLI has no builder that runs a command, so the scripts in `package.json` take over:

| Workspace | Scripts |
|---|---|
| One project | `test` is `vitest`, which watches in a terminal and runs once on CI, as `ng test` did. It's `vitest run` where the script was `ng test --no-watch` or the target says `watch: false` |
| Several | `test` runs each project in turn, in `angular.json`'s order: `vitest run && vitest run --root projects/lib`. `test:<project>` runs one and watches |
| A project left on `ng test`, on Karma for one | `test` ends with it, called as the script called it: `vitest run && ng test`, or `vitest run && ng test --no-watch` |

A `test` script that says more than `ng test` is yours and stays. So does one you changed after a run: a later run rewrites the script only while it's exactly what the generator wrote for the projects converted before. A `test:<project>` script that was there stays too, and the report then gives the `npx vitest` command instead of its name. The report names every script of yours that still calls `ng test`, which no longer runs the converted projects, and gives the command that does, such as `vitest run --root projects/lib`.

A later run knows a converted project by the `vitest.config.mts` in its folder, whose first comment names the project. Convert one project, try it, and run the generator again for the rest: the `test` script then runs all of them. One thing is lost with the old target: a project converted alone, whose target said `watch: false`, gets a `test:<project>` script that watches once a second project joins.

## Keeping the old targets

`--keepLegacy` renames each old target instead of deleting it: `test` becomes `test-legacy`, and the new `test` goes in its place. Use it to run the two side by side, on the same sources, before you trust the new one.

- **Nx.** `nx test-legacy ui` runs what `nx test ui` ran before. The default the old target had in `nx.json` moves to `test-legacy` with it, or is copied there while other projects still use it, so the old target resolves to exactly what it was. A project that already has a target named `test-legacy` is left as it is.
- **Angular CLI.** `test:legacy` is `ng run <project>:test-legacy`, or `test:<project>:legacy` with several projects.

Each run decides for the targets it converts, so one project can keep its old target while the rest don't. When every spec passes under the new target and CI runs it, delete the `test-legacy` targets, their default in `nx.json`, and the `test:legacy` scripts. Nothing the generator wrote refers to them, and a later run doesn't need them.

## What it leaves alone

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

## What changes for your specs

The generator aims at the same tests passing. Three things differ from the builder all the same:

- **`fakeAsync` and `waitForAsync` work.** Under `@angular/build:unit-test` 22.4.0-next.1 with Vitest 5.1.2 and zone.js 0.16.4, three of seven specs of a new zone.js app failed with "Expected to be running in 'ProxyZone'". After the conversion all seven passed.
- **Specs aren't type-checked.** The builder type-checks what it bundles. Vitest strips types, so a type error in a spec no longer fails the run; template errors still do. Run `tsc` on the specs in CI: see [Limits](testing#limits).
- **The plugin's own differences from JIT and from `ng build` apply:** [Specs written for JIT](testing#specs-written-for-jit) and [What your sources may need](migrating-from-ng-build#what-your-sources-may-need).

## What it was checked on

- **[large-angular-vite-demo](https://github.com/push-based/large-angular-vite-demo)**, an Nx 24.1 workspace on Angular 22.3 with 708 projects, 202 of them with a `@nx/angular:unit-test` target once its own migration is undone. A dry run took 8.4 seconds on an Apple M4 Max. With `--keepLegacy` the real run converted all 202 and wrote 205 files, and every `project.json` came out byte for byte as the one that workspace's authors wrote by hand, who kept the old targets. Without the flag it converted the same 202 and wrote four files: the config, the setup file, `nx.json` and the one `project.json` whose target had options, since the other 201 targets were `{}` already. The config is the same file either way, and its record is two lines: what most projects set, and the one project that differs. `package.json` wasn't touched: everything was installed. A second real run took 8.5 seconds. With the generated config, `nx run-many -t test` passed all 202 projects, 1,702 spec files and 8,588 tests, in 4 minutes 33 seconds with four projects at a time and Nx's cache off. That run had the old targets kept. Without them the config is the same file, and it was run three times on a machine busy with other work: one, one and five projects failed, each on tests that timed out, and each of those projects passed when run again on its own.
- **A new `ng new` app on zone.js**, with Angular CLI 22.4.0-next.1: the seven specs above, with the old target kept and with it deleted, and in Chromium nine of nine, two of them reading a component stylesheet and the global one through `getComputedStyle`. The old target passed six of the nine there.
- **By hand:** the Angular CLI 22.3.2 and Nx 24.2.1, with `--dry-run`, one project and then the rest; and Nx 24.1.1 with `@nx/vitest` registered, where the project graph loads after the conversion and a second run changes nothing. The repo's tests run the generator through Nx 23.3's CLI and through a stand-in for the Angular CLI's tree, then run the converted specs. Configs the generator wrote were run through Prettier 3.6 with six sets of options, and each still counted as unedited in the next run.

Not checked: Windows, happy-dom, and the install step under pnpm and Yarn. Browsers were run through Playwright's Chromium only.
