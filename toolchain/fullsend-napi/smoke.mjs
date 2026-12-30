// Smoke test for the fullsend-native engine, against hybrid ngp driven as the plugin drives it:
// - compiles every playground module with both, and compares the output;
// - generates every module's type-check block with both (getTcbForFile), and compares them;
// - edits a component and the component it uses, and compares both again;
// - with HMR on, compares every component's update module.
// Prints rough timings for each, from this one run: indicative only.
//
//   node toolchain/fullsend-napi/smoke.mjs [--prepare-chunk] [--show-diffs]
//
// Needs `bash toolchain/build.sh` (hybrid's backend and native engine) and
// `bash toolchain/build-engines.sh fullsend-native`. Exits 1 when an output differs or a call fails.

import {readFileSync, readdirSync} from 'node:fs';
import {createRequire} from 'node:module';
import * as path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '../..');
const out = path.join(repo, 'toolchain/out');
const playground = path.join(repo, 'playground');
const tsconfig = path.join(playground, 'tsconfig.app.json');
const prepareChunk = process.argv.includes('--prepare-chunk');
const showDiffs = process.argv.includes('--show-diffs');

const require = createRequire(path.join(repo, 'packages/vite-plugin-ngp/package.json'));
const {readConfiguration} = await import(pathToFileURL(require.resolve('@angular/compiler-cli')).href);
const api = await import(pathToFileURL(path.join(out, 'preprocessor/api.js')).href);
const {FullSendCompiler} = createRequire(import.meta.url)(path.join(out, 'engines/fullsend-native/ng_fullsend.node'));

const ngOptions = readConfiguration(tsconfig).options;
const options = {
  rootDir: playground,
  enableHmr: false,
  externalRuntimeStyles: true,
  supportJitMode: ngOptions.supportJitMode !== false,
  enableI18nLegacyMessageIdFormat: ngOptions.enableI18nLegacyMessageIdFormat,
  i18nNormalizeLineEndingsInICUs: ngOptions.i18nNormalizeLineEndingsInICUs,
  i18nUseExternalIds: ngOptions.i18nUseExternalIds,
};

const analyzer = await api.createAnalyzer(tsconfig, {
  optimize: true,
  enableHmr: false,
  backend: 'native',
  nativeBinding: path.join(out, 'engines/native/ng_analyze.node'),
});
const hybrid = new api.HybridCompiler(analyzer, {
  ...options,
  optimize: true,
  tcbConfig: api.buildTypeCheckingConfig(ngOptions, false),
});
const typeCheckHybrid = new api.HybridCompiler(analyzer, {
  ...options,
  optimize: true,
  preserveWhitespaces: true,
  tcbConfig: api.buildTypeCheckingConfig(ngOptions, false),
});
const fullSend = new FullSendCompiler(JSON.stringify({...options, tsconfigPath: tsconfig, prepareChunk}));

function sourceFiles(dir) {
  return readdirSync(dir, {withFileTypes: true}).flatMap((entry) => {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(file);
    return entry.name.endsWith('.ts') && !entry.name.endsWith('.spec.ts') ? [file] : [];
  });
}

/** The first lines where `a` and `b` part, with a little context. */
function firstDifference(a, b) {
  const left = a.split('\n');
  const right = b.split('\n');
  const at = left.findIndex((line, i) => line !== right[i]);
  const from = Math.max(0, (at === -1 ? left.length : at) - 1);
  return [`  line ${from + 1}:`, ...left.slice(from, from + 4).map((l) => `  - ${l}`), ...right.slice(from, from + 4).map((l) => `  + ${l}`)].join('\n');
}

/**
 * `code` without what the two printers write differently for the same output: whitespace,
 * parentheses, quotes, trailing commas, and `;` or `,` between the members of a type literal.
 */
function normalized(code) {
  return code
    .replace(/,(\s*\))/g, '$1')
    .replace(/\\'/g, "'")
    .replace(/"/g, "'")
    .replace(/\s+/g, '')
    .replace(/[()]/g, '')
    .replace(/;/g, ',')
    .replace(/,([}\]])/g, '$1');
}

/** Where the normalized outputs first part, as 80 characters of each. */
function firstNormalizedDifference(a, b) {
  const left = normalized(a);
  const right = normalized(b);
  let at = 0;
  while (at < left.length && left[at] === right[at]) at++;
  const from = Math.max(0, at - 30);
  return `  - ${left.slice(from, from + 80)}\n  + ${right.slice(from, from + 80)}`;
}

let printingOnly = 0;

/** One file through the binding, with its diagnostics parsed and what it left out as null. */
async function compile(compiler, file, code, styles) {
  const {code: out = null, map = null, diagnostics} = await compiler.processFile(file, code, styles);
  return {code: out, map, diagnostics: JSON.parse(diagnostics)};
}

