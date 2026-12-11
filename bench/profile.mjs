// Where a production build spends its time: one build per tool under Node's CPU profiler, and a
// table of the result. It answers "which code got slower" once run.mjs has shown that a build did.
//
// Each tool builds once, caches deleted first, with `--cpu-prof` in NODE_OPTIONS, so every Node
// process and worker thread of the build writes a profile into <out>/<tool>/. The tables take the
// busiest one, which for a Vite build is the main thread: the plugin and the compiler it calls.
// Native code (Rolldown, the analyzer) shows only as the JavaScript that waited on it, or as idle.
//
// A profiled build runs slower than a timed one, so read the shares and the differences between
// tools, not the seconds, and never publish these next to run.mjs's timings.
//
// Usage: node profile.mjs --app standalone-5000-s1 --tools ngp-notc@0.2.0,ngp-notc --out <dir>
//        node profile.mjs --summarize <dir>      (the tables again, from profiles already taken)

import * as fs from 'node:fs';
import * as path from 'node:path';
import {parseArgs} from 'node:util';
import {loadApp} from './lib/apps.mjs';
import {run} from './lib/proc.mjs';
import {resolveTool} from './lib/tools.mjs';

const {values: args} = parseArgs({
  options: {
    app: {type: 'string', default: 'standalone-5000-s1'},
    tools: {type: 'string', default: 'ngp-notc'},
    out: {type: 'string'},
    summarize: {type: 'string'},
    top: {type: 'string', default: '40'},
  },
});
const TOP = Number(args.top);
const outDir = path.resolve(args.summarize ?? args.out ?? '.work/profiles');
const log = (line) => process.stderr.write(line + '\n');

if (!args.summarize) {
  const app = loadApp(args.app);
  for (const id of args.tools.split(',')) {
    const tool = resolveTool(id);
    if (!tool) throw new Error(`unknown tool ${id}`);
    const dir = path.join(outDir, id);
    fs.rmSync(dir, {recursive: true, force: true});
    fs.mkdirSync(dir, {recursive: true});
    if (tool.config) fs.writeFileSync(path.join(app.dir, `vite.config.${tool.id}.mjs`), tool.config);
    for (const cache of tool.caches(app)) fs.rmSync(cache, {recursive: true, force: true});
    fs.rmSync(tool.outDir(app), {recursive: true, force: true});
    const command = tool.build(app);
    const r = await run({...command, env: {...command.env, NODE_OPTIONS: `--cpu-prof --cpu-prof-dir=${dir}`}}, app.dir);
    if (r.code !== 0) throw new Error(`${id} build exited ${r.code}\n${r.output.slice(-3000)}`);
    log(`${id}: built in ${(r.ms / 1000).toFixed(1)} s under the profiler, ${fs.readdirSync(dir).length} profile(s)`);
  }
}

// ---------------------------------------------------------------------------------------------

