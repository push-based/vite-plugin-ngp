---
title: Changelog
description: What changed in vite-plugin-ngp, newest first, for people using it.
---

# Changelog

What changed in vite-plugin-ngp, newest first, written for people using it. Every entry links to the page that documents it. Versions on npm, with the commits in each, are in the repo's [CHANGELOG.md](https://github.com/push-based/vite-plugin-ngp/blob/main/CHANGELOG.md) and its [GitHub releases](https://github.com/push-based/vite-plugin-ngp/releases). To follow it in a feed reader, subscribe to [changelog.xml](https://push-based.github.io/vite-plugin-ngp/changelog.xml).

## 2 January 2027

### Migrating

- The plugin takes angular.json's `serviceWorker`: with `serviceWorker: 'ngsw-config.json'`, `vite build` writes `ngsw.json` with `@angular/service-worker`'s own generator, and copies `ngsw-worker.js` and `safety-worker.js` next to it. Prerendered pages and the files `assets` copies are in the manifest, each locale gets its own with `i18n`, and with `ssr` navigations get `index.csr.html`, as under the CLI. Vite puts its chunks in `assets/`, so change `/*.js` and `/*.css` in `ngsw-config.json` to `/assets/*.js` and `/assets/*.css`. It needs `@angular/service-worker` installed. The `convert` generator now carries `serviceWorker` over instead of leaving the target alone. [`serviceWorker`](configuration#serviceworker), [Migrating from ng build](migrating-from-ng-build), [Converting a workspace](converting-a-workspace)

### Type-checking

- **After an edit, errors in the files you edited show up first.** The dev server used to check the whole app at every save and only then said what it found, which in a large app takes seconds. Now it checks the edited files by themselves, shows that, and goes on with the whole app in the background. On GitHub runners with 4 cores, a demo of 26,000 files shows an error in the edited file 0.56 s after the save instead of 5.59 s. An error in another file takes as long as before. [After an edit](type-checking#after-an-edit)
- After an edit to a global type, the type check finds the errors it causes. With `tsgo`, an edit to a file such as `globals.d.ts`, or to one with `declare global`, checked only that file again. The dev server went on saying "no errors", and a `vite build` that found the last one's cache passed when it should have failed. It was a bug in TypeScript 7.0.2, and the plugin now installs 7.1.2, where it's fixed. **You may see type errors that were there all along, and TypeScript 7.1 reports a few that 7.0 didn't**: of eight real apps we compared, one got one new error. [TypeScript 7 is stricter](migrating-from-ng-build#typescript-7-is-stricter) says what to do. [Type-checking](type-checking)
- Checks are also faster. On those eight apps, TypeScript 7.1.2 took 24 to 50% less time than 7.0.2 to check the whole app from nothing, and a third to two thirds less memory, on a MacBook. [Type-checking](type-checking)

### Dev server

- **An edit to a template that components share updates all of them.** A theme's subclass can have its base class's template, as [DSpace](benchmarks-dspace)'s themes do. Each edit updated only one of the two, and when that wasn't the one on your page, you saw nothing. Now every component the page has loaded gets the edit. [Component HMR](how-it-works#component-hmr)
- An edit after one that updated the page in place reaches every component it changes. Once you had edited an inline template, the components that use that one didn't follow your next edit to what they're made of: a selector or an input of it, or a constant in their own template. You saw the old page until you restarted the server or saved them too. With `typeCheck: false` it happened however long you waited, otherwise within half a second of the first edit. [Component HMR](how-it-works#component-hmr)
- **Switching branches no longer leaves a component as it was.** When many files changed at once and some had another name, a component could go on importing the file that was gone. The page stayed broken until you saved that component or restarted the server. [Handling an edit](how-it-works#handling-an-edit)
- **Moving a component to another NgModule reaches everyone who uses it.** You add it to one NgModule and take it from the other, usually in two saves. After the second, a component elsewhere could go on with the old NgModule's components and pipes until you saved it too or restarted the server. [Handling an edit](how-it-works#handling-an-edit)
- An error that Angular reports for an element a component can't use no longer goes missing after such a move. When a page was compiled before the components it uses, the compiler could go on with the template it had from before. [Handling an edit](how-it-works#handling-an-edit)
- Watch mode under Vitest notices files you add and delete. A spec that failed because a file wasn't there yet stayed red after you created it. [Testing](testing)
- An edit to an `.mts` file reaches the templates made of what it exports. [Handling an edit](how-it-works#handling-an-edit)
- Saving a Sass partial that an inline style uses no longer reloads the page now and then. A save empties the file before it writes it. When the dev server read the partial in between, Sass reported an undefined variable and the page reloaded. The dev server now waits for the write, as it does for a template. [Styles](styles)

### Fixes

- **Two runs of Vite at once no longer check each other's templates.** Two configurations built at the same time, or a build beside a dev server, wrote their type-check files to one folder. With a `fileReplacements` entry, a production build could pass with a type error in it, or fail for an error of the other build. Each run now has a folder of its own. [Configuration](configuration)
- **A repeated build no longer leaves out an NgModule's providers.** When a standalone component starts to import an NgModule, the NgModule that imports the component needs it too. The plugin took that one's last output from its cache, and the providers were missing in the browser, in a build as in the dev server, until something in the NgModule's own file changed. [Reusing output between builds](how-it-works#reusing-output-between-builds)
- Renaming a file only in case, such as `child.ts` to `Child.ts`, restarts the dev server on macOS and Windows. Before, the page didn't get your edits to its template until you restarted it yourself. [Handling an edit](how-it-works#handling-an-edit)
- When Vite's cache directory can't be written, the error says so and names the setting to change, instead of a bare `EACCES`. [Troubleshooting](troubleshooting#unwritable-cache)
- A slot in an inline template counts when its tag is written with an escape, such as `\x3cng-content>`. An edit that added one left out the `NG8011` warning about content that misses it. [Reusing output between builds](how-it-works#reusing-output-between-builds)
- The same goes for a slot that replaces one in an attribute's text, such as `title='> <ng-content />'`, which was never a slot. [Reusing output between builds](how-it-works#reusing-output-between-builds)
- On Windows, the plugin warns about a `fileReplacements` entry for a template, which has no effect there. [`fileReplacements`](configuration#filereplacements)
- A tsconfig that `extends` several files finds the paths of the last, also when one of the names before it has a `]` in it. So does one that `extends` a file with another ending, such as `./tsconfig.base.jsonc`. [Configuration](configuration#tsconfig)
- Saving a file just as the page asks for it no longer fails that request, with an error such as `range 66–208 is out of bounds`. [Handling an edit](how-it-works#handling-an-edit)
- Two `fileReplacements` entries can share one `with` file in the dev server and under Vitest. An edit to it reached only what imports the last of the files it replaces. What imports the `with` file itself is compiled again too. [`fileReplacements`](configuration#filereplacements)
- A dev server that a script starts with Vite's `createServer` goes on type-checking after it restarts. Errors stopped showing when the plugins were given in the script and not in a config file. [Type-checking](type-checking)
- An edit to a spec with a component in it no longer adds that spec to the dev server's type check. It then reported errors such as `Cannot find name 'vi'`, which your app doesn't have. [Type-checking](type-checking)
- A library build checks a component that your code only imports for its type. An unknown element or a syntax error in its template went unreported, where ng-packagr fails. **You may see errors that were there all along.** [Type-checking](libraries#type-checking)
- `vite build --watch` of a library writes an inferred type again when it changes. A function without a return type can take it from a file that no declaration names, and an edit to that file started no build. [Watch mode](libraries#watch-mode)
- A translation you delete is gone from the pages the dev server renders. It stayed until you started the server again, although the browser had the original text. [i18n](i18n)
- A chunk gets another name when the locale in it changes. An app at the root built with another `sourceLocale` kept its file names, so a browser that caches `assets/` could go on showing the old language. [i18n](i18n)
- Saving a translation file no longer shows an error now and then. The dev server could read the file in the middle of the save, when it's empty. [i18n](i18n#the-dev-server)
- A locale with an empty `subPath` works in `vite preview`, which redirected `/` to itself without an end, and its source maps lead to your files. So does a `subPath` of several folders. [i18n](i18n#serving-the-locales)
- The `convert` generator adds `sass-embedded` for a library whose `ng-package.json` says that its inline styles are Sass. Without a `.scss` file anywhere in the workspace, it left the library without a compiler. [Converting a workspace](converting-a-workspace)

## 1 January 2027

### Builds

- **`vite build --watch` compiles only what you changed.** Each save used to go through the whole app on one thread. It now takes the modules that stay the same from the build before. On a GitHub runner with 4 cores, a demo of 26,000 files builds again in 14 seconds instead of 61, and peaks at 4.4 GB instead of 9.5 or more. [A repeated build](how-it-works#a-repeated-build-compiles-only-what-changed)
- **Install `sass-embedded` instead of `sass`, and an app with Sass starts and builds faster.** Vite takes either without an option, and these docs used to say `sass`, the slower one. On GitHub runners with 4 cores, four open-source apps build 6 to 33% faster and show the first page after a restart 5 to 50% sooner. The [`convert` generator](converting-a-workspace) adds `sass-embedded` to a workspace with Sass that lists no compiler. [Which Sass to install](styles#which-sass)
- **On a machine with more than four cores, a large app of NgModules builds faster.** Angular's analyzer used a thread for each core, and they spent most of their time waiting for each other. It now uses four. On a laptop with 16 cores, [Ever Gauzy](benchmarks-ever-gauzy) builds in 12.3 s instead of 15.3 with less than half the processor time, and [Bitwarden](benchmarks-bitwarden) in 9.9 s instead of 11.2. Apps of standalone components build as fast as before. [A production build compiles on several threads](how-it-works#a-production-build-compiles-on-several-threads)
- **A repeated i18n build looks for messages only in the chunks that changed.** Finding them takes a parse of every finished chunk, and the plugin now keeps what it found. On a GitHub runner with 4 cores, paperless-ngx builds again in 3.4 seconds instead of 4.6, with 1.2 GB instead of 1.5. After an edit it's 5% faster, and a first build 3%. [Internationalization](i18n#the-build)
- **A library build leaves the other libraries of your workspace alone.** Where your tsconfig's `paths` map them to their source, as Nx does, the build compiled them all and wrote their declarations, then used none of it. On a GitHub runner with 4 cores, a library of 335 modules in a large workspace builds in 3.4 s instead of 6.4, with 0.7 GB of memory instead of 1.1. One that imports little gains least: 3.1 s instead of 3.6. It also no longer fails for an export of another library that TypeScript can't write a declaration for. [Building a library](libraries#how-it-works)

### Dev server

- **Windows gets the fast dev server and the threaded build.** Everything since 22 December that makes the dev server start sooner and a build use several threads left Windows out. On a Windows runner with 4 cores, a demo of 26,000 modules builds in 108 s instead of 250, with 5.8 GB instead of 11.3, and again after one page changed in 39 s instead of 182. Its dev server shows the page after 7.5 s instead of 24.5, and after a restart in 5.2 s instead of 10.5. [A production build compiles on several threads](how-it-works#a-production-build-compiles-on-several-threads), [A restarted dev server](how-it-works#a-restarted-dev-server)
- **A running type check no longer slows your next edit.** The checker takes every core, and in a large app it can still be at the last edit when you save again. The plugin now pauses it until your edit is on the page. On a GitHub runner with 4 cores, in a demo of 26,000 files with the default checker and an edit every two seconds, a class edit shows in 461 ms instead of 794, and a template edit in 26 ms instead of 53. The check itself ends half a second later. Windows can't pause a process, so there the check gets the lowest priority instead. [Type-checking](type-checking#what-you-see)
- **A class edit in a large app shows a little sooner after a restart.** Once the dev server has restarted, each class edit made it look at every file of your app to find the modules that could come out another way. It now looks only at those that depend on the file you edited. On GitHub runners with 4 cores, a class edit in a demo of 26,000 files shows in 486 ms instead of 509. [A restarted dev server](how-it-works#a-restarted-dev-server)
- **After a restart, your page's own stylesheets are there at once.** A page paints when its stylesheets arrive, and Tailwind or Sass can take seconds to compile them. The dev server now answers with what it compiled last time if no file the result came from has changed. It compiles them once the page is there, and the page takes the new one if it differs. On GitHub runners with 4 cores, [Bitwarden](benchmarks-bitwarden) paints in 0.55 s instead of 6.4 and renders in 7.0 s instead of 11.2. Seven more apps paint 7 to 92% sooner. [The page's own stylesheets](styles#page-stylesheets)
- **A restart keeps the files that another Vite plugin rewrites.** Where a plugin changes your code before this one sees it, as typia's does, the dev server kept neither those files nor any that import them. It now does, and starts from what that plugin made of them last time. On a GitHub runner with 4 cores, [Super Productivity](benchmarks-super-productivity), where that's half of the page, paints in 6.2 s after a restart instead of 7.1, and its server holds 1,531 MB instead of 1,722. [A restarted dev server](how-it-works#a-restarted-dev-server)
- **A warning on your page no longer makes a restart slow.** The dev server kept no component that Angular's compiler warns about, and one missing component in an app of NgModules meant analyzing the whole program again. [Ever Gauzy](benchmarks-ever-gauzy) has one such warning. On a GitHub runner with 4 cores, its dev server now holds 1,177 MB after a restart instead of 1,571, and the page paints 4% sooner. The warning still shows. [A restarted dev server](how-it-works#a-restarted-dev-server)
- **With `ssr`, an edit runs only the modules it can have changed again on the server.** Vite threw all of them away, so the next page waited for Angular, your `server.ts` and everything it imports to start over. On a GitHub runner with 4 cores, a class edit in the demo of 26,000 files shows in 221 ms instead of 1,498, and after 30 edits the dev server holds 903 MB instead of 1,535. What your server holds in memory now lasts until you edit one of its own files. [Server rendering](server-rendering#after-an-edit)
- **A restarted dev server with `@angular/ssr` doesn't wait for the app's routes.** Angular loads every `loadChildren` file before it answers the first page. The plugin now keeps the routes, and the next server starts with them if no file they came from has changed. Once your page is there it reads them again, and reloads the page if they differ. On a GitHub runner with 4 cores, the demo of 26,000 files shows its first page after a restart in 7.4 s instead of 10.5, and holds 965 MB instead of 1,125. [Server rendering](server-rendering#the-first-page)
- **The first page of an app with `ssr` renders sooner.** Vite transforms the modules a browser will ask for next ahead of time, but not a server's, which were loaded one by one. The plugin now has it do that for the server too, along with the files behind `loadChildren`, which `@angular/ssr` reads before it answers the first page. On a GitHub runner with 4 cores, a demo of 26,000 files shows its first page in 16.0 s with an empty cache instead of 18.5, and in 10.5 s after a restart instead of 13.4. [Server rendering](server-rendering#the-first-page)
- **Vite's bundled dev mode works, with templates and styles updating in place.** Set Vite's `experimental: {bundledDev: true}` and the dev server sends the browser a few chunks instead of every module. On a GitHub runner with 4 cores, a demo of 26,000 files paints in 1.28 s after a restart instead of 1.72, and shows a class edit in 282 ms instead of 465. It holds 612 MB instead of 411, and Vite calls the mode experimental. It doesn't work with `ssr`. [Vite's bundled dev mode](how-it-works#bundled-dev-mode)
- **A cold start compiles your first page on a thread of its own.** With an empty cache, Angular's compiler and the linker for your libraries used to run on the thread that also answers the browser. On GitHub runners with 4 cores, five open-source apps paint 8 to 13% sooner, and [bitwarden](benchmarks-bitwarden)'s log-in page is there in 15.9 s instead of 17.3, though the spinner before it comes 0.4 s later. A machine with 8 cores or more starts two threads. It costs 30 to 230 MB until the page is there. [What it saves](how-it-works#the-first-page-compiles-on-a-thread)
- **A very large app's first start no longer waits for its libraries' type declarations.** The plugin reads them to recognize, after a restart, what it can serve from its cache. It now does that once your page is there. On GitHub runners with 4 cores, a demo of 26,000 files paints 2 to 8% sooner with an empty cache, and six open-source apps as before. [Analyzing only what the page asks for](how-it-works#analyzing-only-what-the-page-asks-for)
- **The first restart of a large app's dev server is faster.** The plugin keeps where your app's imports lead, but the first start kept it in a way the second couldn't use, so that one worked it all out again. On a GitHub runner with 4 cores, a demo of 26,000 files now paints in 2.44 s after its first restart instead of 2.79 s. [Analyzing only what the page asks for](how-it-works#analyzing-only-what-the-page-asks-for)
- **A restart no longer waits for your tsconfig.** TypeScript reads it in a process of its own, and everything else a page needs used to wait for the answer. The plugin now keeps the answer, and the list of files it came from, until one of them changes. On GitHub runners with 4 cores, the same demo paints 7 to 8% sooner after a restart. [Analyzing only what the page asks for](how-it-works#analyzing-only-what-the-page-asks-for)
- **Pages with many component stylesheets load a little faster.** The plugin put each stylesheet's URL into its component in a step of its own, with a source map for Vite to combine with the others. That now happens as the component compiles. On GitHub runners with 4 cores, a restart shows paperless-ngx 8% sooner, [kavita](benchmarks-kavita) 5%, and four more apps within 2%. [Styles](styles)

### Fixes

- On Windows, the dev server notices an edit to the template of a library that's on another drive than your app.
- The dev server's page ends up with your last save when saves and requests overlap. Seven cases went wrong, most of them until you reloaded or saved again:
  - Two quick edits of an inline template or style could arrive in the wrong order, and the page showed the first.
  - With the app open in two tabs, the first tab to reload could take an update away from the other.
  - An edit to a file while the page was loading it for the first time didn't reach the page.
  - When the browser asked for an edited file before the watcher had reported the save, what depends on that file stayed as it was.
  - A file changed after the server started, and before the page first asked for it, could be compiled right, and the components that use it against its old inputs.
  - A page that failed to compile because of another file stayed broken after you repaired that file.
  - A component whose template, or a constant in it, was saved while the component waited to be compiled kept the old one. A reload didn't help: only another edit, or a new dev server, did.

  [Component HMR](how-it-works#component-hmr)
- A component stylesheet is found whatever its path. Angular's compiler writes a character that isn't ASCII as an escape, `\u00E9` for `é`, and the plugin read it back wrong: after a template edit in a folder like `/josé/`, the component lost its `styleUrl` styles until a reload. And a file with square brackets in its name, `[slug].css`, was left out of `vite build`, with no error. [Component styles](styles)
- A repeated build reports NG8011 when you comment an `<ng-content>` out or in. The warning says that content misses its slot. It follows from the template of the component you use, and the cached output was kept because the tag's text was still there. [Reusing output between builds](how-it-works#reusing-output-between-builds)
- `vite build --watch` of an app builds again when you save a component's `.html` template. Nothing watched the file, so the edit waited for the next save of another file. [Compiling one module](how-it-works#compiling-one-module)
- `vite build --watch` works with `@angular/ssr`. Vite builds both bundles at once in watch mode, and the build failed with `index.html is missing` whenever the server's was done first. After an edit that reached the browser's bundle last, the prerendered pages were gone. [What the plugin does](server-rendering#what-the-plugin-does)
- `vite build --watch` with `@angular/ssr` removes the page of a route you stop prerendering. The old page stayed in the browser's folder, and a server that answers from that folder first kept serving it. [What the plugin does](server-rendering#what-the-plugin-does)
- `vite build --watch` of an app with [`i18n`](i18n) builds again when you change a translation file, with the new text. The change used to start no build, and the next one still wrote the old translation. `missingTranslation: 'error'` now fails every build a message is missing from, where it failed the first one only. [Internationalization](i18n)
- The dev server renders an app with `ssr` whose `index.html` has `<base href="%BASE_URL%">`. Every page failed with `URI malformed`: Angular read the routes from the page before Vite had filled in the base. [What the plugin does](server-rendering#what-the-plugin-does)
- A library build with `sass-embedded` exits. It wrote the whole package and then hung when a component with Sass was imported only for its type: that component was compiled after Vite had closed its Sass compiler, which started another that nothing closed. [Building a library](libraries#styles)
- `vite build --watch` of a library builds again when you edit a file that's only imported for its types. Nothing watched it, so the package kept the old declaration until the next save of another file. [Watch mode](libraries#watch-mode)
- `vite build --watch` of a library checks a component that's only imported for its type as you last saved it. Its type check was one edit behind, and an edit to its `templateUrl` or stylesheet file started no build. Errors in its template that ngp reports, such as an unknown element (NG8001), were never shown in any library build. [Watch mode](libraries#watch-mode)
- A library whose tsconfig has `typeRoots` with `${configDir}` builds. The type check looked for the types in Vite's cache directory, and failed with TS2688. [Building a library](libraries)
- On Windows, an app with `ssr` no longer fails now and then with `EPERM: operation not permitted, rename` as it starts. The browser's and the server's compiler write the same generated tsconfig, and Windows refuses the second while the first is at it. [Server rendering](server-rendering)
- The type check covers everything your tsconfig selects. It missed files in three cases, so **you may see type errors that were there all along**:
  - With your entry under `files`, such as `"files": ["src/main.ts"]` in older Angular CLI and Nx apps, `main.ts` and what only it imports went unchecked. So did declarations listed there. Files with a component were always checked.
  - With neither `files` nor `include`, only the files with a component and what they import were checked.
  - With `${configDir}` in the `files` or `include` of a config you extend, the same.

  [What it checks](type-checking#what-it-checks)
- A path alias with `${configDir}`, such as `"@app/*": ["${configDir}/src/*"]` in a config you extend, works. A component imported through one failed with NG8001, and the type check couldn't find its module. [What it checks](type-checking#what-it-checks)

## 31 December 2026

### Builds

- **`vite build` compiles your app on several threads.** Angular's compiler is JavaScript and used to run on one core, one module at a time, for most of a large build. The plugin now compiles the whole program before Vite asks for it, on up to half your cores, and uses the result for the browser and the server bundle. On a GitHub runner with 4 cores, a full build of five open-source apps takes 6 to 21% less time, and a repeated one 12 to 36% less. The output doesn't change. It needs four cores, and `engine: 'wasm'` builds as before. [A production build compiles on several threads](how-it-works#a-production-build-compiles-on-several-threads)
- On Linux a build gives the compiler's memory back before Vite bundles. Together with the threads, that took [bitwarden](benchmarks-bitwarden)'s peak from 6.2 to 4.0 GB, measured in two runs. [What it saves](how-it-works#a-production-build-compiles-on-several-threads)
- A type error in an app of more than 1,000 files now stops the build before Vite bundles anything, instead of after.
- Linking your libraries no longer loads TypeScript, about 80 MB and a tenth of a second in each process that links. A build that emits no source maps doesn't make them for libraries either. It's a small gain: 0 to 3% of a build on five open-source apps. [Linking libraries](how-it-works#linking-libraries)
- **A repeated build compiles only what changed.** It used to analyze your whole app to find out that most of it was in the cache already. It now keeps a hash of what each module's output follows from, and goes straight to the modules where that differs. On GitHub runners with 4 cores, a build with nothing changed takes 5 to 23% less time on five open-source apps and the same on a sixth. [A repeated build compiles only what changed](how-it-works#a-repeated-build-compiles-only-what-changed)
- A repeated build also reuses each module's type-check block, so it no longer makes them all again. TypeScript still checks the whole app every time. [Reusing output between builds](how-it-works#reusing-output-between-builds)
- **A repeated i18n build reads a translation file again only once it changes.** The rest come from the output cache. On a GitHub runner with 4 cores, paperless-ngx, with 37 translation files, builds again in 4.5 seconds instead of 5.7, with 1.6 GB instead of 2.0. A first build is no faster. [Internationalization](i18n#the-build)
- **A repeated build of a zone.js app rewrites `async` functions only in the chunks that changed.** zone.js can't follow a native `await`, so esbuild goes over each finished chunk. On GitHub runners with 4 cores, a build with nothing changed takes 12% less time on openproject, 10% on squidex and 8% on paperless-ngx. After an edit it's 2 to 8%, because the largest chunk is often the one that changed. [Polyfills and zone.js](migrating-from-ng-build#polyfills-and-zone-js)
- With an `anyComponentStyle` budget, a repeated build no longer minifies every component stylesheet to measure it, only the ones that changed. It's a small gain: 0 to 3% of a build with nothing changed on six open-source apps. [Budgets](migrating-from-ng-build#budgets)
- **With `ssr`, the public folder is copied once.** Vite put a second copy into the server's folder, which nothing serves from, and `ng build` has none there. On an app with 58 MB of public files, a repeated build writes 58 MB less. Set `environments.ssr.build.copyPublicDir` if your server reads files from its own folder. [Server rendering](server-rendering#with-angular-ssr)

### Dev server

- **In an app built from NgModules, an edit no longer compiles every component of the module again.** A method added to one component used to invalidate each component that can use it. The plugin now compiles only the files whose output can differ. On OpenProject, whose frontend works that way, a class edit went from 8.6 s to 1.1 s until the whole start page was served again, measured on a Mac. [Editing a component that an NgModule declares](how-it-works#editing-a-component-that-an-ngmodule-declares)
- The dev server of such an app starts sooner and holds less memory, because its components share one copy of what the module declares. OpenProject's start page took 7.0 s to serve cold instead of 11.6 s, with 4.6 GB instead of 6.6 GB. Apps of standalone components see little of this.
- It also reads what each module declares on several threads. On a GitHub runner with 4 cores, openproject's start page is there in 9.7 s instead of 10.8 s after a restart, and in 17.5 s instead of 19.0 s with no cache. After a restart, five other apps changed by 2% or less. And it reads a file that many modules use once instead of once for each, which takes another 5% off the processor time of an openproject start. [Editing a component that an NgModule declares](how-it-works#editing-a-component-that-an-ngmodule-declares)
- **A cold start finds the packages to bundle without crawling your app.** The native engine already follows your app's imports, so Vite gets its answer from there. On GitHub runners with 4 cores, the first page of a cold start came 23% sooner on kavita, 21% on bitwarden and 10% on paperless-ngx, with no clear difference on three other open-source apps. Entry points that only a library's main one names, as in `@ng-bootstrap/ng-bootstrap`, are bundled from the start instead of when the page asks, and so are your [`polyfills`](configuration#polyfills), which used to make Vite bundle everything twice. [Finding the packages to bundle ahead](how-it-works#finding-the-packages-to-bundle-ahead)
- **A restarted dev server doesn't compile the same page again.** It reads ngp's output for each unchanged module from the [output cache](configuration#cache), as `vite build` and Vitest do. On GitHub runners with 4 cores, six open-source apps show their start page 5 to 40% sooner after a restart: paperless-ngx in 2.5 s instead of 4.2 s, openproject in 7.1 s instead of 10.6 s. [A restarted dev server](how-it-works#a-restarted-dev-server)
- **A restarted dev server analyzes nothing until you edit a class.** It keeps a hash of what each module's output follows from, as a repeated build does, and serves the modules where that's the same straight from the cache. On GitHub runners with 4 cores, openproject's start page is there in 4.4 s instead of 5.6 s, and its server takes 1.1 GB instead of 2.1 GB until you edit a class. Bitwarden's takes 1.2 GB instead of 1.7 GB. [A restarted dev server](how-it-works#a-restarted-dev-server)
- **A restarted dev server type-checks the files your page doesn't use without analyzing them.** It keeps their type-check blocks from the last start. On GitHub runners with 4 cores, a restarted server on Squidex holds 0.55 GB instead of 0.75 GB. On the five other apps we measured, whose start page needs most of the program or whose program is small, it changes little. [Type-checking](type-checking#how-it-works)
- **A restart no longer works out again where your app's imports lead.** The dev server reads what it found last time as it starts, and checks only what changed since. Only a very large app gains from it: six open-source apps showed no difference. [Analyzing only what the page asks for](how-it-works#analyzing-only-what-the-page-asks-for)
- **The dev server's first type-check costs less.** Angular's compiler makes a type-check block for each component as it compiles it, and the check used to have every block made a second time. It now takes the first one, and a restart finds it in the cache. On GitHub runners with 4 cores, a restarted server uses 27% less processor time until its first check is done on openproject, 30% less on kavita, 25% less on paperless-ngx and 7% less on squidex and super-productivity. Afterwards it holds 2.1 GB instead of 2.5 on openproject and 760 MB instead of 910 on kavita. [How type-checking works](type-checking#how-it-works)
- **Fewer template edits wait.** The plugin holds an update for up to 50 ms when the template reads a member the component's class doesn't name, in case the same save adds it. An inherited member, or what a structural directive hands its template, counted as one on every edit. Now a member the page's templates read before doesn't. On GitHub runners with 4 cores a template edit went from 60 to 27 ms on paperless-ngx and from 61 to 38 ms on squidex. The templates edited on four other apps never waited. [Component HMR](how-it-works#component-hmr)
- **With Tailwind, a template edit no longer waits for the stylesheet.** Tailwind makes its CSS again after every template edit, and the browser used to get that first. Now it gets the template first, and the CSS about when it did before. On GitHub runners with 4 cores, a template edit on bitwarden went from 874 to 102 ms. [Component HMR](how-it-works#component-hmr)

### Performance

- An i18n build reads its translation files once, and on a thread of their own while your app compiles. Before, an XLIFF 1.2 file, the format `ng extract-i18n` writes by default, was parsed twice, a JSON one went through the XML parsers first, and all of it held up the end of the build. On top of the source maps below, paperless-ngx, in 38 languages, builds in 4.5 seconds instead of 8.0 on an Apple M4 Max, as the median of three runs each, and every file comes out the same. With less than a megabyte of translation files there's no thread, because starting one takes longer than reading them. [Internationalization](i18n#the-build)

### Type-checking

- If you set `typeChecker: 'tsrs'`, update tsrs to 7.1.0 or newer: `npm install -D tsrs@latest`. The preview we tested with until now could report a type error in correct code on a busy machine, now and then, and fail the build. The plugin's tests run on 7.1.0. It also has binaries for Intel Macs and Windows, which the previews didn't. [Checking with tsrs](type-checking#a-preview-of-tsrs-can-report-false-errors)

### Fixes

- With `ssr`, an app whose Vite config sets something on `environments.ssr` and nothing on `environments.client` builds again. Vite builds environments in the order the config names them, so the server came first, and with `@angular/ssr` the build stopped with "the browser build has to run before the server build". [Server rendering](server-rendering#with-angular-ssr)
- `vite build` no longer hangs when another plugin changes a TypeScript file's code before this plugin compiles it. In an app of more than about a hundred files the build could stop for good, with no error and no processor use: on OpenProject's frontend, 11 of 40 builds on GitHub's runners did. It's in 22.3.1 to 22.3.6, and in 22.4.0-next.2.1 to 22.4.0-next.2.7. [How it works](how-it-works)
- In the dev server and under Vitest's watch mode, the components of an NgModule come back once you repair it. While a class in its `declarations` isn't exported, or the module's file has a syntax error, Angular can't tell what the module declares, and each of its components loses its scope: its page fills with NG8001 for elements that exist. After the repair only the file you edited was compiled again, and the others kept the errors until you edited them or restarted. [Components an NgModule declares](how-it-works#components-an-ngmodule-declares)
- A cached build no longer reports NG8011 by slots a component used to have. The warning says that content won't land in its `<ng-content>` slot because a control flow block is in the way, and it depends on the other component's template. The output cache didn't look there: after an edit to that component's slots, `vite build` and Vitest kept the old warning, or left out a new one, until the file that uses it changed too. If your tsconfig makes the check an error, a build could pass that should have failed. The first build after the update compiles the app's modules again, since every cache key is new. [Reusing output between builds](how-it-works#reusing-output-between-builds)
- In the dev server, a lazy route opened after a template edit no longer loads a second copy of the edited component. The page logged NG0912, and later edits showed on one route only, until a reload. [#281](https://github.com/push-based/vite-plugin-ngp/issues/281), [Component HMR](how-it-works#component-hmr)
- In the dev server, a Tailwind class used for the first time in a template gets its CSS when you save, with `@tailwindcss/vite` or `@tailwindcss/postcss`. The template updated in place, but the stylesheet Tailwind builds from it didn't, so the element had the class and no style until a reload. A component's own stylesheet that imports Tailwind's utilities is updated the same way. [#282](https://github.com/push-based/vite-plugin-ngp/issues/282), [Component HMR](how-it-works#component-hmr)
- `vite build --watch` of a library builds again after an edit to a component's template, its `styleUrl` file or a Sass partial one of its styles imports, and writes the edit into the package. A template edit used to build again with the old template, and an edit to a stylesheet or a partial started no build at all. [#298](https://github.com/push-based/vite-plugin-ngp/issues/298), [Building a library](libraries#watch-mode)

## 30 December 2026

### Dev server

- The dev server starts sooner on a large app and holds less memory. The first directive or pipe a page asked for made ngp's analyzer go through every file of the app, to find the NgModule that declares it, and keep them all. The plugin now finds the files that can hold an NgModule first, by reading only imports, and the analyzer looks in those. The compiled output is the same. An app whose tsconfig `include`s all its files gets the earlier start, but the first type-check still fills the memory, unless you set `typeCheck: false`. Builds, Windows and `engine: 'wasm'` work as before. [How it works](how-it-works#analyzing-only-what-the-page-asks-for)
- A dev server holds about 70 MB less. It no longer loads TypeScript or `@angular/compiler-cli`, which it needed only to read your tsconfig, to compare a component before and after an edit, and to link libraries. A separate process reads the tsconfig and exits, Vite's parser compares the edit, and the linker loads with the first library that needs linking, so a start with no cache still holds them. Measured on a Mac, on an app of 26,000 modules whose dev server takes 2 GB. An edit that needs a page reload also stops waiting for ngp to analyze the file first. See [How it works](how-it-works#what-a-dev-server-doesnt-load)
- **A template edit is on the page in about 23 ms, down from 67.** The plugin held every template update for 50 ms in case the same save also changed the component's class. It now holds one only when the template reads a member the class doesn't have yet. See [How it works](how-it-works#component-hmr).
- **An edit of a component's class shows up sooner, by more than a quarter.** The type-check after it used to start while the page was still reloading, and took the cores the reload needed. It now starts when the server has gone quiet, 2.2 seconds after the edit at the latest. In the same app: 730 ms, down from 1,011. See [Type-checking](type-checking).
- A page no longer sends one request per component when it loads or reloads. Angular's HMR code has every component ask for an update to itself at load, and the answer was almost always empty. The page now asks once for all of them. [Component HMR](how-it-works#component-hmr)

The two edit times were measured on GitHub's four-core runners, on an app of 26,000 modules.

### Performance

- An i18n build no longer makes source maps it throws away. The plugin made one for every translated chunk in every locale, even when the build writes none. paperless-ngx, in 38 languages, built in 8.9 seconds instead of 10.4 on an Apple M4 Max, as the median of three runs each, and every file came out the same. A build with `build.sourcemap` on still makes them all. [Internationalization](i18n#the-build)

### This site

- The home page now says what the plugin is for: the bridge between Angular and Vite, and nothing past that. It lists what the plugin does next to what it leaves to Angular, to Vite or to a meta-framework, and no longer describes the plugin as compiling one module at a time, which is how the dev server works today and not what the plugin is. Each benchmark card now shows the plugin's number over the other tool's, with the app it was measured on. The four-tool comparison is no longer on it. [Compared with alternatives](comparison) still has it.
- The home page's setup section starts from the app you have, with a tab each for an Angular CLI app, an Nx workspace, an Analog app and no app yet. The Nx tab has the generator's command for one project, the targets it writes, and what was and wasn't checked. [Migrating inside an Nx workspace](nx)
- The home page has the recording of the Angular Meets Vite livestream of 18 December 2026, with its chapters, and plays it in the page. It asks YouTube for nothing until you press play. [How it works](how-it-works)
- The home page ends with ten questions, each a toggle with its answer: what ngp is, whether it's production ready, how it differs from Analog, which Angular it runs on, what happens when Angular publishes ngp, and where it's weak. [Status and limits](status#where-its-weakest)

## 28 December 2026

### Migrating

- The `convert` generator moves the build and the dev server too. `nx g @push-based/vite-plugin-ngp:convert`, or `ng g`, now reads each app's `build` and `serve` targets and writes a `vite.config.mts` and an `index.html` in the project's folder, with every configuration as a Vite mode: `vite build --mode staging` builds what `ng build --configuration staging` built. In Nx the targets run Vite under their old names. In an Angular CLI workspace the scripts in `package.json` do. `scripts` are copied and loaded by the page, and `deployUrl` becomes `experimental.renderBuiltUrl`. A target with an option a Vite config can't say, such as `loader` or `serviceWorker`, is named and left alone. A library's ng-packagr target converts to the plugin's [library build](libraries) on `next`, and stays on ng-packagr on 22.3. `--targets=test` or `--targets=build` converts one kind only. A run without it now converts builds as well, so look at `--dry-run` first. See [Build and dev-server targets](converting-a-workspace#build-and-dev-server-targets)
- The plugin takes angular.json's `assets`, in its object form: `assets: [{glob: '**/*', input: 'src/assets', output: 'assets'}]` copies the files into `vite build`'s output and serves them in the dev server from where they are. It's for what `public/` can't do: files next to your sources or in `node_modules`, a subfolder of the output, part of a folder. `input` starts at Vite's root, and the string form (`"src/assets"`) is an error that says how to write the entry. With `i18n` every locale gets the files, and a copied script counts toward no budget. See [`assets`](configuration#assets) and [Migrating from ng build](migrating-from-ng-build#assets).

## 27 December 2026

### Libraries

- `vite build` can build an Angular library. With `library: true` the plugin compiles the library with ngp's partial compilation mode and writes the package ng-packagr writes, from the same `ng-package.json`: `fesm2022/` bundles, flattened declarations in `types/`, a `package.json` with `exports`, secondary entry points and assets. It needs `rolldown-plugin-dts` installed. On one library, built both ways and compared by hand, the files were the same as ng-packagr `22.4.0-next.0`'s, and the code the same apart from comments and whitespace. A second small library came out the same but for a chunk's name and how an enum is spelled. An import cycle ng-packagr reports isn't reported, `url()` in styles isn't inlined, `vite build --watch` misses template and stylesheet edits, and Windows wasn't tried. It's on `next` only, since ngp got partial compilation in Angular `22.4.0-next.2`. [Building a library](libraries), [`library`](configuration#library)

### Fixes

- The build's type-check no longer fails with `TS5069` when your tsconfig sets `declarationMap`, `declarationDir` or `isolatedDeclarations`. The check turns `declaration` off, which TypeScript doesn't allow next to those three, so it now turns them off too. [Type-checking](type-checking)

### Docs

- Component styles now covers a Sass import that builds under `ng build` and fails under Vite: a `@use` of a package file its `exports` don't list, such as `@use '@ng-select/ng-select/scss/mixins'`. Vite stops with "is not exported under the conditions", and `loadPaths: ['node_modules']` doesn't help. A `resolve.alias` entry for the package's folder fixes it, or a relative path in the stylesheet. [Component styles](styles#unexported-sass-files)

## 26 December 2026

### Testing

- Specs on jsdom run in Vitest's `vmThreads` pool unless your config chooses: the plugin sets `test.pool` when you don't. Vitest's own default builds a jsdom window for every spec file, and a vm pool builds one per worker: on a GitHub runner paperless-ngx's 1,944 tests took 123.9 seconds in the default pool, 1.6 times Jest's time, and 63.8 in `vmThreads`, 1.7 times faster than Jest on that runner. Spec files then share a window, and a spec that changes `process.env.TZ` fails in a worker thread, so a suite can fail that passed before: `test: {pool: 'forks'}` puts it back. A config with `test.pool`, `isolate: false`, browser mode, `test.externalLibraries` or another environment than jsdom runs as it did. See [The pool specs run in](testing#the-pool-specs-run-in)

## 25 December 2026

### Migrating

- One command moves a workspace's unit tests to the plugin. `nx g @push-based/vite-plugin-ngp:convert`, or `ng g` in an Angular CLI workspace, reads every `@angular/build:unit-test` and `@nx/angular:unit-test` target and writes the Vitest config, the setup file, the target or scripts and the packages that say the same. The old target is deleted, or kept as `test-legacy` with `--keepLegacy`, and a target it can't carry over is named and left alone. `--dry-run` shows the changes first. See [Converting a workspace](converting-a-workspace)

### Testing

- A test setup file is two lines. `setupTestBed()` from `@push-based/vite-plugin-ngp/testing`, or from `/testing/server` for the server platform, starts TestBed, resets it around every test, fails a test on an unknown element or property as the CLI does, and takes `providers`. Apps from `create-ngp` use it. A setup file written by hand keeps working. See [Testing with Vitest](testing#setup-node-on-the-server-platform)
- `fakeAsync` and `waitForAsync` work with `polyfills: ['zone.js']` and nothing else: no Analog setup file, no `zone.js/testing` import, no `globals: true`. The plugin loads zone.js ahead of your setup files and runs every test in zone.js's ProxyZone, for specs on Vitest's globals and for specs that import `it` from `vitest`, on jsdom, on the server platform and in browser mode. See [Zone.js and fakeAsync](testing#zone-js-and-fakeasync)
- Specs get the app's `polyfills`, as under `ng test`: the plugin imports them ahead of your setup files, and `@angular/localize/init` with the `i18n` option, so a component with `i18n` text renders in a spec. Before, the option only told the plugin to rewrite `async` functions. A suite whose own setup file loads zone.js in an order it depends on sets `test: {polyfills: false}`. See [`test.polyfills`](configuration#test-polyfills)

## 23 December 2026

### Fixes

- Under `vitest --watch`, a spec no longer reruns with an empty template when the plugin reads the template in the middle of a save. On Linux the watcher could report the save's first step, which empties the file, and drop its report of the second, so the spec ran against nothing until the next save. See [Testing with Vitest](testing)
- A `styleUrl` or `styleUrls` entry that names a missing file fails with `NG2008: Could not find stylesheet file`, as under `ng build`. The dev server served the component unstyled with no error, and `vite build` failed on an import of the file with the plugin's internal query in it. See [Troubleshooting](troubleshooting#styles-missing)

## 22 December 2026

### Fixes

- `fileReplacements`, `polyfills`, i18n and `bundle` budgets named after an entry work on Windows. The plugin compared the paths it resolved, with backslashes, to Vite's, with forward slashes, so a replaced file kept its content, no entry imported its polyfills or i18n's setup, and a zone.js app failed with `NG0908`. CI now runs their tests on Windows. [#249](https://github.com/push-based/vite-plugin-ngp/issues/249), [Paths on Windows](how-it-works#paths-on-windows)
- With `ssr` in the dev server, a template edit is no longer lost when the server compiles the component between the edit and the browser's fetch of the update, as a server render can. The page kept the old template, with no reload and no message. [#258](https://github.com/push-based/vite-plugin-ngp/issues/258), [Component HMR](how-it-works#component-hmr)
- The plugin finds Angular libraries that a project's `package.json` lists under `peerDependencies`. In a monorepo whose projects list nothing else, NgRx and the like weren't inlined under Vitest or bundled on the server, so Node loaded them unlinked. [#39](https://github.com/push-based/vite-plugin-ngp/issues/39), [Testing with Vitest](testing#what-the-plugin-does-under-vitest)
- With `@angular/ssr` on Windows, the dev server renders the first page when its dependency cache is empty. It answered with a 500, "There is a new version of the pre-bundle", because Vite's dependency scan got the server entry's path with backslashes and found nothing; a reload worked. Builds weren't affected. CI now runs the `@angular/ssr` tests on Windows. [Paths on Windows](how-it-works#paths-on-windows)

## 21 December 2026

### Builds

- `vite build` now analyzes its program ahead of its transforms, on the analyzer's own threads, instead of one file at a time on Node's main thread. On a 4-core GitHub runner the 5,000-component generated app built in 23.5 s against 25.1 s without it, with `typeCheck: false`, and in 31.0 s against 32.1 s type-checked, for about 0.1 GB more memory; at 1,000 components the difference is inside the noise. Native engine, four or more cores, `vite build` without `--watch`. [How it works](how-it-works#compiling-one-module)
- `vite build` no longer runs the build optimizer over your own modules that have nothing for it to mark. ngp marks its definitions pure itself, so for a compiled component, directive, pipe, service or NgModule the pass parsed the module and changed nothing a bundle shows; only a module with a `new InjectionToken` or downleveled decorator metadata still goes through. On a GitHub runner, with `typeCheck: false`, the 5,000-component generated app built in 27.9 s against 35.4 s for release 22.4.0-next.2 in the same run, with the source-map change below included. Bundles are unchanged: the same bytes for the playground and this site, and the same size for eight of nine real apps, the ninth within 4 bytes. [How it works](how-it-works#the-build-optimizer)
- `vite build` no longer generates source maps it won't write. With `build.sourcemap` off, which is Vite's default, the plugin made a map for every module it compiled and handed it to Rolldown and to the output cache. On a GitHub runner, the 5,000-component generated app's build with `typeCheck: false` went from 45.0 s and 4.40 GB to 43.2 s and 4.03 GB. A build with `build.sourcemap` on is unchanged. [Vite settings the plugin reads](configuration#vite-settings-the-plugin-reads)
- A type-checked `vite build` no longer generates every component's type-check block twice. ngp writes a module's block while it compiles the module, and the build's check now reads that one. On a GitHub runner, the 5,000-component generated app's type-checked build went from 44.5 s and 6.19 GB to 39.1 s and 5.59 GB, and the 1,000-component app's from 10.2 s to 9.0 s. The errors, their positions and the bundle are the same. [Type-checking](type-checking#how-it-works)

### Docs

- The docs menu works the way other docs sites' do. On a phone it sits under the header wherever you scroll, opens over the page, and stays open with the tapped page marked until that page has loaded. A link that used to do nothing in a tab opened before a docs deploy now loads the page. On a wide screen the sidebar keeps its scroll position from page to page and shows the page you're on. The pages behind [Real apps](benchmarks) show while you're in that group.
- The numbers from the benchmark's laptop runs of October and 2 December are gone from the docs. Every figure on [Performance](performance) and [Benchmarks on real apps](benchmarks) is from GitHub's runners, and the passages on other pages that quoted a laptop run now say what happens without the number, or give the runner's. The laptop runs' result files are deleted from `bench/results/`, which now holds runner runs only.
- The home page's numbers for generated apps now come from the GitHub runner run of 21 December instead of a laptop run from October: the first page of a 5,000-component app 2.5 s after a cold start, where `ng serve` takes 44.7 s, and a template edit in 60 to 73 ms. It has a card for the production build too: 23.9 s type-checked at 5,000 components, where `ng build` takes 46.3 s. The repo's README and [Compared with alternatives](comparison#when-compilation-happens) quote the same run. [Performance](performance)
- [Performance](performance) and [Benchmarks on real apps](benchmarks) are measured again with the four build changes above, on the `22.3.x` branch. On the 5,000-component generated app a type-checked build takes 23.9 s, against 46.3 s for `ng build` and 46.2 s for Analog with its type-check on, and a build without type-checking 22.9 s against Analog's 29.7 s. Type-checked with tsrs, the plugin's build also holds the least memory of the three, 3.77 GB. On the nine real apps the plugin's build is 1.3 to 8.1 times faster than the app's own tool, where it was 1.2 to 7.7 times. These replace the build numbers in the entry below.
- [Performance](performance) now shows GitHub runner runs from 14 and 21 December, on Angular 22.3.2, in place of a laptop run from October. Production builds are compared on the same work: type-checked, the plugin builds the 5,000-component app in 33.4 s against 44.3 s for both `ng build` and Analog with its type-check on, and without type-checking it ties Analog, 28.9 s against 28.6. The plugin's builds there run with `cache: false`, because a cold build otherwise also writes a cache it never reads. [Type-checking](type-checking#checking-with-tsrs) gives the runner's tsrs and `tsgo` figures too.

## 20 December 2026

### Releases

- Plugin 22.3.0 is out, the first release numbered after the Angular minor it's built for. It runs on the same Angular 22.3 as 0.4.7, and `latest` now points at it. Move `^0.4` to `~22.3.0` to get it. [Versions and releases](versions)
- Plugin 22.4.0-next.2 is out under the `next` tag, for Angular `22.4.0-next.2`. Its ngp build comes from that prerelease, and it accepts exactly that release; Angular 22.3 stays with 22.3.0 under `latest`. Nothing in the plugin had to change: its 268 tests, create-ngp's 38 and the playground's 33 specs pass, and the playground and this site build. [Compatibility](compatibility#how-22-4-0-next-2-was-checked)

### Docs

- The docs site now has two versions. The root describes the 22.3 line, built from its branch, and [`/next/`](https://push-based.github.io/vite-plugin-ngp/next/) describes the next release, built from `main`. Pick one in the header. [Versions and releases](versions)

## 18 December 2026

### Releases

- Releases are now numbered after the Angular minor they're built for. The next release is 22.3.0, for Angular 22.3, and comes after 0.4.7. Angular's prereleases get plugin prereleases with the same name, such as `22.4.0-next.2`, under the `next` tag, and each Angular minor gets fixes in a line of its own. [Versions and releases](versions)

### Docs

- The docs site can now show one version per release line, as angular.dev does: the stable docs at the root, `next` for the prerelease line, and every older minor at its own address. A picker in the header goes to the same page in another version, and a banner on every version but the stable one says which line it describes and links to the stable page. Until the plugin's first minor branch exists there's one version, so the site looks as before. [Versions and releases](versions) says which line to read.

## 14 December 2026

### Docs

- [Benchmarks on real apps](benchmarks) and [Status](status#what-has-been-measured-and-what-hasnt) no longer name a fix for ThingsBoard running out of memory. The pull request they pointed to is closed: it freed memory by telling ngp's analyzer that unchanged files had changed, a misuse of its invalidation API. There's no fix yet.

## 15 December 2026

### Benchmarks

- [Benchmarks on real apps](benchmarks) has new numbers for all nine apps, eight of them with the plugin checking types with [tsrs](type-checking#checking-with-tsrs). Its builds are 1.2 to 7.7 times faster than the app's own tool, up from 1.03 to 7.3 on 8 December, and hold less memory than it on eight. Two changes can be behind that, tsrs and the [build change of 11 December](how-it-works#compiling-one-module), and the run doesn't separate them. Bitwarden checks with `tsgo`, because tsrs reports a type error there that fails its build. [What changed since 8 December](benchmarks-method#what-changed-since-8-december)
- The page now has the comparisons it held back because the plugin was slower. The spec suites of Super Productivity, DSpace and paperless-ngx run 1.5 to 3.3 times slower under Vitest with the plugin than under Karma or Jest, and Ghostfolio's warm run 1.5 times slower. OpenProject's dev server, slower on 8 December, is now 1.1 to 1.3 times faster than `ng serve`. [Running the specs](benchmarks#running-the-specs)
- [Performance](performance) has the 5,000-component app on current versions, on a GitHub runner, next to October's laptop run. tsrs names a type error there in 894 ms where `tsgo` takes 1.94 s.

## 13 December 2026

### Docs

- [Migrating from Analog](migrating-from-analog) now swaps Analog's compiler and keeps the rest of Analog, where it used to take an app off Analog to plain Vite. In an Analog app, `ngp()` takes `angular()`'s place, `oxc: {}` turns Vite's TypeScript transform back on, and one `inline` line keeps `@analogjs/vitest-angular` working. File routes, page `load` functions, API routes, Markdown content, Nitro, prerendering and the specs stay as they are. That was checked on an Analog 3.1.0 app, including Markdown content and Analog's Vitest setup, which no one had tried with the plugin before. The specs-only path keeps Analog's setup file and `ng test` builder.

## 11 December 2026

### Builds

- `vite build` is faster and holds less memory on a large app. ngp keeps a fingerprint of every file and every file's output for the next rebuild, and a build that runs once has no next rebuild, so the plugin now turns that off there. On a GitHub runner, the 5,000-component generated app built in 46.9 s and 5.78 GB, against 52.0 s and 6.11 GB before. The dev server, `vite build --watch` and Vitest are unchanged. [Compiling one module](how-it-works#compiling-one-module) has the numbers.

### Benchmarks

- [Performance](performance) no longer has a playground column. It was this repo's own demo app, about 20 components: smaller than the smallest generated app, and the Angular CLI can't build it, so its column showed `n/a` in every `ng serve` and `ng build` row. The generated apps' numbers haven't changed. The one figure that moves is the range of the plugin's fastest template edits, 56 to 61 ms where the page said 56 to 66, because the widest value was the playground's.

## 9 December 2026

### Benchmarks

- [Benchmarks on real apps](benchmarks) and [Performance](performance) now open with a table of what the plugin changed, and each section lists its findings under its table. Explanations only some readers want, such as [why an edit's median depends on macOS's file watcher](performance#template-edits), open when you click them. Everything missing from the real-app results is in one table, [What isn't on this page](benchmarks#what-isnt-on-this-page). [What the apps needed](benchmarks-method#what-the-apps-needed) and [What changed since 2 December](benchmarks-method#what-changed-since-2-december) moved to the method page. No number changed.
- The real-app benchmarks are now pages you can click through, where one page held everything. [Benchmarks on real apps](benchmarks) keeps the results. [How the real-app benchmarks are run](benchmarks-method) has the steps, the checks, the runs and machines, and the result files. Each of the nine apps has a page with links to its commit, its pin, its patch, its configs and its result files, the two commands that run it, and what it needed, such as [Ghostfolio](benchmarks-ghostfolio). The sidebar has a Benchmarks section for them.
- [Benchmarks on real apps](benchmarks) now covers nine open-source apps, up from two: Kavita, paperless-ngx, Squidex, OpenProject, DSpace, Ever Gauzy and Bitwarden's web vault join Super Productivity and Ghostfolio, up to 1,162 components, against the Angular CLI, Nx or webpack, on GitHub's runners only. The plugin restarts the dev server 1.7 to 15 times faster on seven of them and builds faster on all of them.
- The page now times each app's specs too: the spec files that pass under both, under the app's own Karma, Jest or `ng test` and under Vitest with the plugin. A whole suite runs about twice as fast as `ng test` on Squidex and OpenProject; the comparisons with Karma and Jest are being measured again. [Running the specs](benchmarks#running-the-specs)
- The CLIs' restarts on the runners were cold starts in the last run. GitHub sets `CI=true`, and the Angular CLI turns its build cache off when it sees that; the harness now runs every timed command without it. Ghostfolio's Nx restart is 11.8 seconds where the last run had 21. [What changed since 2 December](benchmarks-method#what-changed-since-2-december)
- [Status and limits](status#where-its-weakest) now says where NgModule apps are weak: a component rendered before its NgModule's file has loaded, build memory on large shared modules, and no dev-server gain when the first page loads nearly everything.

### Component styles

- Sass and Less now work in a component's inline `styles`. Set `inlineStyleLanguage: 'scss'`, angular.json's option under the same name, and Vite compiles each inline style before ngp scopes it, in the dev server, in builds and under Vitest. A relative `@use` resolves from the component's folder, and an edit to the style or to a partial it uses updates the component in place. Before, inline styles had to be plain CSS, and an app made with `ng new --style=scss` had to move each one into a file. `<style>` elements in templates are still plain CSS. [Inline styles](styles#inline-styles)
- Plain-CSS inline `styles` now go through Vite too, in the dev server and in builds, as they go through the CLI's pipeline under `ng serve` and `ng build`. Your PostCSS config runs on them, and an `@import` of a file is inlined, found from the component's folder. Before, they shipped as written. If you have a PostCSS config, check your inline styles after updating; an app without one ships what it shipped. `processInlineCss: false` brings the old behavior back. [Plain CSS through Vite](styles#plain-css-through-vite)

### Fixes

- An app with two or more components in one NgModule starts in the dev server with HMR on. Before, the page stayed empty with `Cannot access '...' before initialization`, and such an app needed `hmr: false`. For HMR, each component imported every other component of its NgModule, and in the dev server two files that import each other can't both run first. Now the NgModule's file gives its components what their templates can use. One case is left, and it warns in the browser console: a component rendered before the page loaded its NgModule's file. [#198](https://github.com/push-based/vite-plugin-ngp/issues/198), [Components an NgModule declares](how-it-works#components-an-ngmodule-declares)
- An app without `@angular/localize` type-checks with `skipLibCheck: false`. The plugin's type declarations imported it for the `i18n` option's types, though it's an optional peer, so `tsc` and the plugin's own check in `vite build` stopped with `TS2307: Cannot find module '@angular/localize'` in `dist/i18n.d.ts`. The declarations no longer import an optional peer. [Compatibility](compatibility#what-the-package-accepts)

### Docs

- [Testing](testing#limits) says to set `polyfills: ['zone.js']` for a Zone.js app under Vitest, even when a setup file loads Zone.js, so `fakeAsync` works after an `await`.
- [Setup: jsdom](testing#setup-jsdom) suggests `pool: 'vmForks'` for a large suite, and what it costs: Vitest's default pool builds a jsdom window per spec file, and on paperless-ngx's 200 files `vmForks` took 10.2 seconds where the default took 31.5, but spec files then share a window.
- The figures on the Performance and Benchmarks pages fit the page. They were drawn wider than the docs column, so each was cut on the right, and the at-a-glance table lost its last column, the one with how many times faster the plugin is. Each bar now also carries how many times the plugin's number it is, at every app size and where the plugin loses too, and each figure says under its axis that shorter is better and when and on what it was measured. In the tables, numbers are right-aligned and a value stays on one line with its unit. [Performance](performance#starting-the-dev-server), [Benchmarks on real apps](benchmarks#starting-the-dev-server)
- The figure that opens the Performance and Benchmarks pages now draws each metric's bars one under the other, from the same edge, where each tool had a short bar in its own column. A metric's longest bar is 1.5 to 1.8 times as long as it was, and how much shorter the plugin's is can be seen without reading a number. [Performance](performance), [Benchmarks on real apps](benchmarks)

### Windows

- Edits update the page on Windows. A template edit logged `hmr update` and the page stayed as it was: a component that another file imports listened for an id made of its full path, and the plugin sent the path from the root. An edit to an external template wasn't sent at all. [#181](https://github.com/push-based/vite-plugin-ngp/issues/181), [Paths on Windows](how-it-works#paths-on-windows)
- An edit to an inline `template` that makes the file longer or shorter compiles on Windows. Before, the module answered 500 with `NG5002` or a parse error, on every request, until the edit was reverted. [#182](https://github.com/push-based/vite-plugin-ngp/issues/182), [Paths on Windows](how-it-works#paths-on-windows)
- `vite build` type-checks a template that binds a child component's `input()` or `output()` on Windows. Before, the check failed with `TS2307: Cannot find module '//?/C:/...'`. [#185](https://github.com/push-based/vite-plugin-ngp/issues/185), [Paths on Windows](how-it-works#paths-on-windows)
- All three had one cause: ngp's engine and Vite spell a file's path differently on Windows, and the engine took each spelling for a file of its own. The plugin now translates paths in both directions, and CI runs the plugin's edit tests on Windows on every change. [Status](status)

## 8 December 2026

### Fixes

- A browser extension's pages under WXT, and any page on another origin than the dev server, now get their component stylesheets and the type-check overlay. Before, a `styleUrl` file and the overlay's script were asked for by URLs the browser resolved against the page, so they got a 404: components rendered unstyled, on the first load and again after every template edit, and type errors never showed in the page. With Vite's `server.origin` set, which WXT does for you, both now come from the dev server. [How it works](how-it-works#pages-on-another-origin)
- With a `base` other than `/`, type errors show in Vite's overlay again. The overlay's script was added to the page without the base, so the dev server answered 404 and errors showed in the terminal only. [Type-checking](type-checking)

### Benchmarks

- The benchmark never checked that a production build rendered. Its waits for the app and for a lazy route after a build returned at once, because the harness handed Puppeteer the gate's source rather than a call to it. The build numbers on both benchmark pages were checked for a clean exit and no console errors, not for what rendered, and the pages now say so. Dev-server and edit checks weren't affected. The next runs check builds in full. [Benchmarks](benchmarks#how-it-was-measured), [Performance](performance#what-was-measured)

### Docs

- The Performance and Benchmarks pages now open with an at-a-glance table: cold start, restart, template edit, production build and dev-server memory, one column per tool, with how many times lower the plugin's medians are than the CLI's. At 5,000 components that's 17 times on a cold start and 49 on a restart; on the real apps, 24 to 27 times on a template edit. [Performance](performance), [Benchmarks on real apps](benchmarks)
- `@oxc-angular/vite` carries a warning triangle in every table and figure on the Performance page, and in the home page's figure. VoidZero built it as an experiment: it's missing features, may not behave as `ng build` does on a real app, and is looking for maintainers. Its numbers show what a compiler in Rust can reach, not a tool to rely on. [Performance](performance)

## 7 December 2026

### Docs

- Migrating from Analog now starts with the common case: an Angular CLI app that uses Analog only to run its specs under Vitest. Swapping `angular()` for `ngp()` and inlining `@analogjs/vitest-angular` keeps Analog's setup file and `ng test` working, and `ng build` doesn't change. The section covers the two switches NgModule specs need, snapshots, Zone.js with `fakeAsync`, and dropping Analog entirely with a snapshot serializer of your own. It was run on an `ng new` app set up with `ng g @analogjs/vitest-angular:setup`, zoneless and with Zone.js. [Moving the specs off Analog](migrating-from-analog#swapping-the-compiler-for-your-specs)
- `fakeAsync` works under the plugin with Analog's Zone.js setup file, which the Testing page listed as not working. [Testing with Vitest](testing#limits)

## 6 December 2026

### Docs

- A new page, Migrating from Analog, takes an Analog 3 app to plain Vite with this plugin in ten steps, each with the code before and after and a check: packages, the Vite config, file routes into a route table, page `load` functions into resolvers, API routes into Express, server rendering and prerendering with `@angular/ssr`, Markdown content, and the specs. It was run on an app from `create-analog` 3.0.1 with layout, parameter and not-found pages, a page load, API routes, a Markdown post and prerendering added, and ends with a prompt for doing the migration with an AI assistant. [Migrating from Analog](migrating-from-analog)

## 5 December 2026

### Windows

- The plugin runs on Windows on x64. The package now carries a native ngp engine for it, built from Angular's source like the others, and paths come back in a form Vite resolves. Before, `vite build` stopped on Windows before compiling anything, and the only way was WSL 2. Windows on arm64 still needs WSL 2. [Status](status)

### Fixes

- With `entryOnlyTsconfig: false`, the analyzer selects the same files as TypeScript: inherited `files`, `include` and `exclude` resolve from the config that declares them, and `exclude` now works on `engine: 'wasm'` too. Projects extending a generated config such as WXT's `.wxt/tsconfig.json` no longer scan neighboring projects. [Configuration](configuration#entryonlytsconfig)

## 4 December 2026

### Fixes

- Editing the template of a component outside Vite's root, like a library's in `libs/` next to the app in `apps/web`, now updates the page in place. Before, the edit did nothing: Vite only watches its root, and the plugin never told it about the template. A `server.watcher.add()` you added for this can go. Under `vitest` in watch mode, the same edit reruns the component's specs. [How it works](how-it-works#component-hmr)
- An app whose `package.json` sits above Vite's root, like `apps/web` in a monorepo with one `package.json` at the top, now gets `@angular/ssr`'s rendering and prerendering, and has its Angular libraries bundled and linked on the server and under Vitest. Before, the plugin read only a `package.json` in the root itself, found none, and fell back to the `render` contract with no libraries. It now takes the nearest one, as Node does. [Server rendering](server-rendering#with-angular-ssr)

### New apps

- `create-ngp --monorepo` puts the app, `app` or `app-ssr`, in `apps/web` of a monorepo, next to a library in `libs/ui` that the app imports by a path alias and compiles from source. One `package.json` at the top holds every dependency, `npm test` runs every project's specs, and `ngp-generate library <name>` adds more libraries. The scaffolder asks for the layout, or takes the flag. [Creating an app](creating-an-app#the-monorepo-layout)

### Generating code

- `ngp-generate` writes a component, service, directive, pipe, guard, interceptor or resolver into your app, as `ng generate` does: `npx ngp-generate c user-card`. File names and code follow the Angular CLI's own schematics, with specs for Vitest. It needs no `angular.json`, and comes with the plugin, so you don't install anything else. Vite has no generators of its own, and Vite+'s only write new packages into a monorepo. [Generating code](generating-code)
- `ngp-generate c orders --route orders` adds a lazy route to the new component in `app.routes.ts`. [Generating code](generating-code#routes)
- In a library, `ngp-generate` adds what it writes to the library's `src/index.ts`, so an app can import it at once. `--no-export` skips that. [Generating code](generating-code#libraries)
- `ngp-generate application admin` adds a second app to a monorepo, in `apps/admin`, with `dev:admin`, `build:admin` and `preview:admin` scripts. [Generating code](generating-code#applications)
- `ngp-generate library cart` adds a library to a monorepo from `create-ngp --monorepo`: `libs/cart`, with a component, a spec and an index, and `@<scope>/cart` mapped in `tsconfig.base.json`. [Generating code](generating-code#libraries)

### Type-checking

- With pnpm 11 and later, including the pnpm 12 that Vite+ installs with, installing the plugin no longer warns about an unmet `typescript` peer. The plugin used to depend on TypeScript 7 under an alias, and pnpm counted that as the plugin's TypeScript. Now it installs only TypeScript 7's binary for your platform, from `@typescript/typescript-<platform>-<arch>`, and runs it without starting Node first, which made each check start about 40 ms sooner on a MacBook. An install without optional dependencies gets one type-check error naming the missing package. [Type-checking](type-checking#where-its-weak)

### Vite+

- Specs run under `vp test` on jsdom and in Chromium through Vitest's browser mode, not only in Node on the server platform. Two things change from plain Vitest: the setup file imports from `vite-plus/test`, and the Playwright provider from `vite-plus/test/browser-playwright`, at the Vitest version Vite+ bundles. `vp migrate` makes both changes on an app that had the setups. CI now runs the `app` template's spec both ways after `vp migrate`. [Using Vite+](vite-plus#specs-on-jsdom-and-in-a-browser)
- One app in a new Nx 24.1 workspace runs under Vite+: `vp build`, `vp test` and `vp dev`, and `nx build`, `nx test` and `nx dev`. `nx serve` fails with `vite: command not found` until the app gets a `serve` script. The Vite+ page no longer lists `vp pack` as untried: it builds libraries, which the plugin doesn't, with or without Vite+. [Using Vite+](vite-plus#in-an-nx-workspace)

### Windows

- On Windows the plugin no longer tells you to set `engine: 'wasm'` when it finds no native engine. CI now runs the plugin on Windows with the wasm engine, and `vite build` fails there before compiling anything, so the message says to run under WSL 2 instead. Windows itself doesn't work yet; the page says what fails and what would fix it. [Status and limits](status#what-doesnt-work-yet)

### Docs

- A new page, Coming from Analog, sets the plugin next to Analog 3.0.1: its two layers, the setups side by side, its four compile paths, and its experimental ngp mode against this plugin. Analog's ngp mode analyzes every file at startup and type-checks inside each module's transform, so a type error stops the page; this plugin does neither. The page shows how to keep Analog's file routes and API routes with `ngp()` in place of `angular()`, which needs `oxc: {}` in the dev server, and maps each Analog feature and option to what replaces it here. [Coming from Analog](analog)
- The Comparison page described Analog 2.8.1. It now describes 3.0.1, with a column for its ngp mode. Two things changed for anyone choosing Analog: `@analogjs/platform` no longer turns type-checking on, so set `disableTypeChecking: false` yourself, and component HMR is on by default. [Compared with alternatives](comparison)
- A new Tutorial walks you through the plugin on a fresh app: a template edit that keeps the page's state, a class edit that reloads, a planted type error in the terminal and the overlay, then the spec and the build, with what you should see after each step. [Tutorial](tutorial)
- The Comparison page gave the plugin's version as 0.2.0. It now says 0.4.4 and the whole range it accepts, Angular `22.3.0-rc.0` up to, not including, `22.4.0`. [Compared with alternatives](comparison#maturity-and-installing-it)
- Getting started installs with npm and now runs with `npx vite` to match, where it said `pnpm vite`. Its `index.html` links your global stylesheet, so a moved app keeps its global styles. [Getting started](getting-started#3-point-vite-at-your-app)
- The Performance page now says up front that its figures are from 17 October 2026 and predate the oxc linker and the ngp built from 22.3.2, and points to the newer run on real apps. [Performance](performance)
- Every option on the Configuration page, `cache.dir`, `ssr.allowedHosts` and the other nested ones included, now has its own heading: its type, its default, what it does, when to change it, and an example where one helps. The table of contents and a link can now land on one option, and the table at the top links each name to its section. The `entries` default now names the `@angular/ssr` server, `src/server.ts`, which the plugin has always added and the page left out. [Configuration](configuration#options)
- Migrating from ng build now covers what an app needs beyond its build options. `ng serve`'s options each have their Vite setting, from `proxyConfig` to `liveReload`, with what changes in a proxy file. The scripts in `package.json`, `src/index.html` and the `test` target each say what they become. A new section has the per-file fixes the Benchmarks apps needed, each with what you see, why and the fix: type-only re-exports, decorator metadata, TypeScript transformers, TypeScript 7's stricter checks and template errors ngc doesn't report. The page also says what to read in which order, and Getting started's next steps start with it. [Migrating from ng build](migrating-from-ng-build#what-your-sources-may-need)
- The Nx page sets `resolve: {tsconfigPaths: true}` instead of a function that turns `tsconfig.base.json`'s `paths` into aliases. Run on Ghostfolio with the root at `apps/client`, it built the same files byte for byte. [Nx workspaces](nx#tsconfig-paths-resolve-through-vite)
- A new Troubleshooting page explains the plugin's errors and warnings, and the Angular, Rolldown, TypeScript and Yarn messages you meet because of it, each under a heading you can search for, with what to do. The page ends with how to make a minimal reproduction and file a bug. Configuration's table of startup errors moved there. [Troubleshooting](troubleshooting)
- A new Troubleshooting page explains the plugin's errors and warnings, and the Angular, Rolldown, TypeScript and Yarn messages you meet because of it, each under a heading you can search for, with what to do. The page ends with how to make a minimal reproduction and file a bug. Configuration's table of startup errors moved there. The plugin's messages that have an entry now end with a link to it. [Troubleshooting](troubleshooting)
- The home page no longer opens with "a prototype on a prototype" or tells you not to ship with it. It keeps the two facts that still hold: the plugin accepts Angular 22.3 only, and carries its own ngp build made from Angular's source. The Comparison page no longer says the plugin works with one Angular prerelease or that you build ngp yourself. [Status and limits](status)
- The home page's Setup section said to point the plugin at your ngp build. The package carries its own, so it now says what you do: install the package, add `ngp()`, put `index.html` in the project root, keep `main.ts`, and run `npx vite`. The snippet beside it starts with the install command. [Getting started](getting-started)
- The home page's What works section has two more cards: Generating code, for `ngp-generate`, and A monorepo, for `create-ngp --monorepo`. [Generating code](generating-code)
- The home page has a What works section: a card for each of type-checking, component styles, Vitest, server rendering, i18n, Nx, Vite+ and migrating from `ng build`, each linking its page, and a link to what doesn't work yet. [Status and limits](status)
- The home page's Measured section now says which run each number comes from. The generated apps' cards carry their date, 17 October 2026, their Angular, `22.3.0-next.2`, and the laptop, and note that they predate the oxc linker and the ngp built from `22.3.2`. Next to them is the restart chart from the Performance page. Two weak cards are gone: "Identical" output and "In place" edits make way for dev-server memory, 0.9 GB where `ng serve` holds 4.7 GB at 5,000 components, and production bundles within 3% of `ng build`'s. Below them, a separate block gives the real-app figures from 2 December on GitHub's runners: Ghostfolio restarts in 4.3 s where Nx takes 21, Super Productivity in 15 where `ng serve` takes 27, and a template edit lands in 130 to 190 ms where the CLIs take 3.5 to 4.5 s. Every card links the section it comes from. [Performance](performance), [Benchmarks on real apps](benchmarks)
- The home page starts with what you get, a dev server that compiles only what the page asks for, with Angular's own compiler and type-checking kept, and gives ngp's history second. Under it, and again at the end of the page, is the command that creates an app, with a tab for npm, pnpm, Yarn, bun and Vite+ and a copy button. On a phone the hero drops its logo, so the command and the buttons sit on the first screen. [Creating an app](creating-an-app#run-it)
- The home page now has a short "When to use which" next to `ng serve`, Analog and `@oxc-angular/vite`: when each compiles, whose compiler, whether it type-checks templates, and when to pick it. It says where the plugin loses: `@oxc-angular/vite` was faster and lighter on the generated apps, and the Angular CLI is still what to ship. [Compared with alternatives](comparison)
- Every docs page now ends with two links to GitHub. "Edit this page" opens the page's markdown in GitHub's editor, so a typo fix is a pull request away. "Report a problem" opens a new issue already titled with the page's name, its address in the body, and the `documentation` label; say what's wrong and what you expected. There's no "Was this helpful?" button: a yes or no doesn't say what to fix. [Getting started](getting-started) shows them at the end, as every page does.

## 2 December 2026

### Angular

- The ngp build the plugin carries is now made from Angular `22.3.2`, the latest stable release, in place of `22.3.0-rc.0`. The package brings its own ngp, so an app on `22.3.2` was still compiled by the release candidate's. The rebuild brings what Angular changed in ngp since then. It's a short list: ngp resolves `typeof import('…').Name` in a library's `.d.ts`, which TypeScript writes for a re-exported `as const` array; `@defer` no longer gets a warning for `prefetch when` with another expression than its main `when`; and the analyzer caches module resolutions. Diagnostics read as before, with their code once. Fixes in `@angular/compiler` itself were never held back: ngp loads the one your app installs. The Angular releases the plugin accepts haven't changed. [Compatibility](compatibility#angular-by-plugin-version)
- The range was measured again with the new build, and it stays `22.3.0-rc.0` up to, not including, `22.4.0`: nobody has to move Angular to take the next plugin release. On `22.3.0-rc.0`, `22.3.0` and `22.3.2`, all 177 of the plugin's tests and the playground's 33 specs pass and the playground builds, and Ghostfolio and Super Productivity build on `22.3.2`. `22.2.7` still fails when ngp loads. The page no longer says Angular keeps patches to fixes: that isn't true of ngp, and it says what the upper end rests on instead. [Compatibility](compatibility#how-the-22-3-range-was-checked)

### Benchmarks

- The real-app benchmarks ran again, on Angular `22.3.2` and the plugin with its rebuilt ngp, on GitHub's runners and on a laptop. The plugin restarts Ghostfolio's dev server in 4.3 seconds where Nx takes 21, and Super Productivity's in 15 where `ng serve` takes 27; builds take 18 seconds against 26 and 26 against 49. Every time is longer than in October's run for both tools, mostly because the runners were slower machines. One thing got worse on its own: on Super Productivity the plugin's dev server lost ground to `ng serve` since October, on the runners and on a laptop, and the cause isn't found. The ngp rebuild isn't it. [Benchmarks](benchmarks-method#what-changed-since-2-december)

### New apps

- Apps from `create-ngp` now set the two size budgets `ng new` sets: `vite build` warns when the initial bundle passes 500 kB or a component stylesheet passes 4 kB, and fails past 1 MB and 8 kB. Before, the templates set none, so an app could outgrow `ng new`'s limits without a word. They're in `vite.config.ts`, to change or delete. [Creating an app](creating-an-app#the-templates)
- `yarn create @push-based/ngp` works with Yarn 2 and later. It stopped with `ENOTDIR` before writing the app, because Yarn runs the scaffolder from a zip file and the scaffolder copied its templates in a way Yarn's zip support doesn't cover. Apps it writes also carry a `.yarnrc.yml` with `nodeLinker: node-modules`: under Yarn's default, Plug'n'Play, the first build failed with `'router-outlet' is not a known element`, because ngp's analyzer can't read Angular's packages from zip files. Plug'n'Play stays unsupported for apps you set up yourself. [Status](status#what-doesnt-work-yet)
- `npm create @push-based/ngp` now writes an app on Angular `22.3.2` instead of the release candidate. The `app-ssr` template pins `@angular/ssr` to `22.3.0`, on purpose: the Angular CLI releases that package, and `22.3.0` is its newest 22.3 release. [Creating an app](creating-an-app#what-the-scaffolder-changes)

### Docs

- A new page, [Creating an app](creating-an-app), covers `create-ngp` on its own: the command for npm, pnpm, Yarn, bun and Vite+, every option, what the scaffolder changes in the template, each file both templates write and why, and how to upgrade the plugin and Angular afterwards. Using Vite+ keeps what's particular to `vp create`.
- Configuration now covers what you'd look up: a table for each nested option (`ssr`, `i18n`, `test` and `budgets`), what the package exports, `extractMessages()` included, the environment variables the plugin reads, the Vite settings it reads, and every message it stops with when an option is wrong. [Configuration](configuration#ssr)
- Vitest reads `vitest.config.ts` instead of `vite.config.ts`, so an option you set only in `vite.config.ts`, such as `fileReplacements`, doesn't reach your specs. Apps from `create-ngp` have both files. Configuration now says how to share the options with `mergeConfig` or one file, and which options behave differently under Vitest. Its first example now lists every option with its real default. [Configuration](configuration#one-config-or-two)

## 27 November 2026

### Fixes

- `withEventReplay()` now works. Clicks made before the app hydrated were lost, in the dev server and in builds, with `@angular/ssr` and with `render` alike: Angular's server renderer only sets replay up when the document it renders into holds Angular's event dispatch contract script, which the Angular CLI adds at build time and the plugin didn't. The plugin now adds it, right after `<body>`, to the document the server renders into, and leaves the browser's `index.html` without it. With `@angular/ssr` and in the dev server there's nothing to change. With a `render` function, `vite build` writes the document as `dist/server/index.server.html`, one per locale with `i18n`: pass that to `render` in place of `dist/client/index.html`, or your build keeps losing early clicks. [Server rendering](server-rendering#event-replay)
- A dev server that renders pages with a `render(url, document)` entry could answer its first page with a 500: `ENOENT: no such file or directory, rename ...tsconfig.entry.<hash>.json.<pid>.tmp`. The first request starts the browser's compiler and the server's together. Both wrote the tsconfig the analyzer reads through one temporary file, and the second to move it into place found it gone. The compiler that lost stayed failed, so pages, or the browser's modules, kept failing until a restart. How often it happened depended on timing: a test that fetches one page from a fresh dev server failed in four of five runs of the plugin's test suite. Each write now has a temporary file of its own. [How it works](how-it-works#keeping-edits-cheap-in-large-apps)

## 26 November 2026

### Server rendering

- `ssr: true` now runs `@angular/ssr` when your app depends on it, with the files `ng new --ssr` writes: an Express `server.ts` on `AngularNodeAppEngine`, `main.server.ts` exporting the bootstrap function, and server routes. `Prerender`, `Server` and `Client` render modes, status codes and redirects work in the dev server and from the built `dist/server/server.js`, and `vite build` prerenders, calling `getPrerenderParams`. Before, server rendering meant a `render(url, document)` function and a server you wrote, with no status codes; apps without `@angular/ssr` still work that way. New `ssr.server` and `ssr.allowedHosts` options. `@angular/ssr` with `i18n` isn't supported yet. [Server rendering](server-rendering#with-angular-ssr), [Configuration](configuration)
- The `app-ssr` template of `create-ngp` now scaffolds that setup in place of its `server.mjs`: `npm start` runs `node dist/server/server.js`, and every route is prerendered to start with. [Using Vite+](vite-plus#the-templates)

### Output cache

- `cache: {dir: 'path'}` names the directory the output cache lives in, so every project of a workspace can use the same one. Under Vitest each project had its own, and linked every Angular library for itself. With one directory, a library one project linked is read by the others. Your own compiled modules stay per project, as before, and no cache key changed. It's a small saving on its own: about 0.1 s for a project Vitest has never run, in the case measured. `cache: true` and `cache: false` work as they did. [Configuration](configuration#cache-dir), [How it works](how-it-works#sharing-one-directory-between-projects), [Nx](nx#one-output-cache-for-the-workspace)
- `workspaceRoot` lets the projects of a workspace share the modules they compile, not only linked libraries. ngp writes a class's file into compiled code as a path from the folder of the project's tsconfig, so a library file two projects import compiled to different code in each. With `workspaceRoot` the path starts at the workspace root, and projects on one `cache.dir` whose compiler options are the same compile the file once. Projects with different template checks still compile for themselves. The cache key no longer holds where a tsconfig is or its `outDir`, so every cache misses once after the update. [Configuration](configuration#workspaceroot), [How it works](how-it-works#sharing-one-directory-between-projects)
- `test: {externalLibraries: true}` leaves Angular's libraries to Node under Vitest and links each one as it loads, from the output cache. Before, Vitest transformed every inlined library once per project, after the plugin, so a workspace with many projects paid for the libraries in every one. On the plugin's fixture a project Vitest has never run takes 0.34–0.39 s with it, against 1.05–1.13 s. `vi.mock` then reaches a library only where your own code imports it, and the pool has to be `forks` or `threads`. Off by default. [Testing](testing#libraries-left-to-node), [Configuration](configuration#test-externallibraries)

## 25 November 2026

### Angular

- The plugin now accepts every Angular 22.3 release from `22.3.0-rc.0` on, `22.3.0` included, instead of exactly `22.3.0-rc.0`. Before, an app on `22.3.0` got a peer dependency conflict on install, and the docs told you to pin a release candidate. Older releases still fail when ngp loads, and 22.4 stays out until it has been run. The new page has the range for each plugin version and the runs behind it. [Compatibility](compatibility)

### New apps

- `npm create @push-based/ngp`, or `vp create @push-based/ngp` with Vite+, scaffolds an Angular app on the plugin: the app [Getting started](getting-started) describes, with routing, a Vitest spec on the server platform, and an `app-ssr` template that renders on the server and hydrates. The scaffolder is a new package, `@push-based/create-ngp`, released with the plugin at the same version, and it pins the plugin and Angular to the versions released together. [Using Vite+](vite-plus#create-a-new-app)

### Testing

- A new `test` option holds behaviour for specs written for TestBed under JIT. Its first switch, `jitCompat`, makes `TestBed.overrideComponent` and the other overrides work for components that import an NgModule, from a library or your app: libraries are linked in JIT mode and `ngJitMode` is `true`, under Vitest only. Before, the overridden template saw nothing from the NgModule, and `*ngIf` from `CommonModule` failed with NG0303. `jitCompat` also keeps `@defer` dependencies as static imports, so a component that defers one has its metadata without `compileComponents()`, and ng-mocks can mock it. Off by default, so existing setups compile as before. [Testing](testing#specs-written-for-jit), [Configuration](configuration)
- A second switch, `test.extendedDiagnostics: 'warning'`, reports Angular's extended diagnostics as warnings in specs, even when your tsconfig sets one or all of them to `error`. Before, an unused standalone import in a component failed every spec file that imported it. Builds and the dev server still report them as configured. [Testing](testing#specs-written-for-jit)
- A third switch, `test.runtimeScopes`, drops the template scope errors TestBed resolves at runtime: NG8001 to NG8004 in non-standalone components and components declared in a spec file, and NG8008 in spec-declared test hosts. Before, a component that gets its scope from `TestBed.configureTestingModule({declarations})` failed its spec file at compile time. Standalone components outside spec files keep every error. [Testing](testing#specs-written-for-jit)

### Fixes

- The output cache now misses when ngp's preprocessor changes. Its key named the Angular commit the package's ngp was built from, so a patched preprocessor in `node_modules`, or a local build of ngp, kept getting output it no longer generates. The key now hashes every `.js` file of the preprocessor, about 50 files. After updating, the first build or test run compiles everything once. [How it works](how-it-works#reusing-output-between-builds)
- In the dev server, Angular libraries are now linked in server environments the plugin doesn't own, such as the Worker environment `@cloudflare/vite-plugin` adds. The dev server used to stop on startup asking for the JIT compiler, because that environment pre-bundled the libraries without the linker, and the transform skipped libraries served with a `?v=` query. `vite build` was not affected. [How it works](how-it-works#linking-libraries), [Server rendering](server-rendering#limits)
- Under pnpm 11 and later, which Vite+ installs with, a template type error made `vite build` and `vp build` fail with "Cannot read properties of undefined (reading 'Latest')" instead of reporting the error, and a `.ts` edit in the dev server hit the same error. pnpm linked the TypeScript 7 the plugin carries for its type-check under the name `typescript` inside the plugin. The plugin now parses with the TypeScript `@angular/compiler-cli` uses, your TypeScript 6. [Using Vite+](vite-plus#limits)
- An extended diagnostic in an external template, such as NG8109 for an uninvoked signal in `counter.html`, no longer breaks the component under the dev server or Vitest. Vite read the template offset as one into the `.ts` module, so the frame showed the wrong line, and an offset past the module's end threw and failed the module over a warning. The message now starts with the template's `path:line:column`, and a warning stays a warning. [Type-checking](type-checking#angulars-extended-diagnostics)

### Docs

- [Using Vite+](vite-plus) now covers moving an existing app with `vp migrate`, including the esbuild install script pnpm 11 and later stop on, what `vp check`, `vp test` and `vpx ngp-extract-i18n` do with an Angular app, and server rendering under `vp dev` and `vp build`. CI runs both templates under Vite+ on every change.

## 17 November 2026

### Angular

- The plugin moved from Angular `22.3.0-next.4` to `22.3.0-rc.0`, and the ngp it carries is built from the commit that release was cut at. Move every `@angular/*` package in your app with it: the pin is still exact. [Getting started](getting-started)
- The newer ngp fixes code it compiled differently from `ng build`: a generated import alias (`i0`, `i1`, …) that clashed with a name already in the file, `import x = …` statements that weren't hoisted with the other imports, `hostDirectives` entries that could be dropped, and globals declared in a `.d.ts` file the tsconfig includes that didn't resolve. Angular itself now reports an unknown property bound on an explicit `<ng-template>`, under `ng build` too, so a template that compiled on next.4 can fail on rc.0. [Status](status)

## 10 November 2026

### Fixes

- A template edit now updates in place for a component outside the folder that holds the app's tsconfig, such as a library next to the app in a monorepo. The plugin sent the update under a path relative to that folder (`../../libs/ui/...`), while the compiled component listens for its full path, so the page ignored the update until a reload. [How it works](how-it-works#component-hmr)

## 9 November 2026

### Builds

- `vite build` and Vitest now keep compiled output between runs, under Vite's `cacheDir`, and skip ngp's code generation, the linker and the build optimizer for every module whose code, templates, stylesheets and used components are unchanged. A new `cache` option, on by default, turns it off. The dev server doesn't use it. On the 5,000-component app, measured on a loaded laptop, a build without type-checking went from 48 s cold to 16 s warm. [How it works](how-it-works#reusing-output-between-builds), [Configuration](configuration)

### Linking libraries

- The linker no longer runs through Babel. The plugin drives Angular's `FileLinker` over Vite's oxc parser, a port of the pair the CLI keeps private, and splices each linked definition into the module in place. On the 21 partially compiled modules of Angular's own packages it's about three times faster warm and eight times on the first module, measured in one process, not on the bench. The output is the same; a declaration's constants now sit in a pure IIFE around its definition instead of at module scope. `@babel/core` is gone from the package's dependencies. [How it works](how-it-works#linking-libraries), [Status and limits](status#where-its-weakest)

### Fixes

- The generated entry-only tsconfig in Vite's cache directory is now named by its content and moved into place after it's written whole. Two Vite processes on one project with different entries, a dev server next to a Vitest run, say, could overwrite each other's file or read a half-written one and fail with "Could not load the ng-exp-compiler analysis engine". [Configuration](configuration)

## 7 November 2026

### Configuration

- An `engine` that is neither `'native'` nor `'wasm'` now fails startup with a message naming both, like a wrong `typeChecker` does. Before, any value other than `'native'` quietly loaded the single-threaded wasm analyzer, so a typo like `'natve'` made every compile slower with no error. [Configuration](configuration)

### Docs

- [Configuration](configuration#typechecker) and [Status and limits](status#where-its-weakest) now give the same type-check figures as [Type-checking](type-checking#checking-with-tsrs) and [Performance](performance#type-errors-in-the-dev-server), from the rerun: on the 5,000-component app a planted template error reaches the terminal in 1.36 s with `tsgo` and 1.02 s with tsrs. They still carried 1.56 s and 1.12 s from the single earlier run, and 1.45 s.
- The compile-time globals table in [How it works](how-it-works#compile-time-globals) now says `ngHmrMode` is `false` in builds, in server environments, under Vitest and with `hmr: false`, not only under Vitest.

### i18n

- `ngp-extract-i18n` with a flag it doesn't know, such as `--out`, or a flag missing its value, now prints which flag was wrong and the usage text, and exits 1, instead of a Node stack trace. A `--duplicates` value other than `error`, `warning` or `ignore` is an error too, where before it acted as `warning`. [Internationalization](i18n#extract-the-messages)

### Dev server

- Closing a dev server in middleware mode, the setup for hosting Vite inside your own Node server, now closes the ngp compilers. The plugin closed them when Vite's HTTP server closed, and middleware mode has none, so the analyzers and their threads outlived `vite.close()`. They now close when Vite closes the server, with or without an HTTP server. [Server rendering](server-rendering#what-the-plugin-does)

### Server rendering

- A server entry named in `ssr: {entry: 'src/server.ts'}` is now in the default `entries`, so it gets `zone.js/node`, your other `polyfills` and the `i18n` prelude. Before, only `src/main.ts` and `src/main.server.ts` were, and a zone.js app with a custom server entry failed to bootstrap on the server unless you set `entries`, which replaces the whole default. [Configuration](configuration#entries)
- With `ssr`, `vite build` now writes the browser bundle to `<outDir>/client` and the server entry to `<outDir>/server`, following your `build.outDir`. It used to write `dist/client` and `dist/server` whatever `build.outDir` said. Without a `build.outDir` nothing moves, and an `outDir` you set on the `client` or `ssr` environment is kept. [Server rendering](server-rendering#what-the-plugin-does)

## 6 November 2026

### Testing

- The documented Vitest setup now runs specs in Node on the server platform: `environment: 'node'`, `@angular/platform-server/init` and `ServerTestingModule`. The DOM is Domino, the one Angular renders with on the server, so a component that passes its spec also renders on the server, and a warm run of the playground's 11 tests went from 1.1–1.3 s to 0.58–0.61 s without jsdom's window setup. Domino is smaller than jsdom: spread `querySelectorAll` results with `Array.from`, and dispatch `new Event(type)` rather than `new MouseEvent(type)`. jsdom is still documented as the alternative. [Testing with Vitest](testing#why-the-server-platform)
- Vitest's browser mode works too, on headless Chromium through `@vitest/browser-playwright`, with the same specs and the jsdom setup file. The playground now runs its specs all three ways, as three Vitest projects, and the page compares them. [Testing with Vitest](testing#which-to-pick)

### Angular

- The plugin moved from Angular `22.3.0-next.2` to `22.3.0-next.4`, and the ngp it carries is built from the commit that release was cut at. Move every `@angular/*` package in your app with it: the pin is still exact, because ngp imports private APIs from `@angular/compiler-cli`. [Getting started](getting-started)

### Type-checking

- ngp now runs Angular's extended diagnostics, the NG81xx template checks `ng build` reports, so an uninvoked signal in an interpolation or a unitless CSS length is a warning in your terminal while the module compiles. They come out of the compile, not the type-check pass, so you get them with `typeCheck: false` too, and your tsconfig's `angularCompilerOptions.extendedDiagnostics` decides their severity. A check name or category that doesn't exist fails startup with Angular's message, instead of turning every extended check off in silence. [Type-checking](type-checking#angulars-extended-diagnostics)

### Dev server

- Restoring a file you deleted recovers again. The newer analyzer drops the edge from an importer to a file it's told was deleted, so a restored component stayed "not a known element" until the importer was edited; the plugin now tells the analyzer about created files and re-analyzes the importers itself. [How it works](how-it-works#handling-an-edit)

## 21 October 2026

### Packaging

- On npm: `npm install -D @push-based/vite-plugin-ngp`. 0.2.0 is the first version there, and it needs no `toolchain` option and no `pnpm toolchain`, because it carries its own ngp build. [Getting started](getting-started) now starts from npm; building ngp in a clone is for working on the plugin. [Status and limits](status#where-its-weakest)
- The Building ngp page and the playground's clone-and-build steps are gone from this site, since using the plugin no longer needs a Rust build. Building ngp to work on the plugin is in the repo's [docs/building.md](https://github.com/push-based/vite-plugin-ngp/blob/main/docs/building.md). [Getting started](getting-started)
- The package is now named `@push-based/vite-plugin-ngp`, under the PushBased npm org like its other packages. Import the plugin with `import {ngp} from '@push-based/vite-plugin-ngp'`. If you installed it from a clone, run `pnpm install` again and change that one import in `vite.config.ts`; the plugin's options didn't change. [Getting started](getting-started)

## 20 October 2026

### Packaging

- The plugin's package now carries its own ngp build: ngp's backend, the wasm engine, and native engines for macOS (arm64, x64) and glibc Linux (x64, arm64). When neither `toolchain` nor `NGP_TOOLCHAIN` is set, the plugin loads that build, so a released copy needs no options and no `pnpm toolchain`. Nothing is on npm yet, so for now this changes nothing for a copy installed from a clone. [Configuration](configuration), [docs/building.md](https://github.com/push-based/vite-plugin-ngp/blob/main/docs/building.md#the-build-inside-the-package)

## 19 October 2026

### Repo

- The repo is now [push-based/vite-plugin-ngp](https://github.com/push-based/vite-plugin-ngp), named after the plugin, and these docs moved to https://push-based.github.io/vite-plugin-ngp/. Old GitHub links redirect; links to the old docs address don't. A fresh clone lands in `vite-plugin-ngp/`, so the `toolchain` paths in [Getting started](getting-started) changed to match. If you cloned before, run `git remote set-url origin https://github.com/push-based/vite-plugin-ngp.git`.

### Docs site

- The [ngp benchmark](https://github.com/push-based/ng-hybrid-preprocessor-bench) is public, so its links on [Performance](performance), [Benchmarks](benchmarks) and [Comparison](comparison) work for everyone and no longer say "private repo". It has the generator behind the test apps, the methodology, and the audits the plugin's design started from.
- A new logo: an Angular "A" between two parentheses, inside a gear, in cyan to magenta. It's in the header, on the home page, as the favicon, and in the repo's README. The inside of the gear is transparent, so it looks the same on the light theme and the dark one.

## 18 October 2026

### Type-checking

- What the idle-triggered first check gains on a cold start is now measured on the generated 5,000-component app, with the plugin before and after the change started in the same rounds: first paint went from 1.84 s to 1.70 s, every sample of the old plugin slower than every sample of the new. A restart paints before the old one-second delay ever fired, and didn't move. [Type-checking](type-checking#where-its-weak)

### Docs

- The Performance page is remeasured on the plugin with the tsrs option merged and the first dev-server check waiting for an idle server: the four generated apps on the laptop, now with `typeChecker: 'tsrs'` as a row of its own in every table. tsrs shows a type error at 5,000 components in 1.02 s where `tsgo` takes 1.36 s, and takes about half a gigabyte off the dev server's peak during edits and off a production build's; starts, edits and build times are within the run-to-run drift with either. Every other number moved by a few percent either way. [Performance](performance)
- The Benchmarks page is remeasured too, on the same plugin: the two real apps on GitHub's runners and on the laptop. The change that shows is Super Productivity's cold start on a 4-core runner, 10.5 s against `ng serve`'s 17.4 where the morning's run had 21.4 against 23.1, at a peak of 3.0 GB instead of 4.9, now that the first type-check waits for an idle server; the runners were faster this time too, and the page says how much of the drop is which. [Benchmarks](benchmarks#starting-the-dev-server)

## 17 October 2026

### Type-checking

- New option `typeChecker: 'tsrs'` runs the type check with tsrs, Oxc's Rust port of TypeScript 7, instead of `tsgo`. You install `tsrs` yourself; the plugin hands it the same tsconfig and errors land in the same places. On the 5,000-component app a planted template error reaches the terminal in 1.12 s instead of 1.56 s, measured in one run; on the playground the two are even. [Checking with tsrs](type-checking#checking-with-tsrs)

### Docs site

- The site has search. Press ⌘K (Ctrl+K off a Mac) or the search button in the header, and it finds any page and the section of it that matches, such as `allowedHosts` in [Server rendering](server-rendering#the-server-entry). The index is built with Pagefind when the site is, and nothing of it loads until you open search: about 165 kB compressed then, most of it Pagefind's WebAssembly and the index.
- A link to a section, from "On this page", from search or from a URL with a `#`, leaves the heading below the header instead of under it, on a phone too. Try [What it checks](type-checking#what-it-checks).

### Type-checking

- The first type-check of a dev-server session waits until the server is idle, half a second with no request and no module compile, instead of starting one second after the server starts. Generating every component's type-check block ran on Vite's thread while the first page was compiling; on Super Productivity that was 0.67 s of the thread, and first paint went from 6.72 s to 6.00 s on a warm restart once the check waits. The first errors show up later, after the page instead of alongside it. Checks after edits are unchanged. [Type-checking](type-checking#what-you-see)

### Server rendering

- The dev server pre-bundles and caches the server's Angular libraries, in `node_modules/.vite/deps_ssr`, instead of linking and transforming them on every start. On the playground the first server-rendered page after a warm restart went from 1.3 s to 0.74 s. The server bundle has no source maps: a stack trace from inside Angular points into the readable pre-bundle. [Server rendering](server-rendering#what-the-plugin-does)

### Editing in the dev server

- A save can no longer be undone by a module Vite read just before it: components compiled afterwards see the saved file. [How it works](how-it-works#handling-an-edit)
- Template edits reach the page about 50 ms sooner on macOS. The plugin's 50 ms wait for the rest of a save now counts from when the template was written, not from when Vite's watcher reported it, and the watcher usually reports later than that. At 1,000 components the median template edit went from 169 ms to 120 ms. [How it works](how-it-works#component-hmr), [Performance](performance#template-edits)
- A class edit could reload the page twice, a second after the first reload. That happened when the plugin read the `.ts` file between a save truncating it and writing it. The plugin now waits out an empty read, the way Vite does. [How it works](how-it-works#component-hmr)
- `DEBUG=vite-plugin-ngp` also logs how long each step of a template update took. [Configuration](configuration#what-the-plugin-sets-for-you)

### Performance

- Every number on the [Performance](performance) page was measured again on the current plugin, in one run on 17 October: cold starts, restarts, edits, type errors, builds and bundle sizes for all four toolchains on all four apps, instead of the 16 October run with the plugin's edit row patched in from a later one. The results barely moved, which is the point: at 5,000 components the plugin shows the first page in 1.74 s where `ng serve` takes 28.3 s, a template edit lands in about 120 ms, and a build takes 20.2 s against 30.1 s. [Performance](performance)
- The page has a [Memory](performance#memory) section now. The generated apps were measured for memory the way the real apps are: at 5,000 components the plugin's dev server holds 1.0 GB after a restart where `ng serve` holds 6.0 GB, and 1.4 GB after the edits where `ng serve` holds 6.6 GB. Builds are even: 5.0 GB against 5.1 GB. [Performance](performance#memory)
- Both benchmark pages have figures. Each table of medians now has a chart above it, one bar per tool and app on a shared scale, with the plugin in violet and the fastest edit marked. They're drawn from the result files by `node bench/charts.mjs` and follow the site's dark theme. [Performance](performance#starting-the-dev-server), [Benchmarks on real apps](benchmarks#starting-the-dev-server)
- Bundle size has figures too: all the JavaScript a build writes and the initial part, gzipped, per tool and app. On the generated apps the plugin's output is within 3% of `ng build`'s; on Super Productivity it's 10% smaller than the CLI's, on Ghostfolio 3% larger. [Performance](performance#bundle-size), [Benchmarks on real apps](benchmarks#bundle-size)

### Benchmarks on real apps

- A new page, [Benchmarks on real apps](benchmarks): the plugin against the Angular CLI on Super Productivity and against Nx on Ghostfolio, two open-source apps, for dev-server starts, edits, production builds and memory, measured on GitHub's runners and on a laptop. On GitHub's 4-core runners the plugin restarts Ghostfolio's dev server in 4.5 s where Nx takes 21 s, updates a template in about 130–150 ms on both apps where the CLIs take 3.3–3.7 s, builds Super Productivity in 18 s where `ng build` takes 32 s, and holds a third to a half of the CLIs' memory while you work; its cold start of Super Productivity, 21.4 s against 23.1 s, is the one number that barely moves. It also lists what each app needed to run on a per-file compiler at all. The `bench-real` workflow reruns it on demand.
- [Status and limits](status#what-has-been-measured-and-what-hasnt) now says real apps, Linux and memory have been measured, and what still hasn't.

### Internationalization

- A translation file with a unit the parser can't read in full, such as a `{` in a translation that isn't an ICU expression, no longer fails `vite build`. The error is logged and the build goes on, as `ng build` does with the same file. Ghostfolio's Catalan translations have two such units. [Internationalization](i18n#the-build)

### This site

- A new page, [Compared with alternatives](comparison), sets vite-plugin-ngp next to `ng serve`, Analog (its default path and `fastCompile`) and `@oxc-angular/vite`: when each compiles, whose compiler it runs, type-checking, HMR, SSR, linking, and how you get it, with a source for every claim and where the plugin is weaker.
- A new page, [Migrating inside an Nx workspace](nx): how to move one app of an Nx workspace to the plugin while the rest stays on Nx. Vite's root in the app's folder, `tsconfig.base.json`'s paths as Vite aliases, libraries compiled from source with the app, `export type` and decorator metadata, Nx targets, and why `nx build my-lib` stays on ng-packagr. Checked on Ghostfolio, with Vite's root at the workspace root and at the app's folder.
- [Status and limits](status#what-doesnt-work-yet) says library builds aren't supported, and [Migrating from ng build](migrating-from-ng-build#cant-move-yet) lists a library project under what can't move.
- [Migrating from ng build](migrating-from-ng-build#where-every-option-goes) now says where `localize` and `i18nMissingTranslation` go, since i18n works. It listed them as not yet possible.
- An editing pass over every page: stale counts fixed, and the Server rendering page's prerender timing remeasured on the current 14 pages. [Server rendering](server-rendering#prerendering-for-static-hosting)
- The repo, [push-based/vite-angular](https://github.com/push-based/vite-plugin-ngp), is public. Building ngp ([docs/building.md](https://github.com/push-based/vite-plugin-ngp/blob/main/docs/building.md)) now starts with `git clone` instead of asking for access, and no page calls the repo private any more.
- Tables no longer break option names or types mid-word. The [Options](configuration#options) table puts each option's type and default in one cell so it fits the docs column, and on a phone every table with three or more columns stacks each row into labeled lines.

## 16 October 2026

The first day: from an empty repo to a plugin that compiles, serves, renders, tests and type-checks Angular through ngp.

### Compiling and building

- Every `.ts` module compiles on request with ngp's optimize mode, from the code Vite hands over, with no whole-program pass first. [How it works](how-it-works#compiling-one-module)
- Angular libraries are linked, in dependency pre-bundling and in builds, so the browser never needs the JIT compiler. [How it works](how-it-works#linking-libraries)
- The plugin defines Angular's compile-time globals (`ngDevMode`, `ngJitMode`, `ngServerMode`, `ngHmrMode`) the way the CLI does. [How it works](how-it-works#compile-time-globals)
- `vite build` runs Angular's build optimizer, which brings the playground's JavaScript to within 2% of `ng build`'s. [How it works](how-it-works#the-build-optimizer)
- ngp builds inside the repo with one command, `pnpm toolchain`, with no Rust installed beforehand. [docs/building.md](https://github.com/push-based/vite-plugin-ngp/blob/main/docs/building.md)

### Editing in the dev server

- Component HMR: an external template edit updates the running component in place, keeping its state. [How it works](how-it-works#component-hmr)
- A `.ts` edit that only changes a component's inline `template` or `styles` updates in place too, with the CLI's rules for what's safe. [How it works](how-it-works#component-hmr)
- One save that changes a component's class and its template reloads once, instead of applying a template the class can't run yet. That holds however far apart, and however often, the watcher reports the two files, as macOS's does. [How it works](how-it-works#component-hmr)
- Adding, renaming and deleting files compiles as a fresh build would. Deleting a file that's still used is an error until it's back, and a missing `templateUrl` file reports `NG2008` instead of rendering a blank component. [How it works](how-it-works#handling-an-edit)

### Styles, type-checking and tests

- Component stylesheets (`styleUrl`, `styleUrls`) go through Vite's CSS pipeline, so Sass, PostCSS and CSS HMR apply. [Component styles](styles)
- Templates and TypeScript are type-checked with TypeScript 7 over ngp's type-check blocks, in a separate process, with errors in the terminal and the overlay. New option: `typeCheck`. [Type-checking](type-checking)
- Angular specs run under Vitest, compiled ahead of time with ngp. [Testing with Vitest](testing)

### Moving from ng build

- New options `fileReplacements`, `budgets` and `polyfills`, in angular.json's shapes. Replacements reach ngp's analyzer too, budgets print the CLI's messages and fail the build on errors, and zone.js apps get `async`/`await` rewritten so change detection still runs after an `await`. Every other build option is mapped to Vite config. [Migrating from ng build](migrating-from-ng-build)

### Internationalization

- New option `i18n`: Angular's `i18n` attributes and `$localize`, with a dev server in one locale and a `vite build` that writes one translated folder per locale, server bundles included. [Internationalization](i18n)
- `ngp-extract-i18n` writes the app's messages as XLIFF 1.2 or 2.0, XMB, JSON or ARB, like `ng extract-i18n`. [Internationalization](i18n#extract-the-messages)
- The compiler reads `enableI18nLegacyMessageIdFormat` and `i18nNormalizeLineEndingsInICUs` from `angularCompilerOptions`, and the plugin defines `ngI18nClosureMode`, so message ids match `ng build`'s. [Internationalization](i18n#mark-text-for-translation)

### Server rendering

- New option `ssr`: pages render on the server in the dev server, and `vite build` builds a server bundle beside the browser one. [Server rendering](server-rendering)
- Server builds bundle and link every Angular library in your `dependencies`. [Server rendering](server-rendering#what-the-plugin-does)

### Performance

- The first end-to-end numbers, against `ng serve`, Analog and `@oxc-angular/vite`: at 5,000 components the plugin shows the first page in 1.9 s where `ng serve` takes 28.5 s, and a template edit in about 150 ms where `ng serve` takes 1.8 s. The harness is in the repo's `bench/` folder. [Performance](performance)

### This site

- Docs at https://push-based.github.io/vite-plugin-ngp/, built with the plugin itself and prerendered with Angular SSR. They redeploy on every push.
- Dark theme, copy buttons, heading links, the file name on each snippet, and `llms.txt` for AI assistants.
