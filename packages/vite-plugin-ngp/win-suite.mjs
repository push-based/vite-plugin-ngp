import {spawnSync} from 'node:child_process';
import fs from 'node:fs';
if (process.platform === 'win32') {
  fs.writeFileSync('test/probe.mjs', `
import * as fs from 'node:fs'; import * as path from 'node:path'; import {createRequire} from 'node:module';
import {build, copyFixture, recordingLogger, toolchain} from './fixture.mjs';
import {NgpCompiler} from '../dist/compiler.js';
const root = await copyFixture('ng-build-app', 'probe');
fs.writeFileSync(path.join(root, 'src/app.html'), '{{ status }}');
fs.writeFileSync(path.join(root, 'src/app.broken.html'), '{{ missing }}');
const app = path.join(root, 'src/app.ts'); const source = fs.readFileSync(app, 'utf8');
fs.writeFileSync(app, source.replace(/template:\\s*(?:\`[^\`]*\`|'[^']*')/, "templateUrl: './app.html'"));
const v = (f) => path.resolve(f).replaceAll(path.sep, '/');
const require = createRequire(import.meta.url);
const walk = (d) => fs.readdirSync(d, {recursive: true}).map(String).filter((f) => f.endsWith('.node'));
const nodeFile = path.join(toolchain, walk(toolchain).find((f) => /win32|ng_analyze/.test(f)));
const engine = require(nodeFile);
const tsconfig = ['tsconfig.app.json', 'tsconfig.json'].map((f) => path.join(root, f)).find((f) => fs.existsSync(f));
console.log('files', nodeFile, tsconfig, Object.keys(engine).join());
console.log('enginePaths', JSON.stringify(engine.enginePaths([v(path.join(root, 'src/app.html')), v(app)])));
const look = (m) => JSON.stringify((m?.classes ?? []).map((c) => [c.component?.template, c.component?.templateUrl]));
for (const Kind of ['SharedAnalyzer', 'Analyzer']) try {
  for (const spell of ['vite', 'engine']) {
    const a = new engine[Kind]({tsconfigPath: v(tsconfig), optimize: true, enableHmr: false});
    const p = (f) => (spell === 'vite' ? v(f) : engine.enginePaths([v(f)])[0]);
    console.log(Kind, spell, 'before', look(await a.getMetadataForFile(p(app))));
    console.log('  update', JSON.stringify(await a.updateFileContent([{filePath: p(path.join(root, 'src/app.html')), content: '{{ missing }}'}])));
    console.log('  after', look(await a.getMetadataForFile(p(app))));
    console.log('  content', JSON.stringify(await a.getFileContent?.(p(path.join(root, 'src/app.html')))));
    const b = new engine[Kind]({tsconfigPath: v(tsconfig), optimize: true, enableHmr: false});
    console.log('  first', JSON.stringify(await b.updateFileContent([{filePath: p(path.join(root, 'src/app.html')), content: '{{ missing }}'}])));
    console.log('  then', look(await b.getMetadataForFile(p(app))));
  }
} catch (e) { console.log(Kind, String(e.stack).slice(0, 600)); }
for (const oneShot of [true, false]) {
  const c = await NgpCompiler.create({toolchainDir: toolchain, engine: 'native', tsconfig, analyzerTsconfig: tsconfig, enableHmr: false, oneShot, fileReplacements: new Map([[v(path.join(root, 'src/app.html')), v(path.join(root, 'src/app.broken.html'))]])});
  const r = await c.transform(v(app), fs.readFileSync(app, 'utf8'));
  console.log('compiler', oneShot, /ctx\\.(missing|status)/.exec(r.code)?.[0]);
  c.close();
}
const broken = {fileReplacements: [{replace: 'src/app.html', with: 'src/app.broken.html'}]};
for (const o of [{typeCheck: false}, {typeCheck: false, threads: 1}, {typeCheck: false, cache: false}]) {
  const out = await build(root, {...broken, ...o}, {logger: recordingLogger().logger, config: {build: {outDir: 'dist', minify: false}}}).then(() => fs.readdirSync(path.join(root, 'dist'), {recursive: true}).map(String).filter((f) => f.endsWith('.js')).map((f) => fs.readFileSync(path.join(root, 'dist', f), 'utf8')).join(''), (e) => e.message);
  console.log('build', JSON.stringify(o), /ctx\\.(missing|status)/.exec(out)?.[0] ?? out.slice(0, 300));
}
process.exit(0);
`);
  const r = spawnSync(process.execPath, ['test/probe.mjs'], {encoding: 'utf8', timeout: 300000});
  console.log(r.stdout.split('\n').map((l) => 'PRB ' + l).join('\n')); console.log('PRB ' + r.stderr.slice(-3000).replaceAll('\n', '\nPRB '));
}
