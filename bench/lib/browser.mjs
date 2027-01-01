// Headless Chrome: open an app, wait until it really rendered, read its first contentful paint,
// and watch for the markers that edits write.

import {existsSync} from 'node:fs';
import {setTimeout as sleep} from 'node:timers/promises';
import puppeteer from 'puppeteer-core';

export function chromePath() {
  const chrome =
    process.env['CHROME_PATH'] ??
    [
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/usr/bin/google-chrome',
      '/usr/bin/google-chrome-stable',
      '/usr/bin/chromium',
    ].find((p) => existsSync(p));
  if (!chrome) throw new Error('No Chrome found; set CHROME_PATH');
  return chrome;
}

export function launch() {
  return puppeteer.launch({executablePath: chromePath(), headless: true, args: ['--no-sandbox']});
}

/**
 * Reports every `bench-mark-<n>` that appears in the page, once per document, with the epoch
 * time it appeared and the document's time origin (which changes when the page reloads).
 * Installed before any page script runs, so it survives reloads.
 */
const MARKER_OBSERVER = `(() => {
  const seen = new Set();
  const check = (text) => {
    if (!text || !text.includes('bench-mark-')) return;
    for (const m of text.matchAll(/bench-mark-(\\d+)/g)) {
      const n = Number(m[1]);
      if (seen.has(n)) continue;
      seen.add(n);
      window.__benchMarker(n, Date.now(), performance.timeOrigin);
    }
  };
  new MutationObserver((records) => {
    for (const r of records) {
      if (r.type === 'characterData') check(r.target.data);
      for (const node of r.addedNodes) check(node.textContent);
    }
  }).observe(document, {subtree: true, childList: true, characterData: true});
})();`;

/**
 * Opens `url` in a fresh browser context (no HTTP cache, no storage) and waits until `gate`
 * holds. Returns the page, the epoch times of first contentful paint and of the gate passing,
 * and every error the page logged.
 */
export async function openApp(browser, url, gate, {timeoutMs = 600_000, markers = null, settleMs = 0, ignoreHttp = []} = {}) {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  const errors = [];
  let documents = 0;
  // Failed requests that aren't the app's fault:
  // - the generated apps ship no favicon and Chrome asks for one anyway;
  // - Vite answers 504 "Outdated Optimize Dep" for a pre-bundled dependency it has just replaced,
  //   then reloads the page; the harness times the document that stays (settleMs);
  // - what the app's pin lists in ignoreHttp: Ghostfolio's API answers 401 to a visitor's
  //   /api/v1/user, as the real one does.
  const expected = (url, status) => {
    const p = new URL(url).pathname;
    if (p === '/favicon.ico') return true;
    if (status === 504 && /\/node_modules\/\.vite[^/]*\/deps\//.test(p)) return true;
    return ignoreHttp.some((i) => p === i || p.startsWith(i.endsWith('/') ? i : i + '/'));
  };
  page.on('console', (msg) => {
    if (msg.type() !== 'error') return;
    const m = msg.text().match(/^Failed to load resource: the server responded with a status of (\d+)/);
    if (m && expected(msg.location()?.url ?? 'http://x/', Number(m[1]))) return;
    errors.push(`console: ${msg.text()} (${msg.location()?.url ?? ''})`);
  });
  page.on('pageerror', (err) => errors.push(`exception: ${err.message}`));
  page.on('domcontentloaded', () => documents++);
  // THROWAWAY: no animation on the loading screen, which a runner without a GPU draws on the CPU.
  await page.evaluateOnNewDocument(() => {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync('*, *::before, *::after { animation: none !important; transition: none !important; }');
    document.adoptedStyleSheets = [sheet];
  });
  // THROWAWAY: what each page load asked for and when.
  const loads = [];
  page.on('request', (req) => {
    if (req.resourceType() === 'document' && req.frame() === page.mainFrame()) loads.push({at: Date.now(), asked: 0, got: 0, css: null, module: null, last: 0});
    else if (loads.length) loads.at(-1).asked++;
    req.__load = loads.at(-1);
  });
  page.on('response', (res) => {
    const load = res.request().__load;
    if (!load) return;
    load.got++;
    load.last = Date.now();
    if (res.request().resourceType() === 'stylesheet') load.css ??= Date.now();
    if (load.got > 20) load.module ??= Date.now();
  });
  const timeline = (t0) => loads.map((l) => `[page at ${l.at - t0}: css ${l.css && l.css - t0}, 20th ${l.module && l.module - t0}, last ${l.last - t0}, ${l.got}/${l.asked}]`).join(' ');
  page.on('response', (res) => {
    if (res.status() >= 400 && !expected(res.url(), res.status())) errors.push(`HTTP ${res.status()}: ${res.url()}`);
  });
  if (markers) {
    await page.exposeFunction('__benchMarker', (n, at, origin) => markers(n, at, origin));
    await page.evaluateOnNewDocument(MARKER_OBSERVER);
  }
  page.setDefaultTimeout(timeoutMs);
  await page.goto(url, {waitUntil: 'domcontentloaded', timeout: timeoutMs});
  await waitForGate(page, gate, timeoutMs);
  let renderedAt = Date.now();
  let paint = await firstContentfulPaint(page);
  // Vite's dependency optimizer can reload the page after it rendered, when it finds a
  // dependency its first scan missed. What counts is the document that stays: wait until no new
  // document loads for settleMs, and time that one.
  const firstPaint = paint.fcpAt;
  for (let seen = documents; settleMs > 0; seen = documents) {
    await sleep(settleMs);
    if (documents === seen) break;
    await waitForGate(page, gate, timeoutMs);
    renderedAt = Date.now();
    paint = await firstContentfulPaint(page);
  }
  return {page, context, errors, renderedAt, firstPaint, ...paint, documents: () => documents, timeline};
}

/** Epoch time of the current document's first contentful paint. */
export async function firstContentfulPaint(page) {
  for (let i = 0; i < 100; i++) {
    const t = await page.evaluate(() => {
      const fcp = performance.getEntriesByName('first-contentful-paint')[0];
      return fcp ? {fcpAt: performance.timeOrigin + fcp.startTime, timeOrigin: performance.timeOrigin} : null;
    });
    if (t) return t;
    await sleep(50);
  }
  throw new Error('no first-contentful-paint entry');
}

/**
 * Waits until a gate holds. A gate is the source of an arrow function, and Puppeteer evaluates a
 * string as an expression: passed as is, the expression is the function itself, which is truthy,
 * so the wait would resolve at once without checking anything. Calling it is what checks it.
 */
export function waitForGate(page, gate, timeoutMs) {
  return page.waitForFunction(`(${gate})()`, {polling: 'mutation', timeout: timeoutMs});
}

export async function gateHolds(page, gate) {
  return page.evaluate(`(${gate})()`);
}
