// NgModule apps in the dev server with HMR (#198). ngp's HMR output has every component of an
// NgModule import every other, and native ES modules then read a class before it's defined. The
// plugin has the NgModule's file set each component's scope instead (src/remote-scopes.ts).
//
// These tests run the modules the dev server serves, in Node, in the orders a browser may ask for
// them, since the bug is in the order they run and not in their text. Run `pnpm build` first;
// needs an ngp toolchain build.

import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as path from './paths.mjs';
import {after, before, test} from 'node:test';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {createServer, parseSync} from 'vite';
import {ngp} from '../dist/index.js';
import {setScopesCode} from '../dist/remote-scopes.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '../../..');
const toolchain = process.env.NGP_TOOLCHAIN ?? path.join(repo, 'toolchain/out');

// Before @angular/core loads: with it on, each compiled component asks the dev server for its
// update module as soon as it's defined, and there's no server behind these file: URLs.
globalThis.ngDevMode = false;

const component = (name, selector, template) =>
  `import {Component} from '@angular/core';\n\n@Component({selector: '${selector}', standalone: false, ${template}})\nexport class ${name} {}\n`;

/**
 * SharedModule has what makes a scope hard to find and easy to get wrong: components behind a
 * barrel, one of them renamed on the way; a pipe and a directive spread in from an array, through
 * a tsconfig alias; a component that extends another; and a component another module exports.
 * AliasModule's one component is only reachable through an alias, and PipesModule declares no
 * component at all. Both load lazily: the analyzer knows a module that the entry reaches, by an
 * `import` or an `import()`, and no other.
 */
const APP = {
  'tsconfig.json': JSON.stringify({
    compilerOptions: {
      strict: true,
      target: 'ES2022',
      module: 'preserve',
      moduleResolution: 'bundler',
      experimentalDecorators: true,
      skipLibCheck: true,
      paths: {'@extras': ['./src/extras.ts'], '@deep/*': ['./src/deep/*']},
    },
    include: ['src/**/*.ts'],
  }),
  'src/main.ts':
    "import {bootstrapApplication} from '@angular/platform-browser';\nimport {App} from './app';\n\n" +
    "export const lazy = [() => import('./alias.module'), () => import('./pipes.module')];\n\nbootstrapApplication(App);\n",
  'src/app.ts':
    "import {Component} from '@angular/core';\nimport {SharedModule} from './shared.module';\n\n" +
    "@Component({selector: 'app-root', imports: [SharedModule], template: '<app-a />'})\nexport class App {}\n",
  'src/shared.module.ts':
    "import {NgModule} from '@angular/core';\n" +
    "import {BaseComponent} from './base';\n" +
    "import {SubComponent} from './sub';\n" +
    "import {AComponent, Bee} from './widgets';\n" +
    "import {EXTRAS} from '@extras';\n" +
    "import {OtherModule} from './other.module';\n\n" +
    '@NgModule({\n  declarations: [BaseComponent, SubComponent, AComponent, Bee, ...EXTRAS],\n  imports: [OtherModule],\n  exports: [AComponent, Bee],\n})\n' +
    'export class SharedModule {}\n',
  'src/widgets/index.ts': "export * from './a';\nexport {BComponent as Bee} from './b';\n",
  'src/widgets/a.ts': component('AComponent', 'app-a', "templateUrl: './a.html'"),
  'src/widgets/a.html': '<p id="a">A</p>\n',
  'src/widgets/b.ts': component('BComponent', 'app-b', "template: '<p>B</p>'"),
  // base.ts is the module's first import, so it's the first of the two a browser runs. With
  // sub.ts in its scope imports, sub.ts ran first and extended a class that didn't exist yet.
  'src/base.ts': component('BaseComponent', 'app-base', "template: '<p>base</p>'"),
  'src/sub.ts':
    "import {Component} from '@angular/core';\nimport {BaseComponent} from './base';\n\n" +
    "@Component({selector: 'app-sub', standalone: false, template: '<p>sub</p>'})\nexport class SubComponent extends BaseComponent {}\n",
  'src/extras.ts':
    "import {Directive, Pipe} from '@angular/core';\n\n" +
    "@Pipe({name: 'twice', standalone: false})\nexport class TwicePipe {\n  transform(value: number) {\n    return value * 2;\n  }\n}\n\n" +
    "@Directive({selector: '[appMark]', standalone: false})\nexport class MarkDirective {}\n\n" +
    'export const EXTRAS = [TwicePipe, MarkDirective];\n',
  'src/other.module.ts':
    "import {NgModule} from '@angular/core';\nimport {CComponent} from './c';\n\n" +
    '@NgModule({declarations: [CComponent], exports: [CComponent]})\nexport class OtherModule {}\n',
  'src/c.ts': component('CComponent', 'app-c', "template: '<p>C</p>'"),
  'src/alias.module.ts':
    "import {NgModule} from '@angular/core';\nimport {DComponent} from '@deep/d';\n\n" +
    '@NgModule({declarations: [DComponent], exports: [DComponent]})\nexport class AliasModule {}\n',
  'src/deep/d.ts': component('DComponent', 'app-d', "template: '<p>D</p>'"),
  'src/pipes.module.ts':
    "import {NgModule, Pipe} from '@angular/core';\n\n" +
    "@Pipe({name: 'shout', standalone: false})\nexport class ShoutPipe {\n  transform(value: string) {\n    return value.toUpperCase();\n  }\n}\n\n" +
    '@NgModule({declarations: [ShoutPipe], exports: [ShoutPipe]})\nexport class PipesModule {}\n',
};

