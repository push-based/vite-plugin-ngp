// Times full-send's compile alone, without Vite: every module of an app through one engine, on a new
// compiler each pass. Prints the median and fastest pass as JSON. compare.mjs runs it.
//
//   node compile.mjs <ng_fullsend.node> <app folder> [passes]
import {readFileSync, readdirSync} from 'node:fs';
import {createRequire} from 'node:module';
import * as path from 'node:path';

const [engine, app, passes = '12'] = process.argv.slice(2);
const {FullSendCompiler} = createRequire(import.meta.url)(path.resolve(engine));
const sources = (dir) =>
  readdirSync(dir, {withFileTypes: true}).flatMap((entry) => {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) return sources(file);
    return /\.ts$/.test(file) && !/\.(spec|d)\.ts$/.test(file) ? [[file, readFileSync(file, 'utf8')]] : [];
  });
const files = sources(path.join(app, 'src'));
const times = [];
for (let pass = 0; pass < Number(passes) + 2; pass++) {
  const compiler = new FullSendCompiler(
    JSON.stringify({tsconfigPath: path.join(app, 'tsconfig.app.json'), rootDir: app, enableHmr: false, externalRuntimeStyles: false, supportJitMode: false}),
  );
  const start = performance.now();
  const results = await Promise.all(files.map(([file, code]) => compiler.processFile(file, code)));
  times.push(performance.now() - start);
  const errors = results.flatMap((r) => JSON.parse(r.diagnostics));
  if (errors.length) throw new Error(`${errors.length} diagnostics: ${JSON.stringify(errors[0])}`);
  compiler.close();
}
const kept = times.slice(2).sort((a, b) => a - b);
console.log(JSON.stringify({files: files.length, median: kept[kept.length >> 1], best: kept[0], peakMB: process.resourceUsage().maxRSS / 1024}));
