// Makes real/<name>/bench-specs.txt: the spec files of a real app that pass under both its own
// runner and Vitest with the plugin, which the harness's test-* metrics then run on both sides.
//
// 1. Runs every spec file under the app's own runner (the pin's test.cli, Karma here) once, with
//    BENCH_KARMA_JSON set: shared/bench-karma.cjs then writes each spec's result, and
//    shared/bench-karma-client.js names each spec's file and records errors thrown between specs
//    (which would otherwise end Karma's run) with the file whose spec ran last.
// 2. Runs every spec file under Vitest (the pin's test.ngp) once, with Vitest's JSON reporter; when
//    a file ends the run early (it closed or crashed the browser page), that file fails and the
//    files that didn't run run again.
// 3. Keeps a file when every test in it passed (or was skipped) on both sides, at least one ran
//    on each, and Karma saw no stray error from it; writes the list with a header that counts what
//    was left out and why, grouped by the first error each side gave.
// 4. Checks the list: runs it on both sides, as the harness will, --verify times each (default 2),
//    and drops a file that failed in any of those runs, then checks again.
//
// Usage: node real/spec-list.mjs <name> [--karma-json f] [--vitest-json f] [--verify 2]
//     [--vitest-log f] [--drop <file>=<what failed>]...
//   (the JSON and log options reuse a previous run's results instead of running it again)

import {spawnSync} from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {parseArgs} from 'node:util';
import {BENCH, REAL_DIR} from '../lib/apps.mjs';

const {values: args, positionals} = parseArgs({allowPositionals: true, options: {'karma-json': {type: 'string'}, 'vitest-json': {type: 'string'}, 'vitest-log': {type: 'string'}, verify: {type: 'string', default: '2'}, drop: {type: 'string', multiple: true, default: []}}});
const name = positionals[0];
const pin = JSON.parse(fs.readFileSync(path.join(BENCH, 'real', `${name}.json`), 'utf8'));
const dir = path.join(REAL_DIR, name, pin.root ?? '.');
const t = pin.test;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `spec-list-${name}-`));

const all = fs
  .readdirSync(path.join(dir, 'src'), {recursive: true})
  .filter((f) => f.endsWith('.spec.ts'))
  .map((f) => `src/${f.split(path.sep).join('/')}`)
  .sort();
console.log(`${all.length} spec files; results in ${tmp}`);

function run(side, specs, env = {}) {
  const [script, ...rest] = side.run;
  const specArgs = specs.flatMap((spec) => (side.spec ?? ['{spec}']).map((a) => a.replace('{spec}', spec)));
  const t0 = Date.now();
  const r = spawnSync(process.execPath, [path.join(dir, script), ...rest, ...specArgs], {cwd: dir, env: {...process.env, NO_COLOR: '1', FORCE_COLOR: '0', ...side.env, ...env}, encoding: 'utf8', maxBuffer: 1 << 30, timeout: 30 * 60 * 1000, killSignal: 'SIGKILL'});
  if (r.error) console.log(`  ${r.error.message}`);
  const output = (r.stdout ?? '') + (r.stderr ?? '');
  const count = (re) => Number(output.match(new RegExp(re, 'm'))?.[1] ?? 0);
  console.log(`  exit ${r.status} in ${Math.round((Date.now() - t0) / 1000)} s: ${count(side.passed)} passed, ${count(side.failed)} failed`);
  return {code: r.status, output, passed: count(side.passed), failed: count(side.failed)};
}

