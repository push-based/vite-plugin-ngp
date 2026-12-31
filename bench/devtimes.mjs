// THROWAWAY: devtimes.mjs <demo> <config> [cold] [warm]: when each step of a dev server start is done, in ms since its process started.
import {spawn} from 'node:child_process'; import * as fs from 'node:fs'; import * as http from 'node:http';
const [demo, config, cold = '2', warm = '6'] = process.argv.slice(2); const app = `${demo}/apps/marketplace`, dist = fs.realpathSync(`${demo}/node_modules/@push-based/vite-plugin-ngp`) + '/dist';
const M = (name) => `console.error('MARK ${name} '+Math.round(performance.now()));`;
const patch = (file, pairs) => { const at = `${dist}/${file}`; if (!fs.existsSync(at + '.orig')) fs.copyFileSync(at, at + '.orig'); let s = fs.readFileSync(at + '.orig', 'utf8'); for (const [a, b] of pairs) { if (s.split(a).length !== 2) throw Error(`${file}: ${s.split(a).length - 1} of ${a}`); s = s.replace(a, () => b); } fs.writeFileSync(at, s); };
patch('compiler.js', [
  ['const { api, binding } = await loadNgp(options.toolchainDir, options.engine);', `${M('create')} program?.read.then(()=>{${M('read')}}); const { api, binding } = await loadNgp(options.toolchainDir, options.engine);${M('loadNgp')}`],
  [': api.createAnalyzer(options.analyzerTsconfig, {', `: ((x)=>{${M('analyzerCall')} x.then(()=>{${M('analyzer')}}); return x;})(api.createAnalyzer(options.analyzerTsconfig, {`],
  ['backend: options.engine,\n                    ...binding,\n                }),', 'backend: options.engine,\n                    ...binding,\n                })),'],
  ...(fs.readFileSync(`${dist}/compiler.js`,'utf8').includes('toolchain: toolchainId(options.toolchainDir),') ? [['toolchain: toolchainId(options.toolchainDir),', `toolchain: await (async()=>{${M('identity')} const x=toolchainId(options.toolchainDir);${M('toolchainId')} return x;})(),`]] : [['toolchain: await toolchainId(options.toolchainDir),', `toolchain: await (async()=>{${M('identity')} const x=await toolchainId(options.toolchainDir);${M('toolchainId')} return x;})(),`]]),
  ['        return compiler;\n', `${M('open')}return compiler;\n`],
]);
patch('kept-session.js', [['this.restored = this.restore();', `this.restored = this.restore(); this.atStart.then(()=>{${M('closures')}}); this.restored.then(()=>{${M('restored')}});`]]);
const agent = new http.Agent({keepAlive: true, maxSockets: 48});
const get = (url, accept = '*/*') => new Promise((done, failed) => http.get(url, {agent, headers: {accept}}, (response) => { let body = ''; response.setEncoding('utf8'); response.on('data', (chunk) => (body += chunk)); response.on('end', () => done({code: response.statusCode, body, type: response.headers['content-type'] ?? ''})); }).on('error', failed));
async function start(name, isWarm) {
  const cache = `${demo}/node_modules/.vite-devtimes`; if (!isWarm) { fs.rmSync(cache, {recursive: true, force: true}); fs.rmSync(`${demo}/node_modules/.vite-ngp`, {recursive: true, force: true}); }
  const started = performance.now(), at = () => Math.round(performance.now() - started);
  const child = spawn(process.execPath, [`${demo}/node_modules/vite/bin/vite.js`, '-c', config, '--port', '4517', '--strictPort', '--host', '127.0.0.1'], {cwd: app, env: {...process.env, CACHE_DIR: cache}, stdio: ['ignore', 'pipe', 'pipe']});
  let out = '', listening = 0; const add = (c) => { out += c; if (!listening && /ready in/.test(out)) listening = at(); }; child.stdout.on('data', add); child.stderr.on('data', add);
  const base = 'http://127.0.0.1:4517'; let html; for (;;) { try { html = await get(base + '/', 'text/html'); if (html.code === 200) break; } catch {} await new Promise((r) => setTimeout(r, 10)); if (child.exitCode !== null) { console.log(out); return; } }
  const shown = at(), seen = new Set(), jobs = [], times = []; let bad = 0;
  const visit = (url) => { if (seen.has(url)) return; seen.add(url); jobs.push(get(base + url).then((r) => { times.push([at(), url]); if (r.code >= 400) { bad++; return; } if (/javascript/.test(r.type)) for (const m of r.body.matchAll(/(?:\bfrom\s*|\bimport\s*)"((?:\/|\.)[^"\n]+)"/g)) { const to = new URL(m[1], base + url); visit(to.pathname + to.search); } }, () => bad++)); };
  for (const m of html.body.matchAll(/<script[^>]*src="([^"]+)"/g)) visit(new URL(m[1], base).pathname + new URL(m[1], base).search); for (const m of html.body.matchAll(/import\s*(?:[\w{}*\s,$]+from\s*)?["'](\/[^"']+)["']/g)) visit(m[1]);
  for (let i = 0; i < jobs.length; i++) await jobs[i]; times.sort((a, b) => a[0] - b[0]);
  const main = times.find(([, u]) => u.includes('/src/main.ts'))?.[0], end = at();
  console.log(`${name}: ${[...out.matchAll(/MARK (\S+) (\d+)/g)].map((m) => `${m[1]} ${m[2]}`).join(' ')} | ready ${listening} html ${shown} main.ts ${main} 10% ${times[times.length / 10 | 0][0]} all ${end} (${seen.size}, ${bad} bad)`);
  await new Promise((r) => setTimeout(r, isWarm ? 1500 : 9000)); child.kill('SIGINT'); await new Promise((r) => (child.exitCode !== null ? r() : child.on('exit', r)));
}
for (let i = 0; i < +cold; i++) await start('cold', false); for (let i = 0; i < +warm; i++) await start('warm', true);
for (const f of ['compiler.js', 'kept-session.js']) fs.renameSync(`${dist}/${f}.orig`, `${dist}/${f}`);
process.exit(0);
