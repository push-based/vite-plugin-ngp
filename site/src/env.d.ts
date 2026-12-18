/** The path the site is served from, such as `/vite-plugin-ngp/`. Defined in vite.config.ts. */
declare const SITE_BASE: string;

/** The site's absolute URL, such as `https://push-based.github.io/vite-plugin-ngp/`. */
declare const SITE_URL: string;

/** What the site was built from: this repo's commit, and the Angular release and commit ngp is built at. */
declare const SITE_BUILD: {commit: string; angular: string; ngpCommit: string};

/**
 * Which docs version this build is (site/versions.json). `root` is the path the stable docs and
 * versions.json are served from, `rootUrl` its absolute URL. Only the build at the root is indexed.
 * A local build has an empty id and label, and is the root.
 */
declare const SITE_VERSION: {id: string; label: string; branch: string; root: string; rootUrl: string; indexed: boolean};

declare module '*.md' {
  const doc: import('./app/docs').Doc;
  export default doc;
}
