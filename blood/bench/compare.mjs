// Compares engines on compile.mjs, taking turns so that a busy machine slows all of them. It gives the fastest pass, and
// on macOS the instructions of the whole process, which other programs hardly change.
//
//   node compare.mjs <app folder> <rounds> <name>=<ng_fullsend.node>...
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const [app, rounds, ...engines] = process.argv.slice(2);
const script = fileURLToPath(new URL('compile.mjs', import.meta.url));
const variants = engines.map((engine) => engine.split('='));
for (const threads of ['1', '4']) {
  const results = new Map(variants.map(([name]) => [name, []]));
  for (let round = 0; round < Number(rounds); round++) {
    for (let i = 0; i < variants.length; i++) {
      const [name, engine] = variants[(i + round) % variants.length];
      const passes = threads === '1' ? '5' : '10';
      const [command, ...prefix] = process.platform === 'darwin' ? ['/usr/bin/time', '-l', process.execPath] : [process.execPath];
      const run = spawnSync(command, [...prefix, script, engine, app, passes], {env: {...process.env, NGP_FULLSEND_THREADS: threads}, encoding: 'utf8'});
      if (run.status !== 0) throw new Error(`${name}: ${run.signal ?? run.status}\n${run.stderr}`);
      results.get(name).push({...JSON.parse(run.stdout), instructions: Number(/(\d+)\s+instructions retired/.exec(run.stderr)?.[1] ?? NaN) / 1e9});
    }
  }
  const best = (name, key) => Math.min(...results.get(name).map((result) => result[key]));
  const change = (name, key) => `${(((best(name, key) - best(variants[0][0], key)) / best(variants[0][0], key)) * 100).toFixed(1).padStart(6)}%`;
  for (const [name] of variants) {
    console.log(
      `${threads} thread${threads === '1' ? ' ' : 's'}  ${name.padEnd(14)} ${best(name, 'best').toFixed(0).padStart(5)} ms ${change(name, 'best')}   ${best(name, 'instructions').toFixed(1).padStart(6)} G instructions ${change(name, 'instructions')}   peak ${best(name, 'peakMB').toFixed(0)} MB`,
    );
  }
}