let root;
const aliases = () => ({'@extras': path.join(root, 'src/extras.ts'), '@deep': path.join(root, 'src/deep')});
/** One dev server per `hmr` value, started when a test first asks. */
const servers = new Map();
let runs = 0;

async function serverWith(hmr) {
  if (!servers.has(hmr)) {
    servers.set(
      hmr,
      await createServer({
        root,
        cacheDir: path.join(root, `.vite-${hmr}`),
        configFile: false,
        logLevel: 'silent',
        resolve: {alias: aliases()},
        plugins: [ngp({toolchain, typeCheck: false, hmr})],
        server: {middlewareMode: true, ws: false},
      }),
    );
  }
  return servers.get(hmr);
}

/** A module as the dev server hands it to the browser. */
async function served(server, url) {
  const result = await server.environments.client.transformRequest(url);
  assert.ok(result, `${url} isn't served`);
  return result.code;
}

/** The module specifiers `code` imports or re-exports from, with where each one stands. */
function staticImports(code) {
  const {program, errors} = parseSync('module.js', code, {sourceType: 'module'});
  assert.deepEqual(errors, []);
  return program.body
    .filter((s) => /^(Import|ExportNamed|ExportAll)Declaration$/.test(s.type) && s.source)
    .map((s) => ({specifier: s.source.value, start: s.source.start, end: s.source.end}));
}

/**
 * Runs the modules the dev server serves for `entries`, in that order, as a browser would for a
 * page that imports them in that order, and resolves to each entry's exports. Every module the
 * entries reach is written out with its imports pointed at the other files written, at the real
 * `@angular/*` packages, and at stand-ins for Vite's client and the plugin's.
 */
