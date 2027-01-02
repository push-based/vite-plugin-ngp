// Vite's scan for the packages to bundle ahead gets its answers from the native engine
// (src/dependency-scan.ts, toolchain/engine/src/loads.rs; decision 145 in docs/decisions.md). These
// compare what it finds with what Vite finds on its own in the same app. Run `pnpm build` first;
// needs an ngp toolchain build.

import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from './paths.mjs';
import {test} from 'node:test';
import {createServer} from 'vite';
import {ngp as plugin} from '../dist/index.js';
import {recordingLogger, toolchain} from './fixture.mjs';

// Inside the repo, so that each app finds Angular in the repo's node_modules.
const tmp = path.join(import.meta.dirname, '.tmp');
fs.mkdirSync(tmp, {recursive: true});

/** The packages have no declarations, and the errors about that are no part of the scan. */
const ngp = (options) => plugin({typeCheck: false, ...options});

/** Packages with one export each, except those named `types-*`: they have declarations alone, and fail a scan that looks for them. */
const PACKAGES = [
  'value', 'side-effect', 'reexport', 'reexport-all', 'lazy', 'lazy-template', 'namespace', 'default', 'mixed', 'shadow', 'injected', 'in-lib', 'in-alias', 'in-paths', 'in-glob', 'in-js', 'in-typed-js',
  'in-required', 'both', 'types-import', 'types-inline', 'types-used', 'types-reexport', 'types-in-place', 'types-token', 'types-unused', 'types-in-file', 'types-plain-class',
];

const APP = {
  'index.html': '<app-root></app-root><script type="module" src="/src/main.ts"></script>',
  'src/main.ts': `
    import {value} from 'value';
    import 'side-effect';
    export {thing} from 'reexport';
    export * from 'reexport-all';
    import * as namespace from 'namespace';
    import fallback from 'default';
    import {type Only, thing as mixed} from 'mixed';
    import type {A} from 'types-import';
    import {type B} from 'types-inline';
    import {C} from 'types-used';
    import {D} from 'types-unused';
    export type {E} from 'types-reexport';
    export type F = import('types-in-place').F;
    import type {G} from 'both';
    import {thing as both} from 'both';
    export const all = [value, namespace.thing, fallback, mixed, both];
    export type All = A | B | C | Only | G;
    export const lazy = () => [import('lazy'), import(\`lazy-template\`), import('./lazy')];
    import './service';
    import './shadow';
    import './types';
    import type {} from './never';
    import '@lib';
    import '#mapped/one';
    import './glob';
    import './plain.js';
    import './typed.js';
    import './required';
    import data from './data.json';
    import './styles.css';
    export {data};
  `,
  'src/service.ts': `
    import {Injectable, Inject, InjectionToken} from '@angular/core';
    import {Injected} from 'injected';
    import {Token} from 'types-token';
    import {Plain} from 'types-plain-class';
    const TOKEN = new InjectionToken<Token>('token');
    @Injectable({providedIn: 'root'})
    export class Service { constructor(private a: Injected | null, @Inject(TOKEN) private b: Token) {} }
    export class NotAngular { constructor(private a: Plain) {} }
  `,
  // A use of another variable of the same name is no use of the import.
  'src/shadow.ts': `
    import {H} from 'types-in-file';
    import {thing} from 'shadow';
    export const f = (H: string) => H;
    export const g = (other: H) => thing;
  `,
  'src/types.ts': `export interface Nothing {}`,
  'src/never.ts': `import 'types-unused';`,
  'src/lazy.ts': `import {thing} from 'in-lib';\nexport default thing;`,
  'src/glob.ts': `export const pages = import.meta.glob('./pages/*.ts');`,
  'src/pages/one.ts': `import 'in-glob';`,
  'src/plain.js': `import 'in-js';`,
  'src/typed.js': `import 'in-typed-js';`,
  'src/typed.d.ts': `export {};`,
  'src/required.ts': `declare const require: any;\nexport const a = typeof window === 'object' ? 1 : require('in-required');`,
  'src/data.json': '{}',
  'src/styles.css': '',
  // The tsconfig says one thing, and the app's alias another.
  'lib/typescript.ts': `import 'types-unused';`,
  'lib/vite.ts': `import 'in-alias';`,
  'mapped/one.ts': `import './two';`,
  'mapped/two.ts': `import 'in-paths';`,
};