async function compareFile(file, code) {
  const processed = await hybrid.processFile(file, code, (await analyzer.getMetadataForFile(file)) ?? undefined);
  const expected = processed.magicString.hasChanged() ? processed.magicString.toString() : null;
  const actual = await compile(fullSend, file, code);
  const name = path.relative(repo, file);
  const checks = [];
  if (actual.code !== expected) {
    if (expected !== null && actual.code !== null && normalized(expected) === normalized(actual.code)) {
      printingOnly++;
    } else {
      checks.push('code');
    }
  }
  if (actual.code !== null) {
    const map = JSON.parse(actual.map);
    if (map.version !== 3 || !map.mappings) checks.push('map');
  }
  const expectedDiagnostics = (processed.diagnostics ?? []).map((d) => d.code).join(',');
  const actualDiagnostics = actual.diagnostics.map((d) => d.code).join(',');
  if (expectedDiagnostics !== actualDiagnostics) checks.push(`diagnostics (${expectedDiagnostics} vs ${actualDiagnostics})`);
  console.log(`${checks.length ? 'DIFF' : 'same'} ${name}${actual.code === null ? ' (unchanged)' : ''}${checks.length ? ': ' + checks.join(', ') : ''}`);
  if (checks.includes('code') && showDiffs) {
    console.log(expected === null || actual.code === null ? `  one side unchanged` : firstNormalizedDifference(expected, actual.code));
  }
  if (showDiffs && actual.code !== expected && !checks.includes('code')) {
    console.log(firstDifference(expected, actual.code));
  }
  return checks.length === 0;
}

let failures = 0;
const files = sourceFiles(path.join(playground, 'src'));

/** Runs `fn` and resolves to its result and how long it took, in ms. */
async function timed(fn) {
  const start = performance.now();
  const result = await fn();
  return [result, performance.now() - start];
}

/** Compares every file's type-check block, as hybrid's typeCheckHybrid and full-send make it. */
async function compareTcbs(label, contents = new Map()) {
  let same = 0;
  let identical = 0;
  let hybridMs = 0;
  let fullSendMs = 0;
  for (const file of files) {
    const [expected, h] = await timed(() => typeCheckHybrid.getTcbForFile(file));
    const [actual, f] = await timed(() => fullSend.getTcbForFile(file, contents.get(file) ?? readFileSync(file, 'utf8')));
    hybridMs += h;
    fullSendMs += f;
    if (expected === actual) identical++;
    if (expected === actual || (expected !== null && actual !== null && normalized(expected) === normalized(actual))) {
      same++;
    } else {
      failures++;
      console.log(`DIFF tcb ${path.relative(repo, file)}`);
      if (showDiffs && expected !== null && actual !== null) console.log(firstNormalizedDifference(expected, actual));
      if (expected === null || actual === null) console.log(`  hybrid ${expected === null ? 'null' : 'a block'}, full-send ${actual === null ? 'null' : 'a block'}`);
    }
  }
  console.log(`tcb ${label}: ${same}/${files.length} match (${identical} byte for byte); hybrid ${hybridMs.toFixed(1)} ms, full-send ${fullSendMs.toFixed(1)} ms`);
}

let compileMs = 0;
for (const file of files) {
  const [ok, ms] = await timed(() => compareFile(file, readFileSync(file, 'utf8')));
  compileMs += ms;
  if (!ok) failures++;
}
console.log(`processFile, both compilers: ${compileMs.toFixed(1)} ms`);

await compareTcbs('(cold)');
await compareTcbs('(again, full-send from its cache)');

// A build that reads its modules from the output cache asks for every block at once.
const atOnce = new FullSendCompiler(JSON.stringify({...options, tsconfigPath: tsconfig}));
const [blocks, blocksMs] = await timed(() => Promise.all(files.map((file) => atOnce.getTcbForFile(file))));
for (const [i, file] of files.entries()) {
  if (blocks[i] !== (await fullSend.getTcbForFile(file))) {
    failures++;
    console.log(`DIFF tcb at once ${path.relative(repo, file)}`);
  }
}
atOnce.close();
console.log(`every block at once: ${blocksMs.toFixed(1)} ms`);

// A one-shot build keeps the block each compile generates. With every file compiled at once, on
// the compile threads, both the blocks and the code have to match what one file at a time gave.
const oneShot = new FullSendCompiler(JSON.stringify({...options, tsconfigPath: tsconfig, emitTcb: true}));
const [together, togetherMs] = await timed(() => Promise.all(files.map((file) => compile(oneShot, file, readFileSync(file, 'utf8')))));
let differ = 0;
for (const [i, file] of files.entries()) {
  const code = readFileSync(file, 'utf8');
  if (together[i].code !== (await compile(fullSend, file, code)).code) {
    differ++;
    console.log(`DIFF at once ${path.relative(repo, file)}`);
  }
  if ((await oneShot.getTcbForFile(file)) !== (await fullSend.getTcbForFile(file, code))) {
    differ++;
    console.log(`DIFF compiled tcb ${path.relative(repo, file)}`);
  }
}
oneShot.close();
console.log(`every file at once: ${togetherMs.toFixed(1)} ms; ${differ} differ`);
failures += differ;

