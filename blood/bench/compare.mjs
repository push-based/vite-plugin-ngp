// Compares engines on compile.mjs, taking turns so that a busy machine slows all of them.
//
//   node compare.mjs <app folder> <rounds> <name>=<ng_fullsend.node>...
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const [app, rounds, ...engines] = process.argv.slice(2);
const script = fileURLToPath(new URL('compile.mjs', import.meta.url));
const variants = engines.map((engine) => engine.split('='));
const median = (values) => [...values].sort((a, b) => a - b)[values.length >> 1];
for (const threads of ['1', '4']) {
  const results = new Map(variants.map(([name]) => [name, []]));
  for (let round = 0; round < Number(rounds); round++) {
    for (let i = 0; i < variants.length; i++) {
      const [name, engine] = variants[(i + round) % variants.length];
      const passes = threads === '1' ? '5' : '10';
      const out = execFileSync(process.execPath, [script, engine, app, passes], {env: {...process.env, NGP_FULLSEND_THREADS: threads}, encoding: 'utf8'});
      results.get(name).push(JSON.parse(out));
    }
  }
  const base = median(results.get(variants[0][0]).map((r) => r.median));
  for (const [name] of variants) {
    const all = results.get(name);
    const medians = all.map((r) => r.median);
    const ms = median(medians);
    console.log(
      `${threads} thread${threads === '1' ? ' ' : 's'}  ${name.padEnd(12)} ${ms.toFixed(0).padStart(5)} ms  (${Math.min(...medians).toFixed(0)} to ${Math.max(...medians).toFixed(0)})  ${(((ms - base) / base) * 100).toFixed(1).padStart(6)}%  peak ${median(all.map((r) => r.peakMB)).toFixed(0)} MB`,
    );
  }
}
