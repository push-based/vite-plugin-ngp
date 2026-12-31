// THROWAWAY: where the processor time of the large demo's repeated build goes, over every thread.
import {execFileSync, spawn} from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {edit, restore} from './full-build/edit.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const DEMO = '/tmp/demo';
const sh = (line, cwd = ROOT) => { try { return execFileSync('bash', ['-c', line], {cwd, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'pipe']}); } catch (error) { return `FAILED ${line}\n${error.stdout}${error.stderr}`.slice(0, 3000); } };
const log = (text) => console.log(String(text).split('\n').map((line) => `PERF ${line}`).join('\n'));

log(sh('sudo sysctl -w kernel.perf_event_paranoid=-1 kernel.kptr_restrict=0; which perf || (sudo apt-get update -qq; sudo apt-get install -y -qq linux-tools-common linux-tools-$(uname -r) linux-tools-azure) 2>&1 | tail -3; perf --version; which strace || sudo apt-get install -y -qq strace | tail -1'));
log(sh('mkdir -p packed && node toolchain/bundle.mjs --host-only | tail -3 && cd packages/vite-plugin-ngp && npm pack --ignore-scripts --pack-destination ../../packed | tail -1 && mv ../../packed/*.tgz ../../packed/plugin.tgz'));
log(sh(`mkdir -p ${DEMO} && cd ${DEMO} && git init -q && node ${ROOT}/bench/full-build/pin.mjs ${DEMO} ${ROOT}/packed/plugin.tgz && npm install --force --no-audit --no-fund 2>&1 | tail -3`));
const app = `${DEMO}/apps/marketplace`;
let config = fs.readFileSync(`${app}/vite.config.mts`, 'utf8');
config = `import { steps } from ${JSON.stringify(path.join(ROOT, 'bench/full-build/steps.mjs'))};\n${config.replace('    ngp({', "    steps(),\n    ngp({ typeChecker: 'tsrs', ")}`;
fs.writeFileSync(`${app}/vite.config.b.mts`, config);

/** One build. `wrap` puts a command in front of it, and `record` is the steps perf runs between. */
async function build(name, {record, wrap = [], node = []} = {}) {
  fs.rmSync(`${DEMO}/dist`, {recursive: true, force: true});
  const steps = '/tmp/steps.jsonl';
  fs.rmSync(steps, {force: true});
  const [command, ...args] = [...wrap, process.execPath, ...node, `${DEMO}/node_modules/vite/bin/vite.js`, 'build', '-c', 'vite.config.b.mts'];
  const started = performance.now();
  const child = spawn(command, args, {cwd: app, env: {...process.env, NODE_OPTIONS: '--max-old-space-size=12288', BENCH_STEPS: steps, DEBUG: 'vite-plugin-ngp'}, stdio: ['ignore', 'pipe', 'pipe']});
  let output = '';
  child.stdout.on('data', (chunk) => (output += chunk));
  child.stderr.on('data', (chunk) => (output += chunk));
  let perf = null;
  const data = `/tmp/perf-${name}.data`;
  const watch = record && setInterval(() => {
    const seen = fs.existsSync(steps) ? fs.readFileSync(steps, 'utf8') : '';
    if (!perf && seen.includes(`"${record[0]}"`)) perf = spawn('perf', ['record', '-a', '-g', '-F', '299', '-o', data], {stdio: 'ignore'});
    if (perf && !perf.stopped && seen.includes(`"${record[1]}"`)) perf.stopped = perf.kill('SIGINT');
  }, 50);
  const code = await new Promise((resolve) => child.on('close', resolve));
  clearInterval(watch);
  log(`== ${name}: ${((performance.now() - started) / 1000).toFixed(1)} s, exit ${code}`);
  if (code) log(output.slice(-3000));
  if (fs.existsSync(steps)) for (const line of fs.readFileSync(steps, 'utf8').trim().split('\n')) { const {step, at, cpu, rssMB} = JSON.parse(line); log(`${at.toFixed(1).padStart(6)} ${cpu.toFixed(1).padStart(6)} ${rssMB} ${step}`); }
  if (perf) {
    if (!perf.stopped) perf.kill('SIGINT');
    if (perf.exitCode === null) await new Promise((resolve) => perf.on('exit', resolve));
    const report = (title, args, lines) => log(`-- ${name}, ${title}\n${sh(`perf report -i ${data} --stdio --no-children -g none ${args} 2>/dev/null | grep -v "^#" | grep -v "^$" | head -${lines}`)}`);
    report('by binary', '--sort dso', 15);
    report('by thread and binary', '--sort comm,dso', 40);
    report('by symbol', '--sort dso,symbol', 70);
    log(`-- ${name}, kernel by what called it\n${sh(`perf report -i ${data} --stdio --children -g none --sort symbol --dso "[kernel.kallsyms]" 2>/dev/null | grep -E "sys_|do_user|page_fault" | head -40`)}`);
  }
}

await build('full');
edit(DEMO, {template: 0, code: 0});
await build('again');
edit(DEMO, {template: 1, code: 1});
await build('plain');
edit(DEMO, {template: 2, code: 2});
await build('client', {record: ['client starts', 'client done'], node: ['--perf-basic-prof']});
edit(DEMO, {template: 3, code: 3});
await build('server', {record: ['ssr starts', 'ssr done'], node: ['--perf-basic-prof']});
edit(DEMO, {template: 4, code: 4});
await build('calls', {wrap: ['strace', '-f', '-c', '-o', '/tmp/calls.txt']});
log(sh('head -40 /tmp/calls.txt'));
restore();