async function run(server, entries) {
  const dir = path.join(root, '.run', String(runs++));
  const written = new Set();
  const fileFor = (url) => path.join(dir, `${url.slice(1)}.mjs`);
  const write = async (url) => {
    if (written.has(url)) {
      return;
    }
    written.add(url);
    let code = await served(server, url);
    const from = path.dirname(fileFor(url));
    // From the end, so the positions before each edit stay valid.
    for (const {specifier, start, end} of staticImports(code).reverse()) {
      let target;
      if (specifier === '/@vite/client') {
        target = path.relative(from, path.join(dir, 'vite-client.mjs'));
      } else if (specifier.endsWith('ngp:pending-updates')) {
        target = path.relative(from, path.join(dir, 'pending-updates.mjs'));
      } else if (specifier.startsWith('/src/')) {
        // Without the `?t=` Vite adds to a module the watcher has reported.
        const module = specifier.split('?')[0];
        await write(module);
        target = path.relative(from, fileFor(module));
      } else {
        // A pre-bundled dependency: `/.vite-true/deps/@angular_core.js?v=1a2b3c4d`.
        const dependency = /\/deps\/(@angular)_(\w+)\.js/.exec(specifier);
        assert.ok(dependency, `${url} imports ${specifier}, which this test can't place`);
        target = `${dependency[1]}/${dependency[2]}`;
      }
      const relative = target.startsWith('@') || target.startsWith('.') ? target : `./${target}`;
      code = code.slice(0, start) + JSON.stringify(relative.split(path.sep).join('/')) + code.slice(end);
    }
    await fs.mkdir(from, {recursive: true});
    await fs.writeFile(fileFor(url), code);
  };
  await fs.mkdir(dir, {recursive: true});
  await fs.writeFile(
    path.join(dir, 'vite-client.mjs'),
    'export const createHotContext = () => ({on() {}, send() {}});\nexport const injectQuery = (url) => url;\n',
  );
  await fs.writeFile(path.join(dir, 'pending-updates.mjs'), 'export const pending = new Set();\n');
  for (const url of entries) {
    await write(url);
  }
  const modules = [];
  for (const url of entries) {
    modules.push(await import(pathToFileURL(fileFor(url)).href));
  }
  return modules;
}

/** The names of the classes a compiled component matches its template against. */
const scopeOf = (type) => ({
  directives: (type.ɵcmp.directiveDefs?.() ?? []).map((def) => def.type.name).sort(),
  pipes: (type.ɵcmp.pipeDefs?.() ?? []).map((def) => def.name).sort(),
});

before(async () => {
  // Inside the repo, so Angular resolves from the root node_modules.
  root = path.join(here, '.tmp', 'remote-scopes');
  await fs.rm(root, {recursive: true, force: true});
  for (const [name, content] of Object.entries(APP)) {
    await fs.mkdir(path.dirname(path.join(root, name)), {recursive: true});
    await fs.writeFile(path.join(root, name), content);
  }
});

after(async () => {
  for (const server of servers.values()) {
    await server.close();
  }
  if (root) {
    // A server that closes while Vite is still writing its pre-bundled dependencies leaves the
    // folder filling up for a moment.
    await fs.rm(root, {recursive: true, force: true, maxRetries: 10, retryDelay: 100});
  }
});

test('the components of one NgModule load in any order', async () => {
  const server = await serverWith(true);
  // The module's own order, then each component first, as a route or a dialog that imports one
  // component directly would have it.
  const orders = [
    ['/src/shared.module.ts'],
    ['/src/base.ts', '/src/shared.module.ts'],
    ['/src/sub.ts', '/src/shared.module.ts'],
    ['/src/widgets/a.ts', '/src/shared.module.ts'],
    ['/src/widgets/b.ts', '/src/widgets/a.ts', '/src/shared.module.ts'],
    ['/src/app.ts'],
  ];
  for (const order of orders) {
    await assert.doesNotReject(run(server, order), `loading ${order.join(', then ')}`);
  }
});

test('a component an NgModule declares imports nothing for its scope', async () => {
  const server = await serverWith(true);
  for (const url of ['/src/widgets/a.ts', '/src/widgets/b.ts', '/src/base.ts', '/src/c.ts']) {
    const code = await served(server, url);
    const app = staticImports(code).map((i) => i.specifier).filter((s) => s.startsWith('/src/'));
    assert.deepEqual(app, [], `${url} imports ${app.join(', ')}`);
    assert.doesNotMatch(code, /\bdependencies:/, url);
  }
  // Only what its own code imports.
  const sub = staticImports(await served(server, '/src/sub.ts')).map((i) => i.specifier).filter((s) => s.startsWith('/src/'));
  assert.deepEqual(sub, ['/src/base.ts']);
});

