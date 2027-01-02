// Times the marketplace app on three compilers: the released one (`ngp`), full-send, and Analog's
// `fastCompile`, which checks no types.
//
// - Full builds, cold: browser bundle, server bundle and type check, with the app's own Vite config.
// - Incremental builds: the same build again after one page changed, with the caches the last left.
// - The dev server (serve.mjs).
//
// Every variant runs on this machine in each round, and the order rotates, so a slow machine or a
// cold disk doesn't favour one of them.
//
// node run.mjs --today <checkout> --next <checkout> --rounds 3 --offset 0 --out result.json
//   --today  the app as its repository has it, installed with `npm ci`. This puts it on Analog.
//   --next   the app after pin.mjs, with the packed plugin
//   --only   the variants to run, with commas between them
//   --builds how often each variant builds, if not as often as it serves (--rounds)
//   --tune   not the comparison: race the number of compile threads
// The first runner (--offset 0) builds under Node's CPU profiler instead.
//   --edits  how often the dev server's page is edited in each way, 0 to leave the dev server out
// The plugin in this branch has the optimizations of perf/optimizations up to dd79ca49, which also feeds the engine of full-send.
import {execFileSync, spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {parseArgs} from 'node:util';
import {prepareAnalog} from './analog.mjs';
import {edit, restore} from './edit.mjs';
import {serveAll} from './serve.mjs';

const {values: args} = parseArgs({
  options: {
    today: {type: 'string'},
    next: {type: 'string'},
    rounds: {type: 'string', default: '3'},
    offset: {type: 'string', default: '0'},
    out: {type: 'string'},
    only: {type: 'string', default: 'analog,ngp,ngp-quick'},
    edits: {type: 'string', default: '10'},
    builds: {type: 'string', default: '0'},
    tune: {type: 'boolean', default: false},
  },
});
if (!Number(args.builds)) {
  // This commit times the type check after an edit, and nothing else.
  const {timeRebuilds} = await import('./rebuilds.mjs');
  const [root, offset] = [path.resolve(args.next), Number(args.offset)];
  // This commit races the collector's settings, and nothing else.
  const save = (collector) => fs.writeFileSync(args.out, JSON.stringify({collector}, null, 2));
  await (await import('./collector.mjs')).raceCollector({root, offset, save});
  process.exit();
  const {timeRestarts} = await import('./restarts.mjs');
  const plugin = path.join(fs.realpathSync(path.join(root, 'node_modules/@push-based/vite-plugin-ngp')));
  const clocks = (await import('node:child_process')).spawnSync(process.execPath, [path.join(import.meta.dirname, 'clock.mjs'), path.join(plugin, 'dist'), path.join(plugin, 'ngp')], {encoding: 'utf8'});
  console.log(clocks.stdout, clocks.stderr);
  const all = {};
  const saveAll = () => fs.writeFileSync(args.out, JSON.stringify(all, null, 2));
  await timeRestarts({root, offset, save: (restarts) => saveAll(Object.assign(all, {restarts}))});
  await timeRebuilds({root, offset, save: (rebuilds) => saveAll(Object.assign(all, {rebuilds}))});
  process.exit();
}
if (args.today) prepareAnalog(path.resolve(args.today), path.resolve(args.next));
/** The ones with `compared` also build incrementally and serve, and those with `serves` only serve. */
const VARIANTS = {
  analog: {root: args.today, config: 'vite.config.analog.mts', check: false, compared: true},
  ngp: {root: args.next, options: "typeChecker: 'tsrs', ", compared: true, env: {NGP_RACE: 'off', NGP_RACE_OLD: '1'}},
  'ngp-quick': {root: args.next, options: "typeChecker: 'tsrs', ", serves: true, env: {NGP_RACE: 'off'}},
  'ngp-before': {root: args.next, options: "typeChecker: 'tsrs', ", serves: true, env: {NGP_RACE_BEFORE: '1'}},
  tsgo: {root: args.next, options: "typeCheck: true, ", serves: true, env: {NGP_RACE: 'off'}},
  'tsgo-nice10': {root: args.next, options: "typeCheck: true, ", serves: true, env: {NGP_RACE: 'nice10'}},
  'tsgo-nice19': {root: args.next, options: "typeCheck: true, ", serves: true, env: {NGP_RACE: 'nice19'}},
  'tsgo-pause': {root: args.next, options: "typeCheck: true, ", serves: true, env: {NGP_RACE: 'pause'}},
  unchecked: {root: args.next, options: "typeCheck: false, ", serves: true},
  'full-send': {root: args.next, options: "compiler: 'full-send', "},
  'full-send-tsrs': {root: args.next, options: "compiler: 'full-send', typeChecker: 'tsrs', ", compared: true},
  'full-send-unchecked': {root: args.next, options: "compiler: 'full-send', typeCheck: false, ", check: false, serves: true},
  'ngp-unthreaded': {root: args.next, options: "typeChecker: 'tsrs', ", compared: true, env: {NGP_THREADS: '0'}},
  // With other numbers of threads (--tune).
  ...Object.fromEntries(
    [['1-thread', {NGP_THREADS: '1'}], ['2-threads', {NGP_THREADS: '2'}], ['3-threads', {NGP_THREADS: '3'}], ['4-threads', {}]].map(
      ([name, env]) => [`ngp-${name}`, {root: args.next, options: "typeChecker: 'tsrs', ", compared: true, env}],
    ),
  ),
  // The browser bundle alone.
  'analog-browser': {root: args.today, config: 'vite.config.analog.mts', check: false, browserOnly: ['  builder: {},\n', '']},
  'full-send-tsrs-browser': {root: args.next, options: "compiler: 'full-send', typeChecker: 'tsrs', ", browserOnly: ["ssr: { allowedHosts: ['localhost'] }", 'ssr: false']},
};
const only = args.tune && args.offset !== '0' ? ['ngp-1-thread', 'ngp-2-threads', 'ngp-3-threads', 'ngp-4-threads'] : args.only.split(',');
const ids = Object.keys(VARIANTS).filter((id) => VARIANTS[id].root && only.includes(id));

function replaceOnce(text, from, to) {
  if (text.split(from).length !== 2) throw new Error(`expected one ${JSON.stringify(from)} in the app's Vite config`);
  return text.replace(from, () => to);
}

for (const [id, variant] of Object.entries(VARIANTS)) {
  if (!variant.root) continue;
  variant.root = path.resolve(variant.root);
  variant.app = path.join(variant.root, 'apps/marketplace');
  variant.dist = path.join(variant.root, `dist/bench-${id}`);
  variant.cache = path.join(variant.root, `node_modules/.vite/bench-${id}`);
  let config = fs.readFileSync(path.join(variant.app, variant.config ?? 'vite.config.mts'), 'utf8');
  config = replaceOnce(config, "'node_modules/.vite/marketplace'", `'node_modules/.vite/bench-${id}'`);
  config = replaceOnce(config, "'dist/apps/marketplace'", `'dist/bench-${id}'`);
  if (variant.browserOnly) config = replaceOnce(config, ...variant.browserOnly);
  if (variant.options) config = replaceOnce(config, '    ngp({', `    steps(),\n    ngp({ ${variant.options}`);
  if (variant.options) config = `import { steps } from ${JSON.stringify(path.join(import.meta.dirname, 'steps.mjs'))};\n${config}`;
  fs.writeFileSync(path.join(variant.app, `vite.config.bench-${id}.mts`), config);
}

/** The most the build's own process ever held, which Linux keeps count of, in MB. */
function mainPeak(pid) {
  try {
    return Number(/VmHWM:\s+(\d+)/.exec(fs.readFileSync(`/proc/${pid}/status`, 'utf8'))?.[1] ?? 0) / 1024;
  } catch {
    return 0;
  }
}

/** Resident memory of `root` and everything it started, in MB. */
function treeMemory(root) {
  const rows = execFileSync('ps', ['-Ao', 'pid=,ppid=,rss='], {encoding: 'utf8'})
    .trim()
    .split('\n')
    .map((row) => row.trim().split(/\s+/).map(Number));
  const tree = new Set([root]);
  for (let size = 0; size !== tree.size; ) {
    size = tree.size;
    for (const [pid, ppid] of rows) if (tree.has(ppid)) tree.add(pid);
  }
  return Math.round(rows.reduce((sum, [pid, , rss]) => sum + (tree.has(pid) ? rss : 0), 0) / 1024);
}

/** How long each bundle took, from Vite's "built in 850ms", "28.43s", "1m" or "1m 3s". */
function bundleSeconds(output) {
  return [...output.matchAll(/built in (?:([\d.]+)ms|(?:(\d+)m(?!s))? ?(?:([\d.]+)s)?)/g)].map(
    ([, ms = 0, minutes = 0, seconds = 0]) => ms / 1000 + minutes * 60 + Number(seconds),
  );
}

async function build(id, {keepCache = false, node = []} = {}) {
  const {root, app, dist, cache, browserOnly} = VARIANTS[id];
  fs.rmSync(dist, {recursive: true, force: true});
  if (!keepCache) fs.rmSync(cache, {recursive: true, force: true});
  const steps = path.join(os.tmpdir(), `bench-steps-${process.pid}.jsonl`);
  fs.rmSync(steps, {force: true});
  const started = performance.now();
  const child = spawn(process.execPath, [...node, path.join(root, 'node_modules/vite/bin/vite.js'), 'build', '--config', `vite.config.bench-${id}.mts`], {
    cwd: app,
    // DEBUG for the compiler's own steps (steps.mjs).
    env: {...process.env, NO_COLOR: '1', BENCH_STEPS: steps, DEBUG: 'vite-plugin-ngp', ...VARIANTS[id].env},
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (chunk) => (output += chunk));
  child.stderr.on('data', (chunk) => (output += chunk));
  let peakMB = 0;
  let mainPeakMB = 0;
  const sampler = setInterval(() => {
    peakMB = Math.max(peakMB, treeMemory(child.pid));
    mainPeakMB = Math.max(mainPeakMB, mainPeak(child.pid));
  }, 250);
  // A build takes under three minutes on these runners. One that hangs would hold the job for an hour.
  const limit = setTimeout(() => {
    output += '\nstopped: this build took over 10 minutes';
    child.kill('SIGKILL');
  }, 600_000);
  const code = await new Promise((resolve) => child.on('close', resolve));
  clearTimeout(limit);
  const seconds = (performance.now() - started) / 1000;
  clearInterval(sampler);
  const [browser, server] = bundleSeconds(output);
  const check = output.match(/type-check: no errors \((\d+) ms\)/)?.[1];
  if (code !== 0 || browser === undefined || (server === undefined) !== Boolean(browserOnly) || (!check && VARIANTS[id].check !== false)) {
    console.log(output.slice(-4000));
    throw new Error(`${id}: exit ${code}, or a bundle or the type check is missing from its output`);
  }
  return {seconds, browser, server, checkSeconds: check ? Number(check) / 1000 : null, peakMB: Math.round(Math.max(peakMB, mainPeakMB)), steps: fs.existsSync(steps) ? fs.readFileSync(steps, 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : []};
}

/** One hash over every file a build wrote, by path and content. */
function outputHash(id) {
  const {dist} = VARIANTS[id];
  const hash = createHash('sha256');
  const files = fs.readdirSync(dist, {recursive: true, withFileTypes: true}).filter((e) => e.isFile());
  for (const file of files.map((e) => path.join(e.parentPath, e.name)).sort()) {
    hash.update(path.relative(dist, file)).update('\0').update(fs.readFileSync(file)).update('\0');
  }
  return {files: files.length, hash: hash.digest('hex')};
}

const result = {
  machine: {cpu: os.cpus()[0].model, cores: os.availableParallelism(), memoryGB: Math.round(os.totalmem() / 2 ** 30)},
  node: process.version,
  commit: execFileSync('git', ['rev-parse', 'HEAD'], {cwd: import.meta.dirname, encoding: 'utf8'}).trim(),
  builds: {},
  output: {},
  incremental: {},
  incrementalOutput: {},
  serve: {},
};
const save = () => args.out && fs.writeFileSync(args.out, JSON.stringify(result, null, 2));
const describe = (sample) =>
  `${sample.seconds.toFixed(1)} s (browser ${sample.browser}, server ${sample.server ?? 'none'}, check ${sample.checkSeconds?.toFixed(1) ?? 'none'}), ${sample.peakMB} MB`;
console.log(JSON.stringify(result.machine));
if (args.offset === 'never') {
  for (const id of ['ngp', 'full-send-tsrs']) {
    for (const keepCache of [false, true]) {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bench-profile-'));
      if (keepCache) edit(VARIANTS[id].root, {template: 0, code: 0});
      const sample = await build(id, {keepCache, node: ['--cpu-prof', '--cpu-prof-dir', dir]});
      restore();
      console.log(`\n${id}, ${keepCache ? 'incremental' : 'full'}, profiled: ${describe(sample)}`);
      for (const {step, at, cpu} of sample.steps) console.log(`  ${at.toFixed(1)} s, ${cpu.toFixed(1)} s of processor time: ${step}`);
      execFileSync(process.execPath, [path.join(import.meta.dirname, 'profile.mjs'), dir], {stdio: 'inherit'});
    }
  }
  save();
  process.exit();
}
for (let round = 0; round < Number(args.builds ?? args.rounds); round++) {
  const shift = (Number(args.offset) + round) % ids.length;
  for (const id of [...ids.slice(shift), ...ids.slice(0, shift)]) {
    const sample = {round, ...(await build(id))};
    (result.builds[id] ??= []).push(sample);
    result.output[id] = outputHash(id);
    console.log(`round ${round + 1} ${id}: ${describe(sample)}`);
    if (VARIANTS[id].compared) {
      edit(VARIANTS[id].root, {template: round, code: round});
      const again = {round, ...(await build(id, {keepCache: true}))};
      restore();
      (result.incremental[id] ??= []).push(again);
      result.incrementalOutput[id] = outputHash(id);
      console.log(`round ${round + 1} ${id}, incremental: ${describe(again)}`);
    }
    save();
  }
}
const same = (outputs, id) => outputs[id].hash === outputs['ngp']?.hash;
for (const id of ids.filter((id) => result.output['ngp'] && !['analog', 'ngp'].includes(id) && !VARIANTS[id].browserOnly)) {
  const isSame = same(result.output, id) && (!VARIANTS[id].compared || same(result.incrementalOutput, id));
  console.log(`${id}'s output ${isSame ? 'is identical to' : 'DIFFERS from'} ngp's (${result.output[id].files} files)`);
  if (!isSame) process.exitCode = 1;
}

if (Number(args.edits) && !args.tune) {
  const variants = ids
    .filter((id) => VARIANTS[id].compared || VARIANTS[id].serves)
    .map((id) => {
      const {root, app, options, env} = VARIANTS[id];
      const config = `vite.config.bench-serve-${id}.mts`;
      const source = fs.readFileSync(path.join(import.meta.dirname, `vite.config.serve-${options ? 'ngp' : 'analog'}.mts`), 'utf8');
      fs.writeFileSync(path.join(app, config), options ? replaceOnce(source, 'ngp({ ', `ngp({ ${options}`) : source);
      return {id, root, app, config, env};
    });
  await serveAll({
    variants,
    rounds: Number(args.rounds),
    offset: Number(args.offset),
    edits: Number(args.edits),
    memory: treeMemory,
    onSample(id, sample) {
      (result.serve[id] ??= []).push(sample);
      const {cold, warm} = sample;
      console.log(`round ${sample.round + 1} ${id}, dev server: cold ${cold.firstMs} ms, ${cold.settledMB} MB; warm ${warm.firstMs} ms, ${warm.settledMB} MB; template ${warm.templateMs}; code ${warm.codeMs}; after ${warm.afterMB} MB; checks ${warm.checks}`);
      save();
    },
  });
}
