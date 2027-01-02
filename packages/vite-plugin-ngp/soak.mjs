import {spawn, spawnSync} from 'node:child_process'; import fs from 'node:fs'; import path from 'node:path'; import {createRequire} from 'node:module';
let bad = 0; const at = path.join(import.meta.dirname, 'test/.tmp');
for (let i = 1; i <= 4; i++) {
  const r = spawnSync(process.execPath, ['--test', 'test/**/*.test.mjs'], {encoding: 'utf8', maxBuffer: 1 << 30});
  const out = r.stdout;
  console.log(`SOAK ${i} exit ${r.status}`, out.split('\n').filter((l) => /^ℹ (pass|fail|duration)/.test(l)).join(' '));
  if (r.status) { bad++; const at = out.indexOf('failing tests:'); console.log(out.slice(at).split('\n').slice(0, 160).join('\n')); }
}
fs.mkdirSync(at, {recursive: true});
for (const f of fs.readdirSync('soak')) fs.copyFileSync(path.join('soak', f), path.join(at, f.replace('.txt', '.mjs')));
const {NGP_TOOLCHAIN = path.resolve('../../toolchain/out')} = process.env;
const run = (args, env = {}) => new Promise((done) => { const t = Date.now(); let out = ''; const p = spawn('timeout', ['600', process.execPath, ...args], {cwd: at, env: {...process.env, NGP_TOOLCHAIN, ...env}}); p.stdout.on('data', (d) => (out += d)); p.stderr.on('data', (d) => (out += d)); p.on('close', (code) => { const wrong = /WRONG|DIFFERS|BAD|"bad":[1-9]/.test(out); if (code || wrong) bad++; console.log(`FUZZ ${args.join(' ')} exit ${code} ${((Date.now() - t) / 1000).toFixed(0)} s ${code || wrong ? 'LOOK' : 'ok'}\n${out.slice(code || wrong ? -4000 : -400)}`); done(); }); });
const jobs = [];
for (let s = 1; s <= 6; s++) jobs.push([['burst-serve.mjs', String(s * 1000 + 1), '8']], [['burst-serve.mjs', String(s * 2000 + 1), '6', 'types']], [['burst-serve.mjs', String(s * 3000 + 1), '5', 'bundled']], [['fuzz-serve.mjs', String(s * 41), '6']], [['fuzz-plugins.mjs', String(s * 43), '12']]);
for (let s = 1; s <= 6; s++) jobs.push([['burst-fuzz.mjs', String(s * 5000), '120'], s % 2 ? {TYPES: '1'} : {}]);
await Promise.all([1, 2].map(async () => { for (let j; (j = jobs.shift()); ) await run(...j); }));
console.log('SOAK bad', bad);
process.exit(bad ? 1 : 0);
