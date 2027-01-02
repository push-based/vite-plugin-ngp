// Which of the server's modules run again after an edit, where Vite's graph doesn't say it: see
// src/server-edits.ts. Apps with Angular's own server are in angular-ssr.test.mjs. Run `pnpm build`
// first; needs an ngp toolchain build.

import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import {test} from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {createServer, normalizePath} from 'vite';
import {ngp} from '../dist/index.js';
import {toolchain} from './fixture.mjs';

/** Serves `files`, whose `src/main.server.ts` gives the page its text, and runs `check`. */
async function served(name, files, options, check) {
  const root = path.join(import.meta.dirname, '.tmp', `server-edits-${name}`);
  await fs.rm(root, {recursive: true, force: true});
  const write = async (file, content) => {
    await fs.mkdir(path.dirname(path.join(root, file)), {recursive: true});
    await fs.writeFile(path.join(root, file), content);
  };
  const all = {
    'package.json': '{"type": "module"}',
    'tsconfig.json': JSON.stringify({compilerOptions: {target: 'es2022', module: 'preserve', types: []}, include: ['src']}),
    'index.html': '<html><head></head><body>__text__<script type="module" src="/src/main.ts"></script></body></html>',
    ...files,
  };
  for (const [file, content] of Object.entries(all)) {
    await write(file, content);
  }
  const server = await createServer({
    root,
    configFile: false,
    logLevel: 'silent',
    cacheDir: path.join(root, '.vite'),
    server: {port: 0, host: '127.0.0.1'},
    plugins: [ngp({toolchain, ssr: true, typeCheck: false, ...options})],
  });
  try {
    await server.listen();
    const page = async () => {
      const response = await fetch(server.resolvedUrls.local[0], {headers: {accept: 'text/html'}});
      const body = await response.text();
      return /text=([^<]*)</.exec(body)?.[1] ?? body;
    };
    /** Resolves to what the page says once it's `text`, or after five seconds. */
    const pageOnceIts = async (text) => {
      let last = await page();
      for (const end = Date.now() + 5_000; last !== text && Date.now() < end; last = await page()) {
        await delay(50);
      }
      // The watcher leaves out a change within 50 ms of the last it reported.
      await delay(60);
      return last;
    };
    await check({root: normalizePath(root), server, write, page, pageOnceIts});
  } finally {
    await server.close();
  }
}

const render = (text) => `\nexport default async (_url: string, html: string) => html.replace('__text__', 'text=' + ${text});\n`;

test('a module that is imported from a path made while the server runs takes its importers along', async () => {
  const files = {
    'src/main.ts': `import {label} from './label';\nconsole.log(label);\n`,
    'src/main.server.ts': `import {page} from './page';${render('page')}`,
    'src/page.ts': `const url = '/src/label.ts';\nconst {label} = await import(/* @vite-ignore */ url);\nexport const page = label;\n`,
    'src/label.ts': `export const label = 'one';\n`,
    'src/other.ts': `export const other = 1;\n`,
  };
  await served('runtime-import', files, {}, async ({write, page, pageOnceIts}) => {
    assert.equal(await page(), 'one');
    await write('src/label.ts', `export const label = 'two';\n`);
    assert.equal(await pageOnceIts('two'), 'two');
    await write('src/label.ts', `export const label = 'three';\n`);
    assert.equal(await pageOnceIts('three'), 'three', 'and once it has run again');
  });
});

