import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {defineConfig} from 'vite';
import {ngp} from '@push-based/vite-plugin-ngp';
import {markdown} from './scripts/markdown';

// GitHub Pages serves the site from /vite-plugin-ngp/. SITE_BASE overrides it, for example '/'.
const base = process.env.SITE_BASE ?? '/vite-plugin-ngp/';
const origin = process.env.SITE_ORIGIN ?? 'https://push-based.github.io';
// Absolute URLs, for canonical links, social cards and the sitemap.
const siteUrl = origin + base;

// Which docs version this build is. The pages workflow builds one per entry in versions.json and
// sets these; unset, the build is the stable docs at the root, as a local build always is.
// site/README.md explains the versions.
const root = process.env.SITE_ROOT ?? base;
const version = {
  id: process.env.SITE_VERSION ?? '',
  label: process.env.SITE_VERSION_LABEL ?? '',
  branch: process.env.SITE_BRANCH ?? 'main',
  root,
  rootUrl: origin + root,
  // Only the root version is indexed. The others point their canonical links at it.
  indexed: base === root,
};

// What the footer says the site was built from.
const pins = readFileSync(resolve(import.meta.dirname, '../toolchain/versions.env'), 'utf8');
const pin = (name: string) => new RegExp(`^${name}=(\\S+)`, 'm').exec(pins)?.[1] ?? '';
const build = {
  // The checkout's own commit: in the pages workflow, GITHUB_SHA is main's even for another branch.
  commit: (gitHead() || process.env.GITHUB_SHA || '').slice(0, 7),
  angular: pin('ANGULAR_NPM_VERSION'),
  ngpCommit: pin('ANGULAR_SHA'),
};

function gitHead(): string {
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], {encoding: 'utf8'}).trim();
  } catch {
    return '';
  }
}

export default defineConfig({
  base,
  define: {
    SITE_BASE: JSON.stringify(base),
    SITE_URL: JSON.stringify(siteUrl),
    SITE_BUILD: JSON.stringify(build),
    SITE_VERSION: JSON.stringify(version),
  },
  plugins: [
    markdown(),
    {name: 'site:base-href', transformIndexHtml: (html) => html.replace('%SITE_BASE%', base)},
    // Preload the Latin files of Geist and Geist Mono (src/styles/fonts.css): every page's first
    // paint uses Geist, and most have code in Geist Mono. Without it the browser finds them only
    // after the CSS, and the code blocks reflow when the font swaps in.
    {
      name: 'site:preload-fonts',
      transformIndexHtml: {
        order: 'post',
        handler: (_html, {bundle}) =>
          Object.keys(bundle ?? {})
            .filter((file) => /\/geist(-mono)?-latin-wght-normal-[\w-]+\.woff2$/.test(file))
            .map((file) => ({tag: 'link', attrs: {rel: 'preload', href: base + file, as: 'font', type: 'font/woff2', crossorigin: ''}, injectTo: 'head' as const})),
      },
    },
    // Search Console's and Bing Webmaster Tools' proof that we own the site, from the repo's
    // GOOGLE_SITE_VERIFICATION and BING_SITE_VERIFICATION variables. site/README.md says why.
    {
      name: 'site:verification',
      transformIndexHtml: () =>
        Object.entries({'google-site-verification': process.env.GOOGLE_SITE_VERIFICATION, 'msvalidate.01': process.env.BING_SITE_VERIFICATION})
          .filter(([, content]) => content)
          .map(([name, content]) => ({tag: 'meta', attrs: {name, content}, injectTo: 'head' as const})),
    },
    ngp({
      // ngp isn't on npm: `pnpm toolchain` in the repo root builds it into toolchain/out.
      toolchain: process.env.NGP_TOOLCHAIN ?? resolve(import.meta.dirname, '../toolchain/out'),
      // Renders pages on the server in dev. `vite build` builds dist/client and dist/server, and
      // scripts/prerender.mjs renders every route from dist/server into static HTML.
      ssr: true,
    }),
  ],
});
