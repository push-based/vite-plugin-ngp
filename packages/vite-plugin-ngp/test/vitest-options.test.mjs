// The `test` option's switches, each run as a real Vitest run on test/fixtures/vitest-specs: once
// without the switch, to show the spec needs it, and once with it. Run `pnpm build` first; needs
// an ngp toolchain build.

import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {createRequire} from 'node:module';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import {test} from 'node:test';
import {promisify} from 'node:util';
import {copyFixture, toolchain} from './fixture.mjs';

const vitestBin = path.join(path.dirname(createRequire(import.meta.url).resolve('vitest/package.json')), 'vitest.mjs');

/**
 * Runs `vitest run <spec>` on a fresh copy of the fixture, with `testOptions` as `test` and
 * `angularCompilerOptions` added to its tsconfig. `specCompilerOptions` writes a tsconfig.spec.json
 * that extends it, and `pluginOptions` are plugin options besides `test`.
 */
async function runSpec(label, spec, testOptions, angularCompilerOptions = {}, {specCompilerOptions, pluginOptions = {}} = {}) {
  const root = await copyFixture('vitest-specs', label);
  const tsconfig = path.join(root, 'tsconfig.json');
  const config = JSON.parse(await fs.readFile(tsconfig, 'utf8'));
  config.angularCompilerOptions = {...config.angularCompilerOptions, ...angularCompilerOptions};
  await fs.writeFile(tsconfig, JSON.stringify(config));
  // A tsconfig.spec.json, which the plugin reads under Vitest and Vite's own transform doesn't.
  if (specCompilerOptions) {
    await fs.writeFile(path.join(root, 'tsconfig.spec.json'), JSON.stringify({extends: './tsconfig.json', compilerOptions: specCompilerOptions}));
  }
  try {
    const {stdout, stderr} = await promisify(execFile)(process.execPath, [vitestBin, 'run', spec], {
      cwd: root,
      env: {...process.env, NO_COLOR: '1', NGP_TOOLCHAIN: toolchain, NGP_TEST_OPTIONS: JSON.stringify(testOptions), NGP_OPTIONS: JSON.stringify(pluginOptions)},
    });
    return {ok: true, output: stdout + stderr};
  } catch (error) {
    return {ok: false, output: `${error.stdout}${error.stderr}`};
  }
}

test('jitCompat: an overridden component keeps the scopes of the NgModules it imports', async () => {
  const without = await runSpec('jit-off', 'src/override.spec.ts', {});
  assert.equal(without.ok, false, 'without jitCompat the override sees no NgModule scope');
  assert.match(without.output, /2 failed/);

  const withIt = await runSpec('jit-on', 'src/override.spec.ts', {jitCompat: true});
  assert.equal(withIt.ok, true, withIt.output);
  assert.match(withIt.output, /2 passed/);
});

test('jitCompat: an NgModule in an import cycle reads its declarations only when TestBed asks', async () => {
  // Without jitCompat ngp drops the scope, so the override can't see the child at all; with it,
  // the scope call runs as the NgModule's file loads, mid-cycle, unless its lists are lazy.
  const withIt = await runSpec('jit-cycle', 'src/cycle.spec.ts', {jitCompat: true});
  assert.equal(withIt.ok, true, withIt.output);
  assert.match(withIt.output, /1 passed/);
});

test('jitCompat: each list in an NgModule scope call becomes a function, escaped or not', async () => {
  const {lazyNgModuleScopes} = await import('../dist/lazy-scopes.js');
  const code = [
    '(typeof ngJitMode === "undefined" || ngJitMode) && i0.ɵɵsetNgModuleScope(M, { declarations: [A, B], imports: [C], exports: [A] });',
    'i0.\\u0275\\u0275setNgModuleScope(N, { declarations: [D] });',
    'other(M, { declarations: [A] });',
  ].join('\n');
  const result = lazyNgModuleScopes(code, '/app/m.ts');
  assert.equal(
    result.code,
    [
      '(typeof ngJitMode === "undefined" || ngJitMode) && i0.ɵɵsetNgModuleScope(M, { declarations: () => [A, B], imports: () => [C], exports: () => [A] });',
      'i0.\\u0275\\u0275setNgModuleScope(N, { declarations: () => [D] });',
      'other(M, { declarations: [A] });',
    ].join('\n'),
  );
  assert.ok(result.map.mappings.length > 0, 'with a source map');
  assert.equal(lazyNgModuleScopes('export const x = [1];', '/app/x.ts'), null);
});