const firstLine = (msg) => String(msg ?? '').replace(/\x1b\[[0-9;]*m|\[\d+m/g, '').split('\n').find((l) => l.trim())?.trim().slice(0, 160) ?? '';

// The esbuild-based Karma builder (@angular/build:karma) bundles each spec file as
// spec-<path under src, slashes as dashes>.js, and that's the name a stack gives; long names are
// cut in the middle around a hash, so those match on both ends.
const byBundle = new Map(all.map((f) => [`spec-${f.replace(/^src\//, '').replace(/\.ts$/, '').replaceAll('/', '-')}`, f]));
const specFile = (key) => {
  if (!key?.startsWith('spec-')) return key;
  if (byBundle.has(key)) return byBundle.get(key);
  const m = key.match(/^(.*)-[0-9a-f]{8}-(.*)$/);
  return (m && [...byBundle].find(([b]) => b.startsWith(m[1]) && b.endsWith(m[2]))?.[1]) ?? key;
};

/** Karma: file -> {tests, failed, reason}. */
function karmaResults(json) {
  const files = new Map();
  const get = (f) => files.get(f) ?? files.set(f, {tests: 0, failed: 0, reason: null}).get(f);
  for (const s of json.specs) {
    const file = specFile((s.suite[0] ?? '').match(/\[file:([^\]]+)\]/)?.[1] ?? 'unknown');
    const r = get(file);
    if (s.skipped) continue;
    r.tests++;
    if (!s.success) {
      r.failed++;
      r.reason ??= firstLine(s.log[0]);
    }
  }
  for (const e of json.stray) {
    const r = get(specFile(e.file) ?? 'unknown');
    r.stray = (r.stray ?? 0) + 1;
    r.reason ??= `error between specs: ${firstLine(e.message)}`;
  }
  return files;
}

/**
 * Vitest: file -> {tests, failed, reason}. An error thrown outside a test fails the run but no test,
 * and only the output says which file it came from.
 */
function vitestResults(json, output = '') {
  const files = new Map();
  const stray = new Map();
  for (const block of output.split(/^⎯+ Unhandled Errors? ⎯+$|^⎯+ Error ⎯+$/m)) {
    const file = block.match(/This error originated in "([^"]+)" test file/)?.[1];
    if (file && !stray.has(file)) stray.set(file, block.trim().split('\n')[0]);
  }
  for (const f of json.testResults) {
    const file = path.relative(dir, f.name).split(path.sep).join('/');
    const tests = f.assertionResults.filter((a) => a.status === 'passed' || a.status === 'failed');
    const failed = tests.filter((a) => a.status === 'failed');
    const loadError = f.status === 'failed' && !failed.length ? firstLine(f.message) : null;
    files.set(file, {tests: tests.length, failed: failed.length + (loadError ? 1 : 0), reason: loadError ? `failed to load: ${loadError}` : failed.length ? firstLine(failed[0].failureMessages?.[0]) : null});
  }
  for (const [file, first] of stray) {
    const r = files.get(file) ?? {tests: 0, failed: 0, reason: null};
    r.stray = 1;
    r.reason ??= `error outside a test: ${firstLine(first)}`;
    files.set(file, r);
  }
  return files;
}

/**
 * Runs files under Vitest, and again over what didn't run when a run ended early: Vitest stops
 * the whole run when a spec file closes or crashes the browser page, and names that file.
 */
function vitestAll(files, tag) {
  const results = new Map();
  let todo = files;
  for (let i = 0; todo.length; i++) {
    const out = path.join(tmp, `vitest-${tag}-${i}.json`);
    const r = run({...t.ngp, run: [...t.ngp.run, '--reporter=dot', '--reporter=json', `--outputFile.json=${out}`]}, todo.length === all.length ? [] : todo);
    fs.writeFileSync(path.join(tmp, `vitest-${tag}-${i}.log`), r.output);
    const crashed = [...r.output.matchAll(/Failed to run the test (\S+?\.spec\.ts)\./g)].map((m) => path.relative(dir, m[1]).split(path.sep).join('/'));
    const cause = firstLine(r.output.match(/Failed to run the test [^\n]*\n(?:.*\n)*?Caused by: (.*)/)?.[1]);
    for (const [file, v] of vitestResults(JSON.parse(fs.readFileSync(out, 'utf8')), r.output)) {
      if (crashed.length && /connection was closed|rpc is closed/.test(v.reason ?? '')) continue;
      if (v.tests || v.failed || v.stray) results.set(file, v);
    }
    for (const file of crashed) results.set(file, {tests: 0, failed: 1, reason: `ended the run: ${cause}`});
    const next = todo.filter((f) => !results.has(f));
    if (!crashed.length || next.length === todo.length) break;
    console.log(`  the run ended early at ${crashed.join(', ')}; again over the ${next.length} files that didn't run`);
    todo = next;
  }
  return results;
}

let karma;
if (args['karma-json']) karma = JSON.parse(fs.readFileSync(args['karma-json'], 'utf8'));
else {
  console.log('Karma, every spec file:');
  const out = path.join(tmp, 'karma.json');
  run(t.cli, all, {BENCH_KARMA_JSON: out});
  karma = JSON.parse(fs.readFileSync(out, 'utf8'));
}
let V;
if (args['vitest-json']) {
  V = vitestResults(JSON.parse(fs.readFileSync(args['vitest-json'], 'utf8')), args['vitest-log'] ? fs.readFileSync(args['vitest-log'], 'utf8') : '');
} else {
  console.log('Vitest, every spec file:');
  V = vitestAll(all, 'all');
}
const K = karmaResults(karma);

const excluded = new Map(); // file -> reason
const passes = (r) => r && r.tests > 0 && r.failed === 0 && !r.stray;
for (const file of all) {
  const k = K.get(file);
  const v = V.get(file);
  if (passes(k) && passes(v)) continue;
  const why = [];
  if (!k || !k.tests) why.push(`Karma: no tests ran${k?.stray ? `; ${k.reason}` : ''}`);
  else if (!passes(k)) why.push(`Karma: ${k.reason}`);
  if (!v || !v.tests) why.push(`Vitest: ${v?.reason ?? 'no tests ran'}`);
  else if (!passes(v)) why.push(`Vitest: ${v.reason}`);
  excluded.set(file, why.join(' | '));
}

