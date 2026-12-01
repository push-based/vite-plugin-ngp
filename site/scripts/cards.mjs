// Renders a social card for every page, the image a link preview shows in Slack, X, LinkedIn or
// Discord, into dist/client/og/<path>.png (og/index.png for the home page and the 404 page), and the
// PNG icon iOS asks for, dist/client/apple-touch-icon.png. Run after prerender.mjs.
//
// Satori lays the card out and turns its text into paths, with Geist, the site's font; resvg draws
// that SVG as a PNG. Scrapers don't read SVG, so the cards have to be PNG. Colours come from
// src/styles/tokens.css.

import {mkdir, readFile, writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import * as path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {Resvg} from '@resvg/resvg-js';
import satori from 'satori';

const site = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const client = path.join(site, 'dist/client');
const require = createRequire(import.meta.url);

const WIDTH = 1200;
const HEIGHT = 630;

const entry = await import(pathToFileURL(path.join(site, 'dist/server/main.server.js')).href);
const docs = await Promise.all(entry.docs.map(async (d) => ({...d, doc: await d.load()})));
// The address at the card's foot: push-based.github.io/vite-plugin-ngp.
const host = new URL(process.env.SITE_ORIGIN ?? 'https://push-based.github.io').host + (process.env.SITE_BASE ?? '/vite-plugin-ngp/').replace(/\/$/, '');

const token = await tokens();
const font = (weight) => readFile(require.resolve(`@fontsource/geist-sans/files/geist-sans-latin-${weight}-normal.woff`));
const fonts = [
  {name: 'Geist', data: await font(400), weight: 400, style: 'normal'},
  {name: 'Geist', data: await font(600), weight: 600, style: 'normal'},
];
const logo = await dataUri(path.join(site, 'public/logo.svg'));
const pushbased = await dataUri(path.join(site, 'public/pushbased-logo.svg'));

const started = performance.now();
const cards = [
  {file: 'index', eyebrow: null, title: entry.home.title, description: entry.home.description},
  ...docs.map((d) => ({file: d.path, eyebrow: d.section, title: d.doc.title, description: d.doc.description})),
];
await mkdir(path.join(client, 'og'), {recursive: true});
for (const card of cards) {
  await writeFile(path.join(client, 'og', `${card.file}.png`), await render(card));
}
await writeFile(path.join(client, 'apple-touch-icon.png'), await touchIcon());
console.log(`drew ${cards.length} social cards → dist/client/og and apple-touch-icon.png (${Math.round(performance.now() - started)} ms)`);

/** One card: the plugin's logo and name, the page's section, title and description, the address. */
async function render({eyebrow, title, description}) {
  const svg = await satori(
    el('div', {display: 'flex', flexDirection: 'column', width: '100%', height: '100%', background: token('color-surface'), fontFamily: 'Geist'}, [
      el('div', {display: 'flex', height: 12, background: token('color-brand')}),
      el('div', {display: 'flex', flexDirection: 'column', flexGrow: 1, padding: '56px 72px 48px'}, [
        el('div', {display: 'flex', alignItems: 'center', gap: 20}, [
          img(logo, 64, 64),
          el('div', {fontSize: 34, fontWeight: 600, color: token('color-text-heading')}, 'vite-plugin-ngp'),
        ]),
        el('div', {display: 'flex', flexDirection: 'column', flexGrow: 1, justifyContent: 'center'}, [
          eyebrow ? el('div', {fontSize: 28, fontWeight: 600, color: token('color-brand'), marginBottom: 12}, eyebrow) : null,
          el('div', {fontSize: title.length > 32 ? 64 : 76, fontWeight: 600, lineHeight: 1.1, color: token('color-text-heading'), lineClamp: 2, textWrap: 'balance'}, title),
          el('div', {fontSize: 28, lineHeight: 1.4, color: token('color-text-muted'), marginTop: 20, lineClamp: 3}, description),
        ]),
        el('div', {display: 'flex', alignItems: 'center', justifyContent: 'space-between'}, [
          el('div', {fontSize: 26, color: token('color-text-muted')}, host),
          img(pushbased, 107, 40),
        ]),
      ]),
    ]),
    {width: WIDTH, height: HEIGHT, fonts},
  );
  return new Resvg(svg, {fitTo: {mode: 'width', value: WIDTH}}).render().asPng();
}

/** The logo on the site's background, 180 px square: iOS fills a transparent icon with black. */
async function touchIcon() {
  const svg = await satori(
    el('div', {display: 'flex', alignItems: 'center', justifyContent: 'center', width: '100%', height: '100%', background: token('color-surface')}, [img(logo, 144, 144)]),
    {width: 180, height: 180, fonts},
  );
  return new Resvg(svg).render().asPng();
}

function el(type, style, children) {
  return {type, props: {style, children: Array.isArray(children) ? children.filter(Boolean) : children}};
}

function img(src, width, height) {
  return {type: 'img', props: {src, width, height}};
}

async function dataUri(file) {
  return `data:image/svg+xml;base64,${(await readFile(file)).toString('base64')}`;
}

/** The custom properties in tokens.css's first :root block, with var() references resolved. */
async function tokens() {
  const css = await readFile(path.join(site, 'src/styles/tokens.css'), 'utf8');
  const root = /:root\s*\{([^}]*)\}/.exec(css)[1];
  const values = new Map([...root.matchAll(/--([\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]));
  const resolve = (name) => {
    const value = values.get(name);
    if (value === undefined) throw new Error(`tokens.css has no --${name}`);
    const ref = /^var\(--([\w-]+)\)$/.exec(value);
    return ref ? resolve(ref[1]) : value;
  };
  return resolve;
}
