// The build optimizer rewrites Angular code so the bundler can drop what an app doesn't use
// (decision 24 in docs/decisions.md). These check each rewrite, and that Rolldown then drops an
// unused component. Run `pnpm build` first.

import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import {test} from 'node:test';
import {build} from 'vite';
import {ngp} from '../dist/index.js';
import {COMPILED_MODULE_CANDIDATE, isSideEffectFree, optimize} from '../dist/optimizer.js';
import {build as buildApp, copyFixture, readOutput} from './fixture.mjs';

const APP_FILE = '/app/src/app/home.js';
const ANGULAR_FILE = '/app/node_modules/@angular/core/fesm2022/core.mjs';

const component = `import * as i0 from '@angular/core';
export class Home {
  static ɵfac = function Home_Factory(t) { return new (t || Home)(); };
  static ɵcmp = i0.ɵɵdefineComponent({type: Home, selectors: [['app-home']], decls: 0, vars: 0, template: function () {}});
}
(() => { (typeof ngDevMode === 'undefined' || ngDevMode) && i0.ɵsetClassMetadata(Home, [], null, null); })();
`;

test('wraps a class with Angular static members in a pure IIFE', () => {
  const {code} = optimize(component, APP_FILE, {sideEffectFree: false});
  assert.match(code, /export let Home = \/\*#__PURE__\*\/ \(\(\) => \{\nclass Home \{/);
  assert.match(code, /\nreturn Home;\n\}\)\(\);/);
});

test('writes the same code with source maps off, and an empty map', () => {
  const mapped = optimize(component, APP_FILE, {sideEffectFree: false});
  const bare = optimize(component, APP_FILE, {sideEffectFree: false, sourceMaps: false});
  assert.ok(mapped.map.mappings.length > 0);
  assert.deepEqual(bare, {code: mapped.code, map: {mappings: ''}});
});

test('turns ɵsetClassMetadata inside its wrapper into void 0', () => {
  const {code} = optimize(component, APP_FILE, {sideEffectFree: false});
  assert.match(code, /ngDevMode\) && void 0;/);
  assert.doesNotMatch(code, /ɵsetClassMetadata/);
});

test('leaves a class alone when a static member has side effects', () => {
  const code = `export class Store {\n  static ɵfac = () => new Store();\n  static instance = register(Store);\n}\n`;
  assert.equal(optimize(code, APP_FILE, {sideEffectFree: false}), null);
});

