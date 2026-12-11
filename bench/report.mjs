// Turns result files into markdown tables. Later files win for the same app, tool and metric, so
// a rerun of one series can be merged over a full run.
//
// Usage: node report.mjs results/a.json [results/b.json ...] [--out results/report.md]

import * as fs from 'node:fs';
import * as path from 'node:path';
import {parseArgs} from 'node:util';
import {TOOL_LABEL as TOOL_LABELS, TOOL_ORDER, kb, loadResults, mem, time} from './lib/results.mjs';

const {values: args, positionals} = parseArgs({allowPositionals: true, options: {out: {type: 'string'}}});
if (positionals.length === 0) throw new Error('Usage: node report.mjs <results.json> [...]');

const {files, latest, apps: APPS, appLabel: APP_LABEL, get: getRaw} = loadResults(positionals);
// Once `cli` stands for "the app's own tool", it answers for Nx too.
const get = (app, tool, metric) => getRaw(app, tool, metric) ?? (tool === 'cli' && realOnly ? getRaw(app, 'nx', metric) : undefined);
const TOOLS = TOOL_ORDER.filter((t) => [...latest.values()].some((r) => r.tool === t));
const TOOL_LABEL = {...TOOL_LABELS};
// A real app's own CLI is both "its CLI" and a tool: one row for `cli` and `nx` together when
// only real apps are in the tables, so Super Productivity's Angular CLI and Ghostfolio's Nx share
// the row "the app's own tool".
const realOnly = APPS.every((a) => [...latest.values()].some((r) => r.app === a && r.kind === 'real'));
if (realOnly && TOOLS.includes('cli') && TOOLS.includes('nx')) {
  TOOLS.splice(TOOLS.indexOf('nx'), 1);
  TOOL_LABEL.cli = "the app's own tool";
}

function cell(r, key, extra = '', format = time) {
  if (!r) return '';
  if (r.unsupported) return 'n/a';
  if (!r.ok) return `failed${r.errors?.[0] ? ` ¹` : ''}`;
  const s = r[key];
  if (!s) return '';
  const noisy = s.madPct > 5 ? ` ±${Math.round(s.madPct)}%` : '';
  return `${format(s.median)}${noisy}${extra}`;
}

function table(title, metric, key, note, extra = () => '', format = time) {
  const rows = TOOLS.filter((t) => APPS.some((a) => get(a, t, metric)?.[key] || get(a, t, metric)?.unsupported || get(a, t, metric)?.ok === false));
  if (rows.length === 0) return '';
  const lines = [`### ${title}`, '', note, '', `| Tool | ${APPS.map((a) => APP_LABEL[a]).join(' | ')} |`, `|---|${APPS.map(() => '---:').join('|')}|`];
  for (const t of rows) lines.push(`| ${TOOL_LABEL[t]} | ${APPS.map((a) => cell(get(a, t, metric), key, extra(get(a, t, metric)), format)).join(' | ')} |`);
  return lines.join('\n') + '\n\n';
}

// Edits also show the fastest sample: Vite's file watcher on macOS adds a delay of either about
// 0 or about 100 ms to each edit, so the minimum is closer to the tool's own work.
const modeNote = (r) =>
  r?.ok && r.latency ? ` (${time(r.latency.min)})${r.mode && r.mode !== 'in-place' ? `, ${r.mode}` : ''}` : '';

let out = '';
out += table('Dev server: cold start to first contentful paint', 'dev-cold', 'fcp', 'Process start to the first paint of the rendered app, with every cache deleted first. Median.');
out += table('Dev server: restart to first contentful paint', 'dev-warm', 'fcp', 'The same, keeping the caches the previous start wrote.');
out += table('Template edit to DOM', 'edit-template', 'latency', 'Writing an external template until the new element is in the page. "reload" means the page reloaded to show it; otherwise the component updated in place. Median, and the fastest edit in brackets.', modeNote);
out += table('.ts edit to DOM', 'edit-ts', 'latency', "Changing a string in a page component's class (a signal's initial value in the generated apps, a testimonial in Ghostfolio) until the new text is in the page. Every tool reloads the page for this. Median, and the fastest edit in brackets.", modeNote);
out += table('Production build', 'build', 'time', 'Process start to exit, caches deleted first.');
// Specs: the app's own runner against Vitest with the plugin, on the same spec files.
const testsNote = (r) => (r?.ok && r.passed != null ? ` (${r.passed} tests)` : '');
out += table('Specs, cold', 'test-cold', 'time', "The app's spec files that pass under both runners, under its own runner and under Vitest with vite-plugin-ngp: process start to exit, every cache deleted first. Median, and in brackets the tests that passed.", testsNote);
out += table('Specs, warm', 'test-warm', 'time', 'The same, keeping the caches the previous run wrote.', testsNote);
out += table('Type error reported in the dev server', 'typecheck', 'error', "Planting a template type error until the dev server's terminal names it. Only the tools that type-check in dev.");
out += table('Type error cleared in the dev server', 'typecheck', 'clean', 'Removing it until the dev server reports the app clean again.');

