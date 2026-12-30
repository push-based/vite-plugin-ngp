// Whether engines give the same output: every module of an app, compiled by each, with its map and diagnostics.
//
//   node outputs.mjs <app folder> <name>=<ng_fullsend.node>...
//
// The first engine is the reference. The analyzer numbers files and references in the order that threads reach them, so
// ids in the metadata are left out, as is the metadata itself when `NO_METADATA` is set, for engines that hand over different
// parts of it: give the reference twice to see that nothing else varies. It names the first files that differ, and exits with 1.
import {readFileSync, readdirSync} from 'node:fs';
import {createRequire} from 'node:module';
import * as path from 'node:path';

const [app, ...engines] = process.argv.slice(2);
const sources = (dir) =>
  readdirSync(dir, {withFileTypes: true}).flatMap((entry) => {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) return sources(file);
    return /\.ts$/.test(file) && !/\.(spec|d)\.ts$/.test(file) ? [[file, readFileSync(file, 'utf8')]] : [];
  });
const withoutIds = (json) => json?.replace(/"(\w*(?:id|Id|ID)s?)":(?:\d+|\[[\d,]*\])/g, '"$1":0');
// Engines from before builds compiled ahead don't say whether they wrote a type-check block.
const outputOf = ({wroteTcb, ...output}) => output;
const files = sources(path.join(app, 'src'));
let reference;
for (const [name, engine] of engines.map((one) => one.split('='))) {
  const {FullSendCompiler} = createRequire(import.meta.url)(path.resolve(engine));
  for (const enableHmr of [false, true]) {
    const compiler = new FullSendCompiler(
      JSON.stringify({tsconfigPath: path.join(app, 'tsconfig.app.json'), rootDir: app, enableHmr, externalRuntimeStyles: enableHmr, supportJitMode: false, emitTcb: true}),
    );
    const results = await Promise.all(
      files.map(async ([file, code]) => JSON.stringify([outputOf(await compiler.processFile(file, code)), await compiler.getTcbForFile(file, code), process.env.NO_METADATA ? null : withoutIds(await compiler.getMetadataForFile(file))])),
    );
    compiler.close();
    ((reference ??= {})[enableHmr] ??= results);
    const different = files.filter((_, i) => results[i] !== reference[enableHmr][i]).map(([file]) => path.relative(app, file));
    console.log(`${name}${enableHmr ? ', HMR' : ''}: ${files.length} files, ${different.length} differ${different.length ? `: ${different.slice(0, 5).join(', ')}` : ''}`);
    if (different.length) process.exitCode = 1;
  }
}
