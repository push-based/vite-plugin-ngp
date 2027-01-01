// Times the marketplace app's dev server in headless Chrome: from starting it with no cache, and
// with the cache it left, to the rendered start page, then edits to that page's template and class
// until they show, and the memory it holds after the page and its type-check have settled and after
// the edits.
import {execFileSync, spawn} from 'node:child_process';
import * as fs from 'node:fs';
import {connect} from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {GATE, edit, restore} from './edit.mjs';

const PORT = 4387;
const PUPPETEER = '25.14.0';

/** The browser helper, which needs the one package the CI job doesn't install. */
async function browserHelper() {
  const modules = path.join(import.meta.dirname, '../node_modules');
  if (!fs.existsSync(modules)) {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'bench-browser-'));
    execFileSync('npm', ['install', '--no-audit', '--no-fund', '--prefix', folder, `puppeteer-core@${PUPPETEER}`], {stdio: 'inherit'});
    fs.symlinkSync(path.join(folder, 'node_modules'), modules);
  }
  return import('../lib/browser.mjs');
}

/**
 * What the server's process holds, in MB, on Linux: each mapped file, and the memory of no file by
 * the size of its regions. The allocators in the engine reserve a few large ones, and V8 many small.
 */
function held(pid) {
  if (process.platform !== 'linux') return undefined;
  const files = {};
  const regions = [];
  let region;
  let huge = 0;
  for (const line of fs.readFileSync(`/proc/${pid}/smaps`, 'utf8').split('\n')) {
    const head = /^([0-9a-f]+)-([0-9a-f]+) \S+ \S+ \S+ (\d+)\s*(.*)$/.exec(line);
    if (head) region = {size: (parseInt(head[2], 16) - parseInt(head[1], 16)) / 2 ** 20, name: head[4]};
    huge += Number(/^AnonHugePages:\s+(\d+) kB/.exec(line)?.[1] ?? 0) / 1024;
    const rss = /^Rss:\s+(\d+) kB/.exec(line);
    if (!rss || rss[1] === '0') continue;
    const mb = Number(rss[1]) / 1024;
    if (region.name.startsWith('/')) files[path.basename(region.name)] = (files[path.basename(region.name)] ?? 0) + mb;
    else regions.push([mb, region.size, region.name]);
  }
  const round = (mb) => Math.round(mb * 10) / 10;
  const sum = (list) => round(list.reduce((total, [mb]) => total + mb, 0));
  return {
    files: Object.fromEntries(Object.entries(files).filter(([, mb]) => mb > 1).map(([name, mb]) => [name, round(mb)])),
    huge: round(huge),
    hugePages: fs.readFileSync('/sys/kernel/mm/transparent_hugepage/enabled', 'utf8').trim(),
    small: sum(regions.filter(([, size]) => size < 4)),
    medium: sum(regions.filter(([, size]) => size >= 4 && size < 64)),
    large: sum(regions.filter(([, size]) => size >= 64)),
    largest: regions.sort((a, b) => b[0] - a[0]).slice(0, 8).map(([mb, size, name]) => `${round(mb)} of ${round(size)} ${name}`.trim()),
    processes: execFileSync('ps', ['-Ao', 'ppid=,rss=,comm='], {encoding: 'utf8'}).trim().split('\n').map((row) => row.trim().split(/\s+/)).filter(([ppid]) => Number(ppid) === pid).map(([, rss, ...name]) => `${name.join(' ')} ${Math.round(rss / 1024)}`),
  };
}

