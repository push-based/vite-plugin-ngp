// Compare the analyzer's entry files with TypeScript, without imports adding dependencies.
// In particular, WXT's generated config must never make ngp walk neighboring projects (#177).
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import {fileURLToPath} from 'node:url';
import {test} from 'node:test';
import ts from 'typescript';
import {loadNgp} from '../dist/ngp-api.js';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const toolchain = process.env.NGP_TOOLCHAIN ?? path.join(repo, 'toolchain/out');

async function fixture(t, configs) {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ngp-tsconfig-')));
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
    for await (const chunk of analyzer.analyze()) files.push(...chunk.files.map((file) => file.filePath));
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
      // analyze() emits source files only; the Rust resolution test also checks .d.ts files.
      const expected = parsed.fileNames.filter((file) => !file.endsWith('.d.ts')).sort();
      assert.ok(expected.every((file) => file.startsWith(path.dirname(tsconfig) + path.sep)));
      assert.deepEqual(await analyzedFiles(tsconfig, engine), expected);
    });
  }
}
