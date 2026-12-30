// What the engine does so that a dev server needn't load Angular's compiler for it: read the
// compiler options from the tsconfig, and scope stylesheets.
//
//   node --test toolchain/fullsend-napi/without-angular.test.mjs     (after build-engines.sh fullsend-native)
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {pathToFileURL} from 'node:url';

const here = import.meta.dirname;
const {FullSendCompiler, encapsulateStyle} = createRequire(import.meta.url)(process.env.ENGINE ?? path.join(here, '../out/engines/fullsend-native/ng_fullsend.node'));
/** Where pnpm puts it, and where a hoisted install does. */
const angular = ['../../packages/vite-plugin-ngp/node_modules/@angular', '../../node_modules/@angular'].map((folder) => path.join(here, folder)).find(fs.existsSync);
const ng = await import(pathToFileURL(path.join(angular, 'compiler/fesm2022/compiler.mjs')).href);

test('compiles with the options the tsconfig sets, unless the request sets them', async (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'options-')));
  t.after(() => fs.rmSync(root, {recursive: true, force: true}));
  fs.mkdirSync(path.join(root, 'node_modules'));
  fs.symlinkSync(angular, path.join(root, 'node_modules/@angular'));
  const file = path.join(root, 'app.ts');
  const text = `import {Component, NgModule} from '@angular/core';\n@Component({selector: 'app-root', standalone: false, template: '<p i18n>Hi {n, plural, =1 {one\\r\\n} other {more}}</p>'})\nexport class App { n = 1; }\n@NgModule({declarations: [App]})\nexport class AppModule {}\n`;
  fs.writeFileSync(file, text);
  const compile = async (angularCompilerOptions, request = {}) => {
    fs.writeFileSync(path.join(root, 'tsconfig.base.json'), JSON.stringify({angularCompilerOptions}));
    fs.writeFileSync(path.join(root, 'tsconfig.json'), JSON.stringify({extends: './tsconfig.base.json', compilerOptions: {target: 'es2022', module: 'preserve', moduleResolution: 'bundler'}, files: ['app.ts']}));
    const compiler = new FullSendCompiler(JSON.stringify({tsconfigPath: path.join(root, 'tsconfig.json'), rootDir: root, enableHmr: false, externalRuntimeStyles: true, ...request}));
    const {code, diagnostics} = await compiler.processFile(file, text);
    await compiler.close();
    assert.equal(diagnostics, '[]');
    return code;
  };
  const defaults = {supportJitMode: true, enableI18nLegacyMessageIdFormat: true, i18nNormalizeLineEndingsInICUs: false};
  const usual = await compile({});
  assert.equal(usual, await compile({}, defaults));
  for (const [name, value] of Object.entries(defaults)) {
    const set = await compile({[name]: !value});
    assert.equal(set, await compile({}, {[name]: !value}), name);
    assert.equal(await compile({[name]: !value}, {[name]: value}), usual, name);
    if (name !== 'i18nNormalizeLineEndingsInICUs') assert.notEqual(set, usual, name);
  }
});

test('scopes a stylesheet as Angular does', () => {
  const sheets = [
    '.x { color: red; } :host { display: block; }',
    ':host(.a, .b):hover > .c::before, :host-context(.dark) .d ~ e { --x: "}"; }',
    '@media (width > 1px) { .a { & .b { color: red } } } @keyframes k { from { top: 0 } } .k { animation: k 1s, other 2s }',
    '/* a comment\n */\n@font-face { font-family: X }\n::ng-deep .y .z, p:not(.q):is(a, b) { content: "\\201C" }\n/*# sourceMappingURL=x.css.map */',
    '@layer a, b; @container (min-width: 1px) { .é { color: red } } @supports (display: grid) { a, b { c: d } }',
  ];
  for (const css of sheets) {
    assert.equal(encapsulateStyle(css, 'ng-c1'), ng.encapsulateStyle(css, 'ng-c1'));
  }
});
