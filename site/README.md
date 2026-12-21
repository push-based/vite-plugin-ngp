# Docs site

The public docs for vite-plugin-ngp, at https://push-based.github.io/vite-plugin-ngp/. It's an Angular app compiled by the plugin itself, rendered to static HTML with Angular SSR, and hydrated in the browser. The look comes from the PushBased design system in `src/styles/tokens.css` and `src/styles/components.css`. Geist and Geist Mono are served from the site, not Google Fonts (`src/styles/fonts.css`, [decision 79](../docs/decisions.md)).

| Path | What it is |
|---|---|
| `content/*.md` | The pages. `scripts/markdown.ts` compiles them to HTML at build time, with Shiki for code |
| `src/app/docs.ts` | The list of pages: their order, sidebar section, route and file |
| `src/app/pages/` | The home page, the docs layout (`docs-layout.ts`: the sidebar, a menu on phones, which stays in place while pages change), the docs page and the 404 page |
| `src/main.server.ts` | The server entry: `render(url, document)` and the routes to prerender |
| `scripts/prerender.mjs` | Renders every route from the server bundle into `dist/client`, and writes `404.html`, `sitemap.xml`, `robots.txt`, `llms.txt`, the changelog's Atom feed `changelog.xml`, and each page's markdown next to it |
| `scripts/cards.mjs` | Draws each page's social card, the image a link preview shows, into `dist/client/og/<path>.png`, and `apple-touch-icon.png`, with Satori and resvg ([decision 78](../docs/decisions.md)). `src/app/layout/seo.ts` names the card in `og:image` |
| `scripts/indexnow.mjs` | After each deploy, the pages workflow sends the pages whose `lastmod` is the deployed commit's date to IndexNow (Bing, Yandex and others, not Google). The key is the `.txt` file in `public/`, public by design |
| `scripts/versions.mjs` | Reads `versions.json`, the docs versions. The pages workflow uses it to build one site per version and put them together ([Versions](#versions)) |
| `src/app/layout/versions.ts` | The header's version picker and the banner on every version but the stable one |
| `scripts/search-index.mjs` | Builds the search index with [Pagefind](https://pagefind.app) from the prerendered pages, into `dist/client/pagefind`. Only each page's article (`data-pagefind-body`) is indexed |
| `src/app/search/` | The search dialog. The app imports it on the first ⌘K or click, and it loads Pagefind when it opens |
| `scripts/check-docs.ts` | `pnpm docs:check`: fails when the Configuration table, the sidebar, a page's front matter or a link between pages has drifted from the code |
| `scripts/logo.mjs` | Generates `public/logo.svg`, `public/favicon.svg` and `src/app/layout/logo-paths.ts`, redrawn from `scripts/logo-reference.webp` |

## Work on it

From the repo root, after `pnpm toolchain`:

```bash
pnpm site:dev
```

Vite serves it at http://localhost:5173/vite-plugin-ngp/, rendered on the server. To build what GitHub Pages serves:

```bash
pnpm site:build
```

The result is in `site/dist/client`. `pnpm --filter site preview` serves it. Search only works there: `pnpm site:dev` doesn't build the index, and the dialog says so.

## Add a page

1. Write `content/<name>.md`, with `title` and `description` in its front matter.
2. Add it to `DOCS` in `src/app/docs.ts`.

That adds it to the router, the sidebar and the prerender list. Link to other pages with their bare path, such as `[Configuration](configuration)`. The page renders those as router links.

## Publish

Push to `main`, or to a minor branch such as `22.3.x`. The [pages workflow](../.github/workflows/pages.yml) builds every version below, each with its own ngp and plugin, and deploys them together. A push to a minor branch starts it through [pages-dispatch.yml](../.github/workflows/pages-dispatch.yml), so the workflow always runs from `main`'s copy: an old branch's copy would be out of date.

## Versions

The site has one version per release line, as angular.dev does. Each is built from its own branch, so a page describes the plugin that branch releases:

| Path | Built from | In search |
|---|---|---|
| `/vite-plugin-ngp/` | the newest minor branch, the stable docs | yes: only this version has a sitemap and goes to IndexNow |
| `/vite-plugin-ngp/next/` | `main` | no |
| `/vite-plugin-ngp/v22.3/`, … | each older minor branch, kept for good | no |

[`versions.json`](versions.json) on `main` lists them. Each entry has an `id`, the `label` the picker shows, the `branch` to build, and the `path` under the site's root: `""` for the stable docs, else one folder such as `"next/"`. The order in the file is the order in the picker. `pnpm docs:check` fails on a malformed list.

The workflow builds every entry from its branch with these variables, then copies the builds into one folder and writes a `versions.json` there without the branches:

| Variable | Set to | What it changes |
|---|---|---|
| `SITE_BASE` | the root plus the entry's `path` | where the build is served from |
| `SITE_ROOT` | `/vite-plugin-ngp/` | where the stable docs and `versions.json` are. A build whose `SITE_BASE` isn't `SITE_ROOT` gets `noindex` and a canonical link to the same page in the stable docs on every page, no sitemap, no `robots.txt`, no structured data, and the banner |
| `SITE_VERSION`, `SITE_VERSION_LABEL` | the entry's `id` and `label` | what the banner says. The id `next` is the prerelease line; any other is an older one |
| `SITE_BRANCH` | the entry's `branch` | which branch "Edit this page" opens |

A build with none of them set, such as `pnpm site:build` on your machine, is the stable docs at the root, as before. The picker reads `versions.json` from the site's root when the page loads, so an old version's build lists versions that came after it. It hides itself when the file is missing, as in a local build, or lists one version. The banner shows the Angular release the branch's `toolchain/versions.env` pins.

### Add a minor's branch

When Angular publishes a minor's first RC, cut the minor's branch from `main`, push it, then open a pull request against `main` that adds it to `versions.json`. The next push to `main` deploys it. For the first one, `22.3.x`, the file goes from one entry to two:

```json
[
  {"id": "next", "label": "next", "branch": "main", "path": "next/"},
  {"id": "22.3", "label": "v22.3", "branch": "22.3.x", "path": ""}
]
```

When `22.4.x` takes over the root, give it the root entry and move `22.3` to its own folder:

```json
[
  {"id": "next", "label": "next", "branch": "main", "path": "next/"},
  {"id": "22.4", "label": "v22.4", "branch": "22.4.x", "path": ""},
  {"id": "22.3", "label": "v22.3", "branch": "22.3.x", "path": "v22.3/"}
]
```

Never remove an entry: links into an old version would break. A branch builds its own picker and banner, so only a branch cut after they reached `main`, on 18 December 2026, can be listed.

To try two versions together locally, build each with the variables above, copy `site/dist/client` to `<parts>/site-<id>` after each build, and run `node site/scripts/versions.mjs assemble <parts> <out>/vite-plugin-ngp` with the list you want in `versions.json`. Serve `<out>` with any static server.

## Search engines

The stable docs' build writes `sitemap.xml` and a `robots.txt` that points at it, but crawlers only read `robots.txt` at the root of a host, `https://push-based.github.io/robots.txt`, and the site lives under `/vite-plugin-ngp/`. So nothing finds the sitemap on its own: it has to be submitted.

1. In [Google Search Console](https://search.google.com/search-console), add a **URL prefix** property for `https://push-based.github.io/vite-plugin-ngp/` and pick the **HTML tag** method.
2. Copy the `content` value of the tag it shows into a repository variable named `GOOGLE_SITE_VERIFICATION` (Settings → Secrets and variables → Actions → Variables). The token is public: it ends up in every page.
3. Rerun the pages workflow (`gh workflow run pages`), and check the tag is there: `curl -s https://push-based.github.io/vite-plugin-ngp/ | grep google-site-verification`.
4. Click **Verify**, then submit `sitemap.xml` under **Sitemaps**.
5. In [Bing Webmaster Tools](https://www.bing.com/webmasters), import the property from Search Console, or verify it the same way with a `BING_SITE_VERIFICATION` variable (the `msvalidate.01` tag) and submit the sitemap there.

Bing and the other IndexNow engines also hear about changed pages after every deploy (`scripts/indexnow.mjs`), so they don't wait for the sitemap. Each page also carries what a search result or a link preview reads: a canonical URL, Open Graph and Twitter tags with the page's card from `scripts/cards.mjs`, and schema.org data (`src/app/layout/seo.ts`).
