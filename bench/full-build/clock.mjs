// How many of 500 files that were just written count as changed since, by each of the two clocks.
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import {pathToFileURL} from 'node:url';
const [dist, toolchain] = process.argv.slice(2).map((p) => path.resolve(p));
const load = (f) => import(pathToFileURL(path.join(dist, f)));
const {diskNow, diskNext} = await load('disk-clock.js'); const {fileReader} = await load('program-files.js'); const {nativeBindingPath} = await load('ngp-api.js');
const {readFiles} = fileReader(nativeBindingPath(toolchain));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clock-'));
const files = Array.from({length: 500}, (_, i) => path.join(dir, i + '.ts'));
for (const [name, clock] of [['diskNow', diskNow], ['diskNext', diskNext]]) {
  const counts = [], took = [];
  for (let i = 0; i < 20; i++) {
    for (const f of files) fs.writeFileSync(f, 'export const a = ' + i);
    const t = performance.now(); const since = await clock(dir); took.push(performance.now() - t);
    const hex = (await readFiles(files, since)).hashes.toString('hex');
    counts.push(hex.match(/.{32}/g).filter((h) => h === 'f'.repeat(32)).length);
  }
  console.log('CLOCK', process.platform, name, 'new files:', counts.join(' '), 'ms:', Math.max(...took).toFixed(1));
}
fs.rmSync(dir, {recursive: true});
