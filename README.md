<img src="site/public/logo.svg" alt="vite-plugin-ngp logo" width="128" height="128" />

# vite-plugin-ngp

[![npm](https://img.shields.io/npm/v/%40push-based%2Fvite-plugin-ngp.svg)](https://www.npmjs.com/package/@push-based/vite-plugin-ngp)
[![ci](https://github.com/push-based/vite-plugin-ngp/actions/workflows/ci.yml/badge.svg)](https://github.com/push-based/vite-plugin-ngp/actions/workflows/ci.yml)
[![pages](https://github.com/push-based/vite-plugin-ngp/actions/workflows/pages.yml/badge.svg)](https://github.com/push-based/vite-plugin-ngp/actions/workflows/pages.yml)
[![license](https://img.shields.io/npm/l/%40push-based%2Fvite-plugin-ngp.svg)](LICENSE)

**vite-plugin-ngp** lets Vite compile Angular one module at a time, with ngp, the Rust-and-TypeScript preprocessor Angular merged on 8 October 2026. Vite owns the module graph and asks for each file when the browser needs it. No whole-program compile runs first, unlike `ng serve` or Analog.

**[Docs](https://push-based.github.io/vite-plugin-ngp/)** · [Getting started](https://push-based.github.io/vite-plugin-ngp/getting-started/) · [Status](https://push-based.github.io/vite-plugin-ngp/status/) · [Changelog](https://push-based.github.io/vite-plugin-ngp/changelog/) · [Contributing](.github/CONTRIBUTING.md) · [Report an issue](https://github.com/push-based/vite-plugin-ngp/issues/new/choose)

## Why it exists

Every Angular dev server today is built on ngc, which can't compile one file until it has built a TypeScript program for the whole project. That's where slow cold starts and whole-program recompiles on every edit come from. ngp's analyzer answers per file, on demand, with output identical to a full build, which is what a Vite transform needs.

On a generated app of 5,000 components, the plugin shows the first page 2.5 s after you start the dev server, where `ng serve` takes 44.7 s. A template edit reaches the page in 60–73 ms, where `ng serve` takes 3.6 s. [Performance](https://push-based.github.io/vite-plugin-ngp/performance/) has the tables, and [Benchmarks on real apps](https://push-based.github.io/vite-plugin-ngp/benchmarks/) measures nine open-source Angular apps. Both were measured on GitHub's runners.

## What works

A first version on top of a prototype compiler. Each line links to the page that documents it, and [Status](https://push-based.github.io/vite-plugin-ngp/status/) has the full list, with how each piece was checked.

- [Component HMR](https://push-based.github.io/vite-plugin-ngp/how-it-works/#component-hmr) for templates, stylesheets and inline styles
- [Server rendering](https://push-based.github.io/vite-plugin-ngp/server-rendering/) with hydration, and `@angular/ssr`
- [Type-checking](https://push-based.github.io/vite-plugin-ngp/type-checking/) of templates and TypeScript, in a separate process
- [Production builds](https://push-based.github.io/vite-plugin-ngp/performance/#bundle-size) with JavaScript within 3% of `ng build`'s, gzipped
- [Component styles](https://push-based.github.io/vite-plugin-ngp/styles/) through Vite's CSS pipeline: Sass, Less and PostCSS
- [i18n](https://push-based.github.io/vite-plugin-ngp/i18n/): extraction, and one translated folder per locale from a single build
- [Vitest](https://push-based.github.io/vite-plugin-ngp/testing/) with TestBed
- [`fileReplacements`, `budgets`, `polyfills`, `assets` and `subresourceIntegrity`](https://push-based.github.io/vite-plugin-ngp/next/migrating-from-ng-build/) from angular.json
- [Nx workspaces](https://push-based.github.io/vite-plugin-ngp/nx/), one app at a time
- [Reuse of compiled output](https://push-based.github.io/vite-plugin-ngp/how-it-works/#reusing-output-between-builds) between builds and test runs
- [Vite+](https://push-based.github.io/vite-plugin-ngp/vite-plus/): `vp create`, `vp migrate`, `vp dev`, `vp build`, `vp test` and `vp check`
- [A new app](https://push-based.github.io/vite-plugin-ngp/creating-an-app/) from `npm create @push-based/ngp`, and [generated code](https://push-based.github.io/vite-plugin-ngp/generating-code/) from `ngp-generate`

**Not yet:** `@angular/ssr` with i18n, the service worker, and Windows on arm64 outside WSL 2. [Building a library](https://push-based.github.io/vite-plugin-ngp/next/libraries/) you publish is on `next` only, and new.

**The catch.** It's on npm as [`@push-based/vite-plugin-ngp`](https://www.npmjs.com/package/@push-based/vite-plugin-ngp), but ngp isn't published, so the package carries its own build of it, made from Angular's source, and it runs only on the Angular that build came from. The `latest` release runs on Angular 22.3, from `22.3.0-rc.0` on. `main` is the next line: it's built from `22.4.0-next.2` and runs on exactly that prerelease. The plugin also uses ngp below its intended surface, so any Angular commit can break it. The [status page](https://push-based.github.io/vite-plugin-ngp/status/) lists every limit.

## Try it

You need Node 26 and Angular 22.3, or `22.4.0-next.2` for the next line ([which releases](https://push-based.github.io/vite-plugin-ngp/compatibility/)), on macOS, Linux, or Windows on x64. To start a new app, let the scaffolder write it:

```bash
npm create @push-based/ngp@latest
```

With [Vite+](https://viteplus.dev), that's `vp create @push-based/ngp`; [Using Vite+](https://push-based.github.io/vite-plugin-ngp/vite-plus/) has the options. To add the plugin to an app you already have:

```bash
npm install -D @push-based/vite-plugin-ngp vite@8.3.4
```

```ts
// vite.config.ts
import {defineConfig} from 'vite';
import {ngp} from '@push-based/vite-plugin-ngp';

export default defineConfig({
  plugins: [ngp()],
});
```

[Getting started](https://push-based.github.io/vite-plugin-ngp/getting-started/) has the rest: the `index.html` Vite starts from, and which tsconfig the plugin reads. If you're coming from `ng build`, [Migrating from ng build](https://push-based.github.io/vite-plugin-ngp/migrating-from-ng-build/) says where each option goes.

To run the playground in this repo, or to work on the plugin, [docs/building.md](docs/building.md) builds ngp from a clone.

## How it works

Vite's `transform` hands each `.ts` file to ngp, which returns TypeScript with the decorators compiled away. When you edit a file, ngp's analyzer reports which files went stale, and the plugin invalidates just those in Vite's module graph instead of recompiling the program.

[How it works](https://push-based.github.io/vite-plugin-ngp/how-it-works/) has the details, and [Compared with alternatives](https://push-based.github.io/vite-plugin-ngp/comparison/) sets the plugin next to `ng serve`, Analog and `@oxc-angular/vite`.

## Packages

| Package | What it is | Version |
|---|---|---|
| [@push-based/vite-plugin-ngp](packages/vite-plugin-ngp) | The plugin and its tests | [![npm](https://img.shields.io/npm/v/%40push-based%2Fvite-plugin-ngp.svg?label=%20)](https://www.npmjs.com/package/@push-based/vite-plugin-ngp) |
| [@push-based/create-ngp](packages/create-ngp) | The scaffolder behind `npm create @push-based/ngp`, and its two templates | [![npm](https://img.shields.io/npm/v/%40push-based%2Fcreate-ngp.svg?label=%20)](https://www.npmjs.com/package/@push-based/create-ngp) |

The two are released together, at the same version. The site's [Changelog](https://push-based.github.io/vite-plugin-ngp/changelog/) says what changed for people using the plugin, and [CHANGELOG.md](CHANGELOG.md) lists the commits in each release.

## What else is in this repo

| Path | What it is |
|---|---|
| [playground](playground) | A demo app with one page per Angular feature area. Its [README](playground/README.md) says what each page exercises |
| [site](site) | The docs site, an Angular app built with the plugin. Its pages are Markdown in [site/content](site/content) |
| [bench](bench) | The benchmark behind the Performance and Benchmarks pages |
| [toolchain](toolchain) | Builds ngp from Angular's source, at the commit in [versions.env](toolchain/versions.env) |
| [docs](docs) | Notes for contributors: [building](docs/building.md), [design](docs/design.md) and the [decision log](docs/decisions.md) |

## Contributing

[CONTRIBUTING.md](.github/CONTRIBUTING.md) covers what a change needs: building ngp from a clone, running the tests, which docs page each change updates, the commit message format, and how pull requests get merged. To report a bug or ask for a feature, [open an issue](https://github.com/push-based/vite-plugin-ngp/issues/new/choose). Everyone taking part agrees to the [Code of Conduct](.github/CODE_OF_CONDUCT.md).

## Support

A question goes in an issue too. [SUPPORT.md](.github/SUPPORT.md) says which docs pages to check first and what a question needs for a quick answer. A security problem doesn't go in an issue: [SECURITY.md](.github/SECURITY.md) says where to send it.

## Related

- [angular/angular#71259](https://github.com/angular/angular/pull/71259): the pull request that merged ngp into Angular.
- [ng-hybrid-preprocessor-bench](https://github.com/push-based/ng-hybrid-preprocessor-bench): PushBased's benchmark of ngp against ngc, and the investigation this plugin started from.

## License

[MIT](LICENSE). The published plugin carries a build of ngp, which is Angular's code under Angular's MIT licence. The package has that licence in `ngp/LICENSE`.

---

Built and maintained by [PushBased](https://push-based.io).
