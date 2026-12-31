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
const {versions, full = 1, again = 9, serve = 0, edits = 10} = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, 'racedemo.json'), 'utf8'));
const sh = (line, cwd = ROOT) => execFileSync('bash', ['-c', line], {cwd, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'inherit']}).trimEnd();
const log = (text) => console.log(String(text).split('\n').map((line) => `RACE ${line}`).join('\n'));

for (const version of versions) {
  fs.rmSync(path.join(PLUGIN, 'src'), {recursive: true, force: true});
  fs.cpSync(path.join(import.meta.dirname, 'ab', version, 'src'), path.join(PLUGIN, 'src'), {recursive: true});
  fs.rmSync(path.join(PLUGIN, 'dist'), {recursive: true, force: true});
  sh('pnpm build');
  fs.rmSync(`/tmp/dist-${version}`, {recursive: true, force: true});
  fs.cpSync(path.join(PLUGIN, 'dist'), `/tmp/dist-${version}`, {recursive: true});
}
sh('mkdir -p packed && node toolchain/bundle.mjs --host-only && cd packages/vite-plugin-ngp && npm pack --ignore-scripts --pack-destination ../../packed && mv ../../packed/*.tgz ../../packed/plugin.tgz');
log(sh(`mkdir -p ${DEMO} && cd ${DEMO} && git init -q && node ${ROOT}/bench/full-build/pin.mjs ${DEMO} ${ROOT}/packed/plugin.tgz && npm install --force --no-audit --no-fund 2>&1 | tail -1`));
const app = `${DEMO}/apps/marketplace`;
const installed = `${DEMO}/node_modules/@push-based/vite-plugin-ngp/dist`;
for (const version of versions) {
  let config = fs.readFileSync(`${app}/vite.config.mts`, 'utf8');
  config = config.replace("'node_modules/.vite/marketplace'", `'node_modules/.vite/bench-${version}'`).replace('    ngp({', "    steps(),\n    ngp({ typeChecker: 'tsrs', ");
  fs.writeFileSync(`${app}/vite.config.${version}.mts`, `import { steps } from ${JSON.stringify(path.join(ROOT, 'bench/full-build/steps.mjs'))};\n${config}`);
}
const peak = (pid) => { try { return Number(/VmHWM:\s+(\d+)/.exec(fs.readFileSync(`/proc/${pid}/status`, 'utf8'))?.[1] ?? 0) / 1024; } catch { return 0; } };
function hash() {
  const hashes = createHash('sha256');
  const files = fs.readdirSync(`${DEMO}/dist`, {recursive: true, withFileTypes: true}).filter((entry) => entry.isFile() && /\.(m?js|css|html)$/.test(entry.name)).map((entry) => path.join(entry.parentPath, entry.name)).sort();
  for (const file of files) hashes.update(path.relative(DEMO, file)).update(fs.readFileSync(file));
  return `${files.length} files ${hashes.digest('hex').slice(0, 8)}`;
}
const samples = {};
if (serve) {
  const {serveAll} = await import('./full-build/serve.mjs');
  const variants = versions.map((id) => {
    const root = `/tmp/demo-${id}`;
    sh(`cp -a ${DEMO} ${root}`);
    const to = `${root}/node_modules/@push-based/vite-plugin-ngp/dist`;
    fs.rmSync(to, {recursive: true, force: true});
    fs.cpSync(`/tmp/dist-${id}`, to, {recursive: true});
    const config = fs.readFileSync(path.join(import.meta.dirname, 'full-build/vite.config.serve-ngp.mts'), 'utf8').replace('ngp({ ', "ngp({ typeChecker: 'tsrs', ");
    fs.writeFileSync(`${root}/apps/marketplace/vite.config.serve.mts`, config);
    return {id, root, app: `${root}/apps/marketplace`, config: 'vite.config.serve.mts'};
  });
  const memory = (pid) => {
    const rows = execFileSync('ps', ['-Ao', 'pid=,ppid=,rss='], {encoding: 'utf8'}).trim().split('\n').map((row) => row.trim().split(/\s+/).map(Number));
    return Math.round(rows.reduce((sum, [id, parent, rss]) => sum + (id === pid || parent === pid ? rss : 0), 0) / 1024);
  };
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
async function build(version, kind, count, flags = []) {
  fs.rmSync(installed, {recursive: true, force: true});
  fs.cpSync(`/tmp/dist-${version}`, installed, {recursive: true});
  fs.rmSync(`${DEMO}/dist`, {recursive: true, force: true});
  if (kind === 'full') fs.rmSync(`${DEMO}/node_modules/.vite/bench-${version}`, {recursive: true, force: true});
  const steps = '/tmp/steps.jsonl';
  fs.rmSync(steps, {force: true});
  sh('sync; sleep 2');
  const started = performance.now();
  const child = spawn(process.execPath, [...flags, `${DEMO}/node_modules/vite/bin/vite.js`, 'build', '-c', `vite.config.${version}.mts`], {cwd: app, env: {...process.env, NODE_OPTIONS: '--max-old-space-size=20480', BENCH_STEPS: steps, DEBUG: 'vite-plugin-ngp'}, stdio: ['ignore', 'pipe', 'pipe']});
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
  log(`${version} ${kind}: ${s.toFixed(2)} s, ${cpu.toFixed(1)} s of processor time, ${mb.toFixed(0)} MB, exit ${code}, ${hash()}`);
  if (code) { log(output.slice(-3000)); process.exit(1); }
  if (count) (samples[`${kind} ${version}`] ??= []).push({s, cpu, mb, marks});
}
for (let round = 0; round < full; round++) for (const version of round % 2 ? [...versions].reverse() : versions) await build(version, 'full', true);
for (let round = 0; round <= again; round++) {
  edit(DEMO, {template: round, code: round});
  for (const version of round % 2 ? [...versions].reverse() : versions) await build(version, 'again', round > 0);
}
edit(DEMO, {template: 90, code: 90});
await build(versions[0], 'profiled', true, ['--cpu-prof', '--cpu-prof-interval=500', '--cpu-prof-dir=/tmp/bprof']);
const marks = samples[`profiled ${versions[0]}`][0].marks;
for (const {step, at, cpu} of marks) log(`${at.toFixed(1)} ${cpu.toFixed(1)} ${step}`);
const file = fs.readdirSync('/tmp/bprof').map((name) => `/tmp/bprof/${name}`).sort((a, b) => fs.statSync(b).size - fs.statSync(a).size)[0];
for (let i = 1; i < marks.length; i++) if (marks[i].at - marks[i - 1].at > 0.5) { log(`== ${marks[i - 1].step} -> ${marks[i].step}`); log(sh(`node ${ROOT}/bench/range.mjs ${file} ${marks[i - 1].at * 1000} ${marks[i].at * 1000} 14`)); }
for (let t = 0; t < marks.at(-1).at; t++) log(`${t} s: ${sh(`node ${ROOT}/bench/range.mjs ${file} ${t * 1000} ${t * 1000 + 1000} 5`).split('\n').slice(1).map((l) => l.slice(0, 60).trim()).join(' | ')}`);
restore();
const median = (list) => [...list].sort((a, b) => a - b)[list.length >> 1];
for (const [name, list] of Object.entries(samples)) {
  log(`= ${name.padEnd(20)} ${median(list.map((x) => x.s)).toFixed(2)} s (${list.map((x) => x.s.toFixed(1)).join(' ')}), ${median(list.map((x) => x.cpu)).toFixed(1)} s of processor time, ${median(list.map((x) => x.mb)).toFixed(0)} MB`);
  if (name.startsWith('again')) for (const [i, {step}] of list[0].marks.entries()) log(`     ${median(list.map((x) => x.marks[i]?.at ?? 0)).toFixed(1).padStart(5)} ${median(list.map((x) => x.marks[i]?.cpu ?? 0)).toFixed(1).padStart(6)} ${step}`);
}
