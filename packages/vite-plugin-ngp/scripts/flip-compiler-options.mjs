// Flips each compiler option the output cache key leaves out (OUTPUT_NEUTRAL_OPTIONS in
// src/compiler.ts) on its own, compiles the test fixtures' components with ngp each time, and
// prints any option whose flip changed a module's code or diagnostics. Such an option has to go
// back into the key (decision 120). Run `pnpm build` first; needs an ngp toolchain build:
//
//   node scripts/flip-compiler-options.mjs
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import {fileURLToPath} from 'node:url';
import {NgpCompiler, OUTPUT_NEUTRAL_OPTIONS} from '../dist/compiler.js';

const pkg = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const toolchainDir = process.env.NGP_TOOLCHAIN ?? path.resolve(pkg, '../../toolchain/out');
const here = path.join(pkg, 'test/.tmp/flip-compiler-options');
await fs.rm(here, {recursive: true, force: true});
await fs.cp(path.join(pkg, 'test/fixtures/vitest-specs/src'), path.join(here, 'src'), {recursive: true});
for (const f of ['app.ts', 'banner.ts', 'banner.css']) await fs.cp(path.join(pkg, `test/fixtures/ng-build-app/src/${f}`), path.join(here, 'src', `ngb-${f}`));
await fs.cp(path.join(pkg, 'test/fixtures/ng-build-app/src/environments'), path.join(here, 'src/environments'), {recursive: true});
for (const f of await fs.readdir(path.join(here, 'src'))) {
  const p = path.join(here, 'src', f);
  if (f.startsWith('ngb-') && f.endsWith('.ts')) await fs.writeFile(p, (await fs.readFile(p, 'utf8')).replaceAll("'./banner'", "'./ngb-banner'").replaceAll("'./banner.css'", "'./ngb-banner.css'").replaceAll('banner.css', 'ngb-banner.css'));
}
await fs.writeFile(path.join(here, 'src/probe.ts'), `
import {Component, input, signal} from '@angular/core';
interface Item { label?: string; size: number }
@Component({selector: 'app-probe', template: \`
  <p>{{ name ?? 'none' }}</p><p>{{ item.size?.toFixed() }}</p><p>{{ maybe?.label }}</p>
  <p>{{ count }}</p><p>{{ items[0].label }}</p><p>{{ dict.key }}</p>
\`})
export class Probe {
  readonly name: string = 'x';
  readonly item: Item = {size: 1};
  readonly maybe: Item | undefined;
  readonly count = signal(1);
  readonly items: Item[] = [];
  readonly dict: Record<string, string> = {};
  readonly label = input<string>();
  constructor(private readonly other: string) {}
  override?: number;
}
`);
const base = {
  compilerOptions: {strict: true, skipLibCheck: true, isolatedModules: true, experimentalDecorators: true, target: 'ES2022', module: 'preserve', useDefineForClassFields: false, noPropertyAccessFromIndexSignature: false, noUncheckedIndexedAccess: false, exactOptionalPropertyTypes: false},
  angularCompilerOptions: {strictTemplates: true, extendedDiagnostics: {defaultCategory: 'warning'}},
  include: ['src/**/*.ts'],
};
const flips = {
  allowImportingTsExtensions: [true], allowJs: [true], allowSyntheticDefaultImports: [false], allowUnreachableCode: [true], allowUnusedLabels: [true],
  alwaysStrict: [false], composite: [true], declaration: [true], emitDecoratorMetadata: [true], esModuleInterop: [false], exactOptionalPropertyTypes: [true],
  forceConsistentCasingInFileNames: [false], ignoreDeprecations: ['6.0'], importHelpers: [true], inlineSources: [true], isolatedModules: [false], lib: [['es2020']],
  module: ['esnext', 'commonjs'], moduleResolution: ['node10', 'bundler'], noEmit: [true], noFallthroughCasesInSwitch: [true], noImplicitAny: [false], noImplicitOverride: [true],
  noImplicitReturns: [true], noImplicitThis: [false], noPropertyAccessFromIndexSignature: [true], noUncheckedIndexedAccess: [true],
  noUncheckedSideEffectImports: [true], noUnusedLocals: [true], noUnusedParameters: [true], skipDefaultLibCheck: [true], skipLibCheck: [false],
  sourceMap: [true], strict: [false], strictBindCallApply: [false], strictFunctionTypes: [false], strictNullChecks: [false], strictPropertyInitialization: [false],
  stripInternal: [true], target: ['ES2015', 'ESNext'], typeRoots: [[]], types: [[]], useDefineForClassFields: [true], useUnknownInCatchVariables: [false],
};
const untried = [...OUTPUT_NEUTRAL_OPTIONS].filter((name) => !(name in flips));
if (untried.length > 0) {
  throw new Error(`no value to flip to for ${untried.join(', ')}`);
}
let changed = 0;
async function compileAll(compilerOptions) {
  const tsconfig = path.join(here, 'tsconfig.json');
  await fs.writeFile(tsconfig, JSON.stringify({...base, compilerOptions: {...base.compilerOptions, ...compilerOptions}}));
  const compiler = await NgpCompiler.create({toolchainDir, engine: 'native', tsconfig, analyzerTsconfig: tsconfig, enableHmr: false});
  const out = {};
  for (const f of (await fs.readdir(path.join(here, 'src'))).filter((f) => f.endsWith('.ts')).sort()) {
    const file = path.join(here, 'src', f);
    const r = await compiler.transform(file, await fs.readFile(file, 'utf8'));
    out[f] = r ? {code: r.code, diagnostics: r.diagnostics.map((d) => `NG${d.code} ${d.category} ${d.messageText}`).sort()} : null;
  }
  compiler.close?.();
  return out;
}
const reference = await compileAll({});
console.log('reference diagnostics:', Object.entries(reference).flatMap(([f, r]) => (r?.diagnostics ?? []).map((d) => `${f}: ${d.slice(0, 90)}`)));
for (const [name, values] of Object.entries(flips)) {
  for (const value of values) {
    const got = await compileAll({[name]: value});
    const diffs = Object.keys(reference).filter((f) => JSON.stringify(reference[f]) !== JSON.stringify(got[f]));
    changed += diffs.length > 0 ? 1 : 0;
    console.log(`${name}=${JSON.stringify(value)}: ${diffs.length === 0 ? 'same' : 'DIFFERS in ' + diffs.join(', ')}`);
    for (const f of diffs) {
      const a = reference[f], b = got[f];
      if (JSON.stringify(a?.diagnostics) !== JSON.stringify(b?.diagnostics)) console.log('   diagnostics:', a?.diagnostics, '->', b?.diagnostics);
      if (a?.code !== b?.code) console.log('   code differs');
    }
  }
}
process.exit(changed > 0 ? 1 : 0);