/** One run of the server. `edits` is how often each of the two files is edited. */
async function session({root, app, config, cache, edits, memory, browser, openApp}) {
  const started = Date.now();
  const server = spawn(process.execPath, [...(process.env.PROF && fs.existsSync(cache) ? ['--cpu-prof', `--cpu-prof-dir=${process.env.PROF}`] : []), path.join(root, 'node_modules/vite/bin/vite.js'), '--config', config, '--port', String(PORT), '--strictPort', '--host', '127.0.0.1'], {
    cwd: app,
    env: {...process.env, NO_COLOR: '1', CACHE_DIR: cache, ...(process.env.SPEAK ? {NODE_DEBUG: 'worker', DEBUG: 'vite-plugin-ngp'} : fs.existsSync(cache) ? {} : {DEBUG: 'vite:deps'})},
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  server.stdout.on('data', (chunk) => (log += chunk));
  server.stderr.on('data', (chunk) => (log += chunk));
  const deps = [];
  for (const stream of [server.stdout, server.stderr]) stream.on('data', (chunk) => { for (const line of String(chunk).split('\n')) if (/vite:deps|optimiz|reload/.test(line)) deps.push(`${Date.now() - started} ${line.replace(/^.*vite:deps/, '').trim().slice(0, 90)}`); });
  const closed = new Promise((resolve) => server.on('close', resolve));
  try {
    const url = `http://127.0.0.1:${PORT}/`;
    const up = () => (process.env.WAIT_PORT ? new Promise((resolve) => { const socket = connect(PORT, '127.0.0.1', () => (socket.destroy(), resolve(true))).on('error', () => resolve(false)); }) : fetch(url).then((response) => response.ok, () => false));
    while (!(await up())) {
      if (server.exitCode !== null || Date.now() - started > 120_000) throw new Error(`the server didn't start:\n${log.slice(-3000)}`);
      await sleep(20);
    }
    const servedAt = Date.now() - started;
    const seen = new Map();
    const page = await openApp(browser, url, GATE, {timeoutMs: 120_000, settleMs: 2000, markers: (mark, at) => seen.get(mark)?.(at)});
    const result = {startedAt: started, servedAt, firstMs: page.renderedAt - started, templateMs: [], codeMs: [], deps: deps.slice(0, 14)};
    // The type-check runs behind the page.
    await sleep(8000);
    result.settledMB = memory(server.pid);
    result.settled = held(server.pid);
    const marks = {template: 1, code: 2};
    const change = async (kind, mark) => {
      const shown = new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`the edit ${mark} didn't show:\n${log.slice(-3000)}`)), 60_000);
        seen.set(mark, (at) => (clearTimeout(timer), resolve(at)));
      });
      const at = Date.now();
      edit(root, {...marks, [kind]: mark});
      marks[kind] = mark;
      const ms = (await shown) - at;
      await sleep(2000);
      return ms;
    };
    // The first edit of each kind warms the server up.
    for (let n = 0; n <= edits && edits && !process.env.CODE_ONLY; n++) result.templateMs.push(await change('template', 100 + n));
    for (let n = 0; n <= edits && edits; n++) result.codeMs.push(await change('code', 500 + n));
    result.templateMs.shift();
    result.codeMs.shift();
    if (edits) {
      await sleep(4000);
      result.afterMB = memory(server.pid);
      result.after = held(server.pid);
    }
    await page.context.close();
    if (process.env.SPEAK) {
      const count = {};
      for (const line of log.split('\n')) {
        const kind = /^vite-plugin-ngp (reused|compiled|unchanged) /.exec(line)?.[1];
        if (kind) count[kind] = (count[kind] ?? 0) + 1;
        else if (/worker|vite-plugin-ngp/i.test(line)) console.log(`RACE   ${line.slice(0, 220)}`);
      }
      console.log('RACE  ', JSON.stringify(count));
    }
    return result;
  } finally {
    server.kill('SIGTERM');
    await Promise.race([closed, sleep(10_000).then(() => server.kill('SIGKILL'))]);
    await closed;
  }
}

/** A cold and a warm start of each variant in each round, and edits in the warm one. */
export async function serveAll({variants, rounds, offset, edits, memory, onSample}) {
  const {launch, openApp} = await browserHelper();
  const browser = await launch();
  try {
    for (let round = 0; round < rounds; round++) {
      for (let n = 0; n < variants.length; n++) {
        const {id, root, app, config} = variants[(offset + round + n) % variants.length];
        const cache = path.join(root, `node_modules/.vite/bench-serve-${id}`);
        fs.rmSync(cache, {recursive: true, force: true});
        const run = (edits) => {
          edit(root, {template: 1, code: 2});
          return session({root, app, config, cache, edits, memory, browser, openApp});
        };
        onSample(id, {round, cold: await run(0), warm: await run(edits)});
        restore();
      }
    }
  } finally {
    await browser.close();
    restore();
  }
}