test('class fields follow the tsconfig specs compile with, not the nearest tsconfig.json', async () => {
  // tsconfig.json targets ES2022, so define semantics; tsconfig.spec.json turns them off.
  const result = await runSpec('class-fields', 'src/class-fields.spec.ts', {}, {}, {specCompilerOptions: {useDefineForClassFields: false}});
  assert.equal(result.ok, true, result.output);
  assert.match(result.output, /2 passed/);
});

test('with assignment semantics, Angular statics on a subclass stay fields', async () => {
  const result = await runSpec('statics', 'src/statics.spec.ts', {}, {}, {specCompilerOptions: {useDefineForClassFields: false}});
  assert.equal(result.ok, true, result.output);
  assert.match(result.output, /1 passed/);
});

test('a static block that only assigns an Angular static becomes a static field again', async () => {
  const {angularStaticsAsFields} = await import('../dist/class-fields.js');
  const code = 'class A extends B {\n  static { this.ɵfac = function A_Factory(t) { return new (t || A)(); }; }\n  static { this.other = 1; }\n}';
  const result = angularStaticsAsFields(code, '/app/a.ts');
  assert.equal(result.code, 'class A extends B {\n  static ɵfac = function A_Factory(t) { return new (t || A)(); };\n  static { this.other = 1; }\n}');
  assert.equal(angularStaticsAsFields('class A { static { this.x = 1; } }', '/app/a.ts'), null);
});

test('the oxc options: TypeScript\'s default for class fields, and what the app sets under oxc wins', async () => {
  const {specOxcOptions} = await import('../dist/class-fields.js');
  const dir = await fs.mkdtemp(path.join(path.dirname(await copyFixture('vitest-specs', 'oxc-options')), 'oxc-'));
  const tsconfig = async (compilerOptions) => {
    const file = path.join(dir, `tsconfig.${Math.random().toString(36).slice(2)}.json`);
    await fs.writeFile(file, JSON.stringify({compilerOptions}));
    return file;
  };
  const assignment = {assumptions: {setPublicClassFields: true}};
  assert.equal(specOxcOptions(await tsconfig({target: 'ES2022'}), undefined).assumptions, undefined, 'ES2022 defines fields');
  assert.deepEqual(specOxcOptions(await tsconfig({target: 'ES2020'}), undefined).assumptions, assignment.assumptions, 'below ES2022 it assigns');
  assert.deepEqual(specOxcOptions(await tsconfig({target: 'ESNext', useDefineForClassFields: false}), undefined).assumptions, assignment.assumptions);
  const options = specOxcOptions(await tsconfig({target: 'ES2022', emitDecoratorMetadata: true}), undefined);
  assert.deepEqual(options.decorator, {legacy: true, emitDecoratorMetadata: false});
  assert.equal(options.typescript.removeClassFieldsWithoutInitializer, true);
  assert.equal(options.tsconfig, false);
  assert.equal(specOxcOptions(await tsconfig({}), {decorator: {emitDecoratorMetadata: true}}).decorator.emitDecoratorMetadata, true);
  assert.equal(specOxcOptions(await tsconfig({}), false), null);
});

test('zone.js: a vi.mock factory written as an async function runs with async lowered', async () => {
  const result = await runSpec('zone-mock', 'src/zone-async.spec.ts', {}, {}, {pluginOptions: {polyfills: ['zone.js']}});
  assert.equal(result.ok, true, result.output);
  assert.match(result.output, /2 passed/);
});

test('zone.js: under Vitest, a spec tsconfig that targets below ES2017 lowers async functions', async () => {
  const below = await runSpec('zone-es2016', 'src/zone-async.spec.ts', {}, {}, {specCompilerOptions: {target: 'ES2016'}});
  assert.equal(below.ok, true, below.output);
  assert.match(below.output, /2 passed/);

  // ES2022 and no zone.js in polyfills: nothing to lower for.
  const native = await runSpec('zone-es2022', 'src/zone-async.spec.ts', {});
  assert.equal(native.ok, false);
  assert.match(native.output, /expected 'AsyncFunction' to be 'Function'/);
});

