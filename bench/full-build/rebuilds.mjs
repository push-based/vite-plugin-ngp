// A build that follows another one with its caches: nothing changed, one page's template, or one of its
// methods. Each with the check that goes on from the last one (`kept`) or a check of the whole app.
import {execFileSync, spawn} from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';

const ROUNDS = 2;
const VARIANTS = ['tsgo', 'tsrs'].flatMap((checker) => [
  {id: `${checker}, whole app`, name: `${checker}-whole`, checker, env: {NGP_RACE_WHOLE: '1'}},
  {id: `${checker}, kept`, name: `${checker}-kept`, checker},
]);
const KINDS = {
  nothing: null,
  template: {file: 'html', at: '<h1', text: (i) => `<p>${i}</p>\n`},
  body: {file: 'ts', at: '    inject(Seo)', text: (i) => `    const n: number = ${i}; void n;\n`},
};
const median = (list) => [...list].sort((a, b) => a - b)[list.length >> 1];

function treeMemory(root) {
  const rows = execFileSync('ps', ['-Ao', 'pid=,ppid=,rss='], {encoding: 'utf8'}).trim().split('\n').map((row) => row.trim().split(/\s+/).map(Number));
  const tree = new Set([root]);
  for (let size = 0; size !== tree.size; ) {
    size = tree.size;
    for (const [pid, ppid] of rows) if (tree.has(ppid)) tree.add(pid);
  }
  return Math.round(rows.reduce((sum, [pid, , rss]) => sum + (tree.has(pid) ? rss : 0), 0) / 1024);
}

export async function build({root, app, id, name, env}) {
  fs.rmSync(path.join(root, `dist/rebuild-${name}`), {recursive: true, force: true});
  const started = performance.now();
  // Bash's `time` counts the processor time of everything that the build started.
  const child = spawn('bash', ['-c', 'TIMEFORMAT="spent %U %S"; time "$@"', 'bash', process.execPath, path.join(root, 'node_modules/vite/bin/vite.js'), 'build', '--config', `vite.config.rebuild-${name}.mts`], {
    cwd: app,
    env: {...process.env, ...env, NO_COLOR: '1', LC_ALL: 'C'},
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (chunk) => (output += chunk));
  child.stderr.on('data', (chunk) => (output += chunk));
  let peakMB = 0;
  const sampler = setInterval(() => (peakMB = Math.max(peakMB, treeMemory(child.pid))), 250);
  const code = await new Promise((resolve) => child.on('close', resolve));
  clearInterval(sampler);
  const check = output.match(/type-check: no errors \((\d+) ms\)/)?.[1];
  const spent = output.match(/spent ([\d.]+)\S* ([\d.]+)/);
  if (code !== 0 || !check || !spent) throw new Error(`${id}: exit ${code}\n${output.slice(-4000)}`);
  return {seconds: (performance.now() - started) / 1000, check: Number(check) / 1000, cpu: parseFloat(spent[1]) + parseFloat(spent[2]), peakMB};
}

export async function timeRebuilds({root, offset, save}) {
  const app = path.join(root, 'apps/marketplace');
  const page = path.join(root, 'libs/shell/start/src/lib/start-page/start-page');
  const original = {ts: fs.readFileSync(`${page}.ts`, 'utf8'), html: fs.readFileSync(`${page}.html`, 'utf8')};
  const config = fs.readFileSync(path.join(app, 'vite.config.mts'), 'utf8');
  const rebuilds = {};
  for (let n = 0; n < VARIANTS.length; n++) {
    const variant = {root, app, ...VARIANTS[(n + offset) % VARIANTS.length]};
    const {id, name, checker} = variant;
    const own = config
      .replace("'node_modules/.vite/marketplace'", `'node_modules/.vite/rebuild-${name}'`)
      .replace("'dist/apps/marketplace'", `'dist/rebuild-${name}'`)
      .replace('    ngp({', `    ngp({ typeChecker: '${checker}', `);
    if (own.split(name).length !== 3 || !own.includes(`typeChecker: '${checker}'`)) throw new Error("the app's Vite config is another one");
    fs.writeFileSync(path.join(app, `vite.config.rebuild-${name}.mts`), own);
    fs.rmSync(path.join(root, `node_modules/.vite/rebuild-${name}`), {recursive: true, force: true});
    const samples = (rebuilds[id] = [{kind: 'full', ...(await build(variant))}]);
    for (let i = 0; i < ROUNDS; i++) {
      for (const [kind, change] of Object.entries(KINDS)) {
        if (change) {
          if (original[change.file].split(change.at).length !== 2) throw new Error(`expected one ${change.at} in the start page`);
          fs.writeFileSync(`${page}.${change.file}`, original[change.file].replace(change.at, () => change.text(i) + change.at));
        }
        try {
          samples.push({kind, ...(await build(variant))});
        } finally {
          for (const [extension, text] of Object.entries(original)) fs.writeFileSync(`${page}.${extension}`, text);
        }
      }
    }
    for (const {kind, seconds, check, cpu, peakMB} of samples) console.log(`${id}, ${kind}: ${seconds.toFixed(1)} s, check ${check.toFixed(1)} s, ${cpu.toFixed(1)} s of processor time, ${peakMB} MB`);
    save(rebuilds);
  }
}

/** The medians over all runners. */
export function reportRebuilds(results) {
  const rows = ['| | Changed | Build | Check | Processor time | Memory |', '|---|---|---|---|---|---|'];
  for (const {id} of VARIANTS) {
    for (const kind of ['full', ...Object.keys(KINDS)]) {
      const of = (key, from = results) => median(from.flatMap(({rebuilds}) => rebuilds?.[id] ?? []).filter((entry) => entry.kind === kind).map((entry) => entry[key]));
      if (of('seconds') === undefined) continue;
      const each = results.map((result) => of('seconds', [result])?.toFixed(1));
      rows.push(`| ${id} | ${kind} | ${of('seconds').toFixed(1)} s (${each.join(', ')}) | ${of('check').toFixed(1)} s | ${of('cpu').toFixed(1)} s | ${of('peakMB')} MB |`);
    }
  }
  return rows.join('\n');
}
