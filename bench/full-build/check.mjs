// From a save until the dev server says what's wrong with it, and what the checker costs meanwhile:
// the edited files first (`edited`), or the whole app each time (`whole`), on both checkers.
import {execFileSync, spawn} from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';

const PORT = 4531;
const EDITS = 4;
const VARIANTS = [
  {id: 'tsgo, whole app', checker: 'tsgo', env: {NGP_RACE_WHOLE: '1'}},
  {id: 'tsgo, edited first', checker: 'tsgo'},
  {id: 'tsrs, whole app', checker: 'tsrs', env: {NGP_RACE_WHOLE: '1'}},
  {id: 'tsrs, edited first', checker: 'tsrs'},
];

/** Each makes an error and takes it back: in a method, in the template, and in the type of the class. */
const KINDS = {
  body: {file: 'ts', at: '    inject(Seo)', bad: (i) => `    const n: number = 'x${i}'; void n;\n`, good: (i) => `    const n: number = ${i}; void n;\n`},
  template: {file: 'html', at: '<h1', bad: (i) => `<p>{{ nope${i} }}</p>\n`, good: (i) => `<p>${i}</p>\n`},
  type: {file: 'ts', at: '  constructor()', bad: (i) => `  readonly made${i}: number = 'x';\n`, good: (i) => `  readonly made${i} = ${i};\n`},
};

const median = (list) => [...list].sort((a, b) => a - b)[list.length >> 1];

