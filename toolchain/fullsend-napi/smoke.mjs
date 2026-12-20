// Smoke test for the fullsend-native engine: compiles every playground module with full-send's
// FullSendCompiler and with hybrid ngp (as the plugin drives it), and compares the output.
// Then edits one component through updateFileContent and compiles it again.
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
const fullSend = new FullSendCompiler(JSON.stringify({...options, tsconfigPath: tsconfig, emitTcb: true, prepareChunk}));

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

async function compareFile(file, code) {
  const processed = await hybrid.processFile(file, code, (await analyzer.getMetadataForFile(file)) ?? undefined);
  const expected = processed.magicString.hasChanged() ? processed.magicString.toString() : null;
  const actual = JSON.parse(fullSend.processFile(file, code));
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
  const tcb = actual.tcbCode === null ? '' : ` tcb ${actual.tcbCode.length}B`;
  console.log(`${checks.length ? 'DIFF' : 'same'} ${name}${actual.code === null ? ' (unchanged)' : ''}${tcb}${checks.length ? ': ' + checks.join(', ') : ''}`);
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
for (const file of files) {
  if (!(await compareFile(file, readFileSync(file, 'utf8')))) failures++;
}

// An edit: a new property and template text in one component, sent to both analyzers.
const edited = path.join(playground, 'src/app/pages/components/rating.ts');
const original = readFileSync(edited, 'utf8');
const content = original.replace(/export class (\w+) \{/, 'export class $1 {\n  readonly smokeEdit = 42;');
if (content === original) throw new Error(`No class to edit in ${edited}`);
const staleHybrid = await analyzer.updateFileContent([{filePath: edited, content}]);
hybrid.applyInvalidations([{filePath: edited, updateType: api.FileUpdateType?.Changed ?? 2}], staleHybrid);
const staleFullSend = JSON.parse(fullSend.updateFileContent(JSON.stringify([{filePath: edited, content}])));
console.log(`edit: hybrid marks ${staleHybrid.length} stale, full-send ${staleFullSend.length}`);
if (!(await compareFile(edited, content))) failures++;
const recompiled = JSON.parse(fullSend.processFile(edited, content));
if (!recompiled.code?.includes('smokeEdit')) {
  console.log('FAIL the edited file compiled without the edit');
  failures++;
}

// The other calls, once each.
console.log(`optionDiagnostics: ${fullSend.optionDiagnostics()}`);
console.log(`getMetadataForFile: ${JSON.parse(fullSend.getMetadataForFile(edited)).classes.length} class(es)`);
const template = files.map((f) => f.replace(/\.ts$/, '.html')).find((f) => {
  try {
    readFileSync(f);
    return true;
  } catch {
    return false;
  }
});
if (template) console.log(`getTsFileForTemplate(${path.relative(repo, template)}): ${fullSend.getTsFileForTemplate(template)}`);
console.log(`invalidateFiles: ${fullSend.invalidateFiles(JSON.stringify([{filePath: edited, updateType: 2}]))}`);
console.log(`emitHmrUpdateModule (HMR off): ${fullSend.emitHmrUpdateModule(edited, 'Rating')}`);
fullSend.close();
analyzer.close();

console.log(
  `\n${files.length + 1} compiles: ${failures} differ, ${printingOnly} the same but for how they're ` +
    `printed (whitespace, parentheses, quotes, trailing commas, type-literal separators)${prepareChunk ? ' (one-file chunks prepared)' : ''}`,
);
process.exit(failures === 0 ? 0 : 1);
