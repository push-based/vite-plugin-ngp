// Where a build that follows another one spends its time, on a CI runner: `perf` of every thread, the
// CPU profile of Node's threads, and the steps. Nothing changed between the builds.
import {spawnSync} from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

// Or what isn't written yet is lost when run.mjs exits.
const log = (...list) => fs.writeSync(1, list.join(' ') + '\n');
const sh = (command, options = {}) => spawnSync('bash', ['-c', command], {encoding: 'utf8', maxBuffer: 2 ** 28, ...options});

/** `full`: each build starts with no cache. */
export function profileRebuild({root, full = false}) {
  const app = path.join(root, 'apps/marketplace');
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'perf-'));
  const config = fs.readFileSync(path.join(app, 'vite.config.mts'), 'utf8')
    .replace("'node_modules/.vite/marketplace'", "'node_modules/.vite/rebuild-prof'")
    .replace("'dist/apps/marketplace'", "'dist/rebuild-prof'")
    .replace('    ngp({', `    steps(), ngp({ `);
  fs.writeFileSync(path.join(app, 'vite.config.prof.mts'), `import { steps } from '${path.join(import.meta.dirname, 'steps.mjs')}';\n${config}`);
  const vite = path.join(root, 'node_modules/vite/bin/vite.js');
  const build = (name, {before = '', node = '', env = {}} = {}) => {
    fs.rmSync(path.join(root, 'dist/rebuild-prof'), {recursive: true, force: true});
    if (full) fs.rmSync(path.join(root, 'node_modules/.vite/rebuild-prof'), {recursive: true, force: true});
    const started = performance.now();
    const run = sh(`TIMEFORMAT="spent %U user %S system"; time ${before} node ${node} ${vite} build --config vite.config.prof.mts`, {cwd: app, env: {...process.env, NO_COLOR: '1', DEBUG: 'vite-plugin-ngp', ...env}});
    log(`PROF ${name}: ${((performance.now() - started) / 1000).toFixed(1)} s, exit ${run.status}, ${run.stderr.match(/spent .*/)?.[0]}`);
    if (run.status) log(run.stdout.slice(-3000), run.stderr.slice(-3000));
  };
  const lines = (title, text, count) => log(`\n=== ${title}\n${text.split('\n').filter((line) => line.trim() && !line.startsWith('#')).slice(0, count).join('\n')}`);
  log(sh('sudo apt-get install -y linux-tools-$(uname -r) linux-tools-common 2>&1 | tail -1; sudo sysctl -w kernel.perf_event_paranoid=-1 kernel.kptr_restrict=0; perf --version').stdout);
  build('first');
  build('again');
  for (let i = 0; i < 1; i++) {
    const steps = path.join(temp, `steps-${i}`);
    build('steps', {env: {BENCH_STEPS: steps}});
    let last = {at: 0, cpu: 0};
    for (const line of fs.readFileSync(steps, 'utf8').trim().split('\n').map((line) => JSON.parse(line))) {
      log(`${line.at.toFixed(1).padStart(6)} s +${(line.at - last.at).toFixed(1).padStart(4)} ${((line.cpu - last.cpu) / Math.max(0.001, line.at - last.at)).toFixed(1).padStart(4)} cores ${String(line.rssMB).padStart(5)} MB  ${line.step}`);
      last = line;
    }
  }
  const data = path.join(temp, 'perf.data');
  build('perf', {before: `perf record -F 199 -o ${data} --`});
  const report = (args) => sh(`perf report -i ${data} --stdio ${args} 2>/dev/null`).stdout;
  lines('by thread', report('--no-children --sort comm'), 20);
  lines('by thread and library', report('--no-children --sort comm,dso'), 40);
  lines('functions of Node', report('--no-children --comm node-MainThread,node-V8Worker,WorkerThread --sort comm,symbol'), 60);
  lines('kernel', report('--no-children --dso "[kernel.kallsyms]" --sort symbol'), 30);
  const profiles = path.join(temp, 'cpu');
  build('node', {node: `--cpu-prof --cpu-prof-dir ${profiles}`});
  log(sh(`node ${path.join(import.meta.dirname, 'profile.mjs')} ${profiles} 45`).stdout);
}