async function run({root, id, checker, env = {}}) {
  const page = path.join(root, 'libs/shell/start/src/lib/start-page/start-page');
  const original = {ts: fs.readFileSync(`${page}.ts`, 'utf8'), html: fs.readFileSync(`${page}.html`, 'utf8')};
  const app = path.join(root, 'apps/marketplace');
  const cache = path.join(root, 'node_modules/.vite/bench-check');
  fs.rmSync(cache, {recursive: true, force: true});
  const source = fs.readFileSync(path.join(import.meta.dirname, 'vite.config.serve-ngp.mts'), 'utf8');
  fs.writeFileSync(path.join(app, 'vite.config.bench-check.mts'), source.replace('ngp({ ', `ngp({ typeChecker: '${checker}', `));
  const server = spawn(process.execPath, [path.join(root, 'node_modules/vite/bin/vite.js'), '--config', 'vite.config.bench-check.mts', '--port', String(PORT), '--strictPort', '--host', '127.0.0.1'], {
    cwd: app,
    env: {...process.env, ...env, NO_COLOR: '1', CACHE_DIR: cache},
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  server.stdout.on('data', (chunk) => (log += chunk));
  server.stderr.on('data', (chunk) => (log += chunk));
  const closed = new Promise((resolve) => server.on('close', resolve));

  // Every checker the server starts: its processor time and memory, from /proc.
  const cpu = new Map();
  let peak = 0;
  let running = 0;
  const sample = () => {
    running = 0;
    let held = 0;
    for (const pid of fs.readdirSync('/proc').filter((name) => /^\d+$/.test(name))) {
      try {
        const command = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8');
        if (!command.includes(cache) || !/(tsc|tsgo|tsrs)[^/]*\0/.test(command)) continue;
        const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ').at(-1).split(' ');
        if (stat[0] === 'Z') continue;
        running++;
        cpu.set(pid, Math.max(cpu.get(pid) ?? 0, (Number(stat[11]) + Number(stat[12])) / 100));
        held += Number(stat[21]) * 4096 / 2 ** 20;
      } catch {
        // It ended meanwhile.
      }
    }
    peak = Math.max(peak, held);
  };
  const sampler = setInterval(sample, 20);
  const spent = () => [...cpu.values()].reduce((sum, seconds) => sum + seconds, 0);
  const quiet = async (ms) => {
    for (let since = Date.now(); Date.now() - since < ms; await sleep(20)) if (running) since = Date.now();
  };
  const says = async (pattern, from) => {
    for (const started = Date.now(); !pattern.test(log.slice(from)); await sleep(4)) {
      if (Date.now() - started > 90_000) throw new Error(`${id} never said ${pattern}:\n${log.slice(-3000)}`);
    }
    return performance.now();
  };
  try {
    while (!(await fetch(`http://127.0.0.1:${PORT}/`).then((response) => response.ok, () => false))) await sleep(20);
    await fetch(`http://127.0.0.1:${PORT}/@fs${page}.ts`).then((response) => response.text());
    // The first check says nothing when there's nothing wrong.
    for (const started = Date.now(); cpu.size === 0; await sleep(20)) if (Date.now() - started > 90_000) throw new Error(`${id} never checked:\n${log.slice(-3000)}`);
    await quiet(3000);
    const result = {first: {cpu: spent(), peak: Math.round(peak)}};
    for (const [kind, {file, at, bad, good}] of Object.entries(KINDS)) {
      const samples = [];
      if (original[file].split(at).length !== 2) throw new Error(`expected one ${at} in the start page`);
      // The first pair is told apart: the server has never seen this file edited.
      for (let i = 0; i <= EDITS; i++) {
        for (const [what, make, pattern] of [['shown', bad, /type-check: [1-9]\d* error/], ['gone', good, /type-check: no errors/]]) {
          cpu.clear();
          peak = 0;
          const from = log.length;
          const saved = performance.now();
          fs.writeFileSync(`${page}.${file}`, original[file].replace(at, () => make(i) + at));
          const ms = Math.round((await says(pattern, from)) - saved);
          await quiet(700);
          samples.push({what, isFirst: i === 0, ms, cpu: spent(), peak: Math.round(peak)});
        }
      }
      result[kind] = samples;
      const of = (what) => median(samples.filter((entry) => !entry.isFirst && entry.what === what).map((entry) => entry.ms));
      console.log(`${id}, ${kind}: first ${samples[0].ms} ms and ${samples[0].cpu.toFixed(2)} s, then shown after ${of('shown')} ms, gone after ${of('gone')}; ${median(samples.map((entry) => entry.cpu)).toFixed(2)} s of processor time, ${median(samples.map((entry) => entry.peak))} MB`);
      fs.writeFileSync(`${page}.${file}`, original[file]);
      await sleep(500);
      await quiet(1500);
    }
    return result;
  } finally {
    clearInterval(sampler);
    for (const [extension, text] of Object.entries(original)) fs.writeFileSync(`${page}.${extension}`, text);
    server.kill('SIGTERM');
    await Promise.race([closed, sleep(10_000).then(() => server.kill('SIGKILL'))]);
  }
}

export async function timeChecks({root, offset, out, more = {}}) {
  const checks = {};
  for (let n = 0; n < VARIANTS.length; n++) {
    const variant = VARIANTS[(n + offset) % VARIANTS.length];
    checks[variant.id] = await run({root, ...variant});
    if (out) fs.writeFileSync(out, JSON.stringify({...more, checks}, null, 2));
  }
}

/** The medians over all runners. */
export function reportChecks(results) {
  const rows = ['| | Edit | First error | Error shown | Error gone | Processor time | Checker memory |', '|---|---|---|---|---|---|---|'];
  for (const {id} of VARIANTS) {
    for (const kind of Object.keys(KINDS)) {
      const all = results.flatMap(({checks}) => checks?.[id]?.[kind] ?? []);
      const samples = all.filter((entry) => !entry.isFirst);
      const first = all.filter((entry) => entry.isFirst && entry.what === 'shown');
      if (!samples.length) continue;
      const of = (what) => samples.filter((entry) => entry.what === what).map((entry) => entry.ms);
      const perRunner = results.map(({checks}) => median((checks?.[id]?.[kind] ?? []).filter((entry) => !entry.isFirst && entry.what === 'shown').map((entry) => entry.ms)));
      rows.push(`| ${id} | ${kind} | ${median(first.map((entry) => entry.ms))} ms, ${median(first.map((entry) => entry.cpu)).toFixed(2)} s | ${median(of('shown'))} ms (${perRunner.join(', ')}) | ${median(of('gone'))} ms | ${median(samples.map((entry) => entry.cpu)).toFixed(2)} s | ${median(samples.map((entry) => entry.peak))} MB |`);
    }
  }
  return rows.join('\n');
}
