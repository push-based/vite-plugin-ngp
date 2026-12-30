// Merges the runners' result files into one Markdown table: node report.mjs <result.json...>
import * as fs from 'node:fs';

const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};
const LABELS = {
  analog: "Analog's fastCompile: no type check",
  ngp: 'ngp, tsrs check',
  'full-send': 'full-send, tsgo check',
  'full-send-tsrs': 'full-send, tsrs check',
  'full-send-unchecked': 'full-send, no type check',
  'analog-browser': "Analog's fastCompile, browser only: no type check",
  'full-send-tsrs-browser': 'full-send, browser only, tsrs check',
};
const results = process.argv.slice(2).map((file) => JSON.parse(fs.readFileSync(file, 'utf8')));
console.log('| Variant | Full build | Range | Browser | Server | Type check | Peak memory | Builds |\n|---|---|---|---|---|---|---|---|');
for (const [id, label] of Object.entries(LABELS)) {
  const builds = results.flatMap((r) => r.builds[id] ?? []);
  if (!builds.length) continue;
  const of = (key) => median(builds.map((b) => b[key]));
  const all = builds.map((b) => b.seconds);
  console.log(
    `| ${label} | **${of('seconds').toFixed(1)} s** | ${Math.min(...all).toFixed(1)}–${Math.max(...all).toFixed(1)} | ${of('browser').toFixed(1)} s | ${builds[0].server === undefined ? 'none' : `${of('server').toFixed(1)} s`} | ${builds[0].checkSeconds === null ? 'none' : `${of('checkSeconds').toFixed(1)} s`} | ${(of('peakMB') / 1024).toFixed(1)} GB | ${builds.length} |`,
  );
}
console.log('\nMedian seconds per runner:\n');
for (const r of results) {
  const each = Object.entries(r.builds).map(([id, builds]) => `${id} ${median(builds.map((b) => b.seconds)).toFixed(1)}`);
  const same = Object.keys(r.output).every((id) => !id.startsWith('full-send') || id.endsWith('-browser') || r.output[id].hash === r.output['ngp']?.hash);
  console.log(`- ${r.machine.cpu}, ${r.machine.cores} cores, ${r.machine.memoryGB} GB: ${each.join(', ')}${r.output['ngp'] ? `; full-send's output ${same ? 'identical to' : 'DIFFERENT from'} ngp's` : ''}`);
}
