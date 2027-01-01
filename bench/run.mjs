// Measures vite-plugin-ngp against the Angular CLI, Analog and @oxc-angular/vite on the same apps,
// and against a real app's own CLI (the Angular CLI or Nx) on that app.
//
//   dev-cold   process start to first contentful paint, every cache deleted first
//   dev-warm   the same with the tool's caches from the previous start: a restart
//   edit       write a file, time until the new content is in the DOM; a template edit and a .ts edit
//   build      production build, caches deleted first, then a boot check and the bundle's size
//   typecheck  (ngp and the CLI, which type-check in dev) plant a template type error, time until
//              the dev server reports it; remove it, time until it reports the app clean
//   test-cold  (real apps) the app's specs under its own runner and under Vitest with the plugin,
//              process start to exit, every cache deleted first; the same spec files on both sides
//   test-warm  the same, keeping the caches the previous run wrote
//
// Every start, edit series and build also records memory: the peak resident set of the tool's
// whole process tree while it ran, sampled every 100 ms (lib/memory.mjs), and for a dev server
// what it held once the page had rendered and settled.
//
// Every sample passes its gate or isn't counted: the app rendered (every feature link and the
// first route's heading, or a real app's shell and first page), the page logged no errors, an
// edit's marker reached the DOM, a build exited 0 and its output boots.
// The app's sources are hashed before and after.
//
// Usage: node run.mjs [--apps standalone-100-s1,...,super-productivity,ghostfolio]
//          [--tools ngp,cli,nx,analog,oxc]
//          [--metrics dev-cold,dev-warm,edit,build,typecheck,test-cold,test-warm]
//          [--runs 5] [--warmup 1] [--edits 10] [--edit-warmup 2] [--max-load 4]
//          [--out results/<name>.json]

import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import * as fs from 'node:fs';
import {createRequire} from 'node:module';
import * as os from 'node:os';
import * as path from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {parseArgs} from 'node:util';
import {BENCH, hashSources, loadApp} from './lib/apps.mjs';
import {gateHolds, launch, openApp, waitForGate} from './lib/browser.mjs';
import {environment, waitForQuiet} from './lib/env.mjs';
import {sampleMemory} from './lib/memory.mjs';
import {NODE_OPTIONS, run, start, stop, waitForHttp} from './lib/proc.mjs';
import {serveStatic} from './lib/serve.mjs';
import {bundleSizes} from './lib/sizes.mjs';
import {summarize} from './lib/stats.mjs';
import {resolveTool} from './lib/tools.mjs';

const {values: args} = parseArgs({
  options: {
    apps: {type: 'string', default: 'standalone-100-s1,standalone-1000-s1,standalone-5000-s1'},
    tools: {type: 'string', default: 'ngp,cli,analog,oxc'},
    metrics: {type: 'string', default: 'dev-cold,dev-warm,edit,build'},
    runs: {type: 'string', default: '5'},
    warmup: {type: 'string', default: '1'},
    edits: {type: 'string', default: '10'},
    'edit-warmup': {type: 'string', default: '2'},
    'max-load': {type: 'string'},
    port: {type: 'string', default: '4310'},
    out: {type: 'string'},
  },
});

const RUNS = Number(args.runs);
const WARMUP = Number(args.warmup);
const EDITS = Number(args.edits);
const EDIT_WARMUP = Number(args['edit-warmup']);
const MAX_LOAD = args['max-load'] ? Number(args['max-load']) : null;
const PORT = Number(args.port);
const devUrl = (app, tool) => `http://127.0.0.1:${PORT}${app.paths[tool.id]?.dev ?? '/'}`;
const metrics = args.metrics.split(',');
const tools = args.tools.split(',').map((t) => {
  const tool = resolveTool(t);
  if (!tool) throw new Error(`unknown tool ${t}`);
  return tool;
});
const apps = args.apps.split(',').map(loadApp);

if (tools.some((t) => t.id === 'ngp') && !process.env['NGP_TOOLCHAIN']) {
  throw new Error('Set NGP_TOOLCHAIN to an ngp build (toolchain/out)');
}

const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const outFile = path.resolve(args.out ?? path.join(BENCH, 'results', `${stamp}.json`));
fs.mkdirSync(path.dirname(outFile), {recursive: true});

const browser = await launch();
const result = {
  environment: environment(await browser.version()),
  settings: {runs: RUNS, warmup: WARMUP, edits: EDITS, editWarmup: EDIT_WARMUP, maxLoad: MAX_LOAD, nodeOptions: NODE_OPTIONS},
  // What ran: for a real app, the commit, the patch and the files the bench added.
  apps: apps.map((a) =>
    a.kind === 'real'
      ? {id: a.id, label: a.label, kind: a.kind, components: a.components, repo: a.pin.repo, sha: a.pin.sha, angularVersion: a.pin.angularVersion, angularCliVersion: a.pin.angularCliVersion, nxVersion: a.pin.nxVersion, cli: a.ownTool.label, patch: fs.existsSync(path.join(BENCH, 'real', `${a.id}.patch`)) ? `real/${a.id}.patch` : null, added: a.pin.added, install: a.pin.install}
      : {id: a.id, label: a.label, kind: a.kind, components: a.components},
  ),
  results: [],
};
const save = () => fs.writeFileSync(outFile, JSON.stringify(result, null, 2) + '\n');
save();
console.log(`writing ${path.relative(process.cwd(), outFile)}`);

