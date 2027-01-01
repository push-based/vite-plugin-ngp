---
title: Component styles
description: How styleUrl files and inline styles go through Vite's CSS pipeline, so SCSS works, styles stay encapsulated, and a style edit updates in place.
---

# Component styles

A component's `styleUrl` and `styleUrls` files go through Vite like any imported stylesheet. Vite compiles them, Sass or Less included, runs your PostCSS config and rewrites `url()`s. Then the plugin applies Angular's view encapsulation, so the selectors only match inside the component, as under `ng build`. In the dev server, editing a stylesheet updates the page without a reload, and the component keeps its state. A `styleUrl` that names a missing file fails with `NG2008: Could not find stylesheet file`, as under `ng build`.

This page is for you if your components use stylesheet files or inline `styles`, and especially if they're SCSS.

## What you need to do

Install the preprocessor, as for any Vite app:

```bash
pnpm add -D sass-embedded
```

`sass` works too: [which Sass to install](styles#which-sass) has the difference. Less is `less`. That's all for stylesheet files. Vite's `css` options apply to component stylesheets too, so a Sass load path goes in `css.preprocessorOptions.scss`, where angular.json had `stylePreprocessorOptions`. A load path doesn't reach [a Sass file a package doesn't export](styles#unexported-sass-files), though. Global stylesheets work the Vite way: import them from `main.ts` or link them from `index.html`.

Inline `styles` go through Vite as well. Sass or Less in them needs one option more, [below](styles#inline-styles).

## Inline styles {#inline-styles}

The `styles` field never becomes a file. The plugin hands each inline style to Vite, which processes it as CSS and runs your PostCSS config on it, then ngp scopes it and writes it into the component's code. That's the same in the dev server and in builds, and it's what `ng serve` and `ng build` do with an inline style. [Plain CSS through Vite](styles#plain-css-through-vite) has the details.

If yours are Sass or Less, say so with [`inlineStyleLanguage`](configuration#inlinestylelanguage), the option angular.json has under the same name:

```ts
export default defineConfig({
  plugins: [ngp({inlineStyleLanguage: 'scss'})],
});
```

The plugin then compiles each inline style with Vite before ngp scopes it: the preprocessor first, then `@import` inlining and your PostCSS config, under the same `css` options as a `styleUrl` file. A style is compiled as if it were a file next to its component, so `@use './theme'` finds `_theme.scss` in the component's folder, as under `ng build`:

```ts
@Component({
  selector: 'app-card',
  template: `<p class="title">Card</p>`,
  styles: `
    @use './theme';
    $gap: 4px;
    :host {
      display: block;
      .title { color: theme.$accent; padding: $gap * 2; }
    }
  `,
})
export class Card {}
```

That holds in the dev server, in `vite build`, in server bundles and under Vitest. The values are angular.json's: `'css'`, `'scss'`, `'sass'` and `'less'`.

Edits update in place, as [How it works](how-it-works#component-hmr) describes: an edit to the style itself, and an edit to a partial it uses, which updates only the components whose inline styles read that partial. A Sass error fails the component's module and names the style it's in:

```text
[vite-plugin-ngp] src/app/card.ts (Card inline style 1): [sass] Undefined variable.
```

The line Sass gives is counted from the start of the style, not of the `.ts` file.

An inline style has three limits a `styleUrl` file doesn't, in any language:

- **`<style>` elements in templates stay plain CSS.** ngp finds them when it parses the template, after the plugin's turn. `ng build` compiles those too.
- **Only PostCSS sees an inline style, not Vite plugins.** The plugin calls Vite's CSS compiler as a function, so no module is loaded and no plugin's `transform` runs. `@tailwindcss/vite` skips inline styles; a PostCSS plugin doesn't.
- **`url()`s stay as written**, with or without a preprocessor. Put a stylesheet that refers to assets in a file.

A preprocessor costs a compile per inline style. On 200 generated components with a six-line inline style each, compiling them all in the dev server took 226 ms as plain CSS and 407 ms as SCSS, so about 0.9 ms a style, and 431 ms when each also used a partial. Those are medians of three runs with `sass` 1.105.2 on an Apple M4 Max.

### Plain CSS through Vite {#plain-css-through-vite}

An inline style written in CSS takes the same path, minus the preprocessor. Vite inlines an `@import` of a file, found from the component's folder, and runs your PostCSS config, or Lightning CSS if `css.transformer` says so. So autoprefixer reaches inline styles, and so does Tailwind's `@apply` through `@tailwindcss/postcss`. An edit to an imported file updates the components that import it, in place.

The Angular CLI sends inline styles through its stylesheet pipeline too, PostCSS config included, under `ng serve` and `ng build` alike. The plugin does it by default to match.

Most apps see no difference. With no PostCSS config and no Lightning CSS, Vite returns a style untouched unless it has an `@import` or a `url()`. If you do have a PostCSS config, every plugin in it sees every inline style, and a PostCSS error in one fails that component's module and names the style, as a Sass error does.

To ship inline CSS exactly as you wrote it, turn it off with [`processInlineCss`](configuration#processinlinecss):

```ts
export default defineConfig({
  plugins: [ngp({processInlineCss: false})],
});
```

Your PostCSS config then never sees an inline style, and an `@import` in one reaches the browser, which resolves it against the page. That only works for plain CSS. Sass and Less inline styles go through PostCSS whatever you set, because Vite's function has no way to skip it.

The cost depends on what your PostCSS config does. On 200 generated components with a four-line plain-CSS inline style each, compiling them all in the dev server took 211 ms with `processInlineCss: false` and 213 ms by default, 241 ms with autoprefixer 10.7.1 in the PostCSS config, 224 ms with `@tailwindcss/postcss` 4.3.5 and styles that use nothing of Tailwind's, and 498 ms when each style started with `@reference "tailwindcss"` and used `@apply`. So the path itself costs nothing we could measure, autoprefixer about 0.15 ms a style, Tailwind about 0.06 ms on a style that doesn't use it, and about 1.4 ms on one that does. An `@import` of a file cost about 0.15 ms a style in an earlier run. Those are medians of five runs with Vite 8.3.4 on an Apple M4 Max.

## Which Sass to install {#which-sass}

Dart Sass comes as two packages, and Vite takes either. With both installed it uses `sass-embedded`, and neither needs an option in your config.

- **`sass-embedded`** is the compiler as a native program, in a process of its own. Install this one unless you have a reason not to. The table below says what it saves.
- **`sass`** is the same compiler translated to JavaScript, and Vite runs it on the thread that does everything else. Pick it where a native program can't run or can't be downloaded: `sass-embedded` installs one for your platform, as an optional dependency.

Medians of five runs on GitHub runners with 4 cores, `sass` first and `sass-embedded` second, both 1.108.2:

| | First page, empty cache | First page after a restart | Full build | Repeated build |
|---|---|---|---|---|
| [squidex](benchmarks-squidex) | 5.72 → 3.71 s | 4.14 → 2.05 s | 10.06 → 6.72 s | 7.44 → 3.41 s |
| [kavita](benchmarks-kavita) | 5.32 → 3.77 s | 3.58 → 1.96 s | 7.90 → 6.34 s | 4.49 → 2.49 s |
| [Super Productivity](benchmarks-super-productivity) | 9.78 → 9.17 s | 7.97 → 7.54 s | 13.38 → 11.02 s | 9.23 → 7.11 s |
| [openproject](benchmarks-openproject) | 10.83 → 9.83 s | 6.93 → 5.86 s | 16.65 → 15.57 s | 8.92 → 7.68 s |

How much you save depends on how much Sass your app has. The [real-app benchmarks](benchmarks) ran with `sass-embedded`.

To switch, install `sass-embedded` in the version your `sass` has, then remove `sass` if nothing else needs it. In the same version they wrote the same CSS for the 950 Sass files of kavita, openproject, squidex and Super Productivity. In bitwarden two files came out with a comment indented differently, which minifying drops. In another version, colors and comments can print differently, as with any Sass update: bitwarden on `sass` 1.99 and `sass-embedded` 1.108 had `rgb(20.1037037037, …)` in one and the same color in percent in the other.

An app on `ng build` often has neither in its `package.json`, because `@angular/build` brings its own: only `sass` up to 22.1, both since 22.2. Vite finds those too, as long as the package is there and your package manager hoists it. So add `sass-embedded` when you move. Otherwise the styles stop compiling the day `@angular/build` goes. The [`convert` generator](converting-a-workspace) adds it for you.

## Sass files a package doesn't export {#unexported-sass-files}

Under `ng build`, a stylesheet can `@use` any Sass file in a package, whether or not the package's `exports` list it:

```scss
@use '@ng-select/ng-select/scss/mixins';
```

Under Vite that line stops the dev server, the build, and a spec run with `test.css: true`:

```text
[sass] "./scss/_mixins" is not exported under the conditions ["sass", "style", "production", "import"] from package …/node_modules/@ng-select/ng-select
```

**Why.** Vite resolves a Sass URL that names a package the way it resolves a JavaScript import: through the package's `exports`. `@ng-select/ng-select` 24.2.6 lists its three themes there, and not `scss/mixins`. Vite's Sass importer throws on that, and Sass tries its load paths only after every importer has passed. So `loadPaths: ['node_modules']`, where `stylePreprocessorOptions.includePaths: ['node_modules']` would go, changes nothing: the error is the same. The Angular CLI didn't need that include path either: a component with the `@use` above built under `ng build` 22.3.2 with it and without it.

A file the package does export, a package with no `exports`, and a load path of your own such as `src/styles` all resolve under Vite without any of this.

**What to do.** Alias the folder to where it is on disk, one entry for each package you reach into:

```ts
import path from 'node:path';

export default defineConfig({
  resolve: {
    alias: [
      {
        find: /^@ng-select\/ng-select\/scss\//,
        replacement: path.join(import.meta.dirname, 'node_modules/@ng-select/ng-select/scss/'),
      },
    ],
  },
});
```

Or write the path out in the stylesheet. That needs no config and builds under `ng build` too, so you can change it before you move:

```scss
@use '../../node_modules/@ng-select/ng-select/scss/mixins';
```

Don't fix it with a Sass `importers` entry that sends every bare URL to `node_modules/<url>`. It builds, but Vite rewrites `url()` paths only in the files its own importer loads. In a test build, a package stylesheet with `url("./img.png")` kept that path, and Vite warned that it didn't resolve. With the alias and with the relative path, Vite emitted the image and rewrote the path.

Checked with Vite 8.3.4 and sass 1.105.2, on a component whose `styleUrl` file has the `@use` above. The error and the alias were run in the dev server, in `vite build` and in a spec run with `test.css: true`. The relative path was run in `vite build` only, and the `url()` comparison in `vite build` on a global stylesheet. None of it was run with `sass-embedded`, or with Less.

## In the dev server

Angular's runtime adds a `<link>` for each of a component's stylesheets, with the component's encapsulation id in the query: `card.ngp-de07cd19.css?ngcomp=ng-c1189429506&e=0`. Vite compiles the file, and the plugin scopes the result to that id with Angular's own encapsulation code. Components with `ViewEncapsulation.None` or `ShadowDom` get the CSS unscoped. The name is the file's name plus a hash of its path, with no directory, because Angular only reuses server-rendered `<link>`s whose URL has no directory in it.

When you save a stylesheet, or a Sass partial it uses, the plugin reloads that stylesheet's `<link>`s in place and nothing else. The same goes for a template the stylesheet is built from: one that imports Tailwind, as a `ShadowDom` component's does to use Tailwind's classes inside its shadow root, is reloaded when you save a template Tailwind scans, so a class used for the first time gets its CSS, scoped to the component as before. Before 31 December 2026 it wasn't, and the class had no style until a page reload ([#282](https://github.com/push-based/vite-plugin-ngp/issues/282)). Component state survives. On the playground's Styles page, a meter set to level 3 stays at level 3 while its colors change. `ShadowDom` components update in place too, where `ng serve` reloads the page for them.

With [Vite's bundled dev mode](how-it-works#bundled-dev-mode), Vite compiles each component stylesheet into its bundle, and the plugin serves it from there under the same name. Editing one works the same.

### The page's own stylesheets after a restart {#page-stylesheets}

A `<link rel="stylesheet">` in your `index.html`, or an `import './styles.css'` in your code, goes to Vite without this plugin. The browser paints nothing until the `<link>`s are there, and with Tailwind 3 or a large Sass theme that can take longer than the rest of the page: Tailwind reads your whole app for class names, on the one thread that also answers the browser.

Since 1 January 2027 a restarted dev server answers with what the last one compiled. It keeps the time and size of every file a stylesheet came from, and of their folders, so that a new template Tailwind would read counts too. If any of them changed, Vite compiles the stylesheet before it answers, as it always did.

On GitHub runners with 4 cores, medians of 7 restarts ([run 53179371057](https://github.com/push-based/vite-plugin-ngp/actions/runs/53179371057)):

| App | First paint | Rendered |
|---|---|---|
| bitwarden | 6.43 → 0.55 s | 11.19 → 7.00 s |
| super-productivity | 6.23 → 0.53 s | 7.45 → 7.04 s |
| openproject | 5.17 → 0.55 s | 5.50 → 4.63 s |
| squidex | 2.47 → 1.76 s | 3.45 → 2.85 s |
| kavita | 2.20 → 1.75 s | 2.63 → 2.17 s |
| ghostfolio | 1.99 → 1.61 s | 2.17 → 1.84 s |
| ever-gauzy | 10.52 → 9.72 s | 9.06 → 8.26 s |
| paperless-ngx | 1.75 → 1.62 s | 1.76 → 1.64 s |

- **The first paint of bitwarden, super-productivity and openproject is their loading screen.** It used to wait for the stylesheet. "Rendered" is when the app itself is there.
- **Vite still compiles each stylesheet,** once nothing has been asked of the server for a second, or as soon as you save a file. An edit in the first moments waits for that.
- **If the new one differs, the page takes it in place.** That's what happens after an update of a PostCSS plugin, which no file of yours shows. Until then you see the old styles, for a few seconds at most.
- **Off without Vite's HMR.** With `server.hmr: false` the page couldn't take a correction, so nothing is served from the last start. The same goes for `cache: false` and for [Vite's bundled dev mode](how-it-works#bundled-dev-mode). With `css.devSourcemap` on, a stylesheet with a source map isn't kept.

### Pages on another origin {#pages-on-another-origin}

The browser resolves that name against the page, which is right when the dev server serves the page. A browser extension's popup doesn't work that way: [WXT](https://wxt.dev) serves it from `chrome-extension://<id>/` and loads its scripts from the dev server, and so does any page a backend of yours serves with a `<script>` pointing at Vite. There the name resolves to a host that doesn't have the file, and the component renders unstyled.

Set Vite's [`server.origin`](https://vite.dev/config/server-options#server-origin) to the dev server's URL, as you already do for asset URLs. WXT sets it for you.

```ts
export default defineConfig({
  plugins: [ngp()],
  server: {origin: 'http://localhost:5173'},
});
```

A page on any other origin then asks for `http://localhost:5173/card.ngp-de07cd19.css`, with [`base`](https://vite.dev/config/shared-options#base) in front of the name if you set one. That holds on the first load and after a template edit, and a stylesheet edit still updates the `<link>` in place.

The full URL is the exception. Everywhere else the URL is the bare name, the same one with or without `server.origin`:

| Setup | The `href` Angular adds |
|---|---|
| Dev server, rendered in the browser | `card.ngp-de07cd19.css?ngcomp=ng-c1189429506&e=0` |
| Dev server with [`ssr`](server-rendering), in the HTML and after hydration | The same, and the browser reuses the server's `<link>` |
| `server.origin` set, page on that origin | The same in both |
| `server.origin` set, page on another origin, like an extension's | `http://localhost:5173/card.ngp-de07cd19.css?ngcomp=ng-c1189429506&e=0` |
| `ng serve` | None: component styles are in the JavaScript |
| `ng serve` with `NG_HMR_CSTYLES=1` | `d970dfc8266009de.css?ngcomp=ng-c4013187372&e=0` |

The plugin has no option of its own for this. `server.origin` is the setting, and the browser picks between the two URLs by comparing it with the page's origin. The `ng serve` rows are from `@angular/build` 22.3.0-rc.0, where links for component styles are off unless you set that variable. Its name is a hash alone and ours has the file's name in front; both have no directory and the same query, which is what Angular's runtime goes by.

One setup gets each stylesheet twice: a server-rendered page that reaches the browser on another origin than `server.origin`. The HTML has the bare name, the browser asks for the full URL, and Angular doesn't match the two. Both load.

Checked in Chromium in a WXT extension's popup, on a page served from one port that loads the app from a dev server on another, and on the playground with server rendering. [How it works](how-it-works#pages-on-another-origin) lists what else such a page loads, and from where.

Without server rendering, a `<link>` added by script doesn't block rendering, so a component can appear unstyled for a moment the first time it renders. With [`ssr`](server-rendering) on, the server-rendered page already has the `<link>`s, and the browser reuses them.

## In builds

`vite build` puts each stylesheet into the JavaScript, as `ng build` does: no separate CSS files and no extra requests. Vite compiles and minifies it, and the plugin scopes it for the component. Server bundles get the same, so server-rendered pages carry the scoped CSS in `<style>` elements.

Measured on the playground, a chunk with stylesheet files is 3 to 5% smaller than when ngp inlined the files itself, because Vite minifies the CSS. Gzipped, the difference is under 1%.

## Under Vitest

Specs get stylesheets the build way, inlined, because nothing would load a `<link>` in Node or jsdom. Vitest stubs CSS to empty strings by default, so components render unstyled. Set `test.css: true` if a spec checks styles: the scoped SCSS then reaches the page, and `getComputedStyle` sees it. See [Testing with Vitest](testing).

Inline `styles` aren't stubbed: they're in the component's code, compiled with `inlineStyleLanguage` if you set it. In watch mode, editing a partial an inline style uses reruns the specs of that component.

## Differences from the Angular CLI

| | Angular CLI | vite-plugin-ngp |
|---|---|---|
| SCSS, Sass, Less in `styleUrl` files | Yes | Yes, through Vite |
| Preprocessor in inline `styles` | With `inlineStyleLanguage` | With [`inlineStyleLanguage`](configuration#inlinestylelanguage) |
| Preprocessor in a template's `<style>` element | With `inlineStyleLanguage` | No |
| PostCSS and `@import` inlining in plain-CSS inline `styles` | Yes | Yes, unless [`processInlineCss`](configuration#processinlinecss) is `false` |
| Preprocessor options | `stylePreprocessorOptions` | Vite's `css.preprocessorOptions` |
| A Sass `@use` of a package file its `exports` don't list | Works | Fails, with `loadPaths: ['node_modules']` too. Needs [an alias or a relative path](styles#unexported-sass-files) |
| Global stylesheets | `styles` in `angular.json` | Imported from `main.ts` or linked from `index.html` |
| Editing a stylesheet of a `ShadowDom` component | Reloads the page | Updates in place |
| Changing which file `styleUrl` points to | Updates in place | Reloads the page |

## Where it's weak

- **Dev and builds take different paths.** The dev server serves `<link>`s and builds inline the CSS, as the CLI does. Tests cover both, but a bug can show in one and not the other, so check a build before you ship.
- **The plugin finds stylesheets in ngp's output by pattern.** It looks for `ɵɵExternalStylesFeature([...])` in the compiled code. If ngp changes how it prints that call, the tests fail, but your build could too, until the plugin catches up.
- **Source maps for scoped stylesheets aren't adjusted.** With `css.devSourcemap` on, a rule maps to the right line, but the attributes scoping adds can shift columns.
- **Inline styles are compiled through ngp's metadata.** ngp takes a component's `styles` from what its analyzer reports for the file, and the plugin puts the compiled CSS there. Nothing in ngp promises that it will keep reading them from there. The tests fail if it stops.
- **A partial that breaks the first compile isn't watched yet.** The plugin learns which files an inline style reads when the style compiles. If the dev server's first compile of a component fails on an error in a partial, fixing the partial does nothing: reload the page, or save the component. After one good compile, the fix reloads the page by itself.
- **Style updates use their own event.** Vite's built-in CSS update drops the `ngcomp` query and updates only the first matching `<link>`, so the plugin sends `angular:stylesheet-update` and swaps the links itself, with a few lines of script it imports into components in the dev server.
