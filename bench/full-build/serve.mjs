// Times the marketplace app's dev server in headless Chrome: from starting it with no cache, and
// with the cache it left, to the rendered start page, then edits to that page's template and class
// until they show, and the memory it holds after the page and its type-check have settled and after
// the edits.
import {execFileSync, spawn} from 'node:child_process';
import * as fs from 'node:fs';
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

/** Notes when the page gets each thing it asks for. `phases(at, shown)` says where an edit's time went, in ms from `at`. */
async function watchNetwork(page) {
  const session = await page.createCDPSession();
  await session.send('Network.enable');
  const requests = new Map();
  let frames = [];
  session.on('Network.webSocketFrameReceived', ({response}) => frames.push({at: Date.now(), data: response.payloadData.slice(0, 200)}));
  session.on('Network.requestWillBeSent', ({requestId, request, wallTime, timestamp}) => requests.set(requestId, {url: request.url, at: wallTime * 1000, timestamp}));
  session.on('Network.responseReceived', ({requestId, response, timestamp}) => {
    const request = requests.get(requestId);
    if (request) Object.assign(request, {status: response.status, answered: request.at + (timestamp - request.timestamp) * 1000});
  });
  session.on('Network.loadingFinished', ({requestId, timestamp, encodedDataLength}) => {
    const request = requests.get(requestId);
    if (request) Object.assign(request, {end: request.at + (timestamp - request.timestamp) * 1000, bytes: encodedDataLength});
  });
  return {
    clear() {
      requests.clear();
      frames = [];
    },
    phases(at, shown) {
      const since = (time) => time && Math.round((time - at) * 10) / 10;
      const all = [...requests.values()].filter((request) => request.end && request.at < at + shown);
      const document = all.find((request) => new URL(request.url).pathname === '/');
      const edited = all.find((request) => /start-page\.ts/.test(request.url));
      const rest = all.filter((request) => request !== document);
      const slowest = [...rest].sort((a, b) => b.end - b.at - (a.end - a.at)).slice(0, 4);
      return {
        reload: since(frames.find((frame) => frame.data.includes('full-reload'))?.at),
        document: [since(document?.at), since(document?.end)],
        first: since(Math.min(...rest.map((request) => request.at))),
        edited: [since(edited?.at), since(edited?.answered), since(edited?.end)],
        last: since(Math.max(...rest.map((request) => request.end))),
        shown,
        requests: rest.length,
        unchanged: rest.filter((request) => request.status === 304).length,
        bytes: rest.reduce((total, request) => total + request.bytes, 0),
        slowest: slowest.map((request) => `${Math.round(request.end - request.at)} ${new URL(request.url).pathname.slice(-50)} @${since(request.at)}`),
      };
    },
  };
}

/** One run of the server. `edits` is how often each of the two files is edited. */
async function session({env, root, app, config, cache, edits, memory, browser, openApp}) {
  const started = Date.now();
  const server = spawn(process.execPath, [path.join(root, 'node_modules/vite/bin/vite.js'), '--config', config, '--port', String(PORT), '--strictPort', '--host', '127.0.0.1'], {
    cwd: app,
    env: {...process.env, ...env, NO_COLOR: '1', CACHE_DIR: cache, NGP_MARKS: '1'},
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  server.stdout.on('data', (chunk) => (log += chunk));
  server.stderr.on('data', (chunk) => (log += chunk));
  const closed = new Promise((resolve) => server.on('close', resolve));
  try {
    const url = `http://127.0.0.1:${PORT}/`;
    while (!(await fetch(url).then((response) => response.ok, () => false))) {
      if (server.exitCode !== null || Date.now() - started > 120_000) throw new Error(`the server didn't start:\n${log.slice(-3000)}`);
      await sleep(20);
    }
    const seen = new Map();
    const page = await openApp(browser, url, GATE, {timeoutMs: 120_000, settleMs: 2000, markers: (mark, at) => seen.get(mark)?.(at)});
    const result = {firstMs: page.renderedAt - started, templateMs: [], codeMs: []};
    const network = edits ? await watchNetwork(page.page) : null;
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
      network?.clear();
      const at = Date.now();
      edit(root, {...marks, [kind]: mark});
      marks[kind] = mark;
      const ms = (await shown) - at;
      await sleep(2000);
      if (network && kind === 'code') (result.phases ??= []).push({...network.phases(at, ms), marks: [...log.matchAll(/^@@ (\w+) ([\d.]+)/gm)].map(([, step, when]) => [step, Math.round((when - at) * 10) / 10]).filter(([, when]) => when >= 0 && when < 300)});
      return ms;
    };
    // The first edit of each kind warms the server up.
    for (let n = 0; n <= edits && edits; n++) result.templateMs.push(await change('template', 100 + n));
    for (let n = 0; n <= edits && edits; n++) result.codeMs.push(await change('code', 500 + n));
    result.templateMs.shift();
    result.codeMs.shift();
    if (edits) {
      await sleep(4000);
      result.afterMB = memory(server.pid);
      result.after = held(server.pid);
    }
    await page.context.close();
    result.checks = [...log.matchAll(/@@check (\d+)/g)].map((m) => Number(m[1]));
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
        const {id, root, app, config, env} = variants[(offset + round + n) % variants.length];
        const cache = path.join(root, `node_modules/.vite/bench-serve-${id}`);
        fs.rmSync(cache, {recursive: true, force: true});
        const run = (edits) => {
          edit(root, {template: 1, code: 2});
          return session({env, root, app, config, cache, edits, memory, browser, openApp});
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
