// An Nx workspace's specs (Ghostfolio, Ever Gauzy), the way a developer runs several projects' tests:
//
//   nx run-many -t test -p <projects> --skip-nx-cache --testPathPatterns=<spec>$ ...
//
// for the bench's test-* metrics. The harness passes spec files relative to the workspace root;
// each belongs to the Nx project whose project.json is nearest above it, and only those projects
// run. Every project gets every pattern, and a project's Jest matches only its own files. Jest's
// cache goes to .jest-cache in the workspace (@nx/jest hands an option it doesn't know to Jest),
// so the bench can clear it; by default it sits in the OS temp folder.
//
// Nx prints one Jest summary per project. The harness reads one count, so this script adds them up
// and prints a last line: "bench-nx-test: <n> passed, <m> failed, <k> projects".

import {spawn} from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {fileURLToPath} from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const specs = process.argv.slice(2);
if (specs.length === 0) throw new Error('usage: node bench-nx-test.mjs <spec>...');

const projects = new Set();
for (const spec of specs) {
  let dir = path.dirname(spec);
  while (!fs.existsSync(path.join(root, dir, 'project.json'))) {
    if (dir === '.' || dir === path.dirname(dir)) throw new Error(`${spec} is in no Nx project`);
    dir = path.dirname(dir);
  }
  projects.add(JSON.parse(fs.readFileSync(path.join(root, dir, 'project.json'), 'utf8')).name);
}

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const args = [
  path.join(root, 'node_modules/nx/dist/bin/nx.js'),
  'run-many',
  '-t',
  'test',
  '-p',
  [...projects].join(','),
  '--skip-nx-cache',
  '--outputStyle=static',
  `--cacheDirectory=${path.join(root, '.jest-cache')}`,
  ...specs.map((s) => `--testPathPatterns=${escape(s)}$`),
];

const child = spawn(process.execPath, args, {cwd: root, stdio: ['ignore', 'pipe', 'pipe'], env: {...process.env, NX_DAEMON: 'false', NX_TUI: 'false'}});
let output = '';
for (const stream of [child.stdout, child.stderr]) {
  stream.on('data', (chunk) => {
    output += chunk;
    (stream === child.stdout ? process.stdout : process.stderr).write(chunk);
  });
}
child.on('close', (code) => {
  let passed = 0;
  let failed = 0;
  // Jest's summary line, e.g. "Tests:       2 failed, 1 skipped, 40 passed, 43 total".
  for (const line of output.replace(/\x1b\[[0-9;]*m/g, '').split('\n')) {
    if (!/^\s*Tests:/.test(line)) continue;
    passed += Number(line.match(/(\d+) passed/)?.[1] ?? 0);
    failed += Number(line.match(/(\d+) failed/)?.[1] ?? 0);
  }
  console.log(`bench-nx-test: ${passed} passed, ${failed} failed, ${projects.size} projects`);
  process.exitCode = code ?? 1;
});