// Memory: the dev server's process tree at its peak during a cold start and once the page had
// rendered and settled, after a session of edits, and a build's peak.
const settledNote = (r) => (r?.ok && r.memorySettled ? ` (${mem(r.memorySettled.median)} settled)` : '');
out += table('Dev server memory, cold start', 'dev-cold', 'memoryPeak', "Resident memory of the dev server's whole process tree, sampled every 100 ms: the peak between process start and the rendered page, and in brackets what it held once the page had rendered and settled. Median. Includes esbuild, tsgo, Sass and worker processes; shared pages count once per process.", settledNote, mem);
out += table('Dev server memory, restart', 'dev-warm', 'memoryPeak', 'The same for a restart with the caches kept.', settledNote, mem);
// The edit series' memory is on both of its records; the template one exists for every app.
const editMemRows = TOOLS.filter((t) => APPS.some((a) => get(a, t, 'edit-template')?.memory));
if (editMemRows.length) {
  const lines = ['### Dev server memory after edits', '', 'What the dev server held after the edit series (the warm-up and measured template and `.ts` edits, in one session), and in brackets its peak during that session.', '', `| Tool | ${APPS.map((a) => APP_LABEL[a]).join(' | ')} |`, `|---|${APPS.map(() => '---:').join('|')}|`];
  for (const t of editMemRows) {
    lines.push(`| ${TOOL_LABEL[t]} | ${APPS.map((a) => {
      const r = get(a, t, 'edit-template');
      if (!r) return '';
      if (r.unsupported) return 'n/a';
      if (!r.ok || !r.memory) return 'failed ¹';
      return `${mem(r.memory.afterEdits)} (${mem(r.memory.peak)} peak)`;
    }).join(' | ')} |`);
  }
  out += lines.join('\n') + '\n\n';
}
out += table('Specs memory, cold', 'test-cold', 'memoryPeak', "Peak resident memory of the test run's whole process tree, browsers included where the runner starts one. Median.", () => '', mem);
out += table('Production build memory', 'build', 'memoryPeak', "Peak resident memory of the build's whole process tree, sampled every 100 ms. Median.", () => '', mem);

// What each build's peak was made of, where the result file has it (since 11 December 2026): the
// lowest and highest peak of the series, and the programs in the tree at the median one.
const split = [];
for (const a of APPS) {
  for (const t of TOOLS) {
    const s = (get(a, t, 'build')?.samples ?? []).filter((x) => x.memory?.peakByName);
    if (!get(a, t, 'build')?.ok || s.length === 0) continue;
    const sorted = [...s].sort((x, y) => x.memory.peak - y.memory.peak);
    const mid = sorted[Math.floor((sorted.length - 1) / 2)].memory;
    const parts = mid.peakByName.map((p) => `${p.name}${p.processes > 1 ? ` ×${p.processes}` : ''} ${mem(p.rss)}`).join(', ');
    split.push(`| ${APP_LABEL[a]} | ${TOOL_LABEL[t]} | ${mem(sorted[0].memory.peak)} | ${mem(mid.peak)} | ${mem(sorted.at(-1).memory.peak)} | ${parts} |`);
  }
}
if (split.length) {
  out += `### Production build memory, by process\n\nThe lowest, middle and highest peak of each series, and the programs the middle one was made of when it peaked. Resident sizes, so memory two processes share counts in both.\n\n| App | Tool | Lowest | Middle | Highest | Made of |\n|---|---|---:|---:|---:|---|\n${split.join('\n')}\n\n`;
}

// Sizes: one table per app.
const sizeRows = [];
for (const a of APPS) {
  for (const t of TOOLS) {
    const r = get(a, t, 'build');
    if (!r?.ok || !r.sizes) continue;
    const {total, initial} = r.sizes;
    sizeRows.push(`| ${APP_LABEL[a]} | ${TOOL_LABEL[t]} | ${kb(total.js.raw)} | ${kb(total.js.gzip)} | ${kb(initial.js.raw)} | ${kb(initial.js.gzip)} | ${kb(total.css.raw)} |`);
  }
}
if (sizeRows.length) {
  out += `### Bundle size\n\nAll JavaScript in the build, and the initial part: what index.html loads plus everything it imports statically, before any lazy route. Gzip at level 9, per file.\n\n| App | Tool | JS | JS gzip | Initial JS | Initial gzip | CSS |\n|---|---|---:|---:|---:|---:|---:|\n${sizeRows.join('\n')}\n`;
}

