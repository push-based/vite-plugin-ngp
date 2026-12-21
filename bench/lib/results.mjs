// Reads result files the way report.mjs and charts.mjs both need them: later files win for the
// same app, tool and metric, so a rerun of one series can be merged over a full run.

import * as fs from 'node:fs';

// The order tables and figures show apps in: the generated ones by size, then the real apps as the Benchmarks page lists them.
export const KNOWN_APPS = [
  'standalone-100-s1',
  'standalone-1000-s1',
  'standalone-5000-s1',
  'super-productivity',
  'ghostfolio',
  'kavita',
  'paperless-ngx',
  'squidex',
  'openproject',
  'dspace',
  'ever-gauzy',
  'bitwarden',
];
// Result files from before 14 Dec 2026 ran `ngp` with tsgo and named tsrs `ngp-tsrs`; since then
// `ngp` checks with tsrs and `ngp-tsgo` is the tsgo variant.
export const TOOL_ORDER = ['ngp', 'ngp-notc', 'ngp-nocache', 'ngp-tsrs-nocache', 'ngp-tsrs', 'ngp-tsgo', 'cli', 'nx', 'analog', 'analog-tc', 'analog-hmr', 'analog-ngp-tsrs', 'analog-ngp-notc', 'oxc'];

export const TOOL_LABEL = {
  ngp: 'vite-plugin-ngp',
  'ngp-notc': 'vite-plugin-ngp, `typeCheck: false`',
  'ngp-nocache': 'vite-plugin-ngp, `typeCheck: false`, `cache: false`',
  'ngp-tsrs-nocache': 'vite-plugin-ngp, `cache: false`',
  'ngp-tsrs': "vite-plugin-ngp, `typeChecker: 'tsrs'`",
  'ngp-tsgo': "vite-plugin-ngp, `typeChecker: 'tsgo'`",
  cli: 'Angular CLI',
  nx: 'Nx',
  analog: 'Analog',
  'analog-tc': 'Analog, `disableTypeChecking: false`',
  'analog-hmr': 'Analog, `liveReload: true`',
  'analog-ngp-tsrs': "Analog, `compilation: 'ngp', typeChecker: 'tsrs'`",
  'analog-ngp-notc': "Analog, `compilation: 'ngp', disableTypeChecking: true`",
  oxc: '@oxc-angular/vite',
};

/** @param files result file paths */
export function loadResults(files) {
  const loaded = files.map((f) => ({file: f, ...JSON.parse(fs.readFileSync(f, 'utf8'))}));
  const latest = new Map();
  for (const f of loaded) for (const r of f.results) latest.set(`${r.app}|${r.tool}|${r.metric}`, {...r, file: f.file, env: f.environment});
  const appLabel = {
    'standalone-100-s1': '100',
    'standalone-1000-s1': '1,000',
    'standalone-5000-s1': '5,000',
  };
  for (const r of latest.values()) if (r.label && !appLabel[r.app]) appLabel[r.app] = r.label;
  const seen = [...new Set([...latest.values()].map((r) => r.app))];
  const apps = [...KNOWN_APPS.filter((a) => seen.includes(a)), ...seen.filter((a) => !KNOWN_APPS.includes(a))];
  // The known tools in their order, then anything else by name: a published release of the plugin
  // (`ngp@0.4.0`) is a tool the result file names, with its own label.
  const ran = [...new Set([...latest.values()].map((r) => r.tool))];
  const tools = [...TOOL_ORDER.filter((t) => ran.includes(t)), ...ran.filter((t) => !TOOL_ORDER.includes(t)).sort((a, b) => a.localeCompare(b, 'en', {numeric: true}))];
  const toolLabel = {...TOOL_LABEL};
  for (const r of latest.values()) toolLabel[r.tool] ??= r.toolLabel;
  const get = (app, tool, metric) => latest.get(`${app}|${tool}|${metric}`);
  /** A real app's own CLI: the Angular CLI or Nx, whichever ran on it. */
  const own = (app, metric) => get(app, 'cli', metric) ?? get(app, 'nx', metric);
  return {files: loaded, latest, apps, tools, toolLabel, appLabel, get, own};
}

export const time = (ms) => (ms >= 10_000 ? `${(ms / 1000).toFixed(1)} s` : ms >= 1000 ? `${(ms / 1000).toFixed(2)} s` : `${Math.round(ms)} ms`);
export const mem = (bytes) => (bytes >= 10 * 2 ** 30 ? `${(bytes / 2 ** 30).toFixed(1)} GB` : bytes >= 2 ** 30 ? `${(bytes / 2 ** 30).toFixed(2)} GB` : `${Math.round(bytes / 2 ** 20).toLocaleString('en-US')} MB`);
export const kb = (b) => (b < 10 * 1024 ? `${(b / 1024).toFixed(1)} kB` : `${Math.round(b / 1024).toLocaleString('en-US')} kB`);