test("the NgModule's file gives every component it declares the module's scope", async () => {
  const server = await serverWith(true);
  const [shared, a, b, base, sub, extras, c] = await run(server, [
    '/src/shared.module.ts',
    '/src/widgets/a.ts',
    '/src/widgets/b.ts',
    '/src/base.ts',
    '/src/sub.ts',
    '/src/extras.ts',
    '/src/c.ts',
  ]);
  assert.ok(shared.SharedModule);
  const scope = {
    directives: ['AComponent', 'BComponent', 'BaseComponent', 'CComponent', 'MarkDirective', 'SubComponent'],
    pipes: ['twice'],
  };
  for (const type of [a.AComponent, b.BComponent, base.BaseComponent, sub.SubComponent]) {
    assert.deepEqual(scopeOf(type), scope, type.name);
  }
  // SubComponent's definition is its own, not the one it would inherit from BaseComponent.
  assert.notEqual(sub.SubComponent.ɵcmp, base.BaseComponent.ɵcmp);
  // Another module's component keeps that module's scope, and a directive gets none.
  assert.deepEqual(scopeOf(c.CComponent), {directives: ['CComponent'], pipes: []});
  assert.equal(Object.hasOwn(extras.MarkDirective, 'ɵcmp'), false);
});

// Angular renders such a component without a word, with its child elements left empty.
test("a component warns when it renders before its NgModule's file has run", async (t) => {
  const server = await serverWith(true);
  const warnings = [];
  t.mock.method(console, 'warn', (message) => warnings.push(message));
  // A dialog or a route that imports one component, on a page that hasn't loaded its NgModule.
  const [alone] = await run(server, ['/src/widgets/a.ts']);
  assert.deepEqual(warnings, [], 'loading the file warns of nothing');
  assert.deepEqual(scopeOf(alone.AComponent), {directives: [], pipes: []});
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /^\[vite-plugin-ngp\] AComponent rendered before the file of the NgModule that declares it was loaded/);
  assert.match(warnings[0], /troubleshooting\/#ngmodule-not-loaded$/);

  // The NgModule's file replaces that scope, so a page that loads it first never sees the warning.
  warnings.length = 0;
  const [a] = await run(server, ['/src/widgets/a.ts', '/src/shared.module.ts']);
  assert.ok(scopeOf(a.AComponent).directives.includes('BComponent'));
  assert.deepEqual(warnings, []);
});

test('a module finds its scope through an alias, and one with no component gets no scope code', async () => {
  const server = await serverWith(true);
  const [, d] = await run(server, ['/src/alias.module.ts', '/src/deep/d.ts']);
  assert.deepEqual(scopeOf(d.DComponent), {directives: ['DComponent'], pipes: []});
  assert.doesNotMatch(await served(server, '/src/pipes.module.ts'), /setComponentScope/);
});

test("a component's update module reads what its module on the page passes", async () => {
  const server = await serverWith(true);
  const page = await served(server, '/src/widgets/a.ts');
  // The namespaces the page's module hands to an update: `ɵɵreplaceMetadata(Class, update, [i0, ...], ...)`.
  const passed = /ɵɵreplaceMetadata\(\s*AComponent,\s*m\.default,\s*\[([^\]]*)\]/.exec(page);
  assert.ok(passed, page);
  const namespaces = passed[1].split(',').filter((n) => n.trim()).length;

  const compiler = await server.config.plugins.find((p) => p.name === 'vite-plugin-ngp').api.getCompiler('client');
  const [update] = await compiler.hmrUpdates(path.join(root, 'src/widgets/a.ts'), path.join(root, 'src/widgets/a.html'));
  assert.ok(update, 'no update module for AComponent');
  const read = [...update.code.matchAll(/ɵɵnamespaces\[(\d+)\]/g)].map((m) => Number(m[1]));
  assert.ok(read.length > 0, update.code);
  assert.ok(Math.max(...read) < namespaces, `the update reads namespace ${Math.max(...read)}, and the page passes ${namespaces}:\n${update.code}`);
  assert.doesNotMatch(update.code, /\bdependencies:/);
});

