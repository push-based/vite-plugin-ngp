// With entryOnlyTsconfig: false, the analyzer must select the files TypeScript selects. Unmodified
// ngp resolves inherited files/include/exclude from the root config's folder, so WXT's generated
// config made it walk neighboring projects (#177); the plugin restates the lists TypeScript
// resolved. Each case compares the analyzed files with TypeScript's, on files that import nothing,
// so imports can't add any. Run `pnpm build` and `pnpm toolchain` first.
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from './paths.mjs';
import {fileURLToPath} from 'node:url';
import {test} from 'node:test';
import ts from 'typescript';
import {createServer} from 'vite';
import {NgpCompiler} from '../dist/compiler.js';
import {ngp} from '../dist/index.js';
import {loadNgp} from '../dist/ngp-api.js';
import {writeEntryTsconfig, writeFullTsconfig} from '../dist/entry-tsconfig.js';
import {Tsconfig} from '../dist/tsconfig.js';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const toolchain = process.env.NGP_TOOLCHAIN ?? path.join(repo, 'toolchain/out');

async function fixture(t, configs) {
  const dir = path.resolve(await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ngp-tsconfig-'))));
  t.after(() => fs.rm(dir, {recursive: true, force: true}));
  const sources = ['project/src/app.ts', 'project/src/ignored.ts', 'project/dist/output.ts',
    'project/.wxt/wxt.d.ts', 'project/generated/seed.ts', 'project/extra.ts', 'neighbor/app.ts', 'src/outside.ts'];
  for (const [file, content] of Object.entries({
    ...Object.fromEntries(sources.map((file) => [file, 'export {};'])),
    ...Object.fromEntries(Object.entries(configs).map(([file, config]) => [file, JSON.stringify(config)])),
  })) {
    await fs.mkdir(path.dirname(path.join(dir, file)), {recursive: true});
    await fs.writeFile(path.join(dir, file), content);
  }
  return path.join(dir, 'project/tsconfig.json');
}

async function analyzedFiles(tsconfig, engine) {
  const {api, binding} = await loadNgp(toolchain, engine);
  const analyzer = await api.createAnalyzer(tsconfig, {backend: engine, optimize: true, enableHmr: false, ...binding});
  try {
    const files = [];
    for await (const chunk of analyzer.analyze()) files.push(...chunk.files.map((file) => path.normalize(file.filePath.replace(/^\\\\\?\\/, ''))));
    return [...new Set(files)].sort();
  } finally {
    analyzer.close();
  }
}

const cases = {
  'WXT includes stay inside the project and exclude its output': {
    'project/tsconfig.json': {extends: './.wxt/tsconfig.json'},
    'project/.wxt/tsconfig.json': {include: ['../**/*', './wxt.d.ts'], exclude: ['../**/node_modules', '../dist']},
  },
  'inherited src globs use the declaring folder': {
    'project/tsconfig.json': {extends: './.wxt/tsconfig.json'},
    'project/.wxt/tsconfig.json': {include: ['../src/**/*'], exclude: ['../src/ignored.ts']},
  },
  'root patterns provide the same files without inheritance': {
    'project/tsconfig.json': {include: ['src/**/*'], exclude: ['src/ignored.ts']},
  },
  'files inherit independently of include and exclude through multiple levels': {
    'project/tsconfig.json': {extends: './config/middle.json'},
    'project/config/middle.json': {extends: '../.wxt/tsconfig.json', exclude: ['../src/ignored.ts']},
    'project/.wxt/tsconfig.json': {files: ['./wxt.d.ts', '../generated/seed.ts'], include: ['../src/**/*']},
  },
  'child lists replace their inherited lists': {
    'project/tsconfig.json': {extends: './.wxt/tsconfig.json', files: ['extra.ts'], include: ['src/**/*'], exclude: ['src/ignored.ts']},
    'project/.wxt/tsconfig.json': {files: ['./wxt.d.ts', '../generated/seed.ts'], include: ['../dist/**/*'], exclude: ['../src']},
  },
  'later extends entries win independently for each list': {
    'project/tsconfig.json': {extends: ['./config/first.json', './.wxt/tsconfig.json']},
    'project/config/first.json': {files: ['../extra.ts'], include: ['../dist/**/*'], exclude: ['../src/ignored.ts']},
    'project/.wxt/tsconfig.json': {files: ['./wxt.d.ts', '../generated/seed.ts'], include: ['../src/**/*']},
  },
  'empty child lists suppress inherited files and default includes': {
    'project/tsconfig.json': {extends: './.wxt/tsconfig.json', files: [], include: []},
    'project/.wxt/tsconfig.json': {files: ['./wxt.d.ts', '../generated/seed.ts'], include: ['../src/**/*']},
  },
  'configDir templates refer to the consuming config': {
    'project/tsconfig.json': {extends: './.wxt/tsconfig.json'},
    'project/.wxt/tsconfig.json': {files: ['${configDir}/extra.ts'], include: ['${configDir}/src/**/*'], exclude: ['${configDir}/src/ignored.ts']},
  },
  'an empty child exclude replaces inherited exclusions': {
    'project/tsconfig.json': {extends: './.wxt/tsconfig.json', exclude: []},
    'project/.wxt/tsconfig.json': {include: ['../src/**/*'], exclude: ['../src/ignored.ts']},
  },
  'an inherited empty files list does not turn on the default include': {
    'project/tsconfig.json': {extends: './.wxt/tsconfig.json'},
    'project/.wxt/tsconfig.json': {files: []},
  },
  'package extends resolves patterns at the package config': {
    'project/tsconfig.json': {extends: '@fixture/config/tsconfig.json'},
    'project/node_modules/@fixture/config/package.json': {name: '@fixture/config'},
    'project/node_modules/@fixture/config/tsconfig.json': {include: ['../../../src/**/*'], exclude: ['../../../src/ignored.ts']},
  },
};

for (const engine of ['native', 'wasm']) {
  for (const [name, configs] of Object.entries(cases)) {
    test(`${engine}: ${name}`, async (t) => {
      const tsconfig = await fixture(t, configs);
      const parsed = ts.getParsedCommandLineOfConfigFile(tsconfig, {}, {...ts.sys, onUnRecoverableConfigFileDiagnostic: assert.fail});
      assert.ok(parsed);
      // TS18002/TS18003 report the deliberately empty list in the empty-override case.
      assert.deepEqual(parsed.errors.filter((error) => ![18002, 18003].includes(error.code)), []);
      // analyze() emits source files only.
      const expected = parsed.fileNames.filter((file) => !file.endsWith('.d.ts')).sort();
      assert.ok(expected.every((file) => file.startsWith(path.dirname(tsconfig) + path.sep)));
      const outDir = path.join(path.dirname(tsconfig), '../cache');
      const normalized = await writeFullTsconfig({tsconfig, outDir, engine});
      // Empty lists must not accidentally pick up type-check files next to the generated configs.
      await fs.writeFile(path.join(outDir, 'cached.ts'), 'export {};');
      assert.deepEqual(await analyzedFiles(normalized, engine), expected);
    });
  }
}

test('the plugin hands the analyzer the restated config with entryOnlyTsconfig: false', async (t) => {
  const tsconfig = await fixture(t, cases['WXT includes stay inside the project and exclude its output']);
  const root = path.dirname(tsconfig);
  const cacheDir = path.join(root, '../cache');
  const server = await createServer({
    root,
    cacheDir,
    configFile: false,
    logLevel: 'silent',
    server: {middlewareMode: true, ws: false},
    plugins: ngp({toolchain, entryOnlyTsconfig: false, entries: ['src/app.ts']}),
  });
  try {
    await server.environments.client.transformRequest('/src/app.ts');
  } finally {
    await server.close();
  }
  const dir = path.join(cacheDir, 'vite-plugin-ngp/tsconfig.full');
  const [written] = await fs.readdir(dir);
  const config = JSON.parse(await fs.readFile(path.join(dir, written), 'utf8'));
  assert.equal(path.normalize(config.extends), tsconfig);
  assert.deepEqual(config.include.map(path.normalize), [root + '/**/*', root + '/.wxt/wxt.d.ts']);
  assert.deepEqual(config.exclude, ['../../../project/**/node_modules', '../../../project/dist']);
});

for (const entryOnlyTsconfig of [true, false]) {
  test(`a component imported through a path alias with a configDir template is found, with entryOnlyTsconfig: ${entryOnlyTsconfig}`, async (t) => {
    const tsconfig = await fixture(t, {
      'project/tsconfig.json': {extends: './config/base.json'},
      'project/config/base.json': {compilerOptions: {paths: {'@app/*': ['${configDir}/src/*']}}, include: ['${configDir}/src']},
    });
    const root = path.dirname(tsconfig);
    await fs.writeFile(path.join(root, 'src/app.ts'), `import {Component} from '@angular/core';
import {Child} from '@app/child';
@Component({selector: 'app-root', imports: [Child], template: '<app-child />'})
export class App {}
`);
    await fs.writeFile(path.join(root, 'src/child.ts'), `import {Component} from '@angular/core';
@Component({selector: 'app-child', template: ''})
export class Child {}
`);
    const compiler = await NgpCompiler.create({
      toolchainDir: toolchain,
      engine: 'native',
      tsconfig,
      analyzerTsconfig: entryOnlyTsconfig
        ? await writeEntryTsconfig({tsconfig, config: new Tsconfig(tsconfig), entries: [path.join(root, 'src/app.ts')], outDir: path.join(root, '../cache')})
        : await writeFullTsconfig({tsconfig, outDir: path.join(root, '../cache'), engine: 'native'}),
      enableHmr: false,
    });
    t.after(() => compiler.close());
    const app = path.join(root, 'src/app.ts');
    const {code} = await compiler.transform(app, await fs.readFile(app, 'utf8'));
    assert.match(code, /dependencies: \[Child\]/);
  });
}
