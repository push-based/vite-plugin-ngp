---
title: Versions and releases
description: How vite-plugin-ngp's versions follow Angular's, which one to install for your Angular, and what the next and latest tags mean.
---

# Versions and releases

Read this to pick the plugin version that matches your Angular, or to try an Angular prerelease with the plugin. In short, install the plugin version whose first two numbers are your Angular's.

## Which version to install

The plugin's version is `<Angular major>.<Angular minor>.<plugin patch>`. Its first two numbers are the Angular minor it was built for. The third counts the plugin's own releases for that minor, and doesn't match Angular's patch: plugin `22.3.4` runs on any Angular 22.3 release, not only on `22.3.4`.

| Your Angular | Install | npm tag |
|---|---|---|
| A 22.3 release (`22.3.0`, `22.3.4`, …) | the newest `22.3.x` | `latest`, while 22.3 is the newest released minor |
| A prerelease, such as `22.4.0-next.2` | the same version, `22.4.0-next.2`, or a numbered release on it, `22.4.0-next.2.1` | `next` |
| An older minor, after a newer one is out | the newest release of that minor | `v22.3-latest` |

```sh
npm install -D @push-based/vite-plugin-ngp@~22.3.0
```

A range like `~22.3.0` keeps you on your Angular's minor and still gets the plugin's fixes for it. When you move Angular to the next minor, move the plugin with it. The [Compatibility](compatibility) page lists the exact Angular, Vite, TypeScript and Node versions each release accepts, and how that was checked.

Releases up to 0.4.7 were numbered on their own, with no link to Angular's. The first release numbered after Angular is 22.3.0, for the same Angular 22.3 that 0.4.7 runs on. Anything pinned to `^0.4` stays on 0.4.7 until you move it to `~22.3.0`.

## Trying an Angular prerelease

The plugin carries its own build of ngp, made from one Angular commit, and ngp relies on names in `@angular/compiler` that change between Angular's prereleases. So each plugin prerelease runs on exactly one Angular prerelease, and has its name: plugin `22.4.0-next.2` needs every `@angular/*` package at `22.4.0-next.2`. With any other version, npm refuses to install and pnpm warns.

```sh
npm install -D @push-based/vite-plugin-ngp@next
```

`next` points at the newest prerelease. When Angular publishes the next prerelease, the plugin follows in a release of its own. Until it does, stay on the Angular prerelease the plugin names. To start a new app on the newest prerelease, run `npm create @push-based/ngp@next`.

## Which minors get fixes

Each Angular minor has its own line of plugin releases, and its own docs. A fix lands on the newest line first. It's then released for the newest released minor, and for an older one when the bug is worth fixing there. Fixes don't wait for the next Angular release. A breaking change to the plugin's options only comes with a new Angular minor, never in a patch.

These docs follow the same lines. The site's root describes the newest released minor. [/next/](https://push-based.github.io/vite-plugin-ngp/next/) describes the newest prerelease. Each older minor keeps its pages at `/v<major>.<minor>/`. The version menu in the header switches between them.

## Where releases are announced

Every release has a [GitHub release](https://github.com/push-based/vite-plugin-ngp/releases) with the commits in it, marked as a prerelease when it is one. The [Changelog](changelog) explains what changed for people using the plugin.