/** Which part of the toolchain a profile frame belongs to, and the file within it. */
function place(frame) {
  const url = frame.url.replace(/^file:\/\//, '');
  if (!url) return {group: frame.functionName.startsWith('(') ? frame.functionName : '(native)', file: ''};
  if (url.startsWith('node:')) return {group: 'node', file: url};
  // ngp, from the repo's toolchain or as a release carries it.
  let m = /\/(?:toolchain\/out|vite-plugin-ngp\/ngp)\/(.+)$/.exec(url);
  if (m) return {group: 'ngp', file: m[1]};
  m = /\/vite-plugin-ngp\/dist\/(.+)$/.exec(url);
  if (m) return {group: 'vite-plugin-ngp', file: m[1]};
  const at = url.lastIndexOf('/node_modules/');
  if (at !== -1) {
    const [a, b, ...rest] = url.slice(at + '/node_modules/'.length).split('/');
    const scoped = a.startsWith('@');
    return {group: scoped ? `${a}/${b}` : a, file: (scoped ? rest : [b, ...rest]).join('/')};
  }
  return {group: '(app and config)', file: path.basename(url)};
}

/** Self and inclusive time per function, and self time per group and file, for one profile. */
function read(file) {
  const profile = JSON.parse(fs.readFileSync(file, 'utf8'));
  const nodes = new Map(profile.nodes.map((n) => [n.id, n]));
  const parent = new Map();
  for (const n of profile.nodes) for (const child of n.children ?? []) parent.set(child, n.id);
  const keyOf = new Map();
  const placed = new Map();
  for (const n of profile.nodes) {
    const p = place(n.callFrame);
    placed.set(n.id, p);
    keyOf.set(n.id, `${n.callFrame.functionName || '(anonymous)'}\t${p.group}\t${p.file}:${n.callFrame.lineNumber + 1}`);
  }
  const self = new Map();
  const inclusive = new Map();
  const groups = new Map();
  const files = new Map();
  let total = 0;
  let idle = 0;
  const add = (map, key, us) => map.set(key, (map.get(key) ?? 0) + us);
  for (let i = 0; i < profile.samples.length; i++) {
    const us = profile.timeDeltas[i];
    const id = profile.samples[i];
    total += us;
    const p = placed.get(id);
    if (p.group === '(idle)') {
      idle += us;
      continue;
    }
    add(self, keyOf.get(id), us);
    add(groups, p.group, us);
    if (p.file) add(files, `${p.group}\t${p.file}`, us);
    const seen = new Set();
    for (let at = id; at !== undefined; at = parent.get(at)) {
      const key = keyOf.get(at);
      if (seen.has(key)) continue;
      seen.add(key);
      add(inclusive, key, us);
    }
  }
  return {file, total, busy: total - idle, idle, self, inclusive, groups, files, nodes: nodes.size};
}

const tools = fs.existsSync(outDir) ? fs.readdirSync(outDir).filter((d) => fs.statSync(path.join(outDir, d)).isDirectory()) : [];
const profiles = new Map();
for (const tool of tools) {
  const all = fs
    .readdirSync(path.join(outDir, tool))
    .filter((f) => f.endsWith('.cpuprofile'))
    .map((f) => read(path.join(outDir, tool, f)));
  if (all.length === 0) continue;
  all.sort((a, b) => b.busy - a.busy);
  profiles.set(tool, {main: all[0], others: all.slice(1)});
}
if (profiles.size === 0) throw new Error(`no profiles under ${outDir}`);

const s = (us) => (us === undefined ? '' : `${(us / 1e6).toFixed(2)} s`);
// In the order asked for, when this run took them.
const asked = args.summarize ? [] : args.tools.split(',');
const ids = [...profiles.keys()].sort((a, b) => asked.indexOf(a) - asked.indexOf(b));
const out = [];
const table = (head, rows) => {
  out.push(`| ${head.join(' | ')} |`, `|${head.map((_, i) => (i === 0 ? '---' : '---:')).join('|')}|`);
  for (const row of rows) out.push(`| ${row.join(' | ')} |`);
  out.push('');
};
/** Rows of `maps` (one per tool) keyed alike, sorted by the largest value in any tool. */
const merged = (maps, limit) => {
  const keys = new Map();
  for (const map of maps) for (const [k, v] of map) keys.set(k, Math.max(keys.get(k) ?? 0, v));
  return [...keys].sort((a, b) => b[1] - a[1]).slice(0, limit).map(([k]) => k);
};

out.push('### Build CPU profile', '');
out.push("One build per tool under Node's CPU profiler: the busiest thread of each. A profiled build runs slower than a timed one, so compare the columns and don't quote the seconds.", '');
table(
  ['', ...ids],
  [
    ['Busy', ...ids.map((t) => s(profiles.get(t).main.busy))],
    ['Idle (waiting on native code, I/O or other threads)', ...ids.map((t) => s(profiles.get(t).main.idle))],
    ['Other profiles in the build', ...ids.map((t) => profiles.get(t).others.map((o) => s(o.busy)).join(', ') || 'none')],
  ],
);

out.push('#### Self time by package', '');
const mains = ids.map((t) => profiles.get(t).main);
table(['Package', ...ids], merged(mains.map((m) => m.groups), 25).map((g) => [`\`${g}\``, ...mains.map((m) => s(m.groups.get(g)))]));

out.push('#### Self time by file', '');
table(['File', ...ids], merged(mains.map((m) => m.files), TOP).map((f) => [`\`${f.replace('\t', ': ')}\``, ...mains.map((m) => s(m.files.get(f)))]));

const fn = (key) => {
  const [name, group, file] = key.split('\t');
  return `\`${name}\` (${group}${file.startsWith(':') ? '' : ` ${file}`})`;
};
out.push('#### Self time by function', '');
table(['Function', ...ids], merged(mains.map((m) => m.self), TOP).map((k) => [fn(k), ...mains.map((m) => s(m.self.get(k)))]));

out.push('#### Inclusive time by function, in ngp and the plugin', '');
out.push('Time in the function and everything it called, garbage collection included.', '');
const own = (map) => new Map([...map].filter(([k]) => /\t(ngp|vite-plugin-ngp)\t/.test(k)));
table(['Function', ...ids], merged(mains.map((m) => own(m.inclusive)), TOP + 20).map((k) => [fn(k), ...mains.map((m) => s(m.inclusive.get(k)))]));

console.log(out.join('\n'));
