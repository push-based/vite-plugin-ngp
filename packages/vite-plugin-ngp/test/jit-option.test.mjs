// The `jit` option keeps what Angular's JIT compiler needs, in builds and in the dev server:
// libraries linked with `linkerJitMode`, and `ngJitMode` true, so NgModules keep their scopes
// and a component compiled in the browser can use what they export. Run `pnpm build` first;
// needs an ngp toolchain build.

import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {createServer} from 'vite';
import {ngp} from '../dist/index.js';
import {build, readOutput, toolchain} from './fixture.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

/**
 * An app whose own NgModule re-exports CommonModule, as ThingsBoard's SharedModule does for the
 * widgets it compiles in the browser. Written inside the repo so it resolves @angular/*.
 */
async function app(label) {
  const root = path.join(here, '.tmp', `jit-option-${label}`);
  await fs.rm(root, {recursive: true, force: true});
  await fs.mkdir(path.join(root, 'src'), {recursive: true});
  const files = {
    'index.html': '<!doctype html><app-root></app-root><script type="module" src="/src/main.ts"></script>\n',
    'tsconfig.json': JSON.stringify({compilerOptions: {target: 'ES2022', module: 'es2022', moduleResolution: 'bundler', strict: true}, files: ['src/main.ts']}),
    'src/shared.module.ts': `import {NgModule} from '@angular/core';
import {CommonModule} from '@angular/common';

@NgModule({imports: [CommonModule], exports: [CommonModule]})
export class SharedModule {}
`,
    'src/main.ts': `import {Component} from '@angular/core';
import {bootstrapApplication} from '@angular/platform-browser';
import {SharedModule} from './shared.module';

@Component({selector: 'app-root', imports: [SharedModule], template: '<p *ngIf="true">ok</p>'})
class App {}

bootstrapApplication(App);
`,
  };
  for (const [name, content] of Object.entries(files)) await fs.writeFile(path.join(root, name), content);
  return root;
}

/** The build's JavaScript, unminified so Angular's names survive. */
async function built(root, options) {
  await build(root, {typeCheck: false, ...options}, {config: {build: {minify: false}}});
  return (await readOutput(path.join(root, 'dist')))
    .filter((f) => f.name.endsWith('.js'))
    .map((f) => f.content)
    .join('\n');
}

test('jit keeps library NgModule scopes in the build, and sets ngJitMode', async () => {
  const code = await built(await app('build-on'), {jit: true});
  // CommonModule's scope, which the linker writes into its definition in JIT mode: what a
  // JIT-compiled template reads to resolve *ngIf through an NgModule that exports CommonModule.
  assert.match(code, /ɵɵdefineNgModule\(\{\s*type: CommonModule,\s*imports: \[\s*NgClass/);
  // The app's own NgModule, whose scope ngp's output sets when ngJitMode is on.
  assert.match(code, /ɵɵsetNgModuleScope\(SharedModule, \{/);
});

test('without jit the build drops NgModule scopes', async () => {
  const code = await built(await app('build-off'), {});
  assert.match(code, /ɵɵdefineNgModule\(\{\s*type: CommonModule\s*\}\)/);
  assert.doesNotMatch(code, /ɵɵsetNgModuleScope\(SharedModule/);
});

test('jit links pre-bundled libraries for JIT in the dev server, and defines ngJitMode', async () => {
  for (const jit of [true, false]) {
    const root = await app(`dev-${jit}`);
    const server = await createServer({
      root,
      cacheDir: path.join(root, '.vite'),
      configFile: false,
      logLevel: 'silent',
      server: {middlewareMode: true, ws: false},
      plugins: ngp({toolchain, typeCheck: false, jit}),
    });
    try {
      assert.equal(server.config.define.ngJitMode, String(jit));
      // The define that keeps a pre-bundle linked for JIT apart from one linked without it.
      assert.equal(server.config.optimizeDeps.rolldownOptions?.transform?.define?.ngJitMode, jit ? 'true' : undefined);
    } finally {
      await server.close();
    }
  }
});
