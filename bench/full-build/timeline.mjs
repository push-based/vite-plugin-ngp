// Prints where each compiler's builds spend their time: node timeline.mjs <result.json>...
// Medians over all builds, per step: when it's reached, seconds since the last step, and how many
// cores were busy in between.
import * as fs from 'node:fs';

const median = (list) => [...list].sort((a, b) => a - b)[list.length >> 1];
const results = process.argv.slice(2).map((file) => JSON.parse(fs.readFileSync(file, 'utf8')));
for (const kind of ['builds', 'incremental']) {
  for (const id of Object.keys(results[0]?.[kind] ?? {})) {
    const builds = results.flatMap((result) => result[kind]?.[id] ?? []).filter((build) => build.steps?.length);
    if (!builds.length) continue;
    console.log(`\n${id}, ${kind} (${builds.length})`);
    // A name without its counts: "analyzed 24338 files, compiled 2064 modules".
    const name = ({step}) => step.replace(/\d+/g, '#');
    const names = builds[0].steps.map(name);
    names.forEach((step, i) => {
      const rows = builds.map(({steps}) => steps.find((s) => name(s) === step) && {now: steps.find((s) => name(s) === step), last: steps[steps.findIndex((s) => name(s) === step) - 1]}).filter(Boolean);
      const took = median(rows.map(({now, last}) => now.at - (last?.at ?? 0)));
      const cores = median(rows.map(({now, last}) => (now.cpu - (last?.cpu ?? 0)) / Math.max(0.001, now.at - (last?.at ?? 0))));
      console.log(`${median(rows.map(({now}) => now.at)).toFixed(1).padStart(7)} s ${`+${took.toFixed(1)}`.padStart(6)} ${cores.toFixed(1).padStart(5)} cores ${String(median(rows.map(({now}) => now.rssMB))).padStart(6)} MB  ${step}`);
    });
  }
}
