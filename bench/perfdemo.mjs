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
log(sh(`mkdir -p /tmp/pup && npm install --no-audit --no-fund --prefix /tmp/pup puppeteer-core@25.14.0 2>&1 | tail -1; node ${ROOT}/bench/devtimes.mjs ${DEMO} vite.config.serve.mts 1 4 2>&1`));
const profile = (what) => sh(`CHROME_PATH=/usr/bin/google-chrome node ${ROOT}/bench/editprof.mjs ${DEMO} /tmp/eprof 12 2>&1; node ${ROOT}/bench/busy.mjs /tmp/eprof/*`);
const text = profile(); log(text);
const blocks = text.split('\n').at(-1).trim().split('  ').map((block) => block.split('-').map(Number)).slice(-4);
for (const [from, to] of blocks) { log(`== ${from} to ${to}`); log(sh(`node ${ROOT}/bench/range.mjs /tmp/eprof/* ${from} ${to} 45`)); }
log(fs.readFileSync('/tmp/edit-res.json', 'utf8').replaceAll('],', '],\n').split('\n').filter((_, i) => i % 12 === 0).join('\n'));