test('a module that is found stale after an edit takes along what imported it from a path made while the server ran', async () => {
  const ngModule = (name, declared) =>
    `import {NgModule} from '@angular/core';\n${declared.map((c) => `import {${c}} from './${c.toLowerCase()}';\n`).join('')}@NgModule({declarations: [${declared}], exports: [${declared}]})\nexport class ${name} {}\n`;
  const files = {
    'tsconfig.json': JSON.stringify({compilerOptions: {target: 'es2022', module: 'preserve', types: []}, files: ['src/main.ts', 'src/main.server.ts']}),
    'src/main.ts': `import './m0';\nimport './m1';\n`,
    'src/main.server.ts': `import {page} from './page';${render('page')}`,
    // The directives that the component's template has in its NgModule.
    'src/page.ts': `const url = '/src/c1.ts';\nconst {C1} = await import(/* @vite-ignore */ url);\nexport const page = String(C1.ɵcmp.directiveDefs?.().map((each) => each.type.name));\n`,
    'src/c0.ts': `import {Directive} from '@angular/core';\n@Directive({selector: '[mark]', standalone: false})\nexport class C0 {}\n`,
    'src/c1.ts': `import {Component} from '@angular/core';\n@Component({selector: 'x-c1', standalone: false, template: '<button mark></button>'})\nexport class C1 {}\n`,
    'src/c2.ts': `import {Component} from '@angular/core';\n@Component({selector: 'x-c2', standalone: false, template: ''})\nexport class C2 {}\n`,
    'src/m0.ts': ngModule('M0', ['C0', 'C1']),
    'src/m1.ts': ngModule('M1', ['C2']),
  };
  // Nothing in the component's file says which NgModule it's in, and the analyzer doesn't name it
  // for this edit. The compiler finds it when it compares what the page has, a moment later.
  const edited = ngModule('M1', ['C1', 'C2']);
  let found;
  await served('found-stale', files, {}, async ({root, server, write, page, pageOnceIts}) => {
    assert.equal(await page(), 'C0');
    await write('src/m1.ts', edited);
    found = await pageOnceIts('undefined');
    // And nothing drops it again: the page's modules stay as they are until the next edit.
    await delay(700);
    assert.equal(await page(), found);
    assert.ok(server.environments.ssr.moduleGraph.getModuleById(`${root}/src/page.ts`)?.transformResult);
  });
  await served('found-stale-fresh', {...files, 'src/m1.ts': edited}, {}, async ({page}) => {
    assert.equal(found, await page(), 'what a server that starts now shows');
  });
  assert.equal(found, 'undefined');
});

test('the server has the dev locale\u2019s translations as they are now, in constants too', async () => {
  const messages = (translations) => JSON.stringify({locale: 'de', translations});
  const files = {
    'src/main.ts': 'console.log($localize`:@@hello:Hello`);\n',
    'src/main.server.ts': `import {bye} from './bye';${render('`${$localize`:@@hello:Hello`} ${bye}`')}`,
    'src/bye.ts': 'export const bye = $localize`:@@bye:Bye`;\n',
    'de.json': messages({hello: 'Hallo', bye: 'Ade'}),
  };
  await served('translations', files, {i18n: {devLocale: 'de', locales: {de: 'de.json'}}}, async ({write, page, pageOnceIts}) => {
    assert.equal(await page(), 'Hallo Ade');
    await write('de.json', messages({hello: 'Moin', bye: 'Ade'}));
    assert.equal(await pageOnceIts('Moin Ade'), 'Moin Ade');
    await write('de.json', messages({hello: 'Moin', bye: 'Servus'}));
    assert.equal(await pageOnceIts('Moin Servus'), 'Moin Servus');
    await write('de.json', messages({bye: 'Servus'}));
    assert.equal(await pageOnceIts('Hello Servus'), 'Hello Servus', 'a translation that is gone is gone');
  });
});

test('translations that were read in the middle of a save are there once it is over', async () => {
  const messages = (hello) => JSON.stringify({locale: 'de', translations: {hello}});
  const files = {
    'src/main.ts': 'console.log($localize`:@@hello:Hello`);\n',
    'src/main.server.ts': render('$localize`:@@hello:Hello`'),
    'de.json': messages('Hallo'),
  };
  await served('half-saved', files, {i18n: {devLocale: 'de', locales: {de: 'de.json'}}}, async ({root, server, write, page, pageOnceIts}) => {
    assert.equal(await page(), 'Hallo');
    await write('de.json', '');
    server.watcher.emit('change', `${root}/de.json`);
    await delay(20);
    await write('de.json', messages('Moin'));
    assert.equal(await pageOnceIts('Moin'), 'Moin');
  });
});

test('translations that were empty when the page asked are there once they are written, unreported', async () => {
  const messages = (hello) => JSON.stringify({locale: 'de', translations: {hello}});
  const files = {
    'src/main.ts': 'console.log($localize`:@@hello:Hello`);\n',
    'src/main.server.ts': render('$localize`:@@hello:Hello`'),
    'de.json': messages('Hallo'),
  };
  await served('empty-translations', files, {i18n: {devLocale: 'de', locales: {de: 'de.json'}}}, async ({root, server, write, page, pageOnceIts}) => {
    assert.equal(await page(), 'Hallo');
    const emit = server.watcher.emit;
    await write('de.json', '');
    emit.call(server.watcher, 'change', `${root}/de.json`);
    // The watcher says nothing of the rest, as it does for a change within 50 ms of another.
    server.watcher.emit = () => false;
    for (const end = Date.now() + 5_000; !/is not a translation file/.test(await page()); await delay(50)) {
      assert.ok(Date.now() < end, 'the page asked too soon');
    }
    await write('de.json', messages('Moin'));
    assert.equal(await pageOnceIts('Moin'), 'Moin');
    server.watcher.emit = emit;
  });
});
