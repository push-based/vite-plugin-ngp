## 22.4.0-next.2.8 (2027-01-02)

### 🚀 Features

- **vite-plugin-ngp:** write the service worker manifest with serviceworker ([#306](https://github.com/push-based/vite-plugin-ngp/pull/306), [#292](https://github.com/push-based/vite-plugin-ngp/issues/292))

### 🩹 Fixes

- **bench:** read all of a process's output before counting its tests ([d8b6fa36](https://github.com/push-based/vite-plugin-ngp/commit/d8b6fa36))
- **vite-plugin-ngp:** keep a build from hanging when another plugin changes a module ([ec376fed](https://github.com/push-based/vite-plugin-ngp/commit/ec376fed))
- **vite-plugin-ngp:** compile a cached module again when a slot it uses changes ([d3a340d2](https://github.com/push-based/vite-plugin-ngp/commit/d3a340d2))
- **vite-plugin-ngp:** compile a repaired NgModule's other components again ([bb955ac5](https://github.com/push-based/vite-plugin-ngp/commit/bb955ac5))
- **vite-plugin-ngp:** find a component stylesheet whatever its path ([5579d599](https://github.com/push-based/vite-plugin-ngp/commit/5579d599))
- **vite-plugin-ngp:** keep a watched build in step with its translation files ([c1906260](https://github.com/push-based/vite-plugin-ngp/commit/c1906260))
- **vite-plugin-ngp:** keep the page in step when edits and requests overlap ([e182ff63](https://github.com/push-based/vite-plugin-ngp/commit/e182ff63))
- **vite-plugin-ngp:** compile a component again that was saved while it waited ([34925179](https://github.com/push-based/vite-plugin-ngp/commit/34925179))
- **vite-plugin-ngp:** build again in vite build --watch when a template is saved ([baeaebd1](https://github.com/push-based/vite-plugin-ngp/commit/baeaebd1))
- **vite-plugin-ngp:** prerender in vite build --watch whichever bundle comes last ([73058b4c](https://github.com/push-based/vite-plugin-ngp/commit/73058b4c))
- **vite-plugin-ngp:** exit after a library build with sass-embedded ([cbf16488](https://github.com/push-based/vite-plugin-ngp/commit/cbf16488))
- **vite-plugin-ngp:** build a watched library again when a type-only import is edited ([2aca19e0](https://github.com/push-based/vite-plugin-ngp/commit/2aca19e0))
- **vite-plugin-ngp:** let two compilers write one generated tsconfig on windows ([7e20d242](https://github.com/push-based/vite-plugin-ngp/commit/7e20d242))
- **vite-plugin-ngp:** check the types of the entry in a tsconfig's files list ([7650a406](https://github.com/push-based/vite-plugin-ngp/commit/7650a406))
- **vite-plugin-ngp:** compile a cached module again when a slot is commented out ([103b34eb](https://github.com/push-based/vite-plugin-ngp/commit/103b34eb))
- **vite-plugin-ngp:** remove the page of a route that a watched build stops prerendering ([eb4a4600](https://github.com/push-based/vite-plugin-ngp/commit/eb4a4600))
- **vite-plugin-ngp:** check a library's type-only component as it was last saved ([1fcf803b](https://github.com/push-based/vite-plugin-ngp/commit/1fcf803b))
- **vite-plugin-ngp:** find a library's typeRoots from the folder of its own tsconfig ([62e6fb92](https://github.com/push-based/vite-plugin-ngp/commit/62e6fb92))
- **vite-plugin-ngp:** render pages of an index.html whose base is %BASE_URL% in dev ([99ef9aa6](https://github.com/push-based/vite-plugin-ngp/commit/99ef9aa6))
- **vite-plugin-ngp:** find the type errors an edit to a global type causes ([9b1d93c1](https://github.com/push-based/vite-plugin-ngp/commit/9b1d93c1))
- **vite-plugin-ngp:** give the service worker the page from before prerendering in watch mode ([527e3799](https://github.com/push-based/vite-plugin-ngp/commit/527e3799))

### 📦 Build

- test with tsrs 7.1.0, the first stable release ([b90218d5](https://github.com/push-based/vite-plugin-ngp/commit/b90218d5))

### ❤️ Thank You

- Akib @MeAkib
- ChristopherPHolder

## 22.3.7 (2027-01-02)

### 🚀 Features

- **vite-plugin-ngp:** write the service worker manifest with serviceworker ([#306](https://github.com/push-based/vite-plugin-ngp/pull/306), [#292](https://github.com/push-based/vite-plugin-ngp/issues/292))

### 🩹 Fixes

- **bench:** read all of a process's output before counting its tests ([7c5a8b10](https://github.com/push-based/vite-plugin-ngp/commit/7c5a8b10))
- **vite-plugin-ngp:** keep a build from hanging when another plugin changes a module ([80d444e6](https://github.com/push-based/vite-plugin-ngp/commit/80d444e6))
- **vite-plugin-ngp:** compile a cached module again when a slot it uses changes ([0f8764c5](https://github.com/push-based/vite-plugin-ngp/commit/0f8764c5))
- **vite-plugin-ngp:** compile a repaired NgModule's other components again ([7725e56e](https://github.com/push-based/vite-plugin-ngp/commit/7725e56e))
- **vite-plugin-ngp:** find a component stylesheet whatever its path ([4f1b06a6](https://github.com/push-based/vite-plugin-ngp/commit/4f1b06a6))
- **vite-plugin-ngp:** keep a watched build in step with its translation files ([3d669b51](https://github.com/push-based/vite-plugin-ngp/commit/3d669b51))
- **vite-plugin-ngp:** keep the page in step when edits and requests overlap ([f0768d2c](https://github.com/push-based/vite-plugin-ngp/commit/f0768d2c))
- **vite-plugin-ngp:** compile a component again that was saved while it waited ([053efc61](https://github.com/push-based/vite-plugin-ngp/commit/053efc61))
- **vite-plugin-ngp:** build again in vite build --watch when a template is saved ([b1c90a65](https://github.com/push-based/vite-plugin-ngp/commit/b1c90a65))
- **vite-plugin-ngp:** prerender in vite build --watch whichever bundle comes last ([e323859a](https://github.com/push-based/vite-plugin-ngp/commit/e323859a))
- **vite-plugin-ngp:** let two compilers write one generated tsconfig on windows ([b0d772cd](https://github.com/push-based/vite-plugin-ngp/commit/b0d772cd))
- **vite-plugin-ngp:** check the types of the entry in a tsconfig's files list ([a346a944](https://github.com/push-based/vite-plugin-ngp/commit/a346a944))
- **vite-plugin-ngp:** compile a cached module again when a slot is commented out ([6a6c2ae4](https://github.com/push-based/vite-plugin-ngp/commit/6a6c2ae4))
- **vite-plugin-ngp:** remove the page of a route that a watched build stops prerendering ([1721ff76](https://github.com/push-based/vite-plugin-ngp/commit/1721ff76))
- **vite-plugin-ngp:** render pages of an index.html whose base is %BASE_URL% in dev ([2a0a382a](https://github.com/push-based/vite-plugin-ngp/commit/2a0a382a))
- **vite-plugin-ngp:** find the type errors an edit to a global type causes ([de76cccf](https://github.com/push-based/vite-plugin-ngp/commit/de76cccf))
- **vite-plugin-ngp:** give the service worker the page from before prerendering in watch mode ([ec35a63b](https://github.com/push-based/vite-plugin-ngp/commit/ec35a63b))

### 📦 Build

- test with tsrs 7.1.0, the first stable release ([da5e3e5f](https://github.com/push-based/vite-plugin-ngp/commit/da5e3e5f))

### ❤️ Thank You

- Akib @MeAkib
- ChristopherPHolder

## 22.4.0-next.2.7 (2026-12-31)

### 🩹 Fixes

- **vite-plugin-ngp:** keep one copy of a component a lazy route imports after an hmr edit ([#283](https://github.com/push-based/vite-plugin-ngp/pull/283), [#281](https://github.com/push-based/vite-plugin-ngp/issues/281))
- **vite-plugin-ngp:** update a stylesheet that scans a template edited in place ([#287](https://github.com/push-based/vite-plugin-ngp/pull/287), [#282](https://github.com/push-based/vite-plugin-ngp/issues/282))
- **vite-plugin-ngp:** write a library's edited templates and stylesheets in vite build --watch ([#302](https://github.com/push-based/vite-plugin-ngp/pull/302), [#298](https://github.com/push-based/vite-plugin-ngp/issues/298))

### ❤️ Thank You

- ChristopherPHolder
- Jay @jay23606
- PR-AI @pr-ai
- Shuaib Hasan Akib @MeAkib

## 22.3.6 (2026-12-31)

### 🩹 Fixes

- **vite-plugin-ngp:** keep one copy of a component a lazy route imports after an hmr edit ([#283](https://github.com/push-based/vite-plugin-ngp/pull/283), [#281](https://github.com/push-based/vite-plugin-ngp/issues/281))
- **vite-plugin-ngp:** update a stylesheet that scans a template edited in place ([#287](https://github.com/push-based/vite-plugin-ngp/pull/287), [#282](https://github.com/push-based/vite-plugin-ngp/issues/282))

### ❤️ Thank You

- ChristopherPHolder
- Shuaib Hasan Akib @MeAkib

## 22.3.5 (2026-12-28)

### 🚀 Features

- **vite-plugin-ngp:** add an assets option that copies and serves files like angular.json's ([#288](https://github.com/push-based/vite-plugin-ngp/pull/288))
- **vite-plugin-ngp:** convert build and dev-server targets to vite ([#289](https://github.com/push-based/vite-plugin-ngp/pull/289))

### ❤️ Thank You

- Christopher Holder @ChristopherPHolder

## 22.4.0-next.2.6 (2026-12-28)

### 🚀 Features

- **vite-plugin-ngp:** add an assets option that copies and serves files like angular.json's ([#288](https://github.com/push-based/vite-plugin-ngp/pull/288))
- **vite-plugin-ngp:** convert build and dev-server targets to vite ([#289](https://github.com/push-based/vite-plugin-ngp/pull/289))

### ❤️ Thank You

- Christopher Holder @ChristopherPHolder

## 22.4.0-next.2.5 (2026-12-27)

### 🚀 Features

- **vite-plugin-ngp:** build libraries with ngp's partial mode ([#268](https://github.com/push-based/vite-plugin-ngp/pull/268))

### ❤️ Thank You

- Christopher Holder @ChristopherPHolder

## 22.3.4 (2026-12-26)

### 🚀 Features

- **vite-plugin-ngp:** add setupTestBed, spec polyfills and fakeAsync under vitest ([#274](https://github.com/push-based/vite-plugin-ngp/pull/274))
- **vite-plugin-ngp:** add a generator that converts unit-test targets to vitest ([#275](https://github.com/push-based/vite-plugin-ngp/pull/275))
- **vite-plugin-ngp:** run jsdom specs in vitest's vmThreads pool by default ([#277](https://github.com/push-based/vite-plugin-ngp/pull/277))

### ❤️ Thank You

- Christopher Holder @ChristopherPHolder

## 22.4.0-next.2.4 (2026-12-26)

### 🚀 Features

- **vite-plugin-ngp:** add setupTestBed, spec polyfills and fakeAsync under vitest ([#274](https://github.com/push-based/vite-plugin-ngp/pull/274))
- **vite-plugin-ngp:** add a generator that converts unit-test targets to vitest ([#275](https://github.com/push-based/vite-plugin-ngp/pull/275))
- **vite-plugin-ngp:** run jsdom specs in vitest's vmThreads pool by default ([#277](https://github.com/push-based/vite-plugin-ngp/pull/277))

### ❤️ Thank You

- Christopher Holder @ChristopherPHolder

## 22.3.3 (2026-12-23)

### 🩹 Fixes

- **vite-plugin-ngp:** keep vitest watch from compiling a template read mid-save ([#267](https://github.com/push-based/vite-plugin-ngp/pull/267), [#266](https://github.com/push-based/vite-plugin-ngp/issues/266))
- **vite-plugin-ngp:** keep a browser's pending update when the server compiles the component ([#260](https://github.com/push-based/vite-plugin-ngp/pull/260), [#258](https://github.com/push-based/vite-plugin-ngp/issues/258))
- **vite-plugin-ngp:** report a missing styleUrl file as ng2008 ([#265](https://github.com/push-based/vite-plugin-ngp/pull/265), [#263](https://github.com/push-based/vite-plugin-ngp/issues/263))

### ❤️ Thank You

- Christopher Holder @ChristopherPHolder
- ChristopherPHolder
- Shuaib Hasan Akib @MeAkib

## 22.4.0-next.2.3 (2026-12-23)

### 🩹 Fixes

- **vite-plugin-ngp:** keep vitest watch from compiling a template read mid-save ([#267](https://github.com/push-based/vite-plugin-ngp/pull/267), [#266](https://github.com/push-based/vite-plugin-ngp/issues/266))
- **vite-plugin-ngp:** keep a browser's pending update when the server compiles the component ([#260](https://github.com/push-based/vite-plugin-ngp/pull/260), [#258](https://github.com/push-based/vite-plugin-ngp/issues/258))
- **vite-plugin-ngp:** report a missing styleUrl file as ng2008 ([#265](https://github.com/push-based/vite-plugin-ngp/pull/265), [#263](https://github.com/push-based/vite-plugin-ngp/issues/263))

### ❤️ Thank You

- Christopher Holder @ChristopherPHolder
- ChristopherPHolder
- Shuaib Hasan Akib @MeAkib

## 22.3.2 (2026-12-22)

### 🩹 Fixes

- **vite-plugin-ngp:** render the first page with angular ssr on windows ([#259](https://github.com/push-based/vite-plugin-ngp/pull/259))

### ❤️ Thank You

- Christopher Holder @ChristopherPHolder

## 22.4.0-next.2.2 (2026-12-22)

### 🩹 Fixes

- **vite-plugin-ngp:** render the first page with angular ssr on windows ([#259](https://github.com/push-based/vite-plugin-ngp/pull/259))

### ❤️ Thank You

- Christopher Holder @ChristopherPHolder

## 22.4.0-next.2.1 (2026-12-22)

### 🩹 Fixes

- **vite-plugin-ngp:** match entries and replaced files by vite's path on windows ([#254](https://github.com/push-based/vite-plugin-ngp/pull/254), [#249](https://github.com/push-based/vite-plugin-ngp/issues/249))
- **vite-plugin-ngp:** find angular libraries listed as peer dependencies ([#245](https://github.com/push-based/vite-plugin-ngp/pull/245), [#39](https://github.com/push-based/vite-plugin-ngp/issues/39))

### 🔥 Performance

- **vite-plugin-ngp:** take a build's type-check blocks from the main compiler ([#239](https://github.com/push-based/vite-plugin-ngp/pull/239))
- **vite-plugin-ngp:** skip source maps in a build that emits none ([#240](https://github.com/push-based/vite-plugin-ngp/pull/240))
- **vite-plugin-ngp:** skip the build optimizer for compiled modules it leaves as they are ([#241](https://github.com/push-based/vite-plugin-ngp/pull/241))
- **vite-plugin-ngp:** run the analyzer over a build's program ahead of its transforms ([#242](https://github.com/push-based/vite-plugin-ngp/pull/242))

### ❤️ Thank You

- Christopher Holder @ChristopherPHolder
- Shuaib Hasan Akib @MeAkib

## 22.3.1 (2026-12-22)

### 🩹 Fixes

- **vite-plugin-ngp:** match entries and replaced files by vite's path on windows ([#254](https://github.com/push-based/vite-plugin-ngp/pull/254), [#249](https://github.com/push-based/vite-plugin-ngp/issues/249))
- **vite-plugin-ngp:** find angular libraries listed as peer dependencies ([#245](https://github.com/push-based/vite-plugin-ngp/pull/245), [#39](https://github.com/push-based/vite-plugin-ngp/issues/39))

### 🔥 Performance

- **vite-plugin-ngp:** take a build's type-check blocks from the main compiler ([#239](https://github.com/push-based/vite-plugin-ngp/pull/239))
- **vite-plugin-ngp:** skip source maps in a build that emits none ([#240](https://github.com/push-based/vite-plugin-ngp/pull/240))
- **vite-plugin-ngp:** skip the build optimizer for compiled modules it leaves as they are ([#241](https://github.com/push-based/vite-plugin-ngp/pull/241))
- **vite-plugin-ngp:** run the analyzer over a build's program ahead of its transforms ([#242](https://github.com/push-based/vite-plugin-ngp/pull/242))

### ❤️ Thank You

- Christopher Holder @ChristopherPHolder
- Shuaib Hasan Akib @MeAkib

## 22.4.0-next.2 (2026-12-20)

### 🚀 Features

- **vite-plugin-ngp:** add inlineStyleLanguage for sass and less in inline styles ([#194](https://github.com/push-based/vite-plugin-ngp/issues/194))
- **vite-plugin-ngp:** add processInlineCss for PostCSS on plain-CSS inline styles ([e5a703a](https://github.com/push-based/vite-plugin-ngp/commit/e5a703a))
- **vite-plugin-ngp:** process plain-CSS inline styles by default, like the CLI ([fa74335](https://github.com/push-based/vite-plugin-ngp/commit/fa74335))

### 🩹 Fixes

- **vite-plugin-ngp:** keep the optional peer @angular/localize out of the type declarations ([#193](https://github.com/push-based/vite-plugin-ngp/pull/193), [#176](https://github.com/push-based/vite-plugin-ngp/issues/176))
- **vite-plugin-ngp:** give ngp's engine one path per file on Windows ([#196](https://github.com/push-based/vite-plugin-ngp/pull/196), [#181](https://github.com/push-based/vite-plugin-ngp/issues/181), [#182](https://github.com/push-based/vite-plugin-ngp/issues/182), [#185](https://github.com/push-based/vite-plugin-ngp/issues/185))
- **vite-plugin-ngp:** set an NgModule component's scope from the NgModule's file in the dev server ([#199](https://github.com/push-based/vite-plugin-ngp/pull/199), [#198](https://github.com/push-based/vite-plugin-ngp/issues/198))

### 🔥 Performance

- **vite-plugin-ngp:** skip ngp's rebuild bookkeeping in a one-shot build ([#209](https://github.com/push-based/vite-plugin-ngp/pull/209))

### 📦 Build

- move main to angular 22.4.0-next.2 ([#224](https://github.com/push-based/vite-plugin-ngp/pull/224))

### ❤️ Thank You

- Christopher Holder @ChristopherPHolder
- ChristopherPHolder

## 22.3.0 (2026-12-20)

### 🚀 Features

- **vite-plugin-ngp:** add inlineStyleLanguage for sass and less in inline styles ([#194](https://github.com/push-based/vite-plugin-ngp/issues/194))
- **vite-plugin-ngp:** add processInlineCss for PostCSS on plain-CSS inline styles ([e5a703a](https://github.com/push-based/vite-plugin-ngp/commit/e5a703a))
- **vite-plugin-ngp:** process plain-CSS inline styles by default, like the CLI ([fa74335](https://github.com/push-based/vite-plugin-ngp/commit/fa74335))

### 🩹 Fixes

- **vite-plugin-ngp:** keep the optional peer @angular/localize out of the type declarations ([#193](https://github.com/push-based/vite-plugin-ngp/pull/193), [#176](https://github.com/push-based/vite-plugin-ngp/issues/176))
- **vite-plugin-ngp:** give ngp's engine one path per file on Windows ([#196](https://github.com/push-based/vite-plugin-ngp/pull/196), [#181](https://github.com/push-based/vite-plugin-ngp/issues/181), [#182](https://github.com/push-based/vite-plugin-ngp/issues/182), [#185](https://github.com/push-based/vite-plugin-ngp/issues/185))
- **vite-plugin-ngp:** set an NgModule component's scope from the NgModule's file in the dev server ([#199](https://github.com/push-based/vite-plugin-ngp/pull/199), [#198](https://github.com/push-based/vite-plugin-ngp/issues/198))

### 🔥 Performance

- **vite-plugin-ngp:** skip ngp's rebuild bookkeeping in a one-shot build ([#209](https://github.com/push-based/vite-plugin-ngp/pull/209))

### ❤️ Thank You

- Christopher Holder @ChristopherPHolder
- ChristopherPHolder

## 0.4.7 (2026-12-08)

### 🩹 Fixes

- **vite-plugin-ngp:** load dev stylesheets and the type-check overlay on a page of another origin ([#184](https://github.com/push-based/vite-plugin-ngp/pull/184), [#183](https://github.com/push-based/vite-plugin-ngp/issues/183))

### ❤️ Thank You

- Christopher Holder @ChristopherPHolder

## 0.4.6 (2026-12-05)

### 🚀 Features

- **vite-plugin-ngp:** ship a native ngp engine for windows x64 ([#179](https://github.com/push-based/vite-plugin-ngp/pull/179))

### ❤️ Thank You

- Christopher Holder @ChristopherPHolder

## 0.4.5 (2026-12-05)

### 🚀 Features

- **create-ngp:** add a monorepo layout with the app in apps/web and a library in libs/ui ([89098db](https://github.com/push-based/vite-plugin-ngp/commit/89098db))
- **vite-plugin-ngp:** add an ngp-generate command for components, services and pipes ([8d21f58](https://github.com/push-based/vite-plugin-ngp/commit/8d21f58))
- **vite-plugin-ngp:** add routes, library exports and an application schematic to ngp-generate ([#150](https://github.com/push-based/vite-plugin-ngp/pull/150), [#144](https://github.com/push-based/vite-plugin-ngp/issues/144), [#145](https://github.com/push-based/vite-plugin-ngp/issues/145), [#146](https://github.com/push-based/vite-plugin-ngp/issues/146))
- **vite-plugin-ngp:** link each error and warning to its troubleshooting entry ([#172](https://github.com/push-based/vite-plugin-ngp/pull/172))

### 🩹 Fixes

- **site:** split the footer into two rows with links and build info ([#135](https://github.com/push-based/vite-plugin-ngp/pull/135))
- **site:** split the footer into brand, link columns and a credit row ([#166](https://github.com/push-based/vite-plugin-ngp/pull/166))
- **vite-plugin-ngp:** add component templates outside vite's root to the watcher ([ae0717f](https://github.com/push-based/vite-plugin-ngp/commit/ae0717f))
- **vite-plugin-ngp:** read the nearest package.json above vite's root ([1e9eb59](https://github.com/push-based/vite-plugin-ngp/commit/1e9eb59))
- **vite-plugin-ngp:** install typescript 7's platform binary instead of the typescript7 alias ([#138](https://github.com/push-based/vite-plugin-ngp/pull/138), [#132](https://github.com/push-based/vite-plugin-ngp/issues/132))
- **vite-plugin-ngp:** resolve inherited tsconfig file patterns ([#178](https://github.com/push-based/vite-plugin-ngp/pull/178))

### ❤️ Thank You

- Christopher Holder @ChristopherPHolder
- ChristopherPHolder

## 0.4.4 (2026-12-02)

### 🩹 Fixes

- **create-ngp:** set the size budgets ng new sets in both templates ([#102](https://github.com/push-based/vite-plugin-ngp/pull/102), [#98](https://github.com/push-based/vite-plugin-ngp/issues/98))
- **create-ngp:** support yarn create under yarn 2 and later ([#106](https://github.com/push-based/vite-plugin-ngp/pull/106), [#101](https://github.com/push-based/vite-plugin-ngp/issues/101))
- **vite-plugin-ngp:** build ngp from angular 22.3.2 ([#105](https://github.com/push-based/vite-plugin-ngp/pull/105), [#93](https://github.com/push-based/vite-plugin-ngp/issues/93))

### ❤️ Thank You

- Christopher Holder @ChristopherPHolder

## 0.4.3 (2026-11-27)

### 🩹 Fixes

- **vite-plugin-ngp:** write the entry tsconfig through a temporary file of its own ([#70](https://github.com/push-based/vite-plugin-ngp/pull/70))
- **vite-plugin-ngp:** add the event dispatch contract to the server's document ([#69](https://github.com/push-based/vite-plugin-ngp/pull/69), [#68](https://github.com/push-based/vite-plugin-ngp/issues/68))

### ❤️ Thank You

- Christopher Holder @ChristopherPHolder

## 0.4.2 (2026-11-26)

### 🚀 Features

- run @angular/ssr under ssr: true, and scaffold app-ssr like ng new --ssr ([#60](https://github.com/push-based/vite-plugin-ngp/pull/60), [#59](https://github.com/push-based/vite-plugin-ngp/issues/59))
- **vite-plugin-ngp:** accept every Angular 22.3 release from rc.0 ([#57](https://github.com/push-based/vite-plugin-ngp/issues/57))
- **vite-plugin-ngp:** add a cache.dir option for one output cache per workspace ([#62](https://github.com/push-based/vite-plugin-ngp/pull/62), [#34](https://github.com/push-based/vite-plugin-ngp/issues/34))
- **vite-plugin-ngp:** add a workspaceRoot option for one compile per module in a workspace ([#63](https://github.com/push-based/vite-plugin-ngp/pull/63))
- **vite-plugin-ngp:** add test.externalLibraries, linked by a Node module hook ([#65](https://github.com/push-based/vite-plugin-ngp/pull/65), [#64](https://github.com/push-based/vite-plugin-ngp/issues/64))

### ❤️ Thank You

- Christopher Holder @ChristopherPHolder
- ChristopherPHolder

## 0.4.1 (2026-11-25)

### 🚀 Features

- **create-ngp:** scaffold an angular app on the plugin with npm create @push-based/ngp ([#43](https://github.com/push-based/vite-plugin-ngp/pull/43), [#14](https://github.com/push-based/vite-plugin-ngp/issues/14), [#18](https://github.com/push-based/vite-plugin-ngp/issues/18))
- **vite-plugin-ngp:** add test.jitCompat so TestBed overrides keep NgModule scopes ([#51](https://github.com/push-based/vite-plugin-ngp/pull/51))
- **vite-plugin-ngp:** add test.extendedDiagnostics to report extended checks as warnings ([#52](https://github.com/push-based/vite-plugin-ngp/pull/52))
- **vite-plugin-ngp:** add test.runtimeScopes to drop scope errors TestBed resolves ([#53](https://github.com/push-based/vite-plugin-ngp/pull/53))
- **vite-plugin-ngp:** keep @defer dependencies static under test.jitCompat ([#54](https://github.com/push-based/vite-plugin-ngp/pull/54))

### 🩹 Fixes

- **vite-plugin-ngp:** place external template diagnostics in the template ([#48](https://github.com/push-based/vite-plugin-ngp/pull/48))
- **vite-plugin-ngp:** report template errors under pnpm 11 and vite+ instead of crashing ([#44](https://github.com/push-based/vite-plugin-ngp/pull/44), [#15](https://github.com/push-based/vite-plugin-ngp/issues/15), [#16](https://github.com/push-based/vite-plugin-ngp/issues/16))
- **vite-plugin-ngp:** link angular libraries in server environments the plugin doesn't own ([#47](https://github.com/push-based/vite-plugin-ngp/pull/47), [#46](https://github.com/push-based/vite-plugin-ngp/issues/46))
- **vite-plugin-ngp:** key the output cache on the preprocessor's code ([#49](https://github.com/push-based/vite-plugin-ngp/pull/49))

### ❤️ Thank You

- Christopher Holder @ChristopherPHolder
- ChristopherPHolder
- GreedyAI

## 0.4.0 (2026-11-18)

### 📦 Build

- ⚠️  **vite-plugin-ngp:** move Angular to 22.3.0-rc.0 ([#45](https://github.com/push-based/vite-plugin-ngp/pull/45))

### ⚠️  Breaking Changes

- **vite-plugin-ngp:** move Angular to 22.3.0-rc.0  ([#45](https://github.com/push-based/vite-plugin-ngp/pull/45))

### ❤️ Thank You

- Christopher Holder @ChristopherPHolder

## 0.3.0 (2026-11-10)

### 🚀 Features

- **vite-plugin-ngp:** keep ngp, linker and optimizer output between builds and test runs ([#24](https://github.com/push-based/vite-plugin-ngp/pull/24), [#21](https://github.com/push-based/vite-plugin-ngp/issues/21))

### 🩹 Fixes

- **vite-plugin-ngp:** fail on a mistyped extendedDiagnostics option instead of dropping the checks ([b221bb4](https://github.com/push-based/vite-plugin-ngp/commit/b221bb4))
- **vite-plugin-ngp:** reject an engine that is neither native nor wasm ([#7](https://github.com/push-based/vite-plugin-ngp/pull/7))
- **vite-plugin-ngp:** print usage instead of a stack trace for a bad ngp-extract-i18n flag ([#10](https://github.com/push-based/vite-plugin-ngp/pull/10))
- **vite-plugin-ngp:** close the compilers when a middleware-mode dev server closes ([#12](https://github.com/push-based/vite-plugin-ngp/pull/12))
- **vite-plugin-ngp:** include a custom ssr entry in the default entries ([#8](https://github.com/push-based/vite-plugin-ngp/pull/8))
- **vite-plugin-ngp:** put ssr output under build.outDir instead of a fixed dist ([#11](https://github.com/push-based/vite-plugin-ngp/pull/11))
- **vite-plugin-ngp:** send template updates for components outside the app root ([#25](https://github.com/push-based/vite-plugin-ngp/pull/25), [#20](https://github.com/push-based/vite-plugin-ngp/issues/20))

### 🔥 Performance

- **vite-plugin-ngp:** link libraries with angular's linker over vite's oxc parser, not babel ([41dc6a4](https://github.com/push-based/vite-plugin-ngp/commit/41dc6a4))

### 📦 Build

- list build commits in changelogs and turn off nx analytics ([19b941a](https://github.com/push-based/vite-plugin-ngp/commit/19b941a))
- **bench:** regenerate the lockfile for angular 22.3.0-next.4 ([da3e423](https://github.com/push-based/vite-plugin-ngp/commit/da3e423))
- ⚠️  **vite-plugin-ngp:** move Angular to 22.3.0-next.4 ([4aa5dc6](https://github.com/push-based/vite-plugin-ngp/commit/4aa5dc6))
- **vite-plugin-ngp:** align @babel/core with compiler-cli ([d5c1143](https://github.com/push-based/vite-plugin-ngp/commit/d5c1143))

### ⚠️  Breaking Changes

- **vite-plugin-ngp:** move Angular to 22.3.0-next.4  ([4aa5dc6](https://github.com/push-based/vite-plugin-ngp/commit/4aa5dc6))

### ❤️ Thank You

- Christopher Holder @ChristopherPHolder
- ChristopherPHolder

## 0.2.0 (2026-10-21)

The first version on npm, as `@push-based/vite-plugin-ngp`. 0.1.0 was tagged under the unscoped name `vite-plugin-ngp` and never published.

### 🚀 Features

- **vite-plugin-ngp:** ship ngp inside the package, native for four platforms ([2fb7d13](https://github.com/push-based/vite-plugin-ngp/commit/2fb7d13))

### 📦 Build

- ⚠️  **vite-plugin-ngp:** publish as @push-based/vite-plugin-ngp ([e8aadb9](https://github.com/push-based/vite-plugin-ngp/commit/e8aadb9))

### ⚠️  Breaking Changes

- **vite-plugin-ngp:** publish as @push-based/vite-plugin-ngp ([e8aadb9](https://github.com/push-based/vite-plugin-ngp/commit/e8aadb9))
  Import the plugin from `'@push-based/vite-plugin-ngp'`. If you installed it from a clone, run `pnpm install` again and change that one import.

### ❤️ Thank You

- Christopher Holder

## 0.1.0 (2026-10-21)

Tagged but never published to npm.

### 🚀 Features

- **vite-plugin-ngp:** ship ngp inside the package, native for four platforms ([2fb7d13](https://github.com/push-based/vite-plugin-ngp/commit/2fb7d13))

### ❤️ Thank You

- Christopher Holder