// An edit: a new property, used in the template, in one component, sent to both analyzers.
const contents = new Map();
async function edit(file, change) {
  const original = readFileSync(file, 'utf8');
  const content = change(original);
  if (content === original) throw new Error(`The edit changed nothing in ${file}`);
  contents.set(file, content);
  const staleHybrid = await analyzer.updateFileContent([{filePath: file, content}]);
  hybrid.applyInvalidations([{filePath: file, updateType: 2}], staleHybrid);
  typeCheckHybrid.applyInvalidations([{filePath: file, updateType: 2}], staleHybrid);
  const staleFullSend = JSON.parse(fullSend.updateFileContent(JSON.stringify([{filePath: file, content}])));
  console.log(`edit ${path.relative(repo, file)}: hybrid marks ${staleHybrid.length} stale, full-send ${staleFullSend.length}`);
  return content;
}
const edited = path.join(playground, 'src/app/pages/components/rating.ts');
const content = await edit(edited, (code) =>
  code
    .replace(/export class (\w+) \{/, 'export class $1 {\n  readonly smokeEdit = 42;')
    .replace('(click)="value.set(star)"', '(click)="value.set(star + smokeEdit)"'),
);
if (!(await compareFile(edited, content))) failures++;
if (!(await compile(fullSend, edited, content)).code?.includes('smokeEdit')) {
  console.log('FAIL the edited file compiled without the edit');
  failures++;
}
if (!(await fullSend.getTcbForFile(edited, content))?.includes('smokeEdit')) {
  console.log('FAIL the type-check block kept the old template');
  failures++;
}
// A dependency's edit: Rating uses Icon, so Rating's block has to follow Icon's new input.
await edit(path.join(playground, 'src/app/ui/icon.ts'), (code) =>
  code.replace(/export class (\w+) \{/, 'export class $1 {\n  readonly smokeInput = input(0);'),
);
await compareTcbs('(after the edits)', contents);

// The other calls, once each.
console.log(`optionDiagnostics: ${fullSend.optionDiagnostics()}`);
console.log(`getMetadataForFile: ${JSON.parse(await fullSend.getMetadataForFile(edited)).classes.length} class(es)`);
const template = files.map((f) => f.replace(/\.ts$/, '.html')).find((f) => {
  try {
    readFileSync(f);
    return true;
  } catch {
    return false;
  }
});
if (template) console.log(`getTsFileForTemplate(${path.relative(repo, template)}): ${await fullSend.getTsFileForTemplate(template)}`);
console.log(`invalidateFiles: ${fullSend.invalidateFiles(JSON.stringify([{filePath: edited, updateType: 2}]))}`);
console.log(`emitHmrUpdateModule (HMR off): ${fullSend.emitHmrUpdateModule(edited, 'Rating')}`);
fullSend.close();
analyzer.close();

// HMR: every component's update module, from both, on fresh compilers with HMR on.
const hmrAnalyzer = await api.createAnalyzer(tsconfig, {
  optimize: true,
  enableHmr: true,
  backend: 'native',
  nativeBinding: path.join(out, 'engines/native/ng_analyze.node'),
});
const hmrHybrid = new api.HybridCompiler(hmrAnalyzer, {
  ...options,
  enableHmr: true,
  optimize: true,
  tcbConfig: api.buildTypeCheckingConfig(ngOptions, false),
});
const hmrFullSend = new FullSendCompiler(JSON.stringify({...options, enableHmr: true, tsconfigPath: tsconfig}));
let hmrSame = 0;
let hmrTotal = 0;
let hmrHybridMs = 0;
let hmrFullSendMs = 0;
for (const file of files) {
  const metadata = await hmrAnalyzer.getMetadataForFile(file);
  for (const cls of metadata?.classes ?? []) {
    if (!cls.component || !cls.className) continue;
    hmrTotal++;
    const [expected, h] = await timed(() => hmrHybrid.emitHmrUpdateModule(file, cls.className));
    const [actual, f] = await timed(() => hmrFullSend.emitHmrUpdateModule(file, cls.className));
    hmrHybridMs += h;
    hmrFullSendMs += f;
    if (expected === actual || (expected && actual && normalized(expected) === normalized(actual))) {
      hmrSame++;
    } else {
      failures++;
      console.log(`DIFF hmr ${path.relative(repo, file)}#${cls.className}${expected && actual ? '' : `: hybrid ${expected === null ? 'null' : 'a module'}, full-send ${actual === null ? 'null' : 'a module'}`}`);
      if (showDiffs && expected && actual) console.log(firstNormalizedDifference(expected, actual));
    }
  }
}
// The same component again: the HMR project already points at it.
const [, againMs] = await timed(() => hmrFullSend.emitHmrUpdateModule(edited, 'Rating'));
console.log(
  `hmr: ${hmrSame}/${hmrTotal} update modules match; hybrid ${hmrHybridMs.toFixed(1)} ms, full-send ` +
    `${hmrFullSendMs.toFixed(1)} ms (each file once), full-send ${againMs.toFixed(1)} ms for Rating again`,
);
hmrFullSend.close();
hmrAnalyzer.close();

console.log(
  `\n${failures} failures. ${printingOnly} compiles the same but for how they're printed (whitespace, ` +
    `parentheses, quotes, trailing commas, type-literal separators)${prepareChunk ? ' (one-file chunks prepared)' : ''}`,
);
process.exit(failures === 0 ? 0 : 1);
