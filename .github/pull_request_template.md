<!--
The title is the commit on main once we squash-merge, so write it as a conventional commit:
fix(vite-plugin-ngp): keep component state when a stylesheet is edited
See .github/CONTRIBUTING.md#commit-message-format.
-->

## What and why

<!-- What changes for someone using the plugin, and why. -->

Closes #

## How it was checked

<!-- The tests you added or ran, and anything you checked by hand in the playground or an app.
If the change can cost dev-server or build time, give numbers from bench/, before and after. -->

## Checklist

- [ ] `pnpm test` passes
- [ ] Tests cover the change, and fail without it
- [ ] The docs page for this change is updated ([which page](https://github.com/push-based/vite-plugin-ngp/blob/main/.github/CONTRIBUTING.md#docs)), or a user wouldn't notice the change
- [ ] A line in `site/content/changelog.md`, if a user would notice the change
- [ ] An entry in `docs/decisions.md`, if this makes a design choice
