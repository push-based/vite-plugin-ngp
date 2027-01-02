# Decision log

Each entry records one choice: what we decided, why, what it costs, and when to look at it again. Newest at the bottom. When a decision changes, add a new entry that replaces the old one and mark the old one superseded, instead of editing it. [design.md](design.md) describes the result as a whole.

## 1. Build on ngp, not on ngc or a reimplementation

*16 October 2026*

**Decision.** Compile Angular with ngp's `HybridCompiler`, Angular's own analyzer and template compiler.

**Why.** ngc can't compile one file without a whole `ts.Program`, which is the root of most of Analog's workarounds. Reimplementations like Analog's `fastCompile` and `@oxc-angular/vite` compile per file, but they skip template type-checking and match Angular's output only partly. Analog's own docs say "87%+". ngp gives per-file compilation with output identical to a full build.

**Cost.** ngp is an unpublished prototype that doesn't accept outside issues or pull requests.

**Revisit when** Angular publishes ngp, or changes its API.

## 2. Optimize mode only, in dev and in production

*16 October 2026*

**Decision.** Always create the analyzer and compiler with `optimize: true`.

**Why.** In local mode, compiling per file changed the output of 745 of 1,089 modules in the bench's lazy-start spike. Components lost `OnPush`, and `@defer` dependencies became dynamic imports. Losing `OnPush` changes how the app behaves at runtime. Optimize mode matched a full build for every module.

**Cost.** The analyzer's whole-program queries (`ComponentMapping`, `ProgramFiles`) run again after edits.

**Revisit when** local mode matches optimize mode when files are compiled one at a time.

## 3. Skip the delta pass and let Vite's module graph decide what to regenerate

*16 October 2026*

**Decision.** On an edit, call the analyzer's own `updateFileContent`, drop the stale files from ngp's cache, and invalidate them in Vite's module graph. Never call `HybridCompiler.updateFileContent` or `analyzeOptimizedDelta`.

**Why.** The delta streams every file in the program again after each edit: 465 ms at 5,000 components. The analyzer's stale set over-approximates, marking 202 files when 1 or 2 changed. Vite asks again only for the modules the page still uses.

**Cost.** The plugin depends on `HybridCompiler.applyInvalidations` and the analyzer object, which are below ngp's intended API. Until 22.3.0-rc.0 it deleted from `HybridCompiler.fileCache` directly; rc.0 added a second per-file cache that this missed, and `applyInvalidations` clears both.

**Revisit when** ngp offers an update that doesn't run the delta.

## 4. Give the analyzer a tsconfig that lists only the entry points

*16 October 2026*

**Decision.** Write `tsconfig.entry.<hash>.json` into Vite's cache directory, named by a hash of its content and moved into place after it's written whole, so two Vite processes on one project, a dev server and a test run, say, never clobber or half-read each other's. It extends the user's tsconfig, sets `files` to the entries and `include` to `[]`. The analyzer reads that one. Compiler options still come from the user's tsconfig. `entryOnlyTsconfig: false` turns it off.

**Why.** After every update, the analyzer reloads its tsconfig and re-expands the `include` globs: 172 ms per edit at 5,000 components, against about 1 ms with only `files` to resolve. The output was identical in the bench's spike.

**Cost.** Files that no entry imports, directly or indirectly, are invisible to the analyzer. New files work: the analyzer finds them through imports ([decision 25](#25-tell-the-analyzer-about-deleted-files-with-invalidatefiles)). Same output is checked only on the playground ([test](../packages/vite-plugin-ngp/test/entry-tsconfig.test.mjs)), not on a large app.

**Revisit when** Angular re-resolves entry points only when files are added or deleted. The code marks this `TODO(parity)`.

## 5. Load ngp from the bench repo's toolchain build

*16 October 2026. Superseded by 14.*

**Decision.** The plugin imports ngp from a directory set by the `toolchain` option or `NGP_TOOLCHAIN`. The playground defaults to `../ng-hybrid-preprocessor-bench/toolchain/out`.

**Why.** ngp isn't on npm. The bench repo already builds it from a pinned commit without Bazel, and its golden tests pass on all three engines. A second build pipeline here would just duplicate it.

**Cost.** Two repos have to be checked out side by side, and ngp resolves `@angular/compiler` from the bench repo's `node_modules`, not this one's. Both are pinned to `22.3.0-next.2`, so for now they're the same version.

**Revisit when** we want anyone outside push-based to try the plugin. Then we either vendor prebuilt binaries per platform or wait for Angular to publish ngp.

## 6. Native engine by default, with no silent fallback

*16 October 2026*

**Decision.** `engine` defaults to `native`, and the plugin passes that engine's path explicitly. `wasm` is opt-in.

**Why.** ngp's loader falls back from native to wasm by itself. The bench measured wasm at up to twice native's time, so a silent fallback would make every measurement misleading.

**Cost.** Platforms without a native build have to set `engine: 'wasm'` themselves.

## 7. Target Vite 8 and its Environment API only

*16 October 2026*

**Decision.** Peer dependency `vite ^8.3.0`. Use the `hotUpdate` hook and `transform` hook filters, not `handleHotUpdate` and `server.moduleGraph`.

**Why.** Vite 8 is current, and `@oxc-angular/vite` requires it too. Analog's use of the older hooks is one of its listed problems with environments.

**Cost.** Projects still on Vite 7 or earlier can't use the plugin.

## 8. Pin Angular to one exact prerelease

*16 October 2026, moved to 22.3.0-next.4 on 6 November 2026, to 22.3.0-rc.0 on 17 November 2026, to 22.3.2 on 2 December 2026 and, on `main`, to 22.4.0-next.2 on 18 December 2026*

**Decision.** Every `@angular/*` dependency is pinned to the exact release built from the Angular commit ngp is built from. On `main` today that's `22.4.0-next.2`, commit `7450d55`; [toolchain/versions.env](../toolchain/versions.env) holds both, and nothing that describes the current setup may name a different Angular version. A measured number keeps the version it was measured on, and says so, until it's measured again.

**Why.** ngp's backend imports compiler-cli's private `hybrid_analysis` API, which has to come from the same commit.

**Cost.** Moving to a newer Angular means rebuilding ngp at that commit and updating every pin together. It isn't mechanical: the three weeks between `22.3.0-next.2` and `22.3.0-next.4` changed how the analyzer treats a file that comes back after a delete, which the plugin had to answer (decision 25), and gave ngp Angular's extended diagnostics, which the plugin now reports. The move from `22.3.0-next.4` to `22.3.0-rc.0` broke three things. ngp's HMR helpers moved into `@angular/compiler`, which next.4 doesn't export, so ngp from that commit doesn't build against older packages. `getTcbForFile` became async when upstream dropped the synchronous APIs. And `HybridCompiler` started keeping each file's analyzer metadata in a second cache, so clearing `fileCache` alone left type-check blocks built from the file as it was before the edit. Pinning ngp and the packages to the same release keeps all three from reaching users.

**Update, 25 November 2026.** This now holds for the repo only: its own `@angular/*` versions, create-ngp's templates and `toolchain/versions.env`. The package's peers are a range ([decision 72](#72-accept-a-range-of-angular-in-the-package-and-keep-the-repos-own-versions-exact)). The reason above is also out of date. At `9f2e1aa`, `hybrid_analysis` is imported only by ngp's `language-service/` folder, which [tsconfig.backend.json](../toolchain/tsconfig.backend.json) doesn't compile. The backend the package ships imports `@angular/compiler` and `typescript`. The repo stays exact because the backend is compiled against the installed `@angular/compiler` and needs the names that commit exports.

**Update, 2 December 2026.** The pin is a stable release now, `22.3.2`, and one package is off it: `@angular/ssr`, which the Angular CLI releases, stays on `22.3.0` ([decision 81](#81-pin-the-latest-stable-angular-patch-and-give-angularssr-its-own-version)).

**Update, 18 December 2026.** `main` builds ngp from Angular's newest prerelease, `22.4.0-next.2`, commit `7450d55`, and the package's peers on `main` are that one release ([issue #221](https://github.com/push-based/vite-plugin-ngp/issues/221)). `@angular/ssr` is on the CLI's newest 22.4 prerelease, `22.4.0-next.1`. The plugin's source didn't change for the move: 268 plugin tests, 38 scaffolder tests and 33 playground specs pass, and the playground and the docs site build.

## 9. JIT fallback in the playground until there's a linker

*Superseded by 12.*

*16 October 2026*

**Decision.** The playground's `main.ts` imports `@angular/compiler`, so the runtime can finish compiling Angular's partially compiled packages in the browser.

**Why.** It got an app running from start to finish before building the linker, which is a known piece of work (the CLI's oxc-based linker is the reference) and not a question about ngp.

**Cost.** The compiler ships to the browser, and the playground's production bundle is 1.2 MB. Libraries' startup in dev doesn't reflect what an AOT build would do.

**Revisit when** the linker lands. This entry gets superseded then.

## 10. Private repo in the push-based org

*16 October 2026*

**Decision.** The code lives at `push-based/vite-angular`, private, like the bench repo.

**Why.** The bench repo is private, and the plugin depends on its unpublished toolchain.

**Revisit when** we publish the bench results or the plugin.

## 11. Node 26

*16 October 2026*

**Decision.** `.nvmrc` pins Node 26.12.0, and both `package.json` files require `>=26.0.0`.

**Why.** We chose to run on the newest Node line. Angular's CLI and ngp both accept it: their `engines` field allows `>=26.0.0`.

**Cost.** The bench repo still pins Node 24, so ngp is built under 24 and run under 26 here. That works because the native engine is an N-API addon, and N-API is stable across Node versions. The plugin test, `vite build` and the dev server all pass on 26.12.0.

## 12. Link libraries with Angular's Babel linker

*16 October 2026. Replaces 9. Superseded by 65.*

**Decision.** The plugin runs `createEs2015LinkerPlugin` from `@angular/compiler-cli/linker/babel` on every `node_modules` module that contains `ɵɵngDeclare`, except `@angular/core` and `@angular/compiler`. It runs as a Rolldown plugin in `optimizeDeps.rolldownOptions` for dev pre-bundling, and as a `transform` for builds and for deps that aren't pre-bundled. The playground no longer imports `@angular/compiler`.

**Why.** It's Angular's public linker API, and the bench's bundled builds already boot with it. Without a linker, every partially compiled library needs the JIT compiler in the browser. The playground's production bundle went from 1,197 kB to 589 kB.

**Cost.** Babel is slower than the oxc-based linker the CLI moved to (angular/angular-cli#33625). That costs time once per dependency in dev, because Vite caches pre-bundled deps, and once per build. The `@babel/core` dependency adds install weight.

**Revisit when** cold dev start or build time shows linking as a real share. The CLI's oxc linker is in `@angular/build`'s private API.

## 13. Define Angular's compile-time globals

*16 October 2026*

**Decision.** Define `ngJitMode: false` everywhere, `ngDevMode: false` in builds, and `ngServerMode: false` in the client environment, matching what `@angular/build` sets for a browser build.

**Why.** Without `ngDevMode: false`, a production build ran Angular's dev-mode checks and logged "Angular is running in development mode". With these globals the playground bundle shrank from 589 kB to 386 kB, because the minifier drops the dev-only and JIT branches.

**Cost.** `ngJitMode: false` breaks any code that compiles components at runtime. That's rare in apps, and it's the CLI's default for AOT builds too.

## 14. Build ngp in this repo

*16 October 2026. Supersedes 5.*

**Decision.** `toolchain/` builds ngp from the Angular commit in `versions.env`, into `toolchain/out`, with one command: `pnpm toolchain`. The playground and the tests read it from there, and `NGP_TOOLCHAIN` still overrides it. The scripts are the bench repo's, minus what only the benchmark needs: the sidecar engine, hyperfine, and the patches for phase timings and golden tests. A prerequisite check runs first, and CI runs the whole build on a clean Ubuntu machine for every push.

**Why.** Anyone given this repo should be able to build and run everything from it alone. Depending on a second private repo checked out next to it was a setup step nobody could guess from this repo.

**Cost.** The two repos' build scripts can drift apart, and a first build takes about 2 minutes on a 12-core M2 Max because it installs Rust and compiles both engines. ngp's backend now resolves `@angular/compiler` from this repo's `node_modules`, which removes decision 5's cross-repo dependency.

**Revisit when** Angular publishes ngp. Then `toolchain/` goes away and the plugin depends on `@angular/compiler-cli/preprocessor`.

## 15. Component HMR for external template edits only

*16 October 2026. Superseded by 23. Narrowed by 22.*

**Decision.** Only an edit to a component's external template is applied in place. Any edit to a `.ts` file reloads the page, even one that only touches the decorator's inline `template` or `styles`.

**Why.** An update module replaces a component's definition, but its dependencies come from the module that's already running. A template edit can't change those dependencies. A `.ts` edit can: a new entry in `imports` needs a component the running module doesn't have, and a selector change alters parent components' output. The CLI decides this with its own analysis of what changed. Reloading for every `.ts` edit is always correct, so it's the safe first version.

**Cost.** Inline templates and inline styles reload, which is most of the playground's components. External styles can't use HMR yet either, because the plugin doesn't handle them.

**Revisit when** we can tell that a `.ts` edit only changed the decorator's `template` or `styles`. ngp's metadata includes the decorator span (`removalSpans`) and `component.argsSpan`, which is a starting point.

## 16. Stop Vite's page reload with an untransformed template node

*16 October 2026*

**Decision.** For a template edit handled by HMR, `hotUpdate` returns `ensureEntryFromUrl(templateUrl, false)`: a module node for the `.html` file that Vite has never transformed.

**Why.** Vite's docs say a hook can return `[]` and send its own event. For a `.html` file in the client environment, though, Vite treats no modules as a page change and reloads. Vite stops propagation at a node whose `isSelfAccepting` is still undefined, because it hasn't been analyzed. That gives "handled, nothing to reload".

**Cost.** It depends on undocumented propagation behavior in Vite 8.3. If Vite changes it, template edits will reload again, with nothing failing loudly. The playground HMR check would catch that.

**Revisit when** Vite offers a supported way to mark a `.html` file as not a page, or on every Vite minor upgrade.

## 17. One ngp compiler per environment consumer

*16 October 2026*

**Decision.** The plugin keeps one compiler for the browser and one for server environments. Only the browser's compiles with `enableHmr`.

**Why.** HMR code runs at module load and imports `<module dir>/@ng/component?c=<id>`. On the server that's a `file://` URL that doesn't exist, so with one shared compiler every component failed to load its update module during SSR. ngp sets `enableHmr` when the compiler is created, so one compiler can't produce both outputs.

**Cost.** Two Rust analyzers in a dev server with SSR: about twice the analyzer memory, and every edit is analyzed twice. The server compiler starts only when something is rendered on the server.

**Revisit when** ngp can turn HMR output on per `processFile` call.

## 18. Bundle @angular/* in server environments

*16 October 2026. Partly superseded by 20, which widens what's bundled; 54 caches the bundled libraries in dev.*

**Decision.** Server environments set `resolve.noExternal: [/^@angular\//]` and define `ngServerMode: true` and `ngHmrMode: false`.

**Why.** Vite externalizes `node_modules` on the server by default. Node then loads Angular's packages unlinked, and a second `@angular/core` copy appeared next to the one the app used, so rendering failed with `NG0203`. Bundling them sends them through the linker and keeps one copy.

**Cost.** Angular's packages are transformed on every dev server start, not loaded straight from disk. Third-party Angular libraries outside `@angular/` are still externalized, so they'd load unlinked. Each one has to be added to `resolve.noExternal` until the plugin finds them itself.

## 19. Render pages in the plugin, behind a `render(url, document)` contract

*16 October 2026*

**Decision.** With `ssr` on, the plugin's dev middleware renders every page request through the server entry's default export. In production, the app serves `dist/` itself. The playground uses a 46-line `node:http` server.

**Why.** Without the middleware, every app would have to write Vite's custom-server setup (`middlewareMode`, module runner, `transformIndexHtml`) to see SSR in dev. A function from URL and document to HTML is the smallest contract that `renderApplication` fits and that any Node server can call. Production servers vary too much (Express, Fastify, edge runtimes) for the plugin to pick one.

**Cost.** No status codes, headers or redirects: the contract returns a string. `@angular/ssr`'s `AngularNodeAppEngine` handles those, and it expects the CLI's build manifest, which this plugin doesn't produce.

**Revisit when** an app needs status codes or redirects, or route-level render modes and prerendering.

## 20. Bundle every Angular library on the server, found from package.json

*16 October 2026. Widens 18.*

**Decision.** Server environments bundle `@angular/*`, plus every package the app depends on that depends or peer-depends on `@angular/core`. The plugin finds those by walking `package.json` files from the app's `dependencies`, following each Angular library's own dependencies too.

**Why.** Material, NgRx and in-house UI kits ship partially compiled, just like Angular's own packages. With only `/^@angular\//` bundled, Node would load them on the server unlinked, and rendering would need the JIT compiler. A dependency on `@angular/core` is the one thing every Angular library declares.

**Cost.** Only `dependencies` count, not `devDependencies`, so an Angular library listed under `devDependencies` stays external. The walk reads a few `package.json` files per server start. A library that imports Angular without declaring it would be missed. That's a broken package, but the user can still list it in `resolve.noExternal`.

## 21. Publish the docs as an Angular SSR site built with the plugin

*16 October 2026*

**Decision.** The user docs live in `site/`: an Angular app compiled by vite-plugin-ngp with `ssr: true`, prerendered to static HTML by `site/scripts/prerender.mjs`, hydrated in the browser, and deployed to GitHub Pages at https://push-based.github.io/vite-plugin-ngp/ on every push to `main`. Pages are markdown in `site/content`, compiled to HTML at build time with marked and Shiki. The look is the PushBased design system's tokens and `.pb-*` classes. `CLAUDE.md` and the README require every user-visible change to update the matching page in the same commit.

**Why.** Building the docs with the plugin makes the site a second real app, next to the playground: every deploy runs per-module compilation, linking, the server build and hydration from a clean machine. Static prerendering is what Pages can host. Compiling markdown at build time keeps marked and Shiki out of the browser bundle.

**Cost.** The site is public while the repo is private, so its GitHub links only work for push-based members. Every deploy builds ngp, which takes minutes when the Rust cache is cold. Prerendering uses `renderApplication` directly, not `@angular/ssr`, so the script, not Angular, decides which routes exist.

**Revisit when** the repo goes public, or Angular publishes ngp and deploys no longer need to build it.

## 22. Wait 50 ms before template HMR, and reload if the class changed too

*16 October 2026. Narrows 15. Superseded by 35.*

**Decision.** The plugin sends a template update 50 ms after the template changed, not right away. If the component's `.ts` file changed within 50 ms of the template, before or after it, the plugin sends no update and lets the `.ts` change reload the page. The plugin's `watchChange` hook records when each file changed. The client's `hotUpdate` returns at once and decides in the background.

**Why.** One edit often touches both files: a save-all, a `git checkout`, a rename of a field used in the template. Vite handles each file's change on its own, in whatever order the watcher reports them. When the template came first, its update module ran against the class still on the page. Renaming `loadedMs` in the playground's overview page threw `ctx.loadedAt is not a function`, Angular sent `angular:invalidate`, and the plugin reloaded. The result was right, but every combined edit cost a failed update and an error in the console. When the `.ts` came first, the template update could still reach the page before its reload did. Comparing the analyzer's copy of the `.ts` file with disk would only catch the template-first order, and only if both writes had landed. Timestamps catch both orders. The first version waited inside `hotUpdate`. Vite runs the server environment's `hotUpdate` only after the client's returns, so the server compiler got the new template 50 ms late. The `.ts` reload's server render then threw `ctx.loadedMs is not a function`.

**Cost.** Every template edit reaches the browser 50 ms later. Two writes more than 50 ms apart still count as two edits, so a slow tool that writes the template first gets the old failed update and reload. The window is a guess at how close one save writes its files. It wasn't measured across editors.

**Revisit when** `.ts` edits can be applied in place (see 15). Then the plugin would send one update for both files instead of reloading.

## 23. Update inline templates and styles in place, with the CLI's rules

*16 October 2026. Supersedes 15.*

**Decision.** When a component's `.ts` file changes, the plugin parses the old and the new content with TypeScript and compares them the way `analyzeFileUpdates` in `@angular/build` does ([hmr-candidates.ts](../packages/vite-plugin-ngp/src/hmr-candidates.ts)). Every top-level statement has to be textually identical, leading comments included, except inside a component class. There, the name, modifiers, `extends`/`implements` and members have to be identical too, the class has exactly one decorator, and only the values of `template` and `styles` may differ in it. If that holds, the plugin emits an update module for each component whose values changed and sends `angular:component-update`, as it does for external templates. Any other difference reloads the page.

**Why.** It answers decision 15's question with the rules Angular's own dev server already ships, so an inline edit behaves here the way it does under `ng serve`. A textual comparison can't be fooled by a change it doesn't understand: `imports`, `selector`, an input, a method or a top-level constant all differ as text, so they all reload. ngp's metadata wasn't enough on its own: its `argsSpan` and `removalSpans` describe only the file the analyzer has now, not the one before the edit, and they say nothing about statements outside decorators. The analyzer still decides which classes are components.

A template and its `.ts` file saved together still go through decision 22's 50 ms wait. If the `.ts` change was applied in place, the class on the page is unchanged, so the template update goes out too, after the `.ts` update. The page gets both without a reload. If the `.ts` change reloads, the template sends nothing, as before.

**Cost.** Being textual makes it strict. Reformatting a method, or a comment inside a class, reloads even though nothing changed. So does a template kept in a constant outside the decorator, like the playground's `encapsulation.ts`, and any component with a second decorator. Each `.ts` edit is parsed twice more, outside ngp; that's not measured, but it's one file. The CLI also updates in place when `templateUrl`, `styleUrl` or `styleUrls` change, and the plugin doesn't yet, because pointing a component at another file hasn't been tried with ngp's analyzer.

**Revisit when** ngp exposes its own "what changed" answer for an edit, or when external styles become Vite modules and `styleUrl` edits need the same treatment.

## 24. Port the CLI's build optimizer, in builds only

*16 October 2026. Narrowed by 116.*

**Decision.** `vite build` runs a copy of the oxc-based pass from `@angular/build` (`src/tools/oxc/oxc-transform.js` at `22.3.0-next.2`) on every module that mentions `ɵ`, `InjectionToken` or decorator metadata: the app's own code after Vite strips its types, and library code after the linker ([optimizer.ts](../packages/vite-plugin-ngp/src/optimizer.ts)). It wraps classes with Angular static members, and TypeScript enums, in IIFEs marked `/*#__PURE__*/`. In `@angular/*` packages that declare `"sideEffects": false` it marks every top-level call and `new` pure, and elsewhere only `new InjectionToken(...)`. It replaces `ɵsetClassMetadata` calls inside their wrappers with `void 0`, and removes `ctorParameters`, `decorators` and `propDecorators` assignments. `forwardRef` is pure through Rolldown's `treeshake.manualPureFunctions`, which is what the CLI passes to esbuild as `pure`. The pass parses with Vite's own oxc parser (`parseSync`) and edits with magic-string. The dev server never runs it.

**Why.** Rolldown already drops an unused expression marked pure, but nothing in Angular's output tells it which expressions are. A class with `static ɵcmp = ɵɵdefineComponent(...)` has a call in a static initializer, so Rolldown keeps every component, pipe and service it has seen, used or not. Rolldown has no option that covers this. `manualPureFunctions` takes function names, not "every top-level call in this package", and nothing makes a class with side-effecting statics removable. So the rewrites have to happen in a transform, and the CLI's is the one Angular's packages are tested against.

Measured on the playground's client build, with the same script for every row (JavaScript on the first page, then all JavaScript, in kB, gzip level 9 in brackets):

| | First page | All JS |
|---|---|---|
| Before | 502.2 (158.4) | 551.5 (178.6) |
| After | 315.7 (99.1) | 389.9 (128.7) |
| `ng build` of the same app | 335.6 (108.5) | 383.1 (128.7) |

The docs site, the other app built with the plugin, went from 461.9 kB (143.3 gzip) to 297.5 kB (92.8) on its first page. The pass runs on server bundles too, where the playground's JavaScript went from 1,492 kB to 1,172 kB.

The halves need each other. Marking top-level calls pure alone gives 418.6 kB on the playground's first page, wrapping classes alone 442.1 kB, and both together 315.7 kB: a pure call that references a class still keeps it, if the class itself looks side-effecting, and the other way round. Enums are worth 4 kB. The metadata removal saves nothing here, because `ngDevMode: false` (decision 13) already lets the minifier drop those calls. It stays because it's part of the CLI's pass and costs nothing.

The `ng build` row is the playground copied into a CLI project with an `angular.json`, minus the server entry and the CSS import in `main.ts`, built with `@angular/build` `22.3.0-next.2`. All JavaScript is within 2% raw and equal gzipped. The first page is smaller here because Rolldown splits chunks differently from esbuild, not because less code ships.

**Cost.** It's a copy of someone else's code. When the CLI changes its pass, this one doesn't follow until someone ports the change. Marking every top-level call in Angular's packages pure trusts that none of them is there for its side effect. The CLI trusts the same thing, so a package that broke it would break `ng build` too. Third-party libraries such as NgRx get the class wrapping but not the top-level marking, as under the CLI. The pass takes about 0.2 s over the 1.8 MB of Angular's own packages. Whole builds didn't get slower, because the minifier then has less code to work on. That was measured on the playground only.

**Revisit when** `@angular/build` exports its optimizer, or Rolldown can mark a package's top-level code pure. Then the plugin should call that instead of keeping a copy.

## 25. Tell the analyzer about deleted files with invalidateFiles

*16 October 2026*

**Decision.** When a `.ts` or `.html` file is deleted, the plugin calls `analyzer.invalidateFiles` for it instead of `updateFileContent`, and invalidates every importer of the file in Vite's module graph. A file counts as deleted when it can't be read, whatever event the watcher reported. After compiling a component, the plugin reports NG2008 for every `templateUrl` file that doesn't exist. And when a component's last compile failed, an edit to its template or inline template reloads the page instead of updating in place.

**Why.** The plugin used to ignore deletes. The analyzer keeps every file sent with `updateFileContent` in an in-memory overlay and never drops it, so after a delete it went on compiling importers against the deleted content, and Vite kept serving the importers' cached output: no error at all. `invalidateFiles` is the only call that drops the overlay. In ngp at `92e5aa8` it treats created, deleted and changed files alike, so the plugin uses it only for deletes and keeps `updateFileContent` for the rest. In the tests the analyzer's stale list did include the importers, but the plugin invalidates Vite's importers as well, so the error doesn't depend on that list being complete. Disk decides instead of the event type because on macOS, chokidar reported newly created files as `change` in the tests. The NG2008 check exists because ngp compiles a missing template to an empty one without a diagnostic, even in a fresh compiler. A deleted template would otherwise give a blank component. The reload after a failed compile is needed because the failed component isn't running in the browser, and an update sent to it changes nothing on the page.

[file-changes.test.mjs](../packages/vite-plugin-ngp/test/file-changes.test.mjs) covers new components, deletes, renames, deleting a file that's still used, and new, deleted and repointed templates. It runs a real dev server and Vite's watcher, and checks against a fresh compiler. Run against the plugin before this change, four of its eight fail: the three that delete a file, and the `templateUrl` test, which points a component at a template before the file exists. Changing `templateUrl` to another file works too: the analyzer moves the component to the new template, and only edits to the new one update it. That's the case decision 23 hadn't tried. A `templateUrl` change still reloads, as decision 23 says.

**Update, 6 November 2026 (Angular 22.3.0-next.4).** `updateType` is no longer ignored: `Created` and `Deleted` also make the analyzer resolve module specifiers and read the tsconfig's file list again, which `Changed` doesn't. So the plugin now sends `Created` for a file the watcher brings that it hasn't seen before. That alone isn't enough. Deleting a file drops the edge from each importer to it, so when the file comes back the analyzer reports only the file itself as stale and leaves every importer analyzed as it was, failed resolution and all: restoring a deleted component left `'app-greeting' is not a known element` on screen. The plugin remembers what the analyzer reported stale for the delete, and when the path returns it re-sends those files' content unchanged, which is the only way to ask for them to be analyzed again. Both cases are in [file-changes.test.mjs](../packages/vite-plugin-ngp/test/file-changes.test.mjs); they fail without it.

**Cost.** One more private analyzer call, `invalidateFiles`, typed by hand. The NG2008 check reads the analyzer's metadata after every component compile. That cost isn't measured, but the analyzer has the metadata cached by then. The check is the plugin's, not Angular's, so its message can differ from ngc's in edge cases. Missing `styleUrl` files aren't checked.

**Revisit when** ngp reports a missing template itself, or drops its overlay on `updateFileContent` for a file that's gone.

## 26. Compile specs on demand under Vitest, with no analyzer entries

*16 October 2026*

**Decision.** When `VITEST` is set, `entries` defaults to none, the analyzer's generated tsconfig lists no files, and `tsconfig.spec.json` comes first. Vitest asks for each spec, and ngp compiles it and whatever it imports as Vitest requests them. HMR and SSR are off.

**Why.** Analog compiles the whole program before the first spec runs, so a run filtered to one spec still pays for every component (analogjs/analog#2325, #2589). ngp's analyzer reads a file the first time `processFile` asks for it, even one no entry reaches. Compiling every playground module with no entries gives the same output as with every file in the program ([test](../packages/vite-plugin-ngp/test/entry-tsconfig.test.mjs)). Spec files need no special handling either, which decision 4 had left open: nothing imports them, and they compile anyway. Filtered to the rating spec, ngp compiles 3 of the playground's 29 modules.

**Cost.** Same output with no entries is checked only on the playground's 33 files. Optimize mode's whole-program queries see only the files read so far, so a difference would show up in components whose output depends on files the spec doesn't import. None did here. Detecting Vitest from `VITEST` means `vite --mode test` doesn't count as a test run, which is intended.

**Revisit when** a spec compiles differently under Vitest than in the dev server.

## 27. Inline Angular libraries under Vitest, and keep app modules out of its module cache

*16 October 2026*

**Decision.** Under Vitest, the plugin adds `test.server.deps.inline`: every `@angular/*` package and every Angular library in `dependencies` or `devDependencies`, as file-path patterns. It registers a `defineCacheKeyGenerator` callback that returns `false` for the app's `.ts` modules, so Vitest 5's on-disk module cache never stores them. Linked libraries stay in it.

**Why.** Vitest leaves `node_modules` to Node by default, which would load Angular's packages partially compiled. Inlining sends them through the linker and keeps one copy of `@angular/core`. Vitest's cache keys a module by its own content, but a compiled component also depends on its template, its styles and the components it imports, so an edited `.html` file would have come back as the old component. Caching linked libraries is what makes a warm run fast: the playground's 11 tests take 1.1–1.3 s warm against 2.1–2.5 s with an empty cache.

**Cost.** App modules are compiled again on every run, 2–20 ms each in the playground. String patterns were the obvious choice and were wrong: Vitest matches them by substring, so `@ngrx/store` would also inline `@ngrx/store-devtools`. Inlined libraries go through Vite's transform on a cold run, which is slower than Node loading them.

**Revisit when** Vitest's key callback can be async, or ngp can say which files a module's output depends on. Then app modules could be cached too, keyed on those files.

## 28. The app writes the TestBed setup file

*16 October 2026*

**Decision.** The plugin doesn't inject a setup file. The documented recipe is a five-line `src/test-setup.ts` that calls `initTestEnvironment` and resets TestBed in `afterEach`, listed in `test.setupFiles`.

**Why.** Apps add providers and teardown options there, and a file they own is easier to change than an option that wraps one. The `afterEach` line is the one trap: Angular registers that reset only when `afterEach` is a global, and Vitest's globals are off by default. Without it, the second test in a file fails with "the test module has already been instantiated".

**Cost.** Every app copies the same file, and an app that forgets the `afterEach` gets a confusing error. The plugin could export a ready-made setup module instead, at the cost of hiding which test environment runs.

**Revisit when** apps start copying the file with changes nobody needs, or Angular's own Vitest builder settles on a setup the plugin could reuse.

## 29. Type-check with tsgo over the app's sources and ngp's type-check blocks, in a child process

*16 October 2026. How `tsgo` is installed and run is replaced by 86.*

**Decision.** The plugin type-checks with TypeScript 7's CLI (`tsgo`, installed as the `typescript7` alias of `typescript@7.0.2`; changed by decision 86: now TypeScript 7's platform package for the machine, whose binary the plugin runs directly), spawned as a child process with `--pretty false`. Its program is the app's own tsconfig, extended: the app's `include` stays, the type-check block of every component file is added under `files`, and `rootDirs` lists the blocks' directory next to the filesystem root. The blocks come from `HybridCompiler.getTcbForFile`, per file, cached until the analyzer marks a file stale. They're written under Vite's cache directory at each component's absolute path. A block's `import * as i0 from './app'` then resolves to the app's own `app.ts`, not to ngp's compiled output. Errors inside a block are mapped to the template with Angular's own rule (compiler-cli's `findSourceLocation`): from the node at the error, walk up to the first node followed by a `/*start,end*/` span comment, and take the template file from the block's `ngp-tcb-template-sources` comment. Errors in host bindings map to the component's `.ts`. In dev, a check runs 1 s after the server starts (changed by decision 53: now once the server is idle) and 300 ms after the last edit, never two at once, and reports to the terminal and to Vite's error overlay when the set of errors changes. `vite build` starts the check after the last module is transformed, waits for it in `generateBundle`, and fails on any error. `typeCheck: false` turns it off, and it's off by default under Vitest.

**Why.** ngp doesn't type-check, by design: its CLI writes `.ngtypecheck.ts` files for a separate TypeScript run. The bench measured that pipeline (S3/S4) on two real apps at 1.87× and 2.04× ngc's speed with `tsgo`, and at 0.90× and 0.97× with `tsc` 6, so TypeScript 7 it is. A child process keeps the Go checker off Vite's thread, so transforms and HMR never wait for it. Checking the app's original sources rather than ngp's compiled output means TypeScript errors need no source map: they're already at the right line and column, and ngp's output, which carries `// @ts-ignore` imports and template functions, never enters the program. The bench checked ngp's output because it also emitted from it. The plugin doesn't emit, Vite does. Getting blocks per file from the compiler, instead of running ngp's CLI, means an edit regenerates only the stale files' blocks. On the playground, a check after an edit takes 100–250 ms in dev, and 90–110 ms in `vite build` for the playground and the docs site. Vite's overlay closes only on the next module update or page reload, and an in-place template update is neither, so a 20-line client module opens and closes the overlay itself, and a page that loads later asks for the current errors.

**Cost.** Every component file has its block generated on the main thread at startup, one file at a time with a yield in between, so it shares the thread with the first page's transforms. That's not measured beyond the playground: 20 blocks, from 19 components, in 60 ms. Every check is a whole-program `tsgo` run, made cheaper by `--incremental` build info in the cache: the bench measured `tsgo` at 18.6 s for a full check at 5,000 components, and the incremental case hasn't been measured. The check's tsconfig lives in Vite's cache directory, and TypeScript resolves `types` entries like `vite/client` from there. With the default cache directory, `node_modules/.vite`, that finds the app's `node_modules`. With a cache directory outside the project, an app whose tsconfig lists `types` gets TS2688 on every check, and tsgo, like tsc, then skips semantic errors. A template given as an expression (`template: TEMPLATE`) gets its errors at the expression, not inside the string, as ngp's own diagnostics do. The `typescript7` dependency adds a platform binary to every install: 26 MB on macOS arm64 (decision 86 keeps the binary and drops the 3.5 MB launcher).

**Revisit when** ngp's analyzer can feed TypeScript 7's API (`typescript/unstable`) directly, which would keep one long-lived program instead of spawning `tsgo` per check. Or when the bench measures the incremental check at 5,000 components and it's too slow for the dev loop.

## 30. Generate type-check blocks from a second compiler that keeps whitespace

*16 October 2026. Narrowed by 114.*

**Decision.** `NgpCompiler` holds two `HybridCompiler`s on the same analyzer. The one that compiles modules collapses whitespace, as before. The one that generates type-check blocks is created with `preserveWhitespaces: true` and without HMR, and has its own cache, dropped for the same stale files.

**Why.** ngp parses each template once, with whitespace collapsed, and takes the type-check block's spans from that parse. Every span after a collapsed run of whitespace in the same text node then points too early: in `<h1>\n  {{ titel }}</h1>`, ngp's span puts the error at column 4 and ngc at column 6, under the `t`. ngtsc parses templates a second time for type-checking, with whitespace preserved (its `diagNodes`), and ngp's own source marks the missing second parse `TODO(parity)` in `parseComponentTemplate`. With the second compiler, the plugin's positions match ngc's for every error in the type-check test, checked against ngc on the same app.

**Cost.** Each template is parsed twice, once per compiler. A component that sets `preserveWhitespaces: false` in its decorator overrides the compiler's setting, so its spans still drift. ngtsc ignores the decorator for its type-check parse. ngp doesn't let the plugin do that.

**Revisit when** ngp type-checks a whitespace-preserving parse itself. Then the second compiler goes.

## 31. Drop Angular's ignored codes in type-check blocks, instead of turning off noUnusedLocals

*16 October 2026*

**Decision.** The check keeps the app's `noUnusedLocals` and `noUnusedParameters`. In a type-check block, the plugin drops TS6133, TS6199, TS2695 and TS7006, the same four codes compiler-cli's `shouldReportDiagnostic` drops, and any error under a `/*D:ignore*/` marker.

**Why.** ngp's blocks fail `noUnusedLocals` and `noUnusedParameters`: no `_tcbN` function is ever called. The bench turned both options off for the whole program, which also hides unused locals in the app's own code, which `ng build` reports. Dropping the codes only inside blocks is what ngc does, so the app gets the same errors it would get from `ng build`.

**Cost.** None found. If ngp ever emits a block where one of those codes means a real template error, the plugin hides it, as ngc would.

## 32. Send stylesheets through Vite's CSS pipeline, as links in dev and inlined in builds

*16 October 2026*

**Decision.** ngp always compiles with `externalRuntimeStyles`, so `styleUrl` files leave the component as paths in `ɵɵExternalStylesFeature([...])`. A normal-order plugin rewrites that call after Vite's oxc transform ([styles.ts](../packages/vite-plugin-ngp/src/styles.ts)). In the dev server, client and server alike, the paths become URLs, Angular's runtime adds a `<link>` per stylesheet with `?ngcomp=<id>&e=<encapsulation>`, and the plugin scopes the compiled CSS to that id. In `vite build`, client and server alike, and under Vitest, the call becomes a feature that prepends `?inline` imports to the component's `styles`, scoped at build time for emulated encapsulation. Scoping is `encapsulateStyle` from `@angular/compiler`, run in a transform between `vite:css` and `vite:css-post`.

**Why.** Without `externalRuntimeStyles`, ngp reads `styleUrl` files from disk and inlines them raw, so a `.scss` file arrives in the browser as uncompiled SCSS, and ngp has no hook to change that. Handing the files to Vite gets every preprocessor, PostCSS and `url()` rewriting for free, and `vite:css` hands the plugin plain CSS. So the plugin never touches Vite's output: no regex over `__vite__css`, the pattern that kept breaking in Analog (analogjs/analog#2492, #2049).

Links in dev are what make in-place style edits possible: a `<link>` can be reloaded alone. In builds they'd cost a request per component and a flash of unstyled content, which is why the CLI inlines in production too. The server follows the browser: in dev it renders `<link>`s, so the browser adopts them on hydration and style edits reach them. Rendering inline `<style>`s on the dev server instead would leave the server's stale rules on the page after the first edit.

Build imports are scoped with the id `__ngpcomp__`, and the feature swaps it for `%COMP%` at runtime. Scoping with `%COMP%` directly failed the playground build: Vite's minifier, lightningcss, rejects `%` in an attribute selector. Which classes are emulated comes from ngp's metadata.

**Cost.** Two paths: a bug in one won't show in the other. The tests run the playground's SCSS component through a dev server and a build to cover both. The rewrite finds `ɵɵExternalStylesFeature([...])` by pattern in ngp's output, after oxc. That output is pinned with Angular, and the tests break if its shape changes, but it is still a pattern over generated code. Inline `styles` stay with ngp and can't be preprocessed. Scoping drops CSS source map adjustments. A stylesheet whose text contains `__ngpcomp__` would have it replaced.

**Revisit when** ngp grows a resource hook (then inline styles could be preprocessed too), or emits something less fragile to find than a printed call.

## 33. Serve dev stylesheets under flat names

*16 October 2026*

**Decision.** In the dev server, a component stylesheet's URL is a name with no directory, `<basename>.ngp-<first 8 hex of sha256(path)>.<ext>`, relative to the page. `resolveId`, ordered before Vite's resolver, maps any request whose last path segment is such a name back to the file, whatever directory it arrives under.

**Why.** Angular's `SharedStylesHost` adopts server-rendered `<link>`s keyed by `href.slice(href.lastIndexOf('/') + 1)`, and looks them up by the URL the runtime would add. With root-relative URLs like `/src/app/card.css`, the two never matched. Every link was added a second time on hydration, and Angular copied the adopted ones into `ShadowDom` roots under the shortened key, as relative URLs that loaded `/card.css`, a file that doesn't exist. The Angular CLI uses flat hashed names for this reason. Relative names resolve against the page, so on `/router/signals` the browser asks for `/router/card.ngp-de07cd19.css`, and resolving by name alone handles that without a `<base href>`.

**Cost.** The mapping from name to file lives in memory and is filled as components compile. A request for a stylesheet before its component has compiled in this server process falls through to Vite and fails. That doesn't happen on a normal page load, because the component's module always loads first. Two files with the same basename get different hashes, so names don't collide, but devtools shows `card.ngp-de07cd19.css` rather than the path.

## 34. Update stylesheets with our own HMR event

*16 October 2026*

**Decision.** On an edit to a component stylesheet, or to a file only component stylesheets import, the plugin invalidates those modules, sends `angular:stylesheet-update` with their names, and returns no modules for them. A listener sets the `href` of every matching `<link>`, in the document and in shadow roots, keeping the query and adding a fresh `t=`. Components with external stylesheets import the listener in the dev server's browser environment.

**Why.** Vite's client handles `css-update` with `cleanUrl(path)`: it drops the query, so the new link loses `ngcomp` and arrives unscoped, and it updates only the first `<link>` that matches. One stylesheet used by two components, or copied into a shadow root, has several. The CLI works around the same client by reloading the page for `ShadowDom` components; this listener covers them. Changing `href` on the same element, rather than adding a new one, keeps `SharedStylesHost` pointing at the element it will remove when the component goes away.

The listener first came from `transformIndexHtml`. An app that serves its page without that hook would have lost style edits silently: no update and no reload. Importing it from the components ties it to the code that needs it.

**Cost.** A few lines of client code and an event of our own to keep working. Setting `href` in place may flash the old rules away before the new ones load. That wasn't visible in the playground, but it wasn't measured either. Vite's `css-update` would avoid that by adding the new link before removing the old one.

## 35. Hold a template update only while the page's class is out of date

*16 October 2026. Supersedes 22. Narrowed by 48. Amended by 49.*

**Decision.** A template update still waits 50 ms. Then the plugin holds it back only if the component's `.ts` file changed after the browser last loaded it, and that change wasn't applied in place. The page reloads for that change and loads the template with it. If the `.ts` file on disk differs from every version the plugin has seen, the plugin waits up to a second for the watcher to report it, and reloads if the report never comes. A watcher report whose content the plugin has already seen isn't a change: it records nothing, and sends no update.

**Why.** Decision 22 assumed that the watcher reports one save's files within 50 ms of each other, and each write once. FSEvents on macOS breaks both. The dev-server HMR test failed about once in 20 runs of the suite. In one failure, a single template write was reported twice and sent two updates. In another, `app.ts` was reported 1 ms after the save, and `app.html`, with a second report of `app.ts`, 100 ms later. The repeat counted as an in-place edit, so the template update went out to a page the first report was reloading. A wider window would slow every template edit and still be a guess. Comparing with what the page loaded doesn't depend on timing. The browser's transform of a `.ts` module marks when the page got a class, and the watcher marks when the class changed.

It also fixes the opposite mistake. Under 22, a template reported more than 50 ms after its class was sent as an update, even while the page was still reloading for the class. Now the template waits until the page has loaded the new class, and then goes out against it.

**Cost.** More state to keep right: a load and a change per `.ts` file, ordered by one counter. Each `.ts` change and each browser transform reads the file once more, and each template update reads its component's file. A class change the watcher never reports holds the template for a second, then reloads. The load counts when Vite transforms the module, not when the page runs it, so a page that's slow to run a reloaded module could still receive an update meant for after it. That wasn't seen, and the update module the page imports at startup would correct it.

**Revisit when** chokidar or Vite report each save once and in one batch. Then the repeat handling can go, though the load comparison is still the simpler rule.

## 36. Take `ng build`'s missing options as plugin options, not from angular.json

*16 October 2026. Amended by 131: `assets` is a fourth option.*

**Decision.** The plugin takes `fileReplacements`, `budgets` and `polyfills` as options, with the names and shapes angular.json uses for `@angular/build:application`, so they can be copied over unchanged. It never reads angular.json. Every other build option maps to Vite's own config or isn't supported. The site's migration page lists all of them, with the reason for each.

**Why.** These three have no Vite equivalent. `fileReplacements` also has to reach ngp's analyzer, which only the plugin can do. Everything else a typical app sets in angular.json already has a Vite option: `define`, `base` for `baseHref` and `deployUrl`, `public/` for the default `assets`, `build.sourcemap`, `build.outDir`, `build.license` for `extractLicenses`. Reading angular.json would mean interpreting its configurations, its builder-specific defaults and its workspace layout, for a file that a finished migration deletes. Vite already has `mode` for what angular.json calls configurations.

**Cost.** During a migration that keeps `ng build` working, the three options live in two places. Options that apps do use and Vite can't do are left out: critical CSS inlining, subresource integrity, the service worker manifest, prerendering, `autoCsp` and i18n.

**Revisit when** apps want to keep `ng build` and the plugin side by side for long. A helper that turns an angular.json configuration into plugin options would fit then.

## 37. File replacements swap content under the replaced file's id, in Vite and in the analyzer

*16 October 2026*

**Decision.** A replaced file keeps its own module id. The plugin's `load` hook returns the replacement's content for it, and `NgpCompiler.create` sends the same content to the analyzer under the replaced path before anything compiles. Watcher edits to the replacement are sent as edits to the replaced file, edits to the replaced file are ignored, and a transform of the replaced file never updates the analyzer.

**Why.** ngp's analyzer resolves imports on disk and has no hook to redirect them. If only Vite resolved `environment.ts` to `environment.prod.ts`, the analyzer would still read `environment.ts`, and any decorator that reads a value from it would compile against the wrong file. The test fixture's banner does exactly that. Swapping content under one id keeps a single identity for the file in both systems. Transforms are kept out because Vite can read a module just before an edit and transform it after: in testing, that sent the old content to the analyzer and undid the edit in 2 of 13 runs.

**Cost.** The replacement's relative imports resolve from the replaced file's directory, not from its own as under the CLI. Source maps and errors name the replaced file. Editing the replacement reloads the page; it never updates a component in place.

**Revisit when** ngp's analyzer accepts a module resolution hook. Then the plugin can resolve to the replacement in both places, as the CLI does.

## 38. Import polyfills first in each entry module

*16 October 2026*

**Decision.** The plugin prepends one import per polyfill to every module in `entries`, with a source map. In browser environments that's the list as given. In server environments `zone.js` becomes `zone.js/node`, `@angular/localize` polyfills become `@angular/localize/init`, and the rest are dropped, which is what the CLI gives its server bundle. A polyfill with a file extension that exists under Vite's root is imported as that file.

**Why.** zone.js must run before `@angular/core` is evaluated. An entry's first import is evaluated first, in dev, in Rolldown's bundle and in Node, so one mechanism covers all three. The CLI builds polyfills as a separate bundle that index.html loads first, but a server entry has no index.html, and a second `<script>` would have needed its own handling in dev, in the build and in the SSR middleware.

**Cost.** Polyfills sit in the entry chunk instead of a separate `polyfills` file, so a `bundle` budget named `polyfills` measures nothing. Under Vitest, `entries` is empty and no polyfills are added; a zone.js test setup imports `zone.js` and `zone.js/testing` itself.

## 39. Rewrite async/await with esbuild for zone.js apps

*16 October 2026*

**Decision.** When `polyfills` includes `zone.js`, or any file (which might import it), the plugin rewrites `async` functions into generators with esbuild's `transform` and `supported: {'async-await': false, 'optional-catch-binding': false}`, exactly the CLI's setting. Builds rewrite each output chunk in `renderChunk`. The dev server rewrites each served module that contains `async`, pre-bundled dependencies included. esbuild 0.28.2 is a dependency, the version `@angular/build` pins.

**Why.** zone.js patches `Promise`, but a native `await` doesn't go through it, so code after an `await` runs outside Angular's zone and never triggers change detection. In the test fixture, that code ran in `<root>` without the rewrite and in `angular` with it, and in a browser the page stayed on "loading". Rolldown and oxc can lower async functions only by lowering a whole ES version: at `es2016` they also rewrite optional chaining, object spread and class fields, in every module. That's what the CLI's dev server does for pre-bundled dependencies, because Rolldown offers nothing narrower, and it's what this plugin avoids.

**Cost.** A second parser in the build, and one more pass over every chunk with `async` in it: 452 bytes and about 60 ms per build on the 311 kB fixture, which isn't measured on a large app. Native async stack traces are gone in zone.js apps, as they are under the CLI.

**Revisit when** Rolldown or oxc can lower async functions alone.

## 40. Check budgets on Rolldown's output, and measure component stylesheets the CLI's way

*16 October 2026*

**Decision.** Budgets are checked in `generateBundle` of the browser build, with the CLI's calculator and messages ported to [budgets.ts](../packages/vite-plugin-ngp/src/budgets.ts). Only `.js` and `.css` files count, as in the CLI. Initial is every entry chunk, the chunks they import statically, and the CSS those chunks import. A chunk answers to its Rolldown name and to the file name of any app entry it contains, so `main` names the chunk with `src/main.ts`. `anyComponentStyle` takes the list of each component's stylesheets from ngp's metadata. A `styleUrl` file is measured as the CLI measures it: compiled, then minified with esbuild, before view encapsulation adds its selectors. The plugin reads it right after `vite:css` compiles it and before the styles plugin scopes it ([decision 32](decisions.md)). An inline style is measured as written. Warnings are logged; errors are logged and then fail the build.

**Why.** Rolldown's bundle already knows each chunk's size, imports and CSS, which is everything the CLI's stats object held. Component stylesheets end up as strings inside the JavaScript, so no CSS asset exists to measure. Measuring after scoping overstated them: every selector gains `[_ngcontent-__ngpcomp__]`, and the playground's `app.css` came out at 4.44 kB, more than the 4.28 kB file, against 3.34 kB the CLI's way. Same method, same numbers, so a budget copied from angular.json means the same thing. The message text matches the CLI's too, so CI scripts that grep for it keep working.

**Cost.** Inline `styles` are measured as written, because ngp compiles and ships them that way, so they come out larger than under `ng build`, which minifies them. The budgets plugin depends on running between `vite:css` and the styles plugin: if either moves, the measure silently changes. Lazy chunks are named after their file, which may not match the names `ng build` gave them.

**Revisit when** ngp can minify inline styles, or hands them to Vite.

## 41. Serve one locale in dev, translated at runtime

*16 October 2026*

**Decision.** With `i18n`, the dev server serves `devLocale` only. A virtual module that every entry imports first loads `@angular/localize/init`, the locale's global data, and its translations through `loadTranslations`. Translation files are parsed on the server with @angular/localize's parsers, and editing one reloads the page.

**Why.** It keeps the dev server's per-module transform untouched: a module compiles to the same code whatever the locale, and template HMR update modules call `$localize` like any other. `ng serve` inlines translations at build time instead, which its whole-program build allows and a per-module server doesn't need.

**Cost.** Dev runs `$localize` at runtime and production doesn't, so a message that breaks only when inlined shows up only in `vite build`. Switching locale means restarting the dev server.

## 42. Extract messages from an in-memory build

*16 October 2026*

**Decision.** `ngp-extract-i18n` builds the browser bundle with `write: false`, no minification and source maps, skips translation, and runs @angular/localize's `MessageExtractor` and serializers over the chunks, with a small in-memory file system. It writes XLIFF 1.2 by default, like `ng extract-i18n`.

**Why.** It's what the CLI's application builder does, and it extracts from what ngp actually emitted, so the ids match what the build will look up, including messages in libraries. Extracting from source files instead would need ngp's output per file, which is TypeScript the extractor can't parse.

**Cost.** Extraction is a full build: under 2 seconds on the playground, longer on a large app. Messages from external templates point at the component's `.ts` file and decorator line, not the `.html` line, because ngp's source map doesn't cover generated template code. Only the browser bundle is read, so a message used only in server code is missed.

## 43. Build once, then write every file once per locale

*16 October 2026*

**Decision.** `vite build` builds and minifies each environment once. A `generateBundle` hook that runs last removes every file from the bundle and emits it again below `<outDir>/<subPath>/` for each locale, translated, with its source map composed and the public directory copied in.

**Why.** The first version set one Rolldown output per locale and translated in `renderChunk`, before minification. Rolldown starts the build again for every output, so every module was transformed once per locale: `app.ts` compiled four times for two locales and two environments. Build time would grow with the number of locales times the app's size. Translating after the build is what the CLI does, and costs a parse and a string edit per chunk. Measured on the playground, average of three runs: 1.8 s without i18n, 2.1 s with two locales.

**Cost.** Translation edits minified code, so it depends on the minifier keeping `$localize` tagged templates and the prelude recognizable ([design](design.md#where-its-weak)). A chunk has the same file name in every locale, as with the CLI. Its hash includes every translation file (`augmentChunkHash`), so editing a translation renames every chunk, in every locale, even where nothing changed. Every locale gets a full copy of the assets and the public directory.

**Revisit when** a project has enough locales that copying assets per locale matters.

## 44. Translate with Vite's parser and @angular/localize's translate, not its Babel plugins

*16 October 2026*

**Decision.** Each chunk is parsed with Vite's `parseAstAsync`, and the `$localize` tagged templates, `$localize.locale` reads and the prelude's placeholder are found once per chunk and reused for every locale. Each message goes through `translate()` from `@angular/localize/tools`, and MagicString writes the result.

**Why.** The Babel plugins `makeEs2015TranslatePlugin` and `makeLocalePlugin` are the public way, and they were the first version. Babel spent 150–400 ms per locale on each 600–800 kB vendor chunk whose only `$localize` use is Angular reading `$localize.locale`. With the per-output design of the first version, the playground's build went from 3.3 s with Babel to 2.2 s with the native parser, against 1.4 s without i18n before the build optimizer landed. `translate()` is the function those plugins call, so translations, missing-translation diagnostics and placeholder reordering behave the same. The CLI's own inliner moved from Babel to oxc for the same reason.

**Cost.** The pass finds `$localize` by name and doesn't check whether it's shadowed, as the CLI's inliner doesn't either. A `$localize.locale` read with a guard the minifier rewrote (`typeof $localize<"u"`) keeps its guard, which is harmless because the prelude defines `$localize`.

## 45. Serve each locale from `<base><subPath>/` with relative URLs

*16 October 2026*

**Decision.** i18n builds and `vite preview` use `base: './'`. Each locale's `index.html` gets `<base href="<base><subPath>/">`, where `<base>` is the user's `base`. `vite preview` gets a middleware that serves each locale's `index.html` for its pages and redirects `/` by `Accept-Language`.

**Why.** One build serves every locale only if its URLs don't name the locale. Relative URLs resolved against `<base href>` do that, and Angular's router reads the same element. The CLI sets the same `<base href>` per locale.

**Cost.** No per-locale `baseHref` override, which the CLI has. A `base` that is a full URL, such as a CDN, is untested.

## 46. A transform leaves the analyzer alone when Vite read its code before the watcher's last edit

*17 October 2026*

**Decision.** The plugin's `load` hook records when Vite read each `.ts` module, and `NgpCompiler` records when the watcher last sent each file, or reported it deleted. A transform whose module was read before that, or whose read time is unknown, sends its code to the analyzer only if the code is what's on disk now. Replaced files keep [decision 37](#37-file-replacements-swap-content-under-the-replaced-files-id-in-vite-and-in-the-analyzer)'s rule: their transforms never update the analyzer, because their code comes from another file and disk can't vouch for it.

**Why.** Vite can read a module, see the file change, and transform the module afterwards with the old code. Sending that code reverted the analyzer: components compiled before the file's next transform used the old file, and nothing invalidated them later. A test that holds a transform between Vite's read and ngp reproduces it for an ordinary file in 3 of 3 runs without the guard, and passes 20 of 20 with it. Skipping is safe because the edit invalidated the module while the transform ran, so Vite discards the result and transforms the module again. The disk check covers the reverse: a file written again after the watcher read it, whose newer code mustn't be skipped. Comparing content alone, without the read time, would also skip code a plugin before ngp changed on purpose, on every transform after an edit.

**Cost.** A `load` hook call for every app `.ts` module, and a disk read in a transform that races an edit. When another plugin's `load` supplies a module, its read time is unknown, and after a watcher edit its transforms reach the analyzer only if their code matches disk.

**Revisit when** Vite passes `transform` the time or version of the code it read.

## 47. Public repo, with the bench repo still private

*17 October 2026*

**Decision.** `push-based/vite-angular` is public, and the docs site, the README and Getting started say so: anyone can clone it and build ngp. The bench repo stays private, and the few links into it are labeled. Supersedes [decision 10](decisions.md).

**Why.** The repo depends on nothing private. ngp is built from Angular's public source, and the bench results the Performance page cites are in this repo's `bench/results/`. A public repo is the only way someone outside PushBased can try per-module Angular compilation before Angular publishes ngp, and the docs site already was public.

**Cost.** Everything in the repo is published the moment it's pushed, docs and decisions included, so the no-machine-paths rule and the measured-numbers-only rule now apply to every file, not just the site.

## 48. Count a template update's 50 ms wait from the template's write

*17 October 2026. Narrows 35.*

**Decision.** A template update waits until 50 ms after the template file's modification time, not 50 ms after the watcher reports the change. When the report comes later than that, the update goes out at once. The rest of [decision 35](#35-hold-a-template-update-only-while-the-pages-class-is-out-of-date) stands: the class check, the wait for a class change the watcher hasn't reported, and ignoring repeated reports.

**Why.** Timing each step of the update path (`DEBUG=vite-plugin-ngp` now logs them) on the bench's 1,000-component app showed where a template edit's time went. The watcher took 4–112 ms to report the write. The wait took 50 ms. Everything else took about 5 ms: reading the file, the analyzer update, ngp's update module (3.3 ms), oxc stripping its types and sending the event. The browser asked for the update module under 1 ms after the event. So the wait was nearly all of the gap to `@oxc-angular/vite`. It exists for one save that writes the template and then the class a few milliseconds later. That's a question about when the files were written, so it counts from the write. On macOS the watcher usually reports a write about 110 ms after it, and by then the window is long over. With 20 edits each, in one run per version, the median template edit at 1,000 components went from 169 ms to 120 ms, against 117 ms for `@oxc-angular/vite` in the same run. The fastest went from 69 ms to 58 ms, not further: when the watcher reports within about 10 ms, about 40 ms of the window is still left.

Dropping the wait was the alternative. On macOS the watcher's delay would cover most saves anyway. Nobody has measured Linux, but a watcher there that reports within a millisecond would send the template update before a class written right after it, and the page would get a failed update and an error before reloading.

**Cost.** The modification time has to be the write time. A tool that keeps a file's old time (`cp -p`, `rsync -t`, unpacking an archive) gets no wait, and so does a file system that stores whole seconds (HFS+, FAT), where most writes look old. Then a class written right after its template gets decision 22's failed update and a reload. A file server whose clock is ahead can only make the plugin wait the full 50 ms, never longer. The 40 ms left on a fast report is still a guess at how far apart an editor writes one save's files, and it's why the fastest edit is 58 ms against oxc's 16.

**Revisit when** someone measures how far apart editors and `git checkout` write one save's files. If it's well under 50 ms, the window can shrink, and the fastest edit with it.

## 49. Read a reported `.ts` file as Vite does, waiting out an empty read

*17 October 2026. Amends 35.*

**Decision.** The three places that read a `.ts` file to decide about a template update (`watchChange` recording a reported change, the class check in `pageClass`, and the transform recording what the browser loaded) use one helper, `readWritten`. If the file reads empty, it waits up to 100 ms for the file's modification time to change, then reads again. That's Vite's own `readModifiedFile`. `watchChange` is async now. Vite awaits it once per environment, all at the same time. The reports for one file are recorded one after another: the environments' calls for one save read the same content, and every call after the first is a repeat. A second save that's reported while the first is still being read gets its own read. Sharing one read per file would have merged it into the first, and left the second save unrecorded.

**Why.** CI failed twice in a row on the dev-server HMR test, on GitHub's runner only. Neither failure reproduced in 45 instrumented CI runs, nor in about 100 local runs on macOS and Linux, loaded or starved. Writing a file truncates it and then writes it, as two separate steps on Node's thread pool, and a busy pool can leave a gap between them. `watchChange` read the file synchronously when the watcher reported it. Caught in the gap, it recorded the class as empty. That never matched disk, so the next template edit waited the full second for a report that never came, and reloaded the page a second time. The second reload landed in the next test, which is the shape of the second failure. A test now reports a change between the truncate and the write. The old code sends two reloads there, and this one sends one. The first failure was the test's own fault: its two writes landed more than 50 ms apart, which the plugin rightly treats as two edits. The test now holds the watcher's reports until both files are written.

**Cost.** An empty `.ts` file now takes up to 100 ms longer to reach the plugin, because it can't be told apart from one caught mid-write. Vite pays the same price. The fix covers only the cause the evidence fits: neither failure was caught with logging on, so a third cause can't be ruled out.

**Revisit when** CI fails on `hmr.test.mjs` again. The debug workflow that looped it with event logging is in this entry's commit message.

## 50. Benchmark two real apps against their own CLI, on GitHub's runners

*17 October 2026*

**Decision.** `bench/` runs two open-source Angular apps, Super Productivity (Angular CLI, 252 components) and Ghostfolio (Nx, 157 components), under the plugin and under the CLI each is built with, and records memory next to time: the peak resident set of a tool's whole process tree, and what a dev server holds once the page has rendered. The apps are pinned to a commit, installed by a script, and given a `vite.config.ngp.mjs` written the way the docs tell a user to move off `ng build`. Where the plugin has no option for something the app's CLI does, the bench adds a small Vite plugin next to it in that config, never in the plugin: typia's TypeScript transformer over a TypeScript program, Angular's `ngsw-config` after the build. Where an app's sources don't compile under a per-file compiler, a patch with a header fixes them, and both tools compile the patched sources. The published numbers come from a GitHub Actions workflow, `bench-real`, one app per runner, with the result files committed to `bench/results/`. The Benchmarks page documents the runs.

**Why.** The Performance page measures generated apps, and its weakest point was that no real app with third-party libraries, no Linux machine and no memory had been measured. A real app is also the only way to find what a migration costs: Super Productivity needed its `isolatedModules` violations fixed, a stub for an uninstalled dependency, its typia transformer, esbuild's CSS minifier and decorator metadata off; Ghostfolio needed its path aliases, 13 locales, a stub API and a template type error ngp reports and ngc doesn't. Each of those is now written down with the fix a Vite user would apply. Running on CI makes the numbers reproducible by anyone with the repo, on a machine nobody is also working on, which the laptop numbers never were.

Putting the bench's helpers into the plugin was the alternative. A `serviceWorker` option and a typia hook may be worth having, but they'd be decided on one app each, and the bench can't wait for them. Keeping them in the app's config also keeps the comparison honest: the plugin's numbers include what a user has to add to get the same job done.

**Cost.** Two patches to apps we don't own, which have to be re-made when the pin moves, and a stub API whose saved response ages. The typia program adds seconds to the plugin's start and build on Super Productivity that are typia's, not ngp's, and the tables can't separate them. GitHub's runners differ from run to run, so a number is comparable within its run, not across runs. A full run costs about an hour of CI per app, so it's run by hand, not on every push.

**Revisit when** the plugin grows a service-worker option, when a third real app with a different shape (a library-heavy enterprise app, or a Nx workspace with many libs) is pinned, or when the generated apps can run on CI without the disk noise the private bench repo measured.

## 51. Draw the benchmark figures as inline SVG from the site's tokens

*17 October 2026*

**Decision.** `bench/charts.mjs` draws the figures on the Performance and Benchmarks pages from the same result files `report.mjs` turns into tables, as SVG files in `site/content/charts/`. A page embeds one with markdown's image syntax, and the site's markdown pipeline inlines a local `.svg` instead of linking it, inside a `<figure>` with the alt text as its caption. Every figure is one form: horizontal bars on one shared scale, one panel per app, the value at each bar's tip. The plugin's bar is the brand violet (`--color-brand`) and every other tool's is `--color-neutral-400`; the row label names the tool. The tables stay on the pages, under the figures.

**Why.** The pages had a dozen tables of medians, and the point of most of them is one shape: the CLI's time grows with the app and the plugin's doesn't. A bar per tool per app shows that at a glance, and a shared scale across the panels is what makes the growth visible; per-panel scales would hide it. Inlining the SVG is what lets it use the site's tokens: an `<img>` can't read the page's CSS variables, so it would need its own colors and its own dark theme, and the site has a theme toggle as well as the system setting. Inlined, `fill: var(--color-brand)` follows both for free. Emphasis rather than a color per tool: with the tool named at the left of each bar, color only has to answer "which one is the plugin", and a four-hue palette from the tokens failed the color-vision checks for charts where any two bars can sit next to each other (the violet and the blue collapse under deuteranopia). The violet-and-gray pair passes them in both themes; the gray is below the chroma floor by design, it's the de-emphasis color. The fastest edit is a ring on the bar because the pages explain that macOS's watcher makes every Vite tool's edits bimodal, and the median alone hides that.

Generating the figures at the site's build time, from the result files, was the alternative. It would keep `site/content/charts/` out of the repo, but it would make the site's build read `bench/results/`, and a reader of the markdown on GitHub would see no figure at all. Committed SVGs render there too.

**Cost.** A figure is a fixed 640 pixels wide, so on a phone it scrolls sideways, like the wide tables already do, rather than reflowing. Every rerun of the benchmark is now two commands, `report.mjs` and `charts.mjs`, and a figure can go stale against its table if someone edits the markdown table by hand. The check in `pnpm docs:check` only knows whether the file a page embeds exists.

**Revisit when** a figure needs a form the renderer doesn't have (a distribution of the edits, say), or when the pages get a third tool on the real apps and the two-series legend stops being enough.

## 52. Search the docs site with Pagefind, loaded when search opens

*17 October 2026*

**Decision.** The docs site has ⌘K search. `site/scripts/search-index.mjs` runs Pagefind (pinned at 1.5.2) over the prerendered pages after `prerender.mjs`, as part of `pnpm --filter site build`, and writes the index to `dist/client/pagefind`. Only the article of each docs page is indexed (`data-pagefind-body`), so the home page, the 404 page and the site chrome stay out of the results. The search button and the shortcut live in the app shell; the dialog is its own component in `src/app/search/`, which the shell imports on the first open (or when the pointer or focus reaches the button), and the dialog imports `pagefind/pagefind.js` from the site's base path when it opens. The dialog is the site's own: a native modal `<dialog>` on the site's tokens, a combobox over a list of pages and their best-matching sections, with arrow keys, Enter and Esc. A result goes through the router; a modified click opens a new tab.

**Why.** Every reference docs site has search, and the Features section grows with every feature session, so the sidebar alone stops being enough. Pagefind is what Starlight uses: a static index that GitHub Pages can host, built from the HTML the site already renders, with no service to run. Loading it on demand keeps first paint where it was: the first page loads the same three files as before, and the dialog's 2.8 kB, Pagefind's script and worker (25 kB), its WebAssembly (73 kB) and the index (64 kB for 14 pages; all sizes compressed) arrive only with search. A native modal dialog makes the page behind it inert and closes on Esc, so the focus trap comes from the browser rather than from code. Pagefind's own UI was the alternative; it brings its own look, which would have to be overridden piece by piece to match the tokens and both themes, and it ships a further 400 kB of UI files the build now deletes.

**Cost.** Search only works on the built site: `pnpm site:dev` has no index, and the dialog says so. The first open waits for the dialog's chunk, so keys typed in the first moment after ⌘K, before the field exists, are lost. The index is per build and in English only. Ranking is Pagefind's default: a word in a page's code or tables counts like one in its prose, so for `typeCheck` the Changelog and Performance pages rank above Configuration.

**Revisit when** the index grows enough that its first load is noticeable on a phone, or when the site gets a second language.

## 53. Start the first type-check once the dev server is idle, not 1 s after it starts

*17 October 2026*

**Decision.** In the dev server, the first type-check starts once the server has been idle for 500 ms: no HTTP request being answered, counted by a middleware installed ahead of Vite's own, and no module in the plugin's transform hook. If the server never goes idle for that long, the check starts 60 s after the server began listening. Checks after edits keep their 300 ms debounce, two checks never run at once, and `vite build` is unchanged. Decision 29's fixed 1 s delay is superseded.

**Why.** Generating a type-check block is synchronous ngp work on Vite's thread, and the first check generates one for every component file in the program. On the playground that's 20 blocks in 60 ms, which the 1 s delay hid. On Super Productivity, 252 components and about 1,300 modules on the first page, a CPU profile on 17 October 2026 put `getTcbForFile` at 671 ms inside the 7.6 s to first paint, with the thread saturated the whole time: every module the page was waiting for, including the global Sass stylesheet, queued behind the blocks. The 1 s delay only decides when that contention starts. Waiting for the server to go idle moves the whole of it after the page. Measured on the laptop (M2 Max, load average 3 to 7 from other sessions), warm restarts of Super Productivity through the bench's Chrome harness, one warm-up and 5 measured, medians: first contentful paint 6.72 s before and 6.00 s after, the page rendered at 7.46 s before and 6.58 s after. The 0.72 s gained matches the profile's 671 ms. On the generated 5,000-component app, measured on 18 October 2026 with `bench/run.mjs --apps standalone-5000-s1 --metrics dev-cold,dev-warm --max-load 4`, the plugin at `c335ee1^` and at `c335ee1` built as two sibling packages and run as two tools in the same rounds, one warm-up and 5 measured each, every sample at a 1-minute load average between 3.7 and 4.0 (`bench/results/2026-10-18-first-check-idle-ab.json`): cold start to first paint 1.84 s before and 1.70 s after, with every sample of the old plugin (1.82 to 1.85 s) slower than every sample of the new (1.70 to 1.74 s); a restart 635 ms before and 642 ms after, inside the 15 ms spread of either. A cold start takes the page past the old 1 s delay, so the check used to overlap its last 0.8 s, and the 140 ms it took match the 150 ms a cold start saved with `typeCheck: false` on 16 October (`bench/results/2026-10-16-typecheck-cost.json`). A restart paints at about 640 ms, before the old delay ever fired, so there was nothing for it to gain. The plugin at main's `3de71a5`, as a third tool in the same run: 1.72 s and 638 ms. Other options: generating the blocks in a worker thread would keep the first error report where it was, at the cost of a second analyzer's memory and a second tsconfig read, and generating each block as its file is compiled would still run on the thread during the page. Idle is a request count rather than only the plugin's own transforms because a single long transform, like a 4 s Sass compile that is mostly waiting on the Sass process, has no plugin transform in flight and would look idle.

**Cost.** The first error report comes later: on Super Productivity, 8.9 s after the start instead of 7.1 s, because the check used to start at 1 s and run `tsgo` alongside the page. The idle wait is 500 ms of pure delay on a small app where the page loads in under a second. An app that keeps the dev server busy without a pause, such as one polling a file the server serves every few hundred milliseconds, waits the full 60 s for its first check; its edits are checked as before. The type-error time after an edit was measured on the generated 1,000-component app with `bench/run.mjs --metrics typecheck` before and after, 2 warm-ups and 10 measured edits each, on the same laptop the same evening: the error reached the terminal in a median of 660 ms before and 650 ms after, and the fix cleared it in 612 ms before and 659 ms after, with every sample between 554 and 691 ms. The Performance page's 639 ms for this app was measured earlier in the day on a quieter machine; the check after an edit doesn't go through the idle wait, so no change was expected.

**Revisit when** ngp can generate blocks off the main thread, or when the first page's compile stops being thread-bound. Then the check can start at once again.

## 54. Pre-bundle the server's Angular libraries once, without source maps

*17 October 2026. Amends 18.*

**Decision.** In the dev server with `ssr`, the `ssr` environment pre-bundles its dependencies the way the client does: `optimizeDeps` with discovery on, scanning the server entry, with the linker as a Rolldown plugin. Only the libraries `resolve.noExternal` names go into the bundle; a Rolldown plugin marks every other bare import from inside them external, so Node loads one copy of rxjs for the bundle and for the app, as it did before. The server's compile-time globals (`ngServerMode`, `ngJitMode`, `ngHmrMode`, `ngI18nClosureMode`) are baked into the bundle, and the bundle's source maps are deleted once Rolldown has written them. With `i18n`, the prelude's imports go into the server bundle's `include` too. The cache is `node_modules/.vite/deps_ssr`, and Vite's own rules decide when it's rebuilt: the lockfile, the resolve options or the plugin list changed, or `--force`. Builds and Vitest are untouched: both still rely on `noExternal` and the transform-time linker.

**Why.** The Performance page measures the dev server without SSR, and the playground with `ssr: true`, which is what `pnpm dev` runs, took almost three times as long to show its first page. A CPU profile of a warm restart on 17 October found that the time was Vite's `ssr` environment loading Angular's packages from `fesm2022` on every start: the Babel linker about 385 ms, Vite's module-runner transform and its source-map combining about 320 ms, import analysis about 120 ms. The client never pays that twice, because its pre-bundled dependencies sit in `node_modules/.vite/deps`. Vite turns the optimizer off for server environments by default, since Node can load `node_modules` itself, but Angular libraries can't be left to Node ([decisions 18 and 20](#18-bundle-angular-in-server-environments)), so they went through the whole pipeline on every start with nothing cached.

Measured on the playground, warm restarts, median of 6, first `GET /` with `accept: text/html` after the server listens, M2 Max, Node 26.12, Vite 8.3.4, before decision 53 moved the first type-check off the first page, so the check ran alongside the page in every row (`measure.mjs` in the session's scratchpad, not in the repo):

| | listening | first page | start to page |
|---|---|---|---|
| before | 234 ms | 1,307 ms | 1,541 ms |
| with the `deps_ssr` cache | 243 ms | 952 ms | 1,198 ms |
| plus baked globals and no maps | 240 ms | 740 ms | 977 ms |

The cache alone removed the linker. The next 210 ms were Vite reading each chunk's hidden source map (1.6 MB for core), parsing it and combining it with the module-runner transform's map, plus `vite:define` running oxc over every chunk to replace the globals. Baking the globals leaves `vite:define` nothing to match, and without a `.map` file next to the chunk Vite has nothing to combine. What's left of the 740 ms, from the profile after the change: Vite's module-runner transform of the 1.5 MB pre-bundle (130 ms, 100 of it parsing), Node linking the modules it loads itself, ngp compiling the page's own modules (about 75 ms) and evaluating them (about 65 ms). The first start after an install or a config change pre-bundles the server's libraries, about 0.35 s on the playground, and `DEBUG=vite:deps` shows it.

A disk cache of the linker's output, keyed by file content and Angular version, was the alternative. It would have removed the linker's 385 ms in both environments and under Vitest, but left Vite's transform and source-map work in place, and added a cache the plugin would own, invalidate and document. Vite already has one.

**Cost.** A server stack trace through Angular's code points into `node_modules/.vite/deps_ssr/core-<hash>.js`, readable and unminified, rather than into `fesm2022/core.mjs`. The app's own modules keep their maps. A library first imported while the server runs is bundled then, and Vite reloads the server program, about a second on the playground; the client does the same. The Rolldown plugin that externalizes decides like Vite's `shouldExternalize`, by whether a bare import resolves into `node_modules`, but it's a copy of that rule, not a call to it. A server environment other than `ssr` gets `noExternal` and no pre-bundling, as before.

**Revisit when** Vite lets a server environment share the client's optimizer rules, or offers a way to turn off the pre-bundle's source maps instead of deleting them, or when Angular's oxc-based linker becomes usable and the linker stops being worth caching.

## 55. Compile apps, not libraries

*17 October 2026. Superseded by 135.*

**Decision.** The plugin builds and serves applications. It doesn't write a library: no `.d.ts` emit, no partially compiled `ɵɵngDeclare` output, no Angular Package Format bundle. A library inside a workspace compiles as part of the app that imports it, from source, through the same per-file transform, with the app's tsconfig. A library that has to be published, or consumed as a built package, keeps ng-packagr through `ng build` or `nx build`. The site's Nx page and status page say so.

**Why.** A library build is a different program: ngc in partial compilation mode, declaration emit, and a bundler that lays out the package format. ng-packagr does all of it against the same Angular version the plugin pins (`ng-packagr@22.3.0-next.2` is on npm), so there's nothing to gain from a second implementation. ngp, as the plugin uses it, is an app compiler in optimize mode; it offers no partial mode, and writing declarations is TypeScript's whole-program job, which the plugin only runs for type-checking. The main reason Nx users build libraries they never publish is incremental builds, so the app doesn't recompile them. The plugin compiles a file when it's asked for, so that reason goes away once the alias points at the source: checked on Ghostfolio, where both libraries compile with the client.

**Cost.** A workspace that publishes libraries runs two toolchains, and ng-packagr with the pinned prerelease hasn't been tried in this repo. Consuming a built library from `dist/` is untested, though the linker runs on any module with partially compiled declarations. Nothing measures an app that imports fifty libraries from source.

**Revisit when** ngp grows a partial compilation mode, or when Angular publishes ngp and ng-packagr builds on it.

## 56. tsrs as an opt-in type-checker, tsgo as the default

*17 October 2026*

**Decision.** `typeChecker: 'tsrs'` runs the plugin's type check with tsrs, Oxc's Rust port of the TypeScript 7 compiler, instead of `tsgo`. The plugin spawns it the way it spawns `tsgo`, on the same generated tsconfig with the same flags, and parses the same output; only the binary and the name of the incremental build-info file change. tsrs is an optional peer dependency the app installs, resolved from the app's root, and pinned in the plugin's devDependencies (0.16.0-ts7.1.0-dev.20260929) so the tests run it. `tsgo` stays the default. The bench has an `ngp-tsrs` variant.

**Why.** tsrs accepts the plugin's tsconfig unchanged, with `extends`, `rootDirs`, `incremental` and `files`, and prints tsc's `file(line,col): error TSxxxx: message` lines, so the block-to-template mapping doesn't change and the whole option is a resolver and a file name. It's faster where the check is the cost: on the bench's 5,000-component app a planted template error reached the terminal in 1.12 s with tsrs against 1.56 s with `tsgo`, medians of 10 in one run on 17 October 2026 (`bench/results/2026-10-17-typecheck-tsrs.json`); on the 21-component playground the two were within 20 ms, because the 300 ms debounce and the watcher are most of the half second there. Opt-in rather than the default because tsrs is pre-1.0 with issues disabled upstream, tracks TypeScript 7.1's development branch where `tsgo` is pinned at 7.0.2 (so a diagnostic can differ, and the tests pin only four), ships no Intel-Mac package, and is another 24 MB binary; if the plugin installed it, every app would pay for it. Resolving it from the app, not the plugin, lets the app move its version as tsrs moves, which it does weekly.

**Cost.** Two checkers to keep working, and a second compiler whose diagnostics can differ from ngc's. The end-to-end test runs against both and skips tsrs where its binary isn't installed, so a CI runner without it proves nothing about it. Each checker's build info is a separate cache, so switching checkers starts cold.

**Revisit when** tsrs reaches 1.0 or tracks the same TypeScript release as `tsgo`, when it ships an Intel-Mac package, or when the gap on large apps is enough that the default should move.

## 57. The repo is named after the plugin

*19 October 2026*

**Decision.** The repo moves from `push-based/vite-angular` to `push-based/vite-plugin-ngp`, and the docs site from https://push-based.github.io/vite-angular/ to https://push-based.github.io/vite-plugin-ngp/. The root `package.json` is `vite-plugin-ngp-workspace` and the bench's is `vite-plugin-ngp-bench`, because a pnpm workspace can't have two packages with the plugin's name. Getting started clones into `vite-plugin-ngp/`, so the paths in its examples changed to `../vite-plugin-ngp/...`. Earlier entries here, the changelog's history and the result files in `bench/results/` keep the old name where they record what was true then. Supersedes the name in [decision 10](decisions.md).

**Why.** The package, the docs, the search results and every config snippet already say vite-plugin-ngp. "vite-angular" read as a general Vite-for-Angular project, which it isn't: it's one plugin, built on ngp.

**Cost.** GitHub redirects the old repo's web, clone and API URLs, but not GitHub Pages: every link to the old docs URL now 404s, including ones outside this repo. A clone made before the rename keeps working through the redirect until someone creates a new repo named `vite-angular` in the org. Local checkouts keep their folder name until their owners rename them.

**Revisit when** a new repo named `push-based/vite-angular` is wanted, since it would break the redirect.

## 58. The bench repo is public too

*19 October 2026*

**Decision.** `push-based/ng-hybrid-preprocessor-bench` is public. Links into it from the docs site, the README and `bench/README.md` drop their "private" label, and the rule to keep them few is gone. Supersedes the bench half of [decision 47](decisions.md).

**Why.** The Performance and Benchmarks pages lean on it: the generated apps come from its generator, and the Comparison page cites its Analog audit. A reader who couldn't open those links had to take the claims on trust.

**Cost.** Its docs, spikes and results are published as they are, written when they weren't meant for outside readers. Earlier entries here and the changelog's history still call it private where they record what was true then.

## 59. Publish to npm the PushBased way: Nx release, conventional commits, trusted publishing

*20 October 2026*

**Decision.** Release `vite-plugin-ngp` with the setup PushBased uses across its repos, copied from push-based/zod2nx-schema: `nx release` with conventional commits, a hand-started Release workflow that tags and creates the GitHub release as the PushBased Bot app, and a Publish workflow that publishes to npm through a trusted publisher (OIDC) in the `release` environment. Nx is added for releasing only: builds and tests still run through pnpm scripts. Commit messages are checked by commitlint, locally by a husky commit-msg hook and on pull request titles in CI. The workflows use pnpm, not npm. pnpm 10 packs the package and hands the tarball to `npm publish`, so npm still does the OIDC exchange. [docs/releasing.md](releasing.md) has the steps.

**Why.** It's the org's convention, so anyone at PushBased who has released another package can release this one, and the npm and GitHub settings match what they've set up before. Trusted publishing means no npm token is stored anywhere, and every version gets provenance.

**Cost.** Nx and commitlint add about 360 packages to the root `devDependencies`, used only to release and to check commit messages. Every commit message now follows a format, which the history before this entry doesn't. The package still doesn't contain ngp, so installing it from npm doesn't save users the `pnpm toolchain` build.

**Revisit when** ngp is published, or the plugin ships an ngp build itself, since either changes what goes in the package.

## 60. ngp ships inside the plugin's package, with a native engine for four platforms

*20 October 2026*

**Decision.** The `vite-plugin-ngp` package carries ngp in `ngp/`: the TypeScript backend, the wasm engine, and native engines for `darwin-arm64`, `darwin-x64`, `linux-x64` and `linux-arm64`, in `engines/native/<platform>-<arch>/`. The Publish workflow builds each native engine on its own runner (macOS 15 on arm64 and Intel, Ubuntu 22.04 on x64 and arm64), loads each one there, and assembles the bundle with `toolchain/bundle.mjs`. When neither `toolchain` nor `NGP_TOOLCHAIN` is set, the plugin loads the bundled build. The engine default stays `native`, with no fallback to wasm, as [decision 6](decisions.md) set it: on a platform without a bundled engine, musl Linux included, the plugin stops and says to set `engine: 'wasm'`. `toolchain/out` keeps its layout, with the host's engine directly in `engines/native/`, and the plugin still loads that. Supersedes the "package doesn't contain ngp" part of [decision 59](decisions.md).

**Why.** Without ngp in the package, installing from npm saved users nothing: they still cloned the repo and ran a Rust build. One package, not a main package plus one per platform as esbuild does, keeps one trusted publisher and one first publish by hand on npm, and one version to keep in step.

**Cost.** Every install downloads all four engines. One engine packed to 3.4 MB, so four should come to about 10 MB, against about 5 MB for a per-platform split. Each release runs four Rust builds, and every plugin release ships ngp again even when `ANGULAR_SHA` hasn't moved. The Linux engines need glibc 2.35 or newer. The first version can't be published from a laptop, which only has its own engine, so it's published by hand from the tarball CI builds.

**Revisit when** Angular publishes ngp, or when the package size becomes a complaint: then split the native engines into per-platform packages under `optionalDependencies`.

## 61. The npm package is @push-based/vite-plugin-ngp

*21 October 2026*

**Decision.** Publish the plugin as `@push-based/vite-plugin-ngp`, not as the unscoped `vite-plugin-ngp`. The repo, the folder `packages/vite-plugin-ngp`, the Vite plugin's `name` and the Nx project name (set by the `nx` field in the package's `package.json`, so commit scopes and `nx.json` don't change) keep the short name. The package's `publishConfig` sets `access: public`, since npm publishes a scoped package as private otherwise. Supersedes the package name in [decision 57](decisions.md).

**Why.** On npm only a scoped package belongs to an org. Unscoped, it would belong to whoever published it first, and the org could only be added as further owners one user at a time. `@push-based/zod2nx-schema` and `@push-based/angular-toolkit-mcp` are scoped the same way, and [decision 59](decisions.md) follows the org's conventions. The ngp build inside the package ([decision 60](decisions.md)) is unaffected.

**Cost.** Vite plugins are usually unscoped `vite-plugin-*` packages, and that's where people search. Every import in the docs, the playground, the site and the bench changed, and anyone who installed from a clone changes one import. `v0.1.0` was tagged under the old name before the rename and never published; its GitHub release was deleted and the tag kept, so the first version on npm is `0.2.0`.

## 62. Building ngp is a contributor doc, not a page on the site

*21 October 2026*

**Decision.** The site's Building ngp page and the clone-and-build steps in Getting started and the README are gone. The site documents installing from npm only. Building ngp in a clone, the build inside the package and what to do when a build fails are in [docs/building.md](building.md), which the README links for anyone running the playground or working on the plugin.

**Why.** Since 0.2.0 the npm package carries ngp ([decision 60](decisions.md#60-ngp-ships-inside-the-plugins-package-with-a-native-engine-for-four-platforms)), so no user of the plugin needs Rust, a C compiler or `pnpm toolchain`. A page about it in the site's sidebar made the setup look harder than it is.

**Cost.** Someone who wants an ngp build from another Angular commit, the one reason left to set `toolchain`, finds how to make one only from the repo. The Benchmarks page still starts from `pnpm toolchain`, because reproducing the bench means running the repo.

## 63. Specs run in Node on the server platform, not on jsdom

*6 November 2026*

**Decision.** The documented Vitest setup, and the playground's, is `environment: 'node'` with `@angular/platform-server/init` imported first and TestBed started on `ServerTestingModule` and `platformServerTesting()`. The DOM is Domino, the one `@angular/platform-server` renders with. jsdom stays documented as the alternative for an app that never renders on the server. Replaces the jsdom setup in [decision 28](#28-the-app-writes-the-testbed-setup-file); the app still writes the setup file.

**Why.** A server-rendered app runs every component on Domino first, and a spec on jsdom never does: a component that reads `window` in its constructor passes its spec and fails the first server render. On the server platform the spec fails with the server's error. Nothing in the plugin had to change: Vitest runs `node` specs in a server environment, so `configEnvironment` already defines `ngServerMode` as `true` there, as for `main.server.ts`, and `test.server.deps.inline` already links `@angular/platform-server`. It's also faster: Vitest builds a jsdom window per spec file, and dropping it took the playground's warm run from 1.1–1.3 s to 0.58–0.61 s on an M2 Max.

**Cost.** `ServerTestingModule` imports `@angular/platform-browser-dynamic/testing`, which `@angular/platform-server` doesn't declare, so an app without it installs one more package, and a deprecated one: npm says to use `@angular/platform-browser` instead, while Angular's own `ServerTestingModule` still imports it. Domino is a smaller DOM: `querySelectorAll` with a plain tag selector returns a non-iterable collection, `new MouseEvent(type)` loses its type, and there's no layout. Two of the playground's eleven tests hit the first two and were changed to `Array.from` and `new Event`. Both forms also work on jsdom. The [testing page](../site/content/testing.md) lists the gaps.

**Revisit when** Vitest's browser mode is tried, which would test the browser half for real, or when Angular's platform-server replaces Domino.

## 64. The playground runs its specs three ways: server platform, jsdom and browser mode

*6 November 2026*

**Decision.** `playground/vitest.config.ts` defines three Vitest projects over the same spec files: `server` (Node, `platformServerTesting`, [decision 63](#63-specs-run-in-node-on-the-server-platform-not-on-jsdom)), `jsdom` (`platformBrowserTesting`) and `browser` (Vitest browser mode on headless Chromium through `@vitest/browser-playwright`). Each has its own setup file in `src/testing/`. `pnpm test` runs all three, and CI installs Chromium with `npx playwright install --with-deps chromium` first. The plugin's filtered-run test passes `--project server`. The testing page documents each setup and compares them.

**Why.** Users will arrive with specs written for one of the three, and the plugin should work for all of them without a mode of its own. It does: browser mode needed no plugin change either. Vite serves the specs to Chromium through the client environment, where `ngServerMode` is `false` and the dependency optimizer pre-bundles and links Angular's libraries as in the dev server. Running all three in CI is what makes "supported" mean something: a plugin change that breaks one of them fails the build. Warm, the playground's 11 tests take 0.42 s on the server platform, 0.78 s on jsdom and 0.85 s in Chromium on an M2 Max.

**Cost.** The playground installs jsdom, Playwright and the provider, and CI downloads Chromium on every run, about 100 MB. Two specs had to avoid Domino's gaps to pass on all three. Only Chromium is run; Firefox and WebKit go untested.

**Revisit when** the three setups diverge in what the plugin has to do, which would be the time for a plugin option, or when CI time for the browser download becomes a complaint.

## 65. Link with a port of the CLI's oxc linker

*9 November 2026. Replaces 12.*

**Decision.** The plugin links `node_modules` with Angular's `FileLinker`, from the public `@angular/compiler-cli/linker` entry point, driven by an oxc `AstHost` and a string-emitting `AstFactory` in [linker-oxc.ts](../packages/vite-plugin-ngp/src/linker-oxc.ts). Both are ports of the pair the CLI keeps in `@angular/build`'s private tree (`src/tools/angular/linker/`, MIT), about 560 lines in all. [linker.ts](../packages/vite-plugin-ngp/src/linker.ts) parses a module once with Vite's `parseSync`, walks its call expressions, hands each `ɵɵngDeclare` call to the linker and splices the string it gets back into the source with magic-string. The declaration scope is the CLI's inline one: a declaration's constants stay in a pure IIFE around its definition rather than moving to module scope. `@babel/core` left the package's dependencies. The plugin's wiring didn't change: the same `link` runs in dependency pre-bundling, in builds, in server bundles and under Vitest.

**Why.** Babel was the slow part of linking, and linking is most of the cold start ([performance](../site/content/performance.md)). The linker core is parser-agnostic, so the cost of dropping Babel was only the host and factory. Measured in one Node process on 9 November 2026, over the 21 partially compiled fesm2022 modules of the Angular packages installed in this repo (626 kB): Babel took about 225 ms warm per pass and 298 ms for the first module; the oxc path about 75 ms and 36 ms. The output is the same size, and the playground's production bundle came out byte for byte identical after minification. Importing the CLI's own copy was the alternative, and it's worse on every axis: `@angular/build`'s exports map doesn't expose the file, so it would be reached by absolute path; the package pulls in rolldown, esbuild and still `@babel/core`; and it carries no semver guarantee. The port depends only on the public linker API.

**Cost.** Two files to keep in step with the CLI's if the `AstHost` or `AstFactory` interfaces change; the optimizer already carries the same kind of port ([decision 24](#24-port-the-clis-build-optimizer-in-builds-only)). Source maps for linked modules come from magic-string's ranges rather than the linker's own mapping, so a position inside a linked definition maps to the start of the declaration call, as it did with `sourceMapping: false` before. The bench hasn't been rerun, so the cold-start figures on the site still describe the Babel linker and say so.

## 66. Reuse compiled output between builds and test runs

*9 November 2026*

**Decision.** `vite build` and Vitest keep the output of the plugin's three transforms, ngp's code generation, the linker and the build optimizer, under `<cacheDir>/vite-plugin-ngp/cache`, one JSON file per entry, and reuse an entry whose key matches. The key is a SHA-256 over the plugin's own code, Angular's versions, the ngp build and its options, the module's path and code, the content of its external templates and stylesheets, and the analyzer's metadata for the file with its run-specific ids and spans removed. The analyzer still runs for every module, to produce that metadata; only the TypeScript code generation, the linker and the optimizer are skipped. A `cache` option, on by default, turns it off. The dev server never uses it ([issue #21](https://github.com/push-based/vite-plugin-ngp/issues/21)).

**Why.** Transforming modules is most of a production build: 14.6 of 16.6 s at 5,000 components without type-checking, the optimizer 3.6 s of that and ngp's code generation most of the rest ([Performance](../site/content/performance.md)). Nothing in ngp persists between runs, so every build paid it in full, and in an Nx workspace every app build paid it for every library file, where `nx build lib` would have hit Nx's cache. The alternative was a library builder, ngp in a partial-compilation mode it doesn't have plus a declaration transform, to give Nx something to cache per project. The per-file cache gives finer invalidation, needs no patch to ngp, works for the app's own code too, and keeps [decision 55](#55-compile-apps-not-libraries). The dev server stays out because it gains little: a restart already paints in 0.57 s at 5,000 components, and most of a cold start is Vite's own pre-bundling, which Vite caches. Vitest's own module cache can't do this job, because its key is a module's own content and it can't ask the analyzer anything; the plugin's cache sits beside it, with app modules still kept out of Vitest's ([decision 34](#34-vitest-with-testbed-inline-angular-libraries-and-keep-app-modules-out-of-the-module-cache)).

**Cost.** The key is the whole risk: a hit with a missing input serves a wrong module and nothing reports it. Hashing the analyzer's whole result rather than a chosen list is the defence, and a test edits each known input in turn and checks for a miss. Each build reads one small file per module and writes one per miss. The cache grows with every distinct version of every module and nothing prunes it: 50 MB after one build of the 1,000-component app and 219 MB for 5,000, mostly source maps; deleting the directory is the remedy. Measured on 9 November 2026 on a loaded M4 Max, medians of 3 in one session: the 1,000-component app built in 6.1 s cold and 2.4 s warm without type-checking, the 5,000-component one in 48 s and 16 s, and 82 s against 55 s type-checked, since the whole-program check doesn't shrink; the playground in 3.7 s and 2.1 s. Under Vitest the cache is written and read, but the playground's 11 specs vary too much between runs on this machine (5 to 17 s, mostly jsdom setup) to put a number on it. Compiled modules name their stylesheets by absolute path, so the root is part of every key, and a workspace moved to another path, or a CI cache restored to one, misses once. The dev server's cold start is unchanged.

**Revisit when** ngp persists its own analysis, which would let a hit skip the analyzer too; when a stale hit is reported, which would mean an input the metadata doesn't carry; or when the cache needs pruning on a real CI.

## 67. Scaffold new apps with @push-based/create-ngp, a plain Vite project that Vite+ converts

*16 November 2026*

**Decision.** `packages/create-ngp` publishes `@push-based/create-ngp`, which `npm create @push-based/ngp` and `vp create @push-based/ngp` both run. It copies one of two templates, `app` or `app-ssr` (`app` plus a server entry, hydration and `server.mjs`), sets the package name, the page title and the plugin's version, and does nothing else: no install, no `git init`. The output is a plain Vite project; under Vite+, the rewrite vp makes after any template exits turns it into a Vite+ one. The template declares `vite` so that rewrite aliases it to `@voidzero-dev/vite-plus-core`. The plugin version written is the scaffolder's own, and the package is in the plugin's fixed Nx release group, so a scaffolder at `x.y.z` always pins the plugin at `x.y.z`. Every other version is written in the templates' `package.json` files, and a test, also the package's `prepack`, checks them against `ANGULAR_NPM_VERSION` and the playground. Each template carries a `pnpm-workspace.yaml` that denies esbuild's install script. `create-angular-app`, a name PushBased holds on npm, stays unused unless the Angular team agrees to it ([issue #23](https://github.com/push-based/vite-plugin-ngp/issues/23)).

**Why.** Both `npm create` and `vp create` expand `@push-based/ngp` to `@push-based/create-ngp`, so one scoped package, like the plugin's name ([decision 61](#61-the-npm-package-is-push-basedvite-plugin-ngp)), serves both with no change to Vite+. A template can't tell it runs under vp: vp sets no variable and passes on none of its own flags. So writing a plain Vite project and letting vp convert it is the only output that's right in both places, and npm users get exactly what Getting started describes. vp installs, formats and runs `git init` after the template; a template that did the same would do it twice, as create-analog's `git init` does. Pinning the plugin through the scaffolder's own version needs no generated file and no step in the release: Nx bumps both `package.json` files together. Versions read from a file in the templates are what a reader sees in the repo, and the check fails CI the day `versions.env` moves without them. The `pnpm-workspace.yaml` is there because pnpm 11 and later stop an install over a build script nobody approved or denied, esbuild's comes with the plugin, and Vite+ 1.6.0 installs with pnpm 12: without it `vp create` would fail at the install. esbuild works without that script.

**Cost.** Under vp, the user's `vite.config.ts` is rewritten after the fact into a config nobody wrote by hand, and the format pass turns the templates' single quotes into Oxfmt's double quotes unless they set `fmt.singleQuote`. npm, yarn and bun users get a `pnpm-workspace.yaml` they don't need. A plugin release that breaks a template shows up in `create-ngp`'s integration test, which installs Angular from npm twice, or four times when `vp` is on `PATH`, and took 47 seconds in all, with `vp`, on an M4 Max on 16 November 2026, with a warm pnpm store. `vp create` itself is only checked after a release, from npm, because it can't run a template that isn't published.

**Revisit when** Vite+ gives templates a way to know they run under vp, or forwards its target directory to npm templates ([issue #19](https://github.com/push-based/vite-plugin-ngp/issues/19)); or when a user asks for an option the two templates don't cover.

## 68. The templates test on the server platform

*16 November 2026*

**Decision.** Both templates run their spec in Node on Domino, with the setup the Testing page documents first: `environment: 'node'`, `@angular/platform-server/init` imported first, TestBed on `ServerTestingModule` and `platformServerTesting()`. jsdom and browser mode stay on the Testing page, not offered as template options.

**Why.** It's the documented default ([decision 63](#63-specs-run-in-node-on-the-server-platform-not-on-jsdom)), and a template that disagreed with the docs would teach the other setup. A green run means the component also renders on the server, which `app-ssr` needs and `app` gets for free.

**Cost.** Two more dev dependencies in `app`, `@angular/platform-server` and `@angular/platform-browser-dynamic`, the second deprecated on npm though `ServerTestingModule` still imports it. Domino's smaller DOM: a spec written for jsdom can trip over [its gaps](../site/content/testing.md).

**Revisit when** Angular's platform-server moves off Domino, or Vitest's browser mode gets cheap enough to be the default.

## 69. Run under Vite+ as a plain Vite plugin: keep the `vite` imports and the `^8.3.0` peer

*17 November 2026*

**Decision.** The plugin keeps importing from `vite` and keeps `peerDependencies.vite: ^8.3.0`. Under Vite+, the project declares `vite`, which `vp migrate` and `vp create` then alias to `@voidzero-dev/vite-plus-core`, Vite+'s build of Vite. The docs say so, and the templates declare it ([decision 67](#67-scaffold-new-apps-with-push-basedcreate-ngp-a-plain-vite-project-that-vite-converts)). CI installs Vite+ 1.6.0 and runs both templates through `vp migrate`, `vp check`, `vp build`, `vp test` and `vp dev`; a weekly workflow does it with the latest Vite+ through `vp create` from npm.

**Why.** The alias is enough: with it, the plugin runs unchanged under `vp dev`, `vp build`, `vp test` and `vp check`, server rendering and per-locale builds included, checked on 16 and 17 November 2026. The alternatives cost more for less. Widening the peer to admit `@voidzero-dev/vite-plus-core` names a package by its alias, which npm and pnpm compare against the alias's own version, 1.6.0. Resolving `vite` at runtime from `vite-plus` doesn't work: `vite-plus` re-exports `defineConfig` and a few helpers, not `createFilter`, `parseSync` or `createBuilder`. In practice the peer costs nothing either: pnpm's migration adds `peerDependencyRules` for `vite`, and npm's `overrides` entry installs without a peer warning. The CI job runs the templates rather than the playground, which keeps plain Vite so the repo's own tooling stays as it is; running `vp` over an unmigrated project wouldn't test the alias, and `vp migrate` on the playground would change the repo.

**Cost.** A Vite+ project that drops `vite` from `package.json` can't load the plugin, and only the docs say why. The CI job adds two installs of Angular to every run. The playground's three Vitest setups aren't run under Vite+, only the server-platform one the templates use.

**Revisit when** Vite+ documents a stable way for a plugin to reach Vite's API, or its alias starts reporting a Vite version.

## 70. Parse with the TypeScript @angular/compiler-cli uses, not the one `typescript` resolves to

*17 November 2026. The peer warning its Cost names is gone with 86, which drops the alias.*

**Decision.** The plugin's own TypeScript parsing, for HMR candidates and for mapping type-check errors to templates, loads `typescript` through `@angular/compiler-cli`'s location ([typescript.ts](../packages/vite-plugin-ngp/src/typescript.ts)) instead of `import ts from 'typescript'`.

**Why.** The plugin depends on TypeScript 7 for its type-check CLI, as the alias `typescript7: npm:typescript@7.0.2` ([decision 29](#29-type-check-with-tsgo-over-the-apps-sources-and-ngps-type-check-blocks-in-a-child-process)), and peer-depends on TypeScript 6. pnpm 11 and later link the alias's package under its real name, `typescript`, inside the plugin, and resolve the peer to it, even though 7.0.2 is outside `>=6.0 <6.1`; neither an override nor a package extension in the app changes that. TypeScript 7's main export has no parser API, so `ts.ScriptTarget.Latest` threw, and every template error crashed `vite build` instead of being reported. Vite+ 1.6.0 installs with pnpm 12, so every `vp create` app hit it. compiler-cli has no TypeScript of its own, so its `typescript` is the app's, with npm, yarn and every pnpm, and it's the copy Angular's compiler parses with anyway.

**Cost.** One indirection to know about: a new `import 'typescript'` in the plugin would bring the bug back, and only the test that checks the plugin's TypeScript is compiler-cli's, plus the template-error check in create-ngp's Vite+ test, would catch it. pnpm 11 and later still print an unmet `typescript` peer warning for the plugin, which is now harmless.

**Revisit when** TypeScript 7 publishes its CLI under a name of its own, so the alias can go.

## 71. Put test-only behaviour behind a `test` option, one switch per risk

*25 November 2026*

**Decision.** Behaviour that only specs written for JIT TestBed need goes behind a `test` option, `test: {jitCompat: true}` and later switches beside it, never behind the `VITEST` variable alone. Each switch is off by default, applies under Vitest only and is ignored in the dev server and in builds, so it can sit in a Vite config both share. Each switch that changes compiled or linked output goes into the cache keys. The switches split by risk rather than sit behind one flag: `jitCompat` covers what only restores what JIT TestBed had (NgModule scopes for overrides, and synchronous class metadata for `@defer` dependencies); dropping the scope errors that TestBed resolves at runtime gets its own switch, because those are real errors in a standalone project, and an unknown element at runtime is only logged; extended diagnostics as warnings gets its own too, because a strict project may want them to fail specs ([issue #27](https://github.com/push-based/vite-plugin-ngp/issues/27)).

**Why.** A monorepo moving 1,035 projects from Karma or Jest needed four patches on ngp and the plugin to run its specs, each gated on `process.env.VITEST`. That's the wrong switch for a library: every Vitest user would get JIT-linked libraries and silenced scope errors whether they wanted them or not. One switch for all four would have been simpler to set, but it would force a project that wants overrides to also hide unknown-element errors.

**Cost.** One more option, with switches to document one by one. A spec run with `jitCompat` links libraries differently from the build, so a bug that only shows in AOT-linked code can pass a spec. Turning a switch on costs one cache rebuild for what it changes.

**Revisit when** ngp grows a test mode of its own that covers these, or when Angular's own Vitest runner settles on a set of JIT-compatibility switches to match.

## 72. Accept a range of Angular in the package, and keep the repo's own versions exact

*25 November 2026*

**Decision.** The plugin's Angular peers are `>=22.3.0-rc.0 <22.4.0`, not the one release ngp is built from. The repo's own `@angular/*` versions, create-ngp's templates and `toolchain/versions.env` stay exact ([decision 8](#8-pin-angular-to-one-exact-prerelease)). The site's Compatibility page gives the range for each plugin version, and `pnpm docs:check` fails when the page and the plugin's `package.json` disagree. CI's last steps move the workspace to the newest release in the range ([use-angular.mjs](../packages/vite-plugin-ngp/scripts/use-angular.mjs)) and run the plugin's tests, the playground's specs and its build again, without rebuilding the plugin or ngp.

**Why.** Angular `22.3.0` shipped, and the exact peer turned it away: an app on the stable release got a peer conflict, and libraries whose peer is `^22.0.0` reject the prerelease the docs asked for. The reason for the exact peer was gone too (the update on decision 8). So the range was measured, on 25 November 2026, with the plugin built once and the ngp build from `9f2e1aa` loading `@angular/compiler` from the release under test:

| Angular | Plugin tests | Playground specs | Playground build |
|---|---|---|---|
| `22.3.0-next.4` | 85 of 145 pass | fail | fails |
| `22.3.0-rc.0` | 145 of 145 | 33 of 33 | builds |
| `22.3.0` | 145 of 145 in 22 of 25 runs | 33 of 33 | builds |

On `22.2.7` and on `22.3.0-next.0` to `next.4`, ngp doesn't load: `@angular/compiler` there has no `PotentialTopLevelReadsVisitor` export (`IndexerVisitor` on `next.0`). That makes `22.3.0-rc.0` the floor. The ceiling is a judgment: `22.3.0` was the newest release, patches of 22.3 are fixes only, and the two moves inside the 22.3 prereleases each broke something, so 22.4 stays out until it's run.

**Cost.** A 22.3 patch nobody has run installs without a warning. `@angular/compiler` isn't a public API, so a patch can change a name ngp imports, and CI finds that on its next run, not before. The CI steps add a second install of Angular and a second run of the tests to every run. The range is measured on the playground, not on the real apps in `bench/`. One test is open: `middleware-mode.test.mjs` got a 404 for its page in 3 of 25 runs of the plugin's tests on `22.3.0`, and in none of 11 on `22.3.0-rc.0`. It passed 12 times of 12 on its own on `22.3.0`, and the cause isn't found, so the new CI steps can fail on it. And the measurement is easy to get wrong: ngp loads `@angular/compiler` from wherever its own files sit, so with `NGP_TOOLCHAIN` pointing at a build in another checkout, every Angular release "passes", because ngp never sees it. The first run here made that mistake. The build under test has to sit inside the workspace, as `toolchain/out` does in CI and as the bundled build does in an app's `node_modules`.

**Revisit when** Angular 22.4 has a prerelease: the ceiling moves only with a run, and probably an ngp build from that commit. Also when Angular publishes ngp, which would bring its own peer range, and when the ngp build moves to the `22.3.0` commit, so the templates can scaffold on the stable release.

**Update, 2 December 2026.** The ngp build moved to `22.3.2` ([decision 81](#81-pin-the-latest-stable-angular-patch-and-give-angularssr-its-own-version)), and the range was measured again with it, the same way:

| Angular | Plugin tests | Playground specs | Playground build |
|---|---|---|---|
| `22.2.7` | 95 of 177 pass | fail | fails |
| `22.3.0-rc.0` | 177 of 177 | 33 of 33 | builds |
| `22.3.0` | 177 of 177 | 33 of 33 | builds |
| `22.3.2` | 177 of 177 in 26 of 26 runs | 33 of 33 | builds |

The range stays `>=22.3.0-rc.0 <22.4.0`. The new build imports one more name from `@angular/compiler` than the old one, `TmplAstBoundDeferredTrigger`, which `22.3.0-rc.0` already exports, and `22.2.7` fails on the same missing `PotentialTopLevelReadsVisitor`. So the move breaks nobody's install. Ghostfolio and Super Productivity, set up as `bench/real` sets them up and moved to `22.3.2`, each built once with no type errors. The run was on one laptop, an Apple M4 Max on macOS.

Two things above no longer hold. "Patches of 22.3 are fixes only" isn't true of ngp: 16 of the 122 commits between `22.3.0-rc.0` and `22.3.2` changed its source. That doesn't weaken the ceiling, because ngp's own changes arrive in a plugin release, not in a patch. What a patch can break is the names ngp imports from the app's `@angular/compiler`, and two builds have now each run on three releases without that happening. And `middleware-mode.test.mjs` passed in all 26 runs on `22.3.2`. Its 404 was never explained, so that's a run without the failure, not a fix. The first "revisit when" above has come due, since `22.4.0-next.0` is out, and the answer for now is to wait for its release candidate.

## 73. Run `@angular/ssr` when the app depends on it, by writing the CLI's manifests

*26 November 2026. Revisits [19](#19-render-pages-in-the-plugin-behind-a-renderurl-document-contract).*

**Decision.** With `ssr` on and `@angular/ssr` in the app's `package.json`, the plugin runs Angular's own server rendering, with the files `ng new --ssr` writes: `main.server.ts` default-exports the bootstrap function, `server.ts` is an Express server on `AngularNodeAppEngine`, and server routes pick each route's render mode. The `ssr` environment's input becomes two generated modules, `main.server` and `server`, which import the polyfills, then a module that sets `@angular/ssr`'s manifest, then the app's file, as the CLI's virtual entries do. In dev, those manifests are modules that read `index.html` from the project, and a middleware sends every request Vite doesn't answer to `server.ts`'s `reqHandler`, or, without one, page requests to `ɵgetOrCreateAngularServerApp`. In `vite build`, the entries import `angular-app-manifest.mjs` and `angular-app-engine-manifest.mjs` as external files; `writeBundle` writes them, loads the server bundle in a worker, extracts the routes with `ɵextractRoutesAndCreateRouteTree`, renders every `Prerender` route, and writes the manifest again with the pages and the route tree. `@angular/ssr`'s dependencies, beasties and its own, are bundled. The `render(url, document)` contract stays for apps without `@angular/ssr`. The `app-ssr` template moves to `@angular/ssr`.

**Why.** Someone who picked `app-ssr` got a 50-line `node:http` server and a `render` function no Angular docs mention, where `ng new --ssr` gives Express, `AngularNodeAppEngine` and server routes. Decision 19 left out status codes, redirects and prerendering because `AngularNodeAppEngine` needs the CLI's build manifest; the manifest turned out to be two small modules of a documented shape (`AngularAppManifest`, `AngularAppEngineManifest`), and the CLI's own builder shows how it fills them. Detecting `@angular/ssr` from `package.json` keeps `ssr: true` the only option a CLI app needs, and leaves every `render` app as it was. Bundling beasties: under pnpm's default layout, the server bundle couldn't import it, because it's `@angular/ssr`'s dependency, not the app's; the scaffolded-app test, which installs with pnpm, caught it. Prerendering in a worker keeps the bundle's zone.js and its copy of Angular out of Vite's process.

**Cost.** It reads `ɵ` exports of `@angular/ssr` (`ɵsetAngularAppManifest`, `ɵextractRoutesAndCreateRouteTree`, `ɵgetOrCreateAngularServerApp` and the engine's `ɵallowStaticRouteRender`, `ɵdisableAllowedHostsCheck` and `ɵhooks`), which any Angular release can change. One locale only: with `i18n` the build stops. No app shell, no critical CSS plans and no `entryPointToBrowserMapping`, so pages have no preload hints for lazy routes. Prerendering is one worker, one route at a time. The choice is implicit: an app with `@angular/ssr` installed for another reason, that wants `render`, can't have it. The dev server re-bootstraps the Angular server app after any file change, including ones that don't touch the server. Output names differ from the CLI's (`dist/client`, `.js`), so `server.ts` needs `../client`, not `../browser`.

**Revisit when** an app needs i18n or the app shell on the server, or Angular makes the manifest API public or changes it.

## 74. Share the output cache by naming its directory, and leave every key alone

*26 November 2026*

**Decision.** `cache` takes `{dir}` as well as a boolean. `dir` is where the output cache lives, absolute or relative to Vite's root, and the default stays `<cacheDir>/vite-plugin-ngp/cache`. Projects that name the same directory share it. No key changes: the linker's and the optimizer's entries for a library module are read by every project that resolves the same file, and ngp's entries for compiled modules stay per tsconfig, so per project wherever each project has its own, because their key holds the tsconfig's folder and its resolved options, its path included ([issue #34](https://github.com/push-based/vite-plugin-ngp/issues/34), the first step of [#61](https://github.com/push-based/vite-plugin-ngp/issues/61)).

**Why.** A workspace with about 1,000 Vitest projects shared compiled output by patching Vitest, whose module cache keys every entry on the project's root and config files and gives a plugin no way to take them out. A patch on Vitest isn't something to ask of users. The plugin's own cache already sits behind Vitest's: on a Vitest miss the module reaches the plugin's transform, and the linker reads the plugin's cache with a key that names no project. The only thing per project was the directory, since Vitest gives each project its own `cacheDir`. An option is the smallest change that removes that, and it's safe for the reason the key was safe before: an entry is read only when everything its output depends on matches. Finding the workspace root in the plugin was the alternative. Vite's `searchForWorkspaceRoot` doesn't know `nx.json`, and a library with its own `package.json` would end the search early, so the workspace passes the path.

One thing had to change for writers. The temporary file an entry is written to was named by process id and a counter per cache. Two plugins in one Vitest process, each with its own cache on the shared directory, count from zero and link the same libraries in the same order, so they'd pick the same temporary name. The name now carries a random id per cache.

**Cost.** It saves little on its own. Measured on an M4 Max on 26 November 2026, with three specs of `test/fixtures/vitest-specs` (16 linked modules, 346 kB of linked code), five runs of each case, Vitest's module cache empty for the project: 1.20–1.29 s on an empty directory, 1.09–1.15 s on a directory another project had filled, and 0.48–0.49 s for the same project's second run. So sharing the linker's output gets back about 0.1 s of roughly 0.75 s. The rest is Vitest's: with the plugin's cache warm for everything, the project's own modules included, and only Vitest's module cache emptied, the run took 1.06–1.10 s in four runs. Vitest transforms every inlined library for its module runner, caches that per project, and the plugin can't reach it. A relative `dir` resolves from each project's root, so a shared preset that passes one gets a directory per project again without a warning. A `dir` that is the root, or a folder the root is in, is refused, since passing the workspace root itself is the easy mistake and would spread 256 folders of entries among the sources. The entries are code that builds and tests run, so a directory more people can write to is a wider way in than a `cacheDir` inside the project. The directory grows with every project and nothing prunes it. It works within one checkout on one machine, since keys hold absolute paths ([#50](https://github.com/push-based/vite-plugin-ngp/issues/50)). The scope every key starts from grew by one field for this. It read Angular's versions from the app's root, while the linker runs the `@angular/compiler-cli` the plugin itself resolves. In one install those are the same, but two projects on one directory can come from installs where they aren't, so the scope now also names the version the plugin resolves. Every cache misses once after the update, as it does after any change to the plugin's code.

**Revisit when** compiled modules get a key that doesn't name the project (#61), which is where most of a workspace's shared code is; when Vitest offers a cache key without the project, or a way to keep inlined libraries out of its per-project transform; or when the directory needs pruning on a real CI.

## 75. Share compiled modules across projects with a `workspaceRoot`, and keep the checks in the key

*26 November 2026*

**Decision.** A `workspaceRoot` option is the folder ngp writes paths in compiled code from, in place of the tsconfig's folder. The cache key for a compiled module holds that folder and every resolved compiler option except seven that only say where a tsconfig is and where `tsc` would write: `configFilePath`, `basePath`, `genDir`, `outDir`, `declarationDir`, `tsBuildInfoFile` and `rootDir`. Projects on one `cache.dir` with the same `workspaceRoot` and the same options otherwise read each other's compiled modules. The second step of [#61](https://github.com/push-based/vite-plugin-ngp/issues/61), and [#35](https://github.com/push-based/vite-plugin-ngp/issues/35).

**Why.** Two things kept a compiled module per project after [decision 74](#74-share-the-output-cache-by-naming-its-directory-and-leave-every-key-alone). The key hashed the whole resolved tsconfig, which carries the tsconfig's own path, so two projects never matched whatever their settings. And the code really did differ: ngp writes a class's file into `ɵsetClassDebugInfo`, and a component's into its HMR id, relative to its `rootDir`, which the plugin set to the tsconfig's folder. A file under `libs/ui` compiled to one path in its own project and another, or none, in a consumer. A root every project agrees on removes the difference, and ngp's own CLI already takes the workspace root there when it finds a workspace config. It's an option because the plugin can't find that root: Vite's `searchForWorkspaceRoot` doesn't know `nx.json`.

The key leaves options out by name, and keeps everything else. The other way round, a list of the options known to change the output, is what #35 proposed and would share more: the workspace behind [#27](https://github.com/push-based/vite-plugin-ngp/issues/27) falls into 4 groups by output options and 28 by template checks. But an entry holds the module's diagnostics with its code, and those depend on the checks. Sharing across them would hand a strict project a lax project's diagnostics. And a list that misses one option serves wrong code with no error, where a list of location options that misses one only costs a miss. The plugin builds ngp's `HybridCompiler` from its own `hybridOptions` and never hands it the resolved tsconfig, which is why the seven are safe to drop.

**Cost.** Projects whose checks differ still compile for themselves. The analyzer still reads every file a run reaches, in every project: the key needs its metadata. `workspaceRoot` changes the paths in compiled code, so it has to be set in every project of a workspace or in none; a mix shares nothing, and nothing warns. Dropping the location options changes every key, so every cache misses once. What it saves on a real workspace isn't measured: the test's fixture shares one component.

**Revisit when** diagnostics are kept apart from the code, keyed on the checks, so projects that differ only in checks share the code; when a project should stop reporting diagnostics for files it doesn't own, which is the question left open in #61; or when a real workspace is measured.

## 76. Under Vitest, let Node load Angular's libraries and link them in a module hook, behind a switch

*26 November 2026*

**Decision.** `test.externalLibraries` stops the plugin from having Vitest inline Angular's libraries. They stay external, Node loads them, and a hook registered with `module.registerHooks` swaps each partially compiled module's source for its linked code as it loads ([link-hook.ts](../packages/vite-plugin-ngp/src/link-hook.ts)). The hook reads and writes the output cache under the key the linker transform uses. A setup file the plugin writes into Vite's `cacheDir` registers it, added ahead of the project's own setup files from the `configureVitest` hook. Off by default ([issue #64](https://github.com/push-based/vite-plugin-ngp/issues/64), part of [#61](https://github.com/push-based/vite-plugin-ngp/issues/61)).

**Why.** [Decision 74](#74-share-the-output-cache-by-naming-its-directory-and-leave-every-key-alone) measured where a new project's time goes: about 0.6 s of 0.75 s was Vitest transforming every inlined library for its module runner, which it caches per project, with the project's root and config files in a key no plugin can change. That's the part the workspace behind [#27](https://github.com/push-based/vite-plugin-ngp/issues/27) patched Vitest for. The plugin can't share that work, but it can make it unnecessary: a library Vitest never inlines is never transformed. What inlining was for is linking and one copy of `@angular/core`. Node gives one copy, since every import of a package resolves to the same file. A load hook gives linking.

Measured on an M4 Max on 26 November 2026, three specs of `test/fixtures/vitest-specs`, five runs of each case, both columns in one session, every project on one `cache.dir`:

| | Inlined | `externalLibraries` |
|---|---:|---:|
| First project, empty directory | 1.11–1.16 s | 0.63–0.64 s |
| A second project Vitest has never run | 1.05–1.13 s | 0.34–0.39 s |
| That project again | 0.45–0.50 s | 0.30–0.34 s |

The alternatives were a linked copy of each package on disk, with imports redirected to it, and linking ahead of the run. A copy needs a `node_modules` tree around it so the copies find each other and their own dependencies, which under pnpm means rebuilding each package's links: a package manager's job. Linking ahead needs the list of files a run will load, which nobody has before it runs. The hook links what's loaded, where it's loaded from.

`registerHooks` and not `module.register`: it runs in the thread that calls it, synchronously, for `import` and `require`, which is where Vitest's runner imports externals. It has to answer at once, so the cache got a synchronous `reuseSync`, and on a miss the hook loads the linker with `require`, which Node 26 allows for an ES module.

Three things had to line up with the inlined path. The key: Vite blanks a module's trailing source map comment before a transform sees it, and Node hands the file over as it is, so both paths now start from the text with that comment blanked (`withoutSourceMapComment`), or the two would never find each other's entries. The globals: `ngJitMode` and `ngServerMode` are compile-time defines for code that goes through Vite, so the setup file sets them on `globalThis` for code that doesn't. And re-entry: `@angular/compiler-cli` names every `ɵɵngDeclare` function, so it carries the marker itself, and its modules come through the hook while the hook is loading the linker; they pass untouched.

It also settles half of [#56](https://github.com/push-based/vite-plugin-ngp/issues/56) for whoever turns it on: projects that share the root config's server never got the inline list, so their libraries were loaded unlinked. The setup file is added per project. In the playground's `server` and `jsdom` projects `CommonModule` comes out linked with the switch, and all 33 specs pass.

**Cost.** `vi.mock` reaches a library only where the app's own code imports it, as for any external; an import between libraries isn't mocked. vm pools are refused: they load externals themselves. A worker that misses loads `@angular/compiler-cli` and Vite's parser, about 0.2 s once per worker, until the cache has the library. With `cache: false` every worker links what it loads. `ngServerMode` is set from whether a `document` exists when the setup file runs, which is right for Vitest's `node` and DOM environments and a guess for anything else. The linker transform's key changed with the blanked comment, so every linked library misses once. And the hook sees every module Node loads in a worker after it's registered: it looks for the marker in each one's bytes, which wasn't timed on its own. It isn't everything a Vitest cache shared between projects would give: the app's own non-Angular TypeScript still goes through Vite once per project and into Vitest's per-project cache, and a library that only loads after Vite has resolved something in it can't be left to Node.

**Revisit when** a real workspace has run it, to decide whether it should be the default under Vitest, which would also close #56; when Vitest offers a cache key without the project, which would make the inlined path as cheap; or when a spec needs `vi.mock` between libraries.

## 77. Put the event dispatch contract in the server's document only, and write that document for `render`

*27 November 2026*

**Decision.** The plugin adds Angular's event dispatch contract, `@angular/core/event-dispatch-contract.min.js` in a `<script id="ng-event-dispatch-contract">` right after `<body>`, to the document a server renders into, and to nothing else ([event-dispatch.ts](../packages/vite-plugin-ngp/src/event-dispatch.ts), [issue #68](https://github.com/push-based/vite-plugin-ngp/issues/68)). There are four places:

- Dev, `render`: the middleware adds it to `index.html` after `server.transformIndexHtml`.
- Dev, `@angular/ssr`: the dev manifest's `index.server.html` starts with a marker comment. The `html:transform:pre` hook, which both of the manifest's documents pass through, takes the marker off, runs Vite's transform, and adds the script to the document that had it.
- Build, `@angular/ssr`: the manifest's `index.server.html` is the built `index.html` with the script, and `index.csr.html` is the built `index.html`.
- Build, `render`: a `writeBundle` hook writes `<outDir>/server/index.server.html`, per locale with i18n, and the app's server passes that to `render`. It runs after the browser build and after the server build, from the `index.html` on disk: the server build empties its folder, and in `vite build --watch` an edit that rebuilds only the browser bundle would otherwise leave the file naming chunks that are gone.

**Why.** `withEventReplay()` did nothing. `@angular/platform-server` doesn't insert the contract: `insertEventRecordScript` looks for the script by id and adds the `__jsaction_bootstrap` call after it, and returns without a word when it isn't there. The CLI inlines it into the server's index content at build time (`addEventDispatchContractPlugin`, in its `ssrPlugins`), and the plugin replaced that build without that step.

A `transformIndexHtml` hook would have been ten lines, and would have put the script into the browser's `index.html` too. `platform-server` removes the script when hydration is off or the page has no listeners, but nothing removes it from a page no server rendered, so every `Client` route and every app without server rendering would ship a script that waits for a call that never comes. The CLI keeps the two documents apart for the same reason, and its names for them were already in the manifest the plugin writes.

After Vite's transform, not before: Vite's HTML pipeline is other plugins' code, and the script should reach Angular as Angular's build wrote it. That's what the marker in dev is for. `@angular/ssr` runs `html:transform:pre` on `index.csr.html` as well, with nothing in the hook's context to say which document it got.

For `render`, the plugin doesn't own the server, so it can't pass the document itself. Wrapping the entry's default export to add the script inside `render` would have needed no change from the app, but it would rewrite a document the app chose to pass, inside a function the app wrote, and put the contract in the server bundle. A file is the CLI's shape (`index.server.html` in the server folder), it's inspectable, and it's what a prerender script already reads.

The nonce: the CLI's `addNoncePlugin` runs after the contract is added and copies the `ngCspNonce` value to every inline script. The plugin gives its own script that value, else Vite's `html.cspNonce`, since it runs after the hook where Vite would have added it. Angular's `CSP_NONCE` reads `ngCspNonce` and nothing else, so the bootstrap call it adds has a nonce only with that attribute.

**Cost.** An app on `render` has to change the path it reads, and one that doesn't keeps losing early clicks without an error; only the changelog and the docs say so. The `<body>` tag is found with a regular expression, not a parser. Comments and the contents of `script`, `style`, `title` and `textarea` are blanked first, so a `<body>` written in one of those isn't taken for the tag; anything stranger than that is on the regular expression. A document without a `<body>` tag gets nothing. The plugin doesn't do the rest of `addNoncePlugin`: other inline scripts and styles get no nonce from it. Where another plugin owns the server environment and `ssr` is off, such as a Cloudflare Worker that fetches `/index.html` from its assets, the plugin never sees the document, and the app adds the script itself. The test checks the markup, in dev and builds, both ways of rendering; that a queued click is replayed was checked by hand in Chromium on the playground, not in CI.

**Revisit when** a server environment the plugin doesn't own needs the document, which would mean serving or emitting `index.server.html` without the `ssr` option; when an app needs the full nonce pass; or when Angular's renderer inserts the contract itself.

## 78. Draw each docs page's social card at build time, with Satori and resvg

*1 December 2026*

**Decision.** `site/scripts/cards.mjs` runs after `prerender.mjs` and draws a 1200×630 PNG per page into `dist/client/og/<path>.png`: the plugin's logo and name, the page's sidebar section, its title and description, the site's address and the PushBased logo, in Geist on the colours of `tokens.css`. The home page's card is `og/index.png`, which the 404 page reuses. The same script draws `apple-touch-icon.png`. Satori (0.18.3) lays the card out and turns its text into paths; `@resvg/resvg-js` (2.6.2) draws the PNG. The font comes from `@fontsource/geist-sans`, so the cards look the same on a laptop and on GitHub's runner. The `Seo` service names each page's card in `og:image`, with `twitter:card` set to `summary_large_image`.

**Why.** A link to the site shared in Slack, X, LinkedIn or Discord showed a bare text card, because there was no `og:image`. Scrapers don't read SVG, so the card has to be a raster image. One card per page, drawn from the front matter the page already has, means a new page gets its card with no extra step. Satori and resvg are the stack `@vercel/og` uses, and they need no browser. The alternative was a screenshot of an HTML template in Playwright: the CSS would be the site's own, but the pages workflow would have to install Chromium on every deploy.

**Cost.** Two build-time dependencies, one with a native binary per platform. The 18 cards add about 2–3 s to `pnpm site:build` and about 1 MB to the deploy. Satori supports a subset of CSS, so the card's layout is written for Satori, not with the site's classes. Scrapers cache an image by its URL, so a page whose title changes keeps its old card in previews already cached.

**Revisit when** a page needs a card the front matter can't describe, such as a figure; or when the cache problem matters enough to put a content hash in the card's file name.

## 79. Serve the site's fonts from the site, and preload the Latin files

*1 December 2026*

**Decision.** The docs site serves Geist and Geist Mono itself, from `@fontsource-variable/geist` and `@fontsource-variable/geist-mono` (5.3.0), declared in `site/src/styles/fonts.css` under the family names the tokens use. It ships the variable Latin and Latin Extended files only. A plugin in `site/vite.config.ts` preloads the two Latin files on every page. The Google Fonts `@import` and its two preconnects are gone.

**Why.** The font came at the end of a chain: page, then our CSS, then Google's CSS, then the font file. Google's CSS blocked rendering, and on pages with code the code blocks reflowed when Geist Mono swapped in. Lighthouse 12.8.2 measured this before and after: mobile preset, simulated throttling, the built site on a local static server that gzips and caches as GitHub Pages does (`content-encoding: gzip`, `cache-control: max-age=600`), median of three runs:

| Page | Score | First contentful paint | Largest contentful paint | Layout shift |
|---|---|---|---|---|
| Home, before | 92 | 2.65 s | 2.65 s | 0 |
| Home, after | 99 | 1.36 s | 2.00 s | 0 |
| Configuration, before | 84 | 2.80 s | 2.80 s | 0.160 |
| Configuration, after | 98 | 1.61 s | 2.31 s | 0 |

0.160 is above the 0.1 Google counts as good, and the whole of it was one code block reflowing on "Web font loaded". After the change, the slowest pages were the six whose code shows Angular's `ɵ`, a character only Geist Mono's Latin Extended file covers: the browser found that file only once the code was laid out, and their largest paint sat at 2.47–2.50 s, the edge of Google's 2.5 s for good. `prerender.mjs` now preloads that file on exactly those pages, which took Testing from 2.50 s to 2.28 s and How it works from 2.47 s to 2.31 s (medians of three). With it, one run on each of the 18 pages scored 97 to 99, with no layout shift, under 30 ms of blocking time, and the largest paint between 1.85 s and 2.34 s. A first measurement on a server without compression put every time about 1 s higher; Lighthouse's own advice there was dominated by compression and caching that Pages already does, so measure with both. Serving the font ourselves also stops sending every visitor's IP address to Google.

**Cost.** Two more dependencies, and the font files are ours to update. Preloading costs about 50 kB of fonts on every first visit, Geist Mono included on the pages that have no code, and 15 kB more on the six pages with `ɵ`. The check for those is a regular expression over the prerendered code, with the Latin Extended ranges copied from fontsource's CSS. Characters outside Latin and Latin Extended fall back to the system font, as they did with Google's subsets. The social cards still read the static `@fontsource/geist-sans` files, because Satori can't read variable WOFF2.

**Revisit when** a page's largest paint is text in a font that isn't preloaded, or when the site needs another script.

## 80. Copy create-ngp's templates with plain reads, and give Yarn apps the node_modules linker

*2 December 2026*

**Decision.** create-ngp copies a template file by file with `readdirSync`, `readFileSync` and `writeFileSync`, not `fs.cpSync`. Each template carries `_yarnrc.yml`, renamed to `.yarnrc.yml` like `_gitignore`, with `nodeLinker: node-modules`. A test runs the packed scaffolder through `yarn dlx` and then installs, builds and tests the app with Yarn; CI installs Yarn 4.19.0 for it, since the runner's own Yarn is 1.

**Why.** `yarn create` with Yarn 2 and later runs the scaffolder from its zip in Yarn's cache. Yarn patches `fs` so reads reach into the zip, but the patch doesn't cover `cpSync`, which failed with `ENOTDIR` on the template folder. With that fixed, the app still didn't build under Plug'n'Play, Yarn's default: ngp's analyzer reads Angular's type declarations from disk and found none, so the first build stopped at `'router-outlet' is not a known element`. With the `node-modules` linker, `app-ssr` installed, built, prerendered and passed its spec under Yarn 4.19.0. Teaching the plugin, and ngp's Rust analyzer, to read from Plug'n'Play's zips is a much larger job than one line of config, and the `pnpm-workspace.yaml` the templates already carry set the pattern of a file only one package manager reads.

**Cost.** One more file in every new app that npm, pnpm and bun users don't need. Plug'n'Play stays unsupported, and an app someone sets up with Yarn by hand still has to set the linker itself; the Getting started and Status pages say so. The copy reads every file into memory, which for two templates of about twenty small files costs nothing measurable.

**Revisit when** ngp's analyzer resolves packages through Node's resolution rather than the file system, or someone needs Plug'n'Play.

## 81. Pin the latest stable Angular patch, and give `@angular/ssr` its own version

*2 December 2026*

**Decision.** The repo pins the newest stable Angular patch and builds ngp from its commit: `22.3.2`, commit `a16abcc`, in place of the release candidate `22.3.0-rc.0`. It moves again with each stable patch of the minor it's on. `@angular/ssr` gets a version of its own, the Angular CLI's newest release of that minor, `22.3.0` today. [toolchain/versions.env](../toolchain/versions.env) holds the framework's version, the plugin's `devDependencies` hold `@angular/ssr`'s, and [check-pins.mjs](../packages/create-ngp/scripts/check-pins.mjs) holds create-ngp's templates to both. [use-angular.mjs](../packages/vite-plugin-ngp/scripts/use-angular.mjs) follows the same rule when it moves the workspace for a test run: the framework's packages go to the release asked for, and `@angular/ssr` to the CLI's newest release of that minor up to it. 22.4 stays out until it has a release candidate.

**Why.** The package carries its own ngp ([decision 60](#60-ngp-ships-inside-the-plugins-package-with-a-native-engine-for-four-platforms)), so an app on `22.3.2` compiled with the ngp from `22.3.0-rc.0` whatever it installed. Nothing Angular fixes in ngp reaches a user until the repo rebuilds. Between the two tags there are 122 commits, and 16 of them touch `packages/compiler-cli/preprocessor`. The ones a user of the plugin can meet, by their own subjects:

- `e11dea8` handle typeof when analyzing imports in preprocessor: `typeof import('…').Name` in a `.d.ts`, which TypeScript writes for a re-exported `as const` array
- `6a654fc` do not report `prefetch when` with a different expression than the main trigger
- `cb7b7a4` avoid repeating the error code in preprocessor extended diagnostics
- `749cc3f` cache module resolutions and track unresolved imports in preprocessor

That's a shorter list than the move looked like from outside. Two fixes to generated imports in the same range (`1c53143`, `61ecb08`) are in ngtsc's import manager, which ngp doesn't use. And the fixes in `@angular/compiler` (`378299c`, `257bce9`, `1cb211e`) never waited for a rebuild: ngp's backend imports the `@angular/compiler` the app installs, so an app on `22.3.2` already had them.

The second reason is the scaffolder. It pins what the repo pins, so two weeks after `22.3.0` shipped, `npm create @push-based/ngp` still wrote a release candidate into a new app.

`@angular/ssr` can't follow, because there is no `@angular/ssr@22.3.2`. The CLI is released from another repo and doesn't publish every framework patch. With every `@angular/*` name set to one version, `pnpm install` stops with `ERR_PNPM_NO_MATCHING_VERSION`, which is what CI's newest-Angular steps were about to do on the first push after `22.3.2` came out. `@angular/ssr@22.3.0` declares `@angular/core: ^22.0.0`, so it installs next to `22.3.2` with no peer warning.

The move itself was small on the plugin's side. Of the 52 JavaScript files `tsc` writes for ngp's backend, five differ from the `9f2e1aa` build and one is gone, and `api.js`, which the plugin's hand-written types follow, is byte for byte the same. One test changed: ngp's extended diagnostics no longer start with their code (`NG8109: …`), and the test said they did. The plugin already wrote the code in front of any message that didn't start with it, so what a user reads is the same. The rest of ngp's change is in the Rust analyzer, which now caches module resolutions (`749cc3f`). An entry is dropped when its importer is invalidated, and the whole cache stops being served when the analyzer is told a file was created or deleted, which the plugin already tells it for every file Vite's watcher reports ([decision 25](#25-tell-the-analyzer-about-deleted-files-with-invalidatefiles)). The tests that add, delete and rename files pass unchanged.

**Cost.** Each stable patch means a rebuild, a run across the range and a release, whether or not the patch touched ngp. Two Angular versions side by side in a manifest look like drift, so `versions.env`, `check-pins.mjs` and the [Creating an app](../site/content/creating-an-app.md) page each say why. The rule for `@angular/ssr` names one package: a second package from the CLI in the workspace has to be added to `use-angular.mjs` and `check-pins.mjs` by hand. The resolution cache is covered only through the file-change tests, on a three-component app; a file that appears or disappears without Vite's watcher saying so, such as a package installed while the dev server runs, was already invisible to the analyzer and still is. And `bench/` stays on `22.3.0-rc.0`, so the published numbers and the build the package ships now come from different commits. The pages that publish them name the release.

**Revisit when** Angular 22.4 has a release candidate: `22.4.0-next.0` shipped the same evening as `22.3.2` and wasn't looked at here. Also when the benchmarks are run again, which is when `bench/` moves, and when Angular publishes ngp, which ends the rebuilds.

**Update, 2 December 2026.** The real apps in `bench/` moved the same day, with a new run behind the Benchmarks page ([decision 82](#82-benchmark-the-real-apps-on-the-clis-newest-release-and-move-ghostfolios-nx-to-one-that-runs-it)). The Performance page's generated apps are still as measured on `22.3.0-next.2`.

## 82. Benchmark the real apps on the CLI's newest release, and move Ghostfolio's Nx to one that runs it

*2 December 2026*

**Decision.** The real apps in `bench/real` are pinned with two Angular versions: `angularVersion` for the framework's packages, `22.3.2`, and `angularCliVersion` for the ones the Angular CLI releases, `22.3.0`. `bench/package.json` follows. Ghostfolio's pin also has an `nxVersion`, `23.3.3`, which moves `nx` and its `@nx/*` packages off the 23.2.1 its commit has. The published real-app numbers come from one `bench-real` run on that setup ([run 46858457522](https://github.com/push-based/vite-plugin-ngp/actions/runs/46858457522)), and the laptop columns were measured again the same day.

**Why.** The Benchmarks page was two Angular pins behind the plugin, and the comparison should be against the CLI a developer on Angular 22.3 runs, which is 22.3.0: the CLI has no 22.3.2 ([decision 81](#81-pin-the-latest-stable-angular-patch-and-give-angularssr-its-own-version)). That broke Ghostfolio's side. Nx 23.2.1 imports `@angular-devkit/architect/node/index.js`, and architect 0.2203.0 has an `exports` map without that path, so every `nx run` stopped with `ERR_PACKAGE_PATH_NOT_EXPORTED`. It never showed on a CLI prerelease, because npm doesn't count a prerelease as satisfying the ranges other packages ask for, kept the lockfile's architect 0.2201.4 at the root, and nested the prerelease copy. Nx 23.3.3 imports `@angular-devkit/architect/node`, and with it the dev server, edits and build pass the harness's gates. The other way out was to leave Ghostfolio's CLI packages on `22.3.0-rc.0`. That keeps Nx where the commit had it and measures a CLI nobody on a stable Angular runs.

`--legacy-peer-deps` stays in both installs. It was there for prereleases; without it npm still stops with `ERESOLVE` on a stable release, against the peers the apps' lockfiles hold.

**Cost.** The Nx side of Ghostfolio changed version between the October run and this one, along with the runners, Angular and the plugin, so the two runs compare tool against tool within a run and nothing across runs. The run was on the branch that moved the pins, not on `main`, because the pins and the numbers land in one commit. One more version per pin file to keep in step. The generated apps behind the Performance page weren't run again: `bench/package.json` moved, and that page's numbers are still from `22.3.0-next.2`, as it says.

**Revisit when** the generated apps are measured again, and when Ghostfolio's pin moves to a commit whose own Nx runs the pinned CLI, which drops `nxVersion`.

## 83. Generate code with `ngp-generate`, a bin in the plugin's package with the CLI schematics' output

*4 December 2026*

**Decision.** The plugin's package has a second bin, `ngp-generate`, next to `ngp-extract-i18n`. `ngp-generate <schematic> <name>` writes a component, service, directive, pipe, guard, interceptor or resolver, with the Angular CLI's short names (`c`, `s`, `d`, `p`, `g`, `r`), its file names from Angular 20 on, and the code of `@schematics/angular` 21's templates, standalone and functional. Specs import from `vitest`, and a component spec waits on `whenStable()`. The project is a folder, the current one or `--project`; files go under its `src/app`, else `src/lib`, else `src`. It reads no configuration: the only default it infers is the style extension, from `src/styles.*`. It writes new files only, and stops before writing any if one exists. The code is a template string per schematic in [generate.ts](../packages/vite-plugin-ngp/src/generate.ts), with no dependencies.

**Why.** Vite has no generators, and Vite+'s, `vp create vite:generator`, need a monorepo and write a new workspace package, not files into an app. Angular's schematics are the real thing, but `@schematics/angular:component` reads `angular.json` to find the project, so running them means installing `@angular/cli` or `@angular-devkit/schematics-cli` and keeping a workspace file an app on Vite otherwise doesn't need. Writing the seven templates, with the CLI, took about 440 lines and carries no dependency. In the plugin's package rather than its own, because every app has the plugin installed at the version its templates were written for, and `vpx` and `npx` find the bin without a download. The name isn't `ngp`, which would be shorter: Angular's preprocessor already has an `ngp.js`, and if Angular publishes an `ngp` bin, two packages would claim `node_modules/.bin/ngp`. `ngp-` also matches `ngp-extract-i18n`.

**Cost.** The templates are a copy, and they drift when Angular changes what `ng generate` writes. The test in [app.test.mjs](../packages/create-ngp/test/app.test.mjs) generates one of each into a scaffolded app, builds it with `strictTemplates` and runs the specs, under Vite and under Vite+, so a template that stops compiling fails CI; one that's merely out of style doesn't. No NgModule, class-based guard or application schematics, and no third-party schematics (`ng add`, `@angular/material:*`). No edits to existing files, so a route has to be added by hand ([decision 85](#85-let-ngp-generate-edit-routes-a-librarys-index-and-the-top-packagejson-and-copy-a-new-app-from-create-ngp) changed that).

**Revisit when** Angular's schematics can run without `angular.json`, or the CLI's output changes shape again.

## 84. Scaffold a monorepo as one package with tsconfig paths, not as package-manager workspaces

*4 December 2026*

**Decision.** `create-ngp --monorepo` writes either template into `apps/web`, moves its `package.json`, `.gitignore`, `.yarnrc.yml` and `pnpm-workspace.yaml` to the top, and lays the `templates/monorepo` layer over it: `tsconfig.base.json` (the single app's `tsconfig.json` plus `paths`), a top `vitest.config.ts` whose projects are `apps/*` and `libs/*`, a README, the app's `tsconfig.json` extending the base, a `home.ts` that shows the library, and `libs/ui`. The scaffolder rewrites the scripts to `vite dev apps/web`, `vite build apps/web`, `vite preview apps/web` and `node apps/web/dist/server/server.js`, adds `resolve: {tsconfigPaths: true}` to the app's two configs, and replaces the template's `@ngp-app/` scope with one made from the package name. `libs/ui` is what `ngp-generate library ui` writes, and a test compares them. `ngp-generate library <name>` ([decision 83](#83-generate-code-with-ngp-generate-a-bin-in-the-plugins-package-with-the-cli-schematics-output)) adds `libs/<name>` and its path to `tsconfig.base.json`, finding the monorepo by that file. Making it work needed two fixes in the plugin: it reads the nearest `package.json` at or above Vite's root, so `apps/web` gets the top one's `@angular/ssr` and Angular libraries, and it adds each component's template outside Vite's root to the dev server's watcher.

**Why.** Package-manager workspaces were the alternative: `apps/web` and `libs/ui` each a package, linked by the package manager. The link needs `workspace:*` under pnpm, Yarn and bun, and a plain version under npm, which rejects the protocol; pnpm 9 and later don't link a plain version by default. The scaffolder reads the package manager from the user agent, but under `vp create` the template can't tell what vp will install with ([decision 67](#67-scaffold-new-apps-with-push-basedcreate-ngp-a-plain-vite-project-that-vite-converts)). One package with path aliases works with all four and with Vite+ unchanged, it's the layout the [Nx page](../site/content/nx.md) already documents and Ghostfolio uses, and it matches [decision 55](#55-compile-apps-not-libraries): a library compiles from source with the app, so it doesn't need to be a package. Vite 8's `resolve.tsconfigPaths` replaces the alias function the Nx page writes, so the template carries no code of its own. The scripts say `vite dev apps/web` rather than `vite apps/web`, because `vp migrate` rewrites the second to `vp apps/web`, which vp 1.6.0 rejects. The paths start with `./` because TypeScript 7 refuses them otherwise without a `baseUrl` (TS5090), which failed the plugin's type-check.

**Cost.** Libraries aren't packages: no publishing, no per-library dependencies, and `pnpm -r` or `vp run -r` see one package. A second app was a copy by hand until [decision 85](#85-let-ngp-generate-edit-routes-a-librarys-index-and-the-top-packagejson-and-copy-a-new-app-from-create-ngp). Walking up for `package.json` changes what an app without its own finds: the plugin's test fixtures, inside the plugin's package, got a `test/package.json` so they don't read the plugin's. The template layer is a second copy of `ngp-generate library`'s output, held in step by a test. `vp create` with `--monorepo` can't run before the scaffolder is published; `vp migrate` stands in for it in CI.

**Revisit when** apps want libraries as packages, or Vite+ tells a template which package manager it will use.

## 85. Let `ngp-generate` edit routes, a library's index and the top `package.json`, and copy a new app from create-ngp

*4 December 2026*

**Decision.** `ngp-generate` edits three kinds of existing file, each only when the edit is the point of the command. `--route <path>` on a component adds `{ path, loadComponent }` as the last entry of the array declared `export const routes: Routes = [` in `src/app/app.routes.ts`. In a project with `src/lib` and `src/index.ts`, every schematic adds `export * from './lib/...'` to the index, unless `--no-export`. `ngp-generate application <name>` writes `apps/<name>` and adds `dev:<name>`, `build:<name>` and `preview:<name>` to the top `package.json`, with `vp` if the existing `build` script runs `vp`, else `vite`. The app's files are create-ngp's `app` template as `--monorepo` lays it into `apps/web`, with the single app's home page; [scripts/application-files.mjs](../packages/vite-plugin-ngp/scripts/application-files.mjs) runs the scaffolder and writes them into [application-files.ts](../packages/vite-plugin-ngp/src/application-files.ts), and its `--check` runs in the plugin's tests.

**Why.** A component nobody routes to, a library export nobody can import and a second app copied by hand were the three steps left after generating. The route edit finds the array by its declaration and the end by counting brackets, skipping strings and comments, rather than parsing TypeScript: the plugin would need `typescript` at runtime for a one-line insert, and `ng new` writes the declaration the same way every time. The app's files are copied at build time rather than read from create-ngp at run time, because the plugin doesn't depend on the scaffolder and an app doesn't install it; the check keeps the copy from drifting.

**Cost.** A routes file declared any other way, `const routes = [...]` exported later or routes built by a function, gets an error instead of an edit. The route goes last, after a `**` wildcard if there is one, where it never matches. A generated application is browser-only, with no `app-ssr` variant, and its page title is its folder name. `application-files.ts` is about 10 KB of generated strings in the plugin's source.

**Revisit when** apps commonly keep routes some other way, or a server-rendered second app is asked for.

## 86. Install TypeScript 7's platform binary, not the `typescript` launcher, and run it directly

*4 December 2026. Replaces how 29 installs `tsgo`; removes the peer warning 70 left.*

**Decision.** The plugin no longer depends on `typescript7: npm:typescript@7.0.2`. It lists TypeScript 7's 20 platform packages, `@typescript/typescript-<platform>-<arch>`, as optional dependencies, each pinned to 7.0.2: the list `typescript@7.0.2` declares for itself, and the way esbuild ships its binaries. `tsgoBin()` resolves the package for `process.platform` and `process.arch` and spawns its `lib/tsc` (`tsc.exe` on Windows) directly, without Node. When the package is missing, the check reports one error that names it and says whether TypeScript 7 has no binary for the platform or the install left optional dependencies out. A test keeps the 20 pins on one version, checks the names against the list, and runs the binary.

**Why.** pnpm 11 and later link an aliased package under its real name inside the plugin, so `typescript7` was the plugin's `typescript`, and pnpm resolved the plugin's TypeScript 6 peer to it and warned on every install. Every `vp create` app saw it, since Vite+ 1.6.0 installs with pnpm 12. Decision 70 made the warning harmless; this takes it away. With pnpm 12.26.0, an app on TypeScript 6.0.3 and the published 0.4.4 installs with "1 peer dependency has issues: typescript", and `pnpm peers check` reports 7.0.2 installed where `>=6.0 <6.1` is wanted. The same app with the plugin packed from this change gets "No peer dependency issues found". Nothing else needed the launcher: it's a Node script that finds the same platform package and runs its binary, and the plugin never used its `unstable` API. Skipping it also skips starting Node for every check. On a MacBook (darwin-arm64, Node 26.14), 30 runs each, `tsc --version` took a median 46 ms through the launcher and 11 ms run directly, and `tsc -p` on the playground's app tsconfig 83 ms against 43 ms. So each check starts about 35–40 ms sooner, small next to a check of a second or more on a large app.

**Cost.** The plugin now repeats what TypeScript's launcher does to find the binary (`lib/getExePath.js`): the package name, `lib/tsc`, `.exe` and the `\\?\` prefix for Windows paths of 248 characters or more. The Windows half is untested, with no Windows CI yet. If a later TypeScript 7 moves the binary or adds a platform, the launcher would follow and the plugin won't until someone moves its pins; the test compares the pins with a list written into it, not with npm, so it can't notice a new platform. When bumping, copy the list from `npm view typescript@<version> optionalDependencies`. An install without optional dependencies (`--no-optional`, `--omit=optional`) gets an error from the check instead of a checker, as it did with the launcher, whose platform packages were optional too; the error now says so.

**Revisit when** TypeScript 7 publishes its CLI under a name other than `typescript`, or pnpm stops linking aliases under their real names, so a launcher dependency stops counting as the plugin's TypeScript. Or when the plugin moves to TypeScript 7's API, as decision 29's revisit hopes.

## 87. Run Windows in CI with the wasm engine, non-blocking, and send Windows users to WSL 2

*4 December 2026*

**Decision.** A `windows` job in `ci.yml` runs the plugin on `windows-latest` with `engine: 'wasm'`. It builds nothing: the `build` job packs the plugin, with the ngp bundle `toolchain/bundle.mjs --host-only` made (so the wasm engine is in it), and packs create-ngp, then uploads both. The Windows job scaffolds `app` and `app-ssr` with the packed scaffolder, installs the packed plugin, and runs `vite build`, the spec and the servers ([windows-app.mjs](../.github/scripts/windows-app.mjs)). It is `continue-on-error: true` until it passes. When the package has no native engine and the platform is Windows, the plugin's error no longer says to set `engine: 'wasm'`. It says the plugin doesn't run on Windows yet, and to use WSL 2.

**Why.** Status said "untested", and the only way to say more was to run it. The job sits in `ci.yml` rather than a workflow of its own, because the packed plugin is an artifact of the `build` job. A separate workflow would build ngp again, or wire itself to `ci` through `workflow_run`. Building ngp on Windows isn't possible: `toolchain/` is bash with Darwin and Linux branches. Wasm is the only engine the package can offer Windows.

The first run answered the question. The scaffold and the install pass, and `vite build` stops before compiling with `TsconfigNotFound("D:\\a\\_temp\\app\\tsconfig.app.json")`. The wasm engine is built for `wasm32-unknown-unknown`, so its Rust code reads paths by Unix rules, where `D:\…` and `D:/…` are relative. A probe on the runner loaded the engine with the tsconfig path written three ways:
- `D:\…` resolved only because the working directory was the app, and wrote import specifiers like `./D:/a/_temp/app/src/app/app`.
- `D:/…` joined `include` onto itself and walked the whole folder: 12,401 filesystem calls.
- `/D:/…`, with a host filesystem that drops the slash, came back right.

A fix in the plugin would wrap every path that goes into or comes out of ngp's analyzer, whose API isn't public. That is a design of its own, not a small fix, so it's written up in [#148](https://github.com/push-based/vite-plugin-ngp/issues/148) next to the other way out, a native `win32-x64` engine. Until one of them lands, a Windows user who followed the old message to `engine: 'wasm'` got the engine's error with no hint that the platform was the problem, so the message changed.

**Cost.** A job whose failure doesn't fail the workflow is easy to stop reading. The comment above it in `ci.yml` and the Status page say what it fails on today, and a different failure there is news. It adds a Windows runner after `build` on every CI run: 40 seconds while it stops at `vite build` (CI run 47261854821), more once it gets further. It doesn't hold up the workflow's other work, since `build` has finished by then. Nothing past `vite build` has run on Windows, so the plugin's own Windows bugs, if any, are still unknown.

**Revisit when** either fix in #148 lands. Then drop `continue-on-error`, and switch the job to the native engine if that's the fix.

## 88. End the plugin's messages with a link to their entry on one Troubleshooting page, by a named anchor

*4 December 2026*

**Decision.** The docs site has one [Troubleshooting](../site/content/troubleshooting.md) page, grouped by where you meet a message, with each entry's heading the message as printed, or a symptom. A message the plugin throws or logs that has an entry ends with a second line, `See https://push-based.github.io/vite-plugin-ngp/troubleshooting/#<anchor>`, from [`seeTroubleshooting()`](../packages/vite-plugin-ngp/src/troubleshooting.ts). Each entry names its anchor in the heading, `### Message {#anchor}`, which the site's markdown renderer takes as the id instead of a slug. `pnpm docs:check` finds every `seeTroubleshooting('...')` in the plugin's source and fails when the page has no heading with that id.

**Why.** The audit behind #152 found about 19 of the plugin's 30-odd messages nowhere in the docs, and the rest spread over eight pages, Configuration's table of startup errors among them. Vite answers this with one page whose headings match the error text, and Angular and Astro link each error to its page. The link has to outlive the version that printed it: a message in a published version keeps pointing at the same id long after the heading is reworded, which a slug of the heading wouldn't survive. A named anchor also keeps the URL short where the heading is a long message.

**Cost.** A message rewritten in a later version still sends older versions to the same entry, so an entry keeps its anchor, and covers the old wording, until no supported version prints it. The page repeats what the detail pages say, and has to be kept in step with them by hand; `docs:check` checks the anchors, not the advice. Messages that quote someone else's text word for word, the Angular CLI's `fileReplacements` message and `@angular/localize`'s missing translations, carry no link, and neither do two messages that open pull requests rewrite: the native-engine message (#149) and the checker's exit code (#138).

**Revisit when** a message's entry outgrows a paragraph, which is a sign it wants its own page, or when the docs site is versioned, since a link could then point at the version that printed it.

## 89. Restate the user's tsconfig file lists for the analyzer when it reads the full config

*5 December 2026*

**Decision.** With `entryOnlyTsconfig: false`, the plugin no longer hands the analyzer the user's tsconfig. It parses that config with TypeScript and writes `vite-plugin-ngp/tsconfig.full/tsconfig.full.<hash>.json` in Vite's cache directory, which extends it and restates `files`, `include` and `exclude` as TypeScript resolved them, so nothing relative is inherited ([#177](https://github.com/push-based/vite-plugin-ngp/issues/177)). For the native engine it restates the patterns: `include` absolute, `exclude` relative to the generated config. For the wasm engine it writes TypeScript's file list as `files`, with `include: []`.

**Why.** ngp's analyzer resolves `files`, `include` and `exclude` inherited through `extends` from the root config's folder instead of the folder that declares them. A WXT project extends `.wxt/tsconfig.json`, whose `include: ["../**/*"]` means the project root, so the analyzer walked the project's parent instead: neighboring projects and the app's excluded `dist/`, minutes in a large folder. The bug is in Angular's source, and the toolchain builds that source unmodified; we don't patch it. TypeScript already resolves `extends`, per-list overrides and `${configDir}`, and the plugin already writes the analyzer's tsconfig in the default mode, so restating the lists is a small step from there. Native keeps patterns so a file created later is still picked up when the analyzer rereads the config. Wasm gets a file list because the wasm engine ignores every `exclude`, inherited or not, so patterns would bring excluded files back. That is a second ngp bug: native honors the same excludes, built from the same Rust, in every form tried (relative, folder name, `../`, absolute, `**/`). Its cause in ngp's source isn't pinned down yet.

**Cost.** One TypeScript config parse when the compiler starts; for wasm, also TypeScript's walk of the selected folders, the same walk `tsc` does. On wasm, a file created after startup that nothing imports isn't seen until a restart. The generated config is a second place that must agree with TypeScript; `test/tsconfig-inheritance.test.mjs` compares both engines with TypeScript, including multiple bases, package `extends`, empty overrides and `${configDir}`. A custom `toolchain` gets the fix too, since it lives in the plugin.

**Revisit when** ngp resolves inherited lists from the declaring config and the wasm engine honors `exclude`: the regression test passes on the user's own tsconfig then, and the plugin can hand it over as is again.

## 90. Ship a native ngp engine for x64 Windows, and run CI on it

*5 December 2026*

**Decision.** Supersedes the WSL 2 advice in [decision 87](#87-run-windows-in-ci-with-the-wasm-engine-non-blocking-and-send-windows-users-to-wsl-2). The package carries a fifth native engine, for `win32-x64`, built in `publish.yml` on `windows-latest` from Angular's unmodified source with Rust's MSVC toolchain. The `toolchain/` scripts run in Git Bash there. CI's `windows` job builds the same engine, adds it to the packed plugin, and runs both create-ngp templates on it, and it counts again: no `continue-on-error`. On Windows the plugin wraps the analyzer and strips Rust's verbatim prefix (`\\?\D:\...`) from every path it returns ([#148](https://github.com/push-based/vite-plugin-ngp/issues/148)).

**Why.** #148 laid out two ways: translate every path at the wasm boundary, or build the native engine. The wasm way needs to know which strings in ngp's private API are paths, and would only fix the analyzer. The native way needs no translation of what goes in, because the native engine reads Windows paths by Windows rules. `cargo check` for `x86_64-pc-windows-msvc` passed with no source change, so the cost was in the scripts, not in ngp. What came back still needed one fix: `std::fs::canonicalize` returns verbatim paths on Windows, and ngp writes them into the stylesheet imports it emits. Stripping a prefix only from strings that start with it leaves file content alone, so it is safe to apply to every result.

**Cost.** A fifth runner in every release, and a Windows Rust build in every CI run, cached on `versions.env` like the others. Git Bash rewrites arguments that start with `/` into Windows paths: the toolchain passes git's sparse patterns on stdin, and CI's app steps set `MSYS_NO_PATHCONV`. CI checks building, specs, and serving pages; it doesn't edit files, so HMR on Windows is unchecked, and so are Vite+ and every speed figure. Windows on arm64 has no engine yet, and the wasm engine still fails on Windows.

**Revisit when** a Windows user reports an edit or HMR bug (add an edit to the CI job), when GitHub's arm64 Windows runners are worth a sixth platform, or when ngp's wasm engine reads Windows paths, which would make `engine: 'wasm'` work there too.

## 91. With `server.origin`, pick a dev stylesheet's URL in the browser, by the page's origin

*8 December 2026*

**Decision.** Adds to [decision 33](#33-serve-dev-stylesheets-under-flat-names). The flat name stays the URL of a dev stylesheet in every setup but one. When Vite's `server.origin` is set, the plugin replaces each stylesheet path in `ɵɵExternalStylesFeature` with an expression in the modules it compiles for the browser: `globalThis.location?.origin === <server.origin> ? <flat name> : <server.origin + base + flat name>`. It does so in the compiled component and in the update module served from `/@ng/component`. The modules it compiles for the server keep the flat name, and so does everything without `server.origin`. The plugin gets no option of its own. The type-check overlay's script tag, the only other URL the plugin leaves for the page to resolve, becomes `server.origin` + `base` + `@ngp/type-check-client.js` ([#183](https://github.com/push-based/vite-plugin-ngp/issues/183)).

So the URL by setup, read from the page in Chromium:

| Setup | `href` |
|---|---|
| Dev server, rendered in the browser | `app.ngp-c46ddd8e.css?ngcomp=ng-c4013187372&e=0` |
| Dev server with `ssr`, in the HTML and after hydration | `card.ngp-3eef565f.css?ngcomp=…&e=0`, reused |
| The same two with `server.origin` set, page on that origin | Unchanged |
| `server.origin` set, page on another origin (a WXT popup) | `http://localhost:<port>/styled.ngp-29b2af3e.css?ngcomp=…&e=0` |
| `ng serve`, `@angular/build` 22.3.0-rc.0 | No link: styles are in the JavaScript |
| `ng serve` with `NG_HMR_CSTYLES=1`, the same component as the first row | `d970dfc8266009de.css?ngcomp=ng-c4013187372&e=0` |

**Why.** A flat name resolves against the page. A page on another origin than the dev server, such as a WXT extension page at `chrome-extension://<id>/`, asked its own host for the file and got a 404. The fix had to leave the URL alone wherever it already worked: a normal dev server, rendered in the browser or on the server. Three ways were on the table:

- *The full URL as a string*, as the issue proposed. It changes the URL on the dev server's own pages too, and that breaks server rendering in dev for an app that sets `server.origin`: `SharedStylesHost` keys an adopted `<link>` by the part of its `href` after the last slash and looks it up by the URL the runtime would add, so a full URL never matches, and every server-rendered link is added a second time and never removed. Measured on the playground's Styles page: 13 links where there should be 7.
- *The component module's own URL*, `import.meta.url`, which is how Angular's runtime finds `/@ng/component` and how Vite's client finds its socket. It needs no setting. But it changes the compiled output of every app, the script tag in the page has no module to ask, and the URLs Vite writes for imported assets need `server.origin` on such a page anyway, so the setting would still be required.
- *`server.origin`, checked against the page's origin in the browser.* Chosen: one setting decides every URL, apps that don't set it compile to what they did before, and the bare name survives where Angular needs it.

An option of the plugin's own was considered and left out. It would say what `server.origin` already says, a tool like WXT sets `server.origin` and wouldn't set ours, and the one thing an option could add, keeping the bare name on the dev server's own pages, the comparison in the browser does without one.

The server renders the bare name even with `server.origin` set. It can't know the page's origin, and the bare name is what its HTML had before, what the browser on the same origin asks for, and so what Angular adopts.

The Angular CLI gives nothing to copy for the other origin. In `@angular/build` 22.3.0-rc.0, `ng serve` always serves the page itself and deletes `deployUrl` from the options before the dev server starts. Links for component styles are off unless `NG_HMR_CSTYLES=1`; with it, a stylesheet is `<16 hex of a hash of its path>.css`, resolved against `<base href>` and served by that exact path. What the plugin shares with the CLI is Angular's protocol, which stays as it was: a name with no directory, the `ngcomp` and `e` query, with the same component id for the same component, and `/@ng/component` resolved against the component's module. In builds both inline component styles into the JavaScript, and chunks load by relative imports, so an extension's build has no such URL at all.

The update module needs the rewrite in the plugin because the browser fetches it from a middleware, where no other plugin's transform could fix it. The script tag needed `base` as well: Vite adds the base to the URLs already in a page, not to a tag a plugin returns, so with `base: '/app/'` the overlay's script got a 404 on any page.

**Cost.** With `server.origin` set, the browser's compiled output carries a conditional per stylesheet, and both URLs. A server-rendered page that reaches the browser on another origin than `server.origin` gets each link twice, the bare one from the HTML and the full one from the browser: 13 links for 7 on the playground's Styles page opened on `127.0.0.1` with `localhost` as the setting, with no failed request. The comparison is by string, so a `server.origin` with a path in it never equals `location.origin`, and every page uses the full URL. A page on another origin whose tool doesn't set `server.origin` stays broken until the user sets it. A page that never goes through Vite's HTML transform gets no overlay.

Checked with WXT 0.21.5 and an Angular popup loaded as an unpacked extension in Chromium, in dev and as a production build, on a two-origin page without WXT, and on the playground with server rendering. The CLI's server-rendered URL wasn't run, only its browser-rendered one.

**Revisit when** Angular keys adopted links by their full URL, or ngp gets an option for the URL of an external stylesheet. Either would let this go back to a string. Also when an extension tool that doesn't set `server.origin` comes up: the `import.meta.url` way would cover it.

## 92. Open each benchmark page with an at-a-glance table, drawn from the result files

*8 December 2026*

**Decision.** Adds to [decision 51](#51-draw-the-benchmark-figures-as-inline-svg-from-the-sites-tokens). The Performance and Benchmarks pages open with one figure, before any prose: a table with a row per metric (cold start, restart, template edit, production build, dev-server memory) and a column per tool, each cell the median with a short bar under it, and a last column with how many times lower the plugin's median is than the CLI's. `bench/charts.mjs` draws it as `glance.svg` and `real-glance.svg`, from the same result files and medians as the tables further down. Performance shows its largest app, 5,000 components, with all four tools; Benchmarks shows each real app against its own CLI, on GitHub's runners.

**Why.** Both pages opened with a paragraph of numbers and then the method, and the first figure came after several screens. A reader deciding whether to read on wants the result first. The form differs from decision 51 on purpose: each row has its own scale, because a row of times and a row of memory can't share one, and a figure that answers "how much better, at each thing" needs the ratio spelled out, not read off two bar lengths. The largest generated app is where the differences are biggest, and it's the size a reader with a slow `ng serve` has; the smaller sizes stay in the tables.

**Cost.** Per-row scales mean bars can't be compared between rows, and the figure hides how the CLI grows with the app, which the per-section figures still show. The ratio column picks the CLI as the baseline, so Analog and `@oxc-angular/vite` get no ratio; their medians are in the cells. A ratio rounds, and on the noisy edit medians it carries their spread.

**Revisit when** the bench is rerun with numbers that change the story, so the metrics in the table still pick the ones the page is about, or when a page needs a baseline other than the CLI.

## 95. Draw the benchmark figures at the docs column's width, with ratios, a direction and their provenance

*9 December 2026*

**Decision.** Adds to [decision 51](#51-draw-the-benchmark-figures-as-inline-svg-from-the-sites-tokens) and [decision 92](#92-open-each-benchmark-page-with-an-at-a-glance-table-drawn-from-the-result-files), and supersedes decision 51's fixed 640 pixels. `bench/charts.mjs` draws every figure 552 pixels wide, the docs column's width, and the site shows it at that size. A bar figure sizes its label column from its longest label and gives the plot what the value labels leave. Every other tool's value is followed by how many times the plugin's it is, at every app size. Under the axis a figure says "Shorter is better", and then when and on what it was measured: the day, the machine, the Angular version and the plugin's commit, read from the `environment` of the result files its bars came from. The at-a-glance figure carries the same two lines, and names each panel's CPU when the panels ran on different ones. A measurement that's missing reads "n/a" whether the tool can't run the app or the series wasn't run. On the site, a table column the markdown right-aligns is right-aligned with tabular numerals, its heading may wrap, and the markdown renderer keeps a number and its unit on one line.

**Why.** The docs column is 555 pixels at every desktop width, so a 640-pixel figure with a 576-pixel minimum was cut on the right on every screen, not only on a phone. The at-a-glance figure lost its last column, the ratio it exists to show. Drawing at the column's width keeps the text at 13 pixels; scaling a wider figure down would have shrunk it to 11.

The ratios were in the top figure only, and only for 5,000 components, the size where the plugin gains most. A reader with a 100-component app had to divide. A factor beside every value shows the small gains and the losses too: `@oxc-angular/vite` at 0.07 times the plugin's build, Ghostfolio's initial JavaScript at 0.82 times. esbuild, Rolldown, hyperfine and the TypeScript 7 announcement all put a factor next to the absolute time, and Gernot Heiser's benchmarking crimes list asks for both.

A figure gets linked to and screenshotted without its page. The Performance page's figures are from October on a prerelease Angular, and only a note on the page said so. The result files already record the run, so the figure prints it, and a rerun updates it with no one typing a date.

The table rules come from the same review: the renderer wrote `align="right"`, the stylesheet's `text-align: left` overrode it, and sizes wrapped as `8,518` over `kB`. Headings that couldn't wrap made ten of the Benchmarks page's fourteen tables scroll sideways on a desktop, 158 pixels each, for columns holding numbers like `21.3 s`. With wrapping headings one still does. Keeping `vite-plugin-ngp` from breaking at its hyphens was tried and dropped: it made two more tables scroll, and a name on three lines hides nothing.

[Issue #191](https://github.com/push-based/vite-plugin-ngp/issues/191) has the review this came from, and what it leaves for the pages themselves.

**Cost.** The figure's width is tied to the docs layout: change the column and `W` in `charts.mjs` changes with it, and every figure is redrawn. Text widths are estimated from character classes, because Node has no font metrics, so a label can sit a few pixels off where the browser would put it; the estimate errs wide. Every inline SVG's `<style>` applies to the whole page, so a class name must mean one thing across both drawing functions: the bar figures' factor is `.times` because the at-a-glance figure's is `.ratio`. A factor is a ratio of two medians and carries the spread of both, which the figure shows only as "±N%" on the noisy ones. On a phone a figure still scrolls sideways; the fade at its edge says so, and the tables, which do reflow, carry the same numbers.

**Revisit when** the docs column changes width, when a figure has to reflow on a phone instead of scrolling, or when the figures draw each sample, which would show the spread a factor hides.

## 96. Compile inline styles in the analyzer's metadata, with Vite's `preprocessCSS`

*9 December 2026*

**Decision.** Adds to [decision 32](#32-send-stylesheets-through-vites-css-pipeline-as-links-in-dev-and-inlined-in-builds), which left inline `styles` as plain CSS. A new option, `inlineStyleLanguage`, takes angular.json's values: `'css'`, the default, `'scss'`, `'sass'` and `'less'`. With a preprocessor's language, the plugin compiles each entry of a component's `styles` with Vite's `preprocessCSS` and puts the CSS where ngp reads `styles` from: the analyzer's metadata for the file ([#194](https://github.com/push-based/vite-plugin-ngp/issues/194)). ngp is built as it is, and the source text is never rewritten.

ngp doesn't take `styles` from the decorator's text. `processFile` and `emitHmrUpdateModule` both ask the analyzer for the file's metadata, then scope and print whatever strings `component.styles` holds. So the `HybridCompiler` that compiles modules gets the analyzer behind a proxy, whose `getMetadataForFile` answers with each style compiled ([compiler.ts](../packages/vite-plugin-ngp/src/compiler.ts), `metadata`). The same metadata is part of the output cache's key, and it's what `anyComponentStyle` measures. The compiler that generates type-check blocks keeps the analyzer as it is: a block has no styles in it, and the check covers every file of the program, most of which no page asks for.

Each style is compiled under the name `<component file>.inline-<n>.<language>`, a file that doesn't exist, next to the component. A relative `@use` then resolves from the component's folder, where the CLI resolves it. The last result for each style is kept, and reused while the style's text and the modification time of every file it read are the same ([styles.ts](../packages/vite-plugin-ngp/src/styles.ts), `inlineStylePreprocessor`).

A file a style read, such as a Sass partial, isn't a module Vite knows. With HMR on, `hotUpdate` finds the components whose styles read it and sends each one's update module, the path a template edit takes. Without HMR, which means `hmr: false`, `vite build --watch` and Vitest, the file is a watched file of the component's module (`addWatchFile`), so Vite reloads the page and Vitest reruns the specs.

**Why.** Three other ways were open, and each costs more.

- **Rewrite the source before ngp sees it.** The analyzer would hold text that differs from disk, and every span after the first style would shift: template diagnostics, type-check errors and source maps would point at the wrong place. The plugin also compares a transform's code with disk to tell a stale read ([decision 46](#46-a-transform-leaves-the-analyzer-alone-when-vite-read-its-code-before-the-watchers-last-edit)), and rewritten text never matches.
- **Fix ngp's output.** By then ngp has scoped the uncompiled SCSS as if it were CSS and printed it into `ɵɵdefineComponent` and `ɵsetClassMetadata`. Finding it again is one more pattern over generated code, on text that's already wrong.
- **Make each inline style a stylesheet module**, as the CLI does with `externalRuntimeStyles`. Every Vite plugin would see it, and `url()`s would be rewritten. But ngp prints inline styles into `styles` whatever the options say, so they'd have to be cut out of its output, and in the dev server each would become a `<link>`, which gives inline styles the moment of unstyled content they don't have today.

The metadata is an interface ngp already has: `processFile` takes it as an argument, and the plugin already passes it.

Plain-CSS inline styles take the same path, under a `.css` name: `preprocessCSS` inlines their `@import`s and runs PostCSS, or Lightning CSS with `css.transformer`. That's the default because the plugin's promise is to do what the CLI does, and the CLI sends an inline style through its stylesheet pipeline, PostCSS config included, in `ng serve` and `ng build` alike (`bundleInline`, in `@angular/build`'s component stylesheet bundler). A second option, `processInlineCss`, turns it off with `false`, and plain CSS then ships as written. The first version of this change had it off by default, to keep every app's output as it was. The maintainer chose to match the CLI instead, the same day: an app with a PostCSS config expects it to apply to every style, and one without sees no change, because Vite returns a style untouched when there's no PostCSS config, `@import` or `url()`.

**Cost.**

- `<style>` elements in templates stay plain CSS. They aren't in the metadata: ngp finds them when it parses the template. ngtsc hands them to the same hook as `styles` (`preprocessInline`, in its component handler), so this differs from `ng build`.
- `preprocessCSS` isn't the module pipeline. No plugin's `transform` runs, so `@tailwindcss/vite` skips inline styles, and `url()`s aren't rewritten. Vite marks the function experimental.
- An app with a PostCSS config ships different inline styles after updating: every plugin in the config now sees them, and an `@import` the browser used to resolve against the page is resolved from the component's folder. `processInlineCss: false` undoes it for plain CSS. With a preprocessor nothing does: `preprocessCSS` has no way to skip PostCSS.
- What the default costs depends on the PostCSS config. On 200 generated components with a four-line plain-CSS inline style each, compiling them all in the dev server took 211 ms with `processInlineCss: false` and 213 ms by default, 241 ms with autoprefixer 10.7.1 in the PostCSS config, 224 ms with `@tailwindcss/postcss` 4.3.5 and styles that use nothing of Tailwind's, and 498 ms when each style started with `@reference "tailwindcss"` and used `@apply`. Medians of five runs, Vite 8.3.4, Node 26.14, Apple M4 Max. An `@import` of a file cost about 0.15 ms a style in an earlier run (245 ms against 215 ms).
- Every app now depends on `preprocessCSS` and on the metadata proxy, not only the ones that set an option.
- The proxy depends on ngp asking for metadata through `getMetadataForFile` and nothing else. The tests fail if it stops, but nothing in ngp says it won't.
- A compile per inline style. On 200 generated components with a six-line inline style each, compiling all of them in the dev server took 226 ms as plain CSS and 407 ms as SCSS, about 0.9 ms a style, and 431 ms when each also used a partial. Medians of three runs, `sass` 1.105.2, Node 26.14, Apple M4 Max.
- A Sass error names the component and the style's place in `styles`, and gives a line counted from the start of the style, not of the `.ts` file.
- The plugin learns a style's partials when the style compiles. If the first compile fails on an error in a partial, fixing the partial does nothing until the page is reloaded.

**Revisit when** ngp grows a resource hook, which would cover `<style>` elements too; when `preprocessCSS` changes or goes; or when apps turn out to set `processInlineCss: false` to get their build times back, which would say the default costs more than these numbers show.

## 97. On Windows, hand the analyzer its own spelling of every path, and take Vite's back

*9 December 2026*

**Decision.** Adds to [decision 90](#90-ship-a-native-ngp-engine-for-x64-windows-and-run-ci-on-it), which stripped the verbatim prefix from the paths the analyzer returns. On Windows the plugin's wrapper around the analyzer (`windows-paths.ts`) now translates in both directions. Every path argument of `getMetadataForFile`, `updateFileContent`, `invalidateFiles`, `getTsFileForTemplate`, `getFileContent`, `readResource` and `setEntryPoints` goes through the engine's own `canonicalPaths` first, so the engine is only ever asked about a file by the path it files it under, `\\?\D:\app\src\app.ts`. Every string in a result that starts with the verbatim prefix loses it and gets forward slashes, `D:/app/src/app.ts`, which is how Vite names the file. The compiler turns what it takes from a result into that form as well (`vitePath`), where it used `path.resolve`, and keys type-check blocks by it. CI's `windows` job runs eight of the plugin's test files on the native engine, the ones about paths and edits.

**Why.** Three reports from one Windows user ([#181](https://github.com/push-based/vite-plugin-ngp/issues/181), [#182](https://github.com/push-based/vite-plugin-ngp/issues/182), [#185](https://github.com/push-based/vite-plugin-ngp/issues/185)) had one cause, found by running the engine on `windows-latest`. The engine interns a file under the path it's asked with, with no canonicalization: asked for `D:/app/src/app.ts`, it analyzed a second file next to the verbatim one its module resolution had found, with a file id of its own. `updateFileContent` does canonicalize, so an edit invalidated only the verbatim file, and `getMetadataForFile` went on returning the spans of the content before the edit: an inline template that grew by 21 characters compiled as `NG5002: Opening tag "app-ch" not terminated`, and one that shrank by one compiled its class as `xport class App {}`. The non-verbatim file's imports pointed at verbatim files, which no relative path reaches, so its type-check block imported `//?/D:/.../child`. And a file first seen through an import came back by its verbatim path, which decision 90 stripped to `D:\app\src\child.ts`: ngp works out the HMR id with `path.posix.relative` against a root it has normalized to forward slashes, so the id was the absolute path, and the plugin sent `src/child.ts@Child`.

On macOS and Linux the path Vite uses is the path `canonicalize` returns, so there is one spelling and none of this happens. The fix makes that true on Windows instead of fixing each symptom. The engine does the translation going in because only it knows what it files a path under; building `\\?\` paths in JavaScript would be a guess about Rust's `canonicalize`. Forward slashes coming out, not backslashes, because ngp's backend treats result paths as POSIX paths, and because Vite's module graph and watcher know files by that form: `path.resolve` on a result gave backslashes, which found no module to invalidate.

ngp can't be patched ([decision 89](#89-restate-the-users-tsconfig-file-lists-for-the-analyzer-when-it-reads-the-full-config) has the same constraint), so this is in the plugin.

**Cost.** One more call into the engine for every call that takes a path. Measured on `windows-latest`: 29 microseconds per `canonicalPaths` call, the mean of 2,000 calls on one file. The playground's build makes 192 calls that take a path for 57 module transforms, counted on macOS, so about 3 per module: about 0.1 ms per module and 6 ms over that build. No cache: a cached answer would go stale when a file is replaced by a link. The wrapper keeps one entry per file it was asked about, the engine's last path for it, because the engine can't resolve a file once its folder is gone, and a deleted folder's files are reported after the folder went. The list of methods that take paths is written down, so a method ngp adds won't be translated until someone adds it. Vite's `root` still has to be the folder's real path, as on every platform: behind a symlink the engine reports real paths that Vite doesn't know, and a `subst` drive, an 8.3 short name in the root's path, or a root in another case than the folder has on disk should behave the same, untried: the paths are compared as strings. On macOS and Linux the compiler's code path is the one before this change plus one comparison per path taken from a result; type-check blocks are re-keyed on Windows only, because resolving every program file again measured 2.5 ms per check at 5,000 files, the median of 50 runs over generated paths on an M4 Max. The Windows job is about a minute longer.

**Checked.** A new test, `compiler-paths.test.mjs`, drives the compiler with Vite-style paths: HMR ids, type-check block imports, a real type check, edits that lengthen and shorten a file, and stale lists. On `windows-latest` its six tests all fail on the code before this change and all pass on it. `hmr.test.mjs`, `hmr-candidates.test.mjs`, `styles.test.mjs`, `server-origin.test.mjs`, `vitest-watch.test.mjs` and `workspace.test.mjs` failed there before and passed five runs out of five after.

Twelve of the plugin's other test files still fail on Windows with this change, as they did before it, and this change doesn't look into them. Some fail on the test's own assumptions: expected output with forward slashes, a URL built with `path.join`, a temp folder under an 8.3 name. Others may be the plugin, and are worth a Windows user's caution until someone reads them: `fileReplacements` (the replacement doesn't reach the output), the `polyfills` option (`NG0908`, Zone.js not loaded), a per-locale build, and the dev server with `@angular/ssr` (a 500).

**Revisit when** ngp's engine canonicalizes the paths it's asked about, or returns paths without the verbatim prefix: either makes half of the wrapper unnecessary. Also when the twelve test files above are read, which would say what else is broken on Windows and replace the list of eight with the whole suite.

## 98. With HMR, give an NgModule's components their scope from the NgModule's file

*9 December 2026*

**Decision.** In the dev server with HMR, the plugin compiles every component an NgModule declares the way Angular's compiler compiles one caught in an import cycle: remote-scoped. Before a file compiles, the plugin adds each such component to `remoteScopedClasses` on ngp's `HybridCompiler`, and ngp then writes no `dependencies` for it and none of the imports that came with them, in the module and in its HMR update modules alike. To the output of the NgModule's file the plugin appends code of its own ([remote-scopes.ts](../packages/vite-plugin-ngp/src/remote-scopes.ts)): one function that lists the module's directives, one that lists its pipes, and a loop that hands both to Angular's `ɵɵsetComponentScope` for each declaration that is a compiled component. The lists come from the analyzer. Every component a module declares carries the whole scope in its metadata (`resolvedDeclarations`), named the way the module's file imports each entry, so the plugin reads it from one of them. To a component's own file it appends one more call, which gives the component an empty scope that warns in the console when a render reads it. The NgModule's file replaces that scope when it runs.

Standalone components, builds, Vitest, server environments and `hmr: false` compile as before: none has HMR code. Neither does `test.jitCompat`, which turns ngp's HMR mode on for another reason ([decision 71](#71-put-test-only-behaviour-behind-a-test-option-one-switch-per-risk)).

**Why.** [Issue #198](https://github.com/push-based/vite-plugin-ngp/issues/198): an app with two components in one NgModule didn't start with HMR on. An HMR update replaces a component's template, and Angular's runtime keeps a non-standalone component's directives and pipes across the update (`mergeWithExistingDefinition` in `@angular/core` 22.3.2). So in HMR mode ngp, like ngtsc, lists a component's whole compilation scope in `dependencies`, used or not, and imports each entry's file. For an NgModule's component the scope is the module's, so the module's components all import each other. In a bundle that's harmless. Under the dev server's native ES modules, of two files that import each other the one asked for first runs second, and the other reads its class before it exists: `Cannot access 'AComponent' before initialization`, and an empty page. The issue names three real apps that hit it: the bench runs Bitwarden's web vault and Ever Gauzy with `hmr: false`, and OpenProject with a workaround plugin.

ngtsc never emits such a cycle. It leaves out the import that would close one and has the NgModule's file call `ɵɵsetComponentScope`. ngp does that too, but only across a chunk of files compiled together (`chunkContext`), and the plugin compiles one file at a time. It does read the set from the compiler instance when no chunk passes one, which is what this decision uses. ngp can't be patched ([decision 89](#89-restate-the-users-tsconfig-file-lists-for-the-analyzer-when-it-reads-the-full-config)), so the rest is in the plugin.

What was tried or weighed, and dropped:

- *Reading `dependencies` lazily*, by wrapping the array in a function. The imports stay, and they close cycles through code that runs while a module loads. `class Sub extends Base` fails when `base.ts` imports `sub.ts` for being in its scope and is asked for first.
- *Letting ngp emit the scope calls*, by passing it a chunk context. It writes both lists again for every component, as ngtsc does: 300 components that each see 300 declarations make 90,000 references, where one list holds 300. It also needs the metadata of every declaration to compile the module's file.
- *Listing only what a template uses*, as without HMR. An update couldn't bring in a component the template didn't use before, since Angular keeps the old list.
- *Scopes worked out in the browser*, with `ngJitMode` on. That needs the JIT-linked libraries of [PR #188](https://github.com/push-based/vite-plugin-ngp/pull/188), and is a different product.

**Cost.** A component has its scope once its NgModule's file has run. Rendered before that, it shows with its child components empty and its directives idle. It takes code that imports a component's file on its own, such as a dialog loaded with `import()`, on a page where nothing has imported the NgModule's file. ngtsc's output has the same gap for the components it remote-scopes, but under `ng serve` that's only the ones in a cycle, and here it's every NgModule's component. Angular says nothing when it happens, which is why the component's file sets the warning scope. The warning also fires for a component whose template uses nothing from the module, where nothing is missing.

It's a third place where the plugin depends on ngp below its surface: the `remoteScopedClasses` property, the `<file>#<Class>` form of its keys, and the fact that update modules are compiled with a copy of the compiler's own properties. An Angular release that changes any of them brings the cycle back, and `remote-scopes.test.mjs` fails on it.

The NgModule's file has to compile again whenever its scope changes. Nothing in the plugin tracks that. The analyzer reports every file that imports an edited one as stale, however far up, and a scope changes only through the module's imports. A test holds the analyzer to it.

An NgModule's metadata names its declarations by import, not by file, so to find one component the plugin reads the metadata of the files the module's file imports, nearest first, until one turns up. With every declaration behind a barrel that is a walk. On the generated app below it didn't show: the NgModule's file took 87 ms to transform before and 93 ms after, at 300 components.

Each component's file grows by one call and the warning's text, 527 bytes for a class named `AComponent`.

**Measured.** On an M4 Max laptop, with a generated app: one NgModule that declares N components and imports `CommonModule`, `typeCheck: false`, a script that asks the dev server's client environment to transform the entry, the NgModule's file, the root component and all N components, as a page load would. The same build of the plugin with this change switched off and on, five runs each in turn, medians:

| Components | Transforming every module | Output for the page | The NgModule's file |
|---|---|---|---|
| 100, before | 802 ms | 1.15 MB | 9.5 kB |
| 100, after | 551 ms | 0.33 MB | 13.7 kB |
| 300, before | 4,679 ms | 8.6 MB | 26.7 kB |
| 300, after | 2,549 ms | 1.0 MB | 37.7 kB |

"Before" is what the dev server would send. The page never ran it.

**Checked.** `remote-scopes.test.mjs` serves an app with components behind a barrel and a path alias, a renamed export, a subclass, a pipe and a directive, and runs the served modules in Node in six load orders. With the change switched off, seven of its nine tests fail. In Chromium, the issue's case as a small app, two components in one NgModule, showed an empty page and the error before, and renders after; a template edit that adds `<app-b />` shows B with no reload. Ever Gauzy, as the bench prepares it, with HMR on: before, the sign-in page never rendered, with `Cannot access 'AlertModalComponent' before initialization`; after, it rendered, an edit to the sign-in template showed without a reload, and the console had no warning.

Not checked: Bitwarden's web vault and OpenProject, the other two apps the issue names, and any page of Ever Gauzy behind the sign-in.

Not fixed, and not from this change: a component whose file imports its own NgModule's file, on a page that asks for the component's file first, fails with HMR on and off. The NgModule's file runs first there, and Angular's own `ɵsetClassMetadata` call in it reads the declarations. Seen on the same small app with that import added.

**Revisit when** ngp remote-scopes in `processFile` without a chunk, or takes the set as an option: then the property goes. Also when Angular lets an HMR update replace a non-standalone component's directives, which would let `dependencies` shrink to what the template uses and close the gap. And when the gap shows up in a real app: the warning names the component, and a report would say how common the pattern is.

## 99. Stack the tools' bars in the at-a-glance figures

*9 December 2026*

**Decision.** Supersedes the form in [decision 92](#92-open-each-benchmark-page-with-an-at-a-glance-table-drawn-from-the-result-files); what the figure shows, where it sits and where its numbers come from stay as decided there and in [decision 95](#95-draw-the-benchmark-figures-at-the-docs-columns-width-with-ratios-a-direction-and-their-provenance). A metric is still a row with its own scale, but its tools are no longer columns. Each tool's bar is drawn under the one before, from the same left edge, the plugin's first, with the median at the bar's tip. The longest bar of every metric is the same length. The last column keeps how many times lower the plugin's median is than the baseline's, beside the two bars it divides. On the Benchmarks page, where a metric has two bars, a legend over each app names them. On the Performance page, where it has four, each bar has its tool's name in a column of its own, because gray says only "not the plugin".

**Why.** The figure exists to show how much smaller the plugin's number is. In the table each tool's bar started in its own column, so a reader had to compare two lengths that began at different places. Two bars from one edge, one over the other, show the difference before anything is read. It's also the form of every other figure on both pages, so the opening figure no longer needs its own way of reading. Giving up the columns frees their width for the bars: a metric's longest bar went from 88 pixels to 158 on the Performance page and from 161 to 248 on the Benchmarks page.

The plugin's name and median are set in bold in the heading color, not in violet as before. The bar carries the color; text in a series color is harder to read and says the same thing twice.

**Cost.** The Performance page's figure is 482 pixels tall where it was 296, since four bars take four lines. The Benchmarks page's is 26 pixels taller, at 2,456. A tool's medians no longer line up in a column, so reading one tool down the metrics is slower; the tables below do that. On the Performance page the tool names repeat in every metric.

**Revisit when** a page compares enough tools that a metric's stack is too tall for a figure meant to be read at a glance, or when the Benchmarks page has so many apps that its opening figure should show a few and leave the rest to the sections.

## 100. Give the real-app benchmarks a results page, a method page and a page per app

*9 December 2026*

**Decision.** The docs site's real-app benchmarks are eleven pages in a sidebar section of their own, Benchmarks, next to the generated apps' Performance page. `benchmarks` keeps the results: the figures, the tables and what they add up to. `benchmarks-method` says how a number is taken: the steps, the gates, the samples, the specs, the runs and machines, the result files, and how to run an app. Each app has `benchmarks-<app>`, with one structure for all nine: a table of facts, links to its pin, patch, configs, spec list, stub and result files in the repo, the two commands that run it, what the plugin's setup needed, what the patch changes, how its own tool runs, its specs, and what isn't measured. The app pages and the method page sit indented under "Real apps" in the sidebar, through a `sub` flag on a `DOCS` entry.

The per-app notes moved out of `bench/README.md`, which keeps what running the bench needs and what holds across apps. An app page holds no measured time or size; those stay on the results page.

**Why.** One page had grown to 5,900 words for nine apps, with the method in the middle of the results, and the README had the same apps again as one long paragraph each. A reader who wanted to know how Ghostfolio was run had to find its sentences in both. And nothing linked to an app's files: the page linked the `bench/real` folder and left the rest to the reader.

The apps aren't branches or forks, so there was no single link that shows an app as measured. The pin, the patch and the overlay folder are that, and linking each from a page per app is the closest thing that needs no second copy of the setup to keep in step.

Numbers stay on one page so a rerun has one place to update. A page per app with its own tables would repeat every number on the site.

**Cost.** Eleven pages to keep true where there were two files. A change to a pin, a patch or an app's config now has a page to update, and `pnpm docs:check` can't tell whether it was. The contributor guide's Docs table names the page for each kind of change. The sidebar grows by ten entries. Facts that describe an app, such as its component count and its tool, are on its page, on the results page's table and on the method page's.

**Revisit when** the apps are published as forks with the setup applied as a branch: then an app's page links the branch and its diff against the upstream commit, and most of "What changed in the sources" can go. Also when the app pages drift from the pins: generating the facts table and the file links from `bench/real/<app>.json` at build time would stop that. Also when a reader of an app's page needs its numbers there: a per-app table drawn from the result files, as the figures are, would add them without a second place to type them.

## 101. Lead a results page with its findings, and put the explanations behind a click

*9 December 2026*

**Decision.** The two results pages, `benchmarks` and `performance`, share one shape. Under the at-a-glance figure comes a table of what the plugin changed, each row linking to its section, then a two-column table of when, on what and with which versions it was measured. Each result section is its definition, its figure, its table, and then its findings as a short list, each with a bold lead. An explanation only some readers want, such as why a median depends on macOS's file watcher or where a build's time goes, is a `<details>` block under that list, closed until it's clicked. A caveat is never in one.

On `benchmarks`, everything that's missing is one table, "What isn't on this page", with the reason beside each row, and the note at the top of the page names the comparisons being measured again and links to it. "What the apps needed" and "What changed since 2 December" moved to `benchmarks-method`. The apps table lost its commit and its list of libraries, which each app's page has.

**Why.** After [decision 100](#100-give-the-real-app-benchmarks-a-results-page-a-method-page-and-a-page-per-app) the results page was still 4,800 words, and `performance` 5,100. Both opened with a paragraph of ten numbers, and each section's findings were a paragraph the reader had to take apart. The missing results were listed three times on `benchmarks`: in the note at the top, in each section and under the weak points.

A table at the top answers "what does it change" before any scrolling. A list under each table can be read one finding at a time. A closed block keeps the mechanics on the page, where a link to the section still finds them, without making every reader pass through them.

**Cost.** A closed block hides its text until it's opened. Chrome opens one for a find-in-page match; a reader on another browser, or one who prints the page, may miss it. That's why caveats stay outside. Two links in older changelog entries now point at the method page. `performance` grew by about 400 words, the table at the top, while the paragraphs it replaces became lists.

**Revisit when** a section's list of findings grows past five or six items, which is a paragraph again. Also when readers ask for something that sits in a closed block: it belongs in the list then.

## 102. Benchmark the generated apps only, without the repo's playground

*11 December 2026*

**Decision.** The bench's fourth app, a copy of the repo's playground, is gone: from `apps.mjs` and `run.mjs`, from every table and figure on the Performance page, and from October's result files, where its series were removed. The two result files that held nothing else are deleted. The Performance page compares the tools on the generated apps of 100, 1,000 and 5,000 components, and [Benchmarks on real apps](../site/content/benchmarks.md) is where hand-written apps are measured.

**Why.** The column confused a reader more than it told them. The playground has about 20 components, fewer than the smallest generated app, so it said nothing about scale. The Angular CLI can't build it, because it reads `import.meta.env`, so every `ng serve` and `ng build` row had an `n/a` in the comparison the page exists for. Its copy in the bench also wasn't the playground: it ran without server rendering and with `@angular/localize/init` in place of the plugin's `i18n` option, so that every tool ran the same code. When the page was written the playground was the only hand-written app measured. Nine real apps have that job now.

**Cost.** The Performance page has no hand-written app, and says so under its weak points. Analog's `liveReload` note keeps what the playground showed, in words, without the timing the removed series held. October's result files no longer hold everything those runs measured; git history before this change does.

**Revisit when** a small hand-written app that every tool can build, the Angular CLI included, would answer a question the generated apps can't.

## 103. Measure the generated apps' memory on a GitHub runner

*11 December 2026*

**Decision.** A second workflow, `bench-generated`, runs `bench/run.mjs` on the generated apps on one GitHub runner, on demand, on any branch. Its default is the production build of the 1,000- and 5,000-component apps under every tool. A build's memory samples now record which programs the peak was made of, and the report prints that next to the lowest and highest peak of each series. `BENCH_NODE_OPTIONS` passes `NODE_OPTIONS` to every timed command. A tool can be a published release of the plugin, `ngp@0.4.0`, installed from npm next to the workspace's, so one run can say which release changed a number. The Performance page's times still come from a laptop. A `profile` input builds the named tools once more under Node's CPU profiler, after the timed runs, and prints each build's main-thread time by package, file and function, for when a build got slower and the question is which code did it.

**Why.** The page's build-memory figure drew 4.77 GB for the plugin against 4.61 GB for `ng build` at 5,000 components, which reads as the plugin holding more. The five samples behind each bar overlap, 4.14 to 5.19 GB against 4.54 to 5.07, and the run from the same afternoon had the two the other way round, 5.02 against 5.08. That run was on a laptop with a load average of 4 to 6 from other sessions, and rerunning it means an hour in which the laptop does nothing else. A runner does nothing else by construction, and memory doesn't depend on its four cores or its disk the way a time does. The split by program is there because one number can't say whether a peak is the tool's own process or the type-checker beside it. The Node option is there because a resident peak under Node's default heap limit says how much Node was allowed to keep as much as what the build needs.

**Cost.** A runner has 16 GB, so anything that peaks near that fails where a 32 GB laptop wouldn't. Times from this workflow aren't comparable with the Performance page's and shouldn't be published next to them. The workflow builds ngp first, about 2 minutes with a warm cache, before it measures anything. Resident sizes still count shared pages once per process.

**Revisit when** the generated apps' times are wanted from CI too: that needs a check of how far a runner's medians move between runs, which nobody has made since the bench repo's finding on 2-core runners.

## 104. Turn ngp's incremental compilation off in a build that runs once

*11 December 2026*

**Decision.** In `vite build` without `--watch`, and outside Vitest, the plugin creates both of ngp's compilers with `incremental: false`. The dev server, `vite build --watch` and Vitest keep ngp's default.

**Why.** A sweep of the published releases on a GitHub runner found that the 5,000-component generated app's build went from 29.2 s and 3.64 GB under 0.2.0 to 42.4 s and 4.28 GB under 0.3.0, with `typeCheck: false`, and stayed there through 0.4.7. 0.3.0 moved ngp from Angular 22.3.0-next.2 to next.4, where `HybridCompiler` gained incremental compilation, on by default: a fingerprint of every file's inputs, a record of which components use which templates, and every file's processed output, all kept to reuse on a rebuild. A build that runs once compiles each module once and exits, so it paid for all of it and reused nothing. Under Node's CPU profiler, the same build's main thread was busy for 43.6 s with it off and 48.3 s under 0.4.7. With it off, the build took 46.9 s and 5.78 GB against 52.0 s and 6.11 GB for 0.4.7, and 39.3 s and 4.09 GB against 40.3 s and 4.30 GB with `typeCheck: false` (medians of 3 builds each, one runner, [run 48828547694](https://github.com/push-based/vite-plugin-ngp/actions/runs/48828547694)). The bundle is byte for byte the same.

**Cost.** It gives back about a tenth of the build with the type-check on, and a small part of what the build lost since 0.2.0. The profile spreads the rest over work the newer ngp does per file and that the plugin can't turn off without losing diagnostics: a second, span-faithful parse of every template, extended diagnostics, source-mapped output, and a dependency's template parsed again when its own file compiles. About 3 s more is the plugin's own output cache, written on a cold build. The option isn't in the output cache's key, because the output doesn't depend on it; if ngp ever makes it change the output, the key has to include it.

**Revisit when** ngp's compile gets cheaper for a single pass, or the build reuses the compile's own type-check block instead of generating a second one for the type-check, which the same profile put at about 5 s of main-thread time.

## 105. Type-check with tsrs in the benchmarks

*14 December 2026*

**Decision.** The bench's plugin configs set `typeChecker: 'tsrs'`: the `ngp` tool on the generated apps and each real app's `vite.config.ngp.mjs`, except Bitwarden's, which stays on `tsgo`. `ngp-tsgo` is the opt-in variant with the plugin's default `tsgo`, and replaces `ngp-tsrs`. `real.mjs` links the bench's tsrs into each real app. The specs don't change, because the plugin doesn't type-check under Vitest. `bench-generated` now runs each app on its own runner, as `bench-real` does, and merges the result files in a last job.

**Why.** The bench is there to show the plugin at its best documented setup, and tsrs is the faster checker the plugin offers: on the 5,000-component app a planted error reached the terminal in 1.02 s against 1.36 s with `tsgo`, and the dev server's and a build's peaks were about half a gigabyte lower ([Type-checking](../site/content/type-checking.md#checking-with-tsrs)). The real apps' builds and dev servers ran `tsgo` until now. One runner per generated app lets a full run of every app and metric finish in the time of its slowest app.

**Cost.** The plugin's row no longer measures what a user gets from `ngp()` with no options; it measures one option away from it, and the pages have to say so. tsrs is pre-1.0 and tracks TypeScript 7.1's development branch, so a real app's check can pass with one checker and fail with the other. It did on Bitwarden, in the first run: tsrs reports TS7022 on one field and fails a build that the same plugin code finishes with `tsgo`. Result files from before this date ran `ngp` with `tsgo`, so a merge of old and new files mixes the two under one tool name. Parallel runners each build ngp first, about 2 minutes apiece, and they get different CPUs: in the first run the 1,000-component app started faster than the 100-component one. So a run compares the tools at one size, not one size with another, and the Performance page's scaling tables stay on the laptop run. The page's runner table has the 5,000-component app only.

**Revisit when** the plugin's default checker changes, or tsrs falls behind `tsgo` on a real app.

## 111. Number releases after Angular's minor, and give each minor a branch that releases on its own

*18 December 2026*

**Decision.** A release is `<Angular major>.<Angular minor>.<our patch>`, starting at `22.3.0` after 0.4.7. `main` is next: it builds ngp from Angular's newest prerelease and publishes prereleases named after it, `22.4.0-next.2`, then `22.4.0-next.2.1`, with dist-tag `next`. Each Angular minor gets a branch, `<major>.<minor>.x`, cut from `main` at Angular's first RC and kept for good, which publishes that minor's RCs and releases. Each of those branches is a release train of its own: Release runs on the branch it's given, and Nx reads only the tags merged into it. `feat` bumps the patch. `scripts/release-version.mjs` refuses a version whose major and minor aren't Angular's in `toolchain/versions.env`, a prerelease that isn't Angular's, a release from `main`, and another minor's version on a minor's branch. Publish sets `latest` or `next` only when the tag moves forward, else `v<major>.<minor>-latest` or `-next`. Fixes merge to `main` first and are cherry-picked to a minor's branch by hand. It supersedes [decision 81](#81-pin-the-latest-stable-angular-patch-and-give-angularssr-its-own-version) on `main` only: `main` now pins Angular's newest prerelease, and each minor's branch keeps decision 81's rule, the newest stable patch of its minor. `bench/` follows the minor's branch it's measured from, not `main`. The docs keep one version per minor's branch, plus `next` ([decision 112](#112-build-one-docs-site-per-release-line-from-its-own-branch-listed-in-one-file-on-main)).

**Why.** A user should be able to read off the plugin's version which Angular it works with, as with ng-packagr; 0.4.7 said nothing, and the peer range was the only answer. Angular's prereleases carry features worth trying before the RC, and each one changes internal names ngp imports from `@angular/compiler`, so a plugin built for one runs on that one only: 0.3.0 accepted exactly `22.3.0-next.4`. Naming ours after theirs makes that pairing the version itself. Keeping `main` on the prerelease and a branch per minor is Angular's own model, so the plugin's next follows Angular's next, and a stable minor's users get fixes without taking a prerelease. A branch per minor, kept, means any minor can still release a fix, and its docs build from its own code.

**Cost.** Every fix a stable minor needs is a cherry-pick to its branch and a release there, plus its changelog entry copied back to `main`; until #220 automates it, a forgotten cherry-pick means the fix never reaches that minor. There are as many release trains to run as minors still getting fixes. A breaking change waits for the next Angular minor, because the version no longer has a minor of its own to bump. Nx can't derive Angular's prerelease names, so `main` and every RC need the version typed in. Trusted publishing sets one dist-tag, at publish time, so a tag that ends up wrong needs an npm login to fix by hand. The jump from 0.4.7 to 22.3.0 leaves anyone on `^0.4` on 0.4.7 until they move.

**Revisit when** Angular publishes ngp itself, which may come with its own versioning; when a minor's fixes start diverging so far from `main` that cherry-picks stop applying; or when #220 lands, to drop the by-hand steps from `docs/releasing.md`.

## 112. Build one docs site per release line, from its own branch, listed in one file on main

*18 December 2026*

**Decision.** The docs site has a version per release line, as angular.dev has. The newest minor branch is the stable docs at `/vite-plugin-ngp/`, `main` is `next` at `/next/`, and every older minor branch stays at `/v<major>.<minor>/` for good. `site/versions.json` on `main` lists them. The `pages` workflow reads that list, builds the site once per entry from the entry's branch, with that branch's own ngp, copies the builds into one folder and deploys it. It runs from `main` only; a push to a `*.x` branch starts it through `pages-dispatch.yml`. Only the root version is indexed: every page of the others has `noindex` and a canonical link to the same page in the stable docs, and only the root has a sitemap and goes to IndexNow. A picker in the header reads a `versions.json` the workflow writes at the site's root, at runtime, and links to the same page in each version. The others carry a banner that says which line the page describes and links to the stable page. It ships with one entry, `main` at the root, until `22.3.x` exists ([#221](https://github.com/push-based/vite-plugin-ngp/issues/221), [decision 111](#111-number-releases-after-angulars-minor-and-give-each-minor-a-branch-that-releases-on-its-own)).

**Why.** The plugin is moving to one branch per Angular minor, with `main` on Angular's prereleases. Once `main` moves to 22.4, a site built from `main` alone would describe a prerelease to everyone who installs `latest`. Building each version from its branch keeps a page next to the code it describes, so a docs change follows the same cherry-pick as its fix. One list on `main` keeps the set of versions in one place, and reading the runtime list in the browser means an old build's picker never needs a rebuild to learn about newer versions. Running the workflow from `main` alone matters because an Actions run uses the workflow file of the branch that was pushed: a `22.3.x` push would otherwise build with `22.3.x`'s copy of `pages.yml`, frozen at the day it was cut. `noindex` plus a canonical link keeps search results on the stable page instead of splitting them across copies of it.

**Cost.** Every deploy builds every version, so a deploy takes as long as its slowest build plus a job that puts them together, on one more runner per version. A minor branch whose toolchain pins don't change builds ngp from the cache, but a cold cache costs one ngp build per branch. A page added on `main` doesn't exist in older versions, so the picker asks for the page before it goes there and falls back to that version's home page. GitHub Pages serves one `404.html` per site, the stable version's, so a missing page under `/next/` shows the stable docs' 404 page. A minor branch can't change how it's deployed: a change to `pages.yml` or `versions.mjs` on it has no effect, and a branch cut before this change can't take part.

**Revisit when** GitHub Pages serves more than one site per repository, or the number of versions makes a full rebuild on every push too slow; then build only the pushed branch and keep the others' last output.

## 113. Show the Performance page from GitHub's runners, and compare builds with the plugin's cache off

*21 December 2026*

**Decision.** The Performance page shows the generated apps' runner runs: the `bench-generated` run of 14 December for the dev server, edits, type errors, bundle sizes and dev-server memory, and a run of 21 December for production builds and their memory. The October laptop run leaves the page; its result files stay in `bench/results/`. The page's builds are matched on the work they do: type-checked, the plugin with tsrs and `cache: false` (`ngp-tsrs-nocache`) against `ng build` and Analog with `disableTypeChecking: false` (`analog-tc`); without type-checking, the plugin with `typeCheck: false, cache: false` against Analog's default and `@oxc-angular/vite`. Every build on the page's build figures ran on one runner, and `charts.mjs --builds` draws them from that run alone. The plugin's default build, cache on, is listed under them. Each app size ran on its own runner, so the page compares tools within an app size and makes no claim about how a tool grows with the app. It supersedes the part of [decision 105](#105-type-check-with-tsrs-in-the-benchmarks) that kept the page's tables on the laptop run.

**Why.** The laptop run was two months and two plugin changes old, on a prerelease Angular, and it led the page. The bench deletes every cache before every build, so a cold build with the plugin's default setup also writes an output cache that no build in the series reads: 2.4 s at 5,000 components on 21 December, about 4.8 s on 14 December. That made the plugin look slower than Analog's default build, which neither type-checks nor writes a cache. Comparing builds that do the same work answers what a reader deciding between the tools wants to know: type-checked, 33.4 s against 44.3 s for both `ng build` and Analog; without, 28.9 s against Analog's 28.6.

**Cost.** The plugin's headline build is one option away from its default, and the page has to say so, as it already does for tsrs. `ng build` still writes its own cache during these builds; turning it off wasn't measured, so the type-checked comparison favors the CLI a little. Runner CPUs differ, so the page can't show growth with app size until one runner runs every size. Nothing measures the warm build that the plugin's cache is for.

**Revisit when** a run of all three sizes on one runner exists, or the bench measures warm builds; then show growth with size again, and builds with the cache on next to their warm rebuild.

## 114. Take a build's type-check blocks from the compiler that compiled the module

*21 December 2026. Narrows 30.*

**Decision.** In a build that runs once, `typeCheckBlocks` takes the block of a module from the `HybridCompiler` that compiled it. The second compiler of decision 30 generates every other block: for a module read from the output cache, for a file no module imports, and for every file in the dev server, `vite build --watch` and Vitest.

**Why.** Decision 30's reason is gone. ngp now builds a block from a parse of its own that keeps whitespace and line endings (`diagNodes`), whatever the compiler's options say, and `processFile` generates that block for every module it compiles, to report the template's errors, and keeps it. So in a type-checked build the second compiler analyzed every component, parsed every template and generated every block a second time, for text the first compiler was already holding. On a GitHub runner, with the released 22.4.0-next.2 and this change as two tools in one run, the 5,000-component generated app's type-checked build went from 44.5 s and 6.19 GB to 39.1 s and 5.59 GB, every sample faster than every sample before, and the 1,000-component app's from 10.2 s and 1.91 GB to 9.0 s and 1.80 GB (`tsgo`, medians of 5 builds, [run 50799698137](https://github.com/push-based/vite-plugin-ngp/actions/runs/50799698137)). The two compilers write the same block: a test compares them on a template with whitespace runs and Windows line endings and on a multi-line inline template, and the blocks of the playground, the docs site and the 1,000-component generated app are the same files before and after. The bundle is byte for byte the same.

**Cost.** A block now has two sources, so if the two compilers ever wrote different blocks, a template error would come and go with the output cache. The test is what guards that. The second compiler stays, with its `preserveWhitespaces: true`, which no longer moves a span.

**Revisit when** the dev server's check can take blocks from the main compiler too. There the check covers the whole program and the page asks for a small part of it, so the main compiler would compile every component's inline styles to write blocks for files nobody opened. With one compiler for every block, the dev server on the 5,000-component app held 1.92 GB after a series of edits against 1.94 GB with two, on a laptop: nothing to gain yet.

## 115. Generate no source maps in a build that emits none

*21 December 2026*

**Decision.** In `vite build`, when no environment sets `build.sourcemap` and no Rolldown output sets `sourcemap`, the compiler plugin and the build optimizer return Rollup's empty map, `{mappings: ''}`, instead of generating a map for each module. The dev server, Vitest and `ngp-extract-i18n`, which builds with source maps on, are unchanged, and the linker still writes its maps.

**Why.** No source maps is Vite's default, and then nothing reads a transform's map. The plugin generated one for every module it compiled and another for every module it optimized, at high resolution with the source inlined, handed them to Rolldown, and wrote them into the output cache, where most of the 219 MB at 5,000 components is maps. On a GitHub runner, with the released 22.4.0-next.2 and this change as two tools in one run and `typeCheck: false`, the 5,000-component generated app's build went from 45.0 s and 4.40 GB to 43.2 s and 4.03 GB, every sample faster than every sample before. The 1,000-component app's went from 10.9 s and 1.45 GB to 10.3 s and 1.30 GB, with the two sets of samples overlapping (medians of 5 builds, [run 50799463638](https://github.com/push-based/vite-plugin-ngp/actions/runs/50799463638)). The bundle is byte for byte the same. A build error doesn't move either: Rolldown reports it in the code it was handed, not through the plugins' maps, so a missing export and a syntax error in a component point at the same line and column with and without them.

**Cost.** An output cache entry holds the module's map, so an entry written without one has a key of its own. The first build after `build.sourcemap` is turned on compiles every module again, and a cache that serves both kinds of build holds each module twice. The plugin decides from the resolved config: a plugin that turns source maps on later, in an `outputOptions` hook, gets a bundle map that stops at this plugin's output. The linker is left out, because its entries are shared with the hook that links libraries as Node loads them (decision 76) and it runs on few modules.

**Revisit when** Rolldown tells a transform whether its map is wanted, or the linker's maps show up in a build's profile.

## 116. Run the build optimizer on an app module only when it has something ngp doesn't mark

*21 December 2026*

**Decision.** In `vite build`, the build optimizer skips a module the compiler plugin transformed, the app's own TypeScript, unless its code names `InjectionToken`, `INJECTOR_KEY` or what a downleveled decorator leaves behind (`ctorParameters`, `decorators`, `propDecorators`, `__decorate`, `__esDecorate`). Before, a `ɵ` anywhere in the module sent it through the pass, and every compiled component, directive, pipe, service and NgModule has one. Libraries go through as before. Narrows 24.

**Why.** On a module ngp compiled, the pass changed nothing a bundle shows. It doesn't wrap the class: ngp keeps the `ɵsetClassMetadata` call in a static block, and the pass leaves a class with such a block alone. It doesn't need to: ngp marks every `ɵɵdefine*` call `/*@__PURE__*/` itself, so Rolldown drops an unused component, directive, pipe or NgModule as it stands, and a test now builds an app with one of each unused and finds none in the bundle. The metadata calls the pass turns into `void 0` sit behind `ngDevMode`, which a build defines as `false`. What ngp doesn't write is the pure mark on a top-level `new InjectionToken`, and a module with one still goes through. To find that out, the pass parsed every module of the app. On a GitHub runner, with release 22.4.0-next.2 and this change as two tools in one run and `typeCheck: false`, the 5,000-component generated app's build went from 35.4 s to 27.9 s and the 1,000-component app's from 9.6 s to 7.9 s, every build faster than every build of the release (medians of 5, [run 50807118964](https://github.com/push-based/vite-plugin-ngp/actions/runs/50807118964)). The code measured also carried decision 115's change, which in its own run took the 5,000-component build from 45.0 s to 43.2 s. The bundles: the playground and the docs site are byte for byte the same with and without the change, by hash, in one worktree. Eight of the nine real apps in `bench/real` build to the same number of bytes of JavaScript, 133 MB between them ([branch](https://github.com/push-based/vite-plugin-ngp/actions/runs/50800602295), [main](https://github.com/push-based/vite-plugin-ngp/actions/runs/50800607118)). The ninth, super-productivity, differs by 4 bytes in 8.7 MB, and a [second run of main](https://github.com/push-based/vite-plugin-ngp/actions/runs/50805761187) differs from the first by the same 4.

**Cost.** The test is a regular expression over the module's code, like the filter the pass already had. A rewrite the pass makes for a pattern the list doesn't name would be skipped with no error, and bundle size is the only signal, as for the pass itself. The real apps' bundles were compared by size, not by content. It rests on how ngp writes a class today: if ngp stops marking its definitions pure, unused declarations stay in the bundle, and the new test fails. An app file that ngp leaves untouched but that holds hand-written Angular definitions, such as `static ɵcmp = ɵɵdefineComponent(...)` with no decorator, is no longer wrapped, so an unused class of that kind stays in the bundle.

**Revisit when** ngp changes how it writes a class's definitions or its metadata call, or the CLI's pass gains a rewrite that applies to compiled app code.

## 117. Analyze a build's program on the analyzer's threads, ahead of the transforms

*21 December 2026*

**Decision.** A one-shot `vite build` starts the analyzer's whole-program pass, `analyzeOptimized()`, when it creates a compiler, and drains it in the background. Nothing waits for it. It runs on the native engine only, with `entryOnlyTsconfig` on, on a machine that reports four or more cores. The dev server, `vite build --watch` and Vitest don't run it.

**Why.** Each transform asks the analyzer for its file's metadata with `getMetadataForFile`, a synchronous call into the engine, so a build analyzed its program one file at a time on Node's main thread: 1.84 s of it for the 5,000-component generated app on a laptop, against 0.85 s of wall time for the whole-program pass on the engine's thread pool and 0.40 s for the per-file calls after it. On a 4-core GitHub runner, with the pass behind a switch on a throwaway branch so both ran in one job, that app's build with `typeCheck: false` went from 25.1 s to 23.5 s, every build with the pass faster than every build without (medians of 7, [run 50812607442](https://github.com/push-based/vite-plugin-ngp/actions/runs/50812607442)). Type-checked it went from 32.1 s to 31.0 s in a noisier run where the pass won 6 of 7 rounds ([run 50815207618](https://github.com/push-based/vite-plugin-ngp/actions/runs/50815207618)). At 1,000 components it measured 8.41 s to 8.12 s without the type-check and no difference with it. The engine is built for the two to run together: a per-file call answered in 1 ms beside a pass under way, and `updateFileContent` cancels the pass, which then ends early without an error. The playground and the docs site build to the same bytes with the pass and without.

**Cost.** About 0.1 GB of peak memory at 5,000 components. The gain is small, and at 1,000 components it's inside the noise. The pass runs the native engine on its own threads while Node calls into it, which the plugin never did before: a deadlock or an abort in there would take the build with it, and the tests can only show it didn't happen. A pass nobody waits for keeps the process alive until it ends, so a build that fails on its first module exits up to the pass's length later, under a second for 5,000 components on a laptop. A transform whose code differs from the file on disk, because another plugin changed it, cancels the pass for the whole build, and the gain goes with it, silently. The four-core floor is a guess at where the gain stops: nothing was measured between one core and four.

**Revisit when** a build hangs or aborts with the pass on (take it out first, ask second), ngp's `getMetadataForFile` stops blocking Node's thread, or someone measures it on a two-core runner.

## 118. Keep only runner runs in `bench/results/`, and no laptop run's numbers in the docs

*21 December 2026. Supersedes the part of 113 that kept the October files.*

**Decision.** `bench/results/` holds runs from GitHub's runners only. The 25 result files of the laptop runs, 16 to 18 October and 2 December 2026, are deleted, and the docs quote no number from them. A passage that quoted one now gives the runner's figure, or says what happens without a figure. Earlier decisions that cite one of those files by name stay as written; the files are in git history up to commit `d492f8c0`.

**Why.** Since decision 113 no page shows a laptop run, so the files backed nothing a reader could see. The laptops were doing other work during those runs and were two different machines, so their numbers compare with nothing else in the folder. A file that sits beside the published runs invites someone to read it as one of them.

**Cost.** A few things were only ever measured on a laptop and now have no number: how much later Vite's watcher reports some writes on macOS, how much sooner a dev server starts with its first check waiting for an idle server, and how much memory Nx needs to build Ever Gauzy. The before-and-after runs behind decisions 48 and 53 can't be reprinted with `report.mjs` without checking the files out of history.

**Revisit when** one of those gaps matters enough to measure it on a runner; a macOS runner would answer the watcher's.

## 119. Keep the plugin's own paths in Vite's spelling, from where they're resolved

*22 December 2026*

**Decision.** Adds to [decision 97](#97-on-windows-hand-the-analyzer-its-own-spelling-of-every-path-and-take-vites-back), which made the analyzer's paths look like Vite's. The paths the plugin works out for itself now do too: the entries, both sides of `fileReplacements`, i18n's translation files, and the paths Vitest's watcher reports. Each goes through `vitePath` (`windows-paths.ts`, moved there from `compiler.ts`) where it's resolved, so every comparison after that is between two strings in one spelling. `bundleStats` takes the entries as they come instead of resolving them again. CI's `windows` job runs `build-options.test.mjs`, `polyfills.test.mjs` and `i18n.test.mjs` as well, eleven files in all.

**Why.** `path.resolve` returns `D:\app\src\main.ts` on Windows, and Vite's ids are `D:/app/src/main.ts`. The plugin compared them as strings, so on Windows `fileReplacements` replaced nothing, no entry got its polyfills or i18n's prelude, and a `bundle` budget named after an entry missed its chunk ([#249](https://github.com/push-based/vite-plugin-ngp/issues/249)). Those were three of the twelve test files decision 97 left failing. Converting once, where a path comes in, is the rule decision 97 follows for the analyzer; converting at each comparison would leave the next one to whoever adds it. Vitest's watcher had to change with the rest: its backslash paths matched the old replacement map only because both sides had the same wrong spelling.

**Cost.** One string replacement per path, when the config is resolved or a watched file changes; on macOS and Linux, one comparison. The rule only holds where someone applies it: a new path the plugin resolves and compares with an id has to go through `vitePath` too, and nothing checks that. The three test files passed on `windows-latest` in a CI run on a fork, once. Nine of decision 97's twelve still fail there, `@angular/ssr`'s among them, and weren't read for this.

**Revisit when** the other nine files are read, which may turn up more of the same, or when Vite exports a helper that does what `vitePath` does: its `normalizePath` doesn't resolve a relative path.

## 125. Ship the test setup in the package: `setupTestBed()`, and a setup file the plugin writes

*25 December 2026*

**Decision.** Supersedes [decision 28](#28-the-app-writes-the-testbed-setup-file), which had the app write the setup file, and the recipe in [decision 63](#63-specs-run-in-node-on-the-server-platform-not-on-jsdom). The app still owns a setup file, and what it holds is one call. The package has two new entries, `@push-based/vite-plugin-ngp/testing` and `/testing/server`, and each exports `setupTestBed(options)`: it starts TestBed on the browser or the server platform once per context, registers Angular's two cleanup hooks for every test file, turns on `errorOnUnknownElements` and `errorOnUnknownProperties`, takes `providers`, and provides zone change detection when `Zone` is defined. Under Vitest the plugin writes one setup file per project into Vite's cache directory, `vite-plugin-ngp/vitest-setup-<hash>.mjs`, and puts it ahead of the user's. That file leaves Vitest's `beforeEach` and `afterEach` on `globalThis` for `setupTestBed()`, imports the `polyfills` (the server's list where there's no `document`), and imports `@angular/localize/init` with the `i18n` option. `test.polyfills: false` keeps the file to the first of the three. The templates' setup files are now two lines, and a hand-written setup file works as before.

**Why.** Decision 28 said to look again when apps copy the file with changes nobody needs, or when Angular's Vitest builder settles on a setup. Both happened. Every migration ended in a setup file someone wrote by hand or took from Analog: the playground had three, the templates two, the demo migration one in `tools/testing`, and the real-app benchmarks five. The CLI's `unit-test` builder does this work itself, so a suite that comes from it has no file to bring. And a generator that converts a test target ([#273](https://github.com/push-based/vite-plugin-ngp/issues/273)) needs something in the package to point the new target at. Four choices inside it:

- *The hooks come through `globalThis`, not an import of `vitest`.* Under Vite+ they're in `vite-plus/test`, and the entries' `.d.ts` files may import nothing an install can be without. The plugin picks by the Vitest that is running: `vite-plus/test` when that's the copy Vite+ brings, `vitest` otherwise, since a project can have Vite+ installed and run a Vitest of its own.
- *The plugin's setup file is a real file.* Vitest fixes the list of setup files it inlines before `configureVitest` runs, so a virtual module added there is handed to Node, which can't load it. A file works both ways, inlined or loaded by Node.
- *The testing module is written as compiled output,* `ɵɵdefineNgModule` and `ɵɵdefineInjector`, because a decorator would need the JIT compiler in every spec run.
- *The entry imports `@angular/core/testing` before the platform's testing module.* Where Node loads Angular unlinked, that order puts the JIT compiler in place first.

**Cost.** Specs now get the app's polyfills, where before the option only switched `async` lowering on. A suite whose own setup loads zone.js after something it defines first gets zone.js earlier, and has to set `test.polyfills: false`. On the nine real apps, with their own setup files left as they are, a `bench-real` run on the branch ([51790793958](https://github.com/push-based/vite-plugin-ngp/actions/runs/51790793958)) passed the same number of tests as one on `main` ([51784412322](https://github.com/push-based/vite-plugin-ngp/actions/runs/51784412322)) on six of the seven apps that have a count: Super Productivity 16,669, Bitwarden 15,953, OpenProject 5,754, DSpace 5,566, paperless-ngx 1,944 and Ghostfolio 183. Squidex passed 1,880 against 1,825, inside the 1,801 to 1,886 its count moves between on one commit in `bench/results/ci-squidex.json`. Ever Gauzy and Kavita have no count. Two `Symbol.for` keys on `globalThis` are now a contract between the setup file and the entries. The entries import `@angular/core`, `@angular/platform-browser` and `@angular/platform-server`, which the package doesn't list as peers: in Node the plugin resolves them from the project, and in browser mode Vite pre-bundles the entries from the package's own folder, which finds Angular in a hoisted or flat `node_modules` and wasn't tried under pnpm's `hoist: false`. The `resolveId` hook runs for every bare import of a test run, behind a string test. The setup file is named by a hash of its content, so a cache directory collects one per distinct set of polyfills.

**Revisit when** Vitest lets a plugin add an inlined setup file after the config is resolved, which would make the file a virtual module, or when Angular publishes a setup function for Vitest that an app can call.

## 126. Run a zone.js app's tests in the ProxyZone with a wrapper of the plugin's own, not zone.js's patch

*25 December 2026*

**Decision.** For an app with `zone.js` in `polyfills`, the plugin's setup file ([decision 125](#125-ship-the-test-setup-in-the-package-setuptestbed-and-a-setup-file-the-plugin-writes)) loads `zone.js/testing` and wraps Vitest's `it`, `test`, `beforeEach`, `afterEach`, `beforeAll` and `afterAll` in a `Proxy` each. A call passes through with its last function argument, the body, wrapped to run in one shared ProxyZone, unless the first argument is a list: `each` and `for` take cases, and a case can be a class. A function the call returns is wrapped the same way, which covers `it.each(cases)` and `test.extend(fixtures)`. Properties Vitest defines on the function are wrapped too, except one a proxy must return unchanged (`fn`); what it inherits from `Function`, `apply` and `call`, is not. Angular's cleanup hooks from `setupTestBed()` go through the wrapped `beforeEach` and `afterEach`, so they reset the ProxyZone they run in, as under Jasmine. The wrapped body reports the original's `name` and source. With `globals: true` the setup file replaces Vitest's six globals with the wrapped ones. For specs that import them, a `resolveId` with `order: 'pre'` sends `vitest` and `vite-plus/test`, imported from the app's own files, to a module that exports the wrapped six over everything else. A suite's body is not wrapped.

**Why.** zone.js has a patch for Vitest since 0.16.2, and the first version of this change loaded it. On Vitest 5.0.4 with zone.js 0.16.3 it did five things a default can't do:

- It replaces the global `it` and `test` with functions that have ten modifiers and nothing else. `test.extend`, `test.fails`, `test.scoped` and `it.skip.each` are `undefined`, so a spec that uses one stops with a `TypeError` where it ran before.
- It wraps the second argument, so the body of `it(name, options, body)` runs outside the zone.
- It runs a suite's body in a SyncTestZone, which throws on the first promise. Vitest takes async suites, and on Super Productivity one of 900 spec files failed there in `bench-real`, in a suite that declares a component: 16,658 tests passed, against 16,669 on `main` and with the plugin's wrapper.
- It patches globals only, and only beside a global named `vitest`, so with `globals: false` nothing is wrapped.
- zone.js 0.15, which Angular 22 accepts, doesn't have it.

Analog's `setup-zone` has the same shape with fewer modifiers. The wrapper's zone is the one zone.js's Jest and Vitest patches make: a single `ProxyZoneSpec` forked from the root zone. The hook runs ahead of other plugins' because Vite+ resolves `vite-plus/test` again from its own folder, which hides the spec that imported it; behind Vite+'s resolver the redirect worked on jsdom and not in browser mode.

**Cost.** About thirty lines of generated JavaScript that follow Vitest's API by shape, not by name. "The last function argument is the body, unless the first is a list" is a rule read off Vitest 5's calls: a review found the tagged-template `it.each` breaking the first version of it, and a future call that takes two callbacks would get only the second wrapped. A fixture function passed to `test.extend(name, fn)` is wrapped as if it were a body, which only runs it in the zone. A body added through an API outside the six, `aroundEach` for one, isn't in the zone. A `fakeAsync(...)` can't be the body of a test with fixtures or a hook around one, because Vitest reads their parameters and the function `fakeAsync` returns has `...args`; that's so without the plugin, and the wrapper passes the source through so it stays so. Specs inside `node_modules` keep Vitest's own functions. zone.js's patches fail a `describe` that starts async work, and this doesn't. The setup file has to run before the user's, which Vitest's default list order gives and `sequence.setupFiles: 'parallel'` doesn't promise. Tested on jsdom, the server platform and Chromium, in the `forks`, `threads` and `vmForks` pools, with `isolate: false`, and under Vite+ on jsdom and Chromium; on zone.js 0.15.1 by hand only. Not tested on Windows: CI there runs the scaffolded app's zoneless spec and none of these.

**Revisit when** zone.js's patch keeps Vitest's whole API and reaches imported functions, or when Vitest offers a hook that runs a test's body inside a caller's function, which would replace both the proxies and the redirect.

## 127. Convert unit-test targets with a generator that reads angular.json, project.json and nx.json

*25 December 2026. Amended by 129: the old target is deleted unless `--keepLegacy` is passed.*

**Decision.** The plugin's package carries a generator, `convert`, that moves `@angular/build:unit-test` and `@nx/angular:unit-test` targets to Vitest with the plugin. `package.json` names it for both tools: `generators` for Nx, `schematics` for the Angular CLI, each an adapter of about fifty lines around one core that reads and writes through five functions: `read`, `write`, `exists`, `children` and `isFile`. The core imports neither `@nx/devkit` nor `@angular-devkit/schematics`. It edits JSON files as text, at the offsets of the properties it changes. It keeps every old target under `<name>-legacy`, and for a target that says something a config can't hold it writes nothing and names the project and the option. What it converts with a difference, such as a configuration other than the default, it lists under `To check`. The plugin itself still reads none of these files when Vite runs ([decision 36](#36-take-ng-builds-missing-options-as-plugin-options-not-from-angularjson)): the generator reads them once and writes a config.

**Why.** Decision 36 said to look again "when apps want to keep `ng build` and the plugin side by side for long", and named a helper that turns angular.json into plugin options. The [large-angular-vite-demo](https://github.com/push-based/large-angular-vite-demo) workspace is that case: 202 unit-test targets moved by hand, each a rename, an empty target and a line in a shared config. The unit-test builder can't run the plugin, since it bundles specs with esbuild before Vitest sees them, so a workspace that wants the plugin under its specs has to leave the builder. What the builder does without being asked is the part people get wrong by hand: zone.js loaded when no target names polyfills, `@angular/localize/init`, `globals`, `isolate: false`, compiled stylesheets, global styles in a browser only, headless on CI only. The generator copies those from the builder's source at 22.3.2 and 22.4.0-next.1.

No devkit, because the plugin has no dependency on Nx or the Angular CLI and most of its users have neither. Nx hands a generator a tree that has those five already; the Angular CLI's has `read`, `exists`, `create`, `overwrite` and `getDir`. The install step is a callback Nx runs after writing, and for the Angular CLI a task named `node-package`, which the CLI's own engine knows by name. Text edits, because Nx's `updateJson` and `JSON.stringify` drop the comments `nx.json` and `angular.json` allow and reformat the file: a 202-project conversion should be a diff someone can read.

Refusing instead of approximating, because a target that half-converts passes its dry run and fails in CI. `runnerConfig`, the esbuild `plugins` of `@nx/angular:unit-test`, a Karma runner and an option the generator has never heard of each stop that one project.

**Cost.** The option list is a copy of the builder's schema. An option Angular adds stops the projects that set it until the generator learns it, and a default Angular changes is wrong here until someone notices. The adapters are written against two trees by shape: CI runs the generator through Nx 23.3's CLI and through a stand-in for the Angular CLI's tree, and the real Angular CLI 22.3.2 and 22.4.0-next.1 and Nx 24.2.1 were run by hand. In an Angular CLI workspace `ng test` has no target left, because the CLI has no builder that runs a command, so `npm test` runs the specs and `ng test` fails. Converted specs aren't type-checked, which the builder did. Windows, happy-dom and the install step under pnpm and Yarn weren't run.

**Revisit when** `build` and `serve` targets get the same treatment, which needs an `assets` option first; when Karma or Jest targets are worth converting; or when Angular gives the unit-test builder a way to run Vite plugins, which would make most of this unnecessary.

## 128. In an Nx workspace, write one Vitest config at the root for every converted project

*25 December 2026. Amended by 129: the config records what it was written from, so it can be written again with the old targets deleted.*

**Decision.** In an Nx workspace the generator of [decision 127](#127-convert-unit-test-targets-with-a-generator-that-reads-angularjson-projectjson-and-nxjson) writes one `vitest.config.mts` at the workspace root, one `vitest.setup.ts`, and one target default in `nx.json` that runs `vitest run` through `nx:run-commands` with `TEST_PROJECT={projectRoot}`. The default keeps the old one's `cache`, `inputs`, `outputs`, `dependsOn` and `parallelism`. A project's own target is `{}`, or what it set of those five itself. For each setting the config holds the value most projects' old targets had, and a `PROJECTS` table holds what a project set differently. When only some of the projects with a `test` target convert, each converted one gets the whole target in its `project.json`, and a later run that converts the rest moves it to `nx.json`. In an Angular CLI workspace each project gets a config of its own.

**Why.** It's what the demo workspace's authors arrived at by hand, and on that workspace the generator's `project.json` files are theirs byte for byte: 202 of 202. A config per project is 202 files that agree, and the next change to how tests run is 202 edits. `nx:run-commands` ships in `nx`, so nothing is installed for it; `@nx/vite`'s executors are gone in Nx 24, where its `executors.json` is empty, and its inferred targets would need a `vitest.config` in every project. The one config also gives every project the shared output cache and `workspaceRoot` of [decision 75](#75-share-compiled-modules-across-projects-with-a-workspaceroot-and-keep-the-checks-in-the-key), which a hand-written per-project config rarely sets. An Angular CLI workspace has a handful of projects and no target defaults, so there the file sits with its project.

**Cost.** Every project in the config runs on the same DOM or in the same browsers: a project whose `browsers` or `headless` differs from most is left on the old target. The default in `nx.json` is taken only when every `test` target in the workspace is one the generator read. A `test` script in a workspace package's `package.json`, or a plugin that infers the target, is enough to leave the default where it is, and every converted project then carries the whole target: a review found the first version taking the cache and `dependsOn` away from such projects. `vitest` run at the root without `TEST_PROJECT` stops with an error that says to go through Nx, so an editor's Vitest extension that starts Vitest itself finds no tests; that wasn't tried. The generator rewrites the config only while it still equals what it would have written for the projects converted before. After an edit it prints the `PROJECTS` lines to add instead, which the reader's config may not read yet. With the old targets deleted it can't write the config again at all, and says so. Where `nx.json` registers `@nx/vitest`, the config is `vitest.ngp.config.mts` and the command names it, because that plugin loads every `vitest.config` it finds and this one throws without a project: a second review found Nx 24.1 unable to build its project graph after a conversion. Where the default stays and has options but no executor, the generator converts nothing, since Nx would pass those options to Vitest as flags. A third review found the same class of fault where projects have different defaults, where a default that stays adds `cache` or `dependsOn` the old target never had, and where a default is a list or a pattern. The first two are now compared target by target, as Nx resolves them, and the new target says away what it shouldn't get; the third stops the project. A test converts 400 generated workspaces in one run and in steps and compares every resolved target. A plugin the generator doesn't know keeps the default where it is, at the price of a longer `project.json`. Two settings that name the same folder from different projects, one as the project's own path and one from the workspace root, count as different and take a table line they don't need. Vitest's `projects` option, which could replace the environment variable, wasn't tried.

**Revisit when** a workspace needs both jsdom and browser projects under one target name, or when people run converted specs from an editor.

## 129. Delete the old target by default, and record in the Nx config what it was written from

*26 December 2026. Amends 127 and 128.*

**Decision.** The generator of [decision 127](#127-convert-unit-test-targets-with-a-generator-that-reads-angularjson-projectjson-and-nxjson) deletes each unit-test target it converts. `--keepLegacy` keeps it beside the new one as `<name>-legacy`, with its default in `nx.json` and a script in an Angular CLI workspace, which is what the generator always did before. So that a later run can still add a project, the one config of an Nx workspace ([decision 128](#128-in-an-nx-workspace-write-one-vitest-config-at-the-root-for-every-converted-project)) ends in comment lines that hold what the generator read: one line of JSON for what most projects set, and one for each project that differs. A later run reads those lines for the projects whose old target is gone, and takes a project that runs the generator's target without a line to run on what most set. It knows a converted project without its old target by what the conversion wrote: in an Nx workspace a target that runs the generator's command, in an Angular CLI workspace the `vitest.config.mts` in the project's folder, whose first comment names the project.

**Why.** The maintainer asked for it: a renamed target in 202 `project.json` files is something to clean up later, and version control already has what the old target said. Keeping stays one flag away for a team that wants both targets on the same sources for a while. The record is there because deleting broke converting one project first, the way the docs recommend to start: the settings of the projects converted before were read from their old targets on every run, and with those gone the config couldn't be written again, so every later project needed hand edits. The config's code can't be read back instead. A path written as `'zone.js'` is a package or a file of the project, and whether a tsconfig had `paths` shows only as one line for all projects. Only the projects that differ get a line, because that is what the config itself says: a project without an entry in its table runs on the common values. On the demo workspace that's two lines for 202 projects. It also fixes a case the kept targets never covered: a library added after the conversion with `"test": {}` used to count as a project whose old target was deleted, and stopped the config from being written again.

**Cost.** A config with machine-written comment lines at its end, one of them long. A reader who deletes them, or changes one into something the generator doesn't write, gets a config that stays as it is, and a report that prints what each new project set. The record is one more thing that has to agree with the config: the generator rewrites the config only while the file is what it would write from its own record. The projects aren't part of that comparison, so one that was deleted, moved or put back on its old target since doesn't make an unedited config an edited one. The first version compared against the projects, and an independent review found that deleting any project on the common settings stopped every later run from writing the config. That comparison leaves out what a formatter changes, blanks, quotes, brackets, trailing commas and semicolons, because the Angular CLI formats what a schematic writes and a commit hook with Prettier would otherwise have made every config an edited one after its first commit. In an Angular CLI workspace nothing records that a deleted target said `watch: false`, so a project converted alone gets a `test:<project>` script that watches once a second project joins. A project converted in an Angular CLI workspace is found by the comment at the top of its config: with that comment edited away the generator no longer counts the project in the `test` script it writes. A default in `nx.json` keyed by the builder's executor stays after the last target that used it is deleted, and the report names it, because a project the generator doesn't read may still run the builder. The 202 `project.json` files of the demo workspace match its authors' hand-written ones byte for byte only with `--keepLegacy`, since they kept the old targets.

**Revisit when** the record gets in someone's way, for example a formatter that rewraps comments, or when Vitest's `projects` option replaces the one config, which would put each project's settings where they can be read back.

## 130. Run specs in Vitest's vmThreads pool unless the config chooses

*26 December 2026*

**Decision.** Under Vitest the plugin's `config` hook sets `test.pool` to `vmThreads` when the user's config has `test.environment: 'jsdom'`. It leaves the pool alone in every other environment, and when the user's config sets `test.pool`, sets `isolate: false`, turns on browser mode, or the plugin's own `test.externalLibraries` is on. `--pool` on the command line still wins. The numbers 120 to 129 are taken by pull requests that were open when this was written.

**Why.** The maintainer's call, after comparing the plugin's test setup with Analog's, whose Vite plugin sets the same default (`@analogjs/vite-plugin-angular` 3.2.1). Vitest's default pool sets up the environment for every spec file, and with jsdom that is a new window per file: on paperless-ngx's 200 spec files the default pool took 31.5 seconds on a laptop and `vmForks` 10.2, and the runner runs under Cost say the same. The Testing page already told readers with a large suite to switch pools, which only helps the ones who read that far. The three exceptions are each a choice the default would undo. A vm pool gives every file its own context, so `isolate: false` means nothing in one. Browser mode has no pool. And a vm pool loads external modules past the loader hook `test.externalLibraries` links with ([decision 76](#76-under-vitest-let-node-load-angulars-libraries-and-link-them-in-a-module-hook-behind-a-switch)), where the plugin already stops with an error. The default stops at jsdom because that's where it was measured and where the repo's zone.js specs pass in a vm pool. The first version, for every environment, failed those specs on the server platform on CI's 4-core runner: `zone.js/node` patches `process.nextTick`, which the spec files of a worker share in a vm pool, and the second file a worker runs stops with "Zone is not defined". With one worker they failed in `vmThreads` and in `vmForks` in three runs of three, and passed in `forks` and `threads`. On happy-dom 21.0.4 they failed the same way in both vm pools and passed in `forks`. On jsdom they pass in both vm pools with one worker.

**Cost.** Less isolation than Vitest's default, without the user asking: spec files of one worker share a jsdom window, and Bitwarden's suite fails 279 of its 964 files that way in `vmForks`. A spec that sets `process.env.TZ` or calls `process.chdir()` fails in a worker thread. Vitest itself warns that vm pools can leak memory. So an upgrade can fail a suite that passed, and the way back is one line, `pool: 'forks'`, which the changelog and the Testing page give. `vmThreads` was picked over `vmForks`, which has no trouble with time zones, because it's what Analog's users already run on. Timed on GitHub's runners the same day, the two can't be told apart: against Jest on the same runner, paperless-ngx's specs ran 1.7 times faster in `vmThreads` and 1.6 in `vmForks`, and 1.6 times slower in `forks`; Ghostfolio's ran 4.1, 3.8 and 1.5 times faster. On paperless-ngx a vm pool's process tree peaked about a gigabyte higher, 3.36 GB against 2.60. The benchmark configs that compare against Jest now name `forks`, since that comparison is about a fresh jsdom per file. The plugin reads the user's config in the hook, so a pool set by another plugin's `config` hook later in the list isn't seen, and a spec file that names its environment in a `@vitest-environment` comment gets the pool of the config's environment.

**Revisit when** reports come in of suites that fail on the shared window or on a time zone, which would argue for `vmForks` at no measured cost, or when Vitest changes what its default pool sets up per file.

## 131. Copy assets with an option in angular.json's object form, emitted through the bundle

*27 December 2026. Amends 36.*

**Decision.** The plugin takes `assets`, a fourth option in angular.json's shape ([decision 36](#36-take-ng-builds-missing-options-as-plugin-options-not-from-angularjson)): an array of `{glob, input, output, ignore}`, the object form of the CLI's asset pattern, with `input` relative to Vite's root. The string form is an error whose message says how to write the entry. `vite build` emits each matched file into the browser bundle from a `generateBundle` hook with `order: 'post'`, placed ahead of the i18n plugin. The dev server serves the files from where they are, through a middleware ahead of Vite's own. The globs are matched by a matcher of the plugin's own. Under Vitest the option adds nothing.

**Why.** Decision 36 sent `assets` to Vite's `public/`, which covers what `ng new` generates and nothing else: one folder, copied whole, to the output's root. Apps that predate that default copy `src/assets` and `src/favicon.ico`, and many copy a package's files out of `node_modules` into a subfolder. Each of those needed a copy plugin of the app's choosing, and [decision 127](#127-convert-unit-test-targets-with-a-generator-that-reads-angularjson-projectjson-and-nxjson) names the option as what a generator for `build` targets is waiting for: a generator can't pick a copy plugin for someone.

The object form only, because the string form's output folder is the path below the project's `sourceRoot`, then below the project's root, then below the workspace's, and the plugin reads none of the three (decision 36: it never reads angular.json). Guessing `src` would be right for most apps and silently wrong for the rest. The object form says everything in the entry itself, so a generator that does read angular.json can write it, and a person can read it.

Through the bundle, and not with a copy in `writeBundle` or `closeBundle`, for three reasons. The i18n plugin already takes every file out of the bundle and writes it once per locale, so copied files reach each locale's folder with no code that knows about locales, which is what `ng build --localize` does with them. The hook sees what the build writes, so it can refuse to replace `index.html` or a chunk, where a copy onto disk would overwrite it. And a build with `build.write: false`, or a plugin that reads the bundle, gets the files too. `order: 'post'` puts the hook after the budgets plugin, which counts every `.js` and `.css` in the bundle: the CLI checks budgets before it resolves assets, so a copied script counts toward none there either.

Its own matcher, because the CLI matches with tinyglobby and picomatch, which are Vite's dependencies and not the plugin's, and pnpm doesn't let a package import what it doesn't declare. Node's `path.matchesGlob` doesn't match dot files, and the CLI copies them. The package has three dependencies, and a glob library for one option would be a fourth. One function decides whether a pattern takes a path, and the build's walk and the dev server's lookup both call it, so the two can't disagree about a file.

What an entry matches was read off `@angular/build` 22.3.2's `resolve-assets.js` and then checked against it: its `resolveAssets` and the plugin's walk listed the same files for seven lists of patterns over the test fixture, with symlinks, dot folders, the never-copied names and a missing `input` in it. The matcher agreed with picomatch 4.0.7 (`dot: true`) on 49,867 generated pairs of glob and path, after one disagreement, a glob ending in `/**/**`, was fixed. Both checks were run once by hand, with the CLI's packages installed outside the repo. The test file keeps a table of picomatch's answers.

Three places where the plugin doesn't do what the CLI does, each on purpose:

- A missing `input` warns. The CLI copies nothing and says nothing. A path left relative to the workspace root is the mistake a migration makes, and it would otherwise show up as a 404 in production.
- Two files for one output path are settled by a rule: the later entry wins, and a file the build writes always wins. The CLI writes its files 64 at a time with no check, so the answer there is whichever write lands last.
- A copied `.html` file isn't localized. The i18n plugin gives every `.html` in the bundle a `lang` and a `<base href>`, so the assets plugin tells it which files it copied.

**Cost.** About 600 lines, 200 of them a glob matcher that has to keep agreeing with picomatch on the syntax it reads, and that refuses the rest: an extglob or a leading `!` is an error, and a brace range such as `{1..3}` is read as written. Every copied file is read into memory and held in the bundle until it's written, and with i18n once per locale, as the public directory already is there. Every copied file is a line in Vite's build log. The dev middleware runs ahead of Vite's own, which is what keeps a copied script from being transformed, and also means it answers before Vite's host check and CORS middleware: it sends `server.headers`, and it serves only files an entry names. `vite build --watch` doesn't watch the files. In the dev server a copied file at a path the build would write is served, because nothing there knows what a build writes. Not tried on Windows.

**Revisit when** the generator for `build` targets shows which string entries real workspaces have, which would say whether reading `sourceRoot` is worth an option; when a report comes in of an app with enough assets that holding them in memory or logging them matters, which argues for copying on disk outside i18n builds; when Vite or Node ships a glob matcher that matches dot files, which would retire the plugin's; or when someone needs `followSymlinks`.

## 132. Convert a build and its dev server to one Vite config in the project's folder, with each configuration as a mode

*27 December 2026. Extends 127.*

**Decision.** The generator of [decision 127](#127-convert-unit-test-targets-with-a-generator-that-reads-angularjson-projectjson-and-nxjson) also converts a project's build target and the dev-server target that serves it, for the application builder and `browser-esbuild` under their `@angular/build`, `@angular-devkit/build-angular` and `@nx/angular` names. A project gets one `vite.config.mts` in its own folder, which is Vite's root, and an app gets an `index.html` there: the old target's page, with the global stylesheets and the entry module added. Every configuration of the build target is a mode of the config, and a setting that differs between configurations is an expression in `mode`. In Nx the new targets run `vite build` and `vite` through `nx:run-commands`, with one `command` per configuration. In an Angular CLI workspace the targets leave `angular.json` and the scripts in `package.json` are rewritten. `--targets=test` or `--targets=build` converts one kind, and a run without it converts both.

**Why.** The maintainer asked for it: the generator did the tests and left the build and the dev server to be moved by hand, from the 41 option rows of the migration page's table. [Decision 131](#131-copy-assets-with-an-option-in-angularjsons-object-form-emitted-through-the-bundle) gave it the one option it was waiting for. The generator knows a project's `sourceRoot`, so it writes the string form of `assets` as the object form the plugin takes.

One config per project, where the tests of an Nx workspace share one ([decision 128](#128-in-an-nx-workspace-write-one-vitest-config-at-the-root-for-every-converted-project)), because a build has things a test run doesn't: one root, one page, one output folder. Vite finds the config in its root, so `vite build` in the project's folder needs no flag and no environment variable, and an editor or `vite preview` finds it too.

Modes, because a mode is the only thing a Vite command line can switch. `vite build` runs in `production` and the dev server in `development`, which are the configurations a new app builds and serves, so the commonest app converts to commands without a flag. The default configuration's settings are also what any other mode gets: `vite build --mode nonsense` builds what `ng build` built, and doesn't fall through to a build with nothing set.

The page is copied and not moved. `ng build` adds the stylesheets and the entry to the page itself, so a page that has them would get them twice from the old target, and `--keepLegacy` needs the old target to keep working. Without the flag the old page is left for the reader to delete, since an `index` named by another target or a server is theirs to judge.

Refusing instead of approximating, as for tests: `loader`, `serviceWorker`, `subresourceIntegrity`, `appShell`, a prerender without a server and an option the generator has never heard of each stop the project. A build that drops its service worker passes a dry run and fails in production.

`scripts` and `deployUrl` stopped a project in the first version, and the maintainer asked why. Neither needs the plugin to grow: a script is a file to copy and a tag in the page, which the `assets` option and the generated `index.html` already do, and `deployUrl` is Vite's `experimental.renderBuiltUrl`. So both convert, with a line under `To check`. A script's tag carries `vite-ignore`, so that Vite neither warns that it can't bundle it nor rewrites its URL, and no `defer`: Vite moves the entry's tag to the head, where it would run ahead of a deferred script that `ng build` ran first.

**Cost.** The option list is a copy of the application builder's schema at Angular 22.3, with the same upkeep as the unit-test one. The refusals bite: of three open-source apps the generator was run on without writing, Kavita converts, Ghostfolio stops on `serviceWorker` and paperless-ngx on `loader`. Those two are options a person can work around in ten lines, and the generator makes them do it before it writes anything. No existing app was built from a config the generator wrote. A new one was, once by hand: `ng new` with Angular CLI 22.4.0-next.1 and a generated library, converted through the CLI's own `ng g`, then built, tested and served. That run found that `ng build` in a script wasn't read as the app's once a library was in the workspace. The tests build and serve three fixtures: an `ng new` app, an Nx app and an app on `@angular/ssr`.

What the reader gets differs from `ng build` in ways the report can only name. File names carry Vite's hashes whatever `outputHashing` said. Licenses go to `.vite/license.md`. A dev-server configuration that sets more than the build to serve loses the rest. A target without a default configuration, with a configuration named `production`, builds its bare options with `vite build --mode default`, which nobody would guess. With `--keepLegacy` an app has two pages to keep in step. In an Angular CLI workspace `ng build` and `ng serve` have no target left, and a script the generator can't read keeps calling them. A run without `--targets` now converts builds, where the same command converted only tests before.

**Revisit when** the plugin takes `loader` or writes a service worker's manifest, each of which lets the generator stop refusing it; when Angular's schema adds options; or when the Angular CLI gets a builder that runs a command, which would keep `ng build` working.

## 133. Leave a build alone while a target that stays reads it

*27 December 2026*

**Decision.** Before it converts a build or a dev-server target, the generator of [decision 132](#132-convert-a-build-and-its-dev-server-to-one-vite-config-in-the-projects-folder-with-each-configuration-as-a-mode) looks through every target of every project for an option that names it, and counts a `unit-test` target without `buildTarget` as naming its project's `build`. A target converted in the same run doesn't count. With `--keepLegacy` every reference is rewritten to the old target's new name. Without it, a reference from a builder of Angular's stops the build's conversion, and the report names the target and the flag. Three cases convert anyway: `extract-i18n`, with a note that points at `ngp-extract-i18n`; in Nx, an executor that isn't Angular's, with a note to check it; and `@nx/web:file-server`, which gets `staticFilePath`, the folder it used to read from the old target's `outputPath`. In Nx each converted target is written in full in its `project.json`, and `nx.json` keeps its defaults.

**Why.** Angular's builders don't run the target they name. They read its options. `@angular/build:unit-test` builds the specs with the `build` target's options, so with that target gone, or turned into a command, `ng test` fails, far from the generator that caused it. An Nx executor that only runs the target, as Cypress's runs `devServerTarget`, keeps working, because the new target has the old one's name. `@nx/web:file-server` runs the `serve-static` target of the test fixture's app, as Nx's app generator writes it, and without the special case that app stopped unless `--keepLegacy` was passed.

The whole target in `project.json`, where the test target of an Nx workspace is a default in `nx.json` ([decision 128](#128-in-an-nx-workspace-write-one-vitest-config-at-the-root-for-every-converted-project)), because builds differ by project in what a default can't hold: the output folder, the configurations, which configuration the dev server serves. The old default is keyed by the executor, and projects the generator left alone still run that executor.

**Cost.** `--targets=build` alone converts nothing for an app whose `unit-test` target stays, and the reader has to see the reason in the report. On the 707 library targets of [large-angular-vite-demo](https://github.com/push-based/large-angular-vite-demo), read without writing, 201 were left for it: their kept `test-legacy` target reads `build`. With `--keepLegacy` all 707 were planned. The search reads options whose value is `project:target` or `project:target:configuration`. A target that names the build in another shape, inside a command string for one, isn't seen. The note for an Nx executor asks the reader to check what the generator can't. `dependsOn: ["^build"]` is carried over as it was, though an app on the plugin compiles its libraries from source and may no longer need them built first. With `@nx/vite/plugin` registered, Nx infers targets from the new config as well, and what wins wasn't tried.

**Revisit when** the note for Nx executors turns out to hide a break, or when `dependsOn` on library builds costs people time they can measure.

## 134. Convert an ng-packagr target only where the running plugin has a library build

*27 December 2026*

**Decision.** The generator converts a build target that runs ng-packagr (`@angular/build:ng-packagr`, `@angular-devkit/build-angular:ng-packagr`, `@nx/angular:package`, `@nx/angular:ng-packagr-lite`) to `ngp({library: true})`, with the target's `tsConfig` by mode, and adds `rolldown-plugin-dts`. It does so only when the plugin it's part of has a library build ([decision 135](#135-build-libraries-with-ngps-partial-mode-in-ng-packagrs-layout)), which it finds out when it runs: by whether the package has the library build's module. Elsewhere it leaves the target, and the report says the library build comes with the plugin for Angular 22.4. `@nx/angular:ng-packagr-lite` converts with a note under `To check`. `@angular/build:library` and `@nx/angular:library` don't convert.

**Why.** The maintainer's rule: an app converts on every release, a library only where the library builder is. The library build needs ngp's partial compilation mode, which Angular has from 22.4. Looking at run time keeps one source for the generator on `main` and on `22.3.x`, so the app conversion cherry-picks to `22.3.x` whole, and the library conversion turns itself on in whichever release first carries the library build. A version comparison would have to be right about prereleases, and wrong the day a library build is backported.

The config says almost nothing, because the library build reads `ng-package.json` and the library's `package.json` itself. `lib.styleIncludePaths` is the exception: the library build doesn't read include paths from that file, so the generator writes them as Sass's `loadPaths`.

`ng-packagr-lite` converts, though the app that consumed its output no longer needs it, because leaving 707 targets on a builder next to 707 converted test targets is the half-migrated workspace the generator exists to end. The note says what changed: the target writes the whole package now.

**Cost.** The library build landed on `main` while this was in review, released as `22.4.0-next.2.5`, so the conversion is on there and off on `22.3.x`. One library is built from a converted target, in the Nx fixture, through Nx 23.3's CLI: one component with a Sass stylesheet. An Angular CLI library's config is read back in a test and not built. The library build looks for a tsconfig in Vite's root, so for a target that names none the generator names the one beside `ng-package.json`, or leaves the choice to the library build when the project's folder has one. A converted `ng-packagr-lite` target does more work than the old one for output nothing may read, and `dependsOn: ["^build"]` on the apps still runs it. Whether to drop such targets instead is the reader's call, and the generator doesn't make it. A library on `@angular/build:library` stays on its builder, with a reason. The refusal's text names Angular 22.4, which is wrong the day a library build lands anywhere else.

**Revisit when** a workspace with hundreds of `ng-packagr-lite` targets has timings for the converted ones, or when the library build reads `exports`, which would let `@angular/build:library` convert.

## 135. Build libraries with ngp's partial mode, in ng-packagr's layout

*27 December 2026. 131 to 134 are taken by open pull requests.*

**Decision.** Supersedes [decision 55](#55-compile-apps-not-libraries). With `library: true`, `vite build` builds an Angular library. It's Vite's library mode with one plugin in it (`library.ts`), which compiles each module with ngp's `compilationMode: 'partial'`. TypeScript emits the declarations from ngp's output, `rolldown-plugin-dts` flattens them, and the manifest is written by ng-packagr's rules (`library-package.ts`). The layout is ng-packagr's, file for file: `fesm2022/<name>.mjs`, `types/<name>.d.ts`, and a nested `package.json` per secondary entry point. So are the inputs: `ng-package.json` and the library's `package.json`. The app's plugins are left out of a library's `vite build`, and in the dev server and under Vitest `library` does nothing.

**Why.** Decision 55 said to look again when ngp grows a partial compilation mode, and it did: upstream between 25 November and 5 December 2026, so it's in the ngp built from Angular `22.4.0-next.2`. On the seven modules of a small library, its output had the same tokens as `ngc`'s in partial mode. That makes a library build the app's build with another mode and another bundler config, not a second compiler. The layout and the config file are ng-packagr's because every Angular consumer, and Nx, already expect that package, because a library can switch builders without moving a file, and because it lets anyone diff the two outputs, which is the best test this has. `rolldown-plugin-dts` is what ng-packagr flattens declarations with, on the Rolldown Vite already brings. Declarations come from ngp's output and not from the source because a consumer's compiler reads a component's selector and inputs from the type of its `ɵcmp` field, which only the compiled module has. It's a plugin of its own, not branches in the app's, because nothing the app's build adds belongs in a package: the linker, the optimizer, HMR code, budgets, scoped styles.

**Cost.** A second build path, with ng-packagr's manifest rules copied by hand. When ng-packagr changes one, this keeps the old one and nothing fails. One more optional peer, held at `^0.30.0` because `0.31` needs Rolldown `^1.5.0` and Vite 8.3.4 brings 1.2.14. It's on next only: a 22.3 release can't have it. It rests on a compile mode with one spec file upstream, and here on one fixture library and a second one with `@defer`, host directives and i18n messages, each compared with ng-packagr `22.4.0-next.0` once, by hand. The test checks the layout and the contents and builds an app against the package, but doesn't run ng-packagr. Known gaps: an import cycle between an NgModule's component and a component its template uses builds without `NG3003`; `url()` in styles isn't inlined; `ng-package.js`, `lib.cssUrl`, `lib.styleIncludePaths` and `lib.sass` aren't read; there's no output cache. `--watch` writes the old template or stylesheet after an edit to one. Untried: Windows, Nx's executors. The manifest differs from ng-packagr's in one place on purpose: no `tslib` dependency, because these bundles don't import it.

**Revisit when** Angular's compliance suite runs ngp's partial mode, which is when the docs can stop telling people to compare with ng-packagr first; when ng-packagr builds on ngp itself; when Vite brings a Rolldown that `rolldown-plugin-dts` `0.31` accepts; or when the first real library shows a difference.

## 136. Write the service worker manifest with Angular's generator, after each browser and server write

*28 December 2026.*

**Decision.** The plugin takes angular.json's `serviceWorker`, a path to `ngsw-config.json` relative to Vite's root, or `false`. `vite build` writes `ngsw.json` with `Generator` from `@angular/service-worker/config`, the class `@angular/build` calls, over a file system that lists and hashes (SHA-1) what's on disk in the browser folder, and copies `ngsw-worker.js` and `safety-worker.js`, the second also as `worker-basic.min.js`. It runs in `writeBundle` with `order: 'post'`: on the browser build, and with `ssr` again on the server build, after prerendering. The manifest's `index` is set to the build's page, `index.html`, or with `ssr` `index.csr.html`, a copy of the browser build's page made before prerendering, as `@angular/build` sets it. With `i18n` each locale's folder gets its own, with the locale's path in the base href. `@angular/service-worker` is an optional peer. The `convert` generator carries the option over: a path as it is, the application builder's `true` as `src/ngsw-config.json`, and browser-esbuild's `true` as `ngswConfigPath`. Without `ngswConfigPath` that builder hands the application builder no config and builds no worker, so neither does the converted config.

**Why.** The manifest's format is the worker's contract, and it changes with the worker: calling the package's own generator keeps the two in step, and the app installs the package anyway to register the worker. Hashing what's on disk, not the bundle, is what lets the manifest list what other plugins write outside the bundle: prerendered pages, and the files the assets and i18n plugins emit. `buildApp` would have run once after every environment, but in watch mode Vite's `build()` resolves before the first write, so a manifest written there is missing or stale; `writeBundle` runs after every write, including each rebuild. `index.csr.html` is what the CLI's worker answers navigations with when there's a server, and it has to be the page before prerendering, or every route would start from the prerendered `/`.

**Cost.** With `ssr` the manifest is generated twice per build, the first time without the prerendered pages. It lists what's on disk, where `@angular/build` lists what the build wrote: a file kept from an earlier build (`emptyOutDir: false`) is in it, and the plugin has to leave out its own four files and, for a locale at the root of the outDir, the other locales' folders. A `base` that is a full URL counts for its path, and one on another origin is untried. A plugin that writes into the browser folder in its own `writeBundle`, after this one, leaves its file out of the manifest. Two differences from `ng build` are left to the user: Vite's `modulepreload` links stay, where the CLI turns them off by default with a service worker, and the globs `ng add @angular/pwa` writes for scripts and styles (`/*.js`, `/*.css`) match nothing in Vite's `assets/` folder; the docs and the generator say so rather than change the user's config. Checked by the repo's tests (hashes against disk and against `vite preview`, the base, i18n, prerendered pages, watch) and once in Chromium, where the worker installed and served the app offline. Not tried on Windows.

**Revisit when** `@angular/service-worker` changes what `Generator` takes; when Vite's builder awaits the first write in watch mode, which would allow one write after every environment; or when someone measures `modulepreload` against the worker's prefetch and finds a reason to turn the links off by default.

## 138. Find the files with NgModules first, so the dev server analyzes only what the page asks for

*30 December 2026. 136 and 137 are taken by open pull requests.*

**Decision.** The native engine is built from a crate of ours, `toolchain/engine`, that depends on Angular's `ng-analyze`, exports its N-API classes unchanged, and adds two things: `ProgramFiles` and `analyzeFiles`. `ProgramFiles` follows the program's imports from the tsconfig's files with the analyzer's own resolver, parses each file for its imports only, and lists the files that import `NgModule`, in the order the analyzer would reach them. In the dev server, and under Vitest when there are entries, the plugin makes that list the analyzer's entry points with its public `setEntryPoints`, before anything is analyzed, and again after an edit that changes it (`program-files.ts`). What was read is recorded in Vite's cache directory with each file's and folder's times, size and inode. `analyzeFiles` analyzes a list of files on the engine's threads, for the type-check. One-shot builds, `vite build --watch`, library builds, Windows and the wasm engine keep the tsconfig's entry points.

**Why.** For the first directive or pipe, the analyzer builds a map from every class to the NgModule that declares it, and analyzes the whole program for it. On large-angular-vite-demo, 23,256 files of which the start page needs about 600, that was a large part of a restart and most of the dev server's memory. The entry points decide three things in the analyzer: which files are searched for NgModules, in what order, which settles which of two NgModules wins, and the graph it looks for import cycles in. It only looks for a cycle from what an NgModule declares, and the NgModule's file reaches that. A class counts as an NgModule only when the decorator is imported from `@angular/core`, so a file without that import can't change any of the three, and listing a file too many changes nothing either.

One library, because the alternatives cost more. A second `.node` would carry the parser and the resolver twice and need every place that builds, uploads and bundles the first one to know about it. A walk in JavaScript would have to answer as ngp's resolver does with another resolver, on `paths`, `exports`, barrels and `.js` specifiers, and a wrong answer is a component without its scope. Angular's source stays as it is: the crate is a consumer of it, as `ng_analyze.node` was.

`analyzeFiles` is there because the first version made the first type-check slower. When the tsconfig selects the whole app, the check asks for every file's block, and the pass over the program that used to have run by then no longer had, so each file was analyzed on Node's thread. The analyzer's `request_metadata_core` runs such a request on its own threads and restarts it after an edit.

**Cost.** Code that has to agree with ngp's `extract_imports` and has nothing but tests to hold it there. An import it misses hides an NgModule, and that NgModule's components compile without their scope, with an error at best. So it was compared: metadata, code, diagnostics and type-check block of every file, with the change and without, on OpenProject, where 332 files hold a class an NgModule declares, paperless-ngx, Squidex and large-angular-vite-demo, 23,256 files, without a difference. The test repeats it on a small app through edits, new and deleted files. The record is one more cache that could go stale: a file changed within two seconds of being read isn't recorded, and an edit that keeps size and modification time is still seen by its change time, but a file system that reports neither honestly would fool it. The native engine grew by 0.5 MB, 7%, on macOS arm64. The crate builds in CI on every platform, and the change was tried by hand on macOS only. The plugin reads the engine's object from a field of ngp's `NapiAnalyzer` that TypeScript calls private; if it's gone, the type-check is slower and nothing else changes. An app whose tsconfig `include`s everything keeps the faster start, and holds as much memory as before after its first type-check. No runner has timed any of this yet.

**Revisit when** ngp finds NgModules without analyzing the program, or lets its map be built from a list, which would delete all of this; when a runner's numbers are in; when someone can check it on Windows; or when a component loses its NgModule's scope in the dev server only, which is what a mistake here looks like.

## 139. Hold a template update only when it needs the class to change, and check types once the page is back

*30 December 2026. 136 to 138 are taken by open pull requests. Narrows 48, and changes 53 for checks after an edit.*

**Decision.** Two waits after an edit now depend on what the edit does.

A template update goes out at once if every member it reads is named in the class the page has. The plugin finds the members in the update module ngp generated (`ctx.count`, `ctx_r1.count`) and looks for each name among the words of the class file the browser last loaded. An update that reads any other name waits as before, until 50 ms after the template was written. Before either is sent, the plugin checks again that the class on the page is the latest one on disk, as in [decision 35](#35-hold-a-template-update-only-while-the-pages-class-is-out-of-date), and makes the update again if the class changed in place meanwhile.

A type-check after an edit starts once 200 ms have passed without another edit and the server has been quiet for 100 ms, or 2 s after the 200 ms at the latest. It used to start 300 ms after the edit.

**Why.** On an app of 26,000 modules, on five GitHub runners with four cores and three sessions each, with `typeChecker: 'tsrs'`: a template edit went from 67 to 23 ms until it's on the page, and an edit of a component's class from 1,011 to 730 ms. The two versions ran on different runners, and the second five were slower: a cold start took 16.6 s there, against 12.5 s. So the class edit gained more than that shows. Runs 52813855475 and 52822143526 of the `bench-full-build` workflow, on the branch `bench/full-send-refresh`.

The 50 ms are there for one case: a save that writes the template and then the class, where the template uses something only the new class has. Its update would throw on the page's class, and the page would reload after an error. A template that only reads what the class already names can't fail that way, and that's nearly every template edit. Reading the names from ngp's output, not from the template, leaves the parsing to ngp.

The type-check takes every core it can get. After an edit that reloads the page, 300 ms falls inside the reload on a machine with four cores.

**Cost.** A name can stay while its meaning changes: a save that turns `count` from a signal into a number, template first, can show the wrong value or an error for the moment until the class's reload. The check of the class on disk right before sending leaves only the milliseconds between the two writes for that. A word in the class file that isn't a member counts as one, with the same effect. A template that reads a structural directive's own context (`ctx.ngIf`) waits without needing to. A type error after an edit that reloads the page is reported as much later as the reload runs past 200 ms, and up to 2 s later in an app that always has a request open, such as an event stream.

**Revisit when** `.ts` edits can be applied in place. Then one update can carry both files, and nothing has to wait.

## 140. Keep TypeScript and compiler-cli out of the dev server

*30 December 2026. 136 to 139 are taken by open pull requests.*

**Decision.** The dev server reads the tsconfig in a child process that exits (`tsconfig.ts`), decides whether an edit can be applied in place with Vite's parser instead of TypeScript (`hmr-candidates.ts`), and loads the linker, the library build and TypeScript itself only when something calls them. One reader serves the compilers and the type-check, and reads again when a file of the tsconfig's `extends` chain changes or a file is added or deleted. A build, Vitest and `entryOnlyTsconfig: false` read the tsconfig in their own process. This changes how [decision 23](#23-update-inline-templates-and-styles-in-place-with-the-clis-rules) compares an edit, not its rules.

**Why.** ngp needs `@angular/compiler`, but not compiler-cli, and compiler-cli brings TypeScript. The plugin loaded both to answer a few small questions, and held them all day. On the marketplace demo (26,000 modules, warm start, macOS, two runs each) the server's process took 2,000 MB before and 1,930 after. A worker thread was tried for the tsconfig and gave none of the memory back. The edit comparison now runs before the plugin asks for the file's metadata, so an edit that reloads the page doesn't wait for the file's analysis.

**Cost.** Starting the child takes about 40 ms longer than reading in process, beside the analyzer's own start and off the main thread. If it fails, the plugin reads in process, so a broken tsconfig reports what it did. A file Vite's parser rejects reloads the page, where TypeScript's would have compared what it could parse. A start with no cache still loads compiler-cli, to link the libraries it pre-bundles.

**Revisit when** the analyzer hands out the options it reads from the tsconfig, which would leave the child only the type-check's list of files.

## 141. Ask once per page for the updates it missed

*30 December 2026. 136 to 140 are taken by open pull requests.*

**Decision.** Angular's HMR code ends each component with `X_HmrLoad(Date.now())`, which imports the component's update module as the component loads. The plugin puts a condition in front of that call: the component's id is on the page's list of pending updates. The list is a client module, `/@ng/pending-updates`, that every compiled component imports. It runs before them, and sends one websocket message. The server answers with an `angular:component-update` event for each update it holds, the same event an edit sends ([component-updates.ts](../packages/vite-plugin-ngp/src/component-updates.ts)).

**Why.** The CLI's dev server needs the call at load, because it doesn't compile a component again after a template edit. This plugin does, and drops the update it held when it does, so the module was empty on nearly every request. The start page of [large-angular-vite-demo](https://github.com/push-based/large-angular-vite-demo) sent 65 of them, a tenth of its requests, on every load and on the reload that shows a class edit. The call can't go altogether: a template saved after the browser fetched the component, and before the component listens for updates, would be lost. On a first load that gap can be seconds. The answer to the question arrives as an ordinary update event, so there's no race between the list and the listeners. A component that's running by then hears the event, and one that isn't finds its id on the list.

**Cost.** The plugin rewrites one expression in ngp's output, found by its shape. If Angular changes that shape, the pattern matches nothing and each component goes back to its own request: slower, and still right. A test in `component-updates.test.mjs` fails then. The module's lines stay where they were, so the source map holds.

**Revisit when** ngp has an option to leave the call at load out, or emits a different one.

## 142. Hand each declaration over once, and compile again only what an edit can change

*31 December 2026. 136 to 141 are taken by open pull requests.*

**Decision.** Two things for apps built from NgModules, both in the dev server and on the native engine. The engine numbers the declarations in a component's scope by a hash of everything in them and sends each one to JavaScript once (`Declarations`, [scopes.rs](../toolchain/engine/src/scopes.rs)). And after an edit to a `.ts` file, the plugin compares the metadata of each file the analyzer calls stale with what that file was last compiled from, and leaves it in Vite's module graph when nothing its output is made from has changed (`affected`, [compiler.ts](../packages/vite-plugin-ngp/src/compiler.ts)).

**Why.** ngp gives a component everything its NgModule can see. In OpenProject that's 90,000 declarations over the app's files, of which 2,800 differ, and turning them into JavaScript objects cost more time than the analysis and most of the memory. The same scope is why an edit was slow there: the analyzer reports a file whose result differs in any way, the position of a class is part of the result, and so a method added to one component made 303 modules stale. Their output came out the same. On a Mac, two runs each, serving all 1,465 modules of OpenProject's start page went from 11.6 s to 7.0 s cold and from 8.0 s to 6.3 s warm, with 4.6 GB after a cold start instead of 6.6. A class edit took 8.6 s until every module was served again and takes 1.1 s.

What counts as unchanged is what the output cache already goes by: the metadata without ids and spans. Two lists would have drifted apart. The slots of the components a template uses are the one input that isn't in it ([design.md](design.md)), so a changed template in the edited file invalidates everything, as before. One thing came out of both: the names of a class's public methods, of which Angular's compiler asks for the three that make a form control.

**Cost.** The metadata of every module served is kept, to compare with. It's mostly the shared declarations. A mistake here is a module that stays as it was after an edit, until the next restart, so the test compares every file the plugin keeps with what a new compiler makes of it: code, map, diagnostics and type-check block. Another reads Angular's compiler for public methods it asks for. ngp compares metadata as JSON after an edit, so a shared scope has a `toJSON` that gives its numbers instead of a megabyte, and code that wants the declarations as JSON has to copy the array.

**Revisit when** the analyzer leaves positions out of what it compares, or hands out scopes by reference, which would delete one half or the other; or when Angular's compiler reads something else a declaration has.

## 143. Compile a build's program on threads, before Vite asks for it

*31 December 2026. 136 to 142 are taken by open pull requests.*

**Decision.** `vite build` on the native engine, with four cores or more, compiles the program its entries import as soon as it starts, on worker threads that share one analyzer, and the transform hook hands out what's ready ([build-ahead.ts](../packages/vite-plugin-ngp/src/build-ahead.ts)). In a program of over 1,000 files the compile, the type-check and the bundling run one after the other. This supersedes [decision 117](#117-analyze-a-builds-program-on-the-analyzers-threads-ahead-of-the-transforms) where it applies.

**Why.** ngp generates code in JavaScript, and Vite's hooks run on Node's main thread, so most of a large build was one core's work. The modules don't need each other's output, only the analysis. Vite also learns of a module only once it has parsed the one that imports it, while the tsconfig names the program from the start.

- **One analysis, not one per thread.** An analyzer per thread would analyze the program once per thread and hold it as often. ngp's `Analyzer` can't cross threads because Node ties the object to the thread that made it, not because of the analyzer, whose methods the engine's own threads call all the time. So the crate from [decision 138](#138-find-the-files-with-ngmodules-first-so-the-dev-server-analyzes-only-what-the-page-asks-for) wraps it. Angular's source stays as it is.
- **One after the other, not side by side.** Rolldown reads the whole program within half a second of being let at it and holds it to the end. Bundling beside the compiler and the check was tried and takes the sum of their memory. The compiler and the check keep the cores busy by themselves, so in a big program little is lost. A small one has neither problem and isn't held back.
- **Half the cores, and a thread per 500 modules.** The first version started a thread per core. Raced on one 4-core runner per app ([run 52904048864](https://github.com/push-based/vite-plugin-ngp/actions/runs/52904048864), medians of 5 builds), that was slower than two threads in every one, and slower than none in two. A thread loads Angular's compiler and runs it cold, which only a long queue pays back. All four columns also had libraries linked on two threads of their own, tried in the same run and dropped ([decision 144](#144-give-the-library-passes-only-what-they-need)). On a demo app of 10,600 modules four threads were 3% faster than two (45.5 s against 46.8 s), too little to give up the rest for.

  | App (TypeScript files) | No threads | 1 | 2 | 4 |
  |---|---|---|---|---|
  | paperless-ngx (250) | 8.29 s | 7.85 s | 7.84 s | 8.42 s |
  | squidex (546) | 7.93 s | 7.00 s | 7.21 s | 7.95 s |
  | kavita (914) | 8.84 s | 8.00 s | 7.83 s | 8.44 s |
  | super-productivity (1,597) | 12.56 s | 11.18 s | 10.64 s | 11.12 s |
  | bitwarden (5,128) | 28.72 s | 25.41 s | 23.82 s | 24.74 s |

- **Give the memory back, not only free it.** The analysis is freed before bundling, but glibc keeps each thread's freed memory for that thread, and the engine's threads never ask again. `malloc_trim` after closing took OpenProject's peak from 4.9 to 3.4 GB, bitwarden's from 4.8 to 4.0, super-productivity's from 2.7 to 2.5 and squidex's from 1.8 to 1.7, with build times within 2% either way ([run 52912389024](https://github.com/push-based/vite-plugin-ngp/actions/runs/52912389024), medians of 5 builds). Another allocator, such as mimalloc, was the alternative, and is a dependency for what one call does.
- **Both bundles from one compile.** A build has no HMR code, so the browser's and the server's modules come out the same.

Bundling the browser and the server at once was tried too: 2 s faster on a 16-core laptop, with 2 GB more. That's left alone.

**Cost.** Worker threads load Angular's compiler each. A plugin that changes a module before this one makes it compile twice, and a changed component has the types checked twice. The program is what the tsconfig and the entries say, so a module only Vite knows of, such as a virtual one, is compiled by a compiler of its own, as before. `SharedAnalyzer` calls ng-analyze below its N-API surface, so a new Angular commit can break its build, which is where it would show. The threads write an entry of the output cache in place, without the rename: on a Mac, 10,000 entries of 12 kB took 1.0 s instead of 2.5 s. A torn one doesn't parse, and is a miss.

**Revisit when** ngp generates code in Rust, or compiles on threads itself; when someone can measure it with two cores; or when Windows paths ([windows-paths.ts](../packages/vite-plugin-ngp/src/windows-paths.ts)) are translated for the shared analyzer.

## 144. Give the library passes only what they need

*31 December 2026.*

**Decision.** Three things the linker and the build optimizer did for nothing are gone. The linker imports `@angular/compiler-cli/linker` alone, with a logger of the plugin's own, so linking loads no TypeScript. A build that emits no source maps makes none for a library, as [decision 116](#116-run-the-build-optimizer-on-an-app-module-only-when-it-has-something-ngp-doesnt-mark) did for the rest. And the optimizer is two plugins, one for libraries and one for the app's modules, each with a filter Rolldown can run by itself.

**Why.** `@angular/compiler-cli`'s main entry is there for a logger and a file system. It takes 111 ms and 84 MB to load, against 10 ms and 6 MB for the linker's own (Node 26 on a Mac, three runs, the same each time). The file system is for following a library's own source maps, which the plugin has turned off. Rolldown copies a module's code into a JavaScript string for each hook that takes it, on the main thread that every other plugin shares, and the optimizer took every compiled module of the app to return null for most. Together it's 0 to 3% of a full build and 0 to 2% of a repeated one on five real apps ([run 52911752321](https://github.com/push-based/vite-plugin-ngp/actions/runs/52911752321), medians of 5 builds): little, but it's less code run, not more.

Linking and optimizing on worker threads was tried first. On a 4-core runner it gained nothing on four of five real apps and 3% on the fifth ([run 52904048864](https://github.com/push-based/vite-plugin-ngp/actions/runs/52904048864)), for up to 170 MB.

**Cost.** The linker gets `undefined` for its file system. If Angular starts reading files with `sourceMapping` off, linking throws, and the linker's tests catch it. Entries without a map have a cache key of their own, so a build with maps and one without link a library once each.

**Revisit when** `@angular/compiler-cli/linker` exports a logger, or the linker takes neither.

## 145. Answer Vite's scan for packages from the program the engine has read

*31 December 2026*

**Decision.** In the dev server a Rolldown plugin sits among the ones Vite's dependency scan runs ([dependency-scan.ts](../packages/vite-plugin-ngp/src/dependency-scan.ts)). For a TypeScript file of the program it returns the imports the engine couldn't follow, as `import` lines, and no code. The engine reads them in the pass that finds NgModules (decision 138), and decides for each import whether it's still there once the types are gone ([loads.rs](../toolchain/engine/src/loads.rs)). Everything else is Vite's: it resolves each import from the file it's in, and picks what to bundle. The plugin also adds the entry points of its own that a library's main file re-exports, and the app's `polyfills`, which it imports itself when it serves an entry module, so no source names them.

**Why.** Before it can bundle a page's packages, Vite reads and resolves every file the app imports, on the thread that also serves the page, and the engine has just done the same on all cores. Raced on GitHub runners with 4 cores, one per app ([run 52924521189](https://github.com/push-based/vite-plugin-ngp/actions/runs/52924521189), medians of 5 first paints from an empty cache), with the output cache of the next decision in the last two columns:

| App | Before | Without the scan | With it |
|---|---|---|---|
| kavita | 5.05 s | 5.07 s | 3.91 s |
| paperless-ngx | 5.64 s | 9.80 s | 5.05 s |
| bitwarden | 9.07 s | 11.96 s | 7.17 s |
| squidex | 3.03 s | 3.14 s | 2.97 s |
| openproject | 13.00 s | 13.18 s | 12.88 s |
| super-productivity | 18.36 s | 20.68 s | 19.64 s |

The last three spread by more than they differ. The slow middle column is Vite bundling every package a second time, because it learns of one late: whether the page waits for that is a matter of timing, and polyfills were always late, since the plugin imports them itself. That's why this comes before the output cache. On a demo app of 26,000 files a cold start went from 10.9 to 4.0 s, in two runs. Listing the packages ourselves in `optimizeDeps.include` would skip the crawl too, but it would replace Vite's choice of what's a package with our copy of it. On OpenProject, Squidex and Paperless the scan names the same packages and the same files as Vite's own, 147, 40 and 66 of them, apart from the re-exported entry points it adds.

**Cost.** Whether an import survives is worked out twice, by Oxc's transformer in Vite and by our copy of its rule. A wrong "no" means a package found late, which costs a reload and nothing else; a wrong "yes" bundles a package nobody loads. The plugin recognises the scan by the names of Vite's own plugins, which start with `vite:dep-scan`. If Vite renames them, the scan goes back to crawling. The record of the program is larger, and reading it takes about 25 ms more on 26,000 files.

**Revisit when** Vite's scan resolves imports natively, or has an API for a list of them.

## 146. Let a restarted dev server read the output cache

*31 December 2026. Changes 66, which kept the dev server out of it.*

**Decision.** The dev server keeps ngp's output for a module in the output cache and reads it on the next start, by the same key as a build. Four rules are its own. An entry's key is made and written once nothing has been asked of the server for three seconds ([keep-when-quiet.ts](../packages/vite-plugin-ngp/src/keep-when-quiet.ts)), and what isn't written when the server closes is dropped. A server looks nothing up until one with the same plugin, Angular and options has written an entry. A module that was edited since the server started isn't written. And the scope an NgModule's file sets for its components with HMR isn't in the entry: it's worked out each time and added.

**Why.** [Decision 66](#66-reuse-compiled-output-between-builds-and-test-runs) left the dev server out because a restart painted in 0.57 s on a generated app. A real start page compiles more: on GitHub runners with 4 cores, one per app, the first paint after a restart took 2.54 s instead of 4.24 on paperless-ngx, 1.63 instead of 2.34 on squidex, 1.93 instead of 2.83 on kavita, 7.08 instead of 10.59 on openproject, 12.25 instead of 14.58 on super-productivity, and 6.96 instead of 7.32 on bitwarden, whose own Tailwind takes most of it ([run 52924521189](https://github.com/push-based/vite-plugin-ngp/actions/runs/52924521189), medians of 5). The first version made each key as the module was asked for and wrote the entry right after, and cold starts got slower for it, Bitwarden's from 11.8 to 14.5 s ([run 52915257536](https://github.com/push-based/vite-plugin-ngp/actions/runs/52915257536)). Hence the wait. An HMR update doesn't need the module to have been compiled in this process, since ngp makes it from the file's metadata.

**Cost.** The key is still the whole risk, now with a page in front of it instead of a bundle. The scope code is the one input it lacked, and a test changes a scope between two starts. A key made seconds after the compile could also describe a template that was saved in between, so an entry is left out when a file its key reads has changed since the compile, by `ctime`. A developer's cache now holds dev entries next to the build's, because HMR code is another output. It grows by one entry for each file that changed between two starts, and still nothing prunes it.

**Revisit when** the cache needs pruning, or ngp can start without loading Angular's compiler, which a start that finds everything in the cache has no use for.

## 147. Record where each import led, and read the program as the dev server starts

*31 December 2026. Changes 138, whose record held only what each file imports.*

**Decision.** The record of the program ([record.rs](../toolchain/engine/src/record.rs)) also says which file each import led to, and everything that decided it: the names each folder was asked for, folders that weren't there, links, and the tsconfigs and package.jsons that were read. A start looks at whether all of that is still the same. If it is, it takes the whole program from the record and reads again only the sources that changed, up to 200 of them. If anything else changed, it follows the imports as before. The dev server opens its compiler in `configureServer`, not at the first module. The read comes before everything else there, since it needs only the engine and runs on its threads while Node loads Angular's compiler. And the plugin leaves its generated tsconfig alone when it already says the same.

**Why.** Every start resolved every import again, on eight threads, with the folder listings from the record. On large-angular-vite-demo, 26,000 files, that took 204 ms on a laptop, and looking at the times takes 34 ms. The page's first module waited for it. The tsconfig matters because the plugin wrote it anew on each start, and a record that depends on it was stale every time. All of it is small. On that app, on a laptop, the first page of a cold start came in 1,965 ms instead of 2,241. On GitHub runners with 4 cores, six open-source apps showed no difference ([run 52924521189](https://github.com/push-based/vite-plugin-ngp/actions/runs/52924521189)).

**Cost.** One more way to be stale: a file or folder that decides where an import leads and isn't in the list. The list is made by the file system the resolver reads through, which notes every question it's asked, so there's no second copy of the resolver's rules. Files that come and go in a folder without a name any import asked for don't count, or a log file would cost the whole gain. Tests change a package's `exports`, a link, an extended tsconfig, and folders that appear and disappear between two starts. A dev server that's never asked for a page now reads the program too.

**Revisit when** a component loses its scope after a restart and gets it back once the cache is deleted.

## 148. Keep what each module of a build followed from

*31 December 2026. Adds to 66, whose key needs a module's analysis.*

**Decision.** A build on threads keeps, for each module, a hash of every file its compiled output can follow from, and the next build compiles only the modules whose hash differs ([kept-program.ts](../packages/vite-plugin-ngp/src/kept-program.ts)). The engine makes the hash from the imports it reads anyway ([closures.rs](../toolchain/engine/src/closures.rs)). Of an imported file it takes an outline, not the text: comments, layout, function bodies, templates and styles are left out ([outline.rs](../toolchain/engine/src/outline.rs)).

**Why.** A repeated build with every module in the output cache still analyzed the whole program and made every key, to learn that nothing had changed. On large-angular-vite-demo, 26,000 files, that was 17.5 of 43 seconds on a GitHub runner with 4 cores. With this decision a build after an edit to one page of it takes 48% of a full build's time, where it took 63%. Six open-source apps gain less, 2 to 23% with nothing changed ([run 52935737889](https://github.com/push-based/vite-plugin-ngp/actions/runs/52935737889)).

The first version hashed the whole text of imported files. In OpenProject, whose files import each other in large cycles, any edit then changed hundreds of modules. With outlines, an edit to a comment, a method's body or a style changes one or two.

**Cost.** This is a second list of what a compile depends on, next to the output cache's key, and a hole in it is worse: stale code, without an error, until something else changes. So the rules err on the side of compiling. What the analyzer evaluates in another file is kept in the outline: bodies that are one `return`, and constructors, where it looks for signals. A `templateUrl` that isn't a plain string gives the module no hash at all. An NgModule's file counts for every class that may be declared somewhere, whether or not this module declares it. To look for holes, a script made random edits to OpenProject, Squidex and Paperless and compared each module's metadata before and after: in 4,174 edits, no module changed while its hash stayed. Another compared 39 whole builds after edits with clean ones, and they were identical. If Angular's analyzer starts reading something new from other files, the outline has to follow; the tests cover what it reads today.

**Revisit when** the analyzer changes what it takes from an imported file (`evaluator/foreign.rs`, `analyzer/signal_facts.rs`), or when Angular's own incremental build has an answer to the same question.

## 150. Let the whole-program pass finish before the analyzer hears about changed code

*31 December 2026. 136 to 149 are taken by open pull requests.*

**Decision.** Supersedes the part of [decision 117](#117-analyze-a-builds-program-on-the-analyzers-threads-ahead-of-the-transforms) where a transform whose code differs from the file on disk cancels the pass. `NgpCompiler.update` now waits for the pass before it calls `updateFileContent`.

**Why.** Decision 117 said to look again when a build hangs with the pass on, and one did. `updateFileContent` cancels the pass and blocks its caller until the pass has ended. The pass's files send their results through a channel that holds a hundred, and the loop that reads it stops at the cancellation, then waits for the files. With the channel full, each side waits for the other. OpenProject's build changes component code in a plugin of its own, and 11 of 40 builds with `main`'s plugin hung on GitHub's runners ([run 52939025660](https://github.com/push-based/vite-plugin-ngp/actions/runs/52939025660), [run 52939029779](https://github.com/push-based/vite-plugin-ngp/actions/runs/52939029779)); a debugger showed the main thread in `cancel_current_analysis` and every engine thread idle. The bug is ngp's, and the fix there is to keep reading, or to drop the reading end. We don't patch ngp, and a pass that ends on its own can't get there.

**Cost.** The first changed module waits for the rest of the pass, up to its whole length. The build keeps what the pass found, which a cancelled one threw away. The analyzer's own `analyzeOptimized` stays unsafe to interrupt, so nothing else may call `updateFileContent` or `invalidateFiles` beside it.

**Revisit when** ngp's coordinator drains its channel after a cancellation.

## 151. Keep the results of a build's other slow steps in the output cache

*31 December 2026. Adds to 66, whose entries are all modules.*

**Decision.** A step of `vite build` that takes long and follows only from its input goes through `OutputCache.reuse`: its result is an entry, named by the input and the version of the package that does the work. The first is reading a translation file, on whichever thread reads it.

**Why.** Once a repeated build compiled only what changed ([decision 148](#148-keep-what-each-module-of-a-build-followed-from)), a profile of a GitHub runner showed what was left, and some of it was the same work on the same input every time. Parsing paperless-ngx's 37 XLIFF files, 44 MB, took a fifth of the processor time of its repeated build. Reading the stored messages takes 0.07 seconds on a laptop where parsing took 2.1. On the runner that build went from 5.7 to 4.5 seconds, and from 2.0 to 1.6 GB ([run 53007688464](https://github.com/push-based/vite-plugin-ngp/actions/runs/53007688464)).

**Cost.** An entry per version of each file, which nothing prunes, as for modules. The key has to name everything the step reads, so a step that reads other files, such as Sass, doesn't belong here: only Sass knows which partials it looked for and didn't find.

**Revisit when** the cache needs pruning.

## 152. Keep the chunks rewritten for zone.js, those of the last build only

*31 December 2026. Adds to 151.*

**Decision.** `zoneAsyncPlugin` puts each chunk it rewrote into the output cache, by the chunk's code. When a build ends, `LastUsedEntries` deletes the chunks that the build before it used and this one didn't, for the same project and environment.

**Why.** Rolldown minifies nothing until every chunk is back from `renderChunk`, and esbuild takes longest over the largest, which is megabytes. In a repeated build most chunks come out as they were. On GitHub runners with 4 cores that's 8 to 12% of a build with nothing changed on the three of six apps that have much to rewrite ([run 53007688464](https://github.com/push-based/vite-plugin-ngp/actions/runs/53007688464)). Entries for modules are never deleted, because one that's stale today is right again after a `git switch`. A chunk is a thousand times the size, and any edit to one of its modules makes a new one.

The dev server doesn't do this. It rewrites one module at a time, and reading an entry takes about as long: OpenProject and Squidex started no sooner.

**Cost.** Two builds of one project that take turns, with another mode or `define`, delete each other's chunks and each rewrites its own again, as before. A build whose process is killed leaves its chunks behind for good.

**Revisit when** Rolldown can lower `async` functions alone, or ngp's apps no longer run on zone.js.

## 153. Hash a module's declarations on the engine's threads

*31 December 2026. Adds to 142.*

**Decision.** In the dev server, `prepareMetadata` has the engine's threads do all of a module's metadata that isn't making JavaScript objects: the analysis, and the hash of each declaration in its scopes (`Declarations.hash`, [scopes.rs](../toolchain/engine/src/scopes.rs)). `getMetadataForFile` then only builds the objects Node doesn't have yet. An edit drops everything prepared.

**Why.** Decision 142 made equal declarations one object, and still read every declaration of every scope on Node's thread to find out that they're equal. That's the thread that serves the page. On GitHub runners with 4 cores, medians of 9, OpenProject's start page is served in 9.65 s instead of 10.79 after a restart and in 17.48 s instead of 18.95 with no cache. After a restart, five other apps changed by 2% or less ([run 53017681954](https://github.com/push-based/vite-plugin-ngp/actions/runs/53017681954)).

**Cost.** Two more classes in the engine, and a lock around the table of numbers. While a module's metadata waits for Node, it holds what the threads made. They share one copy of each declaration, because the first version, where each made its own, held 250 MB more on OpenProject.

**Revisit when** 142 is.

## 154. Keep edits apart from the engine's threads

*31 December 2026. Adds to 138 and 142.*

**Decision.** `Threads` in [program-files.ts](../packages/vite-plugin-ngp/src/program-files.ts) lets an edit through only when no request of ours is under way on the engine's threads, and holds back requests while an edit waits. The background pass over the program before a type-check asks for 10 files at a time instead of 200, so that an edit never waits long.

**Why.** An edit makes the analyzer drop its requests and start them again. What a dropped request had already started runs on, and can store its analysis of the file as it was after the edit has cleared the file. The analyzer then answers with the old one until the file's next edit. A test that edits a component at twelve points of its compile failed in every run. No release has this: the requests came with 138 and 142. We don't patch ngp, and nothing tells us when such leftovers are done, except that a request that's left alone finishes after everything it started.

**Cost.** An edit during that pass waits for one batch: at most 26 ms on squidex, on an Apple M4 Max, where 200 files at a time took 320. The pass got no slower, 255 ms instead of 370.

**Revisit when** the analyzer waits for those leftovers itself.

## 155. Check a page with the blocks its compile made

*31 December 2026. Extends 114 to the dev server.*

**Decision.** After a compile, `transform` takes the module's type-check block from the compiler that made it, and the output cache keeps the block in the module's entry. `typeCheckHybrid` makes the blocks nothing has compiled, and those of files an edit made stale without the page asking for them. A block whose compile an edit overtook isn't kept.

**Why.** ngp's `processFile` always generates the block, because the template's diagnostics come out of it. The dev server's check then parsed the same templates in a second compiler and generated the same block, on the thread that serves the page. The two are equal: all 6,056 blocks of five open-source apps came out the same, byte for byte. On GitHub runners with 4 cores, medians of 7, from a restart until the first check is done, the server's process uses 12.8 s of processor time instead of 17.6 on OpenProject, 28.7 instead of 34.6 on Bitwarden, 8.0 instead of 11.3 on Kavita, 3.5 instead of 4.7 on Paperless, and 7% less on Squidex and Super Productivity. It then holds 2,103 MB instead of 2,463, 762 instead of 909, 634 instead of 708, and 1 to 8% less on the other three. The page isn't there any sooner, because the check waits for it ([run 53015101270](https://github.com/push-based/vite-plugin-ngp/actions/runs/53015101270)).

**Cost.** The entries of the dev server's output cache grow by the block. An entry written before this has none, and its module's block is made once more.

**Revisit when** ngp can report a template's diagnostics without making the block.

## 156. Don't hold a template update for what the page's templates read before

*31 December 2026. Narrows 139.*

**Decision.** `readsOnly` also accepts a member that the component file's templates on the page read already (`membersOnPage`, [index.ts](../packages/vite-plugin-ngp/src/index.ts)). They're read from the module's code the browser loaded, and from each update sent since.

**Why.** Decision 139 looks for a member's name in the component's own file. A member the class inherits isn't there, and neither is what a structural directive gives its template. A template that reads one waited out the 50 ms on every edit, for a class that had it all along. On GitHub runners with 4 cores, medians of 20 edits, a template edit went from 60 to 27 ms on Paperless and from 61 to 38 on Squidex ([run 53015101270](https://github.com/push-based/vite-plugin-ngp/actions/runs/53015101270)). On Kavita, OpenProject and Super Productivity the edited template had none and nothing changed.

**Cost.** A save that takes a member out of a class and still reads it in the template is sent at once. That's an error with or without the wait. The first use of an inherited member still waits.

**Revisit when** 139 is.

## 157. Send an edited template before the stylesheets that scan it

*31 December 2026.*

**Decision.** After a template edit, `hotUpdate` no longer hands Vite the global stylesheets that list the template as a dependency. `updateTemplate` sends the component's update, waits until a page has fetched it, 100 ms at most, and then has Vite update those stylesheets with `reloadModule` ([index.ts](../packages/vite-plugin-ngp/src/index.ts)). An inline template's edit still hands them to Vite, after the same wait: Tailwind 4.2's own `hotUpdate` reloads the page when it gets an empty list.

**Why.** Vite announced the stylesheet while the component's update was still being made. The browser asked for it at once, and Tailwind then kept Node's only thread busy while the template waited. On GitHub runners with 4 cores, a template edit on Bitwarden went from 874 to 102 ms ([run 53032741666](https://github.com/push-based/vite-plugin-ngp/actions/runs/53032741666)).

**Cost.** For the time Tailwind takes, an element shows a class it has no style for yet. That's only for a class nothing used before, and its style arrives about when it did before: 0.4 s after the save on Bitwarden, on an Apple M4 Max. A component's own stylesheet that imports Tailwind still goes out at once.

**Revisit when** Tailwind makes its CSS on a thread of its own.

## 158. Share one answer per file until the next edit

*31 December 2026. Adds to 153 and 154.*

**Decision.** `prepareMetadata` starts one request per file on the engine's threads and gives it to everyone who asks meanwhile, and `getMetadataForFile` keeps the answer until the next edit instead of handing it out once ([program-files.ts](../packages/vite-plugin-ngp/src/program-files.ts)). Who asks while an edit waits for the threads waits for the edit first.

**Why.** ngp asks for the file of each component a template can use, so a shared button's was asked for by every module that shows one, often at the same time, and each request made its own copy. OpenProject's start page made about 1,900 requests for 1,170 modules. On GitHub runners with 4 cores, medians of 7, its server uses 11.6 s of processor time instead of 12.2 until the first check after a restart is done, and 25.3 s instead of 27.0 with no cache. Super Productivity's cold start takes 37.4 s of it instead of 39.6. The other four changed by 2% or less ([run 53031732076](https://github.com/push-based/vite-plugin-ngp/actions/runs/53031732076)).

**Cost.** The answers stay in memory between edits. ngp and the check for what an edit changed hold the same objects, so it adds nothing we could measure: 685 MB of heap on OpenProject with and without it, after a collection, on an Apple M4 Max.

**Revisit when** ngp's own cache of metadata covers the components a template uses.

## 159. Serve a restarted dev server's page without an analysis

*31 December 2026. Extends 148 to the dev server, and 146.*

**Decision.** The dev server keeps, for each module it served, the closure hash of decision 148 next to the name of its output-cache entry ([kept-session.ts](../packages/vite-plugin-ngp/src/kept-session.ts)). The next one serves the modules whose hashes match without asking the analyzer. After an edit it makes the hashes again, analyzes the served modules whose hash changed, and invalidates those that compile from something else. The rest of the program isn't analyzed ahead of the first class edit.

To make the hashes again, the engine keeps what others see of each file. It reads the edited file, goes over the import graph once and returns the hashes that changed. It takes another look at every file only when one came or went, when a template has other `<ng-content>` tags, and before anything is written to the cache.

**Why.** An entry is named by the module's metadata, and in an app of NgModules the first module's metadata takes an analysis of the whole program. All of that was done to find out that nothing had changed. On GitHub runners with 4 cores, medians of 7, OpenProject's page is there in 4.4 s after a restart instead of 5.6, for 6.9 s of processor time instead of 11.6, and its server holds 1,141 MB instead of 2,073. Bitwarden's holds 1,163 MB instead of 1,700. Super Productivity gains nothing and Squidex holds 48 MB more ([run 53031732076](https://github.com/push-based/vite-plugin-ngp/actions/runs/53031732076)).

Every served module of six open-source apps came out the same as without it. The test makes the same first edit with and without it, eleven kinds of them, and compares the page. Seven faults put into the code on purpose were each caught by it.

Making every hash again after each edit cost a large app more than the edit: on one with 24,000 modules, a class edit took 570 ms where Analog's `fastCompile` took 478, and before this change the two were level. With the changed hashes alone, a race of the two dev servers gives 347 ms with this and 336 without, medians of 50 edits on another runner ([run 53046302452](https://github.com/push-based/vite-plugin-ngp/actions/runs/53046302452)). On that app, OpenProject and Squidex, 430 rounds of random edits gave the hashes that a full pass gives.

**Cost.** The first class edit analyzes what it reaches: 0.8 s instead of 0.35 on OpenProject, on an Apple M4 Max. Analyzing the program in the background once the page is there would hide that, and cost the memory this saves in every session that only edits templates. A module that another plugin rewrites before ngp sees it can't be kept, nor can those that import it, and on Super Productivity that's half of the page. A kept entry is only as good as the hash, the same risk as 148's.

**Revisit when** ngp's analyzer can restore its own state, or somebody misses the first class edit's half second more than the memory.

## 160. Keep the type-check blocks of the whole program between starts

*31 December 2026. Extends 155 and 159.*

**Decision.** The dev server keeps the type-check block of every file in the program, with the closure hash of decision 148 and a hash of each of the file's templates ([kept-blocks.ts](../packages/vite-plugin-ngp/src/kept-blocks.ts)). The first check of the next server takes the blocks where all of those match. It writes them once the server has been quiet for three seconds, and only when there's one the cache doesn't have.

**Why.** Since decision 159 a restarted server serves its page without an analysis, and then the first type check analyzed the rest of the program to make its blocks. In an app whose start page is a small part of it, that's more work than the page. On GitHub runners with 4 cores, medians of 7, a restarted server on Squidex holds 554 MB instead of 753 once the first check is done, for 4.1 s of processor time instead of 6.5, and 628 MB instead of 762 after ten edits. Kavita, Paperless-ngx, OpenProject, Super Productivity and Bitwarden come out level. The page itself is there no sooner on any of them, and a cold start costs the same ([run 53039684848](https://github.com/push-based/vite-plugin-ngp/actions/runs/53039684848)).

The tests make eleven kinds of edits, each while a server runs and while none does, and compare every block with a fresh server's. Five faults put into the code on purpose were each caught.

**Cost.** The blocks of the page's files are in the cache twice, here and with their modules. One changed file makes the server write its whole entry of 500 again.

**Revisit when** ngp's analyzer can restore its own state, which would make this and 159 unnecessary.

## 161. Copy the public folder only into the browser's output

*31 December 2026.*

**Decision.** With `ssr`, the plugin sets `copyPublicDir: false` on the `ssr` environment, unless the app sets it there.

**Why.** Vite copies the public folder into the output of every environment. Browsers get these files from the browser's folder, `ng build` writes them there only, and so did this plugin with `i18n` and for its `assets`. On an app with 24,000 modules and 58 MB of public files, a repeated build writes 2,047 files less and takes 24.6 s instead of 25.0 on a GitHub runner with 4 cores, medians of 9. It was faster in 7 of the 9 pairs, and the code it wrote was the same in all of them ([run 53040462268](https://github.com/push-based/vite-plugin-ngp/actions/runs/53040462268)).

**Cost.** A server that reads a public file from its own folder has to turn the copy on again.

**Revisit when** an app's server needs them there by default, on a host that deploys the server's folder alone.

## 162. Compile a cold start's first page on a thread

*1 January 2027.*

**Decision.** A dev server that has nothing kept opens its analyzer as a `SharedAnalyzer` and starts threads for its first page: one on four to seven cores, two on more, none on fewer. They link the libraries Vite pre-bundles, and compile the page's modules, type-check blocks included. Each has at most eight modules waiting, and the server's own thread compiles while all of them have. They end after three quiet seconds, or with the first edit. Whether something is kept is a marker in the output cache, written with the first entries.

**Why.** The server's thread is idle for 5 to 12% of a cold start until the page is served. ngp's JavaScript is 22 to 32% of the rest and the pre-bundling's hooks, mostly the linker, 10 to 25% (profiles of openproject, paperless-ngx, kavita and squidex on a Mac). Neither needs another module's result, so both can leave. On GitHub runners with 4 cores the first paint came 8 to 13% sooner on five apps, medians of 7 ([run 53060984989](https://github.com/push-based/vite-plugin-ngp/actions/runs/53060984989)). On Bitwarden it came 6% later and the page behind it 8% sooner: the first paint is a spinner that waits for Tailwind, whose work shares the server's thread with requests that now arrive earlier. An app with 26,000 modules, whose page needs few of them, went from 4.26 to 4.07 s and holds 70 MB more ([run 53060988422](https://github.com/push-based/vite-plugin-ngp/actions/runs/53060988422)).

**How many.** With a second thread on those runners, four of the six painted later than with one. Two took a Mac with 14 cores from 2.17 to 1.52 s on paperless-ngx where one took it to 1.68, and a third gained nothing. Linking wasn't on them yet in those.

**Compiling alone** was raced first and gained about half: 4% on squidex and 5% on kavita, where the linker is the larger part ([run 53059255030](https://github.com/push-based/vite-plugin-ngp/actions/runs/53059255030)).

**Edits.** The threads' compilers don't hear of edits, which is why an edit ends them. Some apps have a plugin that rewrites modules as they load, which is an edit to the analyzer. Those only make the threads drop what the edit made stale, or a start of OpenProject or Squidex would lose them after five modules. The analyzer holds such an edit back while a thread compiles.

**Cost.** Processor time goes up by 8 to 18%, and memory by 30 to 230 MB until the threads end. The server keeps the shared analyzer for as long as it runs. The modules the threads compiled aren't in its own ngp, which leaves its heap at 286 MB instead of 745 after a start of openproject, and the first edits took as long as before, within what two runs differ by.

**Revisit when** an app that renders on the server is measured: the `ssr` environment still compiles on the server's thread. Also if the linker becomes part of ngp's engine, which would leave too little for a thread.

## 163. Keep where a chunk has its messages

*1 January 2027. Adds to 151 and 152.*

**Decision.** `scanChunk` parses a finished chunk and returns the place of each `$localize` message, each read of `$localize.locale` and the prelude's placeholder, as plain JSON. The i18n plugin keeps that in the output cache by the chunk's code and Vite's version, and at the end of a build `LastUsedEntries` deletes what only the build before used. `translateChunk` joins the translated code from those places itself. MagicString does it again only for a chunk that has a source map.

**Why.** In a repeated build of paperless-ngx, with 37 translation files, the parse was the largest step left that nothing had changed for. On a GitHub runner with 4 cores that build went from 4.57 to 3.43 s, one after a template edit from 5.16 to 4.90, and a full one from 9.14 to 8.84, where only the joining helps. Medians of 7, with the same files in all of them ([run 53066242153](https://github.com/push-based/vite-plugin-ngp/actions/runs/53066242153)).

**Cost.** Code that replaces part of a message's substitutions has to do it in order, inner message first, which MagicString's `slice` did for us. A test has a message in a message, with the translation swapping the two.

**Revisit when** the translation moves out of JavaScript, or Rolldown can hand out a chunk's syntax tree.

## 164. Ask again about components that had no NgModule

*1 January 2027.*

**Decision.** The compiler remembers each file with a component that needs an NgModule and had none when it was compiled. After every edit it asks the analyzer about those again, and adds the ones that have an NgModule now to the stale files.

**Why.** ngp's analyzer finds no NgModule for any component of one that it can't read in full, so a class without its `export`, or a syntax error in the module's file, takes the scope from all of them. It reports that, and the page shows the errors. When the cause is repaired the analyzer answers right, if asked, but reports only the repaired file and the module's. The other components kept the code and the errors from before. We can't patch ngp, and what it leaves out is a short list that we can keep ourselves. A script that breaks each file of a small NgModule app in five ways and repairs it, at the start and by an edit, found 17 pages that differed from a fresh start, and none now.

**Cost.** One question to the analyzer per such component and edit. There are none in an app that compiles. Under Vitest, a component that only a TestBed declares counts as one, and its answer is there already unless the edit changed it.

**Revisit when** ngp reports them itself: take `nowDeclared` out and run the test in remote-scopes.test.mjs.

## 183. Restate what the app's tsconfig selects in every tsconfig the plugin writes

*1 January 2027. 166 to 182 are taken by an open pull request.*

**Decision.** The type check's tsconfig, the one a library build is checked with and the analyzer's get `files`, `include` and `exclude` as absolute paths, the way TypeScript resolves them from the app's tsconfig (`readSelection`, [entry-tsconfig.ts](../packages/vite-plugin-ngp/src/entry-tsconfig.ts)). They also get `typeRoots`, and `paths` when one of its targets is absolute, which is how TypeScript hands out a `${configDir}`. This extends what the fix for #177 did for `entryOnlyTsconfig: false`. Only the analyzer's `files` differ: with `entryOnlyTsconfig` they're still the entries alone.

**Why.** Each generated config extends the app's, and inheriting isn't the same as being in its place. Its own `files`, the type-check blocks, replaced the app's. So with `"files": ["src/main.ts"]`, as the Angular CLI and Nx wrote for years, a type error in `main.ts` passed `vite build`. The default `include` of an app with neither list isn't inherited at all. And `${configDir}` means the folder of the last config in the chain, which is Vite's cache directory for a generated one. There, an alias led nowhere, so its component failed with NG8001.

**Cost.** Apps in these three cases can get type errors they didn't see before. TypeScript parses the tsconfig once more per check, without searching the disk for `include`. `paths` with an absolute target are written out in full. A `${configDir}` in an option the plugin doesn't know of would still go wrong; `rootDirs` is covered in the check alone.

**Revisit when** Angular's or TypeScript's CLI can take extra files next to a tsconfig.

## 187. Check types with TypeScript 7.1.2

*2 January 2027. 184 to 186 are taken by an open pull request.*

**Decision.** The pins of TypeScript 7's platform packages ([decision 86](#86-install-typescript-7s-platform-binary-not-the-typescript-launcher-and-run-it-directly)) move from 7.0.2 to 7.1.2, with `android-arm64`, which is new in its list. The tests run on tsrs 7.1.2, from the same commit of TypeScript.

**Why.** 7.0.2 misses errors. When a file that declares something global changes, every file can depend on it, and TypeScript 6, 7.1 and tsrs check them all again. 7.0.2 with `incremental` doesn't. The plugin keeps the build info between runs, so the dev server went on reporting none, and so did the next `vite build`, which passed. Four kinds of global file showed it: a script, in `.ts` and `.d.ts`, and a module with `declare global`, in both. Without the build info 7.0.2 would be right, but each check would take as long as the first.

It's faster too. Checking eight real apps from nothing took 24 to 50% less time and 33 to 66% less memory: medians of five runs each on a MacBook, the two versions in turn. The large demo's check, 26,000 files, went from 2.2 s and 3.1 GB to 1.7 s and 1.9 GB.

**Cost.** A minor of TypeScript reports things the last one didn't, and the app can't pick the version. On the eight apps there was one new error: TS7022 in Bitwarden, for a field whose type leads back to itself, which the bench's patch now declares. tsrs has reported it since its 0.16 preview. The binary is 3 MB larger.

**Revisit when** a new TypeScript 7 comes out: compare the errors on the real apps before the pins move.

## 165. Ask again about every module with an error, and ask one thing first after an edit

*1 January 2027. Extends [164](#164-ask-again-about-components-that-had-no-ngmodule).*

**Decision.** The list of decision 164 now holds the metadata of each module that's being compiled, and of each one that was last compiled with a diagnostic, without its NgModule or with an import that ngp couldn't read. After an edit, those whose metadata is something else are stale. And of the requests that come after an edit, the first goes to the engine alone. The others wait until it's answered.

**Why.** Since the dev server analyzes only what the page asks for, two more gaps showed, both only in this unreleased code. A standalone component that imports a broken NgModule wasn't reported once the module was repaired. And about 1 in 200 page loads with an edit right after the start kept a component without its scope: the first request after an edit has ngp work out again which NgModule declares what and drop the answers that changed, but a second request doesn't wait for that, and gets the old answer. 4,500 such loads now come out as a fresh start's do, and so does every page of the script from decision 164.

**Cost.** One question per module with an error and edit, asked on the engine's threads. The requests after an edit start a little later, but what they wait for is work that each of them needs.

**Revisit when** ngp's `ensure_singletons_fresh` waits for a refresh that's under way: then `Threads.request` can go. repairs.test.mjs has both cases.

## 166. Record a file that was just written by its text

*1 January 2027. Completes [147](#147-record-where-each-import-led-and-read-the-program-as-the-dev-server-starts).*

**Decision.** The record of the program has a file's times and size for each tsconfig and package.json the resolver read. For one that was written less than two seconds before, where another write could leave the same times, it now has a hash of the text that was read, and the next start reads the file to compare. A question that got two answers while the program was read is recorded as one that nothing answers.

**Why.** Such a file used to be recorded as unknown, which held the whole record back. A first start always has one: the plugin writes its entry tsconfig right before the engine reads it. So the second start followed every import again, and only the third used the record. On a laptop with cores to spare it takes a tenth of a second and no one saw it. On a GitHub runner with 4 cores the walk takes all four for half a second while the browser asks for the page: large-angular-vite-demo's first restart painted in 2,787 ms with the old record and in 2,437 with this one, medians of 10 starts each whose ranges don't touch ([run 53078913958](https://github.com/push-based/vite-plugin-ngp/actions/runs/53078913958)).

**Cost.** One more kind of answer in the record, and a read of the few files that have it on each start that uses it. A source file or a folder that was just written keeps the old rule, because it holds nothing back: the source is read again and the folder listed.

**Revisit when** decision 147 is.

## 167. Trust a kept module only while nothing changed unseen

*1 January 2027. Adds to [148](#148-keep-what-each-module-of-a-build-followed-from) and [159](#159-serve-a-restarted-dev-servers-page-without-an-analysis).*

**Decision.** The engine's program follows imports into a library's declarations and JavaScript, so a module's closure hash covers what it uses of a package ([program.rs](../toolchain/engine/src/program.rs)). An NgModule that nothing imports any more no longer counts in it. Before a dev server serves a module it kept, or writes one, it asks the engine which files of the program changed since it started, and trusts nothing once there's one the watcher hasn't reported ([kept-session.ts](../packages/vite-plugin-ngp/src/kept-session.ts)). What an edit dropped while it was being compiled isn't kept. With a template or stylesheet in `fileReplacements`, nothing is kept: the hashes are of the files on disk.

**Why.** A review found each of them as wrong output. After an update of a library that renamed an input, a build served the app's modules as they were, and a clean build failed. An edit made and taken back during a compile stored the output of the version in between under the hash of the one on disk.

**Cost.** On an Apple M4 Max, a restart's read of the program takes 2 to 5 ms longer, and a first one 27 ms on Squidex and 58 on OpenProject. The record grows by 0.1 to 0.7 MB. The question what changed takes a few milliseconds and is asked at most four times a second while a page loads.

**Revisit when** a package's version alone can say that it's the same. A linked library in the workspace has none.

## 168. Start a dev server's page without waiting for a process

*1 January 2027. Extends [140](#140-keep-typescript-and-compiler-cli-out-of-the-dev-server) and [159](#159-serve-a-restarted-dev-servers-page-without-an-analysis).*

**Decision.** The dev server keeps the tsconfig's resolved options in the output cache, with what the disk was asked for them: the text of each file read, and whether each file looked for was there ([tsconfig.ts](../packages/vite-plugin-ngp/src/tsconfig.ts)). The next server takes them from there while every answer is still the same. The engine makes the closure hashes of decision 159 as soon as it has read the program, without waiting for the options.

**Why.** Decision 140 reads the tsconfig in a process of its own, to keep TypeScript out of the server. That took 40 ms more on an Apple M4 Max, beside other work. On a GitHub runner with 4 cores a restarted server stood idle for about 290 ms of its first 580, because everything else needed the options first, the hashes among them ([run 53049856500](https://github.com/push-based/vite-plugin-ngp/actions/runs/53049856500)). With the options at hand, large-angular-vite-demo paints 7 to 8% sooner after a restart, over 24 starts each on seven runners: 2,201 ms instead of 2,392 on one, 1,318 instead of 1,469 on another ([run 53081116109](https://github.com/push-based/vite-plugin-ngp/actions/runs/53081116109), [run 53083233136](https://github.com/push-based/vite-plugin-ngp/actions/runs/53083233136)). Six open-source apps gain up to 4%, and a cold start nothing ([run 53091500651](https://github.com/push-based/vite-plugin-ngp/actions/runs/53091500651)).

It also makes the spinner of two apps come later after a restart, bitwarden's by 0.2 to 1 second and Super Productivity's by 0.7, though the apps themselves are there as soon: modules that are ready sooner crowd out the stylesheet that the spinner waits for. Making the page's stylesheets before its modules brought the spinner back, but made Super Productivity appear 0.85 seconds later ([run 53101058972](https://github.com/push-based/vite-plugin-ngp/actions/runs/53101058972)), so the plugin doesn't.

**Cost.** One more small entry in the cache. The included files aren't kept, so the type check still starts the process, once the page is there. An `extends` that TypeScript follows differently with the same files would be missed, which is why the key holds TypeScript's version.

**Revisit when** the analyzer hands out the options it reads from the tsconfig.

## 169. Put a component's stylesheet URLs in with the compile

*1 January 2027. Changes one part of [32](#32-send-stylesheets-through-vites-css-pipeline-as-links-in-dev-and-inlined-in-builds).*

**Decision.** In the dev server, the transform that compiles a component also replaces the stylesheet paths that ngp prints with their URLs, and moves the columns of ngp's source map by what that changed ([`rewriteToUrls`](../packages/vite-plugin-ngp/src/styles.ts)). Decision 32 did it in a transform of its own, after Vite's oxc step. Builds and Vitest still do.

**Why.** A transform of its own needs a source map of its own. For each component of a page, the plugin made one that maps every word, and Vite combined it with the ones before. ngp prints the paths itself, so nothing has to run in between. On GitHub runners with 4 cores, a restarted server shows kavita's app 5% sooner, paperless-ngx's 8%, and the other four within 2%. A cold start of five of them is 1 to 4% sooner, and bitwarden is level in both ([run 53105899340](https://github.com/push-based/vite-plugin-ngp/actions/runs/53105899340)).

**Cost.** The plugin reads and writes the column numbers in a source map itself, in about 90 lines. The [test](../packages/vite-plugin-ngp/test/stylesheet-map.test.mjs) compares the result with what `magic-string` and `@jridgewell/remapping` make of the same change. A plugin that transforms TypeScript between ngp and oxc now sees URLs and not paths.

**Revisit when** ngp takes the URLs as an input.

## 170. Read a library's declarations after a cold start's first page

*1 January 2027. Changes one part of [159](#159-serve-a-restarted-dev-servers-page-without-an-analysis) and [168](#168-start-a-dev-servers-page-without-waiting-for-a-process).*

**Decision.** On a first start, the engine reads the app's files and finds where their imports lead, and stops there. The `.d.ts` files of libraries are read, and the record of decision 147 is written, once something asks for the closure hashes ([program.rs](../toolchain/engine/src/program.rs)). The server asks when a module or a type-check block is saved, which waits until the server is quiet, and before the first edit. It no longer asks as it starts ([`atStart`](../packages/vite-plugin-ngp/src/kept-session.ts)). A restart, and an app with `fileReplacements`, read everything at once, as before.

**Why.** A module's closure hash covers the declarations it reaches, and a first start has no kept module to compare one with. Yet it read them all straight after the app's files, on every thread, and held the engine's lock until it was done. Vite's scan for packages needs that lock, and nothing of the page loads until the scan is over. On GitHub runners with 4 cores the scan of large-angular-vite-demo now ends 1,030 ms after the start instead of 1,216. Its page is there in 2,792 ms instead of 3,037 over nine rounds ([run 53112776406](https://github.com/push-based/vite-plugin-ngp/actions/runs/53112776406), which also had a change worth 12 ms that isn't in the plugin), and in 2,763 instead of 2,814 over seven ([run 53113669731](https://github.com/push-based/vite-plugin-ngp/actions/runs/53113669731)). Restarts and edits take as long as before.

**Cost.** An edit in the first seconds of a first start waits until the declarations are read. The gain needs a program of that size, 26,000 files: six open-source apps start as they did ([run 53115160172](https://github.com/push-based/vite-plugin-ngp/actions/runs/53115160172)). A server stopped before it was ever quiet leaves no record, so the next start follows the imports again. What an import leads to is known while the file itself is unread, so the scan leaves such a file to Vite, or a package's JavaScript with types beside it would look like a file without imports.

**Revisit when** a first start has something to compare the hashes with, such as a cache that a team shares.

## 171. Support Vite's bundled dev mode through Rolldown's hook for edits

*1 January 2027. Extends [32](#32-send-stylesheets-through-vites-css-pipeline-as-links-in-dev-and-inlined-in-builds) and the HMR decisions [22](#22-wait-50-ms-before-template-hmr-and-reload-if-the-class-changed-too) and [23](#23-update-inline-templates-and-styles-in-place-with-the-clis-rules).*

**Decision.** When the app sets Vite's `experimental.bundledDev`, templates and styles update in place as they do without it ([bundled-dev.ts](../packages/vite-plugin-ngp/src/bundled-dev.ts)). There's no option of ours. The plugin turns on `experimental.devMode.hotUpdate` of Rolldown, which has the dev engine ask plugins what an edit changes, and answers it. Component stylesheets are modules of the bundle, and a middleware serves the CSS Vite made of them at the URLs of decision 32. `ssr` with the mode is an error.

**Why.** A browser that loads a large app module by module makes thousands of requests, and the mode replaces them with a few chunks. On GitHub runners with 4 cores, over nine rounds of large-angular-vite-demo, a cold start takes 2,692 ms instead of 3,143, a restart 1,279 instead of 1,718 and a class edit 282 instead of 465 ([run 53120056743](https://github.com/push-based/vite-plugin-ngp/actions/runs/53120056743)). But without support in the plugin, an edited template or stylesheet never reached the page.

Vite calls no plugin's `hotUpdate` in the mode, and doesn't watch the root. Three ways to hear of an edit were left. Watched files alone reload the page for a template. Vite's watcher alone can send an update, but nothing then tells Rolldown to make a module again when the update can't be applied. Rolldown's hook does both, and is there in the versions Vite 8.3 to 8.5 use. Where it isn't called, a watched template still reloads the page, so an edit is never lost.

**Cost.**

- The app pays with memory, which is why the mode stays the app's choice: 612 MB after the edits of that run instead of 411. A template edit takes 33 ms instead of 21.
- Rolldown calls the hook of every plugin, with other arguments than Vite's. Plugins that expect a `server` would throw, and an exception there fails the build in Rolldown 1.2. So the plugin wraps the `hotUpdate` of each plugin in the config and lets only Vite's calls through. An app that sets `devMode.hotUpdate` itself keeps its plugins' hooks as they are.
- After an update in place the bundle still has the component as it was. A page that loads then gets the update a second time, from the list of [decision 141](#141-ask-once-per-page-for-the-updates-it-missed), and can show the older template for a moment.
- Nothing serves single modules, so a page from a backend and a plugin that fetches from `/@fs/` don't work, which is Vite's side of the mode. Run on the six open-source apps of the benchmark, squidex, kavita, paperless-ngx and Super Productivity had the same computed styles, template, style and class edits as without the mode, and openproject and bitwarden didn't start for that reason.
- `vite:css` leaves a token where a URL of an asset goes, and the plugin puts the URL in. Vite before 8.4.6 keeps what follows a `#` in a table of its own, so it's missing from those URLs.

**Revisit when** Vite calls `hotUpdate` in the mode itself, which [vitejs/vite#22956](https://github.com/vitejs/vite/pull/22956) proposes, or when the mode isn't experimental any more.

## 172. Recommend sass-embedded

*1 January 2027.*

**Decision.** The docs say to install `sass-embedded`, where they said `sass`. The `convert` generator adds it to a workspace that has Sass files, or inline styles in Sass, and lists neither package ([`wantSass`](../packages/vite-plugin-ngp/src/generators/convert/convert.ts)). A workspace that lists `sass` keeps it.

**Why.** Vite uses either without an option and prefers `sass-embedded`. It runs `sass`, which is JavaScript, on its main thread, and everything else waits. On GitHub runners with 4 cores and the same version of both, squidex restarts in 2.05 s instead of 4.14, and builds again in 3.41 instead of 7.44. Kavita, Super Productivity and openproject gain 5 to 45% on the same two ([run 53120354612](https://github.com/push-based/vite-plugin-ngp/actions/runs/53120354612)). `@angular/build` has depended on both since 22.2, so a converted app was fast until that package was removed, and then had no compiler at all. In one version, both wrote the same CSS for 950 Sass files of those four apps.

**Cost.** A native program for the platform to download, and a platform without one needs `sass`. A converted workspace gets the newest 1.x, which can print colors and comments differently from the version `@angular/build` pins.

**Revisit when** Vite chooses or brings a Sass compiler itself.

## 173. Transform the server's modules before the runner asks

*1 January 2027. Extends [54](#54-pre-bundle-the-servers-angular-libraries-once-without-source-maps) and [73](#73-run-angularssr-when-the-app-depends-on-it-by-writing-the-clis-manifests).*

**Decision.** With `ssr`, the plugin turns Vite's `dev.preTransformRequests` on for the `ssr` environment, unless the app sets it. With `@angular/ssr`, a transform hook finds `loadChildren: () => import('…')` in the app's files and warms up what it names. The plugin wraps the environment's `fetchModule`, a public method, so the runner gets a module again that was invalidated since it got it.

**Why.** Vite's module runner awaits each import in turn. Then `@angular/ssr` goes through all routes before it answers the first page, and awaits each `loadChildren` in turn as well. Nothing ran ahead of either, because Vite turns that off for servers. On a GitHub runner with 4 cores, large-angular-vite-demo shows its first page in 16.0 s instead of 18.5 with an empty cache, and in 10.5 s instead of 13.4 after a restart ([run 53128865025](https://github.com/push-based/vite-plugin-ngp/actions/runs/53128865025)).

Vite's default has a reason. The runner asks whether the module it has is still good, and Vite answers by whether it has code for that module. Without transforms ahead, an invalidated module has none until the runner asks. With them it has some, so the runner kept the module from before an edit. Two tests show it: one where the code is there before the page asks, and one where the edit comes while the file is being transformed.

**Cost.** Memory: after a restart the demo's server holds 1,125 MB instead of 970, and 1,737 instead of 1,588 after a start with an empty cache. A file behind a `loadChildren` is transformed even if the app never gets to it. The hook reads code with a regular expression, so an import written in another way, such as a constant, is as late as before. A wrapper around a method of Vite's.

**Revisit when** Vite turns `preTransformRequests` on for servers itself, or the runner compares versions of a module.

## 174. Keep the routes of @angular/ssr for the next dev server

*1 January 2027. Extends [173](#173-transform-the-servers-modules-before-the-runner-asks).*

**Decision.** Once a dev server is quiet, it writes the serialized routes that `@angular/ssr` read out of the app into the output cache, with the `ctime` and size of `index.html` and of every file of the app's that had run by then. The next server puts them into the app's manifest, where a build has them, if each file is as it was, and so is the setup of [decision 180](#180-start-from-what-other-plugins-made-of-a-module-last-time). Once quiet, it reads them from the app, and if they differ it replaces them and reloads the page. An edit before then drops them. Without Vite's HMR no page could be told to reload, so the routes aren't kept.

**Why.** To find the routes, Angular starts the app and loads each `loadChildren` file, which a page then mostly doesn't use. On a GitHub runner with 4 cores, large-angular-vite-demo shows its first page after a restart in 7.4 s instead of 10.5, and the server holds 965 MB instead of 1,125 ([run 53128865025](https://github.com/push-based/vite-plugin-ngp/actions/runs/53128865025)).

Files alone don't settle it. Routes are what code returns, and it can read an environment variable or ask a service. That's why they're read again, and not only compared by file.

**Cost.** For a few seconds after a restart, routes that changed without a file are the old ones. Reading them again does the work the first page was spared, when nobody waits for it. Angular starts the app on the first page to find the routes, so that page's files are on the list, and a change to one of them while no server runs means the next start reads the routes first.

**Revisit when** `@angular/ssr` finds routes without loading every file, or keeps them itself.

## 175. Run only the modules an edit changed again on the server

*1 January 2027. Extends [173](#173-transform-the-servers-modules-before-the-runner-asks).*

**Decision.** In the dev server's `ssr` environment, a `hotUpdate` hook that runs after all others invalidates the modules of an edit and their importers in Vite's module graph, and returns an empty list. Vite then sends the module runner no full reload, which would clear everything it has. The next page's import of the entry runs the invalidated modules again and nothing else. Vite handles the edit itself if a module on the way accepts updates, if server code listens for `vite:beforeFullReload`, or if the last page failed while its modules were loading.

**Why.** A class edit cost the server a start: Angular's bundle, the app and its `server.ts` all ran again. In large-angular-vite-demo, whose server compiles the schemas of an API as it starts, that was most of the edit. On a GitHub runner with 4 cores, the page shows a class edit in 221 ms instead of 1,498, and the dev server holds 903 MB after 30 edits instead of 1,535 ([run 53130854521](https://github.com/push-based/vite-plugin-ngp/actions/runs/53130854521)). Template edits already worked this way, because Vite clears the runner only for a file that ran, and a template didn't.

A page asked for while everything ran again could also fail with `NG0203`, which the tests of this decision showed.

**Cost.** State in server modules outlives an edit to a page. That's mostly what people want, but code that counted on a clean start gets one only from an edit to its own files. A module that failed for a reason outside its files, such as a database that was down, would stay failed, which is why a failed page hands the next edit to Vite.

**Revisit when** Vite runs only what changed again in the module runner.

## 176. Build again in watch mode as a repeated build does

*1 January 2027. Supersedes what [104](#104-turn-ngps-incremental-compilation-off-in-a-build-that-runs-once) and the decisions after it say of `vite build --watch`.*

**Decision.** Every build of `vite build --watch` compiles its program ahead, on threads, and keeps it for the next, which compiles only the modules whose inputs changed. Nothing stays open between two builds. The environments share the program of the first build. After it, each bundle rebuilds when one of its own files changes, so each gets a program of its own, and only the browser's checks the types and is kept.

**Why.** Watch mode was left on the path from before the threads, for the incremental state ngp keeps in memory. It never used that state: Vite ends each build with `closeBundle`, which closed the compilers. So every save analyzed the app, went through all its modules on one thread and made each type-check block again. On a GitHub runner with 4 cores, large-angular-vite-demo without `ssr` builds again in 14 s instead of 61 after a template or a class edit, its first build takes 49 s instead of 97, and the process peaks at 4.3 to 4.4 GB instead of 9.5 to 12.5 ([run 53147831279](https://github.com/push-based/vite-plugin-ngp/actions/runs/53147831279)). After its last edit each watched build had written the same 7,373 files as a fresh one.

**Cost.** Vite doesn't wait for a watched build to close before it starts the next, and doesn't close one that failed. So `buildStart` waits for the last close, and closes what a failure left open. Without that a build could report the last one's type errors, which a test shows. Each environment has its compiler under its own name, because with Vite's `sharedConfigBuild` one plugin serves them all and the server's build, on closing, stopped the browser's type check. The tsconfig is read again for each build, for files added since.

**Revisit when** Rolldown's incremental builds are on by default in Vite. A build would then ask for the changed modules only.

## 177. Write declarations only for the files that go in the package

*1 January 2027. Extends [135](#135-build-libraries-with-ngps-partial-mode-in-ng-packagrs-layout).*

**Decision.** A library build emits the declarations of its entry points and of every file those reach by a relative import, in `types` as in code, and nothing else. ngp compiles a file the bundle never loaded only if it's one of them. `vite build --watch` hands each file that stayed the same to the next TypeScript program already parsed.

**Why.** An Nx workspace maps every library's name to its source in `tsconfig.base.json`, so the TypeScript program of one library holds the source of all those it imports. The build emitted all of it, and had ngp compile every Angular class in it first. None of that reached the package, because an import by name stays an import. In large-angular-vite-demo, `libs/blocks` has 335 modules and its build compiled 732 files of other libraries. On a GitHub runner with 4 cores that build takes 3.4 s instead of 6.4 and 0.7 GB instead of 1.1. Three more of the demo's libraries go from 4.9 to 2.4 s, 4.3 to 2.8 s and 3.6 to 3.1 s: the last one imports little (medians of 7).

It also failed a library for another one's code: a class TypeScript can't write a declaration for, such as an exported mixin with a private member, stopped the build of everything that imported it.

**Cost.** Each emitted declaration is parsed once more, to find what it imports. TypeScript orders the members of a union by when it first met them, so `'up' | 'down'` can come out as `'down' | 'up'` where it didn't before. Three libraries of the demo have such a change in 7 of 951 files, and the rest are the same byte for byte.

**Revisit when** TypeScript 7 has an API that emits declarations. Most of what's left of this step is its checker working out the types an export doesn't spell.

## 178. Analyze on four threads at most

*1 January 2027.*

**Decision.** The engine keeps all but four of ng-analyze's threads waiting ([pool.rs](../toolchain/engine/src/pool.rs)). A machine with four cores or fewer is as before.

**Why.** ng-analyze starts a thread for each core. Every step of an analysis looks up files in one table behind one lock, and in an app of NgModules, where each component can use its module's whole scope, threads spend most of their time waiting for it with the processor busy. On a laptop with 16 cores, Ever Gauzy's build burned 60 seconds of processor time in the analysis, 45 of them in that table. Its cold build now takes 12.3 s there instead of 15.3 and 52 seconds of processor time instead of 112, and Bitwarden's 9.9 s instead of 11.2 and 23 instead of 37. Kavita, OpenProject and the demo of 26,000 files build in the same time. So does Ever Gauzy's first page, with 6 seconds less of processor time. Three and six threads came out the same as four. These are laptop numbers, one to three builds each: GitHub's runners have four cores and can't show it.

**Cost.** ng-analyze has no option for the number, and its queries always run on its own pool. So the engine gives the other threads a task that never ends, as the first thing the pool hears of. That's an unusual thing to do, but it uses only what the crate exports, and Angular's source stays as it is. An app whose analysis would gain from more than four threads loses that. We know of none.

**Revisit when** ng-analyze takes a pool size, or its file table stops being one lock.

## 179. Keep a module with a warning for the next dev server

*1 January 2027. Extends [159](#159-serve-a-restarted-dev-servers-page-without-an-analysis).*

**Decision.** The dev server keeps a module that ngp has a warning for, and the next one serves it with the warning. A module with an error still isn't kept. After an edit, a module with a warning is compiled again whenever its closure hash changed, without first asking whether it would come out the same.

**Why.** Only modules without any diagnostic were kept. In an app of NgModules one module that isn't there costs the analysis of the whole program, so a single warning about a slot (NG8011) undid decision 159 for Ever Gauzy. On GitHub runners with 4 cores, medians of 7 restarts, its server holds 1,177 MB once the page is there instead of 1,571, for 11.1 s of processor time instead of 12.8, and the page paints in 10.57 s instead of 10.99. Seven apps without a warning on their start page come out the same ([run 53179371057](https://github.com/push-based/vite-plugin-ngp/actions/runs/53179371057)).

**Cost.** After an edit, a few more modules are compiled again than have to be: those with a warning that the edit reaches.

**Revisit when** ngp says which files a diagnostic follows from.

## 180. Start from what other plugins made of a module last time

*1 January 2027. Extends [159](#159-serve-a-restarted-dev-servers-page-without-an-analysis), and removes the third cost it names.*

**Decision.** The dev server writes down the code of each module that reached ngp otherwise than its file has it, next to a hash of the file. The next server gives that code to the analyzer before the first request, as it does a `fileReplacements` file, if the file is the same and so are the names of Vite's plugins, the times of the config and the files it imports, and the mode, base, `define` and variables Vite runs with ([setup.ts](../packages/vite-plugin-ngp/src/setup.ts)). A file that was edited while the server ran is left out.

**Why.** The hash of decision 159 is made from files. A module that typia or another plugin had changed never matched it, and neither did any module that imports one. On Super Productivity that was 739 modules, half of the page. On a GitHub runner with 4 cores, medians of 7 restarts, its page paints in 6.23 s instead of 7.11, for 12.7 s of processor time instead of 15.8, and its server holds 1,531 MB instead of 1,722. Seven apps whose plugins leave the code alone come out the same ([run 53179371057](https://github.com/push-based/vite-plugin-ngp/actions/runs/53179371057)).

**Cost.** It's a guess that the plugin does again what it did. When the module itself is asked for, its real code arrives, and if that's different, the server compiles what follows from it again. The page may have loaded a module that imports it by then, and then it loads again. It takes a plugin whose output follows from something else than the file, the config and its name, such as a file it reads by itself, and a module that reads a value from it at compile time. A first start has a gap without that: the analyzer reads the file before the plugin's code arrives, and the page gets the new one only after the next edit of a class or the next start.

**Revisit when** Vite keeps the output of its plugins between starts.

## 181. Answer with the page's last stylesheets, and check them afterwards

*1 January 2027.*

**Decision.** A restarted dev server answers a request for one of the page's own stylesheets with what the last server sent, if every file it came from, every folder those are in, and the setup of decision 180 are the same ([kept-page-styles.ts](../packages/vite-plugin-ngp/src/kept-page-styles.ts)). Vite compiles it once the page has been quiet for a second, and the page takes the new one over HMR if it differs, or loads again if there's an error to show. It uses only Vite's public API: a middleware, the `load` and `watchChange` hooks, `transformRequest` and `reloadModule`.

**Why.** A page paints nothing before its `<link>`s are there, and Tailwind 3 holds Node's thread for seconds while the browser also waits for modules. With decisions 159 and 168 that was most of what was left of a restart. On GitHub runners with 4 cores, medians of 7 restarts, Bitwarden paints in 0.55 s instead of 6.43 and renders in 7.0 s instead of 11.2. OpenProject paints in 0.55 s instead of 5.17, Super Productivity in 0.53 instead of 6.23, and five more apps 7 to 29% sooner. Processor time rises by 0 to 3%, and memory is level or lower in all but two apps: Bitwarden holds 1,358 MB once its page has settled instead of 1,159, and Super Productivity 1,628 instead of 1,531, while peaks are lower or level in all ([run 53179371057](https://github.com/push-based/vite-plugin-ngp/actions/runs/53179371057)).

This goes beyond Angular: these stylesheets never pass through ngp. It's here because people compare the dev server as a whole, and Vite has no cache for it.

We also measured how far the same idea goes for JavaScript. With all 3,256 module responses of Bitwarden's start page played back from a file, so that Vite did nothing for them, the page rendered in 2.70 s instead of 2.74 on a laptop, medians of 3. The browser is what takes the time there, so modules still go through Vite.

**Cost.** For a few seconds the page can show styles that are out of date for a reason no file shows, such as another version of a PostCSS plugin. Without Vite's HMR nobody would correct that, so it's off then. The compile now comes just after the page appears, and with Tailwind 3 an edit in that moment waits for it.

**Revisit when** Vite keeps transformed modules between starts.

## 182. Pause the type check while an edit reaches the page

*1 January 2027. Adds to [decision 139](#139-hold-a-template-update-only-when-it-needs-the-class-to-change-and-check-types-once-the-page-is-back).*

**Decision.** An edit that comes in while the dev server's checker runs stops it with `SIGSTOP`, and `SIGCONT` lets it go on once the next check could start: 200 ms after the last edit and once the server has been quiet for 100 ms, or 2 s after the 200 ms at the latest. A checker that starts meanwhile is stopped at once. Windows has no such signal, and there the check runs on as before.

**Why.** Decision 139 keeps a check from starting while the page loads. It did nothing about one that an earlier edit had started, and `tsgo`, the default, takes every core for as long as it runs: 4.9 s in a demo of 26,000 files on a GitHub runner with 4 cores. Edits that come some 2 s apart, until they're on the page, medians of 15 sessions with 10 edits of each kind ([run 53201003030](https://github.com/push-based/vite-plugin-ngp/actions/runs/53201003030)):

| | Class edit | Template edit | Check |
|---|---|---|---|
| `tsgo` before | 794 ms | 53 ms | 4.9 s |
| at priority 10 | 635 ms | 38 ms | 4.9 s |
| at priority 19, the lowest | 612 ms | 35 ms | 4.8 s |
| **paused** | **461 ms** | **26 ms** | 5.4 s |
| `tsrs` before, done in 1.3 s | 457 ms | 24 ms | 1.3 s |

Ending the check instead would hide type errors from someone who saves every few seconds: no check would ever finish. A paused one does.

**Cost.** A check that edits interrupt takes longer by what they take. Its memory stays while it's paused. If the server is killed in that moment, nothing tells the paused checker to go on, so a shell that waits on a pipe from the server ends it. That's one more process from a check's first pause to its end.

**Checked.** `type-check.test.mjs` pauses the real `tsgo` before and after its process starts, lets it go on and compares what it reports, and closes it while it's paused. Another test kills the server with `SIGKILL` at that moment and finds the checker gone.

**Revisit when** the checkers can stay open between checks and answer in a fraction of the time, or Windows is measured at a lower priority.

## 184. Ask the engine what another plugin's change means for a build

*1 January 2027. Extends [143](#143-compile-a-builds-program-on-threads-before-vite-asks-for-it).*

**Decision.** When another plugin changed a module before ngp had it, a build on threads asks the engine which of the program's other modules compile to something else for it ([plugin-edits.ts](../packages/vite-plugin-ngp/src/plugin-edits.ts)). Those are compiled again, after the changed one, and the rest stay as they were compiled from disk. With a plugin of the app's that can change a module first, every module passes through the transform hook. That's one in front with a `transform`, one anywhere whose `transform` has `order: 'pre'`, and one anywhere with a `load` hook, as this plugin loads nothing in a build: Rolldown's filter for Angular's code would hide a changed file that only has constants.

**Why.** The program is compiled from the files on disk. A component whose template is a constant in a file that a plugin rewrites got the constant as it is on disk, where a build on one thread has the rewritten one. Compiling every later module again would be right too, and would undo what the threads gain. The closures of [kept-program.ts](../packages/vite-plugin-ngp/src/kept-program.ts) already say what follows from a file's text.

**Types.** The program's own check has the files as they are on disk. When a change gives a file another type-check block, or takes its block away, the build checks the whole program again with the blocks of what the program is then. That counts a component that Vite had before the change came: it's in the bundle as it was, and its types are checked as they are, as on one thread. That's in a folder of its own, `type-check-changed`: the next build goes on from the program's blocks, and must find those of the files on disk.

**Cost.** The first such module has the build read the program once more, mostly from the record the last run left. A plugin that changes what every component follows from has all of them compiled twice. A module that Vite asked for before the changed one keeps what the disk says, as on one thread.

**Revisit when** ngp compiles a program from content it's given.

## 185. Run the fast dev server and the threaded build on Windows too

*1 January 2027. Supersedes the Windows exceptions in decisions [138](#138-find-the-files-with-ngmodules-first-so-the-dev-server-analyzes-only-what-the-page-asks-for), [143](#143-compile-a-builds-program-on-threads-before-vite-asks-for-it), [145](#145-answer-vites-scan-for-packages-from-the-program-the-engine-has-read), [147](#147-record-where-each-import-led-and-read-the-program-as-the-dev-server-starts), [159](#159-serve-a-restarted-dev-servers-page-without-an-analysis) and [162](#162-compile-a-cold-starts-first-page-on-a-thread), and adds to [182](#182-pause-the-type-check-while-an-edit-reaches-the-page).*

**Decision.** `toolchain/engine` translates paths itself. Everything the plugin gives it goes through `to_engine`, and every path it hands out through `from_engine` ([paths.rs](../toolchain/engine/src/paths.rs)), so its callers see only Vite's spelling. The analyzer's own methods keep the wrapper of [decision 97](#97-on-windows-hand-the-analyzer-its-own-spelling-of-every-path-and-take-vites-back), which now translates at once, through the crate's `enginePaths`, and no longer waits for the analyzer's `canonicalPaths`. With that, everything the plugin left out on Windows runs there. Where Linux stops a running type check, Windows gives it the lowest priority.

**Why.** Those features were left out because the crate compared paths as text, and nobody had a Windows machine to try them on. That left Windows with the dev server and the build of 22 December.

On `windows-latest` with 4 cores, large-angular-vite-demo with and without this, medians of four builds and six starts on two runners each (runs [1](https://github.com/push-based/vite-plugin-ngp/actions/runs/53207920138), [2](https://github.com/push-based/vite-plugin-ngp/actions/runs/53207927124), [3](https://github.com/push-based/vite-plugin-ngp/actions/runs/53207933671), [4](https://github.com/push-based/vite-plugin-ngp/actions/runs/53207940309)):

| | Without | With |
|---|---|---|
| Full build | 250 s, 11.3 GB | 108 s, 5.8 GB |
| Build again after one page changed | 182 s, 11.2 GB | 39 s, 6.4 GB |
| Cold start to the page | 24.5 s | 7.5 s |
| Restart to the page | 10.5 s | 5.2 s |
| Class edit | 1,035 ms | 915 ms |
| Template edit | 44 ms | 39 ms |

The output of every build was the same, file by file.

A file's stamp in the program's record has its number on the disk and the time anything about it last changed. Rust's standard library gives neither on Windows, so [windows.rs](../toolchain/engine/src/windows.rs) asks the system with two calls. The modification time alone wouldn't do: npm gives every file of a package the same one.

**Cost.** One `canonicalize` for each path that goes in, and a handle opened for each file that's stamped. 64 lines of Windows code with an `unsafe` block, which only CI compiles for real. A folder's listing can't say that a name isn't there when the name has a `~` or ends in a dot or a space, because Windows finds `RUNNER~1` under another name, so those are asked for one by one.

**Checked.** The plugin's whole test suite ran on `windows-latest` for the first time ([run](https://github.com/push-based/vite-plugin-ngp/actions/runs/53212735687)). Of 752 tests, 692 passed, and the failures said nothing against the plugin or the engine. Most were tests that compared paths with `\` to paths with `/`, or read Vite's cache while it moved. They were changed and pass there now ([1](https://github.com/push-based/vite-plugin-ngp/actions/runs/53214924851), [2](https://github.com/push-based/vite-plugin-ngp/actions/runs/53216319690)). Reading them turned up one bug no test covers: a library's template on another drive than the app wasn't watched. 26 failures stay: 11 need the wasm engine, one a browser, ten compare what `ngp-generate` prints, and four of `convert`'s stop at a line ending or an absolute import path.

**Revisit when** ngp's engine reads paths in Vite's spelling, which makes the translation unnecessary, or when Windows on arm64 gets an engine.

## 186. Make only the closures again that an edit can change

*2 January 2027. Adds to decisions [148](#148-keep-what-each-module-of-a-build-followed-from) and [159](#159-serve-a-restarted-dev-servers-page-without-an-analysis).*

**Decision.** The engine keeps the graph that the closures were made from, with what it worked out for each group of files that import each other. After an edit it starts at the edited file's group and goes on only to the groups whose answer differs ([closures.rs](../toolchain/engine/src/closures.rs)): up to what imports it, then down from any NgModule among those to the files it may declare. An edit that changes what a file imports, whether it names NgModule, or whether it can be declared has everything made again, as before.

**Why.** After a restart, every edit that others can see, such as another value of a field, waits for the closures before the page is told to reload. In large-angular-vite-demo, with 26,000 files, that was most of the plugin's share of a class edit, and all of the difference to Analog's `fastCompile`, which tells the page without analyzing the edit first. On GitHub runners with 4 cores the page is now told 5 ms after the save instead of 31, and the edit shows after 486 ms instead of 509, sooner on each of five runners (medians of 150 edits, [run](https://github.com/push-based/vite-plugin-ngp/actions/runs/53216316473)). Analog's took 486 ms in the same run.

**Cost.** The graph and its groups stay in memory. An edit to a file that most of the app imports takes as long as it did.

**Checked.** A test makes 120 random edits to 24 files with cycles and NgModules, and compares each answer with one made from scratch. It fails when the graph isn't made again for a new import, and when a module's change isn't passed down.

**Revisit when** a changed import is common enough in a class edit to matter.

## 188. Show the errors of the edited files before the whole app is checked

*2 January 2027. Adds to decisions [139](#139-hold-a-template-update-only-when-it-needs-the-class-to-change-and-check-types-once-the-page-is-back) and [182](#182-pause-the-type-check-while-an-edit-reaches-the-page).*

**Decision.** After an edit the dev server gives the checker a tsconfig with the edited files, their type-check blocks, and the files of the app that declare something global or add to another module. What it finds replaces what the last check of the whole app said of those files, and is shown. Then the whole app is checked, every time, and its answer replaces the whole list.

**Why.** `incremental` saves the checking, not the reading: TypeScript reads and binds every file of the program to check one. On GitHub runners with 4 cores, in large-angular-vite-demo with 26,000 files, from a save until the terminal names the error (medians of 20 edits on five runners, [run](https://github.com/push-based/vite-plugin-ngp/actions/runs/53227744455)):

| | Shown | Processor time | Memory |
|---|---:|---:|---:|
| `tsgo`, whole app | 5.59 s | 13.7 s | 1,573 MB |
| `tsgo`, edited first, then the whole app | 0.56 s | 14.6 s | 1,602 MB |
| `tsrs`, whole app | 1.83 s | 4.1 s | 627 MB |

`tsrs` showed the error after 0.44 s.

**What the first check can get wrong** lasts until the second one ends. It doesn't see what an edit does to other files, and an app whose files depend on each other without an import, in a way neither the build info nor the engine tells, can show an error in the edited file that isn't there.

**Cost.** A second checker process for a tenth of a second per edit. After each check of the whole app, its build info is read again, 24 ms for the demo, and 5 MB of it stay in memory.

**Left out.** Going without the second check: see [decision 189](#189-have-typescript-check-the-whole-app-every-time).

**Checked.** A test makes 90 edits per checker and compares what's known each time with a check from nothing.

**Revisit when** TypeScript 7 gets an API that keeps a program in memory: a check of the whole app could then be as quick.

## 189. Have TypeScript check the whole app every time

*2 January 2027.*

**Decision.** What a check of the whole app finds comes from TypeScript alone, which reads every file each time and decides by its own build info what to check again. The plugin doesn't keep errors, skip the check when it sees no change, or check a part of the app in its place. That holds for `vite build`, for a dev server that starts again, and for the check after an edit.

**Why.** A version that did the opposite was written and measured the same day, and never released. It compared a hash of every file with the last check's, and had only the files that differ checked while each of them offered others the same types. With the cache of the last build, large-angular-vite-demo with a changed method then built in 27.6 s instead of 35.2 on GitHub runners with 4 cores, with 82 s of processor time instead of 106 ([run](https://github.com/push-based/vite-plugin-ngp/actions/runs/53227744455)). Random edits of six real apps, some 500 of them, found no difference.

A review did, in about a dozen ways, and each could let a build pass that `ng build` fails. What a file offers others isn't only its exports: a script that becomes a module takes its globals away, and an unused local in a function without a declared type is an error of its own. What an import leads to follows from places that no list had: an earlier target in `paths`, a `.cts` file next to a `.d.cts`, a package's folder that's a link to another one now. A mistake in a tsconfig that another one extends changed nothing that was compared. Each can be added to the rule, and the rule is then a second TypeScript that has to stay in step with the first.

A type check that misses an error is worth less than a slow one, and nobody can tell which one they have.

**Cost.** A repeated build of that demo takes the 35.2 s, with 6.0 GB of memory instead of 4.4. Each edit in the dev server costs the whole check's processor time, as it always has.

**Checked.** Six of the review's cases are a test: a repeated check has to find what a check from nothing finds, with both checkers ([test](../packages/vite-plugin-ngp/test/type-check-edits.test.mjs)).

**Revisit when** TypeScript 7 gets an API that keeps a program in memory, or its build info lets it go without reading every file.

## 190. Give each run of Vite a type-check folder of its own

*2 January 2027. Adds to [decision 29](#29-type-check-with-tsgo-over-the-apps-sources-and-ngps-type-check-blocks-in-a-child-process).*

**Decision.** A build writes its type-check blocks, tsconfig and build info into `vite-plugin-ngp/type-check` in Vite's cache directory, and a dev server into `type-check-dev` beside it. The first write claims the folder with a lock file that has the process's number. While another run has it, the next free one of `type-check-2`, `type-check-3` and so on is used.

**Why.** Two runs of an app share a cache directory: two configurations built at once, or a build beside a dev server. Both wrote a component's block to the same path. With a `fileReplacements` entry for a template in one of the two, a production build checked the other's template: in five tries with both at once, two production builds passed with a type error, and two development builds failed for one they didn't have. A dev server that ran beside a build also believed that its own blocks were still there, until an edit wrote them again.

**A lock that's left behind.** A process that was killed can't remove its lock. Its number then belongs to no process, and the next run takes the folder over. The lock goes by the folder's real path, as a cache directory can be a link. Two runs that find the same old lock can't both have it: the one that creates a second file first looks again and moves that file into the lock's place. A lock from another machine counts for nothing, as in a cache that a CI job restored. So two containers that share a cache directory are as they were before.

A worker thread that was terminated can't remove its lock either, and its process still runs. Node doesn't say from another thread whether that one is still there, so the lock counts until the process ends, and the next worker starts with an empty folder.

**Cost.** The second of two runs at once has no build info of the first, and checks from nothing once. In watch mode and in the dev server the folder is claimed until the end.

**Checked.** Tests claim a folder from several processes, one of which is killed, and build two configurations at once.

**Revisit when** ngp's blocks don't have to be files.

## 191. Send a shared template to every component a page has loaded

*2 January 2027.*

**Decision.** An edit to a template goes to every component that uses it and that a browser has loaded. The page reloads when one of them can't take it. Two sources name the components: the analyzer, and the plugin's own program for files the analyzer hasn't read.

**Why.** The plugin sent the edit to the first component in ngp's list, and ngp moves a file to the end of its list when it analyzes it again. DSpace's home page has its template from a base class that two themes extend. In one [run on a GitHub runner](https://github.com/push-based/vite-plugin-ngp/actions/runs/53247447717) the edit went to a theme that wasn't on the page, and nothing changed there. In the run before, it had gone to the right one by luck. Since the dev server analyzes only what a page asks for, the list can also miss a component after a restart.

**Cost.** One update module for each loaded component, and a look at the analysis of those that aren't loaded.

**Checked.** Tests have two components share a template, in the normal and in the bundled dev mode, with a third one that the page knows of and hasn't loaded, and ask for the list after the analyzer has seen only one of them.

**Revisit when** Angular's runtime can find a component's subclasses by itself.

## 192. Let go of a stylesheet that a request waits for under another URL

*2 January 2027. Adds to [decision 181](#181-answer-with-the-pages-last-stylesheets-and-check-them-afterwards).*

**Decision.** While Vite's compile of a stylesheet is held back, the plugin looks every 50 ms at the requests that someone else is answering. It lets go of a stylesheet once one of them has its URL, and of all of them when requests are open and none has come or gone for a second. The stylesheets no longer depend on the app's `define`.

**Why.** Decision 181 waits for a quiet server, and a server with an open request isn't quiet. DSpace's page asks for `/dspace-theme.css`, and a middleware in its Vite config gives that request the URL of a Sass file. The plugin held that file back while the page waited for it, so each waited for the other until the limit of 60 s: on a GitHub runner the page was complete 63 s after a restart instead of 7.5 ([run 53247447717](https://github.com/push-based/vite-plugin-ngp/actions/runs/53247447717)). Nothing in Vite says which request a `load` belongs to, but a middleware changes the URL on the request itself, where the plugin can see it. A plugin that calls `transformRequest` leaves no such trace, and for that there's the second.

Bitwarden's config puts a random tag into `define`, and many apps put the time of the build there. [Decision 180](#180-start-from-what-other-plugins-made-of-a-module-last-time) counts `define` as part of the setup, so no start could use what the one before had kept. Vite writes no `define` into a stylesheet. What another plugin made of a module, and the routes of `@angular/ssr`, still depend on it.

**Cost.** A timer for each stylesheet that's held back, and a page whose plugin asks Vite directly waits for a second.

**Checked.** Three tests have a middleware that changes the URL at once, one that does so later, and one that calls `transformRequest`. Without the fix each of them waits for a minute.

**Revisit when** decision 181 is.

## 193. Report what an in-place edit left alone with the next edit

*2 January 2027. Extends [165](#165-ask-again-about-every-module-with-an-error-and-ask-one-thing-first-after-an-edit).*

**Decision.** The files that the analyzer reports stale with an edit go on the compiler's `untold` list at once. They leave it when Vite is told to compile them again, when the analyzer has been asked about them again and they came out the same (`affected`), or when they're compiled. An edit that the page gets in place leaves them on it, and every later report has them too.

**Why.** An edit to an inline template changes that component only, so the plugin sends the page that one and leaves the rest as it is. But the analyzer has dropped the components that use it, and reports a file once: nothing that happens to one of them later is reported until somebody asks about it. So a parent kept its output through an edit of its child's selector, or of a constant in its own template. With type-checking on, the check asks about every file half a second later, which hid it. A test that edits random apps in a running dev server and compares every module with a new server's found it, and the released versions have it too. The list existed already, for what a transform's own code makes stale.

It's filled before the plugin knows whether the edit goes in place, because the next edit may be in the compiler's queue already.

**Cost.** The first edit after an in-place one asks the analyzer about those files again, which the type check would have done.

**Checked.** edits-in-a-row.test.mjs and bundled-dev.test.mjs have the cases. 960 comparisons of a random app after random edits and restarts found no module that differs.

**Revisit when** ngp's analyzer reports a file that it has dropped and not analyzed since.

## 194. Key the output cache by where an import's injector span is, or that it has one

*2 January 2027. Corrects [66](#66-reuse-compiled-output-between-builds-and-test-runs).*

**Decision.** The cache key leaves out the metadata's ids, and the positions in the spans it has. It keeps the list `injectorImportRawSpans` as it is, and whether there's a span anywhere else.

**Why.** The key left out everything with a span, as the code's own text, which is in the key too, says what's where. But ngp puts a span into `injectorImportRawSpans` for each import of an NgModule that its injector needs, and it needs a standalone component only when that component imports an NgModule itself. So a change to the component's file changed the NgModule's output and not its key. The next build took the old output, without that import, and its providers were missing in the browser. Nothing was reported. The released versions have it too. A reviewer found it with an adversarial pass over the cache.

**Cost.** None we could measure: the list is there for NgModules only. Each module's entry is made once more with the new version, as with any change to the key.

**Checked.** A test has a component start and stop importing an NgModule, and compares the NgModule's output with one from an empty cache.

**Revisit when** ngp's metadata gets another field that depends on other files.

## 195. Restart the dev server when a file's name changes only in case

*2 January 2027.*

**Decision.** When the watcher reports a new file, and the dev server has had the same file under a name that differs only in case, the plugin restarts the dev server and says so.

**Why.** macOS and Windows take `child.ts` and `Child.ts` for one file. So does ngp's analyzer, which keeps the name it had first, whatever it's told later. The HMR id in the page's code then said `child.ts` and the update from the server `Child.ts`, so template edits never arrived, and a file that the analyzer reported stale was one Vite no longer used. Translating the name wherever the analyzer's results come in would take a change in a dozen places, for a rename that few make. A new analyzer has the right name from the start.

**Cost.** A restart, for each rename or each folder of them. The dev server keeps the first spelling of each path that Vite loads.

**Checked.** A test renames a file under a running dev server and edits its template after that. It's skipped on a disk that tells the two names apart.

**Revisit when** ngp's analyzer forgets a deleted file's name.

## 196. Compare every loaded module once many files have changed with new ones among them

*2 January 2027. Extends [165](#165-ask-again-about-every-module-with-an-error-and-ask-one-thing-first-after-an-edit) and [193](#193-report-what-an-in-place-edit-left-alone-with-the-next-edit).*

**Decision.** When two or more edits come within two seconds of one another and one of them is a new or a deleted file, the compiler compares each module that a page has with the metadata it was compiled from, 300 ms after the last edit (`confirm`). Those that differ are compiled again and the page reloads. Type-check blocks of files no page has loaded are made again. A check waits for this before it takes the blocks. In Vite's bundled dev mode, which has no way to make a module again without an edit of it, the dev server restarts.

**Why.** After a `git switch` the disk has every change, and ngp's analyzer hears of them one at a time. A new file makes it look up every import again. It then finds an NgModule that still imports a component by its old name, works out a scope without the component, and forgets its analysis of everyone who uses that NgModule (`evict_semantic_dependents` in its query engine). It reports none of them. What it holds no analysis of it doesn't report later either, so when the NgModule's own edit arrives, a page component keeps an import of the file that's gone. In OpenProject that was one of 1,450 modules after a switch of 300 files, in about half the tries. On random small apps it was one switch in six, and one in twelve in the released versions.

Three other ways were ruled out. We don't patch ngp. Telling it of all edits in one call doesn't work, as the watcher hasn't reported them all by then. And dropping everything after a new file would reload the page for each one you add.

Edits that leave every file in its place don't do it: 400 random switches without a rename left nothing stale.

**Cost.** For such a switch only: about one metadata request per loaded module, on the engine's threads, most of them for an analysis that's there already. The wasm engine, which can't do that beside the page, doesn't compare.

**Checked.** many-edits.test.mjs has orders of events that left a page stale before. Random switches: 1,170 on the compiler, 24 on a dev server and 24 in bundled dev mode, each there and back, every module compared with a new server's.

**Revisit when** ngp's analyzer reports what it forgets while it answers a question.

## 197. Compare every loaded module after an edit of an NgModule too

*2 January 2027. Supersedes [196](#196-compare-every-loaded-module-once-many-files-have-changed-with-new-ones-among-them).*

**Decision.** The comparison of decision 196 also runs after an edit of a TypeScript file that has or had `NgModule` in it. One such edit is enough, whenever it comes. A new or deleted file still counts only with the edit of another file beside it, and only `.ts` files count. A module that's being compiled then is compared once it's done, and no longer taken for one that differs. Modules that were last compiled with an error are compared too.

**Why.** Decision 196 says that edits which leave every file in its place forget nothing. That was wrong. ngp's analyzer forgets whoever uses a component whenever that component belongs to another NgModule than before, and two saves of two existing files do that: one adds the component to an NgModule, the other takes it from the NgModule it was in. In random small apps that were edited one save at a time, 12 of 240 had a stale module in the end, and in the released versions as many. With the new rule none of 360 had.

An edit of an `index.ts` that only passes names on never did it, in 300 tries. So there's no rule for that.

**Cost.** On OpenProject, with 1,458 modules on the page, 89 to 97 ms on a laptop after an edit of an NgModule's file, 300 ms after that edit, in pieces of at most 18 ms on Node's own thread. The page reloads only if something differed. In bundled dev mode the dev server restarts then.

**Checked.** many-edits.test.mjs. The random runs of decision 198 have these edits too, 202 of them one save at a time and 303 with renames behind an index file.

**Revisit when** ngp's analyzer reports what it forgets while it answers a question.

## 198. Leave the slow part of an edit to the last of many

*2 January 2027. Extends [165](#165-ask-again-about-every-module-with-an-error-and-ask-one-thing-first-after-an-edit).*

**Decision.** While edits of eight or more other files wait in the compiler's queue, an edit does only what it alone can: it tells the analyzer, and drops what the analyzer reports. Three things wait for the last edit in the queue. It asks again about the modules with an error, looks for the modules that a kept session served and that could come out another way, and hands the program record all files that changed. What it finds then isn't its own, so it reports that apart (`onFoundStale`) and the page reloads for it. A question to the program record before that has the record catch up first.

**Why.** Each of the three costs about the same for one file as for three hundred. In Super Productivity, a switch of 350 files took 12 to 20 seconds until the page was right, on a laptop. Now it takes about 3, and the released versions take 4 to 5.

A few files saved at once aren't worth it: a module that's found late costs the page a reload where its own edit may have gone in place. Eight is more than an editor saves for most renames. A file that's reported twice counts once, or a single save would look like two.

**Cost.** A second way through `dropChanged` and the program record, which has to end in the same place as the first. A deadlock between an edit and a question's catch-up came with it, and random runs found it.

**Checked.** edits-at-once.test.mjs runs the same edits with and without ten more files in the queue. 1,532 random runs came out as a new compiler's output, 564 of them with the limit at one file, so that two edits at once go the second way.

**Revisit when** the analyzer takes many edits in one call and reports each one's stale files.

## 199. Keep the macOS file watcher out of the compile threads

*2 January 2027. Extends [162](#162-compile-a-cold-starts-first-page-on-a-thread).*

**Decision.** The first thing a compile thread imports is a module that makes `require('fsevents')` fail there ([no-fsevents.ts](../packages/vite-plugin-ngp/src/no-fsevents.ts)).

**Why.** A thread uses Vite's parser, and Vite's package loads `fsevents` as it's imported. When Node stops a thread while that loads, Node-API refuses `fsevents` its calls, and `fsevents` answers with `abort()`. That ends the process, so a save in the first moments of a dev server could take the server down. It happened twice in runs of the test suite, and a loop that stops such threads at random gets there in a few hundred tries. ngp's addon and Rolldown's each took 2,000 or more of those without one.

Waiting until a thread has loaded before it's stopped would leave the same crash for a process that exits meanwhile. Taking the parser from Rolldown directly would depend on where a package manager, or Vite+, puts it.

**Cost.** `Module._load`, which Node doesn't document but many tools replace, is replaced in these threads. Vite takes the missing package as it does on Linux, and the threads watch nothing.

**Checked.** compile-worker.test.mjs asserts that a thread which has parsed a file hasn't loaded `fsevents`.

**Revisit when** Vite loads its watcher only to watch. The test fails then.

## 200. Compare every loaded module after any edit that reaches an NgModule

*2 January 2027. Supersedes [197](#197-compare-every-loaded-module-after-an-edit-of-an-ngmodule-too).*

**Decision.** The comparison of decision 197 runs after an edit of a TypeScript file when that file has or had `NgModule` in it, as before, and now also when the analyzer names such a file as stale for the edit. A file that no page has loaded counts as an NgModule's, once a loaded one is.

**Why.** An NgModule can take its `declarations` from an array in another file. Then a component moves to another NgModule by two saves of files that don't mention `NgModule`, and the analyzer forgets whoever uses it all the same. It does name the NgModule's file for such an edit, so that's what the plugin goes by.

**Cost.** In an app of NgModules the analyzer names the NgModule for most class edits too, so the comparison now follows nearly each of them. On OpenProject, with 1,458 modules on the page, that's 104 to 108 ms on a laptop for four of five edited components, and 265 ms for one that 205 files depend on. It starts 300 ms after the edit, and goes in pieces of about 20 ms on Node's own thread, 40 ms at most. An app of standalone components doesn't pay for it.

**Checked.** many-edits.test.mjs moves a component between two such arrays, in both orders.

**Revisit when** ngp's analyzer reports what it forgets while it answers a question.

## 201. Read the files again before a build of the whole bundle, in Vite's bundled dev mode

*2 January 2027. Adds to [171](#171-support-vites-bundled-dev-mode-through-rolldowns-hook-for-edits).*

**Decision.** In Vite's bundled dev mode, before a build of the whole bundle compiles its first module, the plugin reads every file the analyzer has the text of, and takes each one that differs into the analysis, as it does for an edit that's reported (`analyzeUnreported` in [index.ts](../packages/vite-plugin-ngp/src/index.ts)). A template that nobody has reported yet counts as changed when it was written after the analyzer opened. When the build before it failed, the plugin also drops what it kept of each edit for Rolldown's `hotUpdate`.

**Why.** Rolldown builds the whole bundle again for a page that loads after an edit failed to compile, and for the next edit after such a build failed. For that edit it calls neither `watchChange` nor `hotUpdate`, so the plugin didn't know a file had changed. Vite's watcher said so 15 to 130 ms later on a laptop. By then a module that depends on the file could be compiled already: a component whose pipe had just been renamed back, or whose template had just been repaired, failed once more with the error that was gone, and the bundle stayed failed until the next save. A server that started on a broken template did the same for its repair. And an edit that's kept for a `hotUpdate` that never comes made the plugin ignore a later save that put the same text back.

**Cost.** One read of each loaded file before such a build, which then compiles every module anyway. We haven't timed it on a large app. The first build has nothing loaded, and an edit that compiles doesn't start such a build. A file that's saved while the build runs is still found by the watcher alone.

**Checked.** bundled-dev.test.mjs holds Vite's watcher back by 300 ms, breaks and repairs a template and a file that a component takes its template from, with a page load in between, and saves the error again after an undo. It also starts a server on a broken template and repairs it.

**Revisit when** Rolldown tells plugins which files changed before it builds the bundle again.

## 202. Compile a component before its edit goes in place, in Vite's bundled dev mode

*2 January 2027. Adds to [171](#171-support-vites-bundled-dev-mode-through-rolldowns-hook-for-edits).*

**Decision.** In Vite's bundled dev mode, before the plugin sends the page an edit of a template or of an inline template in place, it compiles the component's file once and looks at what ngp reports (`hasError` in [index.ts](../packages/vite-plugin-ngp/src/index.ts)). With an error it sends nothing and hands the file to Rolldown, which compiles it again and fails with the error, as for any file. A warning is logged, and the edit goes in place.

**Why.** ngp's update module for a component comes without what a compile reports. An element that nothing declares (NG8001), and an unknown property, reference target or pipe (NG8002 to NG8004), are found by the compile alone, so in this mode nobody was told: the bundle keeps the file as it was, and no page asks for it again, not even after a reload. Without the mode Vite drops the file, and the next page compiles it. Failing the file, instead of logging beside the update, puts the error where Vite keeps every other one: in the terminal, in the overlay, and there again for each page that loads until it's repaired.

**Cost.** One more compile of the file for each template edit in the mode. The 33 ms for a template edit on [How it works](../site/content/how-it-works.md) was measured before this, and hasn't been measured again. A file with a warning logs it on each of its template edits.

**Checked.** bundled-dev.test.mjs saves NG8001 to NG8004 into a template, and NG8001 into an inline one: each is printed once, reaches the page, comes again for a page that loads and once for another file's edit, and is gone with the repair. A warning (NG8109) is logged and the template updates in place.

**Revisit when** ngp returns its diagnostics with an update module.

## 203. Ask Rolldown for one more build when an edit gets no `hotUpdate`, in Vite's bundled dev mode

*2 January 2027. Adds to [171](#171-support-vites-bundled-dev-mode-through-rolldowns-hook-for-edits) and [201](#201-read-the-files-again-before-a-build-of-the-whole-bundle-in-vites-bundled-dev-mode).*

**Decision.** In Vite's bundled dev mode, when an edit reaches a module the bundle has loaded and Rolldown has no `hotUpdate` for it, the plugin asks Rolldown's engine for one build of the whole bundle, and tells the page to reload once that's there (`rebuildBundle` in [index.ts](../packages/vite-plugin-ngp/src/index.ts)). There are two such edits:

- **One that's saved during a build of the whole bundle,** the first build included. From the build's first compile until the engine says the build is over, the plugin notes each edit it takes into the analysis. Then it reads every file that was written since the build began, as decision 201 does before a build, for the saves nobody has reported (`followBuild`).
- **One to a file Rolldown doesn't watch,** whenever it's saved: a file that's no module the bundle has loaded and no template of one. A component that failed when the server started never got to its imports, so the file its template comes from is one of these.

One build answers every edit that's saved until it compiles its first module. An edit that comes during that build is followed by another.

**Why.** Rolldown watches a file from the end of the build that first loads it, and calls no hook during a build. On Rolldown 1.2.14 a save in the `buildEnd` or `renderStart` of the first build got no `hotUpdate`, and one in its `generateBundle` got one. Vite's watcher reported these edits to the plugin, so the analyzer had them, but the bundle kept each module as it was compiled before: a template edit, a class edit, and an error (NG8001) that showed nowhere. Every page load got the older bundle until another file was saved. And a server that started on a broken template, with the template's text in a constant of another file, stayed broken after the repair.

Two other ways were left. Restarting the dev server needs nothing private, but it closes the compilers and every page's connection and opens them all again, and we didn't try what it does to a server that's closing. Adding what a failed compile read to the watched files would repair the second case and not the first.

**Cost.**

- Vite keeps the engine private. The plugin reads `bundledDev.devEngine` and `bundledDev._closed` from the client environment. Rolldown 1.2.14 ends the process when it's asked for a build after it has closed, so the plugin asks only while `_closed` is `false`. In a Vite that has neither, it asks for nothing, and such an edit waits for the next save, as it did.
- After each build of the whole bundle, one `stat` of every file the analyzer has the text of, and a read of those written since the build began. The build doesn't wait for it. We haven't timed it on a large app.
- Sometimes a build more than needed, and a second reload. In a build after the first, Rolldown reports a save of a file it watched already once the build is over, and the plugin's build follows as well. After a build that failed, Rolldown builds again for a file it watches, and so does the plugin if the save came during that build. A save in the moment between the end of a build and the plugin's look at it counts as one during the build.
- With HMR off and a plugin ahead of this one that changes modules, the analyzer never has a module as it is on disk, so each report of a save looks like news. The look after a build passes over a text it found the time before. Without that, one save during a build made nine builds in a row in one of six runs, and five in another.
- Not covered: a chunk Rolldown compiles when a page first asks for it, such as a lazy route's. A save during that compile hasn't been tried.
- Not covered either: a Sass partial that's saved during a build of the whole bundle, and a class that's saved in the moment between Vite's read of its file and the plugin's. The bundle has both as they were until the next save. Rolldown misses every file's save then, also in an app without this plugin, and the plugin makes up for it only where its analyzer knows the file.

**Checked.** bundled-dev.test.mjs holds the first build while it saves a template, a class and a constant twice, and the build that follows while it saves another template: all four are in the bundle after three builds, and a fourth doesn't come. It saves an error during the first build and the repair when the build that follows has failed, closes a server while a build is due, and starts two servers on an error that a file they never loaded repairs. An edit of a file that nothing imports, or that only a type comes from, builds nothing.

**Revisit when** Rolldown reports a save that comes during a build, or Vite has a public way to ask for a build.

## 204. Compile a file as it was last saved when a save crosses its request, by the text Vite read

*2 January 2027.*

**Decision.** When a save of a file is reported after Vite read it for a request, and before the request is compiled, the compiler takes the text of the save: one it has already, one that waits behind another edit, or one that's reported while the analyzer works (`asSaved` in [compiler.ts](../packages/vite-plugin-ngp/src/compiler.ts)). It doesn't for a module that another plugin rewrote. To tell, the plugin compares what it's given with the text Vite read, which it takes from `originalCode` of the context Vite's dev server calls `transform` with (`originalOf` in [index.ts](../packages/vite-plugin-ngp/src/index.ts)). That field isn't public.

**Why.** The analyzer describes the newest text by positions in it. With an older text the request failed with `Invalid code point NaN` or `range 64–147 is out of bounds`, or got code that doesn't run. Without the text Vite read, a rewritten module can't be told from an older one: one that a plugin made of the save was taken for older, and the page got it without the other plugin's change.

**Cost.** In a Vite without the field, the compiler goes by what it has seen of a file before, as it did, and the first request for a rewritten module that a save crosses can lose the other plugin's change. The page reloads in either case. A module that was rewritten from the text before the save isn't covered: [Handling an edit](../site/content/how-it-works.md#handling-an-edit) says so.

**Checked.** many-edits.test.mjs reports a save in each of these moments and compares the request with one made after the save. edit-order.test.mjs does it on a dev server with a slow plugin in front, and fails when Vite's field is gone.

**Revisit when** a new Vite is supported: look whether `originalCode` is still there.