// Edits write into the app; put files back however the run ends.
const pendingRestores = new Map();
const restoreAll = () => {
  for (const [file, content] of pendingRestores) fs.writeFileSync(file, content);
  pendingRestores.clear();
};
process.on('SIGINT', () => {
  restoreAll();
  process.exit(130);
});

const rmCaches = (tool, app) => {
  for (const dir of tool.caches(app)) fs.rmSync(dir, {recursive: true, force: true});
};

function record(app, tool, metric, data) {
  const entry = {app: app.id, label: app.label, kind: app.kind, components: app.components, tool: tool.id, toolLabel: tool.id === 'cli' || tool.id === 'nx' ? (app.ownTool?.label ?? tool.label) : tool.label, metric, ...data};
  result.results.push(entry);
  save();
  return entry;
}

const fmt = (ms) => (ms >= 1000 ? `${(ms / 1000).toFixed(2)} s` : `${Math.round(ms)} ms`);
const mb = (bytes) => `${Math.round(bytes / 2 ** 20)} MB`;

/** The paths a real app's stub API answers, for the static server that serves a build. */
const stubProxy = (app) => (app.stub ? app.stub.proxy.map((p) => ({path: p, target: `http://127.0.0.1:${app.stub.port}`})) : []);

// ---------------------------------------------------------------------------------------------

/** Waits until the server's process has done next to nothing for 4 s, which is after its first type-check. */
async function untilIdle(root, t0) {
  const stat = (pid) => {
    try {
      const f = fs.readFileSync(`/proc/${pid}/stat`, 'utf8').replace(/^.*\) /, '').split(' ');
      return {ppid: +f[1], own: (+f[11] + +f[12]) * 10, children: (+f[13] + +f[14]) * 10, rss: +f[21] * 4096};
    } catch {
      return null;
    }
  };
  const tree = () => {
    const all = new Map(fs.readdirSync('/proc').filter((d) => /^\d+$/.test(d)).map((pid) => [+pid, stat(pid)]).filter(([, s]) => s));
    const inside = (pid) => pid === root || (all.has(pid) && all.get(pid).ppid > 1 && inside(all.get(pid).ppid));
    return [...all].filter(([pid]) => inside(pid));
  };
  let last = {cpu: -1, at: Date.now()};
  const limit = Date.now() + 90_000;
  for (;;) {
    const now = tree();
    const cpu = now.reduce((sum, [, s]) => sum + s.own, 0);
    if (Math.abs(cpu - last.cpu) > 60) last = {cpu, at: Date.now()};
    if (Date.now() - last.at > 4000 || Date.now() > limit) {
      const server = now.map(([, s]) => s).sort((a, b) => b.rss - a.rss)[0];
      return {at: last.at - t0, cpu: server.own, children: server.children, rss: server.rss};
    }
    await sleep(250);
  }
}

/** One dev-server start: process spawn to first contentful paint of the rendered app. */
async function devStart(app, tool) {
  const load = await waitForQuiet(MAX_LOAD);
  const url = devUrl(app, tool);
  const t0 = Date.now();
  const command = tool.dev(app, PORT);
  const proc = start({...command, env: {...command.env, DEBUG_COLORS: '0'}}, app.dir);
  const memory = sampleMemory(proc.child.pid);
  try {
    const answeredAt = await waitForHttp(url, proc, 600_000, app.rootTag);
    const opened = await openApp(browser, url, app.gate, {settleMs: 2000, ignoreHttp: app.ignoreHttp});
    const errors = [...opened.errors];
    if (!(await gateHolds(opened.page, app.gate).catch(() => false))) errors.push('gate no longer holds once settled');
    // The page has rendered and settled: what the dev server holds now is what it holds while
    // you work, before any edit.
    const settled = await memory.sample();
    const checked = await untilIdle(proc.child.pid, t0);
    // What the next start reads is written once the server has been quiet.
    await sleep(15_000);
    const {peak} = memory.stop();
    const sample = {
      fcp: opened.fcpAt - t0,
      // Differs from fcp only when the optimizer reloaded the page after its first paint.
      firstPaint: opened.firstPaint - t0,
      rendered: opened.renderedAt - t0,
      answered: answeredAt - t0,
      documents: opened.documents(),
      timeline: opened.timeline(t0),
      deps: proc.stamped.filter(({text}) => /vite:deps.*(crawl|scan|Scan|optimiz|new dep|bundled)|reloading|CRAWL/.test(text) && !/├|│|└|creating|renaming|removing/.test(text)).map(({at, text}) => `${at - t0} ${text.replace(/^.*vite:deps/, '').trim().slice(0, 230)}`),
      reloads: proc.output().split('\n').filter((l) => /reloading|dependencies optimized/.test(l)).map((l) => l.trim().slice(0, 60)),
      memory: {peak: peak.rss, peakProcesses: peak.processes, settled: settled.rss, settledProcesses: settled.processes},
      load,
      checked,
    };
    await opened.context.close();
    return {sample, errors};
  } catch (e) {
    return {sample: null, errors: [`${e.message}\n${proc.output().slice(-3000)}`]};
  } finally {
    memory.stop();
    await stop(proc);
  }
}