// The scope is written into the NgModule's file, so the file has to compile again whenever the
// scope changes. Nothing in the plugin tracks that: the analyzer reports every file that imports
// an edited one as stale, however far up, and a module's scope only changes through its imports.
test("a change to an NgModule's scope makes its file stale", async () => {
  const server = await serverWith(true);
  // As a page load would: the compiler has seen the module and a component it declares.
  await served(server, '/src/shared.module.ts');
  await served(server, '/src/widgets/a.ts');
  const compiler = await server.config.plugins.find((p) => p.name === 'vite-plugin-ngp').api.getCompiler('client');
  const other = path.join(root, 'src/other.module.ts');
  const before = APP['src/other.module.ts'];
  const content =
    "import {Directive, NgModule} from '@angular/core';\nimport {CComponent} from './c';\n\n" +
    "@Directive({selector: '[appNew]', standalone: false})\nexport class NewDirective {}\n\n" +
    '@NgModule({declarations: [CComponent, NewDirective], exports: [CComponent, NewDirective]})\nexport class OtherModule {}\n';
  // Straight to the compiler, as the watcher's report would reach it: the file on disk stays as
  // it is, so no watcher has anything to say to the other tests.
  try {
    const {stale} = await compiler.update(other, content, 'watcher');
    assert.ok(stale.includes(path.join(root, 'src/shared.module.ts')), `stale: ${stale.join(', ')}`);
    const result = await compiler.transform(path.join(root, 'src/shared.module.ts'), APP['src/shared.module.ts']);
    assert.match(result.code, /const ɵngpDirectives = \(\) => \[[^\]]*\.NewDirective\b/);
  } finally {
    await compiler.update(other, before, 'watcher');
  }
});

// The analyzer finds no NgModule for any component of one it can't read, and it doesn't report them
// once it can again.
test("repairing what an NgModule declares compiles the module's other components again", async () => {
  const server = await serverWith(true);
  const compiler = await server.config.plugins.find((p) => p.name === 'vite-plugin-ngp').api.getCompiler('client');
  const other = path.join(root, 'src/widgets/a.ts');
  await served(server, '/src/shared.module.ts');
  const compile = async () => (await compiler.transform(other, APP['src/widgets/a.ts'])).code;
  const declared = await compile();
  assert.match(declared, /rendered before the file of the NgModule/);
  const breaks = {
    'src/sub.ts': [(text) => text.replace('export class', 'class'), () => ''],
    'src/shared.module.ts': [(text) => text.replace('@NgModule({', '@NgModule({{')],
  };
  for (const [name, ways] of Object.entries(breaks)) {
    for (const way of ways) {
      const file = path.join(root, name);
      const broken = way(APP[name]);
      assert.notEqual(broken, APP[name]);
      try {
        const {stale} = await compiler.update(file, broken, 'watcher');
        assert.ok(stale.includes(other), `not reported when ${name} broke: ${stale.join(', ')}`);
        assert.notEqual(await compile(), declared);
      } finally {
        const {stale} = await compiler.update(file, APP[name], 'watcher');
        assert.ok(stale.includes(other), `not reported when ${name} was repaired: ${stale.join(', ')}`);
      }
      assert.equal(await compile(), declared);
    }
  }
});

test('without HMR a component lists what its template uses, as before', async () => {
  const server = await serverWith(false);
  assert.doesNotMatch(await served(server, '/src/shared.module.ts'), /setComponentScope/);
  // AComponent's template uses nothing, so it has no dependencies either way. App's uses AComponent.
  const app = await served(server, '/src/app.ts');
  assert.match(app, /dependencies: \[[^\]]*AComponent/);
  await assert.doesNotReject(run(server, ['/src/base.ts', '/src/shared.module.ts']));
});

