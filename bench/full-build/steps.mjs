// A Vite plugin that notes when each step of a build is reached, and how much processor time the
// build has used by then, on all of its threads. run.mjs puts it in the configs it writes. With
// BENCH_STEPS, a build adds its steps to that file, a line of JSON each.
import * as fs from 'node:fs';

const file = process.env.BENCH_STEPS;

export function note(step) {
  if (!file) return;
  const {user, system} = process.cpuUsage();
  const {rss} = process.memoryUsage();
  fs.appendFileSync(file, JSON.stringify({step, at: performance.now() / 1000, cpu: (user + system) / 1e6, rssMB: Math.round(rss / 2 ** 20)}) + '\n');
}

export function steps() {
  const hook = (step, order) => ({order, sequential: true, handler() { note(`${this.environment.name} ${step}`); }});
  // What the compiler reports of its own steps goes to stderr with DEBUG, a line per module with it.
  const write = process.stderr.write;
  process.stderr.write = function (chunk, ...rest) {
    const text = String(chunk);
    if (!text.startsWith('vite-plugin-ngp ')) return write.call(this, chunk, ...rest);
    const step = /^vite-plugin-ngp ahead: (.*) at [\d.]+ s\n$/.exec(text)?.[1];
    if (step) note(step);
    return true;
  };
  return [
    {name: 'bench:steps-first', enforce: 'pre', buildStart: hook('starts', 'pre'), renderStart: hook('bundled', 'pre'), generateBundle: hook('rendered', 'pre'), writeBundle: hook('wrote', 'pre'), closeBundle: hook('closes', 'pre')},
    {name: 'bench:steps-last', enforce: 'post', renderStart: hook('starts rendering', 'post'), generateBundle: hook('ready to write', 'post'), closeBundle: hook('done', 'post')},
  ];
}
