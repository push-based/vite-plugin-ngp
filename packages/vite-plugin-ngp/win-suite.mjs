// Windows only, throwaway: times the large demo with the plugin as it was and as it is.
import {execFileSync, execSync, spawn} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
const MODE = 'build', FLIP = Number('1'), OLD = 'a4a46aedc7e0e9236b3f2675b76e18503a18125b';
if (process.platform === 'win32') await main();

async function main() {
  const began = Date.now();
  const say = (...a) => console.log(`[${Math.round((Date.now() - began) / 1000)}s]`, ...a);
  const repo = path.resolve('../..');
  const tmp = fs.mkdtempSync('D:/b-');
  const sh = (cmd, cwd = repo) => execSync(cmd, {cwd, stdio: ['ignore', 'pipe', 'inherit'], shell: 'bash', maxBuffer: 1 << 28, env: {...process.env, NODE_OPTIONS: ''}}).toString();
  say(os.cpus()[0].model, os.availableParallelism(), 'cores', Math.round(os.totalmem() / 2 ** 30), 'GB');
  sh('git fetch -q --depth 1 origin bench/full-send-refresh && git archive FETCH_HEAD bench/full-build bench/lib | tar -x -C ' + tmp.replace('D:', '/d'));
  for (const f of ['ng_analyze.js', 'ng_analyze_bg.wasm']) {
    fs.mkdirSync(path.join(repo, 'toolchain/out/engines/wasm'), {recursive: true});
    fs.writeFileSync(path.join(repo, 'toolchain/out/engines/wasm', f), '');
  }
  const pack = (name) => {
    sh('node toolchain/bundle.mjs --host-only');
    fs.mkdirSync(path.join(tmp, name));
    sh(`npm pack --ignore-scripts --pack-destination ${path.join(tmp, name).replaceAll('\\', '/')}`, process.cwd());
    const file = fs.readdirSync(path.join(tmp, name)).find((f) => f.endsWith('.tgz'));
    fs.renameSync(path.join(tmp, name, file), path.join(tmp, name + '.tgz'));
  };
  pack('new');
  say('packed the new one');
  sh(`git fetch -q --depth 1 origin ${OLD} && git checkout ${OLD} -- toolchain/engine packages/vite-plugin-ngp/src`);
  sh('bash toolchain/build-engines.sh native');
  fs.rmSync('dist', {recursive: true, force: true});
  sh('npx tsc -p tsconfig.json', process.cwd());
  pack('old');
  sh('git checkout -q -f HEAD -- .');
  say('packed the old one');

  const app = path.join(tmp, 'app');
  fs.mkdirSync(app);
  sh('git init -q && git config core.autocrlf false', app);
  const pin = path.join(tmp, 'bench/full-build/pin.mjs');
  sh(`node "${pin.replaceAll('\\', '/')}" . "${path.join(tmp, 'new.tgz').replaceAll('\\', '/')}"`, app);
  sh('npm install --force --no-audit --no-fund', app);
  const scope = path.join(app, 'node_modules/@push-based');
  fs.mkdirSync(path.join(scope, 'x'));
  sh(`tar -xzf ../../../../old.tgz`, path.join(scope, 'x'));
  fs.renameSync(path.join(scope, 'x/package'), path.join(scope, 'vite-plugin-ngp-old'));
  if (fs.existsSync(path.join(scope, 'vite-plugin-ngp/node_modules'))) fs.cpSync(path.join(scope, 'vite-plugin-ngp/node_modules'), path.join(scope, 'vite-plugin-ngp-old/node_modules'), {recursive: true});
  say('installed the app');

  const rows = () => execFileSync('powershell', ['-NoProfile', '-Command', 'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId) $($_.WorkingSetSize) $($_.PeakWorkingSetSize)" }'], {encoding: 'utf8', maxBuffer: 1 << 26}).trim().split(/\r?\n/).map((l) => l.split(' ').map(Number));
  const sum = (list, root) => {
    const tree = new Set([root]);
    for (let size = 0; size !== tree.size; ) { size = tree.size; for (const [pid, ppid] of list) if (tree.has(ppid)) tree.add(pid); }
    return Math.round(list.reduce((t, [pid, , ws]) => t + (tree.has(pid) ? ws : 0), 0) / 2 ** 20);
  };
  const VARIANTS = ['old', 'new'];
  if (FLIP) VARIANTS.reverse();
  const from = {old: '@push-based/vite-plugin-ngp-old', new: '@push-based/vite-plugin-ngp'};
  const appDir = path.join(app, 'apps/marketplace');
  const result = {};
  const median = (l) => [...l].sort((a, b) => a - b)[l.length >> 1];
  const {edit, restore} = await import(pathToFileURL(path.join(tmp, 'bench/full-build/edit.mjs')));

  if (MODE === 'build') {
    const source = fs.readFileSync(path.join(appDir, 'vite.config.mts'), 'utf8');
    const hash = async (dir) => {
      const {createHash} = await import('node:crypto');
      const h = createHash('sha256');
      for (const e of fs.readdirSync(dir, {recursive: true, withFileTypes: true}).filter((e) => e.isFile()).map((e) => path.join(e.parentPath, e.name)).sort()) h.update(path.relative(dir, e)).update(fs.readFileSync(e));
      return h.digest('hex').slice(0, 12);
    };
    for (const id of VARIANTS) fs.writeFileSync(path.join(appDir, `vite.config.b-${id}.mts`), source.replace("'@push-based/vite-plugin-ngp'", `'${from[id]}'`).replace("'node_modules/.vite/marketplace'", `'node_modules/.vite/b-${id}'`).replace("'dist/apps/marketplace'", `'dist/b-${id}'`));
    const build = async (id) => {
      const dist = path.join(app, 'dist/b-' + id);
      fs.rmSync(dist, {recursive: true, force: true});
      const at = performance.now();
      const child = spawn(process.execPath, [path.join(app, 'node_modules/vite/bin/vite.js'), 'build', '--config', `vite.config.b-${id}.mts`], {cwd: appDir, env: {...process.env, NO_COLOR: '1', NODE_OPTIONS: '--max-old-space-size=20480'}, stdio: ['ignore', 'pipe', 'pipe']});
      let out = '';
      child.stdout.on('data', (d) => (out += d));
      child.stderr.on('data', (d) => (out += d));
      const sampler = spawn('powershell', ['-NoProfile', '-Command', 'while ($true) { Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId) $($_.WorkingSetSize)" }; "end"; Start-Sleep -Milliseconds 700 }'], {stdio: ['ignore', 'pipe', 'ignore']});
      let text = '', peak = 0;
      sampler.stdout.on('data', (d) => {
        text += d;
        const parts = text.split(/\r?\nend\r?\n/);
        text = parts.pop();
        for (const part of parts) peak = Math.max(peak, sum(part.trim().split(/\r?\n/).map((l) => l.split(' ').map(Number)), child.pid));
      });
      const code = await new Promise((r) => child.on('close', r));
      const seconds = (performance.now() - at) / 1000;
      sampler.kill();
      if (code !== 0) { console.log(out.slice(-4000)); throw new Error(`${id}: exit ${code}`); }
      return {seconds: +seconds.toFixed(1), peakMB: peak, built: [...out.matchAll(/built in [^\n]*/g)].map((m) => m[0]).join('; '), check: /type-check: [^\n]*/.exec(out)?.[0], hash: await hash(dist)};
    };
    for (let round = 0; round < 2 && Date.now() - began < 20 * 60_000; round++) {
      for (const id of round % 2 ? [...VARIANTS].reverse() : VARIANTS) {
        fs.rmSync(path.join(app, 'node_modules/.vite/b-' + id), {recursive: true, force: true});
        const full = await build(id);
        say(round, id, 'full', JSON.stringify(full));
        edit(app, {template: round, code: round});
        const again = await build(id);
        restore();
        say(round, id, 'again', JSON.stringify(again));
        (result[id] ??= []).push({full, again});
      }
    }
  } else {
    const modules = path.join(tmp, 'browser');
    fs.mkdirSync(modules);
    sh('npm install --no-audit --no-fund --prefix . puppeteer-core@25.14.0', modules);
    fs.symlinkSync(path.join(modules, 'node_modules'), path.join(tmp, 'bench/node_modules'), 'junction');
    process.env.CHROME_PATH = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
    const {serveAll} = await import(pathToFileURL(path.join(tmp, 'bench/full-build/serve.mjs')));
    const config = fs.readFileSync(path.join(tmp, 'bench/full-build/vite.config.serve-ngp.mts'), 'utf8');
    const variants = VARIANTS.map((id) => {
      fs.writeFileSync(path.join(appDir, `vite.config.s-${id}.mts`), config.replace("'@push-based/vite-plugin-ngp'", `'${from[id]}'`));
      return {id, root: app, app: appDir, config: `vite.config.s-${id}.mts`};
    });
    await serveAll({variants, rounds: 3, offset: 0, edits: 8, memory: (pid) => sum(rows(), pid), onSample(id, {round, cold, warm}) {
      (result[id] ??= []).push({cold: cold.firstMs, coldMB: cold.settledMB, warm: warm.firstMs, warmMB: warm.settledMB, template: median(warm.templateMs), code: median(warm.codeMs), afterMB: warm.afterMB});
      say(round, id, JSON.stringify(result[id].at(-1)), JSON.stringify(warm.codeMs), JSON.stringify(warm.templateMs));
    }});
  }
  console.log('=====RESULT ' + JSON.stringify({mode: MODE, flip: FLIP, result}));
  process.exit(0);
}
