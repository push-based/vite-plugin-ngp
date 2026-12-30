// The work a profile for build-tuned.sh comes from: what the plugin asks of the engine in a build and in the dev server.
// Code that a profile never saw is compiled for size, so everything the plugin calls has to run here.
//
//   node train.mjs <ng_fullsend.node> <app folder>
import {readFileSync, readdirSync} from 'node:fs';
import {createRequire} from 'node:module';
import * as path from 'node:path';

const [engine, app] = process.argv.slice(2);
const {FullSendCompiler} = createRequire(import.meta.url)(path.resolve(engine));
const sources = (dir) =>
  readdirSync(dir, {withFileTypes: true}).flatMap((entry) => {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) return sources(file);
    return /\.ts$/.test(file) && !/\.(spec|d)\.ts$/.test(file) ? [[file, readFileSync(file, 'utf8')]] : [];
  });
const files = sources(path.join(app, 'src'));
const open = (options) => new FullSendCompiler(JSON.stringify({tsconfigPath: path.join(app, 'tsconfig.app.json'), rootDir: app, supportJitMode: false, externalRuntimeStyles: true, enableHmr: false, ...options}));
let updates = 0;

for (let round = 0; round < 3; round++) {
  // A build: with the cache's fingerprints, and a type-check block out of each compile.
  const build = open({emitTcb: true, fingerprint: true});
  await build.analyzeAhead();
  await Promise.all(files.map(async ([file, code]) => [await build.getMetadataForFile(file), await build.processFile(file, code), await build.getTcbForFile(file)]));
  build.close();
}
// The dev server: no fingerprints, each block made on its own, and edits.
const dev = open({enableHmr: true});
await Promise.all(files.map(async ([file, code]) => [await dev.processFile(file, code), await dev.getTcbForFile(file, code)]));
for (const [file, code] of files) {
  const {classes = []} = JSON.parse((await dev.getMetadataForFile(file)) ?? '{}') ?? {};
  for (const {className, component} of classes) {
    if (className && component && dev.emitHmrUpdateModule(file, className)) updates++;
  }
  if (updates % 10 === 0) dev.updateFileContent(JSON.stringify([{filePath: file, content: `${code}\n// edited`}]));
}
dev.close();
console.log(`${files.length} files, ${updates} HMR updates`);
