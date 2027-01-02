---
title: How it works
description: What vite-plugin-ngp does between Vite's request for a module and the compiled Angular code it returns.
---

# How it works

Every dev server built on Angular's compiler compiles your whole program before it serves a single module. vite-plugin-ngp compiles each file when Vite asks for it, and only that file. This page explains how, for anyone who wants to know what the plugin does before trusting it with an app.

## Why per-module compilation was impossible before

ngc, the compiler behind `ng serve` and `ng build`, can't compile one file until it has built a TypeScript program of the whole project and analyzed every decorator in it. So every tool built on ngc works around Vite instead of with it. `ng serve` runs esbuild and uses Vite only to serve the output. `@analogjs/vite-plugin-angular`, by default, compiles the program up front from disk and returns that output whatever code Vite passes to its transform. [Compared with alternatives](comparison) puts the two next to Analog's per-file `fastCompile`, Analog's ngp mode and `@oxc-angular/vite`.

ngp, which Angular merged on 8 October 2026, splits the compiler in two. A Rust analyzer, built on [oxc](https://oxc.rs), reads decorators and resolves references across files, and it answers per file, on demand. Angular's existing template compiler, in TypeScript, then generates the code. For each file ngp returns plain TypeScript with the decorators compiled away, which is exactly what a Vite transform should return.

## Compiling one module

When the browser asks for a `.ts` file, Vite hands its code to the plugin's `transform` hook. The plugin runs before Vite's own TypeScript transform, and it:

1. Tells the analyzer about the code, if it differs from what the analyzer last saw. Another plugin may have changed it on the way. Code Vite read before your latest save is left out, as the next section explains.
2. Calls ngp's `processFile` for that one file, in optimize mode.
3. Returns ngp's TypeScript and a source map. Vite's transform then strips the types, as it does for any TypeScript file. A `vite build` with `build.sourcemap` off gets no map: nothing would read it.

Files without Angular decorators come back unchanged. One compiler lives as long as the dev server, so nothing is analyzed twice.

A build is the exception. For the next rebuild, ngp fingerprints every file's inputs and keeps every file's output, so it can reuse what an edit didn't touch. `vite build` compiles each module once and closes its compiler, so the plugin turns that off there, with ngp's `incremental: false`. The dev server and Vitest keep it. On a GitHub runner, the 5,000-component generated app built in 46.9 s and peaked at 5.78 GB with it off, against 52.0 s and 6.11 GB for 0.4.7, and in 39.3 s and 4.09 GB against 40.3 s and 4.30 GB with `typeCheck: false` (medians of 3 builds each in [one run](https://github.com/push-based/vite-plugin-ngp/actions/runs/48828547694); [decision 104](https://github.com/push-based/vite-plugin-ngp/blob/main/docs/decisions.md#104-turn-ngps-incremental-compilation-off-in-a-build-that-runs-once)).

`vite build --watch` builds again when you save a component's `.ts` file, its template, its `styleUrl` file, or a file one of its styles reads, such as a Sass partial. Each of those builds [compiles only what changed](how-it-works#a-repeated-build-compiles-only-what-changed).

### A production build compiles on several threads

ngp's analyzer is Rust and uses every core. Its code generation is Angular's template compiler, in JavaScript, and Vite asks for modules one at a time. So a large build used to spend most of its time on one core.

Since 31 December 2026, `vite build` compiles the whole program before Vite asks for any of it:

1. The analyzer goes through the program your `entries` import, and hands out files as it finishes them.
2. Compile threads take those files and write each one's type-check block. They share the one analysis. A build starts with one thread and adds another for every 500 modules that wait, up to half the machine's cores and never more than eight.
3. TypeScript checks your templates and code.
4. Vite bundles. The transform hook hands out what's compiled, and the browser and the server bundle take the same modules.

In a program of more than 1,000 files those steps run one after the other. Each uses the whole machine, and the memory of one is free before the next starts. A type error also stops the build before Vite bundles anything. In a smaller program Vite gets each module as soon as it's compiled.

More threads don't help. Each loads Angular's compiler and runs it cold, and the analyzer, TypeScript and Rolldown want the other cores. On a GitHub runner with 4 cores, a second thread took a build of 5,100 TypeScript files from 25.4 s to 23.8 s, and four threads took it back to 24.7 s. An app of 550 files built fastest on one (medians of 5 builds each, [run 52904048864](https://github.com/push-based/vite-plugin-ngp/actions/runs/52904048864)).

The analyzer has threads of its own, one for each core and never more than four. Its threads look up files in one shared table, and beyond four they mostly wait for each other. On a laptop with 16 cores, keeping to four took a build of [Ever Gauzy](benchmarks-ever-gauzy), 1,162 components in NgModules, from 15.3 s to 12.3 s, and from 112 seconds of processor time to 52. Apps of standalone components took as long as before.

What it saves, against the same version without it, on one runner per app (4 cores, medians of 5 builds, [run 52911752321](https://github.com/push-based/vite-plugin-ngp/actions/runs/52911752321)):

| App (TypeScript files) | Full build | Repeated build |
|---|---|---|
| paperless-ngx (250) | 12.2 → 11.5 s | 9.0 → 8.0 s |
| squidex (546) | 10.0 → 8.4 s | 6.7 → 5.3 s |
| kavita (914) | 8.2 → 6.5 s | 4.9 → 3.1 s |
| super-productivity (1,597) | 15.2 → 13.5 s | 11.9 → 9.6 s |
| bitwarden (5,128) | 29.0 → 24.0 s | 21.0 → 17.8 s |

- **A repeated build gains the most.** Its modules come out of the [output cache](how-it-works#reusing-output-between-builds), type-check blocks included. It's quicker still since: it now [compiles only what changed](how-it-works#a-repeated-build-compiles-only-what-changed), which these numbers don't have.
- **A small app gains the least.** Starting a thread and loading Angular's compiler in it takes a larger share of its build.
- **The memory comes back too.** On Linux the plugin asks the system to take back what the analysis held. Without that, OpenProject's build peaked at 4.9 GB and now peaks at 3.4 GB, bitwarden's at 4.8 GB and now at 4.0 GB. Both build as fast as before, within 2% ([run 52912389024](https://github.com/push-based/vite-plugin-ngp/actions/runs/52912389024)).

Your output is the same. A module that another plugin changed before this one sees it is compiled again from the changed code, and type-checked as changed.

<details>
<summary>When a build compiles on one thread, as before</summary>

- **With [`engine: 'wasm'`](configuration#engine).**
- **On a machine with fewer than four cores.** Nobody has measured it there.
- **With [`entryOnlyTsconfig: false`](configuration#entryonlytsconfig), and in a library build.**

</details>

### A repeated build compiles only what changed

The output cache names an entry by the analyzer's result for the module, so to find one, a build had to analyze your whole program first. Since 31 December 2026 a build that compiles on several threads keeps a second thing: for each module, a hash of every file its compiled code can follow from. The next build works those hashes out again, which takes no analysis, and compiles only the modules whose hash is another. Vite gets the rest straight from the cache.

What makes a module compile again:

- **An edit to the module,** its template, or a stylesheet or Sass file it uses.
- **An edit to something it imports,** directly or through other files, that another file could notice: a selector, an input, a type, a constant. A comment, a layout change, the body of a method, a template or a style in an imported file isn't noticed, except for its `<ng-content>` tags.
- **An edit to an NgModule that declares it,** or to anything that NgModule imports.

Six open-source apps, built on GitHub runners with 4 cores, with and without it in turns on one machine ([run 52935737889](https://github.com/push-based/vite-plugin-ngp/actions/runs/52935737889)). Each had its output cache from the build before, in both columns:

| | Nothing changed, before | Now | One template edited, before | Now |
|---|---|---|---|---|
| openproject | 16.9 s | 13.0 s | 16.7 s | 14.6 s |
| bitwarden | 15.7 s | 13.9 s | 15.9 s | 14.5 s |
| super-productivity | 8.3 s | 7.9 s | 8.6 s | 8.0 s |
| paperless-ngx | 6.3 s | 6.2 s | 6.3 s | 6.3 s |
| squidex | 4.3 s | 3.8 s | 4.3 s | 4.1 s |
| kavita | 3.3 s | 2.9 s | 3.4 s | 3.0 s |

Medians of 5 builds, and of 4 for openproject with nothing changed: tsrs stopped the fifth with a type error that isn't there, which it [does now and then](type-checking#checking-with-tsrs).

- **The larger the app, the more it saves.** In a demo of 26,000 files, a build after an edit to one page takes 48% of a full build's time. Before, it took 63%.
- **A first build is no faster.** It has the hashes to make on top, and that didn't show in the times of these six.

`vite build --watch` works the same way since 1 January 2027. Each save starts a build that takes the unchanged modules from the one before. On a GitHub runner with 4 cores, a demo of 26,000 files builds again in 14 s instead of 61 after an edit to one page's template or class, and its first build takes 49 s instead of 97 (medians of 10 saves of each kind and of 2 first builds, [run 53147831279](https://github.com/push-based/vite-plugin-ngp/actions/runs/53147831279)). Between builds it holds 2.1 GB instead of 7.6. With `ssr`, the browser and server bundles rebuild separately, and only the browser's build checks types.

TypeScript still checks the whole app each time, and Vite bundles all of it, so those two are most of what's left of a repeated build.

- **It's careful, so an app of NgModules gains less from an edit.** Change the selector of a component in a large NgModule and every component that module declares compiles again, needed or not. When more than a tenth of the app has to, the build goes back to compiling the whole program on threads, with the output cache.
- **A file that changes while a build runs** makes that build keep nothing of this, and the next one compiles the program again.
- **In CI it helps when the cache directory is restored,** as the output cache does. A fresh checkout gives every file a new date, so the build reads them all again to see that nothing changed.
- **[`cache: false`](configuration#cache) turns it off** with the rest of the cache. So does everything that makes a build [compile on one thread](how-it-works#a-production-build-compiles-on-several-threads).

### Analyzing ahead of the transforms

Since 21 December 2026 a build on the native engine also analyzes its program ahead of its transforms. Where a build compiles on several threads that's the first step above, and what follows is about the builds that don't. A transform asks the analyzer for its file's metadata with a synchronous call, so a build used to analyze its program one file at a time on Node's main thread, between the transforms that waited for it. Now the plugin starts the analyzer's whole-program pass when it creates the compiler, on the analyzer's own threads, and nothing waits for it. A transform whose file the pass hasn't reached analyzes the file itself, as before, and one that has to send the analyzer other code than the disk holds, because another plugin changed it, waits for the pass to finish. Until 31 December 2026 it cancelled the pass, and a build could hang there.

Measured on a GitHub runner with 4 cores, with the pass behind a switch on a throwaway branch so that both ran in one job, medians of 7 builds:

| | 1,000 components | 5,000 components |
|---|---|---|
| `typeCheck: false`, without the pass | 8.41 s, 1.20 GB | 25.1 s, 4.18 GB |
| `typeCheck: false`, with it | 8.12 s, 1.23 GB | 23.5 s, 4.29 GB |
| Type-checked, without the pass | 6.38 s, 1.49 GB | 32.1 s, 5.31 GB |
| Type-checked, with it | 6.32 s, 1.53 GB | 31.0 s, 5.43 GB |

- **Without the type-check, the 5,000-component build is 6% faster,** and every build with the pass beat every build without it ([run 50812607442](https://github.com/push-based/vite-plugin-ngp/actions/runs/50812607442)). At 1,000 components it's 3%, with the samples overlapping.
- **Type-checked, it's 4% at 5,000 components and nothing at 1,000** ([run 50815207618](https://github.com/push-based/vite-plugin-ngp/actions/runs/50815207618)). That run was noisy: the pass won 6 of its 7 rounds at 5,000 components, and the two sets of samples overlap.
- **It costs about 0.1 GB of peak memory** at 5,000 components.
- **The two pairs ran on different runners,** so compare within a pair, not one pair with the other.

The pass runs only where it was measured to help or can: on the native engine, since the wasm engine would run it on Node's own thread; with `entryOnlyTsconfig` on, which is the default, so the program is the files the build asks about anyway; and on a machine with four or more cores, because nobody has measured it on fewer. Set `DEBUG=vite-plugin-ngp` to see how many files it got through. The bundle is the same with and without it.

The plugin always uses ngp's **optimize mode**, in development and in production. ngp's other mode, local, compiled 745 of 1,089 modules differently when they were compiled one at a time: components lost `ChangeDetectionStrategy.OnPush`, which changes how an app behaves at runtime. Optimize mode matched a full build for every module.

## Handling an edit

When a file changes, the plugin sends the new content to the analyzer. The analyzer answers with every file whose output may have changed. The plugin drops those files from ngp's cache and invalidates them in Vite's module graph. Vite then asks again for the ones the page still uses.

Adding, renaming and deleting files works the same way. The analyzer finds a new file through the import that adds it. A rename from `child.ts` to `Child.ts` is the exception on macOS and Windows, which take both for one file: the analyzer keeps the first name for good, so the plugin restarts the dev server. When you delete a file, the plugin tells the analyzer it's gone and recompiles everything that imports it. An importer that still uses the file fails with an error, and recovers when the file is back. If a component's `templateUrl`, `styleUrl` or `styleUrls` points at a file that doesn't exist, the plugin reports `NG2008: Could not find template file` or `Could not find stylesheet file`, as `ng build` would. ngp on its own would compile it to an empty template, or to a reference to the missing stylesheet.

Two kinds of edit can leave the analyzer's list short: one to an NgModule or to something it's made of, such as a list of its components, and several at once with new or deleted files among them, as after a `git switch`. The plugin then looks at every module the page has, 300 ms after the last edit, and compiles those again that the analyzer should have named and didn't. If there are any, the page reloads once more. In Vite's bundled dev mode the dev server restarts instead.

The Angular CLI's path runs a "delta" pass after each edit, which streams every file in the program again: 465 ms at 5,000 components. The plugin skips it, because Vite's module graph already knows which modules the page still uses.

A transform can carry code from before a save: Vite read the module, you saved, and only then did the transform run. Sending that code to the analyzer would undo your save for every component compiled before the file's next transform. So the plugin notes when Vite read each module, and a transform of a module read before the latest edit leaves the analyzer alone, unless its code is what's on disk now. Vite throws that transform's result away anyway, because your save invalidated the module while it ran, and compiles it again.

### Keeping edits cheap in large apps

After every update, ngp's analyzer reloads its tsconfig and walks the whole source tree to re-expand the `include` globs. At 5,000 components that made a one-line edit cost 172 ms. So the plugin gives the analyzer a generated tsconfig that extends yours and lists only the entry points. The analyzer finds every other file by following imports, and the same edit costs about 1 ms, with identical output. Turn this off with [`entryOnlyTsconfig: false`](configuration).

### Analyzing only what the page asks for {#analyzing-only-what-the-page-asks-for}

To compile a directive or a pipe, the analyzer has to know which NgModule declares it, and any file of your app could hold that NgModule. Left alone, it analyzes every file your entries reach as soon as the page asks for its first directive, and keeps the result in memory until you stop the server. On an app with thousands of files, of which a page loads a few hundred, that was a large part of a restart, and most of the memory.

Only a file that imports `NgModule` can declare one. So before it analyzes anything, the plugin follows the same imports the analyzer would, and reads from each file only what it imports. That finds the files with NgModules, and the analyzer then looks in those and in what they import. It's the same answer from fewer files: your output doesn't change, whether your app has NgModules or not. An edit that adds an NgModule, removes one or moves a component to another one counts from the next compile, as before.

What the plugin read is kept in Vite's cache directory, with the file each import led to. The next start checks which files and folders changed, and follows the imports again only if one of them could lead somewhere else, such as a new `paths` entry or a package you updated. It does that as the server starts, while your browser is still opening the page. It takes a very large app to notice. On a GitHub runner with 4 cores, a demo of 26,000 files paints in 2.44 s instead of 2.79 s the first time you restart its server ([run 53078913958](https://github.com/push-based/vite-plugin-ngp/actions/runs/53078913958)). Six open-source apps showed no difference on those runners.

A first start reads your own files and leaves your libraries' type declarations for later. The plugin reads those only to recognize, after a restart, what it can serve from its cache, and no page waits for that. It reads them once the server is quiet, or before your first edit.

<details>
<summary>When the whole program is analyzed after all</summary>

- **In `vite build`**, which compiles every file anyway, and in a library build.
- **With [`engine: 'wasm'`](configuration#engine).** It works as it did before.
- **By the dev server's type-check, when your tsconfig's `include` selects the whole app.** The check needs a type-check block for every file the tsconfig selects, so after the first one the analyzer holds them all, as it did before. The page doesn't wait for it: the check starts once the server is quiet, and the files are analyzed on the engine's own threads. A tsconfig that lists only `src/main.ts` in `files` keeps the memory low, and so does [`typeCheck: false`](configuration#typecheck).
- **When most of your app hangs off NgModules.** The analyzer reads what an NgModule's file imports, and in an app built from NgModules that's nearly everything. [The next section](how-it-works#editing-a-component-that-an-ngmodule-declares) says what the plugin does for those apps.

Under Vitest it matters only with [`entryOnlyTsconfig: false`](configuration#entryonlytsconfig) or `entries`. Without either there's no program to go through, and each spec's imports are analyzed as they come.

</details>

### Finding the packages to bundle ahead {#finding-the-packages-to-bundle-ahead}

Before the first page of a cold start can load, Vite has to know which packages your app uses, because it bundles them ahead of time. It finds out by crawling your app from `index.html`, and for each import of each file it asks JavaScript where that import leads. In a large app the crawl is most of a cold start.

The plugin has just followed the same imports, on the engine's threads, to find your NgModules. So it answers Vite's crawl from that: in place of a TypeScript file's code, Vite gets the list of its imports that lead out of the program, to a package, an alias or a file that isn't TypeScript. Vite resolves those itself, and decides what to bundle as it always does. On GitHub runners with 4 cores, the first page of a cold start came 23% sooner on kavita, 21% on bitwarden and 10% on paperless-ngx, with no clear difference on three other open-source apps.

It also names what Vite's crawl can't see. A library's main entry point is often only a list of others: `@ng-bootstrap/ng-bootstrap` re-exports `@ng-bootstrap/ng-bootstrap/nav` and the rest. Angular's compiler imports what a template uses from where it's declared, so the page asks for entry points your code never mentions, and Vite would bundle everything a second time, and may reload the page. The plugin adds the entry points a library's main one re-exports from the start. It adds your [`polyfills`](configuration#polyfills) too: the plugin imports those itself when it serves your entry file, so your code doesn't name them either.

<details>
<summary>When Vite crawls the app itself after all</summary>

- **With [`engine: 'wasm'`](configuration#engine),** where the plugin doesn't follow your imports.
- **For a file with `import.meta.glob` or a `require()` call,** which only Vite can answer. It reads that file, and goes on from there.
- **For everything that isn't TypeScript.**

A restart with Vite's cache in place doesn't look for packages at all, with or without the plugin.

</details>

### The first page compiles on a thread {#the-first-page-compiles-on-a-thread}

A dev server with an empty cache has everything still to do when your browser asks for the page. It links the Angular libraries that Vite bundles ahead, and compiles each module the page imports. Both are JavaScript, and both used to run on the one thread that also answers the browser.

Since 1 January 2027 another thread does that work, or two on a machine with 8 cores or more. They read the server's own analysis, as [a build's threads](how-it-works#a-production-build-compiles-on-several-threads) do. When they have enough waiting, the server's thread compiles as well. They end once the page is there and the server has been quiet for three seconds, or with your first edit. A restart finds the page in [the cache](how-it-works#a-restarted-dev-server) and starts none.

On GitHub runners with 4 cores, medians of 7 cold starts, with the runner and the browser on the same cores ([run 53060984989](https://github.com/push-based/vite-plugin-ngp/actions/runs/53060984989)):

| App | First paint | App shown | Memory once shown |
|---|---|---|---|
| squidex | 5.22 → 4.78 s | 6.28 → 5.83 s | 1,554 → 1,674 MB |
| paperless-ngx | 5.42 → 4.73 s | 5.43 → 4.74 s | 1,117 → 1,279 MB |
| kavita | 6.03 → 5.39 s | 6.99 → 6.02 s | 1,466 → 1,699 MB |
| openproject | 11.62 → 10.32 s | 11.91 → 10.62 s | 3,428 → 3,456 MB |
| super-productivity | 13.37 → 11.65 s | 14.95 → 13.26 s | 2,630 → 2,835 MB |
| bitwarden | 5.75 → 6.12 s | 17.30 → 15.91 s | 3,126 → 3,349 MB |

- **More cores gain more.** On an M4 Max, where two threads run, the start page's modules of four of these apps were all served 29 to 36% sooner.
- **Bitwarden paints its spinner later, and its page sooner.** The spinner waits for the stylesheet, which Tailwind makes on the server's thread, and the app's modules now reach that thread earlier.
- **It takes 8 to 18% more processor time.** A thread loads Angular's compiler again and runs it cold.
- **Not everywhere.** A machine with fewer than four cores, `engine: 'wasm'` and the server's side of an app with [`ssr`](server-rendering) work as they did before.

### Editing a component that an NgModule declares

A component in an NgModule can use everything the module declares and imports, so the analyzer answers an edit to one of them with all the others: each has the edited class on its list, and the class has moved. In an app built from NgModules that can be hundreds of files, for a method you added to one component.

Most of those files compile to what they were. So before the plugin invalidates them, it compares what the analyzer knows about each one with what it was compiled from last time. Only the files with a difference that can reach their output are compiled again. A new input, another selector or a renamed output does that. A line that moved, a method's body or a new method doesn't.

Everything is still compiled again when you change the edited component's template, because Angular checks what other templates put into its `<ng-content>` slots. The NgModule's own file always is, and so is any file that last compiled with a warning or an error. This runs with the native engine.

Those components also share their lists in memory. The same few thousand declarations used to come back from the analyzer with file after file.

On [OpenProject](https://github.com/opf/openproject), whose frontend is built from NgModules, a class edit took 8.6 s until every module of the start page was served again, and now takes 1.1 s. A cold start of the dev server went from 11.6 s to 7.0 s, and from 6.6 GB of memory to 4.6 GB. Those are from one Mac, two runs each. Since then the engine also reads each module's list on threads of its own instead of on Node's, so modules your browser asks for together are read together. On GitHub runners with 4 cores that shows openproject's start page in 9.7 s instead of 10.8 s after a restart, and in 17.5 s instead of 19.0 s with no cache. Five other open-source apps, with shorter lists, changed by 2% or less after a restart ([run 53017681954](https://github.com/push-based/vite-plugin-ngp/actions/runs/53017681954)). Modules that use the same component ask for its file at the same time, and since then they share one answer. That took openproject's processor time from 12.2 to 11.6 s after a restart, and from 27.0 to 25.3 s with no cache ([run 53031732076](https://github.com/push-based/vite-plugin-ngp/actions/runs/53031732076)).

### What a dev server doesn't load

ngp needs `@angular/compiler`, but not `@angular/compiler-cli`, which brings TypeScript. The plugin has a few questions of its own that the two answer, and a dev server doesn't hold them for that:

- **What your tsconfig says.** A separate process reads it and exits. The plugin asks again when that file, or one it extends, changes, and when a file is added or deleted. The compiler options are also kept in Vite's cache directory, so a restart doesn't wait for that process while those files are the same.
- **Whether an edit to a `.ts` file can be applied in place.** Vite's parser reads both versions.
- **Linking a library.** Angular's linker is part of compiler-cli, but has an entry of its own that needs no TypeScript.
- **Placing a type error in a template.** This one does load both, the first time there's an error to place.

On an app of 26,000 modules, on a Mac, that's about 70 MB of the 2 GB a dev server takes.

## Component HMR

In the dev server, ngp compiles each component with the same HMR code the Angular CLI's compiler adds. When you edit a component's external template, or only the inline `template` or `styles` in its `.ts` file:

1. The plugin asks ngp for that component's update module, strips its types, and stores it.
2. It sends `angular:component-update` over Vite's HMR channel.
3. Angular's runtime fetches the update from `/@ng/component?c=<id>`, which the plugin serves, and swaps the new template into the running component.

A save can also land while the page is still loading, after the browser fetched the component and before the component listens for updates. So a page that loads asks the server once, over Vite's websocket, which updates it holds, and a component on that list fetches its own. Under `ng serve` every component sends a request of its own at load.

Once a browser tab compiles that component's file again, which a reload does, the new code already contains the edit, and a page that loads from then on gets no update. A tab that was told of the update before can still fetch it. With [`ssr`](server-rendering), the server compiles the file too, for its next render; until 22 December 2026 that compile deleted an update the browser hadn't fetched yet, and the edit was lost without a reload ([#258](https://github.com/push-based/vite-plugin-ngp/issues/258)).

The page keeps the module it loaded, patched. So a module it imports later, like the component of a lazy route you open for the first time, imports that same copy, under the same URL, and the next full load compiles the file with the edit. Until 31 December 2026 the plugin marked the file the way Vite marks an HMR update, which makes Vite add `?t=` to every later import of it. A lazy route then ran the file a second time, with NG0912 on the console, and later edits reached only one of the two copies until a reload ([#281](https://github.com/push-based/vite-plugin-ngp/issues/281)).

The component keeps its state: a counter at 2 stays at 2 while its heading changes. If the runtime can't apply an update, it says so, and the plugin reloads the page.

Several components can share one template file. DSpace's themes do: a theme's subclass points its `templateUrl` at its base class's template, and each class compiles it on its own. An edit to the file updates every one of them that a page has loaded, and if one can't take it, the page reloads. Until 2 January 2027 only one got the update, and which one could change from edit to edit.

A stylesheet built from your templates is updated with them. Tailwind, through `@tailwindcss/vite` or `@tailwindcss/postcss`, lists every file it scans for class names as a dependency of the stylesheet that imports it, so a class you use for the first time gets its CSS when you save the template or the component's `.ts` file, with no reload. That holds for a global stylesheet, which Vite updates, and for a component's own [`styleUrl` stylesheet](styles#in-the-dev-server), whose `<link>`s the plugin reloads. Until 31 December 2026 the plugin left those stylesheets out of an in-place update, and the element had the class but no style until a reload ([#282](https://github.com/push-based/vite-plugin-ngp/issues/282)).

The template goes first. Tailwind makes its CSS on the same thread that serves the page, and in a large app that takes longer than everything else about the edit. So the plugin tells the browser about the stylesheet once it has fetched the new template, or after 100 ms if no page does. A class you use for the first time has no style until its CSS is there, which takes about as long as it did. On GitHub runners with 4 cores, a template edit on [bitwarden](https://github.com/bitwarden/clients), with HMR on, is on the page in 102 ms instead of 874 ([run 53032741666](https://github.com/push-based/vite-plugin-ngp/actions/runs/53032741666)).

Only stylesheets get this. A module that isn't a stylesheet and watches a component's `.ts` file, as a plugin can ask Vite to, hears nothing of an edit that updates the component in place. One that watches an external template reloads the page.

The `<id>` is the component's file and class name, the way Angular's compiler writes it into the compiled component: the path from the folder that holds your tsconfig for a file inside it, and the file's full path for one outside, like `libs/ui` next to `apps/landing` in a monorepo. With [`workspaceRoot`](configuration#workspaceroot) it's the path from the workspace root for both. Either way both update in place. Vite only watches its `root`, and a file outside it once Vite loads it as a module. ngp reads templates itself, so Vite never loads them: the plugin adds each component's `templateUrl` file outside the root to Vite's watcher when it compiles the component. Before 4 December 2026 it didn't, and an edit to a library's template did nothing until your config added the folder with `server.watcher.add()`.

For a `.ts` edit, the plugin decides with the same rules as the Angular CLI's dev server. It compares the file before and after the edit, as text. If the only difference is inside the `template` or `styles` value of a component's decorator, those components update in place. In a file with several components, only the ones you edited update. Any other difference reloads the page: a new entry in `imports`, a changed `selector`, an input, a method, an import or a constant at the top of the file. An update can't bring in code the running page doesn't have yet, so those need the reload.

The comparison is strict, and that's deliberate. It doesn't try to tell a harmless change from a real one, so reformatting a method reloads too. Two cases update in place under `ng serve` and reload here: a template kept in a constant outside the decorator, which is a top-level change, and an edit to `templateUrl` or `styleUrl`.

Edits and requests overlap: you save again while an update is being made, or the browser asks for a file before the watcher has reported the save. The last save wins. An update that took longer than a later one for the same component isn't sent. A page that asked for a file just before you saved it reloads once it has the older code, and so does a page that failed to compile, when you repair the file it depends on. One case isn't covered: a file that another plugin rewrites before this one sees it. What that plugin made of the text from before your save doesn't fit what the analyzer knows of the new one, so that one request can fail, or get code that doesn't run. The page reloads all the same, and the next request is right.

If one save changes both a component's template and its `.ts` file, and the `.ts` change needs a reload, the page reloads once, without trying the template update first. The new template may use a field the running class doesn't have yet. If the `.ts` change only touched inline templates or styles, both update in place. An update goes out at once if its template reads only members the page already has: the ones the class names, and the ones the component's templates on the page read before, such as an inherited member. One that reads any other is held until 50 ms after the template was written, by its modification time, to see whether the `.ts` file changed too. Before every update the plugin compares the class the page last loaded with the latest one on disk, so it doesn't matter in which order, or how far apart, the watcher reports the two files.

### Components an NgModule declares

An update swaps in a new template, and the new template may use a component the old one didn't. Angular keeps the list of what an NgModule's component can use across updates, so for HMR its compiler puts everything on that list up front: the module's other declarations and whatever the modules it imports export, with an import of each one's file. Two components of one NgModule then import each other.

`ng serve` bundles the app, and in a bundle that's harmless. Vite's dev server hands the browser each file as its own ES module. Of two files that import each other, the one the page asks for first runs second, and the other reads its class before the class exists. Until 9 December 2026 an app with two components in one NgModule showed an empty page and `Cannot access 'AComponent' before initialization`, and needed `hmr: false` ([#198](https://github.com/push-based/vite-plugin-ngp/issues/198)).

Now the plugin compiles such a component without the list and without those imports. The NgModule's file holds the list once, and hands it to every component the module declares when the file runs, through the call Angular's own compiler emits for a component whose imports would close a cycle (`ɵɵsetComponentScope`). Standalone components keep their own lists. Builds, Vitest, server environments and `hmr: false` have no HMR code, and compile as before.

The dev server also sends less. With 300 components in one NgModule, each of them carried 300 references and imports. On a generated app of that shape the dev server's output for the page went from 8.6 MB to 1.0 MB, and transforming it from 4.7 s to 2.5 s. [Decision 98](https://github.com/push-based/vite-plugin-ngp/blob/main/docs/decisions.md#98-with-hmr-give-an-ngmodules-components-their-scope-from-the-ngmodules-file) says how that was measured.

One case is left. A component has its list once its NgModule's file has run. Code that imports a component's file on its own, like `await import('./help-dialog.component')`, can render it on a page where nothing has imported the NgModule's file yet. The component then shows with its child components empty. Angular says nothing about that, so the plugin warns in the browser console and names the component. `ng serve` and `hmr: false` don't have this gap. [Troubleshooting](troubleshooting#ngmodule-not-loaded) has the ways out.

## Vite's bundled dev mode {#bundled-dev-mode}

Vite can bundle your app in the dev server too, instead of sending the browser a file for every module. It's experimental, and Vite's own setting turns it on:

```ts
export default defineConfig({
  experimental: {bundledDev: true},
  plugins: [ngp()],
});
```

The plugin needs no option for it. It pays off in a large app, because the browser loads a few chunks instead of thousands of modules. On a GitHub runner with 4 cores, a demo of 26,000 files does this, as medians of nine rounds:

| | Without | With `bundledDev` |
|---|---|---|
| First page, empty cache | 3.14 s | 2.69 s |
| First page after a restart | 1.72 s | 1.28 s |
| A class edit, until the reloaded page shows it | 465 ms | 282 ms |
| A template edit | 21 ms | 33 ms |
| Memory after the edits | 411 MB | 612 MB |

So you trade 200 MB, and 12 ms on a template edit, for faster starts and reloads. We haven't timed a small app, which has fewer modules to load in the first place. The template edit was timed before the plugin began to compile the component once more for its errors (below), and we haven't timed it again.

Edits do what they do without it:

- **A template, a stylesheet, an inline `template` or `styles`** updates in place, and the component keeps its state. So does a Sass partial that one of them uses.
- **Any other `.ts` edit** reloads the page, with the edit in the bundle.
- **A template edit with an error that only a compile finds**, such as an element that nothing declares (NG8001), doesn't update in place. The component's file is compiled again, and the error shows in the terminal and in the browser's overlay, as it does for any file. The plugin compiles the component once before each in-place update to find out. A warning is printed, and the edit still updates in place.

What's different is underneath. Vite calls no plugin about an edit in this mode, and serves no single files. Rolldown, which makes the bundle, has a hook of its own for edits, and the plugin turns it on. Component stylesheets are compiled as part of the bundle, and a middleware of the plugin's hands them to the `<link>`s that Angular adds.

Six limits:

- **No [`ssr`](server-rendering).** Vite bundles only the browser's side, and the page a server renders would ask for files nobody serves. The plugin stops with a message.
- **Nothing can ask for a single file.** A page that a backend writes, with a script tag for `/src/main.ts`, doesn't load, and neither does what a plugin in your config fetches from `/@fs/`. Of six open-source apps we ran in the mode, these stopped two: openproject's page comes from Rails, and bitwarden's config loads its WebAssembly that way. Squidex, kavita, paperless-ngx and Super Productivity ran as they do without it.
- **A reload can show an edited template a moment late.** An edit that updated in place isn't in the bundle until the component's `.ts` file changes too. After a reload the page starts with the older template and gets the update again right away.
- **A page that loads while a file doesn't compile keeps the overlay after the repair.** Vite builds the whole bundle for that page, and the build fails. Once you repair the file the bundle is right, but Vite 8.3.4 sends that page nothing, so reload it. A page that was open before the error gets the repair as any edit.
- **Use Vite 8.4.6 or newer if you can.** With Vite 8.3.4, a lazy route fails to load when `base` isn't `/`, and a `url()` in a component stylesheet loses what follows a `#`, such as the icon's name in `sprite.svg#icon`. Both work in 8.4.6.
- **It's Vite's experiment.** Vite and Rolldown change this mode from one release to the next. The plugin's test runs on the Vite version the repo is pinned to, and was run by hand on 8.4.6 and 8.5.0-beta.0. If Rolldown stops asking the plugin, a template edit reloads the page instead of updating it. Rolldown reports no edit that's saved while it builds the whole bundle, as it does when the server starts, so the plugin asks it for one more build and reloads the page. It asks through a part of Vite that isn't public. If a later Vite moves that part, such an edit waits for your next save. A Sass partial that's saved during that build waits for it already.

## Component stylesheets

ngp compiles with `externalRuntimeStyles`, so it leaves `styleUrl` files out of the component and lists their paths instead. The plugin hands those files to Vite's CSS pipeline, which runs Sass and PostCSS on them like on any stylesheet, and then applies Angular's view encapsulation to Vite's output with Angular's own code.

In the dev server, each stylesheet is a `<link>` the runtime adds, and an edit reloads only that `<link>`, so the component keeps its state. In builds, each stylesheet is compiled, scoped and inlined into the component's JavaScript. [Component styles](styles) has the details and the differences from the CLI.

Inline `styles` stay with ngp, which scopes them and writes them into the component. ngp takes them from what its analyzer reports for the file, not from the decorator's text. The plugin processes each one with Vite first, as CSS or in the language [`inlineStyleLanguage`](configuration#inlinestylelanguage) names, and hands ngp the result in that report. So PostCSS and Sass work there too, and the source is never rewritten. [`processInlineCss: false`](configuration#processinlinecss) leaves plain CSS out of it. A partial an inline style uses isn't a module Vite knows, so the plugin remembers which components read it, and an edit to it sends each of them an update module, as a template edit does.

## Pages on another origin {#pages-on-another-origin}

Some pages aren't served by the dev server that serves their code. A browser extension's popup under [WXT](https://wxt.dev) is at `chrome-extension://<id>/popup.html` and loads its scripts from `http://localhost:3000`. A page your own backend renders, with a `<script>` pointing at Vite, is the same case. What works there depends on what each URL is resolved against:

| What the page loads | Resolved against | On another origin |
|---|---|---|
| Your modules, lazy chunks and pre-bundled dependencies | The module that imports them | Works |
| A component's update after a template edit, `/@ng/component` | The component's module: Angular's runtime builds the URL from `import.meta.url` | Works |
| The listener for stylesheet edits | The component's module, which imports it | Works |
| Component stylesheets | The page | Needs `server.origin` |
| The type-check overlay's script | The page, which carries the tag | Needs `server.origin`, and a page that went through Vite's HTML transform |
| `src` and `href` you write in a template | The page | Yours to serve. The plugin leaves them as written |

So everything that is JavaScript follows the dev server by itself, and the two URLs the page resolves need Vite's [`server.origin`](https://vite.dev/config/server-options#server-origin), the setting Vite has for the URLs it generates in dev. WXT sets it. With it, the plugin writes those two URLs as `server.origin` + [`base`](https://vite.dev/config/shared-options#base) + name. [Component styles](styles#pages-on-another-origin) has the details for stylesheets.

A page on the dev server's own origin isn't affected: there both URLs stay as they are without `server.origin`, in the browser and in server-rendered HTML.

The Angular CLI has nothing to compare with here. `ng serve` always serves the page itself and drops `deployUrl` in the dev server. By default it has no stylesheet URLs at all, because component styles are in the JavaScript; with `NG_HMR_CSTYLES=1` it links `<hash>.css` and the browser resolves that against `<base href>`. That's from `@angular/build` 22.3.0-rc.0, read and run. What the plugin shares with the CLI is Angular's own protocol, which this doesn't change: a stylesheet URL with no directory before the name, the `ngcomp` query, and `/@ng/component`.

Checked with WXT 0.21.5 and an Angular popup loaded as an unpacked extension in Chromium: the stylesheet on the first load, a template edit that keeps component state, a stylesheet edit in place, a lazy component with its own stylesheet, and a type error that opens the overlay and closes it when fixed. No request failed. The production build of the same extension was loaded too: its stylesheets are in the JavaScript and its lazy chunk loads by a relative import.

## Paths on Windows {#paths-on-windows}

On Windows, Vite and ngp's engine spell the same file differently. Vite names it `D:/app/src/app.ts`. The engine is written in Rust and names it by the path Windows resolves it to, a verbatim path: `\\?\D:\app\src\app.ts`. The engine files what it knows about a file under the path it's asked with, so two spellings are two files to it.

The plugin wraps the engine so neither side sees the other's spelling. Every path the plugin hands the engine is first turned into the engine's own, by the engine. Every path in an answer loses the `\\?\` prefix and gets forward slashes, before the plugin or ngp's code generation reads it. Nothing changes on macOS or Linux, where there's one spelling, and there's nothing to configure.

Before the wrapper translated paths going in, three things broke on Windows, and they're what to look for if a case is missing:

- An edit to an inline template that changed the file's length compiled against the old positions, so the module failed with `NG5002` or a parse error until the edit was reverted. The engine filed the edit under its own spelling and kept answering from the analysis it had under Vite's.
- A type-check block imported a child component as `//?/D:/app/src/child`, which TypeScript can't resolve: `TS2307`.
- A component another file imports listened for an HMR id made of its full path, and the plugin sent `src/app/child.ts@Child`, so the update was logged and never applied.

The paths the plugin works out for itself follow Vite's spelling too: your entry files, `fileReplacements`, and i18n's translation files. Node's `path.resolve` gives them backslashes on Windows, and until 22 December 2026 they matched no module, so a replaced file kept its content, no entry imported its `polyfills` or i18n's setup, and a zone.js app failed with `NG0908` ([#249](https://github.com/push-based/vite-plugin-ngp/issues/249)). With `@angular/ssr`, your server entry goes to Vite's dependency scan, which reads it as a glob. With backslashes it matched no file, so Vite found Angular's packages during the first request, restarted under it, and the page came back as a 500.

One limit is the same on every platform: Vite's `root` has to be the folder's real path. Behind a symlink the engine reports files by their real paths, and Vite doesn't know them by those. On Windows a `subst` drive, a short `PROGRA~1`-style name in the root's path, or a root spelled in another case than the folder has on disk (`d:/app` for `D:\app`) should be the same case; none has been tried.

## Type-checking

Compiling a module doesn't check its types. Separately, after startup and after each edit, the plugin asks ngp for a type-check block per component file, and runs TypeScript 7 over your app and those blocks in another process. It maps errors in a block back to your template. Angular's extended diagnostics, the NG81xx template checks, do come out of the compile itself, as warnings. [Type-checking](type-checking) has the details.

## Linking libraries

Angular libraries, Angular's own packages included, ship partially compiled: `ɵɵngDeclareComponent(...)` calls that describe a component without being its runtime code. The linker rewrites them into the final code for your Angular version, as the CLI does. ngp only compiles your own sources, so the plugin runs Angular's linker on every module in `node_modules` that needs it:

- In development, inside Vite's dependency pre-bundling, which runs outside the normal plugin pipeline. With `ssr`, the server's libraries are pre-bundled too, into `node_modules/.vite/deps_ssr`; see [Server rendering](server-rendering#what-the-plugin-does). A server environment another plugin adds, like a Cloudflare Worker's, gets the linker in its own pre-bundling. A library the dev server serves without pre-bundling is linked in the normal transform, under the `?v=` query Vite adds to its URL.
- In production builds and server bundles, in the normal transform. On the server, the plugin bundles every Angular library it finds in your `dependencies` and `peerDependencies`, so the linker sees them too.
- Under Vitest, in the normal transform. The plugin has Vitest inline every Angular library instead of leaving it to Node, so the linker sees them. With `test.externalLibraries` they stay with Node, and a Node module hook links each one as it loads, from the same cache entries. See [Testing with Vitest](testing#libraries-left-to-node).

Without a linker, the browser would need Angular's JIT compiler to finish compiling libraries at startup. In the playground, linking cut the production bundle from 1,197 kB to 589 kB.

The linking is Angular's own `FileLinker`, from `@angular/compiler-cli/linker`, but the plugin doesn't run it through Babel. It parses the module once with the oxc parser Vite ships, hands each `ɵɵngDeclare` call to the linker, and splices the definition it gets back into the original text. The module is never printed, so everything outside those calls comes out byte for byte as it went in. This is the design the Angular CLI moved to in 2026 ([angular/angular-cli#33625](https://github.com/angular/angular-cli/pull/33625)), ported here because the CLI's copy is private to `@angular/build`. One visible difference from the Babel linker: each declaration's constants, like its parsed template, stay in a pure IIFE around the definition instead of moving to module scope, so an unused component's constants disappear with it when the bundler drops the component.

It's about three times faster. Linking the 21 partially compiled modules of Angular's own packages in this repo, 626 kB in all, takes the oxc path about 75 ms warm against about 225 ms for Babel, and the first module 36 ms against 298 ms, since there's no Babel to load. That's the two `link` functions timed in one Node process on a laptop on 9 November 2026, not a bench run; the [Performance](performance) page's cold-start figures were measured before the change.

## Compile-time globals

The plugin defines the same globals the Angular CLI does, so the minifier can drop code your build doesn't need:

| Global | Value |
|---|---|
| `ngJitMode` | `false` everywhere, since the linker makes every library ahead-of-time compiled. `true` under Vitest with `test.jitCompat` |
| `ngDevMode` | `false` in builds |
| `ngServerMode` | `false` in the browser, `true` in server environments |
| `ngHmrMode` | `true` in the dev server's browser environment, `false` in builds, server environments, under Vitest and with `hmr: false` |
| `ngI18nClosureMode` | `false` everywhere, so i18n messages compile to `$localize` calls, never Closure's `goog.getMsg` |

Under Vitest with [`test.externalLibraries`](testing#libraries-left-to-node), Angular's libraries don't go through Vite, so `ngJitMode` and `ngServerMode` are set on `globalThis` for them, to the same values.

These took the playground's bundle from 589 kB to 386 kB, and stopped production builds from logging "Angular is running in development mode".

## Build options from angular.json

Three angular.json options need the plugin, not just Vite. The [migration guide](migrating-from-ng-build) says how to use them. This is what they do inside.

**File replacements reach the analyzer.** ngp's analyzer reads files from disk by following imports, so it would never see a replacement that only Vite knows about. When the plugin starts a compiler, it sends the analyzer each replacement's content under the replaced file's path, before anything compiles. Vite's `load` hook returns the same content for the same path. Both see one file, with the replacement's code, so a component whose template comes from `environment.ts` compiles with the production template. The analyzer only learns about the replacement from the plugin: from the watcher when you edit it, never from a transform, which can carry code read just before your edit.

**Polyfills are the entry's first imports.** The plugin puts one import per polyfill at the top of `src/main.ts` and of your server entry. On the server, `zone.js` becomes `zone.js/node`. With `@angular/ssr`, the server build has two entries, `main.server.js` and `server.js`, which share a chunk with Angular in it, and `zone.js/node` is the first import of each, ahead of that chunk.

**zone.js apps get their `async` functions rewritten.** Code after a native `await` runs outside zone.js's view, so Angular never runs change detection for it. Like the CLI, the plugin rewrites `async` functions into generators with esbuild for zone.js apps, and leaves every other modern feature alone. Builds rewrite each output chunk once. The dev server rewrites each module that contains `async` as it serves it, dependencies included.

## The build optimizer

`vite build` runs one more pass over your code and your libraries, which the dev server skips: Angular's build optimizer, the same rewrites `ng build` makes. Despite the name, it has nothing to do with ngp's optimize mode. It exists because the bundler can only drop code it knows is safe to drop, and Angular's compiled output doesn't say which code that is. A component's `static ɵcmp = ɵɵdefineComponent(...)` is a function call, so without help Rolldown keeps every component, pipe and service it has seen, whether your app uses it or not.

The plugin's pass is a port of the CLI's, and makes the same changes:

- A class with Angular's static definitions (`ɵcmp`, `ɵfac`, `ɵprov` and the rest) moves into a function marked `/*#__PURE__*/`. If nothing uses the class, Rolldown drops it with its definition.
- In Angular's own packages, which declare `"sideEffects": false`, every top-level call and `new` is marked pure. In your code and in other libraries, only `new InjectionToken(...)` is.
- TypeScript enums move into a pure function too, and `forwardRef(...)` calls count as pure.
- `ɵsetClassMetadata` calls and JIT-only decorator metadata are removed. With `ngDevMode` set to `false` the minifier drops those anyway, so this changes nothing you'd notice.

Your own modules mostly don't need the pass. ngp marks each definition it writes, `ɵɵdefineComponent` and the rest, `/*@__PURE__*/` itself, so Rolldown can drop an unused component as it stands. The pass never wrapped those classes either: ngp keeps a class's `ɵsetClassMetadata` call in a static block, and the pass leaves a class with such a block alone. That call sits behind `ngDevMode`, which is `false` in a build, so it's dead before the pass sees it. So since 21 December 2026 the pass runs on one of your modules only when the module has something ngp doesn't mark: a `new InjectionToken(...)`, or the metadata a downleveled decorator leaves behind. A module that holds nothing but compiled components, directives, pipes, services or NgModules goes to Rolldown as ngp wrote it. Libraries go through the pass as before. Rolldown makes that choice itself, by the module's path and text, so a module the pass has no business with is never copied into JavaScript.

That skips the pass's parse for most of an app, and the bundle doesn't change. The playground and this site build to the same bytes with and without it. Eight of the nine apps on the [Benchmarks](benchmarks) page build to the same number of bytes of JavaScript; the ninth, super-productivity, differs by 4 bytes in 8.7 MB, which is also what two builds of the same code differ by.

On a GitHub runner, with `typeCheck: false`, the 5,000-component generated app built in 27.9 s, against 35.4 s for release 22.4.0-next.2 in the same run, and the 1,000-component app in 7.9 s against 9.6 s (medians of 5 builds, every build faster than every build of the release, [run 50807118964](https://github.com/push-based/vite-plugin-ngp/actions/runs/50807118964)). The code measured also had the source-map change of the same day ([Changelog](changelog)), which in a run of its own took the 5,000-component build from 45.0 s to 43.2 s.

Measured on the repo's playground, with the same script for each build (raw size, gzip in brackets):

| | JavaScript on the first page | All JavaScript |
|---|---|---|
| Before the optimizer | 502 kB (158 kB) | 552 kB (179 kB) |
| With it | 316 kB (99 kB) | 390 kB (129 kB) |
| `ng build` of the same app | 336 kB (109 kB) | 383 kB (129 kB) |

On this site, the first page's JavaScript went from 462 kB to 298 kB (143 kB to 93 kB gzipped). Taken as a whole, the plugin's output is now as big as `ng build`'s for the same app: 2% larger raw, the same size gzipped. The first page is smaller than `ng build`'s only because Rolldown splits chunks differently from esbuild.

The pass trusts what the CLI trusts: that no top-level code in Angular's packages runs for its side effects. And it's a copy, so when the CLI changes its pass, the plugin's stays as it was until someone ports the change.

## Reusing output between builds

Building the 5,000-component app spends most of its time transforming modules: 14.6 of 16.6 seconds without type-checking, and most of that is ngp's code generation, which is Angular's template compiler in TypeScript ([Performance](performance#production-builds)). Every build paid it in full, and in an Nx workspace every app build paid it again for every library file.

Since 9 November 2026, `vite build` and Vitest keep what they compiled, and since 31 December 2026 the dev server does too, under Vite's `cacheDir`, at `node_modules/.vite/vite-plugin-ngp/cache` by default, or in the directory `cache: {dir}` names. Three things are kept, one entry per module, each named by a hash of what its output depends on:

- **ngp's output** for one of your modules. The hash covers the ngp build (every `.js` file of its preprocessor, so a patched or rebuilt one misses), the plugin's own code, the Angular compiler's version, the folder ngp writes paths from (your tsconfig's, or `workspaceRoot`) and every compiler option except the few that only say where the tsconfig is and where `tsc` would write; the module's path and its code as Vite hands it over; the content of its external templates and stylesheets; the `<ng-content>` tags of the components a template with a control flow block may use, since 31 December 2026, which decide whether NG8011 is reported; and the analyzer's metadata for the file. That metadata carries the selector, inputs, outputs, standalone flag and host directives of every component, directive and pipe the module's templates use, and the value of every constant its decorators read. So adding an input to a child component recompiles its parents, and editing a comment in the child's file doesn't.
- **The linker's output** for a library module in `node_modules`, by the file and its content.
- **The build optimizer's output**, by the module's code and its package's `sideEffects` setting.

Since 31 December 2026 `vite build` also keeps what isn't a module's:

- **The messages of each [translation file](i18n#the-build)**, by the file's path and content and the version of `@angular/localize`.
- **Where a chunk of a [translated app](i18n#the-build) has its messages**, by the chunk's code and the version of Vite. A build deletes the ones only the build before it used.
- **Each chunk of a [zone.js app](migrating-from-ng-build#polyfills-and-zone-js)** with its `async` functions rewritten, by the chunk's code and the version of esbuild. These are large, so a build deletes the ones only the build before it used.
- **The minified size of each component stylesheet** an `anyComponentStyle` [budget](migrating-from-ng-build#budgets) measures, by its CSS and the version of esbuild.

The analyzer runs either way, because the hash needs its metadata. That's the Rust part, and the cheap one. Only a build that [knows which modules changed](how-it-works#a-repeated-build-compiles-only-what-changed) does without, and a [restarted dev server](how-it-works#a-restarted-dev-server). What a hit skips is the TypeScript code generation, the build optimizer and, for libraries, the linker. Where a build [compiles on several threads](how-it-works#a-production-build-compiles-on-several-threads), the entry holds the module's type-check block too, so a hit skips making that. Diagnostics are kept with the output, so a warning repeats on a hit as it would on a compile. A missing template file is never cached, since that compile has to report NG2008.

### A restarted dev server

The dev server compiles only what the page asks for, and after a restart it reads that from the cache. On GitHub runners with 4 cores, six open-source apps show their start page 5 to 40% sooner after a restart: paperless-ngx in 2.5 s instead of 4.2 s, openproject in 7.1 s instead of 10.6 s.

It doesn't analyze that page either. An entry of the cache is named by the analyzer's result, so finding one used to take the analysis, and in an app of NgModules the first module's takes the whole program's. The dev server now also keeps what [a repeated build](how-it-works#a-repeated-build-compiles-only-what-changed) keeps: a hash of every file a module's compiled code can follow from. It makes the hashes again as it starts, and serves each module whose hash, code, templates and stylesheets are the same. Your tsconfig's options come from the cache too, unless a file they came from has changed, because reading them takes TypeScript.

On GitHub runners with 4 cores, medians of 7 starts with the cache of the last one ([run 53031732076](https://github.com/push-based/vite-plugin-ngp/actions/runs/53031732076)):

| App | First paint | Processor time until the first check is done | Memory then |
|---|---|---|---|
| openproject | 5.6 → 4.4 s | 11.6 → 6.9 s | 2,073 → 1,141 MB |
| bitwarden | 9.1 → 8.9 s | 29.1 → 21.5 s | 1,700 → 1,163 MB |
| kavita | 2.5 → 2.3 s | 5.8 → 4.5 s | 811 → 667 MB |
| paperless-ngx | 2.4 → 2.2 s | 3.4 → 2.9 s | 637 → 603 MB |
| squidex | 1.6 → 1.5 s | 4.3 → 4.1 s | 717 → 765 MB |
| super-productivity | 11.2 → 11.2 s | 22.6 → 22.7 s | 1,536 → 1,504 MB |

- **Apps built from NgModules gain most,** because there the first module's analysis takes the whole program's.
- **A start with no cache gains nothing from this.** [Another thread](how-it-works#the-first-page-compiles-on-a-thread) is what helps there.
- **The first edit of a class pays for it.** The analyzer meets the files that edit reaches for the first time. On openproject that edit took 0.8 s instead of 0.35 s on an M4 Max, once, and the next ones took what they always did. A template edit isn't slower.
- **A component with an error is compiled again on every start.** One with a warning is kept, and the warning shows again. Until 1 January 2027 it wasn't, and on [Ever Gauzy](benchmarks-ever-gauzy) a single warning cost a restart 1.7 s of processor time and 394 MB ([run 53179371057](https://github.com/push-based/vite-plugin-ngp/actions/runs/53179371057)).
- **A plugin may rewrite your code before this one sees it,** as typia's does. The dev server remembers what it made of each file, and the next one starts from that as long as the file, your Vite config and the list of plugins are the same. The file itself always goes through your plugin again. If that gives something else, for a reason neither your config nor the file shows, a component that reads a value from it at compile time can keep the old one until you edit a class or start again. Until 1 January 2027 none of those files were kept, nor any that import them. That's half of super-productivity's page, which now paints in 6.2 s after a restart instead of 7.1 ([run 53179371057](https://github.com/push-based/vite-plugin-ngp/actions/runs/53179371057)), after the table above was measured.

The page's own stylesheets, which Vite compiles without this plugin, come from the last start too: see [Styles](styles#page-stylesheets).

Three more things differ from a build:

- **Entries are written once the server is quiet.** Working out what an output depends on takes longer than writing it, so the plugin leaves it until nothing has been asked of the server for three seconds. Stop the server before that, and the next start compiles again what wasn't kept. A first start doesn't look anything up either, since nothing is there.
- **A file you edit is served, but not kept, until the next start.** Otherwise every save would leave an entry. The next start finds the file changed, compiles it once and keeps that. The same goes for every module your edits changed the hash of, so a restart always starts from what's on disk.
- **What an NgModule gives its components is never kept.** With HMR, the module's file carries it, and it follows from other files too. The plugin works it out on every start and adds it to what the cache has.

### What it saves

In a build, measured on 9 November 2026 on an M4 Max laptop that was running other work at the time, so the cold figures are two to three times the Performance page's and vary by up to 40% between runs. Each row is the median of 3 builds in one session, cold with the cache deleted first, warm straight after, so only the two columns of one row compare. They were taken with the Babel linker the plugin used until that day, so the cold column includes it:

| App | Cold | Warm, nothing changed |
|---|---:|---:|
| 1,000 components, `typeCheck: false` | 6.1 s | 2.4 s |
| 5,000 components, `typeCheck: false` | 48 s | 16 s |
| 5,000 components, type-checked | 82 s | 55 s |
| playground, with SSR, i18n and type-checking | 3.7 s | 2.1 s |

On the 5,000-component app a warm build after one template edit took as long as a warm build with nothing changed, 57 s against 55, which is inside the run-to-run noise: one module compiles and the rest hit. The type-check doesn't shrink, because it checks the whole program every time, so a type-checked warm build is bounded by it. The cache is big: 50 MB for the 1,000-component app and 219 MB for 5,000, most of it source maps, and nothing prunes it. These numbers weren't taken with the bench harness; the [Performance](performance#production-builds) page's will be, in a later rerun.

To see what a build reused, set `DEBUG=vite-plugin-ngp`: each module is logged as `compiled`, `reused` or `unchanged`, and the build ends with the hit and miss count. `cache: false` turns it off ([Configuration](configuration#cache)).

Where it's weak: a hash with a missing input would serve a wrong module with no error. The repo has a test for each kind of input, from a template edit to a new input on a used component, and the metadata the key hashes is the analyzer's whole result for the file, with only its run-specific ids and most positions in the code removed. If a build ever comes out stale, `cache: false` is the check, and the key is the bug. The hashes a repeated build compares are a second such risk. They were tested by editing three open-source apps at random, 4,174 times, and comparing what the hashes called unchanged with what the analyzer said: none was wrong.

### Sharing one directory between projects

Under Vitest, a project's `cacheDir` is `vitest/<hash of the project's name>` inside Vite's `cacheDir`, which is `node_modules/.vite` under the project's own root unless you set it. So every project has its own output cache. In a workspace with hundreds of Vitest projects, each one links `@angular/common` and every other Angular library for itself. Vitest's own module cache doesn't help either: its key holds the project's root and the content of its config files, so one project never reads what another transformed.

Since 26 November 2026, `cache: {dir: 'path'}` names the output cache's directory, absolute or relative to Vite's root ([Configuration](configuration#cache-dir)). Point every project at the same one, and when Vitest asks for a library a project hasn't seen, the plugin reads what another project linked instead of linking it again.

Only the directory changes. Every entry keeps the key it had:

- **Library code is shared.** The linker's key is the file's path, its content and whether `test.jitCompat` is on, under the plugin's own code and the installed Angular versions. Nothing in it names a project, so two projects that resolve the same file read the same entry. The same goes for the build optimizer's output for a library module.
- **Your compiled modules are not, by default.** ngp writes paths into a compiled module from the folder that holds the project's tsconfig: the file in a class's debug info, and in a component's HMR id. So that folder is in the key, and a library file two projects import is compiled once for each. A test in the repo runs two projects with different roots on one directory, as builds and as Vitest runs: the second reads the first one's libraries, and none of its compiled modules.
- **With `workspaceRoot`, they are.** Since 26 November 2026 the `workspaceRoot` option makes ngp write those paths from the workspace root, the same in every project. The key then holds that folder, and the compiler options without the ones that only say where a tsconfig is and where `tsc` would write (`configFilePath`, `basePath`, `genDir`, `outDir`, `declarationDir`, `tsBuildInfoFile`, `rootDir`). Two projects with the same options otherwise read each other's compiled modules. Every other option stays in the key, the template checks among them, because an entry holds the module's diagnostics too: a project with `strictTemplates` and one without never share. The analyzer's metadata stays in the key as well, so two projects that resolve one of the module's imports differently miss. Another test runs two projects that import one library file: with `workspaceRoot` the second runs the module the first compiled, and without it, or with different template checks, it compiles its own.

Many projects can write at once. Most entries are written to a temporary file and renamed into place, and the temporary name is unique to the process and to the cache, so two plugins in one Vitest process can't pick the same one. The ones a build's compile threads and the hook that links libraries in Node write go straight to their place, which is quicker. An entry that's read half-written isn't valid JSON, so it's a miss.

What it saves, on an M4 Max on 26 November 2026: three specs of the plugin's own Vitest fixture, which link 16 library modules into 346 kB of code, five runs of each case, with Vitest's module cache empty for the project.

| A project Vitest has never run | Run time |
|---|---:|
| Empty directory, so it links everything | 1.20–1.29 s |
| Directory another project filled | 1.09–1.15 s |
| For comparison: the same project again, Vitest's own cache warm | 0.48–0.49 s |
| The same project with only Vitest's cache emptied, 4 runs | 1.06–1.10 s |

Where it's weak: that's about 0.1 s of the roughly 0.75 s a project's first run costs over its second. Linking isn't most of it. The last row shows where the rest goes: with everything the plugin keeps still in place, the project's own compiled modules too, emptying Vitest's cache alone costs about 0.6 s. That's Vitest's own work on every inlined library, `@angular/core` included, which never needs linking, and Vitest keeps the result per project. The plugin can't share that part. It can keep the libraries away from Vitest, though: with [`test.externalLibraries`](testing#libraries-left-to-node) Node loads them and a hook links them from this same directory, and a project Vitest has never run then took 0.34–0.39 s on the same fixture. What sharing compiled modules saves wasn't measured: the fixture has one shared component, and compiling cost 2–20 ms a module in the playground. Projects whose template checks differ still compile for themselves; reporting a module's diagnostics apart from its code would lift that, and is open in [issue #61](https://github.com/push-based/vite-plugin-ngp/issues/61). The analyzer still reads every file a run reaches, in every project. The directory only works within one checkout on one machine, since keys hold absolute paths. Nothing prunes it, and now every project adds to it. Its entries are code your builds and tests run, so whoever can write to the directory can change that code: keep it where only your own builds write, as you do `node_modules`. And when many projects start cold at once, each links the same libraries before any has written them: wasted work, not wrong output.

Together, `cache.dir`, `workspaceRoot` and `test.externalLibraries` are meant to do what a Vitest module cache shared between projects would do, without one. They don't cover all of it, and none of this has run on a workspace with hundreds of projects:

- **Projects whose template checks differ compile your libraries separately.** They share within a group that has the same compiler options, not across groups.
- **Your own non-Angular TypeScript is still transformed once per project,** by Vite, and cached by Vitest per project. ngp never sees those files.
- **The analyzer reads every file a run reaches in every project.** Only the code generation is shared.
- **`test.externalLibraries` changes what `vi.mock` reaches** and needs pool `forks` or `threads` ([Libraries left to Node](testing#libraries-left-to-node)).
- **One checkout on one machine.** A cache filled on CI isn't read on a laptop that checked the repo out somewhere else.