test('setScopesCode writes one list of directives and one of pipes for a module', () => {
  const local = (name) => ({localAlias: name, typecheckImport: {specifier: `./${name}`, symbol: name}});
  const imported = (specifier, symbol) => ({consumerImport: {specifier, symbol}, typecheckImport: {specifier, symbol}});
  const isComponent = "Object.getOwnPropertyDescriptor(ɵngpType, 'ɵcmp')?.value";
  const code = setScopesCode(
    [],
    [
      {
        declarations: [local('A'), local('Renamed'), imported('./extras', 'Mark')],
        scope: [
          {declarationType: 'directive', refInDeclaringModule: imported('@angular/common', 'NgIf')},
          {declarationType: 'pipe', pipeName: 'date', refInDeclaringModule: imported('@angular/common', 'DatePipe')},
          {declarationType: 'component', refInDeclaringModule: local('A')},
          {declarationType: 'component', refInDeclaringModule: local('Renamed')},
          {declarationType: 'directive', refInDeclaringModule: imported('./extras', 'Mark')},
          // The module's own `date` pipe comes after the imported one, and wins.
          {declarationType: 'pipe', pipeName: 'date', refInDeclaringModule: local('OwnDatePipe')},
          // An NgModule in the scope isn't a directive, and a declaration nothing can name is left out.
          {declarationType: 'ngmodule', refInDeclaringModule: local('SomeModule')},
          {declarationType: 'directive'},
        ],
      },
    ],
  );
  assert.equal(
    code,
    [
      '',
      "import {ɵɵsetComponentScope as ɵngpSetComponentScope} from '@angular/core';",
      'import * as ɵngpScope0 from "@angular/common";',
      'import * as ɵngpScope1 from "./extras";',
      '{',
      '  const ɵngpDirectives = () => [ɵngpScope0.NgIf, A, Renamed, ɵngpScope1.Mark];',
      '  const ɵngpPipes = () => [OwnDatePipe];',
      '  for (const ɵngpType of [A, Renamed, ɵngpScope1.Mark]) {',
      `    if (${isComponent}) ɵngpSetComponentScope(ɵngpType, ɵngpDirectives, ɵngpPipes);`,
      '  }',
      '}',
      '',
    ].join('\n'),
  );

  // A file's own components come first, so an NgModule in the same file replaces their scope.
  const both = setScopesCode(['A', 'B'], [{declarations: [local('A')], scope: [{declarationType: 'component', refInDeclaringModule: local('A')}]}]);
  const lines = both.split('\n');
  assert.equal(lines[2], 'for (const ɵngpType of [A, B]) {');
  assert.match(lines[3], /^  if \(Object\.getOwnPropertyDescriptor\(ɵngpType, 'ɵcmp'\)\?\.value\) ɵngpSetComponentScope\(ɵngpType, \(\) => \(console\.warn\(.*\), \[\]\), \[\]\);$/);
  assert.equal(lines[6], '  const ɵngpDirectives = () => [A];');
  assert.equal(setScopesCode([], []), '');
});

test('a restarted server gives an unchanged NgModule the scope its components have now', async () => {
  const cacheDir = path.join(root, '.vite-restart');
  const start = () => createServer({root, cacheDir, configFile: false, logLevel: 'silent', resolve: {alias: aliases()}, plugins: [ngp({toolchain, typeCheck: false})], server: {middlewareMode: true, ws: false}});
  const other = path.join(root, 'src/other.module.ts');
  const original = await fs.readFile(other, 'utf8');
  let server = await start();
  try {
    // OtherModule's own scope is in its file. A's is in SharedModule's, and has what OtherModule exports.
    assert.match(await served(server, '/src/shared.module.ts'), /CComponent/);
    await server.close();
    await fs.writeFile(other, original.replace('exports: [CComponent]', 'exports: []'));
    server = await start();
    assert.doesNotMatch(await served(server, '/src/shared.module.ts'), /CComponent/);
  } finally {
    await server.close();
    await fs.writeFile(other, original);
  }
});
