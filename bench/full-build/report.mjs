// Merges the runners' result files into Markdown tables: node report.mjs <result.json...>
import * as fs from 'node:fs';

const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};
const LABELS = {
  analog: "Analog's fastCompile: no type check",
  ngp: 'ngp, tsrs check',
  'ngp-unthreaded': 'ngp without its threads, tsrs check',
  'full-send': 'full-send, tsgo check',
  'full-send-tsrs': 'full-send, tsrs check',
  'full-send-unchecked': 'full-send, no type check',
  'analog-browser': "Analog's fastCompile, browser only: no type check",
  'full-send-tsrs-browser': 'full-send, browser only, tsrs check',
};
const results = process.argv.slice(2).map((file) => JSON.parse(fs.readFileSync(file, 'utf8')));
console.log(`The plugin at ${[...new Set(results.map((r) => r.commit))].join(', ')}.`);
if (results[0]?.collector) console.log((await import('./collector.mjs')).reportCollector(results));
if (results[0]?.restarts) {
  const {reportRestarts} = await import('./restarts.mjs');
  console.log(`\n### A dev server that starts again\n\n${reportRestarts(results)}`);
}
if (results[0]?.rebuilds) {
  const {reportRebuilds} = await import('./rebuilds.mjs');
  console.log(`\n### A build after another one\n\n${reportRebuilds(results)}`);
}
if (results[0]?.checks) {
  const {reportChecks} = await import('./check.mjs');
  console.log(`\n### The type check after an edit\n\n${reportChecks(results)}`);
}
if (!results[0]?.builds) process.exit();
for (const [kind, title] of [['builds', 'Full build'], ['incremental', 'Incremental build, one page changed']]) {
  console.log(`\n### ${title}\n\n| Variant | Time | Range | Browser | Server | Type check | Peak memory | Builds |\n|---|---|---|---|---|---|---|---|`);
  for (const [id, label] of Object.entries(LABELS)) {
    const builds = results.flatMap((r) => r[kind]?.[id] ?? []);
    if (!builds.length) continue;
    const of = (key) => median(builds.map((b) => b[key]));
    const all = builds.map((b) => b.seconds);
    console.log(
      `| ${label} | **${of('seconds').toFixed(1)} s** | ${Math.min(...all).toFixed(1)}–${Math.max(...all).toFixed(1)} | ${of('browser').toFixed(1)} s | ${builds[0].server === undefined ? 'none' : `${of('server').toFixed(1)} s`} | ${builds[0].checkSeconds === null ? 'none' : `${of('checkSeconds').toFixed(1)} s`} | ${(of('peakMB') / 1024).toFixed(1)} GB | ${builds.length} |`,
    );
  }
}
console.log('\n### Dev server\n\n| Variant | Cold start | Warm start | Template edit | Class edit | Memory, cold | Memory, warm | After the edits | Sessions |\n|---|---|---|---|---|---|---|---|---|');
for (const [id, label] of Object.entries(LABELS)) {
  const sessions = results.flatMap((r) => r.serve?.[id] ?? []);
  if (!sessions.length) continue;
  const of = (get) => median(sessions.flatMap(get));
  const seconds = (get) => `**${(of(get) / 1000).toFixed(2)} s**`;
  const gigabytes = (get) => `${(of(get) / 1024).toFixed(2)} GB`;
  console.log(
    `| ${label} | ${seconds((s) => s.cold.firstMs)} | ${seconds((s) => s.warm.firstMs)} | ${of((s) => s.warm.templateMs).toFixed(0)} ms | ${of((s) => s.warm.codeMs).toFixed(0)} ms | ${gigabytes((s) => s.cold.settledMB)} | ${gigabytes((s) => s.warm.settledMB)} | ${gigabytes((s) => s.warm.afterMB)} | ${sessions.length} |`,
  );
}
console.log('\nMedian seconds of a full build per runner:\n');
for (const r of results) {
  const each = Object.entries(r.builds).map(([id, builds]) => `${id} ${median(builds.map((b) => b.seconds)).toFixed(1)}`);
  const same = Object.keys(r.output).every((id) => !id.startsWith('full-send') || id.endsWith('-browser') || r.output[id].hash === r.output['ngp']?.hash);
  console.log(`- ${r.machine.cpu}, ${r.machine.cores} cores, ${r.machine.memoryGB} GB: ${each.join(', ')}${r.output['ngp'] ? `; full-send's output ${same ? 'identical to' : 'DIFFERENT from'} ngp's` : ''}`);
}
