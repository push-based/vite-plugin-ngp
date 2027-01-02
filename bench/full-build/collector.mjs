// How often Go's garbage collector should run in the type check: full builds with no cache and with
// each setting, and then the check by itself, a few times.
import {spawnSync} from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {build} from './rebuilds.mjs';

// A GOGC of one's own wins over the plugin's, and 100 is Go's default.
const SETTINGS = {before: {GOGC: '100'}, now: {}};
const median = (list) => [...list].sort((a, b) => a - b)[list.length >> 1];

export async function raceCollector({root, offset, save}) {
  const app = path.join(root, 'apps/marketplace');
  const name = 'collector';
  fs.writeFileSync(path.join(app, `vite.config.rebuild-${name}.mts`), fs.readFileSync(path.join(app, 'vite.config.mts'), 'utf8')
    .replace("'node_modules/.vite/marketplace'", `'node_modules/.vite/rebuild-${name}'`).replace("'dist/apps/marketplace'", `'dist/rebuild-${name}'`));
  const ids = Object.keys(SETTINGS);
  const results = {builds: [], checks: []};
  const cache = path.join(root, `node_modules/.vite/rebuild-${name}`);
  for (let round = 0; round < 4; round++) {
    for (let i = 0; i < ids.length; i++) {
      const id = ids[(i + offset + round) % ids.length];
      fs.rmSync(cache, {recursive: true, force: true});
      const sample = {id, ...(await build({root, app, id, name, env: SETTINGS[id]}))};
      results.builds.push(sample);
      fs.writeSync(1, `build ${id}: ${sample.seconds.toFixed(1)} s, check ${sample.check.toFixed(1)} s, ${sample.cpu.toFixed(0)} s of processor time, ${sample.peakMB} MB\n`);
      save(results);
    }
  }
  return;
  const config = spawnSync('find', [cache, '-name', 'tsconfig.json', '-path', '*type-check*'], {encoding: 'utf8'}).stdout.trim().split('\n')[0];
  const binary = spawnSync('bash', ['-c', `find -L ${root}/node_modules/@typescript ${root}/node_modules/@push-based -path '*typescript-linux-x64/lib/tsc' | while read f; do echo "$($f --version) $f"; done | sort -V | tail -1`], {encoding: 'utf8'}).stdout.trim();
  fs.writeSync(1, `${binary}\n${config}\n`);
  const tsc = binary.split(' ').at(-1);
  for (let round = 0; round < 3; round++) {
    for (const [id, env] of [...Object.entries(SETTINGS), ['2 checkers', {}], ['3 checkers', {}]]) {
      fs.rmSync('/tmp/alone.tsbuildinfo', {force: true});
      const run = spawnSync('/usr/bin/time', ['-f', 'spent %e %U %S %M', tsc, '-p', config, '--pretty', 'false', '--tsBuildInfoFile', '/tmp/alone.tsbuildinfo', ...(id.endsWith('checkers') ? ['--checkers', id[0]] : [])], {cwd: app, encoding: 'utf8', env: {...process.env, ...env}});
      const [, wall, user, system, peak] = run.stderr?.match(/spent ([\d.]+) ([\d.]+) ([\d.]+) (\d+)/)?.map(Number) ?? [];
      const sample = {id, seconds: wall, cpu: user + system, peakMB: Math.round(peak / 1024), status: run.status};
      results.checks.push(sample);
      fs.writeSync(1, `check ${JSON.stringify(sample)}\n`);
      save(results);
    }
  }
}

export function reportCollector(all) {
  const row = (kind, id) => {
    const of = all.flatMap((r) => r.collector?.[kind] ?? []).filter((s) => s.id === id);
    return of.length ? `| ${kind} | ${id} | ${['seconds', 'check', 'cpu', 'peakMB'].map((key) => (of[0][key] === undefined ? '' : median(of.map((s) => s[key])).toFixed(1))).join(' | ')} | ${of.length} |` : null;
  };
  return ['| | Setting | Seconds | Check | Processor time | Peak MB | Samples |', '|---|---|---|---|---|---|---|', ...['builds', 'checks'].flatMap((kind) => [...Object.keys(SETTINGS), '2 checkers', '3 checkers'].map((id) => row(kind, id))).filter(Boolean)].join('\n');
}
