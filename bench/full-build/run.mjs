// Times the marketplace app's production build, cold: browser bundle, server bundle and type check,
// with the app's own Vite config, and the same two bundles from Analog's `fastCompile`, which checks
// no types. Every variant runs on this machine in each round, and the order rotates, so a slow
// machine or a cold disk doesn't favour one of them.
//
// node run.mjs --today <checkout> --next <checkout> --rounds 3 --offset 0 --out result.json
//   --today  the app as its repository has it, installed with `npm ci`. This puts it on Analog.
//   --next   the app after pin.mjs, with the packed plugin
//   --only   the variants to build, with commas between them
import {execFileSync, spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {parseArgs} from 'node:util';
import {prepareAnalog} from './analog.mjs';

const {values: args} = parseArgs({
  options: {
    today: {type: 'string'},
    next: {type: 'string'},
    rounds: {type: 'string', default: '3'},
    offset: {type: 'string', default: '0'},
    out: {type: 'string'},
    only: {type: 'string'},
  },
});
if (args.today) prepareAnalog(path.resolve(args.today), path.resolve(args.next));
const VARIANTS = {
  analog: {root: args.today, config: 'vite.config.analog.mts', check: false},
  ngp: {root: args.next, options: "typeChecker: 'tsrs', "},
  'full-send': {root: args.next, options: "compiler: 'full-send', "},
  'full-send-tsrs': {root: args.next, options: "compiler: 'full-send', typeChecker: 'tsrs', "},
  'full-send-unchecked': {root: args.next, options: "compiler: 'full-send', typeCheck: false, ", check: false},
  // The browser bundle alone.
  'analog-browser': {root: args.today, config: 'vite.config.analog.mts', check: false, browserOnly: ['  builder: {},\n', '']},
  'full-send-tsrs-browser': {root: args.next, options: "compiler: 'full-send', typeChecker: 'tsrs', ", browserOnly: ["ssr: { allowedHosts: ['localhost'] }", 'ssr: false']},
};
const only = args.only?.split(',');
const ids = Object.keys(VARIANTS).filter((id) => VARIANTS[id].root && (!only || only.includes(id)));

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
  if (variant.options) config = replaceOnce(config, '    ngp({', `    ngp({ ${variant.options}`);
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

async function build(id) {
  const {root, app, dist, cache, browserOnly} = VARIANTS[id];
  fs.rmSync(dist, {recursive: true, force: true});
  fs.rmSync(cache, {recursive: true, force: true});
  const started = performance.now();
  const child = spawn(process.execPath, [path.join(root, 'node_modules/vite/bin/vite.js'), 'build', '--config', `vite.config.bench-${id}.mts`], {
    cwd: app,
    env: {...process.env, NO_COLOR: '1'},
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
  const code = await new Promise((resolve) => child.on('close', resolve));
  const seconds = (performance.now() - started) / 1000;
  clearInterval(sampler);
  const [browser, server] = bundleSeconds(output);
  const check = output.match(/type-check: no errors \((\d+) ms\)/)?.[1];
  if (code !== 0 || browser === undefined || (server === undefined) !== Boolean(browserOnly) || (!check && VARIANTS[id].check !== false)) {
    console.log(output.slice(-4000));
    throw new Error(`${id}: exit ${code}, or a bundle or the type check is missing from its output`);
  }
  return {seconds, browser, server, checkSeconds: check ? Number(check) / 1000 : null, peakMB: Math.round(Math.max(peakMB, mainPeakMB))};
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
  builds: {},
  output: {},
};
console.log(JSON.stringify(result.machine));
for (let round = 0; round < Number(args.rounds); round++) {
  const shift = (Number(args.offset) + round) % ids.length;
  for (const id of [...ids.slice(shift), ...ids.slice(0, shift)]) {
    const sample = {round, ...(await build(id))};
    (result.builds[id] ??= []).push(sample);
    result.output[id] = outputHash(id);
    console.log(
      `round ${round + 1} ${id}: ${sample.seconds.toFixed(1)} s (browser ${sample.browser}, server ${sample.server ?? 'none'}, check ${sample.checkSeconds?.toFixed(1) ?? 'none'}), ${sample.peakMB} MB`,
    );
    if (args.out) fs.writeFileSync(args.out, JSON.stringify(result, null, 2));
  }
}
const reference = result.output['ngp']?.hash;
for (const id of ids.filter((id) => reference && id.startsWith('full-send') && !VARIANTS[id].browserOnly)) {
  const same = result.output[id].hash === reference;
  console.log(`${id}'s output ${same ? 'is identical to' : 'DIFFERS from'} ngp's (${result.output[id].files} files)`);
  if (!same) process.exitCode = 1;
}