const failures = [...latest.values()].filter((r) => !r.ok && !r.unsupported);
if (failures.length) {
  out += '\n¹ Failed a correctness gate, so not timed:\n\n';
  for (const r of failures) out += `- ${r.app}, ${r.tool}, ${r.metric}: ${String(r.errors?.[0] ?? '').split('\n')[0]}\n`;
}
const unsupported = [...latest.values()].filter((r) => r.unsupported);
const seen = new Set();
for (const r of unsupported) {
  // One line per app and tool, or per app when the reason is the app's (every tool says the same).
  const perApp = unsupported.filter((u) => u.app === r.app && u.metric === r.metric).length > 1;
  const key = r.ciSkip ? `${r.app}|${r.unsupported}|ci` : perApp ? `${r.app}|${r.unsupported}` : `${r.app}|${r.tool}`;
  if (seen.has(key)) continue;
  seen.add(key);
  if (r.ciSkip) {
    // One line per reason: a skip of both tools names both.
    const same = unsupported.filter((u) => u.ciSkip && u.app === r.app && u.unsupported === r.unsupported);
    const tools = [...new Set(same.map((u) => TOOL_LABEL[u.tool]))].join(' and ');
    const metrics = [...new Set(same.map((u) => u.metric))].join(', ');
    out += `\nn/a: ${tools} on ${APP_LABEL[r.app] ?? r.app}, not run on CI (${metrics}): ${r.unsupported}\n`;
    continue;
  }
  // One line per reason: the metrics an app has no setup for share it.
  const sameReason = [...new Set(unsupported.filter((u) => !u.ciSkip && u.app === r.app && u.unsupported === r.unsupported).map((u) => u.metric))];
  out += perApp
    ? `\nn/a: ${APP_LABEL[r.app] ?? r.app}, ${sameReason.join(', ')}: ${r.unsupported}\n`
    : `\nn/a: ${TOOL_LABEL[r.tool]} can't run the ${r.app}: it ${r.unsupported}.\n`;
}
const retried = [...latest.values()].filter((r) => r.ok && r.retried?.length);
if (retried.length) {
  out += '\nRetried once: a spec run that failed and passed when run again, which the harness allows once per series and keeps the failure of.\n\n';
  for (const r of retried) out += `- ${APP_LABEL[r.app] ?? r.app}, ${TOOL_LABEL[r.tool]}, ${r.metric}: ${r.retried.length} retry, first failure "${String(r.retried[0]).split('\n')[0]}"\n`;
}

// The real apps, pinned.
const realApps = new Map();
for (const f of files) for (const a of f.apps ?? []) if (a.kind === 'real') realApps.set(a.id, a);
if (realApps.size) {
  out += '\n### Real apps\n\n| App | Commit | Components | Built with | Angular pinned to | Patch |\n|---|---|---:|---|---|---|\n';
  for (const a of realApps.values()) out += `| [${a.label}](${a.repo.replace(/\.git$/, '')}) | \`${a.sha.slice(0, 7)}\` | ${a.components} | ${a.cli}${a.nxVersion ? ` ${a.nxVersion}` : ''} | ${a.angularVersion}${a.angularCliVersion && a.angularCliVersion !== a.angularVersion ? `, CLI packages ${a.angularCliVersion}` : ''} | ${a.patch ? `\`${a.patch}\`` : 'none'} |\n`;
}

// Where the numbers came from.
const envs = [...new Map(files.map((f) => [f.file, f])).values()];
out += '\n### Environment\n\n';
for (const f of envs) {
  const e = f.environment;
  const loads = f.results.flatMap((r) => (r.samples ?? []).map((s) => s.load?.[0]).filter((l) => l != null));
  const loadRange = loads.length ? `${Math.min(...loads).toFixed(1)}–${Math.max(...loads).toFixed(1)}` : 'n/a';
  out += `- \`${path.basename(f.file)}\`: ${e.date.slice(0, 16).replace('T', ' ')} UTC, plugin at \`${e.ngp.plugin}\`${e.pluginDirty ? ' (uncommitted changes)' : ''}, repo at \`${e.commit}\`, ${e.ci ? `GitHub Actions [run](${e.ci.run})${e.ci.image ? ` on ${e.ci.image}` : ''}, ` : ''}${e.machine.cpu}, ${e.machine.cores} cores, ${e.machine.memoryGB} GB, ${e.machine.os}, ${e.machine.power ?? ''}. Node ${e.node}, Chrome ${e.chrome}. ${f.settings.warmup} warm-up and ${f.settings.runs} measured runs per start or build, ${f.settings.editWarmup} warm-up and ${f.settings.edits} measured edits. 1-minute load average during samples: ${loadRange}.${f.settings.nodeOptions ? ` Every timed command ran with \`NODE_OPTIONS=${f.settings.nodeOptions}\`.` : ''}\n`;
  out += `  Versions: ${Object.entries(e.versions).map(([k, v]) => `${k} ${v}`).join(', ')}. Patches: ${e.patches.join(', ') || 'none'}.\n`;
}

if (args.out) fs.writeFileSync(args.out, out);
process.stdout.write(out);
