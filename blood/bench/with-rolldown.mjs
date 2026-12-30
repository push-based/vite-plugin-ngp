// Whether an engine and Rolldown can work in one process, as they do in a Vite build: compiles an app while Rolldown
// bundles, a few times over. Two copies of mimalloc on macOS crash here.
//
//   node with-rolldown.mjs <ng_fullsend.node> <app folder> <node_modules with rolldown>
import {readFileSync, readdirSync} from 'node:fs';
import {createRequire} from 'node:module';
import * as path from 'node:path';
import {pathToFileURL} from 'node:url';

const [engine, app, modules] = process.argv.slice(2);
const {rolldown} = await import(pathToFileURL(path.resolve(modules, 'rolldown/dist/index.mjs')));
const {FullSendCompiler} = createRequire(import.meta.url)(path.resolve(engine));
const sources = (dir) =>
  readdirSync(dir, {withFileTypes: true}).flatMap((entry) => {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) return sources(file);
    return /\.ts$/.test(file) && !/\.(spec|d)\.ts$/.test(file) ? [file] : [];
  });
for (let round = 0; round < 4; round++) {
  const compiler = new FullSendCompiler(
    JSON.stringify({tsconfigPath: path.join(app, 'tsconfig.app.json'), rootDir: app, enableHmr: false, externalRuntimeStyles: false, supportJitMode: false}),
  );
  let compiled = 0;
  const bundle = await rolldown({
    input: sources(path.join(app, 'src')),
    external: /^(?![./]|\0)/,
    logLevel: 'silent',
    plugins: [
      {
        name: 'full-send',
        async transform(code, id) {
          if (!id.startsWith(app) || !id.endsWith('.ts')) return null;
          const result = await compiler.processFile(id, readFileSync(id, 'utf8'));
          compiled++;
          return result.code === null ? null : {code: result.code, map: result.map, moduleType: 'ts'};
        },
      },
    ],
  });
  await bundle.generate({format: 'es', sourcemap: true});
  await bundle.close();
  compiler.close();
  console.log(`round ${round + 1}: ${compiled} files compiled and bundled`);
}
