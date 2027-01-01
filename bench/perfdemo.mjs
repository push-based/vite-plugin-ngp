// THROWAWAY: races versions of the plugin (bench/ab/<name>/src) on the large demo's builds, on one
// runner, taking turns: a full build once, then the build again after one page changed.
import {execFileSync, spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {edit, restore} from './full-build/edit.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const PLUGIN = path.join(ROOT, 'packages/vite-plugin-ngp');
const DEMO = '/tmp/demo';
const {versions, full = 1, again = 9, read = 0, serve = 0, edits = 10, native = false, starts = 0, profile = true, ssr = false, watch = 0, server = false, libraries = [], libraryRuns = 7} = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, 'racedemo.json'), 'utf8'));
const sh = (line, cwd = ROOT) => execFileSync('bash', ['-c', line], {cwd, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'inherit']}).trimEnd();
const log = (text) => console.log(String(text).split('\n').map((line) => `RACE ${line}`).join('\n'));

for (const version of versions) {
  fs.rmSync(path.join(PLUGIN, 'src'), {recursive: true, force: true});
  fs.cpSync(path.join(import.meta.dirname, 'ab', version, 'src'), path.join(PLUGIN, 'src'), {recursive: true});
  fs.rmSync(path.join(PLUGIN, 'dist'), {recursive: true, force: true});
  sh('pnpm build');
  fs.rmSync(`/tmp/dist-${version}`, {recursive: true, force: true});
  fs.cpSync(path.join(PLUGIN, 'dist'), `/tmp/dist-${version}`, {recursive: true});
  fs.rmSync(path.join(ROOT, 'toolchain/engine/src'), {recursive: true});
  fs.cpSync(path.join(import.meta.dirname, 'ab', version, 'engine/src'), path.join(ROOT, 'toolchain/engine/src'), {recursive: true});
  fs.cpSync(path.join(import.meta.dirname, 'ab', version, 'engine/Cargo.toml'), path.join(ROOT, 'toolchain/engine/Cargo.toml'));
  sh('bash toolchain/build-engines.sh native');
  fs.cpSync(path.join(ROOT, 'toolchain/out/engines/native/ng_analyze.node'), `/tmp/engine-${version}.node`);
}
sh('mkdir -p packed && node toolchain/bundle.mjs --host-only && cd packages/vite-plugin-ngp && npm pack --ignore-scripts --pack-destination ../../packed && mv ../../packed/*.tgz ../../packed/plugin.tgz');
log(sh(`mkdir -p ${DEMO} && cd ${DEMO} && git init -q && node ${ROOT}/bench/full-build/pin.mjs ${DEMO} ${ROOT}/packed/plugin.tgz && npm install --force --no-audit --no-fund 2>&1 | tail -1`));
const app = `${DEMO}/apps/marketplace`;
const engineOf = (root, version) => {
  const list = sh(`find ${root}/node_modules/@push-based ${root}/node_modules/.pnpm -name ng_analyze.node 2>/dev/null || true`).split('\n').filter(Boolean);
  if (!list.length) throw new Error('no engine installed');
  for (const file of list) { fs.rmSync(file); fs.cpSync(`/tmp/engine-${version}.node`, file); }
};
const installed = `${DEMO}/node_modules/@push-based/vite-plugin-ngp/dist`;
for (const version of versions) {
  let config = fs.readFileSync(`${app}/vite.config.mts`, 'utf8');
  config = config.replace("'node_modules/.vite/marketplace'", `'node_modules/.vite/bench-${version}'`).replace('    ngp({', "    steps(),\n    ngp({ typeChecker: 'tsrs', ");
  if (server) config = config.replace(/ssr: \{[^}]*\}/, "ssr: false, entries: ['src/main.ts', 'src/main.server.ts']");
  fs.writeFileSync(`${app}/vite.config.${version}.mts`, `import { steps } from ${JSON.stringify(path.join(ROOT, 'bench/full-build/steps.mjs'))};\n${config}`);
}
if (read) {
  fs.writeFileSync(`${app}/tsconfig.read.json`, JSON.stringify({extends: './tsconfig.app.json', files: ['src/main.ts'], include: []}));
  for (let i = 0; i < 3; i++) for (const version of versions) log(`read ${version}: ${sh(`ENG=/tmp/engine-${version}.node node ${ROOT}/bench/readloop.cjs ${app}/tsconfig.read.json ${read}`)}`);
  sh('sudo apt-get update -qq && sudo apt-get install -y -qq linux-tools-common linux-tools-$(uname -r) >/dev/null 2>&1; sudo sysctl -qw kernel.perf_event_paranoid=-1 kernel.kptr_restrict=0');
  sh(`cp /tmp/engine-${versions.at(-1)}.node /tmp/eng.node; ENG=/tmp/eng.node perf record -q -F 999 -g -o /tmp/read.data node ${ROOT}/bench/readloop.cjs ${app}/tsconfig.read.json 5 || true`);
  log(sh('perf report -i /tmp/read.data --no-children -g none --percent-limit 0.4 --stdio 2>/dev/null | cut -c1-170 | grep -v "^#" | head -90'));
  process.exit(0);
}
const peak = (pid) => { try { return Number(/VmHWM:\s+(\d+)/.exec(fs.readFileSync(`/proc/${pid}/status`, 'utf8'))?.[1] ?? 0) / 1024; } catch { return 0; } };
function hash() {
  const hashes = createHash('sha256');
  const files = fs.readdirSync(`${DEMO}/dist`, {recursive: true, withFileTypes: true}).filter((entry) => entry.isFile() && /\.(m?js|css|html)$/.test(entry.name)).map((entry) => path.join(entry.parentPath, entry.name)).sort();
  for (const file of files) hashes.update(path.relative(DEMO, file)).update(fs.readFileSync(file));
  return `${files.length} files ${hashes.digest('hex').slice(0, 8)}`;
}
// The installed package's own engine, which engineOf swaps, and not the one in toolchain/out.
delete process.env.NGP_TOOLCHAIN;
const samples = {};
if (serve || starts) {
  const {serveAll} = await import('./full-build/serve.mjs');
  const variants = versions.map((id) => {
    const root = `/tmp/demo-${id}`;
    sh(`cp -a ${DEMO} ${root}`);
    const to = `${root}/node_modules/@push-based/vite-plugin-ngp/dist`;
    fs.rmSync(to, {recursive: true, force: true});
    fs.cpSync(`/tmp/dist-${id}`, to, {recursive: true});
    engineOf(root, id);
    const config = fs.readFileSync(path.join(import.meta.dirname, 'full-build/vite.config.serve-ngp.mts'), 'utf8').replace('ngp({ ', "ngp({ typeChecker: 'tsrs', ").replace('defineConfig({', id === 'bundled' ? 'defineConfig({ experimental: { bundledDev: true },' : 'defineConfig({');
    fs.writeFileSync(`${root}/apps/marketplace/vite.config.serve.mts`, ssr ? config.replace('ssr: false', "ssr: { allowedHosts: ['localhost', '127.0.0.1'] }") : config);
    return {id, root, app: `${root}/apps/marketplace`, config: 'vite.config.serve.mts'};
  });
  const memory = (pid) => {
    const rows = execFileSync('ps', ['-Ao', 'pid=,ppid=,rss='], {encoding: 'utf8'}).trim().split('\n').map((row) => row.trim().split(/\s+/).map(Number));
    return Math.round(rows.reduce((sum, [id, parent, rss]) => sum + (id === pid || parent === pid ? rss : 0), 0) / 1024);
  };
  if (starts) {
    sh('sudo apt-get update -qq && sudo apt-get install -y -qq linux-tools-common linux-tools-$(uname -r) >/dev/null 2>&1; sudo sysctl -qw kernel.perf_event_paranoid=-1 kernel.kptr_restrict=0');
    const {gzipSync} = await import('node:zlib');
    const runs = [];
    const times = {};
    const onSample = (id, {cold, warm}) => (runs.push(warm), ((times[id] ??= {cold: [], warm: []}).cold.push(cold.firstMs), times[id].warm.push(warm.firstMs)), log(`start ${id}: cold ${cold.firstMs} ms, served at ${cold.servedAt}; warm ${warm.firstMs} ms, served at ${warm.servedAt}`), log(`  deps ${id} ${cold.firstMs}: ${cold.deps.join(' | ')}`));
    await serveAll({variants, rounds: starts, offset: 0, edits: 0, memory, onSample});
    for (const [id, {cold, warm}] of Object.entries(times)) log(`= ${id.padEnd(8)} cold ${cold.toSorted((a, b) => a - b)[cold.length >> 1]} ms, warm ${warm.toSorted((a, b) => a - b)[warm.length >> 1]} ms (${warm.toSorted((a, b) => a - b).join(' ')})`);
    for (const [id, {cold}] of Object.entries(times)) log(`= ${id.padEnd(8)} all cold ${cold.toSorted((a, b) => a - b).join(' ')}`);
    if (!profile) process.exit(0);
    // Who uses the processors, every 100 ms of a warm start.
    const offset = Date.now() / 1000 - Number(process.hrtime.bigint()) / 1e9;
    const perf = spawn('sudo', ['perf', 'record', '-q', '-a', '-F', '999', '-k', 'CLOCK_MONOTONIC', '-o', '/tmp/perf.data'], {stdio: 'inherit'});
    await new Promise((resolve) => setTimeout(resolve, 1000));
    process.env.SPEAK = '1';
    await serveAll({variants: variants.slice(0, 1), rounds: 1, offset: 0, edits: 0, memory, onSample});
    delete process.env.SPEAK;
    sh('sudo pkill -INT perf; sleep 8; sudo chmod a+r /tmp/perf.data');
    const t0 = runs.at(-1).startedAt / 1000 - offset;
    sh(`sudo perf script -i /tmp/perf.data -F comm,pid,tid,time,ip,sym,dso 2>/dev/null > /tmp/perf.txt`);
    const {createInterface} = await import('node:readline');
    const slots = [];
    const threads = {};
    const totals = {};
    const end = runs.at(-1).firstMs / 1000 + 0.3;
    for await (const line of createInterface({input: fs.createReadStream('/tmp/perf.txt')})) {
      const head = /^\s*(.+?)\s+(\d+)\/(\d+)\s+(\d+\.\d+):\s*(.*)$/.exec(line);
      if (!head) continue;
      const at = Number(head[4]) - t0;
      if (at < 0 || at > end) continue;
      const comm = head[1] === 'swapper' ? 'idle' : head[1];
      totals[comm] = (totals[comm] ?? 0) + 1;
      const thread = (threads[`${head[2]}/${head[3]}`] ??= {comm, first: at, n: 0, symbols: {}, by: []});
      thread.last = at;
      thread.n++;
      thread.by[Math.floor(at * 10)] = (thread.by[Math.floor(at * 10)] ?? 0) + 1;
      const symbol = head[5].replace(/^\s*[0-9a-f]+\s+/, '').replace(/\(.*\/([^/]+)\)$/, '($1)').slice(0, 110);
      thread.symbols[symbol] = (thread.symbols[symbol] ?? 0) + 1;
      const slot = (slots[Math.floor(at * 10)] ??= {});
      slot[comm] = (slot[comm] ?? 0) + 1;
    }
    const names = Object.entries(totals).sort((x, y) => y[1] - x[1]).slice(0, 14).map(([name]) => name);
    log('   ms ' + names.map((name) => name.slice(0, 11).padStart(12)).join(''));
    for (const [i, of] of slots.entries()) if (of) log(String(i * 100).padStart(5) + ' ' + names.map((name) => ((of[name] ?? 0) / 99.9).toFixed(2).padStart(12)).join(''));
    for (const [tid, {comm, first, last, n, symbols, by}] of Object.entries(threads).sort((x, y) => y[1].n - x[1].n).slice(0, 45)) {
      if (comm === 'idle') continue;
      log(`${tid} ${comm}: ${n} ms from ${(first * 1000).toFixed(0)} to ${(last * 1000).toFixed(0)}; ${Array.from({length: 20}, (_, i) => by[i] ?? 0).join(' ')}`);
      for (const [symbol, count] of Object.entries(symbols).sort((x, y) => y[1] - x[1]).slice(0, 9)) log(`      ${String(count).padStart(4)} ${symbol}`);
    }
    process.env.PROF = '/tmp/prof';
    await serveAll({variants: variants.slice(0, 1), rounds: 1, offset: 0, edits: 0, memory, onSample});
    for (const file of fs.readdirSync('/tmp/prof')) {
      const text = gzipSync(fs.readFileSync(`/tmp/prof/${file}`), {level: 9}).toString('base64');
      for (let i = 0; i < text.length; i += 300) console.log(`PROF ${file} ${text.slice(i, i + 300)}`);
    }
    process.exit(0);
  }
  if (ssr) process.env.WAIT_PORT = '1';
  const all = {};
  await serveAll({variants, rounds: serve, offset: 0, edits, memory, onSample(id, {round, cold, warm}) {
    (all[id] ??= []).push({cold, warm});
    log(`${round} ${id}: cold ${cold.firstMs} ms ${cold.settledMB} MB; warm ${warm.firstMs} ms ${warm.settledMB} MB; template ${warm.templateMs}; code ${warm.codeMs}; after ${warm.afterMB} MB`);
  }});
  const mid = (list) => [...list].sort((a, b) => a - b)[list.length >> 1];
  for (const [id, list] of Object.entries(all)) {
    const of = (get) => mid(list.flatMap(get));
    log(`= ${id.padEnd(10)} cold ${of((s) => s.cold.firstMs)} ms ${of((s) => s.cold.settledMB)} MB; warm ${of((s) => s.warm.firstMs)} ms ${of((s) => s.warm.settledMB)} MB; template ${of((s) => s.warm.templateMs)} ms; code ${of((s) => s.warm.codeMs)} ms; after ${of((s) => s.warm.afterMB)} MB`);
  }
  process.exit(0);
}
if (libraries.length) {
  // `vite build` of one library at a time, in turns. Nothing is kept between two builds.
  sh(`cd ${DEMO} && npm install --no-save --force --no-audit --no-fund rolldown-plugin-dts@0.30.5`);
  const mid = (list) => [...list].sort((a, b) => a - b)[list.length >> 1];
  for (const name of libraries) {
    const root = `${DEMO}/libs/${name}`;
    fs.writeFileSync(`${root}/vite.config.race.mts`, `import {ngp} from '@push-based/vite-plugin-ngp';\nexport default {root: import.meta.dirname, cacheDir: '${DEMO}/node_modules/.vite/lib', plugins: [ngp({library: true, tsconfig: 'tsconfig.lib.json', inlineStyleLanguage: 'scss', typeChecker: 'tsrs'})]};\n`);
    const times = {};
    for (let i = 0; i <= libraryRuns; i++) for (const version of i % 2 ? [...versions].reverse() : versions) {
      fs.rmSync(installed, {recursive: true, force: true});
      fs.cpSync(`/tmp/dist-${version}`, installed, {recursive: true});
      engineOf(DEMO, version);
      fs.rmSync(`${DEMO}/dist`, {recursive: true, force: true});
      fs.rmSync(`${DEMO}/node_modules/.vite/lib`, {recursive: true, force: true});
      sh('sync; sleep 1');
      const from = performance.now();
      const child = spawn(process.execPath, [`${DEMO}/node_modules/vite/bin/vite.js`, 'build', '-c', 'vite.config.race.mts', '--outDir', `${DEMO}/dist`], {cwd: root, env: {...process.env, NO_COLOR: '1'}, stdio: ['ignore', 'pipe', 'pipe']});
      let output = '';
      child.stdout.on('data', (chunk) => (output += chunk));
      child.stderr.on('data', (chunk) => (output += chunk));
      let mb = 0;
      const sampler = setInterval(() => (mb = Math.max(mb, peak(child.pid))), 50);
      const code = await new Promise((resolve) => child.on('close', resolve));
      clearInterval(sampler);
      if (code) { log(output.slice(-3000)); process.exit(1); }
      if (i) (times[version] ??= []).push({s: (performance.now() - from) / 1000, mb});
      else log(`${name} ${version}: ${hash()}`);
    }
    for (const [version, runs] of Object.entries(times)) log(`= ${name.padEnd(14)} ${version.padEnd(6)} ${mid(runs.map((x) => x.s)).toFixed(2)} s (${runs.map((x) => x.s.toFixed(1)).join(' ')}), ${mid(runs.map((x) => x.mb)).toFixed(0)} MB`);
  }
  process.exit(0);
}
let last;
async function build(version, kind, count, flags = []) {
  fs.rmSync(installed, {recursive: true, force: true});
  fs.cpSync(`/tmp/dist-${version}`, installed, {recursive: true});
  engineOf(DEMO, version);
  fs.rmSync(`${DEMO}/dist`, {recursive: true, force: true});
  if (kind === 'full') fs.rmSync(`${DEMO}/node_modules/.vite/bench-${version}`, {recursive: true, force: true});
  const steps = '/tmp/steps.jsonl';
  fs.rmSync(steps, {force: true});
  sh('sync; sleep 2');
  const started = performance.now();
  const t0 = Number(process.hrtime.bigint()) / 1e9;
  const child = spawn(process.execPath, [...flags, `${DEMO}/node_modules/vite/bin/vite.js`, 'build', ...(server ? ['--ssr', 'src/main.server.ts'] : []), '-c', `vite.config.${version}.mts`], {cwd: app, env: {...process.env, NODE_OPTIONS: '--max-old-space-size=20480', BENCH_STEPS: steps, DEBUG: 'vite-plugin-ngp'}, stdio: ['ignore', 'pipe', 'pipe']});
  let output = '';
  child.stdout.on('data', (chunk) => (output += chunk));
  child.stderr.on('data', (chunk) => (output += chunk));
  let mb = 0;
  const sampler = setInterval(() => (mb = Math.max(mb, peak(child.pid))), 200);
  const code = await new Promise((resolve) => child.on('close', resolve));
  clearInterval(sampler);
  const s = (performance.now() - started) / 1000;
  const marks = fs.readFileSync(steps, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  const cpu = marks.at(-1).cpu;
  last = {t0, marks};
  log(`${version} ${kind}: ${s.toFixed(2)} s, ${cpu.toFixed(1)} s of processor time, ${mb.toFixed(0)} MB, exit ${code}, ${hash()}`);
  if (code || /is not a function|could not/.test(output)) { log(output.slice(-3000)); process.exit(1); }
  if (count) (samples[`${kind} ${version}`] ??= []).push({s, cpu, mb, marks});
}
if (watch) {
  // `vite build --watch`: the first build, then one rebuild per saved file. Twice each, in turns.
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const mid = (list) => [...list].sort((a, b) => a - b)[list.length >> 1];
  const times = {};
  let n = 0;
  for (const order of [versions, [...versions].reverse()]) for (const version of order) {
    fs.rmSync(installed, {recursive: true, force: true});
    fs.cpSync(`/tmp/dist-${version}`, installed, {recursive: true});
    engineOf(DEMO, version);
    fs.rmSync(`${DEMO}/dist`, {recursive: true, force: true});
    fs.rmSync(`${DEMO}/node_modules/.vite/bench-${version}`, {recursive: true, force: true});
    sh('sync; sleep 2');
    const config = `${app}/vite.config.${version}.watch.mts`;
    fs.writeFileSync(config, fs.readFileSync(`${app}/vite.config.${version}.mts`, 'utf8').replace('    steps(),\n', '').replace(/ssr: \{[^}]*\}/, 'ssr: false'));
    const vite = (...args) => spawn(process.execPath, [`${DEMO}/node_modules/vite/bin/vite.js`, 'build', ...args, '-c', config], {cwd: app, env: {...process.env, NO_COLOR: '1', NODE_OPTIONS: '--max-old-space-size=20480'}, stdio: ['ignore', 'pipe', 'pipe']});
    let output = '';
    let t = performance.now();
    const child = vite('--watch');
    child.stdout.on('data', (chunk) => (output += chunk));
    child.stderr.on('data', (chunk) => (output += chunk));
    // Seconds until the build is through, once nothing has been printed for 5 s: one save can start two.
    const built = async () => {
      const from = output.length;
      for (let length = from, at = performance.now(), end = 0; ; await sleep(20)) {
        if (output.length !== length) { length = output.length; at = performance.now(); if (/built in/.test(output.slice(from))) end ||= at; }
        if (child.exitCode !== null || /Build failed|error during/i.test(output.slice(from)) || performance.now() - t > 300_000) { log(output.slice(-3000)); process.exit(1); }
        if (end && performance.now() - at > 5000) return (end - t) / 1000;
      }
    };
    const rss = () => Number(/VmRSS:\s+(\d+)/.exec(fs.readFileSync(`/proc/${child.pid}/status`, 'utf8'))[1]) / 1024;
    const of = (times[version] ??= {first: [], template: [], code: [], idle: [], peak: []});
    of.first.push(await built());
    const state = {template: ++n, code: n};
    for (let i = 0; i <= watch; i++) for (const kind of ['template', 'code']) {
      state[kind] = ++n;
      t = performance.now();
      edit(DEMO, state);
      const s = await built();
      if (i) of[kind].push(s);
      of.idle.push(rss());
    }
    of.peak.push(peak(child.pid));
    const watched = hash();
    child.kill('SIGINT');
    await sleep(2000);
    fs.rmSync(`${DEMO}/node_modules/.vite/bench-${version}`, {recursive: true, force: true});
    const fresh = vite();
    fresh.stdout.resume();
    fresh.stderr.resume();
    await new Promise((resolve) => fresh.on('close', resolve));
    log(`${version}: first ${of.first.at(-1).toFixed(1)} s; template ${of.template.slice(-watch).map((x) => x.toFixed(1)).join(' ')}; code ${of.code.slice(-watch).map((x) => x.toFixed(1)).join(' ')}; peak ${of.peak.at(-1).toFixed(0)} MB; ${watched}, a fresh build ${hash()}`);
  }
  for (const [version, of] of Object.entries(times)) log(`= ${version.padEnd(8)} first ${mid(of.first).toFixed(1)} s, template ${mid(of.template).toFixed(1)} s, code ${mid(of.code).toFixed(1)} s, between builds ${mid(of.idle).toFixed(0)} MB, peak ${mid(of.peak).toFixed(0)} MB`);
  restore();
  process.exit(0);
}
for (let round = 0; round < full; round++) for (const version of round % 2 ? [...versions].reverse() : versions) await build(version, 'full', true);
for (let round = 0; round <= again; round++) {
  edit(DEMO, {template: round, code: round});
  for (const version of round % 2 ? [...versions].reverse() : versions) await build(version, 'again', round > 0);
}
if (native) {
  // Where the processor goes, by phase, over every thread: perf of the whole machine, which runs nothing else.
  sh('sudo apt-get update -qq && sudo apt-get install -y -qq linux-tools-common linux-tools-$(uname -r) strace >/dev/null 2>&1; sudo sysctl -qw kernel.perf_event_paranoid=-1 kernel.kptr_restrict=0');
  for (const [i, kind] of ['full', 'again'].entries()) {
    edit(DEMO, {template: 90 + i, code: 90 + i});
    const perf = spawn('sudo', ['perf', 'record', '-q', '-a', '-F', '199', '-k', 'CLOCK_MONOTONIC', '-o', '/tmp/perf.data'], {stdio: 'inherit'});
    await new Promise((resolve) => setTimeout(resolve, 1000));
    await build(versions[0], kind, false, ['--perf-basic-prof-only-functions']);
    sh('sudo pkill -INT perf; sleep 4; sudo chmod a+r /tmp/perf.data; sudo chown root /tmp/perf-*.map || true');
    const {t0, marks} = last;
    const at = (name) => t0 + marks.find(({step}) => step.startsWith(name)).at;
    for (const {step, at: when, cpu} of marks) log(`${kind} ${when.toFixed(1).padStart(5)} ${cpu.toFixed(1).padStart(6)} ${step}`);
    // Every sample, by second and thread name: 4 CPUs at 199 Hz are 796 samples a second.
    sh(`sudo perf script -i /tmp/perf.data -F comm,pid,tid,time,ip,sym,dso 2>/dev/null > /tmp/perf.txt`);
    const seconds = [];
    const symbols = {};
    const {createInterface} = await import('node:readline');
    let comm, second;
    for await (const line of createInterface({input: fs.createReadStream('/tmp/perf.txt')})) {
      const head = /^\s*(.+?)\s+(\d+)\/(\d+)\s+(\d+\.\d+):\s*(.*)$/.exec(line);
      if (!head) continue;
      comm = head[1];
      second = Math.floor(Number(head[4]) - t0);
      if (second < 0) continue;
      const symbol = head[5].replace(/^\s*[0-9a-f]+\s+/, '');
      const name = comm === 'swapper' ? 'idle' : /^(WorkerThread|node-V8Worker|node-MainThread|tsrs|checker|ng-analyze|rolldown|DartWorker|dart|esbuild|libuv|tokio)/.exec(comm)?.[1] ?? 'other';
      (seconds[second] ??= {})[name] = ((seconds[second] ??= {})[name] ?? 0) + 1;
      const key = symbol.replace(/\(.*\/([^/]+)\)$/, '($1)').replace(/0x[0-9a-f]+/, '');
      ((symbols[name] ??= {})[key] = (symbols[name][key] ?? 0) + 1);
    }
    const names = ['idle', 'WorkerThread', 'node-V8Worker', 'node-MainThread', 'ng-analyze', 'tsrs', 'checker', 'rolldown', 'DartWorker', 'dart', 'esbuild', 'libuv', 'tokio', 'other'];
    log(`== ${kind}: processors in use, by second`);
    log('   s ' + names.map((name) => name.slice(0, 8).padStart(9)).join(''));
    for (const [i, of] of seconds.entries()) if (of && i < marks.at(-1).at + 1) log(String(i).padStart(4) + ' ' + names.map((name) => ((of[name] ?? 0) / 199).toFixed(2).padStart(9)).join(''));
    for (const name of ['node-V8Worker', 'WorkerThread', 'node-MainThread', 'rolldown', 'tsrs', 'checker', 'ng-analyze']) {
      const all = Object.values(symbols[name] ?? {}).reduce((sum, n) => sum + n, 0);
      log(`-- ${kind}, ${name}: ${(all / 199).toFixed(1)} s`);
      log(Object.entries(symbols[name] ?? {}).sort((x, y) => y[1] - x[1]).slice(0, 40).map(([symbol, n]) => `${(n / 199).toFixed(2).padStart(6)} ${symbol.slice(0, 150)}`).join('\n'));
    }
  }
  sh(`rm -rf ${DEMO}/dist; cd ${app} && strace -f -c -o /tmp/strace.txt ${process.execPath} ${DEMO}/node_modules/vite/bin/vite.js build -c vite.config.${versions[0]}.mts > /dev/null 2>&1 || true`);
  log(sh('head -24 /tmp/strace.txt'));
}
restore();
const median = (list) => [...list].sort((a, b) => a - b)[list.length >> 1];
for (const [name, list] of Object.entries(samples)) {
  log(`= ${name.padEnd(20)} ${median(list.map((x) => x.s)).toFixed(2)} s (${list.map((x) => x.s.toFixed(1)).join(' ')}), ${median(list.map((x) => x.cpu)).toFixed(1)} s of processor time, ${median(list.map((x) => x.mb)).toFixed(0)} MB`);
  if (name.startsWith('again')) for (const [i, {step}] of list[0].marks.entries()) log(`     ${median(list.map((x) => x.marks[i]?.at ?? 0)).toFixed(1).padStart(5)} ${median(list.map((x) => x.marks[i]?.cpu ?? 0)).toFixed(1).padStart(6)} ${step}`);
}