test('wraps static members assigned after the class, and removes JIT-only metadata', () => {
  const code = `class Svc {}\nSvc.ɵprov = i0.ɵɵdefineInjectable({token: Svc, factory: Svc.ɵfac});\nSvc.ctorParameters = () => [];\n`;
  const out = optimize(code, ANGULAR_FILE, {sideEffectFree: false}).code;
  assert.match(out, /^let Svc = \/\*#__PURE__\*\/ \(\(\) => \{\nclass Svc \{\}\nSvc\.ɵprov = /);
  assert.doesNotMatch(out, /ctorParameters/);
});

test('turns a TypeScript enum into a pure IIFE', () => {
  const code = `export var Color;\n(function (Color) {\n  Color[Color["Red"] = 0] = "Red";\n})(Color || (Color = {}));\n`;
  const out = optimize(code, APP_FILE, {sideEffectFree: false}).code;
  assert.match(out, /export var Color = \/\*#__PURE__\*\/ \(function \(Color\) \{[\s\S]*; return Color;\}\)\(Color \|\| \{\}\);/);
});

test('marks every top-level call pure in side-effect-free Angular packages only', () => {
  const code = `const ROUTES = makeToken('ROUTES');\nconst HOST = new Map();\nfunction f() { return g(); }\n`;
  const angular = optimize(code, ANGULAR_FILE, {sideEffectFree: true}).code;
  assert.match(angular, /ROUTES = \/\*#__PURE__\*\/ makeToken/);
  assert.match(angular, /HOST = \/\*#__PURE__\*\/ new Map/);
  assert.match(angular, /return g\(\)/);
  // Not side-effect free, or not Angular's: top-level code may run for its effects.
  assert.equal(optimize(code, ANGULAR_FILE, {sideEffectFree: false}), null);
  assert.equal(optimize(code, '/app/node_modules/other/index.js', {sideEffectFree: true}), null);
});

test('marks new InjectionToken pure everywhere, and never tslib helpers', () => {
  const code = `export const TOKEN = new InjectionToken('t');\n__decorate([x], C);\n`;
  assert.equal(optimize(code, APP_FILE, {sideEffectFree: false}).code, `export const TOKEN = /*#__PURE__*/ new InjectionToken('t');\n__decorate([x], C);\n`);
  assert.doesNotMatch(optimize(code, ANGULAR_FILE, {sideEffectFree: true}).code, /PURE__\*\/ __decorate/);
});

test('reads sideEffects from the nearest package.json', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ngp-side-effects-'));
  const write = async (dir, pkg) => {
    await fs.mkdir(dir, {recursive: true});
    await fs.writeFile(path.join(dir, 'package.json'), JSON.stringify(pkg));
  };
  const modules = path.join(root, 'node_modules');
  await write(path.join(modules, 'pure'), {sideEffects: false});
  await write(path.join(modules, 'globs'), {sideEffects: ['**/global/*.js', '*.css']});
  await write(path.join(modules, 'plain'), {});

  assert.equal(isSideEffectFree(path.join(modules, 'pure/fesm2022/pure.mjs')), true);
  assert.equal(isSideEffectFree(path.join(modules, 'globs/fesm2022/globs.mjs')), true);
  assert.equal(isSideEffectFree(path.join(modules, 'globs/global/en.js')), false);
  assert.equal(isSideEffectFree(path.join(modules, 'globs/styles/a.css')), false);
  assert.equal(isSideEffectFree(path.join(modules, 'plain/index.js')), false);
  assert.equal(isSideEffectFree(path.join(root, 'src/app.js')), false);
});

test('lets Rolldown drop a component nothing uses', async () => {
  const modules = {
    entry: `import {Used} from 'lib';\nconsole.log(Used);\n`,
    lib: `import {ɵɵdefineComponent} from 'core';\n${['Used', 'Unused']
      .map((name) => `export class ${name} {\n  static ɵcmp = ɵɵdefineComponent({type: ${name}});\n}\n`)
      .join('')}`,
    core: `export function ɵɵdefineComponent(def) { globalThis.defined = (globalThis.defined ?? 0) + 1; return def; }\n`,
  };
  const bundle = async (optimized) => {
    const output = await build({
      configFile: false,
      logLevel: 'silent',
      plugins: [
        {
          name: 'modules',
          resolveId: (id) => (id in modules ? `\0${id}` : null),
          load: (id) => modules[id.slice(1)],
          transform: (code, id) => (optimized && id === '\0lib' ? optimize(code, APP_FILE, {sideEffectFree: false}) : null),
        },
      ],
      build: {write: false, minify: false, rolldownOptions: {input: 'entry'}},
    });
    return output[0]?.output[0].code ?? output.output[0].code;
  };
  assert.match(await bundle(false), /class Unused/);
  assert.doesNotMatch(await bundle(true), /Unused/);
});

test('a compiled module goes to the pass only for what ngp does not mark itself', () => {
  // What Vite hands the optimizer for a component ngp compiled: nothing here needs the pass.
  const compiled = `export class Home {
	static ɵfac = function Home_Factory(t) { return new (t || Home)(); };
	static ɵcmp = /*@__PURE__*/ i0.ɵɵdefineComponent({ type: Home, selectors: [["app-home"]] });
	static { (typeof ngDevMode === "undefined" || ngDevMode) && i0.ɵsetClassMetadata(Home, [], null, null); }
}
`;
  assert.doesNotMatch(compiled, COMPILED_MODULE_CANDIDATE);
  assert.match(`${compiled}export const TOKEN = new InjectionToken("token");\n`, COMPILED_MODULE_CANDIDATE);
  assert.match(`${compiled}Home = __decorate([Logged()], Home);\n`, COMPILED_MODULE_CANDIDATE);
});

test('Rolldown hands the pass each module once, and an app\'s only when there is something in it', () => {
  const matches = (list, text) => [list].flat().some((pattern) => pattern.test(text));
  const plugins = ngp().filter((plugin) => plugin?.name?.startsWith('vite-plugin-ngp:optimizer'));
  const takenBy = (id, code) =>
    plugins.filter(({transform: {filter}}) => {
      const {include = filter.id, exclude = []} = filter.id;
      return matches(include, id) && !matches(exclude, id) && filter.code.test(code);
    }).length;
  const compiled = 'static ɵcmp = /*@__PURE__*/ i0.ɵɵdefineComponent({});';
  const token = 'export const TOKEN = new InjectionToken("token");';
  assert.equal(takenBy('/app/src/home.ts', compiled), 0);
  assert.equal(takenBy('/app/src/home.ts', `${compiled}\n${token}`), 1);
  for (const id of ['/app/node_modules/kit/index.mjs', '/app/node_modules/kit/index.ts', '/app/src/legacy.js', 'C:\\app\\node_modules\\kit\\index.mts']) {
    assert.equal(takenBy(id, compiled), 1, id);
    assert.equal(takenBy(id, token), 1, id);
    assert.equal(takenBy(id, 'export const x = 1;'), 0, id);
  }
});

test('an app\'s unused declarations are dropped without the pass, and an unused InjectionToken with it', async () => {
  const root = await copyFixture('ng-build-app', 'optimizer-app');
  await fs.writeFile(
    path.join(root, 'src/declarations.ts'),
    `import {Component, Directive, NgModule, Pipe, type PipeTransform} from '@angular/core';

export const KEPT = 'probe-kept-declarations';
export enum UnusedEnum { A = 'probe-unused-enum' }

@Component({selector: 'probe-unused-cmp', template: '<p>probe-unused-template</p>'})
export class UnusedCmp {}

@Directive({selector: '[probe-unused-dir]'})
export class UnusedDir {}

@Pipe({name: 'probe-unused-pipe'})
export class UnusedPipe implements PipeTransform {
  transform(value: string) {
    return value;
  }
}

@NgModule({imports: [UnusedCmp, UnusedDir, UnusedPipe], exports: [UnusedCmp, UnusedDir, UnusedPipe]})
export class UnusedModule {}
`,
  );
  await fs.writeFile(
    path.join(root, 'src/tokens.ts'),
    `import {InjectionToken} from '@angular/core';

export const KEPT = 'probe-kept-tokens';
export const UNUSED_TOKEN = new InjectionToken<string>('probe-unused-token');
`,
  );
  // App's module imports one constant from each file, so both are in the bundle's graph.
  const app = path.join(root, 'src/app.ts');
  const source = await fs.readFile(app, 'utf8');
  await fs.writeFile(
    app,
    `import {KEPT as DECLARATIONS} from './declarations';\nimport {KEPT as TOKENS} from './tokens';\n${source.replace("status = 'loading';", "status = 'loading';\n  probe = DECLARATIONS + TOKENS;")}`,
  );
  await buildApp(root, {});

  const bundle = (await readOutput(path.join(root, 'dist'))).map((f) => f.content).join('\n');
  assert.match(bundle, /probe-kept-declarations/);
  assert.match(bundle, /probe-kept-tokens/);
  assert.deepEqual(bundle.match(/probe-unused-[a-z-]+/g), null, 'nothing unused is left in the bundle');

  // What the pass was given, from what it wrote to the output cache: its entries have no diagnostics.
  const cacheDir = path.join(root, '.vite/vite-plugin-ngp/cache');
  const names = (await fs.readdir(cacheDir, {recursive: true})).filter((f) => f.endsWith('.json'));
  const entries = await Promise.all(names.map(async (name) => JSON.parse(await fs.readFile(path.join(cacheDir, name), 'utf8')).result));
  const optimized = entries.filter((result) => result?.code && !Array.isArray(result.diagnostics)).map((result) => result.code);
  assert.ok(optimized.some((code) => /\/\*#__PURE__\*\/ new InjectionToken\(["']probe-unused-token/.test(code)), 'the token module went through the pass');
  assert.ok(!optimized.some((code) => code.includes('probe-unused-cmp')), 'the declarations module did not');
});