async function devSeries(app, active, metric) {
  const ours = active.find((tool) => tool.id === 'ngp');
  if (ours) await abDevSeries(app, ours, metric);
  active = [];
  const samples = new Map(active.map((t) => [t.id, []]));
  const failed = new Map();
  if (metric === 'dev-warm') {
    // A restart reuses the caches the previous start wrote, so make sure there is one.
    for (const tool of active) {
      const {errors} = await devStart(app, tool);
      if (errors.length) failed.set(tool.id, errors);
    }
  }
  for (let round = 0; round < WARMUP + RUNS; round++) {
    for (const tool of active) {
      if (failed.has(tool.id)) continue;
      if (metric === 'dev-cold') rmCaches(tool, app);
      const {sample, errors} = await devStart(app, tool);
      if (errors.length) {
        failed.set(tool.id, errors);
        console.log(`  ${tool.id} ${metric}: FAILED\n    ${errors.join('\n    ').slice(0, 2000)}`);
        continue;
      }
      const warm = round < WARMUP;
      if (!warm) samples.get(tool.id).push(sample);
      console.log(`  ${tool.id} ${metric} ${warm ? 'warm-up' : `#${round - WARMUP + 1}`}: FCP ${fmt(sample.fcp)} (answered ${fmt(sample.answered)}, ${sample.documents} document(s), memory ${mb(sample.memory.peak)} peak / ${mb(sample.memory.settled)} settled over ${sample.memory.settledProcesses} processes, load ${sample.load[0]})`);
    }
  }
  for (const tool of active) {
    const s = samples.get(tool.id);
    record(app, tool, metric, {
      ok: !failed.has(tool.id),
      errors: failed.get(tool.id) ?? [],
      samples: s,
      fcp: summarize(s.map((x) => x.fcp)),
      rendered: summarize(s.map((x) => x.rendered)),
      answered: summarize(s.map((x) => x.answered)),
      memoryPeak: summarize(s.map((x) => x.memory.peak)),
      memorySettled: summarize(s.map((x) => x.memory.settled)),
    });
  }
}

// ---------------------------------------------------------------------------------------------

/** Edits in one dev-server session: a template edit, then a .ts edit, each repeated. */
async function editSeries(app, tool) {
  const seen = new Map();
  const waiters = new Map();
  const onMarker = (n, at, origin) => {
    if (!seen.has(n)) seen.set(n, {at, origin});
    waiters.get(n)?.();
  };
  const waitMarker = (n, timeoutMs) =>
    seen.has(n)
      ? Promise.resolve()
      : Promise.race([
          new Promise((resolve) => waiters.set(n, resolve)),
          sleep(timeoutMs, null, {ref: false}).then(() => {
            throw new Error(`bench-mark-${n} never reached the DOM in ${timeoutMs} ms`);
          }),
        ]);

  const url = devUrl(app, tool);
  const proc = start(tool.dev(app, PORT), app.dir);
  const memory = sampleMemory(proc.child.pid);
  const out = {template: [], ts: []};
  const errors = [];
  let opened;
  let memoryAfter = null;
  try {
    await waitForHttp(url, proc, 600_000, app.rootTag);
    opened = await openApp(browser, url, app.gate, {markers: onMarker, ignoreHttp: app.ignoreHttp});
    await sleep(1000);
    const page = opened.page;
    // A page that's stuck answers nothing, and Puppeteer waits 3 minutes for each call. So a try
    // gets 10 seconds and all of them together a minute, or one stuck page holds the whole job.
    const timeOrigin = async () => {
      const read = async () => ((await gateHolds(page, app.gate)) ? page.evaluate(() => performance.timeOrigin) : null);
      const deadline = Date.now() + 60_000;
      while (Date.now() < deadline) {
        try {
          const origin = await Promise.race([read(), sleep(10_000, null, {ref: false})]);
          if (origin) return origin;
        } catch {}
        await sleep(25);
      }
      throw new Error('page never settled after the edit');
    };
    let n = 0;
    // A real app may have no .ts edit target (its pin says why); then only templates are edited.
    for (const kind of app.ts ? ['template', 'ts'] : ['template']) {
      const file = path.join(app.dir, kind === 'template' ? app.template : app.ts.file);
      const original = fs.readFileSync(file, 'utf8');
      pendingRestores.set(file, original);
      const edited = (m) => {
        if (kind === 'template') return `${original}\n<p>bench-mark-${m}</p>\n`;
        const {find} = app.ts;
        // Before the string's closing quote: a plain string's, or a $localize template's backtick.
        const q = Math.max(find.lastIndexOf("'"), find.lastIndexOf('`'));
        if (!original.includes(find)) throw new Error(`${app.ts.file} no longer contains ${find}`);
        return original.replace(find, () => `${find.slice(0, q)} bench-mark-${m}${find.slice(q)}`);
      };
      for (let i = 0; i < EDIT_WARMUP + EDITS; i++) {
        const m = ++n;
        const before = await timeOrigin();
        const load = os.loadavg().map((l) => Math.round(l * 100) / 100);
        const t0 = Date.now();
        fs.writeFileSync(file, edited(m));
        await waitMarker(m, 120_000);
        const {at, origin} = seen.get(m);
        const sample = {ms: at - t0, mode: origin === before ? 'in-place' : 'reload', load};
        // The update has to stick: no late reload that loses it, and the app still renders.
        await sleep(800);
        await timeOrigin();
        const still = await page.evaluate((mm) => document.body.textContent.includes(`bench-mark-${mm}`), m);
        if (!still) throw new Error(`bench-mark-${m} disappeared after the update`);
        if (i >= EDIT_WARMUP) out[kind].push(sample);
        console.log(`  ${tool.id} edit ${kind} ${i < EDIT_WARMUP ? 'warm-up' : `#${i - EDIT_WARMUP + 1}`}: ${fmt(sample.ms)} (${sample.mode})`);
      }
      fs.writeFileSync(file, original);
      pendingRestores.delete(file);
      await sleep(1500);
      await timeOrigin();
    }
    // What the dev server holds after a session of edits, against what it held after the start.
    memoryAfter = await memory.sample();
    errors.push(...opened.errors);
  } catch (e) {
    errors.push(`${e.message}\n${proc.output().slice(-3000)}`);
  } finally {
    restoreAll();
    const {peak} = memory.stop();
    memoryAfter = memoryAfter ? {peak: peak.rss, afterEdits: memoryAfter.rss, processes: memoryAfter.processes} : null;
    await opened?.context.close().catch(() => {});
    await stop(proc);
  }
  if (memoryAfter) console.log(`  ${tool.id} memory after ${2 * (EDIT_WARMUP + EDITS)} edits: ${mb(memoryAfter.afterEdits)} (peak ${mb(memoryAfter.peak)})`);
  // vite-plugin-ngp logs each background type-check with its duration; keep them.
  const typeChecks = [...proc.output().matchAll(/type-check: [^(\n]*\((\d+) ms\)/g)].map((m) => Number(m[1]));
  if (typeChecks.length) console.log(`  ${tool.id} type-checks during the session: ${typeChecks.join(', ')} ms`);
  if (errors.length) console.log(`  ${tool.id} edit: FAILED\n    ${errors.join('\n    ').slice(0, 2000)}`);
  if (!app.ts) record(app, tool, 'edit-ts', {ok: false, unsupported: app.pin?.tsNotes ?? 'has no .ts edit target', memory: memoryAfter});
  for (const kind of app.ts ? ['template', 'ts'] : ['template']) {
    const s = out[kind];
    const modes = [...new Set(s.map((x) => x.mode))];
    record(app, tool, `edit-${kind}`, {
      ok: errors.length === 0,
      errors,
      samples: s,
      latency: summarize(s.map((x) => x.ms)),
      mode: modes.length === 1 ? modes[0] : modes.join('+'),
      typeChecks,
      memory: memoryAfter,
    });
  }
}

// ---------------------------------------------------------------------------------------------

/**
 * How long a template type error takes to show up in the dev server's terminal, and how long the
 * fix takes to clear it. Only for the tools that type-check in dev.
 */
const TYPECHECK = {
  // vite-plugin-ngp logs a check when its result changes: the error, then "no errors".
  ngp: {clean: /type-check: no errors/},
  'ngp-tsgo': {clean: /type-check: no errors/},
  // The CLI rebuilds with type-checking; a clean rebuild ends with this line. Nx runs the CLI.
  cli: {clean: /Application bundle generation complete/},
  nx: {clean: /Application bundle generation complete/},
};

async function typecheckSeries(app, tool) {
  if (!TYPECHECK[tool.id]) return;
  const url = devUrl(app, tool);
  const proc = start(tool.dev(app, PORT), app.dir);
  const file = path.join(app.dir, app.template);
  const original = fs.readFileSync(file, 'utf8');
  const out = {error: [], clean: []};
  const errors = [];
  let opened;
  try {
    await waitForHttp(url, proc, 600_000, app.rootTag);
    opened = await openApp(browser, url, app.gate, {ignoreHttp: app.ignoreHttp});
    pendingRestores.set(file, original);
    for (let i = 0; i < EDIT_WARMUP + EDITS; i++) {
      const missing = `benchMissing${i}`;
      // The error has to name the planted property, so a stale report can't count.
      let t0 = Date.now();
      fs.writeFileSync(file, `${original}\n<p>{{ ${missing} }}</p>\n`);
      const reported = await proc.waitForLine(new RegExp(missing), t0, 300_000);
      const errorMs = reported - t0;
      await sleep(500);
      t0 = Date.now();
      fs.writeFileSync(file, original);
      const cleared = await proc.waitForLine(TYPECHECK[tool.id].clean, t0, 300_000);
      const cleanMs = cleared - t0;
      if (i >= EDIT_WARMUP) {
        out.error.push(errorMs);
        out.clean.push(cleanMs);
      }
      console.log(`  ${tool.id} typecheck ${i < EDIT_WARMUP ? 'warm-up' : `#${i - EDIT_WARMUP + 1}`}: error reported in ${fmt(errorMs)}, cleared in ${fmt(cleanMs)}`);
      await sleep(1000);
    }
  } catch (e) {
    errors.push(`${e.message}\n${proc.output().slice(-3000)}`);
    console.log(`  ${tool.id} typecheck: FAILED\n    ${errors[0].slice(0, 2000)}`);
  } finally {
    restoreAll();
    await opened?.context.close().catch(() => {});
    await stop(proc);
  }
  record(app, tool, 'typecheck', {
    ok: errors.length === 0,
    errors,
    samples: out.error.map((ms, i) => ({error: ms, clean: out.clean[i]})),
    error: summarize(out.error),
    clean: summarize(out.clean),
  });
}

// ---------------------------------------------------------------------------------------------

/**
 * A real app's specs, under its own test runner and under Vitest with the plugin. The pin's `test`
 * says how each side runs them (`cli` for the app's own runner, Nx included, and `ngp`), which
 * spec files both run (`specs`, a list in the app's folder: the files that pass under both). A run counts if it exits 0 and its summary names passed tests and
 * no failed ones.
 */
function testCommand(app, tool) {
  const t = app.pin.test;
  const side = t[tool.id === 'ngp' ? 'ngp' : 'cli'];
  const specs = t.specs ? fs.readFileSync(path.join(app.dir, t.specs), 'utf8').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#')) : [];
  const specArgs = specs.flatMap((spec) => (side.spec ?? ['{spec}']).map((a) => a.replace('{spec}', spec)));
  const [script, ...rest] = side.run;
  return {command: {cmd: process.execPath, args: [path.join(app.dir, script), ...rest, ...specArgs], env: side.env ?? {}}, side, files: specs.length || null};
}

const count = (re, output) => {
  if (!re) return null;
  const m = output.match(new RegExp(re, 'm'));
  return m ? Number(m[1].replace(/,/g, '')) : 0;
};

async function testSeries(app, active, metric) {
  if (app.kind !== 'real' || !app.pin.test) {
    const why = app.kind === 'real' ? (app.pin.testNotes ?? 'has no spec setup') : 'is generated, and the bench runs specs only on the real apps';
    for (const tool of active) record(app, tool, metric, {ok: false, unsupported: why});
    return;
  }
  const samples = new Map(active.map((t) => [t.id, []]));
  const failed = new Map();
  const once = async (tool) => {
    const {command, side, files} = testCommand(app, tool);
    if (metric === 'test-cold') for (const c of side.caches ?? []) fs.rmSync(path.join(app.dir, c), {recursive: true, force: true});
    const load = await waitForQuiet(MAX_LOAD);
    let memory;
    const r = await run(command, app.dir, (proc) => (memory = sampleMemory(proc.child.pid)));
    const {peak} = memory.stop();
    const passed = count(side.passed, r.output);
    const failedTests = count(side.failed, r.output);
    if (r.code !== 0 || passed === 0 || failedTests > 0) {
      return {error: `tests exited ${r.code}, ${passed ?? '?'} passed, ${failedTests ?? '?'} failed\n${r.output.slice(-3000)}`};
    }
    return {sample: {ms: r.ms, passed, files, load, memory: {peak: peak.rss, peakProcesses: peak.processes}}};
  };
  // A warm run and a single spec reuse the caches a previous run wrote, so make sure there is one.
  if (metric !== 'test-cold') {
    for (const tool of active) {
      const {error} = await once(tool);
      if (error) failed.set(tool.id, [error]);
    }
  }
  // A spec suite of thousands of tests has a timing-sensitive test or a browser page that closes
  // now and then, on either side. A failed run is retried once, and the retry is recorded; a
  // second failure in a row fails the series.
  const retried = new Map(active.map((t) => [t.id, []]));
  for (let round = 0; round < WARMUP + RUNS; round++) {
    for (const tool of active) {
      if (failed.has(tool.id)) continue;
      let {sample, error} = await once(tool);
      if (error) {
        console.log(`  ${tool.id} ${metric}: failed once, retrying\n    ${error.slice(0, 600)}`);
        retried.get(tool.id).push(error.slice(0, 3000));
        ({sample, error} = await once(tool));
      }
      if (error) {
        failed.set(tool.id, [error]);
        console.log(`  ${tool.id} ${metric}: FAILED\n    ${error.slice(0, 2000)}`);
        continue;
      }
      const warm = round < WARMUP;
      if (!warm) samples.get(tool.id).push(sample);
      console.log(`  ${tool.id} ${metric} ${warm ? 'warm-up' : `#${round - WARMUP + 1}`}: ${fmt(sample.ms)} (${sample.passed ?? '?'} tests passed${sample.files ? ` in ${sample.files} files` : ''}, memory ${mb(sample.memory.peak)} peak over ${sample.memory.peakProcesses} processes, load ${sample.load[0]})`);
    }
  }
  for (const tool of active) {
    const s = samples.get(tool.id);
    record(app, tool, metric, {
      ok: !failed.has(tool.id),
      errors: failed.get(tool.id) ?? [],
      retried: retried.get(tool.id),
      samples: s,
      time: summarize(s.map((x) => x.ms)),
      passed: s[0]?.passed ?? null,
      files: s[0]?.files ?? null,
      memoryPeak: summarize(s.map((x) => x.memory.peak)),
    });
  }
}

// ---------------------------------------------------------------------------------------------

// THROWAWAY: two versions of the plugin, in turns on one machine. Each builds from scratch, then
// with nothing changed, then with one template changed.
const AB = ['v0', 'v1', 'v2', 'v3', 'v4'];
const REPO = path.join(import.meta.dirname, '..');
const ENGINE = path.join(REPO, 'toolchain/out/engines/native/ng_analyze.node');
const PLUGIN = path.join(import.meta.dirname, '../packages/vite-plugin-ngp');
function abPrepare() {
  for (const id of AB) {
    fs.rmSync(path.join(PLUGIN, 'src'), {recursive: true});
    fs.cpSync(path.join(import.meta.dirname, 'ab', id, 'src'), path.join(PLUGIN, 'src'), {recursive: true});
    fs.rmSync(path.join(PLUGIN, 'dist'), {recursive: true, force: true});
    execFileSync('pnpm', ['exec', 'tsc', '-p', 'tsconfig.json'], {cwd: PLUGIN, stdio: 'inherit'});
    fs.rmSync(path.join(PLUGIN, `dist-${id}`), {recursive: true, force: true});
    fs.renameSync(path.join(PLUGIN, 'dist'), path.join(PLUGIN, `dist-${id}`));
    fs.rmSync(path.join(REPO, 'toolchain/engine/src'), {recursive: true});
    fs.cpSync(path.join(import.meta.dirname, 'ab', id, 'engine/src'), path.join(REPO, 'toolchain/engine/src'), {recursive: true});
    fs.cpSync(path.join(import.meta.dirname, 'ab', id, 'engine/Cargo.toml'), path.join(REPO, 'toolchain/engine/Cargo.toml'));
    execFileSync('bash', ['build-engines.sh', 'native'], {cwd: path.join(REPO, 'toolchain'), stdio: 'inherit'});
    fs.cpSync(ENGINE, path.join(PLUGIN, `engine-${id}.node`));
  }
}
function abHash(dir) {
  const hash = createHash('sha256');
  const files = fs.readdirSync(dir, {recursive: true, withFileTypes: true}).filter((entry) => entry.isFile());
  for (const file of files.map((entry) => path.join(entry.parentPath, entry.name)).sort()) {
    hash.update(path.relative(dir, file)).update(fs.readFileSync(file));
  }
  return `${files.length} files ${hash.digest('hex').slice(0, 8)}`;
}
async function abSeries(app, tool) {
  abPrepare();
  const samples = new Map(AB.flatMap((id) => ['full', 'again', 'edited'].map((kind) => [`${id} ${kind}`, []])));
  for (let round = 0; round < WARMUP + RUNS; round++) {
    for (let i = 0; i < AB.length; i++) {
      const id = AB[(i + round) % AB.length];
      abUse(id, app);
      rmCaches(tool, app);
      const template = path.join(app.dir, app.template);
      const original = fs.readFileSync(template, 'utf8');
      for (const kind of ['full', 'again', 'edited']) {
        if (kind === 'edited') fs.writeFileSync(template, `${original}
<p>bench-mark-${round}</p>
`);
        fs.rmSync(tool.outDir(app), {recursive: true, force: true});
        let memory;
        const r = await run(tool.build(app), app.dir, (proc) => (memory = sampleMemory(proc.child.pid)));
        const {peak} = memory.stop();
        if (round >= WARMUP && r.code === 0) samples.get(`${id} ${kind}`).push({ms: r.ms, rss: peak.rss});
        console.log(`  AB ${app.id} ${id} ${kind} #${round}: ${fmt(r.ms)} ${mb(peak.rss)} exit ${r.code} ${fs.existsSync(tool.outDir(app)) ? abHash(tool.outDir(app)) : 'no output'}`);
        for (const line of r.output.match(/CC modules.*/g) ?? []) console.log(`  AB ${app.id} ${id} ${kind} ${line}`);
        if (r.code !== 0) console.log(`FAILED ${r.output.slice(0, 6000)}`);
      }
      fs.writeFileSync(template, original);
    }
  }
  const median = (list) => [...list].sort((a, b) => a - b)[list.length >> 1];
  for (const [id, list] of samples) {
    console.log(`AB ${app.id.padEnd(20)} ${id.padEnd(14)} ${(median(list.map((s) => s.ms)) / 1000).toFixed(2)} s (${list.map((s) => (s.ms / 1000).toFixed(2)).join(' ')})  ${mb(median(list.map((s) => s.rss)))}`);
  }
}

// `js` runs the app without sass-embedded, and `native` with one npm installed here, binary included.
// Vite looks for `sass-embedded` from the app, and then from its own folder, where the bench has it.
const sassBesideVite = (app) => {
  const found = [];
  for (const start of [path.join(app.dir, 'node_modules/vite'), path.join(import.meta.dirname, 'node_modules/vite')]) {
    if (!fs.existsSync(start)) continue;
    for (let dir = fs.realpathSync(start); dir !== path.dirname(dir); dir = path.dirname(dir)) {
      for (const own of [path.join(dir, 'node_modules/sass-embedded'), path.join(dir, 'sass-embedded')]) {
        if (fs.existsSync(path.join(own, 'package.json')) && !own.startsWith(path.join(app.dir, 'node_modules/sass-embedded')) && !found.includes(own)) found.push(own);
      }
    }
  }
  return found;
};
function abSass(id, app) {
  const modules = path.join(app.dir, 'node_modules');
  const [own, away] = [path.join(modules, 'sass-embedded'), path.join(modules, '.sass-embedded-away')];
  if (fs.existsSync(own) && !fs.lstatSync(own).isSymbolicLink()) {
    console.log(`  AB SASS ${app.id} came with ${fs.readdirSync(modules).filter((name) => name.startsWith('sass')).join(' ')}`);
    fs.renameSync(own, away);
  }
  fs.rmSync(own, {force: true});
  for (const beside of sassBesideVite(app)) {
    console.log(`  AB SASS ${app.id} beside vite: ${beside}`);
    fs.renameSync(beside, path.join(path.dirname(beside), '.sass-embedded-away'));
  }
  const version = JSON.parse(fs.readFileSync(path.join(modules, 'sass/package.json'), 'utf8')).version;
  if (id === 'native') {
    const home = path.join(os.tmpdir(), `native-sass-${version}`);
    if (!fs.existsSync(home)) {
      fs.mkdirSync(home);
      fs.writeFileSync(path.join(home, 'package.json'), '{"private":true}');
      execFileSync('npm', ['install', '--no-package-lock', `sass-embedded@${version}`], {cwd: home, stdio: 'inherit'});
    }
    fs.symlinkSync(path.join(home, 'node_modules/sass-embedded'), own);
  }
  let info;
  try { info = execFileSync(process.execPath, ['-e', `console.log(require(${JSON.stringify(own)}).info.replaceAll('\\n', ' '), require(${JSON.stringify(own)}).compileString('a{b:1+1}').css.length)`], {encoding: 'utf8'}).trim(); } catch (error) { info = 'no sass-embedded'; }
  console.log(`  AB SASS ${app.id} ${id}: sass ${version}; ${info}`);
}
const abUse = (id, app) => {
  void abSass;
  fs.rmSync(path.join(PLUGIN, 'dist'), {recursive: true, force: true});
  fs.cpSync(path.join(PLUGIN, `dist-${id}`), path.join(PLUGIN, 'dist'), {recursive: true, preserveTimestamps: true});
  fs.rmSync(ENGINE);
  fs.cpSync(path.join(PLUGIN, `engine-${id}.node`), ENGINE, {preserveTimestamps: true});
};
// Two versions can write the same file in the cache, and then each throws away what the other kept.
const abCache = (tool, app, id, back) => {
  for (const dir of tool.caches(app)) {
    const [from, to] = back ? [dir, `${dir}-ab-${id}`] : [`${dir}-ab-${id}`, dir];
    fs.rmSync(to, {recursive: true, force: true});
    if (fs.existsSync(from)) fs.renameSync(from, to);
  }
};
async function abDevSeries(app, tool, metric) {
  abPrepare();
  const samples = new Map(AB.map((id) => [id, []]));
  // Each version keeps a cache of its own, so a restart finds what its last start left.
  for (let round = metric === 'dev-warm' ? -1 : 0; round < WARMUP + RUNS; round++) {
    for (let i = 0; i < AB.length; i++) {
      const id = AB[(i + round + AB.length) % AB.length];
      abUse(id, app);
      if (metric === 'dev-cold') rmCaches(tool, app);
      else abCache(tool, app, id, false);
      const {sample, errors} = await devStart(app, tool);
      if (metric !== 'dev-cold') abCache(tool, app, id, true);
      console.log(`  AB ${app.id} ${id} ${metric} #${round}: ${sample ? `${fmt(sample.fcp)} rendered ${fmt(sample.rendered)} ${mb(sample.memory.settled)}, idle at ${fmt(sample.checked.at)} cpu ${fmt(sample.checked.cpu)} ${mb(sample.checked.rss)}` : ''} ${errors.join(' ').slice(0, 1500)}`);
      if (sample) console.log(`  AB   ${sample.timeline} ${sample.reloads.length} reload lines`);
      if (sample) for (const line of sample.deps) console.log(`  AB     ${line}`);
      if (round >= WARMUP && sample && !errors.length) samples.get(id).push(sample);
    }
  }
  const median = (list) => [...list].sort((a, b) => a - b)[list.length >> 1];
  for (const [id, list] of samples) {
    if (list.length) console.log(`AB ${app.id.padEnd(20)} ${metric} ${id.padEnd(8)} ${(median(list.map((s) => s.fcp)) / 1000).toFixed(2)} s (${list.map((s) => (s.fcp / 1000).toFixed(2)).join(' ')})  rendered ${fmt(median(list.map((s) => s.rendered)))} ${mb(median(list.map((s) => s.memory.settled)))} settled, peak ${mb(median(list.map((s) => s.memory.peak)))}, checked: idle at ${fmt(median(list.map((s) => s.checked.at)))} cpu ${fmt(median(list.map((s) => s.checked.cpu)))} ${mb(median(list.map((s) => s.checked.rss)))}`);
  }
}

async function buildSeries(app, active) {
  if (active.some((tool) => tool.id === 'ngp')) await abSeries(app, active.find((tool) => tool.id === 'ngp'));
  active = active.filter((tool) => tool.id === 'none');
  const samples = new Map(active.map((t) => [t.id, []]));
  const failed = new Map();
  for (let round = 0; round < WARMUP + RUNS; round++) {
    for (const tool of active) {
      if (failed.has(tool.id)) continue;
      rmCaches(tool, app);
      fs.rmSync(tool.outDir(app), {recursive: true, force: true});
      const load = await waitForQuiet(MAX_LOAD);
      let memory;
      const r = await run(tool.build(app), app.dir, (proc) => (memory = sampleMemory(proc.child.pid)));
      const {peak} = memory.stop();
      if (r.code !== 0 || !fs.existsSync(path.join(tool.outDir(app), 'index.html'))) {
        failed.set(tool.id, [`build exited ${r.code}\n${r.output.slice(-3000)}`]);
        console.log(`  ${tool.id} build: FAILED (exit ${r.code})\n${r.output.slice(-1500)}`);
        continue;
      }
      const warm = round < WARMUP;
      if (!warm) samples.get(tool.id).push({ms: r.ms, load, memory: {peak: peak.rss, peakProcesses: peak.processes, peakByName: peak.byName}});
      console.log(`  ${tool.id} build ${warm ? 'warm-up' : `#${round - WARMUP + 1}`}: ${fmt(r.ms)} (memory ${mb(peak.rss)} peak over ${peak.processes} processes, load ${load[0]})`);
    }
  }
  for (const tool of active) {
    let boot = null;
    let sizes = null;
    const errors = failed.get(tool.id) ?? [];
    if (!failed.has(tool.id)) {
      const dir = tool.outDir(app);
      const server = await serveStatic(dir, {base: app.paths[tool.id]?.build ?? '/', proxy: stubProxy(app)});
      try {
        const opened = await openApp(browser, server.url, app.gate, {timeoutMs: 60_000, ignoreHttp: app.ignoreHttp});
        // Then a lazy route, through the router like a user would get there: the link to it if
        // the page has one, else the browser's own navigation, which Angular's router listens to.
        await opened.page.evaluate((p) => {
          const a = document.querySelector(`a[href$="/${p}"]`);
          if (a) return a.click();
          history.pushState({}, '', new URL(p, document.baseURI).pathname);
          dispatchEvent(new PopStateEvent('popstate', {state: {}}));
        }, app.lazy.path);
        await waitForGate(opened.page, app.lazy.gate, 60_000);
        await sleep(500);
        boot = {errors: opened.errors, lazyRoute: app.lazy.path};
        errors.push(...opened.errors.map((e) => `boot: ${e}`));
        await opened.context.close();
      } catch (e) {
        errors.push(`boot: ${e.message}`);
      } finally {
        await server.close();
      }
      sizes = bundleSizes(dir);
      const kb = (b) => `${(b / 1024).toFixed(0)} kB`;
      console.log(`  ${tool.id} build output: JS ${kb(sizes.total.js.raw)} (${kb(sizes.total.js.gzip)} gzip), initial JS ${kb(sizes.initial.js.raw)} (${kb(sizes.initial.js.gzip)} gzip), boot ${errors.length ? 'FAILED' : 'ok'}`);
    }
    const s = samples.get(tool.id);
    record(app, tool, 'build', {
      ok: errors.length === 0,
      errors,
      samples: s,
      time: summarize(s.map((x) => x.ms)),
      memoryPeak: summarize(s.map((x) => x.memory.peak)),
      boot,
      sizes,
    });
  }
}

// ---------------------------------------------------------------------------------------------

try {
  for (const app of apps) {
    const active = [];
    for (const tool of tools) {
      // A real app runs under its own CLI, so the other CLI isn't a result, just not this app's.
      if (app.kind === 'real' && (tool.id === 'cli' || tool.id === 'nx') && tool.id !== app.ownTool.id) continue;
      // Nothing generated runs under Nx.
      if (app.kind !== 'real' && tool.id === 'nx') continue;
      const unsupported = app.unsupported[tool.id] ?? (tool.release && app.kind === 'real' ? 'has no bench setup for a published release on a real app' : null);
      if (unsupported) {
        for (const metric of metrics) record(app, tool, metric, {ok: false, unsupported});
        console.log(`${app.id} / ${tool.id}: not run, ${unsupported}`);
      } else {
        // A published release's config isn't one apps.mjs writes: it names where the release is.
        if (tool.config) fs.writeFileSync(path.join(app.dir, `vite.config.${tool.id}.mjs`), tool.config);
        active.push(tool);
      }
    }
    const before = hashSources(app.dir, app.sourceDirs);
    console.log(`${app.id} (${app.components} components)`);
    // A real app may need a stub for the API it talks to; it runs for the whole app.
    const stub = app.stub ? start({cmd: process.execPath, args: [path.join(app.dir, app.stub.script), String(app.stub.port)]}, app.dir) : null;
    if (stub) await sleep(500);
    try {
      for (const metric of metrics) {
        // A pin can keep a tool off a metric on CI, with the reason, when it can't run on the
        // runner at all: Nx's dev server on Ever Gauzy needs more memory than a runner has.
        // `cli.ciSkip` is the app's own tool's; a top-level `ciSkip` is both tools', for a
        // comparison that has nothing to compare with once one side can't run.
        // `typecheck` runs in a dev server, so what keeps a tool's dev server off CI keeps it off too.
        const skipIn = (reasons) => reasons?.[metric] ?? (metric === 'typecheck' ? reasons?.['dev-cold'] : undefined);
        const ciSkip = (tool) => (process.env['GITHUB_ACTIONS'] ? (skipIn(app.pin?.ciSkip) ?? (tool.id !== 'ngp' ? skipIn(app.pin?.cli?.ciSkip) : null)) : null);
        const runnable = active.filter((tool) => {
          const why = ciSkip(tool);
          if (!why) return true;
          for (const m of metric === 'edit' ? ['edit-template', 'edit-ts'] : [metric]) record(app, tool, m, {ok: false, unsupported: why, ciSkip: true});
          console.log(`  ${tool.id} ${metric}: not run on CI, ${why}`);
          return false;
        });
        if (metric === 'dev-cold' || metric === 'dev-warm') await devSeries(app, runnable, metric);
        else if (metric === 'edit') {
          const ours = runnable.find((tool) => tool.id === 'ngp');
          if (ours) abPrepare();
          // Each has started before, so that they all find a cache of their own. The cold starts left one's.
          for (const id of ours ? AB : []) {
            abUse(id, app);
            for (let i = 0; i < 2; i++) await devStart(app, ours);
          }
          for (const id of ours ? [...AB, ...AB] : []) {
            abUse(id, app);
            console.log(`AB edits ${app.id} ${id}`);
            await editSeries(app, ours);
          }
        }
        else if (metric === 'build') await buildSeries(app, runnable);
        else if (metric === 'typecheck') for (const tool of runnable) await typecheckSeries(app, tool);
        else if (metric.startsWith('test-')) await testSeries(app, runnable, metric);
        else throw new Error(`unknown metric ${metric}`);
      }
    } finally {
      if (stub) await stop(stub);
    }
    const after = hashSources(app.dir, app.sourceDirs);
    if (before !== after) throw new Error(`${app.id}: sources changed during the run`);
  }
} finally {
  restoreAll();
  await browser.close();
  save();
}
console.log(`done: ${path.relative(process.cwd(), outFile)}`);