// --drop <file>=<what happened>: a file seen failing in a check run outside this script.
for (const d of args.drop) {
  const [file, ...why] = d.split('=');
  excluded.set(file, `flaky: passed once, then Vitest: ${why.join('=')}`);
}

// Check the list as the harness runs it, and drop what fails there.
const kept = () => all.filter((f) => !excluded.has(f));
for (let round = 0; round < Number(args.verify); round++) {
  console.log(`Check ${round + 1}: ${kept().length} files, Karma`);
  const kOut = path.join(tmp, `karma-check-${round}.json`);
  run(t.cli, kept(), {BENCH_KARMA_JSON: kOut});
  const kc = karmaResults(JSON.parse(fs.readFileSync(kOut, 'utf8')));
  console.log(`Check ${round + 1}: ${kept().length} files, Vitest`);
  const vc = vitestAll(kept(), `check-${round}`);
  let dropped = 0;
  for (const file of kept()) {
    const k = kc.get(file);
    const v = vc.get(file);
    if (passes(k) && passes(v)) continue;
    dropped++;
    excluded.set(file, `flaky: passed once, then ${!passes(k) ? `Karma: ${k?.reason ?? 'no tests ran'}` : `Vitest: ${v?.reason ?? 'no tests ran'}`}`);
  }
  console.log(`  dropped ${dropped}`);
}

// Group the reasons for the header: by side, and by the kind of the first error each side gave.
const KINDS = [
  [/NG0100|ExpressionChangedAfterItHasBeenChecked/, 'NG0100, a binding changed after change detection'],
  [/require is not defined/, 'CommonJS require() in app code, which webpack bundles and Vite serves as is'],
  [/ended the run/, 'closed or crashed the browser page, which ends a Vitest run'],
  [/between specs|outside a test/, 'an error thrown outside any spec'],
  [/no tests ran|No test suite found/, 'no tests in the file'],
  [/No provider found|NullInjectorError/, 'a missing provider'],
  [/Cannot read properties of (undefined|null)|is not a function|is not iterable|invalid object where a stream/, 'a TypeError in the code under test'],
  [/timed out|Timeout/i, 'a timeout'],
  [/SyncFuzz: service state/, 'a class name changed by the plugin\'s async lowering (spec looks services up by name)'],
  [/Expected|AssertionError|expected|has no expectations|actual value must be/, 'an assertion'],
];
const kind = (reason) => KINDS.find(([re]) => re.test(reason))?.[1] ?? 'other';
const groups = new Map();
for (const [, reason] of excluded) {
  const k = reason.match(/Karma: (.*?)(?: \| Vitest:|$)/)?.[1];
  const v = reason.match(/Vitest: (.*)$/)?.[1];
  const key = reason.startsWith('flaky')
    ? `flaky when the list ran: ${kind(reason)}`
    : k && v
      ? `fail under both; Karma: ${kind(k)}`
      : k
        ? `fail under Karma only: ${kind(k)}`
        : `fail under Vitest only: ${kind(v)}`;
  groups.set(key, (groups.get(key) ?? 0) + 1);
}
const totals = (r) => [...r.values()].reduce((n, x) => n + x.tests, 0);
const header = [
  `# ${pin.label}'s spec files that pass under both its Karma setup (the pin's test.cli) and Vitest with`,
  `# vite-plugin-ngp (test.ngp), one per line, relative to the app. Made by bench/real/spec-list.mjs`,
  `# on ${new Date().toISOString().slice(0, 10)}: every spec file run once on each side, the files whose tests all passed on both`,
  `# (and that threw nothing outside a spec) kept, then the list run on each side ${args.verify === "1" ? "once more" : `${args.verify} more times`}, and a`,
  `# file that failed in any of those runs dropped.`,
  `# ${all.length} spec files, ${kept().length} kept, ${excluded.size} left out. Over every file Karma ran ${totals(K)} tests, Vitest ${totals(V)}:`,
  `# Vitest counts a spec file's tests again in every spec file that imports it, Karma once.`,
  `# Left out, by side and by the first error:`,
  ...[...groups].sort((a, b) => b[1] - a[1]).map(([key, n]) => `#   ${String(n).padStart(3)}  ${key}`),
  `# bench-specs-excluded.txt lists every file left out, with its first error on each side.`,
];
const strip = (text) => text.split(dir + '/').join('').split(dir).join('.');
const listFile = path.join(BENCH, 'real', name, path.basename(t.specs));
fs.writeFileSync(listFile, [...header, ...kept()].join('\n') + '\n');
fs.writeFileSync(path.join(BENCH, 'real', name, 'bench-specs-excluded.txt'), [`# ${pin.label}'s spec files left out of ${path.basename(t.specs)}, with the first error on each side; see its header.`, ...[...excluded].map(([f, r]) => `${f}\t${strip(r)}`)].join('\n') + '\n');
fs.copyFileSync(listFile, path.join(dir, t.specs));
console.log(`${listFile}: ${kept().length} of ${all.length} files`);
