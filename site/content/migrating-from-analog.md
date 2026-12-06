---
title: Migrating from Analog
description: Move an Analog 3 app to plain Vite with vite-plugin-ngp, step by step: packages, config, routes, page loads, API routes, server rendering, content and tests.
---

# Migrating from Analog

You have an Analog app and want it on plain Vite with this plugin: the Angular Router instead of file routes, `@angular/ssr` and Express instead of Nitro, and Vitest without `@analogjs/vitest-angular`. This page takes you there one step at a time, with the code before and after each step and a check at the end of it. It ends with a [checklist](migrating-from-analog#check-the-whole-app) that proves the app works, and a [prompt](migrating-from-analog#migrating-with-an-ai-assistant) for doing it with an AI assistant.

If you only want this plugin's compiler and want to keep Analog's file routes, API routes and Nitro, don't do any of this. Swap `angular()` for `ngp()` and add `oxc: {}`, as [Coming from Analog](analog#keeping-analogs-routes-with-this-plugin) shows. It's three lines. Leaving Analog entirely is worth it when you want the Angular CLI's own server-rendering setup, fewer packages between you and Angular, or the plugin's type-check in the dev server, and you can live without what's in [What has no replacement](migrating-from-analog#what-has-no-replacement).

## What this was checked on

Every step was run on 6 December 2026, on macOS on an Apple M4 Max, with Node 26.14.0, on an app from `npx create-analog@3.0.1 --template latest`. The starter has only one page, so before migrating we added what a real Analog app uses:

- a page with `routeMeta` (a title and a meta tag), a layout route with an index page and a `[productId]` page, and a `[...not-found]` page;
- a page `load` function in `index.server.ts`, read with `injectLoad`;
- three API routes under `src/server/routes`, one with a parameter and a 404;
- a Markdown post in `src/content`, rendered by a `[slug]` page with `injectContent` and `<analog-markdown>`;
- `prerender.routes` for three routes, Tailwind CSS, and a TestBed spec for the `[productId]` page.

That app built, prerendered, served and passed its specs under Analog first. After the migration it ran on Angular 22.3.2, Vite 8.4.1, Vitest 5.1.2 and vite-plugin-ngp 0.4.6, and the same checks passed: every route rendered on the server in the dev server and in the build, the API answered the same JSON, the pages hydrated in Chromium with no console errors, client-side navigation worked, and both specs passed unchanged. The migration changed 20 files, not counting the lockfile.

## Before you start

- **Node 26.** The plugin needs Node 26 or later. Analog's template asks for `^22.18.0 || ^24.3.0`.
- **Angular 22.3.** The plugin accepts Angular 22.3 only ([Compatibility](compatibility)). Analog's template writes `^22.0.0`, which installs the newest 22.x; once 22.4 is out, that's a version the plugin refuses.
- **Commit first.** You'll delete Analog's files as you go. Do it on a branch so you can compare both apps.
- **Read [What has no replacement](migrating-from-analog#what-has-no-replacement).** If the app depends on something listed there, plan what replaces it before you start.

The steps, in order:

1. [Swap the packages](migrating-from-analog#1-swap-the-packages)
2. [Replace the Vite config](migrating-from-analog#2-replace-the-vite-config)
3. [Turn file routes into a route table](migrating-from-analog#3-turn-file-routes-into-a-route-table)
4. [Replace page load functions](migrating-from-analog#4-replace-page-load-functions)
5. [Move API routes into server.ts](migrating-from-analog#5-move-api-routes-into-server-ts)
6. [Set up server rendering and prerendering](migrating-from-analog#6-set-up-server-rendering-and-prerendering)
7. [Replace Markdown content](migrating-from-analog#7-replace-markdown-content)
8. [Move the tests](migrating-from-analog#8-move-the-tests)
9. [Fix the tsconfigs and type errors](migrating-from-analog#9-fix-the-tsconfigs-and-type-errors)
10. [Replace angular.json and the scripts](migrating-from-analog#10-replace-angular-json-and-the-scripts)

Steps 3 to 7 change code that the steps before them leave broken, so the app runs again only after step 7. Step 8 can come at any point after step 1.

## 1. Swap the packages

Remove Analog, the Angular CLI, and the packages that only Analog's content renderer used:

```bash
npm uninstall @analogjs/content @analogjs/router @analogjs/platform \
  @analogjs/vite-plugin-angular @analogjs/vite-plugin-nitro @analogjs/vitest-angular \
  @angular/build @angular/cli vite-tsconfig-paths rollup \
  front-matter marked-gfm-heading-id marked-highlight marked-mangle prismjs
```

Keep `marked` if you have Markdown content: [step 7](migrating-from-analog#7-replace-markdown-content) uses it. Keep `jsdom` if your specs run on it, which an Analog app's do.

Add the plugin, `@angular/ssr` with Express for the server, and what the specs and `server.ts` need:

```bash
npm install --save-exact @angular/ssr@22.3.0 express@5.3.0
npm install --save-exact -D @push-based/vite-plugin-ngp@0.4.6 \
  @angular/platform-browser-dynamic@22.3.2 @types/express@5.0.6 @types/node@26.6.5
```

`@angular/ssr` is `22.3.0`, not `22.3.2`, on purpose: the Angular CLI releases it, and `22.3.0` is its newest 22.3 release ([Creating an app](creating-an-app#the-templates) says more). Then pin every other `@angular/*` package to 22.3, and Vite to the range the plugin accepts, in `package.json`:

```json title="package.json"
"@angular/core": "~22.3.2",
"vite": "^8.3.0",
```

Do that for each `@angular/*` package in `dependencies` and `devDependencies`. Change `engines.node` to `">=26"`, and run `npm install` again. `typescript` stays at `~6.0.0`, which is what the plugin accepts. If you use pnpm or Yarn, the same packages apply with `pnpm add` or `yarn add`.

**Check:** `npm ls @angular/core vite` lists one `@angular/core` at 22.3.x and one Vite 8.

## 2. Replace the Vite config

Analog's config lists three plugins and sets options Analog needs. The plugin needs one:

```ts title="vite.config.ts (Analog)"
/// <reference types="vitest" />
import { defineConfig } from 'vite';
import tailwindcss from '@tailwindcss/vite';
import analog from '@analogjs/platform';
import angular from '@analogjs/vite-plugin-angular';
import nitro from '@analogjs/vite-plugin-nitro';

export default defineConfig(({ mode }) => ({
  build: { target: ['es2020'] },
  resolve: { mainFields: ['module'] },
  plugins: [
    analog({
      content: { highlighter: 'prism' },
      prerender: { routes: ['/', '/about', '/blog/hello-world'] },
    }),
    angular(),
    nitro(),
    tailwindcss(),
  ],
  test: {
    globals: true,
    environment: 'jsdom',
    setupFiles: ['src/test-setup.ts'],
    include: ['**/*.spec.ts'],
    reporters: ['default'],
  },
}));
```

```ts title="vite.config.ts"
/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import tailwindcss from '@tailwindcss/vite';
import { ngp } from '@push-based/vite-plugin-ngp';

export default defineConfig({
  plugins: [ngp({ ssr: true }), tailwindcss()],
  test: {
    globals: true,
    environment: 'jsdom',
    setupFiles: ['src/test-setup.ts'],
    include: ['src/**/*.spec.ts'],
  },
});
```

What changed, and why:

- **`ngp({ ssr: true })` replaces all three Analog plugins.** It compiles the components, renders pages on the server in the dev server, and builds the browser and server bundles. Leave out `ssr` if your Analog app turned server rendering off with `analog({ ssr: false })`.
- **`build.target` and `resolve.mainFields` go.** Analog's template sets them for Analog. The migrated app built and ran without them.
- **`prerender.routes` moves** to the server routes in [step 6](migrating-from-analog#6-set-up-server-rendering-and-prerendering). **`content`** goes with the content plugin, [step 7](migrating-from-analog#7-replace-markdown-content).
- **The `test` block stays.** The plugin ignores `ssr` under Vitest, so one file serves both. The reference changes to `vitest/config`, and `include` narrows to `src/` so Vitest doesn't look in `dist/`. [One config or two](configuration#one-config-or-two) has the details.
- **Other Vite plugins stay**, like `tailwindcss()` here. Tailwind's classes reached the built CSS unchanged.

Every other option `angular()` took has a counterpart or a reason it's gone in [`angular()`'s options](migrating-from-analog#angular-s-options).

## 3. Turn file routes into a route table

Analog builds its routes from the files in `src/app/pages`. The Angular Router takes a list you write. You can keep every page file where it is, with its name: `loadComponent` accepts a module whose component is its default export, and every Analog page is one. So the migration is one new file, `app.routes.ts`, plus one line in `app.config.ts`.

Each file name becomes one route:

| Analog file in `src/app/pages` | Route in `app.routes.ts` |
|---|---|
| `index.page.ts` | `{ path: '', loadComponent: () => import('./pages/index.page') }` |
| `about.page.ts` | `{ path: 'about', loadComponent: () => import('./pages/about.page') }` |
| `products/[productId].page.ts` | `{ path: 'products/:productId', loadComponent: ... }`, or a child `':productId'` under a layout |
| `products.page.ts` next to a `products/` folder | A layout: `{ path: 'products', loadComponent: ..., children: [...] }` with the folder's pages as `children` |
| `products/index.page.ts` | The layout's child with `path: ''` |
| `(auth).page.ts` next to an `(auth)/` folder | A pathless layout: `{ path: '', loadComponent: ..., children: [...] }` |
| `(auth)/login.page.ts`, without `(auth).page.ts` | `{ path: 'login', ... }`: the group adds nothing to the URL |
| `[...not-found].page.ts` | `{ path: '**', ... }`, last in the list |
| `blog/[slug].page.ts` | `{ path: 'blog/:slug', ... }` |

The migrated app's routes:

```ts title="src/app/app.routes.ts"
import { inject } from '@angular/core';
import type { Routes } from '@angular/router';
import { HttpClient } from '@angular/common/http';
import type { Product } from './data/products';

export const routes: Routes = [
  { path: '', loadComponent: () => import('./pages/index.page') },
  { path: 'about', title: 'About', loadComponent: () => import('./pages/about.page') },
  {
    path: 'products',
    loadComponent: () => import('./pages/products.page'),
    children: [
      {
        path: '',
        loadComponent: () => import('./pages/products/index.page'),
        resolve: { products: () => inject(HttpClient).get<Product[]>('/api/v1/products') },
      },
      { path: ':productId', loadComponent: () => import('./pages/products/[productId].page') },
    ],
  },
  { path: 'blog/:slug', loadComponent: () => import('./pages/blog/[slug].page') },
  { path: '**', loadComponent: () => import('./pages/[...not-found].page') },
];
```

The `resolve` on the products list is [step 4](migrating-from-analog#4-replace-page-load-functions). In `app.config.ts`, `provideFileRouter()` becomes `provideRouter`:

```ts title="src/app/app.config.ts"
import { provideHttpClient, withFetch } from '@angular/common/http';
import { ApplicationConfig, provideBrowserGlobalErrorListeners } from '@angular/core';
import { provideClientHydration, withEventReplay } from '@angular/platform-browser';
import { provideRouter, withComponentInputBinding } from '@angular/router';
import { routes } from './app.routes';

export const appConfig: ApplicationConfig = {
  providers: [
    provideBrowserGlobalErrorListeners(),
    provideRouter(routes, withComponentInputBinding()),
    provideHttpClient(withFetch()),
    provideClientHydration(withEventReplay()),
  ],
};
```

`withComponentInputBinding()` hands route parameters and resolved data to the page as inputs, which the next steps use. Pages that read `inject(ActivatedRoute)` keep working without it. `requestContextInterceptor` from `@analogjs/router` goes: with `@angular/ssr`, `HttpClient` on the server resolves a relative URL like `/api/v1/products` against the request's own URL. `withFetch()` makes `HttpClient` use `fetch`, which Angular recommends with server rendering.

### routeMeta

A page's `export const routeMeta` moves onto its route, field by field:

| `routeMeta` field | Here |
|---|---|
| `title` | `title` on the route, a string or a resolver |
| `canActivate`, `canActivateChild`, `canDeactivate`, `canMatch`, `resolve`, `data`, `providers`, `redirectTo`, `pathMatch` | The same field on the route. These are Angular's own `Route` fields, which `RouteMeta` passes through |
| `meta` (meta tags) | `inject(Meta).updateTag(...)` in the page, from `@angular/platform-browser`. On the server, the tag is in the rendered HTML |
| `jsonLd` | Nothing built in: add the `<script type="application/ld+json">` to the document yourself |
| `resources` | Nothing: Analog-only |

The migrated about page sets its description in the constructor, and the prerendered `/about` carries both the title and the tag:

```ts title="src/app/pages/about.page.ts"
import { Component, inject } from '@angular/core';
import { Meta } from '@angular/platform-browser';

@Component({
  template: `<h1 class="text-2xl font-bold">About</h1>`,
})
export default class About {
  constructor() {
    inject(Meta).updateTag({ name: 'description', content: 'About this app' });
  }
}
```

Delete the `routeMeta` export once its fields have moved, and the `RouteMeta` import with it.

**Adding a page from now on** is a new file plus a line in `app.routes.ts`. `ngp-generate c orders --route orders` does both ([Generating code](generating-code#routes)). Nothing scans the folder any more, so a page you forget to list is never reachable, and the plugin's type-check doesn't notice.

## 4. Replace page load functions

Analog runs a page's sibling `.server.ts` `load` function on the server, and the page reads its result with `injectLoad`. Plain Angular has no server-only page code. The replacement is two parts you already have: an API route that does the server work, and a route resolver that fetches it.

```ts title="src/app/pages/products/index.server.ts (Analog, deleted)"
import { PageServerLoad } from '@analogjs/router';
import { PRODUCTS } from '../../data/products';

export const load = async ({ event }: PageServerLoad) => {
  return { products: PRODUCTS };
};
```

1. Move the body of `load` into an API route in `server.ts` ([step 5](migrating-from-analog#5-move-api-routes-into-server-ts)): here `GET /api/v1/products`.
2. Add a `resolve` to the page's route that calls it with `HttpClient`, as in [step 3](migrating-from-analog#3-turn-file-routes-into-a-route-table).
3. Replace `injectLoad` in the page with an input named after the resolver's key:

```ts title="src/app/pages/products/index.page.ts"
import { Component, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import type { Product } from '../../data/products';

@Component({
  imports: [RouterLink],
  template: `
    <ul>
      @for (product of products(); track product.id) {
        <li><a [routerLink]="['/products', product.id]">{{ product.name }}</a></li>
      }
    </ul>
  `,
})
export default class ProductsList {
  readonly products = input.required<Product[]>();
}
```

4. Delete the `.server.ts` file.

This costs no extra request on the first page load. When `/products` renders on the server, the resolver's request goes to the API from inside the server, and `provideClientHydration()` sends the response along with the page. In Chromium, the hydrated page made no request to `/api/v1/products`. Navigating to it later from another page made one, as Analog's `injectLoad` does.

A load function that only reads data any code may see, like the product list here, doesn't need the API: import the data in the resolver directly. Keep the API route for anything that has to stay on the server, such as a database client or a secret.

Analog's **server functions**, `injectServerFn` with functions in `.server.ts` files, and its **form actions** have the same replacement: an Express route plus an `HttpClient` call. Neither was in the migrated app.

## 5. Move API routes into server.ts

Analog serves `src/server/routes` with Nitro and h3. With `@angular/ssr`, the server is an Express app in `src/server.ts`, and API routes are Express routes in it. Copy `server.ts` from the [`app-ssr` template](creating-an-app#what-app-ssr-adds), or from [Server rendering](server-rendering#with-angular-ssr), and add your routes above the static files and Angular's handler:

```ts title="src/server.ts"
import {
  AngularNodeAppEngine,
  createNodeRequestHandler,
  isMainModule,
  writeResponseToNodeResponse,
} from '@angular/ssr/node';
import express from 'express';
import { join } from 'node:path';
import { PRODUCTS } from './app/data/products';

const browserDistFolder = join(import.meta.dirname, '../client');

const app = express();
const angularApp = new AngularNodeAppEngine();

// src/server/routes/api/v1/hello.ts
app.get('/api/v1/hello', (req, res) => {
  res.json({ message: 'Hello World' });
});

// src/server/routes/api/v1/products/index.get.ts
app.get('/api/v1/products', (req, res) => {
  res.json(PRODUCTS);
});

// src/server/routes/api/v1/products/[id].get.ts
app.get('/api/v1/products/:id', (req, res) => {
  const product = PRODUCTS.find((p) => p.id === req.params.id);
  if (!product) {
    res.status(404).json({ statusCode: 404, statusMessage: 'No such product' });
    return;
  }
  res.json(product);
});

app.use(express.static(browserDistFolder, { maxAge: '1y', index: false, redirect: false }));

app.use((req, res, next) => {
  angularApp
    .handle(req)
    .then((response) => (response ? writeResponseToNodeResponse(response, res) : next()))
    .catch(next);
});

if (isMainModule(import.meta.url) || process.env['pm_id']) {
  const port = process.env['PORT'] || 4000;
  app.listen(port, (error) => {
    if (error) throw error;
    console.log(`Node Express server listening on http://localhost:${port}`);
  });
}

export const reqHandler = createNodeRequestHandler(app);
```

The `reqHandler` export at the end is what makes the routes answer in the dev server too: the plugin hands it every request Vite doesn't answer itself. Then delete `src/server/routes`.

A file name becomes a method and a path, and each h3 helper has an Express counterpart:

| Analog, h3 | Express |
|---|---|
| `routes/api/v1/hello.ts`, any method | `app.all('/api/v1/hello', ...)`, or `app.get` for the method you mean |
| `routes/api/v1/users.post.ts` | `app.post('/api/v1/users', ...)` |
| `routes/api/v1/products/[id].get.ts` | `app.get('/api/v1/products/:id', ...)` |
| `defineEventHandler((event) => value)` | `(req, res) => res.json(value)` |
| `getRouterParam(event, 'id')` | `req.params.id` |
| `getQuery(event)` | `req.query` |
| `await readBody(event)` | `req.body`, after `app.use(express.json())` once, above the routes |
| `throw createError({ statusCode: 404 })` | `res.status(404).json(...)`, then `return` |
| `setResponseHeader(event, name, value)` | `res.setHeader(name, value)` |

Only the first, third, fourth, fifth and eighth rows were in the migrated app. The rest are plain Express. An app with many API routes can put them in their own module, `server/api.ts` exporting an `express.Router()`, and mount it with `app.use('/api', api)`.

**Check:** with the dev server running, `curl localhost:5173/api/v1/hello` answers `{"message":"Hello World"}`.

## 6. Set up server rendering and prerendering

Analog's `main.server.ts` exports `render(App, config)` from `@analogjs/router/server`. With `@angular/ssr`, it exports a bootstrap function, and three more files say how each route renders. Skip this step if the app doesn't render on the server, and leave `ssr` out of `ngp()`.

```ts title="src/main.server.ts"
import { bootstrapApplication, type BootstrapContext } from '@angular/platform-browser';
import { App } from './app/app';
import { config } from './app/app.config.server';

const bootstrap = (context: BootstrapContext) => bootstrapApplication(App, config, context);

export default bootstrap;
```

The `import '@angular/platform-server/init'` at the top of Analog's file goes too. `ng new --ssr`'s entry doesn't have it, and the migrated app rendered without it.

`app.config.server.ts` keeps its shape. `provideServerRendering` now comes from `@angular/ssr`, with the server routes:

```ts title="src/app/app.config.server.ts"
import { mergeApplicationConfig, ApplicationConfig } from '@angular/core';
import { provideServerRendering, withRoutes } from '@angular/ssr';
import { appConfig } from './app.config';
import { serverRoutes } from './app.routes.server';

const serverConfig: ApplicationConfig = {
  providers: [provideServerRendering(withRoutes(serverRoutes))],
};

export const config = mergeApplicationConfig(appConfig, serverConfig);
```

`app.routes.server.ts` replaces `analog({ prerender: { routes } })`. Each route gets a render mode: `Prerender` writes HTML at build time, `Server` renders on each request, `Client` sends the empty page for the browser to render:

```ts title="src/app/app.routes.server.ts"
import { RenderMode, type ServerRoute } from '@angular/ssr';
import { slugs } from './content';

export const serverRoutes: ServerRoute[] = [
  { path: '', renderMode: RenderMode.Prerender },
  { path: 'about', renderMode: RenderMode.Prerender },
  {
    path: 'blog/:slug',
    renderMode: RenderMode.Prerender,
    getPrerenderParams: async () => slugs.map((slug) => ({ slug })),
  },
  { path: 'products', renderMode: RenderMode.Server },
  { path: 'products/:productId', renderMode: RenderMode.Server },
  { path: '**', renderMode: RenderMode.Server, status: 404 },
];
```

Three things to get right:

- **A parameterized route needs `getPrerenderParams`** to be prerendered. Analog took `'/blog/hello-world'` as a string; here the route lists its parameter values. A `Prerender` route with parameters and no `getPrerenderParams` fails the build.
- **A prerendered route renders during `vite build`, with no server running.** A page whose resolver calls your own API, like `/products` here, has nothing to call then. Make it `Server`.
- **The last route can set the status.** With `status: 404` on `**`, an unknown URL renders the not-found page with a 404, where the Analog app answered 200. List every real route above it, because `**` matches by path, not by which page the router picks.

The build output moves:

| Analog | Here |
|---|---|
| `dist/analog/public` | `dist/client`, prerendered pages included |
| `dist/analog/server/index.mjs` | `dist/server/server.js` |
| `node dist/analog/server/index.mjs` | `node dist/server/server.js`, listening on `PORT`, 4000 by default |

**Before you deploy**, list the hosts your server answers for in [`ssr.allowedHosts`](configuration#ssr-allowedhosts), or in `NG_ALLOWED_HOSTS` when it starts. `@angular/ssr` answers any other `Host` with 400, and the build allows only `localhost`. Nitro's deployment presets have no counterpart: what you get is a Node server, [Server rendering](server-rendering#with-angular-ssr) has the rest, and its [limits](server-rendering#limits) list what `@angular/ssr` doesn't do here yet.

**Check:** `npm run build` ends with `[vite-plugin-ngp] prerendered 3 routes`, and `dist/client/about/index.html` contains the page's heading.

## 7. Replace Markdown content

`@analogjs/content` reads `src/content` through Analog's platform plugin, so it doesn't work without `analog()`. Nothing in this plugin replaces it. Vite and `marked` can do the core of it in one small file:

```ts title="src/app/content.ts"
import { marked } from 'marked';

// Every Markdown file in src/content, as text, keyed by path. Vite bundles them at build time.
const files = import.meta.glob<string>('/src/content/*.md', { query: '?raw', import: 'default', eager: true });

export interface Post {
  slug: string;
  attributes: Record<string, string>;
  html: string;
}

export const slugs = Object.keys(files).map((path) => path.slice('/src/content/'.length, -'.md'.length));

export function getPost(slug: string): Post | undefined {
  const raw = files[`/src/content/${slug}.md`];
  if (raw === undefined) return undefined;
  // Front matter: the `key: value` lines between the first two `---` lines.
  const match = /^---\n([\s\S]*?)\n---\n?/.exec(raw);
  const attributes = Object.fromEntries(
    (match?.[1] ?? '').split('\n').map((line) => line.split(/:\s*/, 2) as [string, string]),
  );
  const body = match ? raw.slice(match[0].length) : raw;
  return { slug, attributes, html: marked.parse(body, { async: false }) };
}
```

The page reads the slug as an input and binds the HTML:

```ts title="src/app/pages/blog/[slug].page.ts"
import { Component, computed, input } from '@angular/core';
import { getPost } from '../../content';

@Component({
  template: `
    @if (post(); as post) {
      <article class="analog-markdown" [innerHTML]="post.html"></article>
    }
  `,
})
export default class BlogPost {
  readonly slug = input.required<string>();
  readonly post = computed(() => getPost(this.slug()));
}
```

`slugs` is what `getPrerenderParams` returned in [step 6](migrating-from-analog#6-set-up-server-rendering-and-prerendering), so a new file in `src/content` is prerendered without touching the routes. Remove `provideContent(withMarkdownRenderer())` from `app.config.ts`.

What this gives up next to `@analogjs/content`:

- **Heading IDs and syntax highlighting.** Analog adds `marked-gfm-heading-id` and Prism or Shiki. Add them as `marked` extensions with `marked.use(...)` if you need them.
- **Front matter beyond `key: value` lines.** For lists or nested values, use a YAML parser such as `front-matter`, which Analog's template already installed.
- **Sanitizing.** Angular sanitizes `[innerHTML]`, so `<script>` and event attributes in your Markdown are dropped. That's what you want for content you didn't write; for your own posts with embedded HTML, it can strip more than you expect.
- **Every post in every bundle.** With `eager: true`, every Markdown file is in the JavaScript that imports `content.ts`. For a large blog, drop `eager` and load each post with `await files[path]()`.

`injectContentFiles` for a list of posts is `slugs.map(getPost)` here. Content routes, Markdown files under `src/app/pages`, weren't in the migrated app.

**Check:** `/blog/hello-world` renders the post's heading in the dev server and in `dist/client/blog/hello-world/index.html`.

## 8. Move the tests

The specs themselves don't change. Both of the migrated app's specs, a TestBed spec for the root component and one for the `[productId]` page with a stubbed `ActivatedRoute`, passed without an edit. What changes is the setup file, because `@analogjs/vitest-angular` is gone:

```ts title="src/test-setup.ts (Analog)"
import '@angular/compiler';
import '@analogjs/vitest-angular/setup-snapshots';
import '@analogjs/vitest-angular/setup-serializers';
import { setupTestBed } from '@analogjs/vitest-angular/setup-testbed';

setupTestBed();
```

```ts title="src/test-setup.ts"
import { getTestBed } from '@angular/core/testing';
import { BrowserTestingModule, platformBrowserTesting } from '@angular/platform-browser/testing';

getTestBed().initTestEnvironment(BrowserTestingModule, platformBrowserTesting());

afterEach(() => getTestBed().resetTestingModule());
```

- **`import '@angular/compiler'` goes.** Analog loads the JIT compiler because its specs compile at runtime. The plugin compiles them ahead of time, like the app.
- **`setupTestBed()` becomes `initTestEnvironment`**, on jsdom as before. The `afterEach` resets TestBed between tests. With `globals: true` Angular registers that reset itself, so it's there for when you turn globals off.
- **The snapshot serializers go.** They make Angular fixtures print cleanly in `toMatchSnapshot()`. If your specs snapshot fixtures, those snapshots will differ: compare the new output once and update them with `vitest -u`. The migrated app had no snapshots.

Keep the `test` block from [step 2](migrating-from-analog#2-replace-the-vite-config). In `tsconfig.spec.json`, add `vite/client` to `types` if specs import files that use `import.meta.glob` or `import.meta.env`:

```json title="tsconfig.spec.json"
"types": ["node", "vite/client", "vitest/globals"]
```

Specs that relied on JIT, like a `TestBed.overrideComponent` on a component that imports an NgModule, may need the plugin's [`test.jitCompat`](testing#specs-written-for-jit) switches. Once the specs pass on jsdom, consider moving them to the server platform, which also catches components that break when they render on the server: [Testing with Vitest](testing#why-the-server-platform) explains the trade.

**Check:** `npx vitest run` reports every spec passing.

## 9. Fix the tsconfigs and type errors

Analog's `tsconfig.app.json` lists its entries in `files` and globs for pages, because Analog finds pages by file name. The plugin type-checks every file the tsconfig includes, so include all of `src` but the specs:

```json title="tsconfig.app.json"
{
  "extends": "./tsconfig.json",
  "compilerOptions": {
    "outDir": "./out-tsc/app",
    "types": ["node", "vite/client"],
    "rootDir": "./src"
  },
  "include": ["src/**/*.ts"],
  "exclude": ["src/**/*.spec.ts", "src/test-setup.ts"]
}
```

`node` is for `server.ts`, and `vite/client` for `import.meta.glob` in `content.ts`. You can delete `src/vite-env.d.ts`, which did the second, or keep it.

**Expect type errors Analog never showed you.** Analog's default compiler doesn't type-check unless you set `disableTypeChecking: false` ([Compared with alternatives](comparison#template-type-checking)). The plugin type-checks your templates and code in the dev server and in `vite build`, and a type error fails the build. The migrated app had none, but an app that never ran a type-check may have many. They show in the dev server's terminal and Vite's overlay, while the page keeps working, so you can fix them one at a time. To build while you work through them, set `ngp({ typeCheck: false })` for now ([`typeCheck`](configuration#typecheck)).

## 10. Replace angular.json and the scripts

Delete `angular.json`. Analog used it for the `@analogjs/platform:vite` builders behind `ng serve` and `ng build`; the plugin doesn't read it. If your team runs `ng generate`, `ngp-generate` replaces it ([Generating code](generating-code)).

The scripts call Vite and Node directly:

```json title="package.json"
"scripts": {
  "dev": "vite",
  "build": "vite build",
  "start": "node dist/server/server.js",
  "test": "vitest"
}
```

`preview` becomes `start`, because the server is now `dist/server/server.js`.

If the app has an `AGENTS.md` or `CLAUDE.md` from Analog's template, it points AI assistants at `@analogjs/platform`'s conventions, which no longer apply. Replace it with what's true now: routes in `app.routes.ts`, server rendering through `@angular/ssr`, API routes in `server.ts`, and a link to these docs as markdown, `https://push-based.github.io/vite-plugin-ngp/llms.txt`.

## Check the whole app

Run these in order. Each line says what you should see:

1. `npm test`: every spec passes.
2. `npm run build`: `[vite-plugin-ngp] type-check: no errors`, then `prerendered N routes`, with N the number of prerendered pages, and no error.
3. `npm start`, then in another terminal:
   - `curl localhost:4000/` and each other page: the page's content is in the HTML, not an empty `<app-root>`.
   - `curl localhost:4000/api/...` for each API route: the same JSON the Analog app answered.
   - `curl -o /dev/null -w '%{http_code}' localhost:4000/no-such-page`: `404`, if you set `status: 404` on `**`.
4. `npm run dev` and open http://localhost:5173: each page renders, the browser console has no errors, and links between pages navigate without a full reload.
5. With the dev server open, edit a component's template and save: the page updates in place, and a counter or form keeps its value. In the migrated app that took about 130 ms, in one run.

If a step fails, [Troubleshooting](troubleshooting) has the plugin's errors, and [Status and limits](status) what doesn't work yet.

## Migrating with an AI assistant

Every page of these docs is also plain markdown, at its URL with `.md` instead of the trailing slash, and [`llms.txt`](https://push-based.github.io/vite-plugin-ngp/llms.txt) lists them all. An assistant that can fetch URLs can follow this page directly. Start it with something like:

```text
Migrate this Analog app to plain Vite with @push-based/vite-plugin-ngp.
Follow https://push-based.github.io/vite-plugin-ngp/migrating-from-analog.md step by step,
in order, and commit after each step. Keep every page file where it is.
Use https://push-based.github.io/vite-plugin-ngp/llms.txt for any other page you need.
Before you start, list which features from the guide's "What has no replacement" table
this app uses, and stop to ask me about each.
When you're done, run every command in "Check the whole app" and report each result.
```

Three things to watch for, from what this page's own migration ran into:

- **It must list every page in `app.routes.ts`.** Nothing fails when it misses one: the URL just renders the not-found page. Compare the routes against `find src/app/pages -name '*.page.ts'`.
- **It must not prerender a route whose data comes from your own API.** The build has no server to call. See [step 6](migrating-from-analog#6-set-up-server-rendering-and-prerendering).
- **It must not turn the type-check off to finish.** `typeCheck: false` is for working through errors, not for the result.

## What has no replacement

Some of Analog's features are part of its platform, not of compiling Angular, and this plugin has nothing in their place:

| Analog | Here |
|---|---|
| File routes in `src/app/pages` | Routes in `app.routes.ts` ([step 3](migrating-from-analog#3-turn-file-routes-into-a-route-table)). `ngp-generate c orders --route orders` adds one ([Generating code](generating-code#routes)) |
| Typed routes | Nothing |
| Page `load` functions, server functions, form actions | An Express route plus `HttpClient` ([step 4](migrating-from-analog#4-replace-page-load-functions)) |
| API routes in `src/server/routes` | Express routes in `server.ts` ([step 5](migrating-from-analog#5-move-api-routes-into-server-ts)). Nothing generates them |
| Markdown content (`@analogjs/content`) | Nothing built in. `import.meta.glob` and `marked` ([step 7](migrating-from-analog#7-replace-markdown-content)) |
| SSR, on by default | [`ssr: true`](configuration#ssr), with `@angular/ssr` ([Server rendering](server-rendering)) |
| `prerender.routes`, `sitemap` | Server routes with `RenderMode.Prerender` ([step 6](migrating-from-analog#6-set-up-server-rendering-and-prerendering)). No sitemap |
| Nitro's deployment presets | None. `@angular/ssr` builds a Node server |
| `i18n` | Angular's build-time i18n, one folder per locale ([Internationalization](i18n)), but not with `@angular/ssr` yet |
| `@analogjs/vitest-angular` | The plugin itself, under Vitest ([step 8](migrating-from-analog#8-move-the-tests)) |
| `angular.json` builders | `vite`, `vite build`, `vitest`, and [`ngp-generate`](generating-code) |
| Analog's Nx plugin | [Migrating inside Nx](nx) |
| Sass in inline `styles` (`inlineStylesExtension`) | None: move the Sass into a `styleUrl` file ([Component styles](styles)) |
| Other source formats, through `angular()`'s API | None |

## angular()'s options

| `angular()` option | Here |
|---|---|
| `tsconfig` | [`tsconfig`](configuration#tsconfig). Both default to `tsconfig.app.json` |
| `disableTypeChecking` | [`typeCheck`](configuration#typecheck), the other way round. On by default here |
| `typeChecker` | [`typeChecker`](configuration#typechecker): `'tsgo'` or `'tsrs'`. No custom command |
| `liveReload` | [`hmr`](configuration#hmr). On by default here |
| `fileReplacements` | [`fileReplacements`](configuration#filereplacements), same shape |
| `include` | [`entries`](configuration#entries), roughly: the modules the analyzer starts from. Files no entry reaches still compile when Vite asks for them |
| `workspaceRoot` | [`workspaceRoot`](configuration#workspaceroot), which here only sets where paths in compiled code start |
| `inlineStylesExtension` | None. Move Sass out of inline `styles` into a `styleUrl` file |
| `jit` | None: always AOT. For specs written for JIT, [`test.jitCompat`](testing#specs-written-for-jit) |
| `fastCompile`, `fastCompileMode`, `compilation` | None: there's one compiler |
| `debug` | `DEBUG=vite-plugin-ngp` ([Configuration](configuration#environment-variables)) |

## Where this page is weak

- **One small app.** The migrated app had seven pages, three API routes and one post. A real Analog app uses more of the platform, and the features listed as not in the migrated app, like server functions, form actions, content routes, typed routes, i18n and snapshot specs, have suggested replacements nobody here has run.
- **No timings.** The one number, a template edit in about 130 ms, is a single run on one laptop. Nothing here compares the app's speed before and after.
- **Pinned versions.** Analog 3.0.1 and vite-plugin-ngp 0.4.6. Analog published three betas of 3.1 on 4 December 2026 alone, and either side can change what a step needs.

Found a step that's wrong for your app? [Open an issue](https://github.com/push-based/vite-plugin-ngp/issues) with what you ran and what you saw.
