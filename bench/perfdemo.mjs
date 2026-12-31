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
process.exit(0);
/*
const agent = new http.Agent({keepAlive: true, maxSockets: 48});
const get = (url, accept = '*/*') => new Promise((done, failed) => http.get(url, {agent, headers: {accept}}, (response) => { let body = ''; response.setEncoding('utf8'); response.on('data', (chunk) => (body += chunk)); response.on('end', () => done({code: response.statusCode, to: response.headers.location, body, type: response.headers['content-type'] ?? ''})); }).on('error', failed));
async function start(name, {isWarm = false, wrap = [], node = []} = {}) {
  const cache = '/tmp/dev-cache';
  if (!isWarm) { fs.rmSync(cache, {recursive: true, force: true}); fs.rmSync(`${DEMO}/node_modules/.vite-ngp`, {recursive: true, force: true}); }
  const [command, ...args] = [...wrap, process.execPath, ...node, `${DEMO}/node_modules/vite/bin/vite.js`, '-c', 'vite.config.serve.mts', '--port', '4517', '--strictPort', '--host', '127.0.0.1'];
  const started = performance.now(); const at = () => (performance.now() - started).toFixed(0);
  const child = spawn(command, args, {cwd: app, env: {...process.env, CACHE_DIR: cache}, stdio: ['ignore', 'pipe', 'pipe']});
  let output = ''; child.stdout.on('data', (chunk) => (output += chunk)); child.stderr.on('data', (chunk) => (output += chunk));
  const base = 'http://127.0.0.1:4517'; let html;
  for (;;) { try { html = await get(base + '/', 'text/html'); if (html.code === 200) break; } catch {} await new Promise((done) => setTimeout(done, 20)); if (child.exitCode !== null) { log(output); return; } }
  const shown = at(); const seen = new Set(), jobs = [], times = []; let bad = 0;
  const visit = (url) => { if (seen.has(url)) return; seen.add(url); jobs.push(get(base + url).then((r) => { times.push([+at(), url]); if (r.code >= 400) { bad++; return; } if (/javascript/.test(r.type)) for (const m of r.body.matchAll(/(?:\bfrom\s*|\bimport\s*)"((?:\/|\.)[^"\n]+)"/g)) { const to = new URL(m[1], base + url); visit(to.pathname + to.search); } }, () => bad++)); };
  for (const m of html.body.matchAll(/<script[^>]*src="([^"]+)"/g)) visit(new URL(m[1], base).pathname + new URL(m[1], base).search);
  for (const m of html.body.matchAll(/import\s*(?:[\w{}*\s,$]+from\s*)?["'](\/[^"']+)["']/g)) visit(m[1]);
  for (let i = 0; i < jobs.length; i++) await jobs[i];
  times.sort((a, b) => a[0] - b[0]); const nth = (part) => times[Math.floor((times.length - 1) * part)][0];
  log(`== ${name}: html ${shown} ms, ${seen.size} modules by ${at()} ms, ${bad} bad; first ${times.slice(0, 4).map(([ms, url]) => `${ms} ${url.slice(-40)}`).join(', ')}; 10% ${nth(0.1)} 50% ${nth(0.5)} 90% ${nth(0.9)}`);
  await new Promise((done) => setTimeout(done, 12000));
  child.kill('SIGINT'); await new Promise((done) => (child.exitCode !== null ? done() : child.on('exit', done)));
}
for (let i = 0; i < 3; i++) await start(`cold ${i}`);
for (let i = 0; i < 3; i++) await start(`warm ${i}`, {isWarm: true});
fs.rmSync('/tmp/prof', {recursive: true, force: true});
await start('cold, profiled', {node: ['--cpu-prof', '--cpu-prof-dir=/tmp/prof']});
log(sh(`for f in $(ls -S /tmp/prof/* | head -1); do node ${ROOT}/bench/devtl.mjs $f 100 6000; done`));
fs.rmSync('/tmp/prof', {recursive: true, force: true});
await start('warm, profiled', {isWarm: true, node: ['--cpu-prof', '--cpu-prof-dir=/tmp/prof']});
log(sh(`for f in $(ls -S /tmp/prof/* | head -1); do node ${ROOT}/bench/devtl.mjs $f 100 4000; done`));
log(sh(`rm -f /tmp/read.record; perf record -g -F 999 -o /tmp/read.data env T=${engine} node ${ROOT}/bench/devread.mjs ${app}/tsconfig.app.json 6 2>&1 | tail -7; perf report -i /tmp/read.data --stdio --no-children -g none --sort dso 2>/dev/null | grep -v "^#" | grep -v "^$" | head -8; perf report -i /tmp/read.data --stdio --no-children -g none --sort dso,symbol 2>/dev/null | grep -v "^#" | grep -v "^$" | head -60`));

*/
