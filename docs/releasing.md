# Releasing

This page is for whoever publishes vite-plugin-ngp to npm, as `@push-based/vite-plugin-ngp`. The versions and branches follow Angular's: a release is numbered after the Angular minor its ngp is built from, `main` publishes Angular's prereleases, and each Angular minor has a branch of its own that releases on its own ([decision 111](decisions.md#111-number-releases-after-angulars-minor-and-give-each-minor-a-branch-that-releases-on-its-own)). The publishing setup is PushBased's, the same one push-based/zod2nx-schema uses: Nx release writes the version and changelog, one GitHub workflow tags and creates the release, and a second publishes to npm without an npm token.

- [Versions](#versions)
- [Branches: one release train per minor](#branches-one-release-train-per-minor)
- [Commit messages](#commit-messages)
- [Which release, from where](#which-release-from-where)
- [What Release and Publish do](#what-release-and-publish-do)
- [dist-tags](#dist-tags)
- [One-time setup](#one-time-setup)

Two packages are published, under the push-based npm org's scope like the org's other packages: `packages/vite-plugin-ngp` as `@push-based/vite-plugin-ngp`, and `packages/create-ngp` as `@push-based/create-ngp`, the scaffolder behind `npm create @push-based/ngp`. Their Nx project names stay `vite-plugin-ngp` and `create-ngp` (the `nx` field in each `package.json`), so those are the commit scopes and the names in `nx.json`. Nx releases them as one fixed group: both always have the same version, which is how a scaffolder at `x.y.z` knows to pin the plugin at `x.y.z`. The playground, the site and the bench are private. The package carries its own ngp build, so users don't run `pnpm toolchain`: ngp's TypeScript backend, the wasm engine, and a native engine for macOS arm64 and x64, Linux x64 and arm64 (glibc), and Windows x64. A package with one native engine packed to 3.4 MB; with all four it should be about 10 MB, if the other three compress like the macOS arm64 one (2.1 MB).

## Versions

A version is `<Angular major>.<Angular minor>.<our patch>`. The first two numbers say which Angular minor ngp is built from, and so which Angular the plugin accepts. The third counts our releases on that minor, and has nothing to do with Angular's patch: plugin `22.3.4` doesn't need Angular `22.3.4`.

| Plugin | ngp built from | Accepts | dist-tag | Released from |
|---|---|---|---|---|
| `22.4.0-next.2` | Angular `22.4.0-next.2` | exactly `22.4.0-next.2` | `next` | `main` |
| `22.4.0-next.2.1` | Angular `22.4.0-next.2` | exactly `22.4.0-next.2` | `next` | `main` |
| `22.4.0-rc.0` | Angular `22.4.0-rc.0` | exactly `22.4.0-rc.0` | `next` | `22.4.x` |
| `22.4.0`, `22.4.1`, … | a `22.4` release | `>=22.4.0-rc.0 <22.5.0` | `latest` | `22.4.x` |
| `22.3.0`, `22.3.1`, … | a `22.3` release | `>=22.3.0-rc.0 <22.4.0` | `latest`, then `v22.3-latest` | `22.3.x` |

- **A prerelease takes the name of the Angular prerelease it's built from.** ngp reads internal names from the `@angular/compiler` the app installs, and those move between Angular's prereleases, so each prerelease of ours runs on exactly one of Angular's: 0.3.0 accepted only `22.3.0-next.4`. A user on Angular `22.4.0-next.2` installs plugin `22.4.0-next.2`. A second release on the same Angular prerelease adds a number, `22.4.0-next.2.1`, which semver sorts after `next.2` and before `next.3`.
- **Angular's patches need no release of ours.** A minor's peer range takes them. Rebuilding ngp from a newer patch is a patch of ours like any other.
- **`feat`, `fix` and `perf` all bump our patch.** The minor is Angular's.
- **A breaking change ships with an Angular minor.** It lands on `main`, and the current minor's branch deprecates what it removes, if it can. The version says the API is stable now, which 0.x didn't.
- **Both packages share one version.** `@push-based/create-ngp` at `x.y.z` scaffolds apps on plugin `x.y.z`, so `npm create @push-based/ngp@next` makes an app on the newest prerelease.

`scripts/release-version.mjs` holds these rules, and Release refuses a version that breaks one: its major and minor must be Angular's in `toolchain/versions.env`, a prerelease must carry Angular's prerelease, `main` publishes prereleases only, and `22.3.x` publishes `22.3` versions only. Releases up to 0.4.7 came before this scheme. The first release under it is `22.3.0`.

## Branches: one release train per minor

```text
            22.4.0-next.2   22.4.0-next.3       22.5.0-next.0
main   ──●──────●────────●───────●──────────●───────●─────────▶  next
          \              fix A    \
           \                       \ cut at Angular 22.4.0-rc.0
            \                       ●── 22.4.0-rc.0 ── 22.4.0 ── 22.4.1 ──▶  22.4.x
             \
              ●── 22.3.0 ── fix A (cherry-pick) ── 22.3.1 ──▶  22.3.x
```

- **`main` is next.** It builds ngp from Angular's newest prerelease, and its releases are prereleases with dist-tag `next`. The docs it builds are at [/next/](https://push-based.github.io/vite-plugin-ngp/next/).
- **Each Angular minor has a branch, `<major>.<minor>.x`.** It's cut from `main` when Angular publishes the minor's first RC, and kept for good: it holds the minor's history, its releases and its docs. `*.x` branches can't be deleted or force-pushed.
- **Each branch is a release train of its own.** It releases when it needs to, whatever `main` and the other branches do. Nx only reads tags merged into the branch it runs on (`releaseTag.checkAllBranchesWhen: false` in `nx.json`), so `22.3.x` counts from `v22.3.0` and never sees `v22.4.0-next.2`.
- **The newest minor whose `.0` is out is the stable one.** Its docs are the site's root. Every older minor keeps its docs at `/v<major>.<minor>/`, and can still release a fix when one is worth it.
- **Everything merges to `main` first.** A fix that a minor's users need is then cherry-picked to that minor's branch, by hand for now ([#220](https://github.com/push-based/vite-plugin-ngp/issues/220) automates it). A change made only on a minor's branch, such as a fix for code `main` no longer has, says why in its pull request.

## Commit messages

Releases are computed from commit messages, so every commit on `main` and on each `*.x` branch is a [conventional commit](https://www.conventionalcommits.org/):

```text
feat(vite-plugin-ngp): reload the page when angular.json changes
```

- **Types** are commitlint's conventional set (`feat`, `fix`, `perf`, `refactor`, `docs`, `test`, `build`, `ci`, `chore`, `style`, `revert`), plus `release` for the commit Nx release makes.
- **Scopes** are optional. When you give one, it's a workspace project (`vite-plugin-ngp`, `create-ngp`, `playground`, `site`) or `bench`, `toolchain` or `workflows`.
- **The subject** is in the imperative present tense: "add", not "added" or "adds".

`feat`, `fix` and `perf` bump the patch (`nx.json` sets `feat` to `patch`). Other types don't bump the version. A `!` after the type, or a `BREAKING CHANGE:` footer, makes Nx bump the major, and Release then refuses the version: a breaking change ships on `main`, with the next Angular minor, under a version you give.

The commit-msg hook in `.husky` checks each commit locally. `pnpm install` installs it. On a pull request, the PR Commitlint workflow checks the title, because a squash merge turns the title into the commit on the branch. Commits made before 20 October 2026 aren't conventional, and Nx release skips them.

## Which release, from where

Every release is a run of **Release** in the Actions tab, on the branch that releases: pick it in "Use workflow from". Preview each one first with **Dry run** ticked. The tag it pushes starts **Publish**.

### A prerelease from main

When Angular publishes a prerelease we want, `main` moves to it in a pull request: `ANGULAR_SHA` and `ANGULAR_NPM_VERSION` in `toolchain/versions.env`, every exact `@angular/*` pin, the plugin's peer range, set to exactly that version, and `compatibility.md`. Then run Release on `main` with **Version** set to Angular's version, `22.4.0-next.2`. To release again on the same Angular prerelease, give `22.4.0-next.2.1`, then `.2`.

### Cutting a minor's branch

When Angular publishes a minor's first RC, `22.4.0-rc.0`:

1. Move `main` to it, as for any prerelease, and merge that.
2. Create the branch from that commit and push it: `git push origin <commit>:refs/heads/22.4.x`.
3. Run Release on `22.4.x` with **Version** `22.4.0-rc.0`.

The branch's docs aren't on the site yet: they replace the root at the minor's first release, below. Until then, `/next/` shows `main`, which describes the same RC.

Each later RC goes into `22.4.x` the same way, and is released from it. `main` waits for Angular's next minor to publish its first prerelease, then moves to it and releases it.

### A minor's first release

When Angular publishes `22.4.0`, move `22.4.x` to it (exact pins and `toolchain/versions.env`, and the peer range widened to `>=22.4.0-rc.0 <22.5.0`), then run Release on `22.4.x` with **Version** `22.4.0`. It takes `latest`. Then, in a pull request on `main`, change [site/versions.json](../site/versions.json) so the site's root follows `latest`: the root entry's branch becomes `22.4.x`, and the previous minor gets an entry of its own at `v22.3/` ([site/README.md](../site/README.md) has the format). The next push deploys every version.

### A patch on a minor's branch

1. Merge the fix to `main`.
2. Cherry-pick it onto the minor's branch in a pull request: `git switch -c fix/<what>-22.3 origin/22.3.x`, `git cherry-pick -x <commit on main>`, then a pull request against `22.3.x` with the same title. `-x` records where it came from.
3. Run Release on `22.3.x` with **Version** empty. Nx bumps the patch from the commits since the branch's last tag. If none bumps it, Release does nothing.
4. Copy the release's entry from the branch's `CHANGELOG.md` into `main`'s, in a pull request, so `main` lists every release.

The same steps patch an older minor. Its release takes the line's own dist-tag, below.

## What Release and Publish do

1. **Release** works out the version (`scripts/release.mjs version`): the one you gave, else Nx's bump from the conventional commits since the branch's last `v*` tag. It refuses one the rules above don't allow, with the rule it broke. Then it runs `nx release --skip-publish`: it updates both packages' `package.json` and `CHANGELOG.md`, commits `release: <version>` to the branch, tags `v<version>`, pushes both, and creates the GitHub release.
2. The tag starts **Publish**. It builds ngp's native engine on five runners, one per platform, loads each on the system it was built for, and bundles them with the backend and the wasm engine into `packages/vite-plugin-ngp/ngp` ([toolchain/bundle.mjs](../toolchain/bundle.mjs)). Then it packs both packages, uploads the tarballs as the `vite-plugin-ngp-package` and `create-ngp-package` artifacts, picks the dist-tag (below), and publishes them to npm with provenance. If the run fails, start Publish again by hand on the tag; a version already on npm is skipped.
3. When both are on npm, Publish calls **create-ngp e2e** ([create-ngp-e2e.yml](../.github/workflows/create-ngp-e2e.yml)) with the new version. The registry doesn't serve a new version at once, or both packages at the same moment, so the workflow first waits until npm serves the tarballs of the scaffolder and of the plugin at the same version. Metadata isn't enough: for 0.4.6, `npm view` listed the plugin minutes before its tarball stopped answering 404. On a fresh runner with the latest Vite+, it runs `vp create @push-based/ngp@<version>` for each template, once as a single app and once with `--monorepo`, then `vp check`, `vp run build` and `vp test run`, and for `app-ssr` renders a page from the server it built, `dist/server/server.js` or `apps/web/dist/server/server.js`, which is what the template's `npm start` runs. A version without `--monorepo`, 0.4.4 and earlier, skips the monorepo runs with a notice. A template that pins a plugin version npm doesn't have, or a Vite+ rewrite the plugin can't load under, fails here. The same workflow runs every Monday against `latest`, and against `next` while npm has one, because a Vite+ release can change that rewrite with no release of ours, and by hand from the Actions tab with any version. A failure there doesn't unpublish anything: fix it and release again.

`create-ngp`'s `prepack` refuses to pack when a template pins another Angular, Vite, Vitest, TypeScript, rxjs or tslib than the repo uses ([check-pins.mjs](../packages/create-ngp/scripts/check-pins.mjs)). The plugin's `prepack` script refuses to pack unless all five native engines are there and each is the binary its folder names, so a laptop can't publish a package with only its own engine. To try the bundled build locally, `node toolchain/bundle.mjs --host-only` bundles this machine's engine from `toolchain/out`. The plugin uses it when neither `toolchain` nor `NGP_TOOLCHAIN` is set.

To check the whole build without publishing, run **Publish** by hand with **Dry run** ticked. It does everything above except the upload to npm, and the tarball artifact is what a release would publish. A first run takes about as long as CI's cold build on each runner, around 8 minutes. After that the Rust caches make it faster.

**Release**'s **Dry run** prints the version and changelog it would make and pushes nothing. It also checks that the bot's token can push to the branch, so it's the way to test `GH_APP_ID` and `GH_APP_PRIVATE_KEY` after setting them up. It doesn't test the bypass of the branch's protection, because GitHub only checks that on a real push.

To preview a release locally without changing anything, give the branch it would run on:

```bash
node scripts/release.mjs version --dry-run --branch 22.3.x
```

```bash
node scripts/release.mjs version --dry-run --branch main --version 22.4.0-next.2
```

`CHANGELOG.md` lists commits for each version. The site's [changelog](../site/content/changelog.md) stays the place that explains what changed for users, and still gets its line in the same commit as the change.

## dist-tags

Publish sets one dist-tag, when it publishes: trusted publishing gives the workflow no token for `npm dist-tag` afterwards. `scripts/release.mjs dist-tag <version>` picks it from the tags npm has now, so no tag ever moves backwards:

| The version is | Tag, if it's higher than what the tag points to now | Tag otherwise |
|---|---|---|
| a release | `latest` | `v<major>.<minor>-latest`, e.g. `v22.3-latest` |
| a prerelease | `next` | `v<major>.<minor>-next`, e.g. `v22.4-next` |

The second column happens when an older minor releases a patch after a newer minor's `.0`, or an RC comes out after `main` has published the next minor's first prerelease. A user who wants a minor's newest release installs `@push-based/vite-plugin-ngp@~22.3.0`; the line tags are there for whoever prefers a tag. A tag that's wrong can be moved by hand with an npm login: `npm dist-tag add @push-based/vite-plugin-ngp@<version> <tag>`, and the same for `@push-based/create-ngp`.

## One-time setup

| Step | Where | Who |
|---|---|---|
| Install the [PushBased Bot](https://github.com/apps/pushbased-bot) GitHub App (`pushbased-bot`) on the repo | Org settings → GitHub Apps → PushBased Bot → Configure → Repository access | Org owner |
| Create the `release` environment with variable `GH_APP_ID` = `2781189` and secret `GH_APP_PRIVATE_KEY` | Repo settings → Environments | Repo admin; the key comes from an EM |
| Protect `main`: require a pull request, and let `pushbased-bot` bypass it so Release can push | Repo settings → Branches | Repo admin |
| Protect `*.x` with two rulesets: `Minor branches: keep` (no deletion, no force-push, nobody bypasses it) and `Minor branches: pull requests` (a pull request with one approval; `pushbased-bot` and admins may bypass it, so Release can push) | Repo settings → Rules → Rulesets | Repo admin |
| Publish the first version by hand (below) | A maintainer's machine | Someone in the push-based npm org |
| Add the trusted publisher: GitHub Actions, `push-based` / `vite-plugin-ngp`, workflow `publish.yml`, environment `release` | npmjs.com → `@push-based/vite-plugin-ngp` → Settings | Same person |
| Publish `@push-based/create-ngp`'s first version by hand, and add the same trusted publisher to it | A maintainer's machine, then npmjs.com → `@push-based/create-ngp` → Settings | Same person |

The first version has to be published by hand, because npm only lets you add a trusted publisher to a package that already exists. Publish it from the tarball CI builds, not from your machine, which only has its own platform's engine. Tag the release first. With no `v*` tag in the repo yet, that's `pnpm nx release 0.1.0 --first-release --skip-publish`. Once one exists, it's:

```bash
pnpm nx release --skip-publish
```

That needs `GH_TOKEN` set, or `gh` logged in, to create the GitHub release. The tag starts Publish, which fails at its last step because npm doesn't know the package yet. Its tarball is complete. Download it, log in, and publish it:

```bash
gh run download --name vite-plugin-ngp-package --dir first-release
```

```bash
npm login
```

```bash
npm publish ./first-release/push-based-vite-plugin-ngp-0.2.0.tgz
```

`gh run download` without a run id asks which run to take: pick the Publish run for the tag you just pushed. Write the path with `./`, or npm reads `first-release/...` as a GitHub repo. The package's `publishConfig` makes it public; without it npm would publish a scoped package as private. This first version has no provenance; every version the workflow publishes does. After the trusted publisher is saved, set the package's publishing access on npmjs.com to require two-factor authentication and disallow tokens, so only the workflow can publish.

### The first version of create-ngp

`@push-based/create-ngp` needs the same by-hand first version, for the same reason, but it's simpler: it has no native engines, so a tarball packed on any machine is the real thing. Publish it at the version of the plugin's latest release, since the version it carries is the plugin version its templates pin. From `main`, with that version in `packages/create-ngp/package.json`:

```bash
cd packages/create-ngp
```

```bash
npm login
```

```bash
npm publish
```

`prepack` checks the template pins first. Then add the trusted publisher on npmjs.com exactly as for the plugin, and require two-factor authentication with tokens disallowed. Until the trusted publisher is saved, Publish fails on `create-ngp`. Start it again on the tag once it's saved; a version already on npm is skipped.

Renaming `publish.yml` or the `release` environment breaks publishing until the npm settings are changed to match.

`v0.1.0` is a tag with no GitHub release and nothing on npm: the package was renamed to its scoped name before anyone published it, and the release was deleted. The tag stays because Nx reads the current version from it. The first version on npm is `0.2.0`.
