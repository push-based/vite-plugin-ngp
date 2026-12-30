// Renders every route of the built site to static HTML, for GitHub Pages, and writes the files
// around it: 404.html, sitemap.xml, robots.txt, llms.txt, llms-full.txt, changelog.xml, and each
// page's markdown.
// Run after `vite build`, which with the plugin's `ssr` option writes dist/client (browser) and
// dist/server (server entry).

import {execFileSync} from 'node:child_process';
import {copyFile, cp, mkdir, readdir, readFile, writeFile} from 'node:fs/promises';
import * as path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {renderMarkdown} from './markdown.ts';

const site = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const client = path.join(site, 'dist/client');
const base = process.env.SITE_BASE ?? '/vite-plugin-ngp/';
const siteUrl = (process.env.SITE_ORIGIN ?? 'https://push-based.github.io') + base;
// Only the docs version at the site's root is indexed (versions.json, site/README.md). The others
// get no sitemap or robots.txt: their pages are noindex, and a crawler reads only the root's.
const indexed = base === (process.env.SITE_ROOT ?? base);

// The browser's index.html plus Angular's event dispatch contract, which event replay needs.
const template = await readFile(path.join(site, 'dist/server/index.server.html'), 'utf8');
const entry = await import(pathToFileURL(path.join(site, 'dist/server/main.server.js')).href);
const {default: render, routes} = entry;
const docs = await Promise.all(entry.docs.map(async (d) => ({...d, doc: await d.load()})));

// Geist Mono's Latin Extended file, which the Latin preloads in vite.config.ts leave out. A page
// whose code has a character only it covers, like Angular's ɵ, preloads it too: otherwise the
// browser finds it only once that code is laid out.
const monoExtended = (await readdir(path.join(client, 'assets'))).find((f) => /^geist-mono-latin-ext-wght-normal-[\w-]+\.woff2$/.test(f));
const LATIN_EXTENDED = /[\u0100-\u02BA\u02BD-\u02C5\u02C7-\u02CC\u02CE-\u02D7\u02DD-\u02FF\u1D00-\u1DBF\u1E00-\u1E9F\u1EF2-\u1EFF\u2020\u20A0-\u20AB\u20AD-\u20C0\u2113\u2C60-\u2C7F\uA720-\uA7FF]/;
function preloadMonoExtended(html) {
  const code = [...html.matchAll(/<(?:pre|code)[\s>][\s\S]*?<\/(?:pre|code)>/g)].map((m) => m[0]).join('');
  if (!monoExtended || !LATIN_EXTENDED.test(code.replace(/<[^>]*>/g, ''))) return html;
  const link = `<link rel="preload" href="${base}assets/${monoExtended}" as="font" type="font/woff2" crossorigin="">`;
  return html.replace(/(<link rel="preload"[^>]*geist-mono-latin-wght[^>]*>)/, `$1${link}`);
}

// 1. HTML for every route, and the 404 page GitHub Pages serves for unknown paths.
const pages = [...routes.map((route) => ({route, file: path.join(route, 'index.html')})), {route: '404', file: '404.html'}];
for (const {route, file} of pages) {
  const started = performance.now();
  const html = preloadMonoExtended(await render(`http://localhost${base}${route}`, template));
  const out = path.join(client, file);
  await mkdir(path.dirname(out), {recursive: true});
  await writeFile(out, html);
  console.log(`prerendered ${base}${route} → dist/client/${file} (${Math.round(performance.now() - started)} ms)`);
}

// 2. Each page's markdown next to its HTML (/configuration.md), for "View as markdown" and llms.txt,
// and the figures the markdown embeds, so they resolve from there too.
for (const d of docs) {
  await copyFile(path.join(site, 'content', `${d.path}.md`), path.join(client, `${d.path}.md`));
}
await cp(path.join(site, 'content/charts'), path.join(client, 'charts'), {recursive: true});

// 3. sitemap.xml and robots.txt, for the indexed version only.
const today = new Date().toISOString().slice(0, 10);
// The home page's date is the last commit to its files, not the build's: Google stops trusting
// lastmod when it changes on every deploy without the page changing.
const homeUpdated = lastCommit('src/app/pages/home.ts', 'src/app/pages/home.html', 'content/_home-cli.md', 'content/_home-nx.md', 'content/_home-analog.md');
const urls = [
  {loc: siteUrl, lastmod: homeUpdated || today},
  ...docs.map((d) => ({loc: `${siteUrl}${d.path}/`, lastmod: d.doc.updated || today})),
];
if (indexed) {
  await writeFile(
    path.join(client, 'sitemap.xml'),
    `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n` +
      urls.map((u) => `  <url><loc>${u.loc}</loc><lastmod>${u.lastmod}</lastmod></url>`).join('\n') +
      `\n</urlset>\n`,
  );
  await writeFile(path.join(client, 'robots.txt'), `User-agent: *\nAllow: /\n\nSitemap: ${siteUrl}sitemap.xml\n`);
}

