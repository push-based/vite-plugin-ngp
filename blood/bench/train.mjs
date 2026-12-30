// The work a profile for build-tuned.sh comes from: what the plugin asks of the engine in a build and in the dev server.
// Code that a profile never saw is compiled for size, so everything the plugin calls has to run here.
//
//   node train.mjs <ng_fullsend.node> <app folder>
import {mkdtempSync, readFileSync, readdirSync, rmSync} from 'node:fs';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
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
  // A build that compiles its program ahead, as the plugin's does.
  const build = open({emitTcb: true});
  const blocks = mkdtempSync(path.join(tmpdir(), 'fullsend-blocks-'));
  const blockPath = (file) => path.join(blocks, path.relative(app, file).replace(/\.ts$/, '.ngtypecheck.ts'));
  const compiled = [];
  build.analyzeAhead();
  for (let program; (program = await build.analyzed()); ) {
    for (const file of program.angular.filter((file) => !/\/node_modules\/|\.d\.ts$/.test(file))) {
      compiled.push(
        build.compileFile(file, blockPath(file)).then(({content, metadata, output}) => {
          if (output) return;
          const inline = {};
          for (const {className, component} of JSON.parse(metadata).classes) {
            if (component?.styles) inline[className] = component.styles;
          }
          return build.processFile(file, content, JSON.stringify({inline}), blockPath(file));
        }),
      );
    }
  }
  await Promise.all(compiled);
  await build.writeTcbs(JSON.stringify(files.map(([file]) => [file, blockPath(file)])));
  await build.tcbsWritten();
  await build.close();
  rmSync(blocks, {recursive: true});
}
// One that compiles each module as Vite asks, with the output cache's fingerprints.
const plain = open({fingerprint: true});
await Promise.all(files.map(async ([file, code]) => [await plain.getMetadataForFile(file), await plain.processFile(file, code)]));
await plain.close();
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
await dev.close();
console.log(`${files.length} files, ${updates} HMR updates`);