/** `files` in a folder of their own, with every package installed there. Gives a scan's packages and the files Vite read for it. */
function app(t, {files = APP, compilerOptions = {}, tsconfig: more = {}} = {}) {
  const root = fs.mkdtempSync(path.join(tmp, 'dependency-scan-'));
  t.after(() => fs.rmSync(root, {recursive: true}));
  const write = (file, text) => {
    fs.mkdirSync(path.dirname(path.join(root, file)), {recursive: true});
    fs.writeFileSync(path.join(root, file), text);
  };
  Object.entries(files).forEach(([file, text]) => write(file, text));
  for (const name of PACKAGES) {
    const isTypes = name.startsWith('types-');
    write(`node_modules/${name}/package.json`, JSON.stringify({name, version: '1.0.0', type: 'module', ...(isTypes ? {types: './index.d.ts', exports: {'.': {types: './index.d.ts'}}} : {main: './index.js'})}));
    write(`node_modules/${name}/index.d.ts`, 'export declare const thing: any;');
    if (!isTypes) {
      write(`node_modules/${name}/index.js`, 'export const thing = 1;\nexport const value = 1;\nexport class Injected {}\nexport default 1;');
    }
  }
  const paths = {'@lib': ['./lib/typescript.ts'], '#mapped/*': ['./mapped/*']};
  write('tsconfig.json', JSON.stringify({compilerOptions: {target: 'es2022', module: 'preserve', moduleResolution: 'bundler', strict: true, paths, ...compilerOptions}, files: ['src/main.ts'], ...more}));
  const scan = async (plugins, config = {}, environment = 'client') => {
    const read = new Map();
    const witness = {name: 'witness', transform: (code, id) => void read.set(path.relative(root, id), !code.includes('ngp-scan:'))};
    const {logger, messages} = recordingLogger();
    const cacheDir = path.join(root, '.vite', String(Math.random()));
    const alias = {'@lib': path.join(root, 'lib/vite.ts')};
    const optimizeDeps = {rolldownOptions: {plugins: [witness]}};
    const server = await createServer({
      root, cacheDir, configFile: false, customLogger: logger, plugins, resolve: {alias, tsconfigPaths: true}, server: {middlewareMode: true, ws: false},
      ...(environment === 'client' ? {optimizeDeps} : {environments: {[environment]: {optimizeDeps}}}), ...config,
    });
    try {
      const {depsOptimizer} = server.environments[environment];
      await depsOptimizer.scanProcessing;
      const {discovered, optimized} = depsOptimizer.metadata;
      // Vite bundles them next, which outlives the server. The folder has to.
      await Promise.all(Object.values(discovered).map(({processing}) => processing));
      assert.deepEqual(messages.errors, []);
      return {found: Object.keys({...discovered, ...optimized}).sort(), read: [...read].filter(([file, isRead]) => isRead && !/node_modules|\0/.test(file)).map(([file]) => file).sort()};
    } finally {
      await server.close();
    }
  };
  return {scan, write, root};
}

test("the engine's scan finds what Vite's does, and reads next to nothing", async (t) => {
  const {scan} = app(t);
  const vite = await scan([]);
  const engine = await scan(ngp({toolchain, tsconfig: 'tsconfig.json'}));
  // Vite's transform drops a class that's only injected. Angular's compiler doesn't.
  assert.deepEqual(engine.found, [...vite.found, 'injected'].sort());
  assert.deepEqual(vite.found, ['@angular/core', ...PACKAGES.filter((name) => !name.startsWith('types-') && name !== 'injected')].sort());
  assert.ok(vite.read.includes('src/main.ts'));
  // What the page is, a glob that's Vite's own, a require, an alias to a file outside the program and plain JavaScript.
  assert.deepEqual(engine.read, ['index.html', 'lib/vite.ts', 'src/glob.ts', 'src/pages/one.ts', 'src/plain.js', 'src/required.ts', 'src/typed.js']);
});

test('without an alias, the engine follows the paths of the tsconfig when Vite does', async (t) => {
  const files = {'index.html': APP['index.html'], 'src/main.ts': `import '@mapped/one';\nimport '@exact';`, 'mapped/one.ts': `import 'in-paths';`, 'exact.ts': `import {thing} from 'value';\nexport {thing};`};
  const {scan} = app(t, {files, compilerOptions: {paths: {'@mapped/*': ['./mapped/*'], '@exact': ['./exact.ts']}}});
  const served = [];
  const spy = {name: 'spy', resolveId: (id) => void served.push(id)};
  const plugins = () => [spy, ...ngp({toolchain, tsconfig: 'tsconfig.json'})];
  const {found, read} = await scan(plugins(), {resolve: {tsconfigPaths: true}});
  assert.deepEqual([found, read], [['in-paths', 'value'], ['index.html']]);
  assert.ok(!served.includes('@mapped/one') && !served.includes('@exact'), 'nobody had to resolve a mapped path');
  // Vite doesn't know them here, and says so. The app has to be fixed, so it isn't hidden.
  await assert.rejects(scan(plugins(), {resolve: {}}), /@mapped\/one/);
});