// 4. llms.txt (https://llmstxt.org): an index an AI assistant can read, and llms-full.txt with every
// page in one file. The plugin isn't in any model's training data.
const sections = [...new Set(docs.map((d) => d.section))];
const llms = [
  '# vite-plugin-ngp',
  '',
  "> A Vite plugin that compiles Angular one module at a time with ngp, Angular's Rust-and-TypeScript preprocessor. It's a prototype: ngp isn't on npm, so the package carries its own build of it, made from Angular's source, and it runs on Angular 22.3 only.",
  '',
  // An assistant asked to migrate an app should find the guide before it reads the whole list.
  `To move an existing Angular app to the plugin, read the guide for where it comes from: [Migrating from ng build](${siteUrl}migrating-from-ng-build.md), [Migrating from Analog](${siteUrl}migrating-from-analog.md) or [Migrating inside an Nx workspace](${siteUrl}nx.md).`,
  '',
  'Each link below is the page as markdown.',
  ...sections.flatMap((section) => [
    '',
    `## ${section}`,
    '',
    ...docs.filter((d) => d.section === section).map((d) => `- [${d.doc.title}](${siteUrl}${d.path}.md): ${d.doc.description}`),
  ]),
  '',
].join('\n');
await writeFile(path.join(client, 'llms.txt'), llms);
const full = await Promise.all(docs.map((d) => readFile(path.join(site, 'content', `${d.path}.md`), 'utf8')));
await writeFile(path.join(client, 'llms-full.txt'), full.join('\n\n---\n\n'));
console.log(`wrote ${indexed ? `sitemap.xml (${urls.length} URLs), robots.txt, ` : 'no sitemap.xml or robots.txt (not the indexed version), '}llms.txt, llms-full.txt and ${docs.length} markdown pages`);

// 5. changelog.xml: the Changelog page as an Atom feed, one entry per date section, newest first.
const changelog = await readFile(path.join(site, 'content/changelog.md'), 'utf8');
const sectionIds = (await renderMarkdown(changelog, 'changelog')).headings.filter((h) => h.depth === 2).map((h) => h.id);
const releases = changelog.split(/^## /m).slice(1);
const entries = await Promise.all(
  releases.map(async (release, i) => {
    const [date, ...body] = release.split('\n');
    const {html} = await renderMarkdown(body.join('\n'), 'changelog');
    const content = html
      .replace(/<a class="heading-anchor"[^>]*>#<\/a>/g, '')
      // Links between pages are relative to the site's base; a feed reader needs them whole.
      .replace(/(href|src)="(?![a-z]+:|#)([^"]*)"/g, `$1="${siteUrl}$2"`);
    const updated = new Date(`${date.trim()} UTC`);
    if (Number.isNaN(updated.getTime())) throw new Error(`changelog.md: "## ${date}" isn't a date`);
    return {title: date.trim(), id: `${siteUrl}changelog/#${sectionIds[i]}`, updated: updated.toISOString(), content};
  }),
);
await writeFile(
  path.join(client, 'changelog.xml'),
  [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<feed xmlns="http://www.w3.org/2005/Atom">',
    '  <title>vite-plugin-ngp changelog</title>',
    '  <subtitle>What changed in vite-plugin-ngp, newest first.</subtitle>',
    `  <id>${siteUrl}changelog/</id>`,
    `  <link rel="alternate" type="text/html" href="${siteUrl}changelog/"/>`,
    `  <link rel="self" type="application/atom+xml" href="${siteUrl}changelog.xml"/>`,
    `  <updated>${entries[0].updated}</updated>`,
    '  <author><name>PushBased</name><uri>https://push-based.io/</uri></author>',
    ...entries.map((e) =>
      [
        '  <entry>',
        `    <title>${escapeXml(e.title)}</title>`,
        `    <id>${e.id}</id>`,
        `    <link rel="alternate" type="text/html" href="${e.id}"/>`,
        `    <updated>${e.updated}</updated>`,
        `    <content type="html">${escapeXml(e.content)}</content>`,
        '  </entry>',
      ].join('\n'),
    ),
    '</feed>',
    '',
  ].join('\n'),
);
console.log(`wrote changelog.xml (${entries.length} entries)`);

function escapeXml(text) {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** The date of the last commit that touched any of `files` (relative to site/), or '' outside git. */
function lastCommit(...files) {
  try {
    return execFileSync('git', ['log', '-1', '--format=%cs', '--', ...files], {cwd: site, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore']}).trim();
  } catch {
    return '';
  }
}

// GitHub Pages runs Jekyll unless this file exists, and Jekyll hides files that start with "_".
await writeFile(path.join(client, '.nojekyll'), '');
