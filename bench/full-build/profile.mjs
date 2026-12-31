// Sums the CPU profiles of one build: its main thread, and each kind of worker thread, by function.
// `node profile.mjs <folder> [lines]`, on what `node --cpu-prof --cpu-prof-dir <folder>` wrote.
import * as fs from 'node:fs';
import * as path from 'node:path';

const [dir, lines = '35'] = process.argv.slice(2);
const kinds = new Map();
for (const file of fs.readdirSync(dir).filter((name) => name.endsWith('.cpuprofile'))) {
  const {nodes, samples, timeDeltas} = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
  const has = (url, name) => nodes.some(({callFrame}) => callFrame.url.endsWith(url) && (!name || callFrame.functionName === name));
  const kind = has('compiler.js', 'compileFromDisk') ? 'compile thread' : has('library-worker.js') ? 'library thread' : has('bin/vite.js') ? 'main thread' : 'other';
  const total = kinds.get(kind) ?? {threads: 0, ms: 0, self: new Map(), inclusive: new Map()};
  kinds.set(kind, total);
  total.threads++;
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const parents = new Map(nodes.flatMap((node) => (node.children ?? []).map((child) => [child, node.id])));
  const name = ({callFrame}) => `${callFrame.functionName || '(anonymous)'} ${callFrame.url.split('/').slice(-2).join('/')}:${callFrame.lineNumber + 1}`;
  const add = (map, key, ms) => map.set(key, (map.get(key) ?? 0) + ms);
  samples.forEach((sample, i) => {
    const ms = timeDeltas[i] / 1000;
    total.ms += ms;
    add(total.self, name(byId.get(sample)), ms);
    const seen = new Set();
    for (let id = sample; id !== undefined; id = parents.get(id)) seen.add(name(byId.get(id)));
    for (const key of seen) add(total.inclusive, key, ms);
  });
}
for (const [kind, {threads, ms, self, inclusive}] of kinds) {
  console.log(`\n${kind}: ${threads}, ${Math.round(ms / threads)} ms each`);
  for (const [title, map] of Object.entries({self, inclusive})) {
    console.log(`  ${title}, ms per thread`);
    for (const [key, value] of [...map].sort((a, b) => b[1] - a[1]).slice(0, Number(lines))) console.log(`  ${String(Math.round(value / threads)).padStart(7)} ${key}`);
  }
}
