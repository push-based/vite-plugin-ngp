// What the bench adds to an app's own Karma config, for the test-* metrics. The app's
// karma.bench.cjs calls its own config first, then this:
//
// - CHROME_BIN from the harness's CHROME_PATH (or the first Chrome found where lib/browser.mjs
//   looks), so karma-chrome-launcher starts the same Chrome the rest of the bench uses.
// - With `headless`, a ChromeHeadless launcher with --no-sandbox, which CI's container needs, for
//   an app whose config starts a headed Chrome (DSpace's `browsers: ['Chrome']`). An app that
//   already runs headless keeps its own launcher.
// - A `bench` reporter next to the app's own: it prints one line the harness counts,
//   `bench-karma: <n> passed, <n> failed, <n> skipped`, with an `error` count for a browser that
//   failed to load the bundle or disconnected, and with BENCH_KARMA_JSON set it writes every
//   spec's suite path and result there, which bench-specs.mjs uses to make the spec list. Then
//   it also loads bench-karma-client.js into the page, which names each spec's file and keeps
//   an error thrown between specs from ending the run; a timed run never loads it.
//
// Nothing else changes: frameworks, the app's reporters, client options and timeouts are its own.

const fs = require('node:fs');

const CHROMES = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
];

function BenchReporter() {
  const specs = [];
  const errors = [];
  const stray = [];
  this.onBrowserInfo = (browser, info) => info?.benchStray && stray.push(...info.benchStray);
  this.onBrowserError = (browser, error) => errors.push(String(error?.message ?? error));
  this.onSpecComplete = (browser, r) =>
    specs.push({suite: r.suite, description: r.description, success: r.success, skipped: r.skipped || r.pending, log: (r.log ?? []).slice(0, 1).map((l) => String(l).slice(0, 2000))});
  this.onRunComplete = (browsers, summary) => {
    const passed = specs.filter((s) => s.success && !s.skipped).length;
    const failed = specs.filter((s) => !s.success && !s.skipped).length;
    const skipped = specs.filter((s) => s.skipped).length;
    const error = errors.length + (summary?.error && !errors.length ? 1 : 0) + (summary?.disconnected ? 1 : 0);
    if (process.env.BENCH_KARMA_JSON) fs.writeFileSync(process.env.BENCH_KARMA_JSON, JSON.stringify({passed, failed, skipped, errors, stray, summary, specs}));
    process.stdout.write(`\nbench-karma: ${passed} passed, ${failed + error} failed, ${skipped} skipped${error ? `, ${error} browser errors` : ''}\n`);
  };
}

module.exports = function benchKarma(config, {headless = false} = {}) {
  process.env.CHROME_BIN = process.env.CHROME_PATH ?? process.env.CHROME_BIN ?? CHROMES.find((p) => fs.existsSync(p));
  const extra = {
    plugins: [...(config.plugins ?? []), {'reporter:bench': ['type', BenchReporter]}],
    reporters: [...(config.reporters ?? []), 'bench'],
  };
  // A framework, not `files`: the CLI's esbuild builder sets `files` itself, over the config's.
  // First in the page, so it sees Jasmine define describe() and wraps it before any spec runs.
  if (process.env.BENCH_KARMA_JSON) {
    const client = require('node:path').join(__dirname, 'bench-karma-client.js');
    const addClient = (files) => files.unshift({pattern: client, included: true, served: true, watched: false, nocache: false});
    addClient.$inject = ['config.files'];
    extra.plugins.push({'framework:bench-client': ['factory', addClient]});
    extra.frameworks = [...(config.frameworks ?? []), 'bench-client'];
  }
  if (headless) {
    extra.browsers = ['BenchChromeHeadless'];
    extra.customLaunchers = {BenchChromeHeadless: {base: 'ChromeHeadless', flags: ['--no-sandbox']}};
  }
  config.set(extra);
};
