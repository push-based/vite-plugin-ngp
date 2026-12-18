# Working in this repo

vite-plugin-ngp compiles Angular per module in Vite with ngp. See [README.md](README.md) for the layout and [docs/building.md](docs/building.md) for the build.

The contributor guide applies to you as it does to anyone. It lists which docs page each change updates, the checks to run, how to write docs, and the commit message rules. It's imported here in full:

@.github/CONTRIBUTING.md

## On top of the guide

**Keep the docs in step with the code.** The public docs site at https://push-based.github.io/vite-plugin-ngp/ redeploys on every push to `main` or a `*.x` branch: its root comes from the newest released minor's branch, `/next/` from `main`. A change isn't done until the docs say what the code now does. Update the page from the guide's Docs table in the same commit, run `pnpm docs:check` and `pnpm site:build`, push, then check that the `pages` workflow went green with `gh run list --workflow pages --limit 1`. When you add a docs page, add its `DOCS` entry yourself; you don't need to ask anyone.

**Branches.** `main` is next, built on Angular's newest prerelease. Each Angular minor has a long-lived `<major>.<minor>.x` branch that releases on its own ([docs/releasing.md](docs/releasing.md#branches-one-release-train-per-minor)). Work on `main`. When a fix also belongs in a released minor, say so, and after it merges cherry-pick it to that branch with `git cherry-pick -x` in a pull request against the branch. Never delete or force-push a `*.x` branch.

**Commits.** Commit each coherent change on its own, with its docs, and push. Several sessions may share this checkout, so commit only your own paths (`git commit -- <paths>`) and never revert changes you didn't make. Don't bypass the commit-msg hook with `--no-verify`. Releasing is in [docs/releasing.md](docs/releasing.md); never run `nx release` yourself unless asked.
