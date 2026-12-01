// Tells search engines that take part in IndexNow (Bing, Yandex, Seznam, Naver and others, not
// Google) which pages a deploy changed, so they crawl them in minutes rather than whenever they
// next come by. The pages workflow runs it in two steps:
//
//   node site/scripts/indexnow.mjs list <sitemap.xml> <YYYY-MM-DD>
//     After the build: prints `urls=<JSON>` for $GITHUB_OUTPUT, the sitemap's URLs whose lastmod
//     is the given date, the deployed commit's. A page's lastmod is the last commit to its file.
//   URLS='<JSON>' node site/scripts/indexnow.mjs submit
//     After the deploy: sends them.
//
// The key is public by design: it's the name and content of the .txt file in site/public that
// IndexNow fetches to check the site is ours. URLs under the folder that holds it may be submitted.

import {readdir, readFile} from 'node:fs/promises';
import * as path from 'node:path';
import {fileURLToPath} from 'node:url';

const site = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const siteUrl = (process.env.SITE_ORIGIN ?? 'https://push-based.github.io') + (process.env.SITE_BASE ?? '/vite-plugin-ngp/');
const [command, ...args] = process.argv.slice(2);

if (command === 'list') {
  const [sitemap, date] = args;
  const xml = await readFile(sitemap, 'utf8');
  const urls = [...xml.matchAll(/<loc>([^<]+)<\/loc><lastmod>([^<]+)<\/lastmod>/g)].filter((m) => m[2] === date).map((m) => m[1]);
  console.log(`urls=${JSON.stringify(urls)}`);
} else if (command === 'submit') {
  const urls = JSON.parse(process.env.URLS || '[]');
  if (urls.length === 0) {
    console.log('indexnow: no page changed, nothing to send');
    process.exit(0);
  }
  const keyFile = (await readdir(path.join(site, 'public'))).find((f) => /^[0-9a-f]{32}\.txt$/.test(f));
  if (!keyFile) throw new Error('indexnow: no <32 hex digits>.txt key file in site/public');
  const key = keyFile.slice(0, -'.txt'.length);
  const response = await fetch('https://api.indexnow.org/indexnow', {
    method: 'POST',
    headers: {'content-type': 'application/json; charset=utf-8'},
    body: JSON.stringify({host: new URL(siteUrl).host, key, keyLocation: `${siteUrl}${keyFile}`, urlList: urls}),
  });
  // 200: received. 202: received, the key is still being checked.
  if (response.status !== 200 && response.status !== 202) {
    console.error(`indexnow: ${response.status} ${response.statusText}: ${await response.text()}`);
    process.exit(1);
  }
  console.log(`indexnow: sent ${urls.length} URLs (${response.status})\n  ${urls.join('\n  ')}`);
} else {
  console.error('usage: indexnow.mjs list <sitemap.xml> <YYYY-MM-DD> | submit (with URLS set)');
  process.exit(2);
}
