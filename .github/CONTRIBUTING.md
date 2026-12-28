# Contributing to vite-plugin-ngp

This guide is for anyone who wants to fix a bug, add a feature or improve the docs. It tells you what each kind of change needs before a maintainer can merge it. A change that works but leaves the docs wrong isn't finished.

- [Developing](#developing)
- [Found a bug?](#found-a-bug)
- [Missing a feature?](#missing-a-feature)
- [Docs](#docs)
- [Commit message format](#commit-message-format)
- [Branches and versions](#branches-and-versions)
- [Pull requests](#pull-requests)
- [Releasing](#releasing-maintainers)

Everyone taking part agrees to the [Code of Conduct](CODE_OF_CONDUCT.md). For a question rather than a change, see [SUPPORT.md](SUPPORT.md). To report a security problem, see [SECURITY.md](SECURITY.md); please don't open an issue.

## Developing

You need macOS, Linux, or x64 Windows in Git Bash, Node 26 (pinned in [.nvmrc](../.nvmrc)), pnpm 10 and a C compiler. On Windows the build works, but `pnpm test` doesn't pass there yet: CI runs twelve of the plugin's test files on it ([decision 97](../docs/decisions.md#97-on-windows-hand-the-analyzer-its-own-spelling-of-every-path-and-take-vites-back)), so run the whole suite on macOS, Linux or WSL 2. Angular hasn't published ngp yet, so a clone builds it from Angular's source first:

```sh
nvm use
pnpm install
pnpm toolchain
```

The first `pnpm toolchain` takes a few minutes and about 1.6 GB of disk. Later runs reuse the cache. [docs/building.md](../docs/building.md) explains each step, and what to do when one fails.

Then run what CI runs:

```sh
pnpm test
```

That builds both packages and runs the plugin's tests, the scaffolder's tests, the playground's specs and `pnpm docs:check`. The scaffolder's tests install the templates from npm, so they need the network. CI also runs `pnpm playground:build` and `pnpm site:build`, then runs everything again on the newest Angular release the plugin accepts.

While you work, you'll mostly want one test file. The tests load the plugin from `dist/`, so build first:

```sh
pnpm build
cd packages/vite-plugin-ngp
node --test test/hmr.test.mjs
```

To see a change in a running app, `pnpm dev` starts the [playground](../playground) at http://localhost:5173, and `pnpm site:dev` the docs site. Both are built with the plugin.

Two things trip people up:

- **Don't run `pnpm build` while tests are running.** The tests read `dist/` and fail halfway.
- **Don't run two full suites at once.** The scaffolder's tests bind fixed ports.

Some dev-server tests depend on timing. If one fails on a busy machine, rerun it before blaming your change.

## Found a bug?

[Open a bug report](https://github.com/push-based/vite-plugin-ngp/issues/new?template=bug_report.md). Better still, open a pull request with a failing test and the fix.

First check the [status page](https://push-based.github.io/vite-plugin-ngp/status/). It lists every known limit, and your bug may already be there.

Then decide whether the bug is in the plugin or in ngp. If `ng build` on the same app is wrong too, it's in Angular, and Angular's tracker is the place for it. If `ng build` is right and only this plugin is wrong, report it here. That includes output that differs from `ng build`, even when the cause turns out to be in ngp. ngp doesn't accept outside issues or pull requests, so the plugin works around ngp's bugs, and a report here is how they get worked around.

A bug report we can act on has:

- the versions of `@push-based/vite-plugin-ngp`, `@angular/core`, `vite` and Node, and your OS;
- the smallest app that shows the bug, as a repository or a [create-ngp](https://push-based.github.io/vite-plugin-ngp/creating-an-app/) app with a few files changed;
- the full error, with its stack, from the terminal and from the browser console.

## Missing a feature?

[Open a feature request](https://github.com/push-based/vite-plugin-ngp/issues/new?template=feature_request.md) and describe the problem first, then the solution you have in mind. What to do next depends on the size of the change:

- **A large feature**, such as a new option, a new build mode or a new docs page: open the issue first and wait for a reply before you write code. The plugin runs on ngp below its intended surface, so some ideas can't work yet, and you shouldn't spend a week finding that out.
- **A small feature**, such as a missing `ng build` option that maps onto Vite in a few lines: open the pull request directly.

A feature that costs dev-server or build time needs numbers. Measure before and after with [bench/](../bench), and put both in the pull request.

## Docs

The [docs site](https://push-based.github.io/vite-plugin-ngp/) is built from [site/content](../site/content), once per branch: the root from the newest released minor's branch, `/next/` from `main`, and each older minor at `/v<major>.<minor>/`. It redeploys on every push to `main` or a `*.x` branch. So a page on `main` describes next, and a page on `22.3.x` describes 22.3. When you change something a user of the plugin would notice, update the matching page **in the same commit**, and the page goes wherever the change is cherry-picked:

| You changed | Update |
|---|---|
| An option, its default, or something the plugin configures in Vite (`define`, `optimizeDeps`, `resolve`, environments, middleware) | `site/content/configuration.md` |
| How compiling, edits, HMR, linking or globals work | `site/content/how-it-works.md` |
| Server rendering, the `render` contract, building or serving | `site/content/server-rendering.md` |
| Component stylesheets: `styleUrl`, Sass, encapsulation, style HMR | `site/content/styles.md` |
| Type-checking: what it checks, where errors show, what it costs | `site/content/type-checking.md` |
| Running specs under Vitest | `site/content/testing.md` |
| i18n: marking, extraction, translation, per-locale builds | `site/content/i18n.md` |
| Library builds: the package's layout, what's read from `ng-package.json`, the manifest, declarations | `site/content/libraries.md` |
| An `ng build` option: `fileReplacements`, `budgets`, `polyfills`, `assets`, or what can't move | `site/content/migrating-from-ng-build.md` |
| A number measured with `bench/` on the generated apps | `site/content/performance.md`, and the figures: `node bench/charts.mjs` redraws `site/content/charts/` from the result files |
| A number measured with `bench/` on a real app | `site/content/benchmarks.md` and its figures (same command) |
| How the real apps are measured, or a new run behind the published numbers | `site/content/benchmarks-method.md` |
| A real app's pin, patch, config, stub or spec list in `bench/real` | the app's page, `site/content/benchmarks-<app>.md`. A new app gets a page of its own, plus a row on `benchmarks-method.md`, on `benchmarks.md` and in `bench/README.md` |
| What works, what doesn't, a new limit or a fixed one | `site/content/status.md` |
| Setup steps, required versions | `site/content/getting-started.md` |
| A peer range or `engines` in the plugin's `package.json`, the Angular release ngp is built from, or which releases a range was run on | `site/content/compatibility.md` |
| The scaffolder (`packages/create-ngp`), its templates or options, or how the plugin runs under Vite+ | `site/content/vite-plus.md` |
| How the repo builds ngp, `toolchain/`, what goes in the package | `docs/building.md` |
| A number on the home page, or the home page's claims | `site/src/app/pages/home.ts` and `home.html` |
| Anything above that a user would notice | also a line in `site/content/changelog.md`, under today's date, linking to the page that documents it |
| Versions, branches, dist-tags, or how a release is made | `docs/releasing.md`, and `site/content/versions.md` if a user would notice |
| A design choice | an entry in `docs/decisions.md`, and `docs/design.md` |

Then check the docs and build the site:

```sh
pnpm docs:check
pnpm site:build
```

`pnpm docs:check` fails when:

- a plugin option has no row in the Configuration table;
- the Compatibility page doesn't give a range the plugin's `package.json` declares;
- a page isn't in the sidebar, or a sidebar entry has no page;
- a page has no title or description, or its description runs over 160 characters;
- a link between pages points at a page or heading that doesn't exist.

It can't tell whether what a page *says* is still true. Reread the pages your change touches.

A new page is `site/content/<path>.md` with `title` and `description` front matter, plus one entry in `DOCS` in [site/src/app/docs.ts](../site/src/app/docs.ts). That entry adds it to the router, the sidebar and the prerender list. A feature's page goes in the `Features` section.

How we write docs:

- **Clarity.** Write in [Clarity](https://clarity.addy.ie/) style: for one reader you can picture, specific enough to be wrong, with a position, and honest about where it's weak.
- **Findings first, detail behind a click.** On a long page, follow each table with its findings as a short list. An explanation only some readers want goes in a `<details>` block with a `<summary>` that says what's inside. A caveat never does.
- **Measured numbers only.** Don't publish a number nobody measured, and say where each number came from.
- **No machine paths.** The site, this repo and the bench repo are public.
- **Site tokens.** Every color, space and radius on the site comes from the PushBased tokens in `site/src/styles/tokens.css`.

**Design choices.** A design choice goes in [docs/decisions.md](../docs/decisions.md) as a numbered entry: the decision, why, what it costs, and when to look at it again. When a decision changes, add a new entry that supersedes the old one instead of editing it.

## Commit message format

Nx release computes versions and the changelog from commit messages, so every commit is a [conventional commit](https://www.conventionalcommits.org/). The commit-msg hook checks each commit locally; `pnpm install` sets it up. Don't bypass it with `--no-verify`.

```text
<type>(<scope>): <subject>
<BLANK LINE>
<body>
<BLANK LINE>
<footer>
```

```text
fix(vite-plugin-ngp): keep component state when a stylesheet is edited
  │       │                 │
  │       │                 └─⫸ Imperative present tense, one verb, lowercase, no period
  │       │
  │       └─⫸ Scope, optional: vite-plugin-ngp|create-ngp|playground|site|bench|toolchain|workflows
  │
  └─⫸ Type: feat|fix|perf|docs|refactor|test|build|ci|chore
```

### Type

- **feat**: a user can do something new. Bumps the patch.
- **fix**: a bug fix. Bumps the patch.
- **perf**: the same behavior, faster. Bumps the patch.
- **docs**, **refactor**, **test**, **build**, **ci**, **chore**: no version.

The minor is Angular's, so even `feat` bumps only our patch ([Branches and versions](#branches-and-versions)). A docs-only or bench change is never `feat`, even when it adds a whole page. Mark a breaking change with `!` after the type (`feat(vite-plugin-ngp)!: ...`) or a `BREAKING CHANGE:` footer. It can only land on `main` and ships with the next Angular minor: Release refuses the major bump Nx would make. [docs/releasing.md](../docs/releasing.md#commit-messages) has the full rules.

### Scope

The scope is the part of the repo the change is for:

- `vite-plugin-ngp` and `create-ngp` are the two published packages. They're the Nx project names, so Nx release uses them.
- `playground`, `site`, `bench`, `toolchain` and `workflows` are the rest.

Leave the scope out when a change spans several parts.

### Subject

- **Imperative present tense**: "add", not "added" or "adds".
- **One verb.** The tense check rejects any other verb in the subject, so "note that v1 has a tag" fails on "has".
- **Lowercase** after the colon, and **no period** at the end.
- **At most 100 characters** for the header, and for every line of the body.

## Branches and versions

The plugin follows Angular's versions and branches. [docs/releasing.md](../docs/releasing.md#branches-one-release-train-per-minor) has the whole picture. What a contributor needs:

- **A version is `<Angular major>.<Angular minor>.<our patch>`.** Plugin `22.3.x` builds ngp from an Angular 22.3 release. Plugin `22.4.0-next.2` builds it from Angular `22.4.0-next.2`, and runs on that one only.
- **`main` is next.** It's built on Angular's newest prerelease. Every change starts there.
- **Each Angular minor has a branch, `22.3.x`, `22.4.x` and so on,** kept for good, that releases that minor on its own.
- **A fix for a released minor goes to `main` first, then gets cherry-picked** to that minor's branch: `git switch -c fix/<what>-22.3 origin/22.3.x`, `git cherry-pick -x <commit on main>`, and a pull request against `22.3.x` with the same title. Say in the first pull request which minors need it; a maintainer does the cherry-pick if you don't. A fix that only a minor's branch needs, because `main` no longer has that code, goes straight to the branch, and its pull request says why.
- **Docs follow the code.** A page changed with a fix travels with it in the cherry-pick.

## Pull requests

1. Fork the repo, or create a branch if you have write access, and branch from `main`. A cherry-pick branches from the minor's branch instead ([Branches and versions](#branches-and-versions)).
2. Make one coherent change per pull request, with its tests and its docs.
3. Run `pnpm test`. If you touched the playground or the site, also run `pnpm playground:build` or `pnpm site:build`.
4. Open the pull request against `main`, or against the minor's branch for a cherry-pick. Link the issue it closes, and fill in the template's checklist.

**Write the title as a conventional commit.** We squash-merge, so the title becomes the commit on the branch, and the PR Commitlint workflow checks it.

A pull request needs one approving review, and we merge only when CI is green. A reviewer may push small fixes to your branch, so leave "Allow edits by maintainers" on.

## Releasing (maintainers)

See [docs/releasing.md](../docs/releasing.md).
