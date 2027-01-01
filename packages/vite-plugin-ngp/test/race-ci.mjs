import assert from 'node:assert/strict';
import {APP, Page, keep, open, openServer, restoreApp, save, writeApp, at, cache, servedAsKept} from './session-app.mjs';
import {ServerActivity} from '../dist/type-check.js';
import fs from 'node:fs';
writeApp();
await new Promise(r=>setTimeout(r,100));
const first = await open({cache: cache(), activity: new ServerActivity(1000)});
await keep(first); first.close();
const EDITS2 = [['src/word.ts', APP['src/word.ts'].replace('hello', 'bye')], ['src/item.ts', APP['src/item.ts'].replace('x-item', 'y-item')], ['src/card.ts', APP['src/card.ts'].replaceAll('size', 'width')], ['src/more.module.ts', APP['src/more.module.ts'].replace('[More]', '[More, Rest]')], ['src/list.html', APP['src/list.html'] + '<x-item [name]="names[0]" />'], ['src/word.ts', APP['src/word.ts'].replace('hello', 'bye')]];
const want = [];
for (const [file, text] of EDITS2) { save(file, text); const fresh = await open(); want.push(await (await new Page(fresh).load()).contents()); fresh.close(); restoreApp(); }
await new Promise((r) => setTimeout(r, 200));
const end = Date.now() + Number(process.argv[2]) * 1000;
let n = 0, bad = 0;
while (Date.now() < end) {
  const ticks = Math.floor(Math.random() * (Math.random() < 0.7 ? 40 : 150));
  const compiler = await openServer();
  const log=[]; const t0=performance.now();
  try {
    const page = new Page(compiler);
    const T = compiler.transform.bind(compiler);
    compiler.transform = async (f, c) => { const r = await T(f, c); if (f.endsWith('item.ts')) log.push(`${(performance.now()-t0).toFixed(1)} item -> ${/(hello|bye)!/.exec(r.code)?.[1]} cached=${r.cached}`); return r; };
    const C = compiler.comesOutAs.bind(compiler);
    compiler.comesOutAs = async (m) => { const r = await C(m); log.push(`${(performance.now()-t0).toFixed(1)} comesOutAs ${m.file.split('/').pop()} ${r}`); return r; };
    const D = compiler.dropChanged.bind(compiler);
    compiler.dropChanged = async (f, i) => { log.push(`${(performance.now()-t0).toFixed(1)} dropChanged ${f.split('/').pop()} inv=${i.map(x=>x.split('/').pop())} served=${servedAsKept(compiler)}`); const r = await D(f, i); log.push(`${(performance.now()-t0).toFixed(1)} dropped -> ${r.map(x=>x.split('/').pop())}`); return r; };
    const now = () => (performance.now()-t0).toFixed(1); const isNew = (x) => /names\[0\]|'x-item',2|bye!/.test(typeof x === 'string' ? x : JSON.stringify(x ?? null));
    const watch = (o, k, show, on = /./) => { const m = o[k]; if (!m) return; let id = 0; o[k] = async (...a) => { const n = ++id; const name = String(a[0]?.file ?? a[0]).split('/').pop(); const mine = on.test(name); if (mine) log.push(`${now()} ${k}#${n} ${name} starts ${a.slice(1).map(isNew)}`); const r = await m.apply(o, a); if (mine) log.push(`${now()} ${k}#${n} ${name} -> ${show(r)}`); return r; }; };
    const some = /list.ts|item.ts/;
    watch(compiler, 'cacheKey', (r) => String(r).slice(-8), some); watch(compiler, 'compile', (r) => isNew(r.code), some); watch(compiler, 'update', (r) => r.stale.map((f) => f.split('/').pop()) + ' previous ' + JSON.stringify(r.previous?.slice(0, 40)));
    watch(compiler, 'askFor', isNew, some); watch(compiler, 'takeKept', (r) => r && 'taken', some); watch(compiler, 'affected', (r) => r.map((f) => f.split('/').pop())); watch(compiler, 'changedBy', String);
    if (compiler.session) { watch(compiler.session, 'changedBy', (r) => r.map((m) => m.file.split('/').pop())); const {analyzer: an} = compiler.session.options; compiler.session.options.analyzer = new Proxy(an, {get(target, key) { const m = target[key]; if (key !== 'closures') return typeof m === 'function' ? m.bind(target) : m; return async (...a) => { log.push(`${now()} closures asked`); const r = await m.apply(target, a); log.push(`${now()} closures item ${r?.get(at('src/item.ts'))?.slice(0, 8)}`); return r; }; }}); watch(compiler.session, 'wasTrusted', String); }
    const share = Math.random() < 0.6 ? 0 : Math.random();
    if (compiler.session) { await compiler.session.restored; for (const key of [...compiler.session.modules.keys()]) if (Math.random() < share) { compiler.session.modules.delete(key); log.push('not kept ' + key.split('/').pop()); } }
    const loading = page.load();
    for (let i = 0; i < ticks; i++) await new Promise((r) => setImmediate(r));
    const which = Math.random() < 0.6 ? 0 : Math.floor(Math.random() * EDITS2.length); log.push(`${(performance.now()-t0).toFixed(1)} EDIT ${EDITS2[which][0]}`);
    const stale = await page.edit(...EDITS2[which]);
    log.push(`${(performance.now()-t0).toFixed(1)} stale ${stale}`);
    await loading;
    await page.load(stale);
    n++;
    const got = await page.contents(); let why; try { assert.deepEqual(got, want[which]); } catch (e) { why = e.message.split('\n').filter((l) => /^[+-]/.test(l)).slice(0, 8).join('\n    '); }
    if (why) { log.push(why); bad++; console.log(`BAD ticks=${ticks}\n  ` + log.join('\n  ')); }
  } finally { compiler.close(); restoreApp(); }
}
console.log(`runs ${n} bad ${bad}`);
fs.rmSync(at(''), {recursive: true, force: true});