test('verbatimModuleSyntax keeps an import of which nothing is used', async (t) => {
  const files = {'index.html': APP['index.html'], 'src/main.ts': `import {type A} from 'value';\nimport type {B} from 'types-import';\nexport type C = A | B;`};
  for (const verbatimModuleSyntax of [true, false]) {
    const {scan} = app(t, {files, compilerOptions: {verbatimModuleSyntax}});
    const [vite, engine] = [await scan([]), await scan(ngp({toolchain, tsconfig: 'tsconfig.json'}))];
    assert.deepEqual(engine.found, vite.found);
    assert.deepEqual(engine.found, verbatimModuleSyntax ? ['value'] : []);
  }
});

test("a library's main entry point brings those it is made of, which compiled code imports", async (t) => {
  const files = {'index.html': APP['index.html'], 'src/main.ts': `import {NavModule} from 'ui';\nimport 'value';\nexport default NavModule;`};
  const {scan, write} = app(t, {files});
  write('package.json', JSON.stringify({dependencies: {ui: '1.0.0', value: '1.0.0'}}));
  const entry = (name) => ({types: `./${name}.d.ts`, default: `./fesm2022/${name}.mjs`});
  write('node_modules/ui/package.json', JSON.stringify({name: 'ui', version: '1.0.0', type: 'module', peerDependencies: {'@angular/core': '*'}, module: './fesm2022/ui.mjs', exports: {'.': entry('ui'), './nav': entry('nav'), './tabs': entry('tabs'), './testing': entry('testing')}}));
  write('node_modules/ui/ui.d.ts', "export * from 'ui/nav';\nexport {Tab} from 'ui/tabs';");
  write('node_modules/ui/fesm2022/ui.mjs', "import {Tab} from 'ui/tabs';\nexport * from 'ui/nav';\nexport { Tab } from 'ui/tabs';\nexport * from '@angular/core';\nexport const text = \"export * from 'ui/testing'\";\n");
  for (const [name, cls] of [['nav', 'NavModule'], ['tabs', 'Tab'], ['testing', 'Harness']]) {
    write(`node_modules/ui/${name}.d.ts`, `export declare class ${cls} {}`);
    write(`node_modules/ui/fesm2022/${name}.mjs`, `export class ${cls} {}`);
  }
  assert.deepEqual((await scan([])).found, ['ui', 'value']);
  assert.deepEqual((await scan(ngp({toolchain, tsconfig: 'tsconfig.json'}))).found, ['ui', 'ui/nav', 'ui/tabs', 'value']);
});

test('polyfills are found, which no source names', async (t) => {
  const files = {'index.html': APP['index.html'], 'src/main.ts': `import 'value';\n`, 'src/main.server.ts': `import './main';\nexport default async () => '';`, 'src/polyfills.ts': `import 'side-effect';\n`};
  const {scan} = app(t, {files, tsconfig: {files: ['src/main.ts', 'src/main.server.ts']}});
  const plugins = () => ngp({toolchain, tsconfig: 'tsconfig.json', polyfills: ['zone.js', 'src/polyfills.ts'], ssr: {entry: 'src/main.server.ts'}});
  assert.deepEqual((await scan(plugins())).found, ['side-effect', 'value', 'zone.js']);
  const server = (await scan(plugins(), {}, 'ssr')).found;
  assert.deepEqual(server.filter((name) => !name.startsWith('@angular/')), ['value', 'zone.js/node']);
});

test('the ssr environment gets its packages the same way', async (t) => {
  const files = {...APP, 'src/main.server.ts': `import {thing} from '@angular/common';\nimport './main';\nexport default async () => String(thing);`};
  const {scan} = app(t, {files, tsconfig: {files: ['src/main.ts', 'src/main.server.ts']}});
  const {found, read} = await scan(ngp({toolchain, tsconfig: 'tsconfig.json', ssr: {entry: 'src/main.server.ts'}}), {}, 'ssr');
  assert.ok(found.includes('@angular/common') && found.includes('@angular/core'), String(found));
  assert.ok(!read.includes('src/main.ts') && !read.includes('src/main.server.ts'), String(read));
});

test("Vite scans the app itself when the program can't be read", async (t) => {
  const {scan, write} = app(t);
  // How the engine tells @angular/core, whose program it doesn't read.
  write('src/r3_symbols.ts', '');
  write('tsconfig.json', JSON.stringify({compilerOptions: {target: 'es2022', module: 'preserve', moduleResolution: 'bundler'}, files: ['src/main.ts', 'src/r3_symbols.ts']}));
  const {found, read} = await scan(ngp({toolchain, tsconfig: 'tsconfig.json', entryOnlyTsconfig: false}));
  assert.ok(read.includes('src/main.ts'));
  assert.deepEqual(found, (await scan([])).found);
});