test('zone.js: esbuild\'s helpers become function declarations, which run before any statement', async () => {
  const {hoistHelpers} = await import('../dist/polyfills.js');
  const code = [
    'var __knownSymbol = (name, symbol) => (symbol = Symbol[name]) ? symbol : Symbol.for("Symbol." + name);',
    'var __async = (__this, __arguments, generator) => {',
    '  return new Promise((resolve) => resolve(generator.apply(__this, __arguments)));',
    '};',
    'var __await = function(promise, isYieldStar) {',
    '  this[0] = promise;',
    '};',
    'import { vi } from "vitest";',
    'var __notAHelper = () => 1;',
  ].join('\n');
  assert.equal(
    hoistHelpers(code, '/app/a.js').toString(),
    [
      'function __knownSymbol(name, symbol) { return (symbol = Symbol[name]) ? symbol : Symbol.for("Symbol." + name); }',
      'function __async(__this, __arguments, generator) {',
      '  return new Promise((resolve) => resolve(generator.apply(__this, __arguments)));',
      '}',
      'function __await(promise, isYieldStar) {',
      '  this[0] = promise;',
      '}',
      'import { vi } from "vitest";',
      'var __notAHelper = () => 1;',
    ].join('\n'),
  );
  assert.equal(hoistHelpers('import x from "y";', '/app/a.js'), null);
});

test('extendedDiagnostics: an extended diagnostic set to error warns in a spec instead of failing it', async () => {
  const asError = {extendedDiagnostics: {defaultCategory: 'error'}};
  const without = await runSpec('extended-off', 'src/counter.spec.ts', {}, asError);
  assert.equal(without.ok, false, 'without the switch NG8109 fails the spec file');
  assert.match(without.output, /NG8109: count is a function and should be invoked/);
  assert.match(without.output, /no tests|1 failed/i);

  const withIt = await runSpec('extended-on', 'src/counter.spec.ts', {extendedDiagnostics: 'warning'}, asError);
  assert.equal(withIt.ok, true, withIt.output);
  assert.match(withIt.output, /1 passed/);
  assert.match(withIt.output, /warning.*NG8109: count is a function and should be invoked/i);
});

test('extendedDiagnostics: covers a check ngp runs outside its factories, NG8011', async () => {
  const asError = {extendedDiagnostics: {defaultCategory: 'error'}};
  const without = await runSpec('projection-off', 'src/projection.spec.ts', {}, asError);
  assert.equal(without.ok, false, 'without the switch NG8011 fails the spec file');
  assert.match(without.output, /NG8011: Node matches the "\[header\]" slot of the "Card" component/);

  const withIt = await runSpec('projection-on', 'src/projection.spec.ts', {extendedDiagnostics: 'warning'}, asError);
  assert.equal(withIt.ok, true, withIt.output);
  assert.match(withIt.output, /1 passed/);
  assert.match(withIt.output, /warning.*NG8011: Node matches the "\[header\]" slot/i);
});

test('runtimeScopes: scope errors TestBed resolves at runtime are dropped, and the specs pass', async () => {
  const without = await runSpec('scopes-off', 'src/scopes.spec.ts', {});
  assert.equal(without.ok, false, 'without the switch the scope errors fail the spec file');
  assert.match(without.output, /NG8001: 'app-legacy' is not a known element|NG8008: Required input 'label'|NG8001: 'app-legacy-child'/);

  const withIt = await runSpec('scopes-on', 'src/scopes.spec.ts', {runtimeScopes: true});
  assert.equal(withIt.ok, true, withIt.output);
  assert.match(withIt.output, /2 passed/);
  assert.doesNotMatch(withIt.output, /NG800[1-48]/);
});

test('runtimeScopes: a standalone component outside a spec keeps its scope errors', async () => {
  const withIt = await runSpec('scopes-standalone', 'src/typo.spec.ts', {runtimeScopes: true});
  assert.equal(withIt.ok, false, 'a typo in a standalone component still fails');
  assert.match(withIt.output, /NG8001: 'app-lable' is not a known element/);
});

test('jitCompat: a component with a @defer dependency has its metadata at once, and @defer still works', async () => {
  const without = await runSpec('defer-off', 'src/dashboard.spec.ts', {});
  assert.equal(without.ok, false);
  assert.match(without.output, /Component 'Dashboard' has unresolved metadata/);
  // Stepping through the @defer block works either way.
  assert.match(without.output, /2 failed \| 1 passed/);

  const withIt = await runSpec('defer-on', 'src/dashboard.spec.ts', {jitCompat: true});
  assert.equal(withIt.ok, true, withIt.output);
  assert.match(withIt.output, /3 passed/);
  // The HMR loader ngp emits in this mode is gone: nothing tried to import /@ng/component.
  assert.doesNotMatch(withIt.output, /@ng\/component|Unhandled/);
});
