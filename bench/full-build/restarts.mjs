// A dev server that starts again with the cache of the last one: the processor time of it and of its
// checker until both are idle, and the checker's memory. With a check that goes on from the last one
// (`kept`) or a check of the whole app.
import {spawn} from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';

const PORT = 4541;
const ROUNDS = 3;
const VARIANTS = ['tsgo', 'tsrs'].flatMap((checker) => [
  {id: `${checker}, whole app`, name: `${checker}-whole`, checker, env: {NGP_RACE_WHOLE: '1'}},
  {id: `${checker}, kept`, name: `${checker}-kept`, checker},
]);
const KINDS = ['first', 'nothing', 'body'];
const median = (list) => [...list].sort((a, b) => a - b)[list.length >> 1];

async function start({app, root, name, page, env = {}}) {
  const started = performance.now();
  const server = spawn(process.execPath, [path.join(root, 'node_modules/vite/bin/vite.js'), '--config', `vite.config.restart-${name}.mts`, '--port', String(PORT), '--strictPort', '--host', '127.0.0.1'], {
    cwd: app,
    env: {...process.env, ...env, NO_COLOR: '1', CACHE_DIR: path.join(root, `node_modules/.vite/restart-${name}`)},
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  server.stdout.on('data', (chunk) => (log += chunk));
  server.stderr.on('data', (chunk) => (log += chunk));
  const closed = new Promise((resolve) => server.on('close', resolve));
  const cpu = {server: new Map(), checker: new Map()};
  let peak = 0;
  let last = 0;
  let busyAt = started;
  const sum = (of) => [...of.values()].reduce((total, seconds) => total + seconds, 0);
  const sample = () => {
    let held = 0;
    for (const pid of fs.readdirSync('/proc').filter((entry) => /^\d+$/.test(entry))) {
      try {
        const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ').at(-1).split(' ');
        const isServer = Number(pid) === server.pid;
        if (stat[0] === 'Z' || (!isServer && !/type-check\/(tsconfig|edited)\.json/.test(fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8')))) continue;
        cpu[isServer ? 'server' : 'checker'].set(pid, (Number(stat[11]) + Number(stat[12])) / 100);
        if (!isServer) held += (Number(stat[21]) * 4096) / 2 ** 20;
      } catch {
        // It ended meanwhile.
      }
    }
    peak = Math.max(peak, held);
    const now = sum(cpu.server) + sum(cpu.checker);
    if (now - last > 0.05) {
      last = now;
      busyAt = performance.now();
    }
  };
  try {
    while (!(await fetch(`http://127.0.0.1:${PORT}/`).then((response) => response.ok, () => false))) await sleep(20);
    await fetch(`http://127.0.0.1:${PORT}/@fs${page}.ts`).then((response) => response.text());
    for (sample(); performance.now() - busyAt < 4000; sample()) {
      if (performance.now() - started > 120_000) throw new Error(`never idle:\n${log.slice(-3000)}`);
      await sleep(50);
    }
    if (/type-check: [1-9]/.test(log)) throw new Error(log.slice(-3000));
    return {idle: (busyAt - started) / 1000, server: sum(cpu.server), checker: sum(cpu.checker), peak: Math.round(peak)};
  } finally {
    server.kill('SIGTERM');
    await Promise.race([closed, sleep(10_000).then(() => server.kill('SIGKILL'))]);
  }
}

export async function timeRestarts({root, offset, save}) {
  const app = path.join(root, 'apps/marketplace');
  const page = path.join(root, 'libs/shell/start/src/lib/start-page/start-page');
  const original = fs.readFileSync(`${page}.ts`, 'utf8');
  const at = '    inject(Seo)';
  if (original.split(at).length !== 2) throw new Error(`expected one ${at} in the start page`);
  const config = fs.readFileSync(path.join(import.meta.dirname, 'vite.config.serve-ngp.mts'), 'utf8');
  const restarts = {};
  for (let n = 0; n < VARIANTS.length; n++) {
    const {id, name, checker, env} = VARIANTS[(n + offset) % VARIANTS.length];
    fs.writeFileSync(path.join(app, `vite.config.restart-${name}.mts`), config.replace('ngp({ ', `ngp({ typeChecker: '${checker}', `));
    fs.rmSync(path.join(root, `node_modules/.vite/restart-${name}`), {recursive: true, force: true});
    const samples = (restarts[id] = []);
    const run = async (kind) => {
      const sample = {kind, ...(await start({app, root, name, page, env}))};
      samples.push(sample);
      console.log(`${id}, ${kind}: idle after ${sample.idle.toFixed(1)} s, server ${sample.server.toFixed(1)} s and checker ${sample.checker.toFixed(1)} s of processor time, checker ${sample.peak} MB`);
    };
    await run('first');
    for (let i = 0; i < ROUNDS; i++) await run('nothing');
    try {
      for (let i = 0; i < ROUNDS; i++) {
        fs.writeFileSync(`${page}.ts`, original.replace(at, () => `    const n: number = ${i}; void n;\n${at}`));
        await run('body');
      }
    } finally {
      fs.writeFileSync(`${page}.ts`, original);
    }
    save(restarts);
  }
}

/** The medians over all runners. */
export function reportRestarts(results) {
  const rows = ['| | Changed | Idle after | Server, processor time | Checker, processor time | Checker memory |', '|---|---|---|---|---|---|'];
  for (const {id} of VARIANTS) {
    for (const kind of KINDS) {
      const of = (key, from = results) => median(from.flatMap(({restarts}) => restarts?.[id] ?? []).filter((entry) => entry.kind === kind).map((entry) => entry[key]));
      if (of('idle') === undefined) continue;
      const each = results.map((result) => (of('server', [result]) + of('checker', [result])).toFixed(1));
      rows.push(`| ${id} | ${kind} | ${of('idle').toFixed(1)} s | ${of('server').toFixed(1)} s | ${of('checker').toFixed(1)} s (with the server's: ${each.join(', ')}) | ${of('peak')} MB |`);
    }
  }
  return rows.join('\n');
}
