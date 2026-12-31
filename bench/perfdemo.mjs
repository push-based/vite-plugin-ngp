// THROWAWAY: where the time of the large demo's cold dev server start goes.
import {execFileSync, spawn} from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const PLUGIN = path.join(ROOT, 'packages/vite-plugin-ngp');
const DEMO = '/tmp/demo';
const VERSION = 'tip';
const sh = (line, cwd = ROOT) => { try { return execFileSync('bash', ['-c', line], {cwd, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'pipe']}).trimEnd(); } catch (error) { return `FAILED ${line}\n${error.stdout}${error.stderr}`.slice(-3000); } };
const log = (text) => console.log(String(text).split('\n').map((line) => `PERF ${line}`).join('\n'));
log(sh('sudo sysctl -w kernel.perf_event_paranoid=-1 kernel.kptr_restrict=0; which perf || (sudo apt-get update -qq; sudo apt-get install -y -qq linux-tools-common linux-tools-$(uname -r) linux-tools-azure) 2>&1 | tail -3; nproc; lscpu | grep "Model name"'));
fs.rmSync(path.join(PLUGIN, 'src'), {recursive: true, force: true});
fs.cpSync(path.join(import.meta.dirname, 'ab', VERSION, 'src'), path.join(PLUGIN, 'src'), {recursive: true});
log(sh('pnpm build | tail -1; mkdir -p packed && node toolchain/bundle.mjs --host-only | tail -1 && cd packages/vite-plugin-ngp && npm pack --ignore-scripts --pack-destination ../../packed | tail -1 && mv ../../packed/*.tgz ../../packed/plugin.tgz'));
log(sh(`mkdir -p ${DEMO} && cd ${DEMO} && git init -q && node ${ROOT}/bench/full-build/pin.mjs ${DEMO} ${ROOT}/packed/plugin.tgz && npm install --force --no-audit --no-fund 2>&1 | tail -1`));
const app = `${DEMO}/apps/marketplace`;
fs.writeFileSync(`${app}/vite.config.serve.mts`, fs.readFileSync(path.join(import.meta.dirname, 'full-build/vite.config.serve-ngp.mts'), 'utf8').replace('ngp({ ', "ngp({ typeChecker: 'tsrs', "));
const engine = sh(`find ${DEMO}/node_modules/@push-based/vite-plugin-ngp/ngp -name '*.node' | head -1`);
log(`engine ${engine}`);
const run = `T=${engine} node ${ROOT}/bench/devread.mjs ${app}/tsconfig.app.json`;
log(sh(run)); log(sh(run));
const report = (sort, lines) => sh(`perf report -i /tmp/read.data --stdio --no-children -g none --sort ${sort} 2>/dev/null | grep -v "^#" | grep -v "^$" | cut -c1-150 | head -${lines}`);
log(sh(`ONLY=warm N=8 T=${engine} perf record --call-graph dwarf,16384 -F 499 -o /tmp/read.data node ${ROOT}/bench/devread.mjs ${app}/tsconfig.app.json 2>&1 | tail -10`));
log(report('dso', 6)); log(report('dso,symbol', 60));
log('inclusive'); log(sh(`perf report -i /tmp/read.data --stdio --children -g none --sort symbol 2>/dev/null | grep -v "^#" | grep -v "^$" | grep -i "ngp_engine\\|resolver\\|sys_" | cut -c1-150 | head -50`));
