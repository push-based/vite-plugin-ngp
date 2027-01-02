// The `convert` generator: what it reads from a workspace's unit-test targets, what it writes, and
// that the specs then pass under Vitest. The first tests run the conversion on files in memory.
// The last ones run it through Nx's own CLI and through the Angular CLI's tree, on copies of
// test/fixtures/convert-nx and convert-ng, and then run Vitest on what was written. Run
// `pnpm build` first; the runs at the end need an ngp toolchain build.

import assert from 'node:assert/strict';
import {execFile, spawn} from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as http from 'node:http';
import {createRequire} from 'node:module';
import * as path from 'node:path';
import {test} from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {createServer} from 'vite';
import {convert as runAll} from '../dist/generators/convert/convert.js';
import convertSchematic from '../dist/generators/convert/ng.js';
import {versions} from '../dist/generators/convert/versions.js';
import {copyProperty, insertProperty, parseJson, removeProperty, renameProperty, setProperty} from '../dist/generators/json.js';
import {copyFixture, toolchain} from './fixture.mjs';

const require = createRequire(import.meta.url);
const pkgDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const VERSIONS = {plugin: '22.9.9', vite: '^8.3.0', vitest: '^5.0.0', jsdom: '^30.0.0', playwright: '^1.0.0', dts: '^0.30.0', sass: '^1.70.0', library: true};

/** The generator on the unit-test targets alone, as `--targets=test` runs it. The tests of the build targets call `runAll`. */
const run = (host, kind, options, versions) => runAll(host, kind, {targets: 'test', ...options}, versions);

/** A workspace in memory. An object is written as JSON, the way `JSON.stringify` formats it. */
function memory(files) {
  const map = new Map(Object.entries(files).map(([file, content]) => [file, typeof content === 'string' ? content : `${JSON.stringify(content, null, 2)}\n`]));
  const isDir = (dir) => dir === '' || [...map.keys()].some((file) => file.startsWith(`${dir}/`));
  return {
    map,
    json: (file) => parseJson(map.get(file), file),
    read: (file) => map.get(file),
    write: (file, content) => map.set(file, content),
    exists: (file) => map.has(file) || isDir(file),
    isFile: (file) => map.has(file),
    children: (dir) => [...new Set([...map.keys()].filter((file) => dir === '' || file.startsWith(`${dir}/`)).map((file) => file.slice(dir === '' ? 0 : dir.length + 1).split('/')[0]))],
  };
}

/**
 * The generator with the old targets kept, as `--keepLegacy` runs it: most tests below read the
 * old target beside the new one. The tests of the default, which deletes it, call `run`.
 */
const convert = (host, kind, options, versions) => run(host, kind, {keepLegacy: true, ...options}, versions);

const UNIT_TEST = '@angular/build:unit-test';

/** Takes the lines that hold what the generator read out of an Nx workspace's config, as an edit might. */
function dropRecord(host, file = 'vitest.config.mts') {
  host.write(file, host.read(file).replace(/\n\/\/ What the generator read[^]*$/, ''));
}

/** An Angular CLI workspace with one app at its root, as `ng new` leaves it. */
function ngWorkspace({build = {}, test = {}, pkg = {}, files = {}} = {}) {
  return memory({
    'package.json': {name: 'app', scripts: {ng: 'ng', start: 'ng serve', test: 'ng test'}, dependencies: {}, devDependencies: {vitest: '^5.0.0', jsdom: '^31.0.0'}, ...pkg},
    'angular.json': {
      version: 1,
      projects: {
        app: {
          projectType: 'application',
          root: '',
          sourceRoot: 'src',
          architect: {
            build: {builder: '@angular/build:application', options: {browser: 'src/main.ts', tsConfig: 'tsconfig.app.json', ...build}, configurations: {development: {}}},
            test: {builder: UNIT_TEST, ...(Object.keys(test).length > 0 ? {options: test} : {})},
          },
        },
      },
    },
    'tsconfig.json': {compilerOptions: {}},
    'tsconfig.spec.json': '/* a comment, as ng new writes one */\n{"extends": "./tsconfig.json"}\n',
    ...files,
  });
}

/** An Nx workspace whose projects' `test` targets come from one default in nx.json. */
function nxWorkspace(projects, {defaults = {executor: '@nx/angular:unit-test', cache: true}, files = {}} = {}) {
  return memory({
    'package.json': {name: 'ws', devDependencies: {nx: '24.1.1', vitest: '^5.1.2', jsdom: '^27.1.0'}},
    'nx.json': {namedInputs: {production: ['default']}, targetDefaults: {test: defaults}},
    'tsconfig.base.json': {compilerOptions: {paths: {'@ws/a': ['./libs/a/src/index.ts']}}},
    ...Object.fromEntries(
      Object.entries(projects).flatMap(([root, targets]) => [
        [`${root}/project.json`, {name: path.basename(root), sourceRoot: `${root}/src`, targets}],
        [`${root}/tsconfig.spec.json`, {extends: '../../tsconfig.base.json'}],
      ]),
    ),
    ...files,
  });
}

test('json: reads comments and trailing commas, and says where a file is broken', () => {
  assert.deepEqual(parseJson('// one\n{"a": [1, 2,], /* two */ "b": {"c": "//not a comment",},}\n', 'x.json'), {a: [1, 2], b: {c: '//not a comment'}});
  assert.throws(() => parseJson('{\n  "a": 1\n  "b": 2\n}', 'nx.json'), /nx\.json:3:3: expected "," or "}"/);
});

test('json: renames and adds a property without touching the rest of the file', () => {
  const text = '{\n\t"name": "ui", // the name\n\t"tags": ["a", "b"],\n\t"targets": {\n\t\t"test": {"options": {"watch": false}}\n\t}\n}\n';
  const renamed = renameProperty(text, 'p.json', ['targets'], 'test', 'test-legacy');
  const inserted = insertProperty(renamed, 'p.json', ['targets'], 'test', {}, 'test-legacy');
  assert.equal(inserted, '{\n\t"name": "ui", // the name\n\t"tags": ["a", "b"],\n\t"targets": {\n\t\t"test": {},\n\t\t"test-legacy": {"options": {"watch": false}}\n\t}\n}\n');
  // At the end, into an empty object, into one written on a line, and into one that isn't there.
  assert.equal(insertProperty('{\n  "a": 1\n}\n', 'p.json', [], 'b', {c: [1]}), '{\n  "a": 1,\n  "b": {\n    "c": [\n      1\n    ]\n  }\n}\n');
  assert.equal(insertProperty('{\n  "targets": {}\n}\n', 'p.json', ['targets'], 'test', {}), '{\n  "targets": {\n    "test": {}\n  }\n}\n');
  assert.equal(insertProperty('{"a": {"b": 1}}', 'p.json', ['a'], 'c', 2), '{"a": {"b": 1, "c": 2}}');
  assert.equal(insertProperty('{\n  "a": 1\n}\n', 'p.json', ['targetDefaults'], 'test', {}), '{\n  "a": 1,\n  "targetDefaults": {\n    "test": {}\n  }\n}\n');
  assert.equal(setProperty('{\n  "a": {\n    "b": 1\n  },\n  "z": 0\n}\n', 'p.json', [], 'a', {}), '{\n  "a": {},\n  "z": 0\n}\n');
  // A property the object doesn't have is left alone.
  assert.equal(renameProperty(text, 'p.json', ['targets'], 'e2e', 'x'), text);
});

test('json: keeps a file\'s line endings, its indentation under a comment, and a comment in an empty object', () => {
  assert.equal(insertProperty('{\r\n  "a": 1\r\n}\r\n', 'p.json', [], 'b', {c: 1}), '{\r\n  "a": 1,\r\n  "b": {\r\n    "c": 1\r\n  }\r\n}\r\n');
  assert.equal(
    insertProperty('/*\n * A header.\n */\n{\n    "a": {}\n}\n', 'p.json', ['a'], 'b', {c: 1}),
    '/*\n * A header.\n */\n{\n    "a": {\n        "b": {\n            "c": 1\n        }\n    }\n}\n',
    'the unit is what a property is indented by, not the comment\'s one space',
  );
  assert.equal(
    insertProperty('{\n  "targetDefaults": {\n    // add defaults here\n  }\n}\n', 'nx.json', ['targetDefaults'], 'test', {}),
    '{\n  "targetDefaults": {\n    // add defaults here\n    "test": {}\n  }\n}\n',
  );
  // A copy is the property as it's written, comment and layout included, right behind it.
  const defaults = '{\n  "test": {\n    "inputs": ["a", "b"], // why\n    "cache": true\n  },\n  "lint": {}\n}\n';
  assert.equal(copyProperty(defaults, 'nx.json', [], 'test', 'test-legacy'), '{\n  "test": {\n    "inputs": ["a", "b"], // why\n    "cache": true\n  },\n  "test-legacy": {\n    "inputs": ["a", "b"], // why\n    "cache": true\n  },\n  "lint": {}\n}\n');
  assert.equal(copyProperty(defaults, 'nx.json', [], 'e2e', 'x'), defaults);
});

test('angular cli: an app as ng new leaves it gets a config, a setup file and scripts', () => {
  const host = ngWorkspace({build: {polyfills: ['zone.js'], inlineStyleLanguage: 'scss'}, pkg: {dependencies: {'zone.js': '~0.16.0'}}});
  const report = convert(host, 'angular', {}, VERSIONS);

  assert.equal(report.converted, 1);
  assert.equal(
    host.read('vitest.config.mts'),
    `import {ngp} from '@push-based/vite-plugin-ngp';
import {defineConfig} from 'vitest/config';

// The unit tests of app. Written by \`ng g @push-based/vite-plugin-ngp:convert\` from what
// the \`test-legacy\` target in angular.json says.
export default defineConfig({
  plugins: [
    ngp({
      polyfills: ['zone.js'],
      inlineStyleLanguage: 'scss',
    }),
  ],
  test: {
    globals: true,
    // The old target compiled the components' stylesheet files. Vitest empties them unless told not to.
    css: true,
    environment: 'jsdom',
    // As the old target ran them: the spec files of a worker share one context.
    isolate: false,
    include: ['src/**/*.spec.ts', 'src/**/*.test.ts'],
    setupFiles: ['src/test-setup.ts'],
    // Where the old target wrote its reports.
    coverage: {reportsDirectory: 'coverage/app'},
  },
});
`,
  );
  assert.match(host.read('src/test-setup.ts'), /import \{setupTestBed\} from '@push-based\/vite-plugin-ngp\/testing';\n\nsetupTestBed\(\);\n$/);

  const architect = host.json('angular.json').projects.app.architect;
  assert.deepEqual(Object.keys(architect), ['build', 'test-legacy'], 'the old target keeps its place under a new name');
  assert.equal(architect['test-legacy'].builder, UNIT_TEST);

  const pkg = host.json('package.json');
  assert.equal(pkg.scripts.test, 'vitest');
  assert.equal(pkg.scripts['test:legacy'], 'ng run app:test-legacy');
  assert.deepEqual(pkg.devDependencies, {'@push-based/vite-plugin-ngp': '22.9.9', jsdom: '^31.0.0', 'sass-embedded': '^1.70.0', vite: '^8.3.0', vitest: '^5.0.0'}, 'only what was missing is added');
  assert.equal(report.install, true);
  assert.match(report.lines.join('\n'), /Converted 1 unit-test target[^]*Added to package\.json: @push-based\/vite-plugin-ngp 22\.9\.9, vite \^8\.3\.0, sass-embedded \^1\.70\.0\.[^]*npm test/);
});

test('angular cli: a zoneless app gets no polyfills, and the plugin\'s defaults are left out', () => {
  const host = ngWorkspace();
  convert(host, 'angular', {}, VERSIONS);
  const config = host.read('vitest.config.mts');
  assert.match(config, /plugins: \[ngp\(\)\],/);
  assert.doesNotMatch(config, /polyfills|tsconfig|resolve|oxc/);
});

test('angular cli: zone.js is loaded when no target names polyfills and zone.js is installed, as ng test does', () => {
  const host = ngWorkspace({pkg: {dependencies: {'zone.js': '~0.16.0'}}});
  const report = convert(host, 'angular', {}, VERSIONS);
  assert.match(host.read('vitest.config.mts'), /polyfills: \['zone\.js'\]/);
  assert.match(report.lines.join('\n'), /To check:\n {2}- app: no target names its polyfills and zone\.js is installed/);
  // An empty list is how a target says it's zoneless.
  const zoneless = ngWorkspace({test: {polyfills: []}, pkg: {dependencies: {'zone.js': '~0.16.0'}}});
  convert(zoneless, 'angular', {}, VERSIONS);
  assert.doesNotMatch(zoneless.read('vitest.config.mts'), /polyfills/);
});

test('angular cli: the target\'s options and the build target\'s go where Vitest and the plugin read them', () => {
  const host = ngWorkspace({
    build: {
      polyfills: ['zone.js', 'zone.js/testing', 'src/polyfills.ts'],
      stylePreprocessorOptions: {includePaths: ['src/styles']},
      define: {VERSION: '"1"'},
      fileReplacements: [{replace: 'src/env.ts', with: 'src/env.test.ts'}],
      preserveSymlinks: true,
      loader: {'.svg': 'text'},
    },
    test: {
      tsConfig: 'tsconfig.test.json',
      include: ['app'],
      exclude: ['**/*.slow.spec.ts'],
      setupFiles: ['src/setup-a.ts'],
      providersFile: 'src/app/test-providers.ts',
      isolate: true,
      filter: '^App',
      reporters: ['default', ['junit', {suiteName: 'app'}]],
      outputFile: 'reports/junit.xml',
      coverage: true,
      coverageThresholds: {lines: 80},
      watch: false,
    },
    pkg: {dependencies: {'@angular/localize': '^22.0.0'}},
    files: {
      'tsconfig.test.json': '{"extends": "./tsconfig.json", "compilerOptions": {"emitDecoratorMetadata": true}}',
      'tsconfig.json': '{"compilerOptions": {"paths": {"lib": ["./dist/lib"]}}}',
      'src/polyfills.ts': '',
      'src/app/a.spec.ts': '',
    },
  });
  const report = convert(host, 'angular', {}, VERSIONS);
  const config = host.read('vitest.config.mts');

  for (const line of [
    "import {join} from 'node:path';",
    "import {configDefaults, defineConfig} from 'vitest/config';",
    'resolve: {tsconfigPaths: true, preserveSymlinks: true},',
    'oxc: {decorator: {legacy: true, emitDecoratorMetadata: false}},',
    "define: {VERSION: '\"1\"'},",
    "css: {preprocessorOptions: {scss: {loadPaths: [join(import.meta.dirname, 'src/styles')]}, sass: {loadPaths: [join(import.meta.dirname, 'src/styles')]}}},",
    "tsconfig: 'tsconfig.test.json',",
    // zone.js/testing is the plugin's to load, and the builder imports @angular/localize/init wherever the package is installed.
    "polyfills: ['zone.js', 'src/polyfills.ts', '@angular/localize/init'],",
    "fileReplacements: [{replace: 'src/env.ts', with: 'src/env.test.ts'}],",
    // A folder stands for the specs in it.
    "include: ['src/app/**/*.{spec,test}.{ts,tsx}'],",
    "exclude: [...configDefaults.exclude, ...['src/**/*.slow.spec.ts']],",
    "setupFiles: ['src/test-setup.ts', 'src/setup-a.ts'],",
    "testNamePattern: '^App',",
    "reporters: ['default', ['junit', {suiteName: 'app'}]],",
    "outputFile: 'reports/junit.xml',",
    "coverage: {enabled: true, thresholds: {lines: 80}, reportsDirectory: 'coverage/app'},",
  ]) {
    assert.ok(config.includes(`${line}\n`), `${line}\n\nin\n\n${config}`);
  }
  assert.doesNotMatch(config, /isolate/, 'isolate: true is Vitest\'s default');
  assert.match(host.read('src/test-setup.ts'), /import providers from '\.\/app\/test-providers';\n\nsetupTestBed\(\{providers\}\);\n$/);
  assert.equal(host.json('package.json').devDependencies['@vitest/coverage-v8'], '^5.0.0');
  assert.match(report.lines.join('\n'), /the build target's `loader` isn't carried over/);
});

test('angular cli: a library in projects/ gets its own root, paths from there, and a script each', () => {
  const host = ngWorkspace({
    files: {
      'projects/lib/tsconfig.spec.json': '{"extends": "../../tsconfig.json"}',
      'setup/global.ts': '',
      'projects/lib/theme.css': '',
      'projects/lib/lazy.css': '',
    },
  });
  const angular = host.json('angular.json');
  angular.projects.lib = {
    projectType: 'library',
    root: 'projects/lib',
    sourceRoot: 'projects/lib/src',
    architect: {
      build: {builder: '@angular/build:ng-packagr', options: {styles: ['projects/lib/theme.css', '@fontsource/inter/index.css', {input: 'projects/lib/lazy.css', inject: false}]}},
      test: {builder: UNIT_TEST, options: {setupFiles: ['setup/global.ts'], browsers: ['ChromeHeadless']}},
    },
  };
  host.write('angular.json', JSON.stringify(angular, null, 2));
  const report = convert(host, 'angular', {}, VERSIONS);
  assert.match(
    report.lines.join('\n'),
    /lib: the old target loaded the build target's global styles in the browser, and @fontsource\/inter\/index\.css isn't a file of the workspace/,
  );

  const config = host.read('projects/lib/vitest.config.mts');
  assert.match(config, /import \{playwright\} from '@vitest\/browser-playwright';/);
  assert.match(config, /\n {2}root: import\.meta\.dirname,\n/);
  assert.match(config, /browser: \{enabled: true, headless: true, provider: playwright\(\), instances: \[\{browser: 'chromium'\}\]\},/);
  assert.doesNotMatch(config, /environment/);
  assert.match(
    config,
    /setupFiles: \['src\/test-setup\.ts', '\.\.\/\.\.\/setup\/global\.ts', 'theme\.css'\],/,
    'in a browser the builder linked the injected global styles into the page, so they are setup files',
  );
  assert.ok(host.exists('projects/lib/src/test-setup.ts'));

  const pkg = host.json('package.json');
  assert.equal(pkg.scripts.test, 'vitest run && vitest run --root projects/lib', 'npm test runs every project, as ng test did');
  assert.equal(pkg.scripts['test:lib'], 'vitest --root projects/lib');
  assert.equal(pkg.scripts['test:app:legacy'], 'ng run app:test-legacy');
  assert.equal(pkg.devDependencies['@vitest/browser-playwright'], '^5.0.0');
  assert.equal(pkg.devDependencies.playwright, '^1.0.0');
});

test('angular cli: headless is written only where the old target decided it', () => {
  // Unset, the builder is headless on CI and opens a window elsewhere, which is Vitest's own default.
  for (const [options, expected] of [
    [{browsers: ['chromium']}, 'browser: {enabled: true, provider: playwright(), instances'],
    [{browsers: ['ChromeHeadless']}, 'browser: {enabled: true, headless: true, provider'],
    [{browsers: ['chromium'], headless: true}, 'browser: {enabled: true, headless: true, provider'],
    [{browsers: ['ChromeHeadless'], headless: false}, 'browser: {enabled: true, headless: false, provider'],
  ]) {
    const host = ngWorkspace({test: options});
    convert(host, 'angular', {}, VERSIONS);
    assert.ok(host.read('vitest.config.mts').includes(expected), `${JSON.stringify(options)}\n\n${host.read('vitest.config.mts')}`);
  }
});

test('angular cli: a target it can\'t carry over is named and left alone, with nothing written for it', () => {
  for (const [options, reason, files] of [
    [{runner: 'karma'}, /app: it runs karma \(`runner`\), and only the Vitest runner converts/],
    [{runnerConfig: 'vitest-base.config.ts'}, /app: `runnerConfig` names a Vitest config of its own/],
    [{fancy: true}, /app: `fancy` is an option the generator doesn't know/],
    [{browsers: ['IE']}, /app: `browsers` names IE, which Playwright doesn't run/],
    [{tsConfig: 'tsconfig.gone.json'}, /app: its tsconfig, tsconfig\.gone\.json, doesn't exist/],
    [{}, /app: it already has a Vitest config, vitest\.config\.ts/, {'vitest.config.ts': ''}],
  ]) {
    const host = ngWorkspace({test: options, files});
    const before = new Map(host.map);
    const report = convert(host, 'angular', {}, VERSIONS);
    assert.deepEqual([report.converted, report.skipped, report.install], [0, 1, false]);
    assert.match(report.lines.join('\n'), reason);
    assert.deepEqual(host.map, before, 'nothing is written');
  }
});

test('angular cli: a second run finds nothing left, and an unknown project is an error', () => {
  const host = ngWorkspace();
  convert(host, 'angular', {}, VERSIONS);
  const after = new Map(host.map);
  assert.match(convert(host, 'angular', {}, VERSIONS).lines.join('\n'), /Nothing to convert: every unit-test target was converted before\./);
  assert.deepEqual(host.map, after);
  assert.throws(() => convert(ngWorkspace(), 'angular', {project: 'shop'}, VERSIONS), /There is no project named shop\. With a unit-test target: app\./);
  // A workspace on Karma, or with no tests at all.
  const karma = ngWorkspace();
  karma.write('angular.json', karma.read('angular.json').replace(UNIT_TEST, '@angular/build:karma'));
  assert.match(convert(karma, 'angular', {}, VERSIONS).lines.join('\n'), /Nothing to convert: the workspace has no target that runs @angular\/build:unit-test/);
});

test('nx: every project shares one config, one default in nx.json and an empty target each', () => {
  const host = nxWorkspace(
    {
      'apps/shop': {build: {executor: '@nx/angular:application', options: {polyfills: ['zone.js'], inlineStyleLanguage: 'scss'}, configurations: {development: {}}}, test: {}},
      'libs/a': {test: {}},
      'libs/b': {test: {}},
      'libs/c': {test: {options: {exclude: ['**/slow.spec.ts']}}},
    },
    {
      defaults: {cache: true, executor: '@nx/angular:unit-test', inputs: ['default', '^production', '{workspaceRoot}/tools/setup.ts'], options: {isolate: true, setupFiles: ['tools/setup.ts'], watch: false}},
      files: {'tools/setup.ts': ''},
    },
  );
  // A project.json keeps its own formatting.
  host.write('libs/a/project.json', '{\n  "name": "a",\n  "sourceRoot": "libs/a/src",\n  "tags": ["type:ui", "scope:a"],\n  "targets": {\n    "test": {}\n  }\n}\n');
  const report = convert(host, 'nx', {}, VERSIONS);

  assert.equal(report.converted, 4);
  assert.equal(
    host.read('vitest.config.mts'),
    `import {join} from 'node:path';
import {ngp} from '@push-based/vite-plugin-ngp';
import {configDefaults, defineConfig} from 'vitest/config';

// One config for the unit tests of every project. Written by
// \`nx g @push-based/vite-plugin-ngp:convert\` from what each project's unit-test target said. Nx runs
// Vitest with TEST_PROJECT set to the folder of the project under test.
const workspace = import.meta.dirname;
const project = process.env['TEST_PROJECT'];
if (!project) {
  throw new Error('Run the tests through Nx: nx test <project>');
}
const root = join(workspace, project);

/** What a project's old target set that most others didn't. */
const PROJECTS: Record<string, {polyfills?: string[]; inlineStyleLanguage?: 'css' | 'scss' | 'sass' | 'less'; exclude?: string[]}> = {
  'apps/shop': {polyfills: ['zone.js'], inlineStyleLanguage: 'scss'},
  'libs/c': {exclude: ['src/**/slow.spec.ts']},
};
const own = PROJECTS[project] ?? {};

export default defineConfig({
  root,
  cacheDir: join(workspace, 'node_modules/.vite', project),
  resolve: {tsconfigPaths: true},
  plugins: [
    ngp({
      polyfills: own.polyfills ?? [],
      inlineStyleLanguage: own.inlineStyleLanguage ?? 'css',
      // One compiled copy of a library for every project that imports it.
      workspaceRoot: workspace,
      cache: {dir: join(workspace, 'node_modules/.cache/vite-plugin-ngp')},
    }),
  ],
  test: {
    globals: true,
    // The old target compiled the components' stylesheet files. Vitest empties them unless told not to.
    css: true,
    environment: 'jsdom',
    include: ['src/**/*.spec.ts', 'src/**/*.test.ts'],
    exclude: [...configDefaults.exclude, ...(own.exclude ?? [])],
    setupFiles: [join(workspace, 'vitest.setup.ts'), join(workspace, 'tools/setup.ts')],
    // Where the old target wrote its reports.
    coverage: {reportsDirectory: join(workspace, 'coverage', process.env['NX_TASK_TARGET_PROJECT'] ?? project)},
  },
});

// What the generator read from the old targets. It reads these lines when it converts another
// project, and writes the config again from them: leave them as they are.
// settings {"tsconfig":"project:tsconfig.spec.json","polyfills":[],"inlineStyleLanguage":"css","loadPaths":[],"less":false,"define":{},"fileReplacements":[],"preserveSymlinks":false,"tsconfigPaths":true,"decoratorMetadata":false,"environment":"jsdom","browsers":[],"headless":null,"isolate":true,"include":["src/**/*.spec.ts","src/**/*.test.ts"],"exclude":[],"setupFiles":["workspace:vitest.setup.ts","workspace:tools/setup.ts"],"providersFile":null,"reporters":null,"outputFile":null,"testNamePattern":null,"coverage":null}
// project "apps/shop" {"polyfills":["package:zone.js"],"inlineStyleLanguage":"scss"}
// project "libs/c" {"exclude":["src/**/slow.spec.ts"]}
`,
  );
  assert.match(host.read('vitest.setup.ts'), /setupTestBed\(\);\n$/);

  const defaults = host.json('nx.json').targetDefaults;
  assert.deepEqual(Object.keys(defaults), ['test', 'test-legacy'], 'the old default follows the targets to their new name');
  assert.equal(defaults['test-legacy'].executor, '@nx/angular:unit-test');
  assert.deepEqual(defaults.test, {
    cache: true,
    executor: 'nx:run-commands',
    options: {command: 'vitest run', env: {TEST_PROJECT: '{projectRoot}'}},
    // The old default's inputs, the two files every run reads, and what Vitest runs on.
    inputs: [
      'default',
      '^production',
      '{workspaceRoot}/tools/setup.ts',
      '{workspaceRoot}/vitest.config.mts',
      '{workspaceRoot}/vitest.setup.ts',
      {externalDependencies: ['vitest', 'vite', '@push-based/vite-plugin-ngp', 'jsdom']},
    ],
  });

  assert.equal(host.read('libs/a/project.json'), '{\n  "name": "a",\n  "sourceRoot": "libs/a/src",\n  "tags": ["type:ui", "scope:a"],\n  "targets": {\n    "test": {},\n    "test-legacy": {}\n  }\n}\n');
  assert.deepEqual(host.json('libs/c/project.json').targets, {test: {}, 'test-legacy': {options: {exclude: ['**/slow.spec.ts']}}});
  assert.deepEqual(host.json('package.json').devDependencies, {'@push-based/vite-plugin-ngp': '22.9.9', jsdom: '^27.1.0', nx: '24.1.1', 'sass-embedded': '^1.70.0', vite: '^8.3.0', vitest: '^5.1.2'});
  assert.match(report.lines.join('\n'), /Run them with: nx test shop\./);
});

test('nx: one project first and the rest later ends where converting all at once does', () => {
  const projects = {
    'apps/shop': {build: {executor: '@nx/angular:application', options: {polyfills: ['zone.js']}}, test: {}},
    'libs/a': {test: {}},
    'libs/b': {test: {options: {providersFile: 'libs/b/src/providers.ts'}}},
  };
  // nx.json as a formatter leaves it: a comment, lists on one line, and another default behind this one.
  const nxJson =
    '{\n  "namedInputs": {"production": ["default"]},\n  "targetDefaults": {\n    // Every project\'s unit tests.\n    "test": {\n      "executor": "@nx/angular:unit-test",\n' +
    '      "cache": true,\n      "inputs": ["default", "^production"] // and nothing else\n    },\n    "lint": {"cache": true}\n  }\n}\n';
  const atOnce = nxWorkspace(projects, {files: {'nx.json': nxJson}});
  convert(atOnce, 'nx', {}, VERSIONS);
  assert.match(atOnce.read('nx.json'), /\/\/ Every project's unit tests\.\n {4}"test": \{\n {6}"cache": true,\n {6}"executor": "nx:run-commands",[^]*\n {4}"test-legacy": \{\n {6}"executor": "@nx\/angular:unit-test",\n {6}"cache": true,\n {6}"inputs": \["default", "\^production"\] \/\/ and nothing else\n {4}\},\n {4}"lint": \{"cache": true\}\n/);

  const inSteps = nxWorkspace(projects, {files: {'nx.json': nxJson}});
  const first = convert(inSteps, 'nx', {project: 'a'}, VERSIONS);
  assert.equal(first.converted, 1);
  // While other projects still run the old target, nx.json's default stays theirs.
  assert.equal(inSteps.json('nx.json').targetDefaults.test.executor, '@nx/angular:unit-test');
  assert.equal(inSteps.json('libs/a/project.json').targets.test.executor, 'nx:run-commands');
  assert.deepEqual(inSteps.json('libs/a/project.json').targets['test-legacy'], {});
  assert.equal(inSteps.json('nx.json').targetDefaults['test-legacy'].executor, '@nx/angular:unit-test', 'so the renamed target still has its executor');
  assert.equal(inSteps.json('apps/shop/project.json').targets['test-legacy'], undefined);

  const second = convert(inSteps, 'nx', {project: ['shop', 'b']}, VERSIONS);
  assert.equal(second.converted, 2);
  for (const file of ['vitest.config.mts', 'vitest.setup.ts', 'libs/b/src/test-setup.ts', 'nx.json', 'apps/shop/project.json', 'libs/a/project.json', 'libs/b/project.json', 'package.json']) {
    assert.equal(inSteps.read(file), atOnce.read(file), file);
  }
  assert.match(inSteps.read('libs/b/src/test-setup.ts'), /import providers from '\.\/providers';/);
  assert.match(inSteps.read('vitest.config.mts'), /'libs\/b': \{setupFiles: \['src\/test-setup\.ts'\]\},/);
});

test('nx: a config that was edited since stays as it is, and the report has the line to add', () => {
  const host = nxWorkspace({
    'apps/shop': {build: {executor: '@nx/angular:application', options: {polyfills: ['zone.js']}}, test: {}},
    'libs/a': {test: {}},
    'libs/b': {test: {}},
  });
  convert(host, 'nx', {project: 'a,b'}, VERSIONS);
  const edited = host.read('vitest.config.mts').replace("environment: 'jsdom',", "environment: 'jsdom',\n    css: true,");
  host.write('vitest.config.mts', edited);

  const report = convert(host, 'nx', {}, VERSIONS);
  assert.equal(report.converted, 1);
  assert.equal(host.read('vitest.config.mts'), edited);
  assert.match(
    report.lines.join('\n'),
    /vitest\.config\.mts isn't what the generator wrote, so it stays as it is: it was edited\.\n.*Give each a line in its PROJECTS table, and read the setting from `own` where the config uses it:\n {2}'apps\/shop': \{polyfills: \['zone\.js'\]\},/,
  );
  assert.equal(host.json('apps/shop/project.json').targets['test-legacy'] !== undefined, true, 'the targets are converted all the same');
});

test('nx: a project that tests with something else keeps nx.json\'s default, and the converted ones say their target in full', () => {
  const host = nxWorkspace(
    {
      'libs/a': {test: {executor: '@nx/angular:unit-test'}},
      'libs/jest': {test: {executor: '@nx/jest:jest', options: {jestConfig: 'libs/jest/jest.config.ts'}}},
    },
    {defaults: {cache: true, inputs: ['default', '^production']}},
  );
  const jest = host.read('libs/jest/project.json');
  convert(host, 'nx', {}, VERSIONS);

  assert.equal(host.read('libs/jest/project.json'), jest);
  const defaults = host.json('nx.json').targetDefaults;
  assert.deepEqual(defaults.test, {cache: true, inputs: ['default', '^production']}, 'the Jest project still gets its cache and inputs');
  assert.deepEqual(defaults['test-legacy'], defaults.test);
  const targets = host.json('libs/a/project.json').targets;
  assert.equal(targets.test.options.command, 'vitest run');
  assert.equal(targets['test-legacy'].executor, '@nx/angular:unit-test');
});

test('nx: a workspace with a Vitest config at its root gets the generator\'s under another name', () => {
  const host = nxWorkspace({'libs/a': {test: {}}}, {files: {'vitest.config.ts': 'export default {};\n'}});
  convert(host, 'nx', {}, VERSIONS);
  assert.equal(host.read('vitest.config.ts'), 'export default {};\n');
  assert.ok(host.exists('vitest.ngp.config.mts'));
  assert.match(host.read('vitest.ngp.config.mts'), /setupFiles: \[join\(workspace, 'vitest\.ngp\.setup\.ts'\)\]/);
  assert.equal(host.json('nx.json').targetDefaults.test.options.command, 'vitest run --config vitest.ngp.config.mts');
  // And a later run finds it again by the command.
  host.write('libs/z/project.json', JSON.stringify({name: 'z', targets: {'test-legacy': {executor: '@nx/angular:unit-test'}}}));
  assert.match(convert(host, 'nx', {}, VERSIONS).lines.join('\n'), /Nothing to convert/);
});

test('nx: projects that run in a browser and projects that don\'t can\'t share the config', () => {
  const host = nxWorkspace({'libs/a': {test: {}}, 'libs/b': {test: {}}, 'libs/c': {test: {options: {browsers: ['chromium']}}}});
  const report = convert(host, 'nx', {}, VERSIONS);
  assert.deepEqual([report.converted, report.skipped], [2, 1]);
  assert.match(report.lines.join('\n'), /c: it sets `browsers` differently from most projects, and the workspace's one config has to agree on it/);
  assert.deepEqual(host.json('libs/c/project.json').targets, {test: {options: {browsers: ['chromium']}}});
  assert.doesNotMatch(host.read('vitest.config.mts'), /playwright/);
});

test('nx: a default written for the executor, tokens in options, and a target under another name', () => {
  const host = nxWorkspace(
    {
      'libs/a': {'unit-test': {executor: '@nx/angular:unit-test', options: {tsConfig: '{projectRoot}/tsconfig.unit.json'}}},
    },
    {files: {'libs/a/tsconfig.unit.json': '{}'}},
  );
  const nx = host.json('nx.json');
  nx.targetDefaults = {'@nx/angular:unit-test': {cache: true, options: {setupFiles: ['{workspaceRoot}/tools/setup.ts']}}};
  host.write('nx.json', JSON.stringify(nx, null, 2));
  convert(host, 'nx', {}, VERSIONS);

  const config = host.read('vitest.config.mts');
  assert.match(config, /tsconfig: 'tsconfig\.unit\.json',/);
  assert.match(config, /setupFiles: \[join\(workspace, 'vitest\.setup\.ts'\), join\(workspace, 'tools\/setup\.ts'\)\]/);
  assert.deepEqual(Object.keys(host.json('libs/a/project.json').targets), ['unit-test', 'unit-test-legacy']);
  assert.deepEqual(Object.keys(host.json('nx.json').targetDefaults), ['@nx/angular:unit-test', 'unit-test']);
});

test('nx: a test target the generator can\'t read keeps nx.json\'s default', () => {
  // A package.json's script, its `nx.targets`, and a plugin that infers the target: none is in a project.json.
  for (const [files, plugins] of [
    [{'libs/util/package.json': {name: 'util', scripts: {test: 'node --test'}}, 'pnpm-workspace.yaml': 'packages:\n  - "apps/*"\n  - \'libs/**\'\n  - "!libs/a"\n\ncatalog:\n  vite: 8\n'}],
    [{'libs/tool/package.json': {name: 'tool', nx: {targets: {test: {command: 'jest'}}}}, 'package.json': {name: 'ws', workspaces: {packages: ['libs/*']}, devDependencies: {nx: '24.1.1'}}}],
    [{'libs/b/package.json': {name: 'b', scripts: {test: 'node --test'}}, 'libs/b/project.json': {name: 'b', targets: {lint: {}}}}],
    [{}, ['@nx/jest/plugin']],
    [{}, [{plugin: '@nx/vite/plugin', options: {testTargetName: 'test'}}]],
  ]) {
    const host = nxWorkspace({'libs/a': {test: {}}}, {defaults: {cache: true, inputs: ['production', '^production'], dependsOn: ['^build']}, files});
    host.write('libs/a/project.json', host.read('libs/a/project.json').replace('"test": {}', '"test": {"executor": "@nx/angular:unit-test"}'));
    if (plugins) {
      host.write('nx.json', JSON.stringify({...host.json('nx.json'), plugins}, null, 2));
    }
    const before = host.json('nx.json').targetDefaults.test;
    convert(host, 'nx', {}, VERSIONS);
    assert.deepEqual(host.json('nx.json').targetDefaults.test, before, JSON.stringify(files ?? plugins));
    assert.equal(host.json('libs/a/project.json').targets.test.executor, 'nx:run-commands', 'the converted project says its target in full');
  }
  // A plugin that names its target otherwise, and the root package.json of a workspace, are no one's `test`.
  const host = nxWorkspace({'libs/a': {test: {}}});
  host.write('nx.json', JSON.stringify({...host.json('nx.json'), plugins: [{plugin: '@nx/jest/plugin', options: {targetName: 'jest'}}, '@nx/eslint/plugin']}, null, 2));
  host.write('package.json', JSON.stringify({...host.json('package.json'), scripts: {test: 'nx run-many -t test'}, workspaces: ['packages/*']}, null, 2));
  // Nor is a package.json no package manager lists: a fixture's, or a tool's with scripts of its own.
  host.write('tools/release/package.json', JSON.stringify({name: 'release', scripts: {test: 'node --test'}}));
  host.write('libs/a/fixtures/app/package.json', JSON.stringify({name: 'fixture', scripts: {test: 'ng test'}}));
  convert(host, 'nx', {}, VERSIONS);
  assert.equal(host.json('nx.json').targetDefaults.test.executor, 'nx:run-commands');
});

test('nx: the new target keeps when the old one ran and what it left behind', () => {
  const host = nxWorkspace(
    {
      'libs/a': {test: {}},
      'libs/b': {test: {inputs: ['default', '{projectRoot}/special.json'], outputs: ['{projectRoot}/reports'], dependsOn: ['generate']}},
    },
    {
      defaults: {
        executor: '@nx/angular:unit-test',
        cache: true,
        dependsOn: ['^build'],
        inputs: ['default', '^production', {env: 'TZ'}, {externalDependencies: ['@angular/build']}],
        outputs: ['{workspaceRoot}/coverage/{projectName}'],
      },
    },
  );
  convert(host, 'nx', {}, VERSIONS);
  const packages = {externalDependencies: ['vitest', 'vite', '@push-based/vite-plugin-ngp', 'jsdom']};
  assert.deepEqual(host.json('nx.json').targetDefaults.test, {
    cache: true,
    executor: 'nx:run-commands',
    options: {command: 'vitest run', env: {TEST_PROJECT: '{projectRoot}'}},
    dependsOn: ['^build'],
    inputs: ['default', '^production', {env: 'TZ'}, '{workspaceRoot}/vitest.config.mts', '{workspaceRoot}/vitest.setup.ts', packages],
    outputs: ['{workspaceRoot}/coverage/{projectName}'],
  });
  assert.deepEqual(host.json('libs/a/project.json').targets.test, {});
  assert.deepEqual(
    host.json('libs/b/project.json').targets.test,
    {dependsOn: ['generate'], inputs: ['default', '{projectRoot}/special.json', '{workspaceRoot}/vitest.config.mts', '{workspaceRoot}/vitest.setup.ts', packages], outputs: ['{projectRoot}/reports']},
    'what a project said itself stays the project\'s, and nobody else gets it',
  );
  // The reports are where those outputs say, as under the old target.
  assert.match(host.read('vitest.config.mts'), /coverage: \{reportsDirectory: join\(workspace, 'coverage', process\.env\['NX_TASK_TARGET_PROJECT'\] \?\? project\)\}/);
});

test('nx: a second run is a no-op for a project with two unit-test targets, and the report names the other', () => {
  const host = nxWorkspace({'libs/a': {test: {}, spec: {executor: '@nx/angular:unit-test', options: {exclude: ['**/slow.spec.ts']}}}});
  const first = convert(host, 'nx', {}, VERSIONS);
  assert.match(first.lines.join('\n'), /a: its target `spec` runs the unit-test builder too and stays as it is/);
  const after = new Map(host.map);
  const second = convert(host, 'nx', {}, VERSIONS);
  assert.deepEqual(host.map, after);
  assert.match(second.lines.join('\n'), /Nothing to convert/);
});

test('nx: a project converted later joins the config, whatever its target is called or its setup file says', () => {
  const host = nxWorkspace({
    'libs/a': {test: {options: {providersFile: 'libs/a/src/providers.ts'}}},
    'libs/b': {spec: {executor: '@nx/angular:unit-test'}},
    'libs/c': {test: {}},
  });
  convert(host, 'nx', {project: 'a'}, VERSIONS);
  // A setup file the reader went on with is still the project's setup file.
  host.write('libs/a/src/test-setup.ts', `// ours now\n${host.read('libs/a/src/test-setup.ts')}`);
  const report = convert(host, 'nx', {}, VERSIONS);
  assert.equal(report.converted, 2);
  assert.doesNotMatch(report.lines.join('\n'), /stays as it is/);
  assert.match(host.read('vitest.config.mts'), /'libs\/a': \{setupFiles: \['src\/test-setup\.ts'\]\},/);
  assert.match(host.read('libs/a/src/test-setup.ts'), /^\/\/ ours now\n/);
  assert.equal(host.exists('libs/a/src/test-setup.testbed.ts'), false);
});

test('nx: with the old targets deleted, a new project joins the config, which has what the others set', () => {
  const host = nxWorkspace({'libs/a': {test: {}}, 'libs/b': {test: {}}});
  convert(host, 'nx', {}, VERSIONS);
  // The cleanup the docs describe: the legacy targets and their default go.
  for (const lib of ['a', 'b']) {
    host.write(`libs/${lib}/project.json`, JSON.stringify({name: lib, sourceRoot: `libs/${lib}/src`, targets: {test: {}}}, null, 2));
  }
  const nx = host.json('nx.json');
  delete nx.targetDefaults['test-legacy'];
  host.write('nx.json', JSON.stringify(nx, null, 2));
  host.write('libs/c/project.json', JSON.stringify({name: 'c', sourceRoot: 'libs/c/src', targets: {test: {executor: '@nx/angular:unit-test', options: {exclude: ['**/slow.spec.ts']}}}}, null, 2));
  host.write('libs/c/tsconfig.spec.json', '{}');
  const cleaned = new Map(host.map);

  // The config's last lines say what a and b set, so it's written again with c in it.
  const report = convert(host, 'nx', {}, VERSIONS);
  assert.equal(report.converted, 1);
  assert.equal(host.exists('vitest.ngp.config.mts'), false);
  assert.doesNotMatch(report.lines.join('\n'), /stays as it is/);
  assert.match(host.read('vitest.config.mts'), /const PROJECTS: Record<string, \{exclude\?: string\[\]\}> = \{\n {2}'libs\/c': \{exclude: \['src\/\*\*\/slow\.spec\.ts'\]\},\n\};/);
  assert.match(host.read('vitest.config.mts'), /\n\/\/ settings \{.*\}\n\/\/ project "libs\/c" \{"tsconfigPaths":false,"exclude":\["src\/\*\*\/slow\.spec\.ts"\]\}\n$/);
  // The new project runs the default the others run. It wasn't cached, so it says that.
  assert.deepEqual(host.json('libs/c/project.json').targets.test, {cache: false});

  // Without those lines nothing says what a and b set, and the config stays.
  const edited = memory(Object.fromEntries(cleaned));
  dropRecord(edited);
  const config = edited.read('vitest.config.mts');
  const second = run(edited, 'nx', {}, VERSIONS);
  assert.equal(second.converted, 1);
  assert.equal(edited.exists('vitest.ngp.config.mts'), false);
  assert.equal(edited.read('vitest.config.mts'), config);
  assert.match(
    second.lines.join('\n'),
    /vitest\.config\.mts doesn't end in the lines the generator wrote there, which say what each project set, so it stays as it is\.\nCheck that it says this for the projects converted now, in its PROJECTS table or for every project\. What a line leaves out, Vitest's default is right for: check that the config doesn't set it for them\.\n {2}'libs\/c': \{.*exclude: \['src\/\*\*\/slow\.spec\.ts'\]/,
  );
  assert.deepEqual(edited.json('libs/c/project.json').targets.test, {cache: false});
});

test('nx: where a plugin of Nx loads every vitest.config, the generator\'s has a name it doesn\'t load', () => {
  // @nx/vitest reads each vitest.config for its targets, and the generator's throws without a project.
  for (const plugin of ['@nx/vitest', '@nx/vitest/plugin']) {
    const host = nxWorkspace({'libs/a': {test: {}}});
    host.write('nx.json', JSON.stringify({...host.json('nx.json'), plugins: [{plugin, options: {testTargetName: 'vitest'}}]}, null, 2));
    convert(host, 'nx', {}, VERSIONS);
    assert.equal(host.exists('vitest.config.mts'), false, plugin);
    assert.ok(host.exists('vitest.ngp.config.mts'), plugin);
    const target = host.json('nx.json').targetDefaults.test;
    assert.equal(target.options.command, 'vitest run --config vitest.ngp.config.mts');
    assert.deepEqual(target.inputs.slice(2, 4), ['{workspaceRoot}/vitest.ngp.config.mts', '{workspaceRoot}/vitest.ngp.setup.ts']);
    // A second run changes nothing.
    const after = new Map(host.map);
    convert(host, 'nx', {}, VERSIONS);
    assert.deepEqual(host.map, after);
  }
  // Registered after a run, with its own `test` targets: a project converted then runs the config that is there.
  const host = nxWorkspace({'libs/a': {test: {}}});
  convert(host, 'nx', {}, VERSIONS);
  host.write('nx.json', JSON.stringify({...host.json('nx.json'), plugins: ['@nx/vitest']}, null, 2));
  host.write('libs/c/project.json', JSON.stringify({name: 'c', sourceRoot: 'libs/c/src', targets: {test: {executor: '@nx/angular:unit-test', cache: true}}}, null, 2));
  host.write('libs/c/tsconfig.spec.json', '{}');
  assert.equal(convert(host, 'nx', {}, VERSIONS).converted, 1);
  assert.equal(host.exists('vitest.ngp.config.mts'), false);
  assert.equal(host.json('libs/c/project.json').targets.test.options.command, 'vitest run');
});

test('nx: a default with options and no executor stops a conversion that would hand them to Vitest', () => {
  const defaults = {cache: true, options: {watch: false}};
  const projects = {'libs/a': {test: {executor: '@nx/angular:unit-test'}}, 'libs/jest': {test: {executor: '@nx/jest:jest'}}};
  // Nx gives an executor-less default's options to a run-commands target, where they become flags.
  const mixed = nxWorkspace(projects, {defaults});
  const before = new Map(mixed.map);
  const report = convert(mixed, 'nx', {}, VERSIONS);
  assert.deepEqual([report.converted, report.skipped], [0, 1]);
  assert.match(report.lines.join('\n'), /a: nx\.json's default for `test` has options and names no executor, and other projects keep it, so Nx would pass its options to Vitest/);
  assert.deepEqual(mixed.map, before);

  // Where every project converts, the default is the generator's and the options go with the old targets.
  const all = nxWorkspace({'libs/a': projects['libs/a']}, {defaults});
  assert.equal(convert(all, 'nx', {}, VERSIONS).converted, 1);
  assert.deepEqual(all.json('nx.json').targetDefaults.test.options, {command: 'vitest run', env: {TEST_PROJECT: '{projectRoot}'}});
  assert.deepEqual(all.json('nx.json').targetDefaults['test-legacy'], defaults);
});

test('nx: three runs over targets with different names write one config, and none calls it changed', () => {
  const host = nxWorkspace({
    'libs/a': {test: {options: {exclude: ['**/slow.spec.ts']}}},
    'libs/b': {spec: {executor: '@nx/angular:unit-test'}},
    'libs/c': {test: {}},
  });
  for (const project of ['c', 'b', 'a']) {
    const report = convert(host, 'nx', {project}, VERSIONS);
    assert.equal(report.converted, 1, project);
    assert.doesNotMatch(report.lines.join('\n'), /stays as it is/, project);
  }
  assert.match(host.read('vitest.config.mts'), /'libs\/a': \{exclude: \['src\/\*\*\/slow\.spec\.ts'\]\},/);
});

test('nx: a project with inputs of its own ends in steps where it does at once', () => {
  const projects = {
    'libs/a': {test: {inputs: ['default', '{projectRoot}/data.json'], cache: false, parallelism: false}},
    'libs/b': {test: {}},
  };
  const atOnce = nxWorkspace(projects);
  convert(atOnce, 'nx', {}, VERSIONS);
  const inSteps = nxWorkspace(projects);
  convert(inSteps, 'nx', {project: 'a'}, VERSIONS);
  assert.equal(inSteps.json('libs/a/project.json').targets.test.executor, 'nx:run-commands');
  convert(inSteps, 'nx', {project: 'b'}, VERSIONS);
  for (const file of ['nx.json', 'libs/a/project.json', 'libs/b/project.json', 'vitest.config.mts']) {
    assert.equal(inSteps.read(file), atOnce.read(file), file);
  }
  const packages = {externalDependencies: ['vitest', 'vite', '@push-based/vite-plugin-ngp', 'jsdom']};
  assert.deepEqual(
    atOnce.json('libs/a/project.json').targets.test,
    {cache: false, inputs: ['default', '{projectRoot}/data.json', '{workspaceRoot}/vitest.config.mts', '{workspaceRoot}/vitest.setup.ts', packages], parallelism: false},
    'and it keeps whether it is cached and whether it runs beside others',
  );
});

test('nx: the new target is cached only where the old one was', () => {
  const host = nxWorkspace({'libs/a': {test: {}}}, {defaults: {executor: '@nx/angular:unit-test', parallelism: false}});
  convert(host, 'nx', {}, VERSIONS);
  const target = host.json('nx.json').targetDefaults.test;
  assert.equal('cache' in target, false);
  assert.equal(target.parallelism, false);
});

test('nx: with the old targets deleted, a project that runs in a browser can\'t join a config that doesn\'t', () => {
  const host = nxWorkspace({'libs/a': {test: {}}});
  convert(host, 'nx', {}, VERSIONS);
  host.write('libs/a/project.json', JSON.stringify({name: 'a', sourceRoot: 'libs/a/src', targets: {test: {}}}, null, 2));
  host.write('libs/c/project.json', JSON.stringify({name: 'c', sourceRoot: 'libs/c/src', targets: {test: {executor: '@nx/angular:unit-test', options: {browsers: ['chromium']}}}}, null, 2));
  host.write('libs/c/tsconfig.spec.json', '{}');
  const before = new Map(host.map);
  const report = convert(host, 'nx', {}, VERSIONS);
  assert.deepEqual([report.converted, report.skipped], [0, 1]);
  assert.match(report.lines.join('\n'), /c: it sets `browsers` differently from most projects, and the workspace's one config has to agree on it/);
  assert.deepEqual(host.map, before);

  // With the config's last lines gone as well, the config itself is what a project is held against.
  dropRecord(host);
  const edited = new Map(host.map);
  assert.match(convert(host, 'nx', {}, VERSIONS).lines.join('\n'), /c: it runs in a browser, and vitest\.config\.mts, which the generator can't write again, doesn't/);
  assert.deepEqual(host.map, edited);
});

test('nx: a project is called what Nx calls it', () => {
  const host = nxWorkspace({'apps/shop': {build: {executor: '@nx/angular:application', options: {polyfills: ['zone.js']}}, test: {options: {buildTarget: '@acme/shop:build:development'}}}});
  host.write('apps/shop/project.json', JSON.stringify({sourceRoot: 'apps/shop/src', targets: host.json('apps/shop/project.json').targets}, null, 2));
  host.write('apps/shop/package.json', JSON.stringify({name: '@acme/shop'}));
  const report = convert(host, 'nx', {project: '@acme/shop'}, VERSIONS);
  assert.equal(report.converted, 1);
  assert.match(host.read('vitest.config.mts'), /polyfills: \['zone\.js'\]/, 'so the build target its name is in is found');
  assert.match(report.lines.join('\n'), /Run them with: nx test @acme\/shop\./);
});

test('angular cli: patterns from the workspace root, other configurations, and headless without a browser', () => {
  const host = ngWorkspace({test: {include: ['src/app/**/*.spec.ts'], exclude: ['src/app/slow/**'], headless: true, coverageExclude: ['src/testing/**']}});
  const angular = host.json('angular.json');
  angular.projects.app.architect.test.configurations = {ci: {coverage: true, reporters: ['junit']}, quick: {watch: false}};
  host.write('angular.json', JSON.stringify(angular, null, 2));
  const report = convert(host, 'angular', {}, VERSIONS);
  assert.equal(report.converted, 1, 'the builder ignores `headless` when no browser is named');
  const config = host.read('vitest.config.mts');
  // The builder cuts the source root off a pattern that starts with it.
  assert.match(config, /include: \['src\/app\/\*\*\/\*\.spec\.ts'\],\n {4}exclude: \[\.\.\.configDefaults\.exclude, \.\.\.\['src\/app\/slow\/\*\*'\]\],/);
  assert.match(config, /import \{configDefaults, coverageConfigDefaults, defineConfig\} from 'vitest\/config';/);
  assert.match(config, /coverage: \{exclude: \[\.\.\.\['src\/testing\/\*\*'\], \.\.\.coverageConfigDefaults\.exclude\], reportsDirectory: 'coverage\/app'\},/);
  assert.match(report.lines.join('\n'), /app: its configuration ci isn't carried over/, 'a configuration that only says how to run is left out of it');
});

test('angular cli: the test script runs everything it ran, and a script of the reader\'s own is named', () => {
  const lib = (host, test) => {
    const angular = host.json('angular.json');
    angular.projects.lib = {projectType: 'library', root: 'projects/lib', sourceRoot: 'projects/lib/src', architect: {test}};
    host.write('angular.json', JSON.stringify(angular, null, 2));
  };
  // A library on Karma stays on `ng test`, which then runs it alone.
  const mixed = ngWorkspace();
  lib(mixed, {builder: '@angular/build:karma'});
  convert(mixed, 'angular', {}, VERSIONS);
  assert.equal(mixed.json('package.json').scripts.test, 'vitest run && ng test');

  // `ng test --no-watch` ran once, and so does what replaces it.
  const once = ngWorkspace({pkg: {scripts: {test: 'ng test --no-watch'}}});
  convert(once, 'angular', {}, VERSIONS);
  assert.equal(once.json('package.json').scripts.test, 'vitest run');

  // A script with more in it is the reader's: it stays, and the report says what it calls.
  const own = ngWorkspace({pkg: {scripts: {test: 'npm run lint && ng test', 'test:ci': 'ng test --no-watch --coverage'}}});
  const report = convert(own, 'angular', {}, VERSIONS);
  assert.deepEqual(own.json('package.json').scripts, {test: 'npm run lint && ng test', 'test:ci': 'ng test --no-watch --coverage', 'test:legacy': 'ng run app:test-legacy'});
  assert.match(report.lines.join('\n'), /To check:\n {2}- The scripts test, test:ci call `ng test`, which has no target left for app: put `vitest run` there\./);
  assert.match(report.lines.join('\n'), /Run them with: npx vitest /);
});

test('angular cli: the test script keeps how `ng test` was called, and an edited one is left alone', () => {
  const workspace = (scripts) => {
    const host = ngWorkspace({pkg: {scripts}, files: {'projects/lib/tsconfig.spec.json': '{}', 'projects/kit/tsconfig.spec.json': '{}'}});
    const angular = host.json('angular.json');
    angular.projects.lib = {projectType: 'library', root: 'projects/lib', sourceRoot: 'projects/lib/src', architect: {test: {builder: UNIT_TEST}}};
    angular.projects.kit = {projectType: 'library', root: 'projects/kit', sourceRoot: 'projects/kit/src', architect: {test: {builder: '@angular/build:karma'}}};
    host.write('angular.json', JSON.stringify(angular, null, 2));
    return host;
  };
  // The library on Karma still runs once, as the script ran it, and through every later run.
  const host = workspace({test: 'ng test --no-watch', 'test:ci': 'ng test --no-watch --coverage'});
  const first = convert(host, 'angular', {project: 'app'}, VERSIONS);
  assert.equal(host.json('package.json').scripts.test, 'vitest run && ng test --no-watch');
  assert.match(first.lines.join('\n'), /Run them with: npm test \(`ng test` runs the projects that stay on it\)\./);
  const second = convert(host, 'angular', {}, VERSIONS);
  assert.equal(host.json('package.json').scripts.test, 'vitest run && vitest run --root projects/lib && ng test --no-watch');
  // The command the report gives is the one that runs the project.
  assert.match(second.lines.join('\n'), /The `test:ci` script calls `ng test`, which no longer runs lib: put `vitest run --root projects\/lib` there\./);

  // A script the reader changed after a run is the reader's.
  const edited = workspace({test: 'ng test'});
  convert(edited, 'angular', {project: 'app'}, VERSIONS);
  const pkg = edited.json('package.json');
  edited.write('package.json', JSON.stringify({...pkg, scripts: {...pkg.scripts, test: 'vitest run --coverage && ng test'}}, null, 2));
  convert(edited, 'angular', {}, VERSIONS);
  assert.equal(edited.json('package.json').scripts.test, 'vitest run --coverage && ng test');
  assert.equal(edited.json('package.json').scripts['test:lib'], 'vitest --root projects/lib');

  // And so is one that ran Vitest before any run.
  const theirs = workspace({test: 'vitest'});
  const report = convert(theirs, 'angular', {project: 'app'}, VERSIONS);
  assert.equal(theirs.json('package.json').scripts.test, 'vitest');
  assert.match(report.lines.join('\n'), /Run them with: npx vitest /);
});

test('package.json keeps its layout, and Vitest\'s own packages move with Vitest', () => {
  const text =
    '{\n    "name": "app",\n    "workspaces": ["projects/*"],\n    "scripts": {"ng": "ng", "test": "ng test"},\n    "devDependencies": {\n        "zzz": "1.0.0",\n' +
    '        "vitest": "^4.0.8",\n        "@vitest/coverage-v8": "^4.0.8",\n        "@vitest/eslint-plugin": "^1.3.4",\n        "@vitest/ui": "^4.0.8"\n    }\n}\n';
  const host = ngWorkspace({files: {'package.json': text}});
  const report = convert(host, 'angular', {}, VERSIONS);
  const written = host.read('package.json');
  assert.match(written, /\n {4}"workspaces": \["projects\/\*"\],\n {4}"scripts": \{"ng": "ng", "test": "vitest", "test:legacy": "ng run app:test-legacy"\},\n/);
  assert.match(written, /\n {8}"zzz": "1\.0\.0",\n {8}"vitest": "\^5\.0\.0",\n {8}"@vitest\/coverage-v8": "\^5\.0\.0",\n {8}"@vitest\/eslint-plugin": "\^1\.3\.4",\n {8}"@vitest\/ui": "\^5\.0\.0"\n/, 'in the order they were in, and a package with versions of its own where it was');
  assert.match(report.lines.join('\n'), /@vitest\/ui \^5\.0\.0 \(was \^4\.0\.8\)/);

  // Nothing to add, nothing written.
  const settled = nxWorkspace({'libs/a': {test: {}}});
  settled.write('package.json', '{"name": "ws", "devDependencies": {"@push-based/vite-plugin-ngp": "22.9.9", "jsdom": "^30.0.0", "vite": "^8.3.0", "vitest": "^5.0.0"}}');
  const quiet = convert(settled, 'nx', {}, VERSIONS);
  assert.equal(settled.read('package.json'), '{"name": "ws", "devDependencies": {"@push-based/vite-plugin-ngp": "22.9.9", "jsdom": "^30.0.0", "vite": "^8.3.0", "vitest": "^5.0.0"}}');
  assert.doesNotMatch(quiet.lines.join('\n'), /package\.json/);
});

// What a third review found.

test('nx: a project in a folder named like an output folder is a project', () => {
  const host = nxWorkspace({'libs/coverage': {test: {options: {exclude: ['**/slow.spec.ts']}}}, 'libs/a': {test: {}}}, {files: {'dist/libs/a/project.json': {name: 'copy', targets: {test: {}}}}});
  const report = convert(host, 'nx', {}, VERSIONS);
  assert.equal(report.converted, 2, 'and the copy in the root\'s dist is not');
  assert.deepEqual(Object.keys(host.json('libs/coverage/project.json').targets), ['test', 'test-legacy']);
  assert.match(host.read('vitest.config.mts'), /'libs\/coverage': \{exclude:/);
});

test('coverage runs on the provider the builder picked', () => {
  const config = (pkg, test) => {
    const host = ngWorkspace({test, pkg: {devDependencies: {vitest: '^5.0.0', jsdom: '^31.0.0', ...pkg}}});
    convert(host, 'angular', {}, VERSIONS);
    return [host.read('vitest.config.mts'), host.json('package.json').devDependencies];
  };
  // Istanbul alone installed: the builder runs it, and Vitest's own pick, v8, isn't there to run.
  const [alone, aloneDeps] = config({'@vitest/coverage-istanbul': '^5.0.0'}, {coverage: true});
  assert.match(alone, /coverage: \{enabled: true, provider: 'istanbul', reportsDirectory: 'coverage\/app'\}/);
  assert.equal(aloneDeps['@vitest/coverage-v8'], undefined);
  // Also for a run started with --coverage, which the target doesn't mention.
  assert.match(config({'@vitest/coverage-istanbul': '^5.0.0'}, {})[0], /coverage: \{provider: 'istanbul', reportsDirectory/);
  // A browser that isn't Chromium has no v8 to ask.
  const [firefox, firefoxDeps] = config({}, {coverage: true, browsers: ['firefox']});
  assert.match(firefox, /provider: 'istanbul'/);
  assert.equal(firefoxDeps['@vitest/coverage-istanbul'], '^5.0.0');
  assert.equal(firefoxDeps['@vitest/coverage-v8'], undefined);
  // Both installed, no browser: v8, which Vitest picks unasked.
  const [both, bothDeps] = config({'@vitest/coverage-istanbul': '^5.0.0', '@vitest/coverage-v8': '^5.0.0'}, {coverage: true});
  assert.doesNotMatch(both, /provider/);
  assert.equal(bothDeps['@vitest/coverage-v8'], '^5.0.0');
  assert.equal(config({}, {coverage: true})[1]['@vitest/coverage-v8'], '^5.0.0', 'neither installed: v8 is added');
});

test('include finds the spec beside a file as the builder does, and exclude is taken as it is', () => {
  const host = ngWorkspace({
    test: {include: ['app/cart.ts', 'app/suite.ts', 'app/gone.ts', 'app/checkout'], exclude: ['app/cart.ts', 'app/checkout']},
    files: {'src/app/cart.ts': '', 'src/app/cart.spec.ts': '', 'src/app/suite.ts': '', 'src/app/checkout/a.spec.ts': ''},
  });
  convert(host, 'angular', {}, VERSIONS);
  const config = host.read('vitest.config.mts');
  assert.match(config, /include: \['src\/app\/cart\.spec\.ts', 'src\/app\/suite\.ts', 'src\/app\/gone\.ts', 'src\/app\/checkout\/\*\*\/\*\.\{spec,test\}\.\{ts,tsx\}'\],/);
  assert.match(config, /exclude: \[\.\.\.configDefaults\.exclude, \.\.\.\['src\/app\/cart\.ts', 'src\/app\/checkout'\]\],/);
});

test('less gets the include paths under its own name', () => {
  const host = ngWorkspace({build: {inlineStyleLanguage: 'less', stylePreprocessorOptions: {includePaths: ['src/styles']}}, pkg: {devDependencies: {vitest: '^5.0.0', jsdom: '^31.0.0', less: '^4.0.0'}}});
  convert(host, 'angular', {}, VERSIONS);
  assert.match(host.read('vitest.config.mts'), /sass: \{loadPaths: \[join\(import\.meta\.dirname, 'src\/styles'\)\]\}, less: \{paths: \[join\(import\.meta\.dirname, 'src\/styles'\)\]\}\}\}/);
});

test('nx: projects with different defaults each keep what theirs said', () => {
  // The first project names the other builder, so nx.json's default for `test` was never its own.
  const projects = {'libs/a': {test: {executor: '@angular/build:unit-test'}}, 'libs/b': {test: {}}, 'libs/c': {test: {}}};
  const defaults = {executor: '@nx/angular:unit-test', cache: true, dependsOn: ['^build'], outputs: ['{projectRoot}/out']};
  const host = nxWorkspace(projects, {defaults});
  convert(host, 'nx', {}, VERSIONS);
  const target = host.json('nx.json').targetDefaults.test;
  assert.deepEqual([target.cache, target.dependsOn, target.outputs], [true, ['^build'], ['{projectRoot}/out']], 'what most projects had');
  assert.deepEqual(host.json('libs/b/project.json').targets.test, {});
  assert.deepEqual(host.json('libs/a/project.json').targets.test, {cache: false, dependsOn: [], outputs: []}, 'and the one that had none of it says so');

  // In steps it ends the same.
  const inSteps = nxWorkspace(projects, {defaults});
  for (const project of ['a', 'b', 'c']) {
    convert(inSteps, 'nx', {project}, VERSIONS);
  }
  for (const lib of ['a', 'b', 'c']) {
    assert.deepEqual(inSteps.json(`libs/${lib}/project.json`), host.json(`libs/${lib}/project.json`), lib);
  }
  assert.deepEqual(inSteps.json('nx.json'), host.json('nx.json'));
});

test('nx: a default that stays gives the new target nothing the old one didn\'t have', () => {
  const jest = {'libs/jest': {test: {executor: '@nx/jest:jest'}}};
  // The old target took the default for its executor. The new one would take the one for its name.
  const host = nxWorkspace({'libs/a': {test: {executor: '@nx/angular:unit-test'}}, ...jest}, {defaults: {cache: true, dependsOn: ['^build']}});
  const nx = host.json('nx.json');
  nx.targetDefaults['@nx/angular:unit-test'] = {inputs: ['default']};
  host.write('nx.json', JSON.stringify(nx, null, 2));
  convert(host, 'nx', {}, VERSIONS);
  const target = host.json('libs/a/project.json').targets.test;
  assert.deepEqual([target.cache, target.dependsOn], [false, []]);
  assert.deepEqual(target.inputs.slice(0, 1), ['default']);

  // Configurations would reach Vitest as flags, as options would.
  const configured = nxWorkspace({'libs/a': {test: {executor: '@nx/angular:unit-test'}}, ...jest}, {defaults: {cache: true, defaultConfiguration: 'ci', configurations: {ci: {watch: false}}}});
  const before = new Map(configured.map);
  const report = convert(configured, 'nx', {}, VERSIONS);
  assert.deepEqual([report.converted, report.skipped], [0, 1]);
  assert.match(report.lines.join('\n'), /a: nx\.json's default for `test` has configurations and names no executor/);
  assert.deepEqual(configured.map, before);

  // A default for nx:run-commands is the new target's too.
  const commands = nxWorkspace({'libs/a': {test: {}}, ...jest});
  const withCommands = commands.json('nx.json');
  withCommands.targetDefaults['nx:run-commands'] = {options: {cwd: '{projectRoot}'}};
  commands.write('nx.json', JSON.stringify(withCommands, null, 2));
  assert.match(convert(commands, 'nx', {}, VERSIONS).lines.join('\n'), /a: nx\.json's default for nx:run-commands has options, which Nx would give the new target as well/);
});

test('nx: a default the generator doesn\'t read stops the projects it covers', () => {
  for (const [targetDefaults, key, why] of [
    [{test: [{filter: {tags: ['angular']}, target: {executor: '@nx/angular:unit-test', cache: true}}]}, 'test', 'is a list of entries'],
    [{'test*': {cache: true, dependsOn: ['^build']}}, 'test*', 'is a pattern'],
    [{'@nx/angular:unit-test': [{cache: true}]}, '@nx/angular:unit-test', 'is a list of entries'],
  ]) {
    const host = nxWorkspace({'libs/a': {test: {executor: '@nx/angular:unit-test'}}});
    host.write('nx.json', JSON.stringify({targetDefaults}, null, 2));
    const before = new Map(host.map);
    const report = convert(host, 'nx', {}, VERSIONS);
    assert.deepEqual([report.converted, report.skipped], [0, 1], key);
    assert.ok(report.lines.join('\n').includes(`a: nx.json's default \`${key}\` ${why}, which the generator doesn't read`), report.lines.join('\n'));
    assert.deepEqual(host.map, before);
  }
  // A pattern for other targets is nobody's business here.
  const host = nxWorkspace({'libs/a': {test: {}}});
  host.write('nx.json', JSON.stringify({targetDefaults: {...host.json('nx.json').targetDefaults, 'e2e-ci--**/*': {dependsOn: ['^build']}}}, null, 2));
  assert.equal(convert(host, 'nx', {}, VERSIONS).converted, 1);
});

test('nx: the package manager\'s packages are found however the file is written', () => {
  const util = {'packages/util/package.json': {name: 'util', scripts: {test: 'node --test'}}};
  for (const [name, files] of [
    ['a block list at the margin', {'pnpm-workspace.yaml': 'packages:\n- "packages/*"\n'}],
    ['a flow list', {'pnpm-workspace.yaml': 'packages: ["apps/*", \'packages/*\']\n'}],
    ['Windows line endings', {'pnpm-workspace.yaml': 'packages:\r\n  - apps/*\r\n  - packages/*\r\n'}],
    ['a comment after the key', {'pnpm-workspace.yaml': 'packages: # where they are\n  - packages/*\n'}],
    ['a quoted key', {'pnpm-workspace.yaml': '"packages":\n  - packages/*\n'}],
    ['braces', {'pnpm-workspace.yaml': 'packages:\n  - "{apps,packages}/*"\n'}],
    ['a question mark', {'pnpm-workspace.yaml': 'packages:\n  - packages/ut?l\n'}],
    ['a glob it can\'t read', {'pnpm-workspace.yaml': 'packages:\n  - packages/[a-z]*\n'}],
    ['lerna.json', {'lerna.json': {packages: ['packages/*']}}],
  ]) {
    const host = nxWorkspace({'libs/a': {test: {executor: '@nx/angular:unit-test'}}}, {defaults: {cache: true}, files: {...util, ...files}});
    convert(host, 'nx', {}, VERSIONS);
    assert.deepEqual(host.json('nx.json').targetDefaults.test, {cache: true}, `${name}: the package's test target keeps the default`);
  }
  // And a folder the list leaves out is no package.
  const host = nxWorkspace({'libs/a': {test: {}}}, {files: {...util, 'pnpm-workspace.yaml': 'packages:\n  - apps/*\n  - "!packages/*"\n'}});
  convert(host, 'nx', {}, VERSIONS);
  assert.equal(host.json('nx.json').targetDefaults.test.executor, 'nx:run-commands');
});

test('nx: a plugin the generator doesn\'t know keeps nx.json\'s default where it is', () => {
  const host = nxWorkspace({'libs/a': {test: {}}});
  host.write('nx.json', JSON.stringify({...host.json('nx.json'), plugins: ['@nx/eslint/plugin', './tools/plugin.ts']}, null, 2));
  const report = convert(host, 'nx', {}, VERSIONS);
  assert.equal(host.json('nx.json').targetDefaults.test.executor, '@nx/angular:unit-test');
  assert.equal(host.json('libs/a/project.json').targets.test.executor, 'nx:run-commands');
  assert.match(report.lines.join('\n'), /nx\.json registers \.\/tools\/plugin\.ts, and a plugin can give projects a target no project\.json shows/);
});

test('nx: inputs keep the packages the reader named, and a target without inputs keeps Nx\'s own', () => {
  const host = nxWorkspace({'libs/a': {test: {inputs: ['default', {externalDependencies: ['@angular/build', 'tailwindcss']}]}}, 'libs/b': {test: {}}});
  convert(host, 'nx', {}, VERSIONS);
  const packages = {externalDependencies: ['vitest', 'vite', '@push-based/vite-plugin-ngp', 'jsdom']};
  assert.deepEqual(host.json('libs/a/project.json').targets.test.inputs, ['default', {externalDependencies: ['tailwindcss']}, '{workspaceRoot}/vitest.config.mts', '{workspaceRoot}/vitest.setup.ts', packages]);
  assert.deepEqual(host.json('nx.json').targetDefaults.test.inputs, ['default', '^default', '{workspaceRoot}/vitest.config.mts', '{workspaceRoot}/vitest.setup.ts', packages]);
});

test('nx: with some old targets deleted, the config is written from its own last lines, and stays without them', () => {
  const host = nxWorkspace(
    {'libs/a': {test: {options: {polyfills: ['zone.js']}}}, 'libs/b': {test: {options: {polyfills: ['zone.js']}}}, 'libs/c': {test: {options: {polyfills: ['zone.js']}}}, 'libs/d': {test: {}}},
    {files: {'libs/d/tsconfig.spec.json': {compilerOptions: {paths: {'@ws/x': ['./x.ts']}, emitDecoratorMetadata: true}}}},
  );
  const start = new Map(host.map);
  convert(host, 'nx', {project: 'a,b,c'}, VERSIONS);
  for (const lib of ['a', 'b']) {
    const json = host.json(`libs/${lib}/project.json`);
    delete json.targets['test-legacy'];
    host.write(`libs/${lib}/project.json`, JSON.stringify(json, null, 2));
  }
  const cleaned = new Map(host.map);
  const atOnce = memory(Object.fromEntries(start));
  convert(atOnce, 'nx', {}, VERSIONS);

  // a and b from the config's last lines, c from its old target, d from the run.
  const report = convert(host, 'nx', {}, VERSIONS);
  assert.equal(report.converted, 1);
  assert.doesNotMatch(report.lines.join('\n'), /stays as it is/);
  assert.equal(host.read('vitest.config.mts'), atOnce.read('vitest.config.mts'));
  assert.match(host.read('vitest.config.mts'), /polyfills: own\.polyfills \?\? \['zone\.js'\],/);

  const edited = memory(Object.fromEntries(cleaned));
  dropRecord(edited);
  const config = edited.read('vitest.config.mts');
  const second = convert(edited, 'nx', {}, VERSIONS);
  assert.equal(second.converted, 1);
  assert.equal(edited.read('vitest.config.mts'), config, 'a and b would lose zone.js in a config written from c alone');
  const text = second.lines.join('\n');
  assert.match(text, /vitest\.config\.mts doesn't end in the lines the generator wrote there/);
  assert.match(text, /The config also needs `oxc: \{decorator: \{legacy: true, emitDecoratorMetadata: false\}\}`: the tsconfig has `emitDecoratorMetadata` \(d\)\./);
  assert.doesNotMatch(text, /tsconfigPaths/, 'which the config has already');
});

test('nx: a config under the generator\'s other name that isn\'t its own stops the run, and one nobody runs is written again', () => {
  const host = nxWorkspace({'libs/a': {test: {}}}, {files: {'vitest.config.ts': 'export default {};\n', 'vitest.ngp.config.mts': 'export default {};\n'}});
  const before = new Map(host.map);
  const report = convert(host, 'nx', {}, VERSIONS);
  assert.match(report.lines.join('\n'), /a: vitest\.ngp\.config\.mts is taken by a file the generator didn't write/);
  assert.deepEqual(host.map, before);

  // A conversion that was undone leaves the config behind. No target runs it, so the next run writes it.
  const undone = nxWorkspace({'libs/a': {test: {}}}, {files: {'vitest.config.mts': '// @push-based/vite-plugin-ngp:convert, an old one\n'}});
  assert.equal(convert(undone, 'nx', {}, VERSIONS).converted, 1);
  assert.match(undone.read('vitest.config.mts'), /export default defineConfig/);
});

test('nx: angular.json beside project.json files is named, since Nx reads its projects too', () => {
  const host = nxWorkspace({}, {files: {'tsconfig.spec.json': '{}', 'angular.json': {version: 1, projects: {app: {root: '', sourceRoot: 'src', architect: {test: {builder: UNIT_TEST}}}}}}});
  const report = convert(host, 'nx', {}, VERSIONS);
  assert.match(report.lines.join('\n'), /Nothing to convert[^]*angular\.json has 1 unit-test target, which `nx g` doesn't convert: run `ng g @push-based\/vite-plugin-ngp:convert` for it\./);
});

test('a project that was asked for and not converted is named', () => {
  const host = nxWorkspace({'libs/a': {test: {}}, 'libs/b': {test: {}}, 'libs/c': {lint: {}}});
  convert(host, 'nx', {project: 'a'}, VERSIONS);
  assert.match(convert(host, 'nx', {project: 'a,b,c'}, VERSIONS).lines.join('\n'), /Not converted: a was converted before, c has no unit-test target\./);
});

test('angular cli: two projects in one folder, a folder with a space, and a script that still calls ng test', () => {
  const host = ngWorkspace({pkg: {scripts: {test: 'ng test', 'test:lib': 'ng test lib'}}, files: {'projects/my lib/tsconfig.spec.json': '{}'}});
  const angular = host.json('angular.json');
  angular.projects.admin = {projectType: 'application', root: '', sourceRoot: 'src/admin', architect: {test: {builder: UNIT_TEST}}};
  angular.projects.lib = {projectType: 'library', root: 'projects/my lib', sourceRoot: 'projects/my lib/src', architect: {test: {builder: UNIT_TEST}}};
  host.write('angular.json', JSON.stringify(angular, null, 2));
  const report = convert(host, 'angular', {}, VERSIONS);
  const text = report.lines.join('\n');
  assert.deepEqual([report.converted, report.skipped], [2, 1]);
  assert.match(text, /admin: it shares its folder with app, and a folder holds one vitest\.config\.mts/);
  const scripts = host.json('package.json').scripts;
  assert.equal(scripts.test, 'vitest run && vitest run --root "projects/my lib" && ng test', 'admin stays on ng test');
  assert.equal(scripts['test:lib'], 'ng test lib', 'a script that was there stays');

  // The command the report gives runs Vitest: `test:lib` doesn't.
  const one = ngWorkspace({pkg: {scripts: {test: 'ng test', 'test:lib': 'ng test lib'}}, files: {'projects/lib/tsconfig.spec.json': '{}'}});
  const json = one.json('angular.json');
  json.projects.lib = {projectType: 'library', root: 'projects/lib', sourceRoot: 'projects/lib/src', architect: {test: {builder: UNIT_TEST}}};
  one.write('angular.json', JSON.stringify(json, null, 2));
  convert(one, 'angular', {project: 'app'}, VERSIONS);
  assert.match(convert(one, 'angular', {project: 'lib'}, VERSIONS).lines.join('\n'), /Run them with: npx vitest --root projects\/lib /);
});

// What a fourth review found.

test('nx: a Vitest default of the workspace\'s own is not the generator\'s', () => {
  // Another project runs Vitest through a default it wrote itself. Only a command with TEST_PROJECT is the generator's.
  const defaults = {executor: 'nx:run-commands', cache: true, options: {command: 'vitest run', cwd: '{projectRoot}'}};
  const host = nxWorkspace({'libs/ui': {test: {}}, 'libs/data': {test: {executor: '@nx/angular:unit-test'}}}, {defaults});
  const before = new Map(host.map);
  const report = convert(host, 'nx', {}, VERSIONS);
  assert.deepEqual([report.converted, report.skipped], [0, 1]);
  assert.match(report.lines.join('\n'), /data: nx\.json's default for `test` has options and runs a command too, and other projects keep it, so Nx would pass its options to Vitest/);
  assert.deepEqual(host.map, before);

  // A default that runs another command is one Nx doesn't give a target that runs Vitest.
  const jest = nxWorkspace({'libs/ui': {test: {}}, 'libs/data': {test: {executor: '@nx/angular:unit-test'}}}, {defaults: {executor: 'nx:run-commands', cache: true, options: {command: 'jest', cwd: '{projectRoot}'}}});
  assert.equal(convert(jest, 'nx', {}, VERSIONS).converted, 1);
  assert.deepEqual(jest.json('libs/data/project.json').targets.test.options, {command: 'vitest run', env: {TEST_PROJECT: '{projectRoot}'}});
  assert.equal(jest.json('nx.json').targetDefaults.test.options.command, 'jest');
});

test('nx: targets in an angular.json keep nx.json\'s default', () => {
  const defaults = {cache: true, inputs: ['default', '^production']};
  const angular = {version: 1, projects: {shop: {root: 'apps/shop', sourceRoot: 'apps/shop/src', architect: {test: {builder: UNIT_TEST, options: {runner: 'karma'}}}}}};
  const host = nxWorkspace({'libs/ui': {test: {executor: '@nx/angular:unit-test'}}}, {defaults, files: {'angular.json': angular}});
  const report = convert(host, 'nx', {}, VERSIONS);
  assert.equal(report.converted, 1);
  assert.deepEqual(host.json('nx.json').targetDefaults.test, defaults, 'Nx gives it to shop\'s test target, which no project.json shows');
  assert.equal(host.json('libs/ui/project.json').targets.test.executor, 'nx:run-commands');
  assert.doesNotMatch(report.lines.join('\n'), /angular\.json has/, 'and a target `ng g` would leave is not counted');
});

test('nx: with old targets and the config\'s last lines gone, the config is the measure for a project that joins it', () => {
  const host = nxWorkspace({'libs/a': {test: {}}});
  convert(host, 'nx', {}, VERSIONS);
  host.write('libs/a/project.json', JSON.stringify({name: 'a', sourceRoot: 'libs/a/src', targets: {test: {}}}, null, 2));
  for (const [lib, options] of [['b', {browsers: ['chromium']}], ['c', {}]]) {
    host.write(`libs/${lib}/project.json`, JSON.stringify({name: lib, sourceRoot: `libs/${lib}/src`, targets: {test: {executor: '@nx/angular:unit-test', options}}}, null, 2));
    host.write(`libs/${lib}/tsconfig.spec.json`, '{}');
  }
  dropRecord(host);
  const report = convert(host, 'nx', {}, VERSIONS);
  assert.deepEqual([report.converted, report.skipped], [1, 1], 'c runs as the config does, whatever b does');
  assert.match(report.lines.join('\n'), /b: it runs in a browser, and vitest\.config\.mts, which the generator can't write again, doesn't/);
  assert.deepEqual(Object.keys(host.json('libs/c/project.json').targets), ['test', 'test-legacy']);
});

test('angular cli: the test script is found again whatever order the projects were converted in', () => {
  const host = ngWorkspace({files: {'projects/lib1/tsconfig.spec.json': '{}', 'projects/lib2/tsconfig.spec.json': '{}'}});
  const angular = host.json('angular.json');
  for (const lib of ['lib1', 'lib2']) {
    angular.projects[lib] = {projectType: 'library', root: `projects/${lib}`, sourceRoot: `projects/${lib}/src`, architect: {test: {builder: UNIT_TEST}}};
  }
  host.write('angular.json', JSON.stringify(angular, null, 2));
  const script = () => host.json('package.json').scripts.test;
  convert(host, 'angular', {project: 'lib1'}, VERSIONS);
  assert.equal(script(), 'vitest run --root projects/lib1 && ng test');
  convert(host, 'angular', {project: 'app'}, VERSIONS);
  assert.equal(script(), 'vitest run && vitest run --root projects/lib1 && ng test', 'in angular.json\'s order');
  const last = convert(host, 'angular', {project: 'lib2'}, VERSIONS);
  assert.equal(script(), 'vitest run && vitest run --root projects/lib1 && vitest run --root projects/lib2');
  assert.doesNotMatch(last.lines.join('\n'), /script calls `ng test`/);

  // Of two projects in one folder, the first that converts gets the config.
  const two = ngWorkspace({test: {runner: 'karma'}});
  const json = two.json('angular.json');
  json.projects.admin = {projectType: 'application', root: '', sourceRoot: 'src/admin', architect: {test: {builder: UNIT_TEST}}};
  two.write('angular.json', JSON.stringify(json, null, 2));
  const report = convert(two, 'angular', {}, VERSIONS);
  assert.deepEqual([report.converted, report.skipped], [1, 1]);
  assert.match(two.read('vitest.config.mts'), /The unit tests of admin\./);
});

for (const keepLegacy of [false, true]) test(`nx: random workspaces keep what every target ran on, in one run and one project at a time, with the old targets ${keepLegacy ? 'kept' : 'deleted'}`, () => {
  let seed = 7;
  const random = () => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296;
  const pick = (list) => list[Math.floor(random() * list.length)];
  const maybe = (chance) => random() < chance;
  const BUILDERS = ['@nx/angular:unit-test', '@angular/build:unit-test'];
  const UNSAID = {cache: false, dependsOn: [], outputs: [], parallelism: true};
  const sorted = (value) => JSON.stringify(value, (_, v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort()) : v));

  /** A workspace with defaults under the name, under the executor, both or neither, and targets that say some of it themselves. */
  const workspace = () => {
    const builder = pick(BUILDERS);
    const shape = pick(['name+executor', 'name', 'executor', 'none', 'name, executor', 'name+executor']);
    const said = () => ({
      ...(maybe(0.5) ? {cache: maybe(0.8)} : {}),
      ...(maybe(0.4) ? {inputs: pick([['default', '^production'], ['production', '^production', {externalDependencies: ['@angular/build']}], ['default', {env: 'CI'}]])} : {}),
      ...(maybe(0.3) ? {outputs: ['{workspaceRoot}/coverage/{projectName}']} : {}),
      ...(maybe(0.3) ? {dependsOn: pick([['^build'], [{target: 'build', projects: 'dependencies'}]])} : {}),
      ...(maybe(0.2) ? {parallelism: false} : {}),
    });
    const usual = pick(['test', 'test', 'unit']);
    const targetDefaults = {};
    if (shape === 'name+executor') targetDefaults[usual] = {executor: builder, ...said(), ...(maybe(0.3) ? {options: {coverage: true}} : {})};
    if (shape.startsWith('name') && shape !== 'name+executor') targetDefaults[usual] = said();
    if (shape.endsWith('executor') && shape !== 'name+executor') targetDefaults[builder] = {...said(), ...(maybe(0.3) ? {options: {isolate: true}} : {})};
    const files = {
      'package.json': {name: 'ws', devDependencies: {nx: '24.1.1', vitest: '^5.1.2', jsdom: '^27.1.0', '@push-based/vite-plugin-ngp': '1', vite: '8'}},
      'nx.json': {namedInputs: maybe(0.5) ? {production: ['default']} : {}, ...(Object.keys(targetDefaults).length > 0 || maybe(0.5) ? {targetDefaults} : {})},
    };
    for (let i = 0, count = 2 + Math.floor(random() * 3); i < count; i++) {
      const root = `${pick(['libs', 'apps'])}/p${i}`;
      const name = maybe(0.85) ? usual : pick(['test', 'unit', 'spec']);
      const kind = pick(['unit-test', 'unit-test', 'unit-test', 'unit-test', 'jest', 'none']);
      const targets = {};
      if (kind === 'unit-test') {
        const names = shape !== 'name+executor' || name !== usual || maybe(0.3);
        targets[name] = {...(names ? {executor: shape.endsWith('executor') && shape !== 'name+executor' ? builder : maybe(0.8) ? builder : pick(BUILDERS)} : {}), ...(maybe(0.3) ? said() : {}), ...(maybe(0.4) ? {options: pick([{polyfills: []}, {isolate: true}, {include: ['app']}, {runner: 'karma'}])} : {})};
      } else if (kind === 'jest') {
        targets[name] = {executor: '@nx/jest:jest'};
      }
      files[`${root}/project.json`] = {name: path.basename(root), sourceRoot: `${root}/src`, targets};
      files[`${root}/tsconfig.spec.json`] = {};
    }
    return memory(files);
  };

  /** A target as Nx runs it: the default for its executor, else for its name, unless that one names another executor. */
  const resolved = (host, file, name) => {
    const own = host.json(file).targets?.[name];
    const defaults = host.json('nx.json').targetDefaults ?? {};
    const found = own?.executor && defaults[own.executor] ? defaults[own.executor] : defaults[name];
    return !own || !found || (own.executor && found.executor && own.executor !== found.executor) ? own : {...found, ...own, options: {...found.options, ...own.options}};
  };
  const projectFiles = (host) => [...host.map.keys()].filter((file) => file.endsWith('/project.json'));

  let converted = 0;
  for (let n = 0; n < 400; n++) {
    const start = seed;
    const base = workspace();
    const where = `seed ${start}`;
    const names = projectFiles(base).map((file) => base.json(file).name);
    const order = [...names].sort(() => random() - 0.5);
    for (const steps of [[undefined], [...order, undefined]]) {
      const host = memory(Object.fromEntries(base.map));
      for (const project of steps) {
        const report = run(host, 'nx', project ? {project, keepLegacy} : {keepLegacy}, VERSIONS);
        assert.doesNotMatch(report.lines.join('\n'), /stays as it is/, where);
      }
      const after = new Map(host.map);
      run(host, 'nx', {keepLegacy}, VERSIONS);
      assert.deepEqual(host.map, after, `${where}: one more run changes nothing`);

      for (const file of projectFiles(base)) {
        for (const name of Object.keys(base.json(file).targets)) {
          const old = resolved(base, file, name);
          const at = `${where}, ${steps.length === 1 ? 'one run' : `in steps (${order})`}, ${file} ${name}`;
          const now = resolved(host, file, name);
          // With the old target deleted, what shows a conversion is a builder's target that runs a command now.
          if (keepLegacy ? !host.json(file).targets[`${name}-legacy`] : !(BUILDERS.includes(old.executor) && now.executor === 'nx:run-commands')) {
            assert.equal(sorted(now), sorted(old), `${at}: a target that wasn't converted runs as before`);
            continue;
          }
          const legacy = resolved(host, file, `${name}-legacy`);
          if (keepLegacy) {
            assert.equal(sorted({...legacy, options: legacy.options ?? {}}), sorted({...old, options: old.options ?? {}}), `${at}: the old target under its new name`);
          } else {
            assert.equal(legacy, undefined, `${at}: no old target is left`);
            assert.equal(host.json('nx.json').targetDefaults?.[`${name}-legacy`], undefined, `${at}: and no default for one`);
          }
          converted++;
          assert.equal(now.executor, 'nx:run-commands', at);
          assert.deepEqual(Object.keys(now.options).sort(), ['command', 'env'], `${at}: no option of the old default reaches Vitest`);
          for (const key of Object.keys(UNSAID)) {
            assert.equal(sorted(now[key] ?? UNSAID[key]), sorted(old[key] ?? UNSAID[key]), `${at}: ${key}`);
          }
          const inputs = (old.inputs ?? ['default', '^default']).filter((input) => typeof input === 'string' || !('externalDependencies' in input));
          assert.equal(sorted(now.inputs.slice(0, inputs.length)), sorted(inputs), `${at}: inputs`);
        }
      }
    }
  }
  assert.ok(converted > 1000, `${converted} targets were converted`);
});

test('json: removes a property with its comma, and with its lines and the comment above where it has them', () => {
  const text = '{\n  "build": {}, // stays\n  /* ng test */\n  "test": {\n    "builder": "x"\n  }, // goes\n  "lint": {}\n}\n';
  assert.equal(removeProperty(text, 'a.json', [], 'test'), '{\n  "build": {}, // stays\n  "lint": {}\n}\n');
  // The last one takes the comma ahead of it, unless the file writes one behind every property.
  assert.equal(removeProperty(text, 'a.json', [], 'lint'), '{\n  "build": {}, // stays\n  /* ng test */\n  "test": {\n    "builder": "x"\n  } // goes\n}\n');
  assert.equal(removeProperty('{\n  "a": 1,\n  "b": 2,\n}\n', 'a.json', [], 'b'), '{\n  "a": 1,\n}\n');
  assert.equal(removeProperty('{\r\n  "a": 1,\r\n  "b": 2\r\n}\r\n', 'a.json', [], 'b'), '{\r\n  "a": 1\r\n}\r\n');
  // On one line, and the only one.
  assert.equal(removeProperty('{"a": 1, "b": {}, "c": 3}', 'a.json', [], 'b'), '{"a": 1, "c": 3}');
  assert.equal(removeProperty('{ "a": 1, "b": {} }', 'a.json', [], 'b'), '{ "a": 1 }');
  assert.equal(removeProperty('{"t": {\n    "test": {}\n  }\n}', 'a.json', ['t'], 'test'), '{"t": {}\n}');
  assert.equal(removeProperty('{"t": {\n    // why\n    "test": {}\n  }\n}', 'a.json', ['t'], 'test'), '{"t": {}\n}');
  assert.equal(removeProperty('{"t": {\n    // the targets\n\n    "test": {}\n    // more to come\n  }\n}', 'a.json', ['t'], 'test'), '{"t": {\n    // the targets\n\n    // more to come\n  }\n}');
  assert.equal(removeProperty(text, 'a.json', [], 'e2e'), text);
});

test('angular cli: by default the old target is deleted, and a later run still knows the project', () => {
  const host = ngWorkspace({build: {polyfills: ['zone.js']}, pkg: {dependencies: {'zone.js': '~0.16.0'}}});
  const before = host.read('angular.json');
  const report = run(host, 'angular', {}, VERSIONS);

  assert.equal(report.converted, 1);
  assert.match(report.lines.join('\n'), /app: Vitest runs its specs, and `test` is out of angular\.json/);
  assert.deepEqual(Object.keys(host.json('angular.json').projects.app.architect), ['build']);
  // Nothing else of angular.json moved.
  assert.equal(host.read('angular.json'), before.replace(/,\n {8}"test": \{\n {10}"builder": "@angular\/build:unit-test"\n {8}\}/, ''));
  assert.match(host.read('vitest.config.mts'), /Written by `ng g @push-based\/vite-plugin-ngp:convert` from what\n\/\/ the `test` target in angular\.json said\./);
  assert.deepEqual(host.json('package.json').scripts, {ng: 'ng', start: 'ng serve', test: 'vitest'}, 'no script for a target that is gone');

  const after = new Map(host.map);
  assert.match(run(host, 'angular', {}, VERSIONS).lines.join('\n'), /Nothing to convert: every unit-test target was converted before\./);
  assert.match(run(host, 'angular', {project: 'app'}, VERSIONS).lines.join('\n'), /Nothing to convert: app was converted before\./);
  assert.deepEqual(host.map, after);
});

test('angular cli: with the old targets deleted, the scripts end in steps where they do at once', () => {
  const workspace = () => {
    const host = ngWorkspace();
    const angular = host.json('angular.json');
    for (const name of ['ui', 'data']) {
      angular.projects[name] = {projectType: 'library', root: `projects/${name}`, sourceRoot: `projects/${name}/src`, architect: {test: {builder: UNIT_TEST, options: name === 'data' ? {watch: false} : {}}}};
      host.write(`projects/${name}/tsconfig.spec.json`, '{}');
    }
    host.write('angular.json', `${JSON.stringify(angular, null, 2)}\n`);
    return host;
  };
  const atOnce = workspace();
  run(atOnce, 'angular', {}, VERSIONS);
  assert.deepEqual(atOnce.json('package.json').scripts, {
    ng: 'ng',
    start: 'ng serve',
    test: 'vitest run && vitest run --root projects/ui && vitest run --root projects/data',
    'test:app': 'vitest',
    'test:ui': 'vitest --root projects/ui',
    'test:data': 'vitest run --root projects/data',
  });

  // The last project of angular.json first, then the first, then the one between.
  const inSteps = workspace();
  run(inSteps, 'angular', {project: 'data'}, VERSIONS);
  assert.deepEqual(inSteps.json('package.json').scripts, {ng: 'ng', start: 'ng serve', test: 'vitest run --root projects/data && ng test'});
  run(inSteps, 'angular', {project: 'app'}, VERSIONS);
  assert.equal(inSteps.json('package.json').scripts.test, 'vitest run && vitest run --root projects/data && ng test');
  const last = run(inSteps, 'angular', {}, VERSIONS);
  assert.equal(last.converted, 1);
  assert.equal(inSteps.json('package.json').scripts.test, atOnce.json('package.json').scripts.test);
  // Of data, converted first and alone, nothing says any more that its target ran once: its own script watches.
  assert.deepEqual({...inSteps.json('package.json').scripts, 'test:data': 'vitest run --root projects/data'}, atOnce.json('package.json').scripts);
  for (const file of ['angular.json', 'vitest.config.mts', 'projects/ui/vitest.config.mts', 'projects/data/vitest.config.mts']) {
    assert.equal(inSteps.read(file), atOnce.read(file), file);
  }
  assert.deepEqual(Object.keys(inSteps.json('angular.json').projects.ui.architect), []);
});

test('angular cli: a project converted with its target deleted keeps a second unit-test target, and isn\'t looked at again', () => {
  const host = ngWorkspace();
  const angular = host.json('angular.json');
  angular.projects.app.architect['test-ci'] = {builder: UNIT_TEST, options: {watch: false}};
  host.write('angular.json', `${JSON.stringify(angular, null, 2)}\n`);
  const first = run(host, 'angular', {}, VERSIONS);
  assert.match(first.lines.join('\n'), /app: its target `test-ci` runs the unit-test builder too and stays as it is/);
  assert.deepEqual(Object.keys(host.json('angular.json').projects.app.architect), ['build', 'test-ci']);
  const after = new Map(host.map);
  assert.match(run(host, 'angular', {}, VERSIONS).lines.join('\n'), /Nothing to convert: every unit-test target was converted before\./);
  assert.deepEqual(host.map, after);

  // A project in the same folder is another project: the config there isn't its own.
  const twin = host.json('angular.json');
  twin.projects.admin = {projectType: 'application', root: '', sourceRoot: 'src', architect: {test: {builder: UNIT_TEST}}};
  host.write('angular.json', `${JSON.stringify(twin, null, 2)}\n`);
  assert.match(run(host, 'angular', {}, VERSIONS).lines.join('\n'), /admin: it already has a Vitest config, vitest\.config\.mts/);
});

test('nx: by default the old targets and their default are deleted', () => {
  const host = nxWorkspace(
    {'apps/shop': {build: {executor: '@nx/angular:application', options: {polyfills: ['zone.js']}}, test: {}}, 'libs/a': {test: {}}, 'libs/c': {test: {cache: false, options: {exclude: ['**/slow.spec.ts']}}}},
    {files: {'nx.json': '{\n  "targetDefaults": {\n    // Every project\'s unit tests.\n    "test": {\n      "executor": "@nx/angular:unit-test",\n      "cache": true\n    },\n    "lint": {"cache": true}\n  }\n}\n'}},
  );
  host.write('libs/a/project.json', '{\n  "name": "a",\n  "sourceRoot": "libs/a/src",\n  "tags": ["type:ui"],\n  "targets": {\n    "test": {},\n    "lint": {}\n  }\n}\n');
  const report = run(host, 'nx', {}, VERSIONS);

  assert.equal(report.converted, 3);
  assert.match(report.lines.join('\n'), /a, c, shop: `test` runs Vitest now|shop, a, c: `test` runs Vitest now/);
  assert.equal(
    host.read('nx.json'),
    '{\n  "targetDefaults": {\n    // Every project\'s unit tests.\n    "test": {\n      "cache": true,\n      "executor": "nx:run-commands",\n      "options": {\n        "command": "vitest run",\n        "env": {\n          "TEST_PROJECT": "{projectRoot}"\n        }\n      },\n' +
      '      "inputs": [\n        "default",\n        "^default",\n        "{workspaceRoot}/vitest.config.mts",\n        "{workspaceRoot}/vitest.setup.ts",\n        {\n          "externalDependencies": [\n            "vitest",\n            "vite",\n            "@push-based/vite-plugin-ngp",\n            "jsdom"\n          ]\n        }\n      ]\n    },\n    "lint": {"cache": true}\n  }\n}\n',
  );
  assert.equal(host.read('libs/a/project.json'), '{\n  "name": "a",\n  "sourceRoot": "libs/a/src",\n  "tags": ["type:ui"],\n  "targets": {\n    "test": {},\n    "lint": {}\n  }\n}\n');
  assert.deepEqual(host.json('libs/c/project.json').targets, {test: {cache: false}}, 'what the project said of when it runs stays, and its options are in the config');
  assert.match(host.read('vitest.config.mts'), /'libs\/c': \{exclude: \['src\/\*\*\/slow\.spec\.ts'\]\},/);

  const after = new Map(host.map);
  assert.match(run(host, 'nx', {}, VERSIONS).lines.join('\n'), /Nothing to convert: every unit-test target was converted before\./);
  assert.match(run(host, 'nx', {project: 'a'}, VERSIONS).lines.join('\n'), /Nothing to convert: a was converted before\./);
  assert.deepEqual(host.map, after);
});

test('nx: with the old targets deleted, one project first and the rest later ends where converting all at once does', () => {
  const projects = {
    'apps/shop': {build: {executor: '@nx/angular:application', options: {polyfills: ['zone.js']}}, test: {}},
    'libs/a': {test: {}},
    'libs/b': {test: {options: {providersFile: 'libs/b/src/providers.ts'}}},
    'libs/c': {test: {options: {exclude: ['**/slow.spec.ts'], coverage: true}}},
  };
  const atOnce = nxWorkspace(projects);
  run(atOnce, 'nx', {}, VERSIONS);

  const inSteps = nxWorkspace(projects);
  const first = run(inSteps, 'nx', {project: 'c'}, VERSIONS);
  assert.equal(first.converted, 1);
  // While other projects still run the old target, nx.json's default stays theirs, and the project says its target in full.
  assert.deepEqual(inSteps.json('nx.json').targetDefaults, {test: {executor: '@nx/angular:unit-test', cache: true}});
  assert.deepEqual(Object.keys(inSteps.json('libs/c/project.json').targets), ['test']);
  assert.equal(inSteps.json('libs/c/project.json').targets.test.executor, 'nx:run-commands');
  for (const project of ['shop', 'a,b']) {
    const report = run(inSteps, 'nx', {project}, VERSIONS);
    assert.doesNotMatch(report.lines.join('\n'), /stays as it is/);
  }
  for (const file of ['vitest.config.mts', 'vitest.setup.ts', 'libs/b/src/test-setup.ts', 'nx.json', 'apps/shop/project.json', 'libs/a/project.json', 'libs/b/project.json', 'libs/c/project.json', 'package.json']) {
    assert.equal(inSteps.read(file), atOnce.read(file), file);
  }
  assert.deepEqual(inSteps.json('libs/c/project.json').targets, {test: {}});
  assert.match(inSteps.read('vitest.config.mts'), /\/\/ project "libs\/c" \{.*"coverage":\{"enabled":true.*\}\n/);
});

test('nx: a project that takes the default without a run, and one that left the workspace, don\'t stop the next run', () => {
  for (const keepLegacy of [false, true]) {
    const host = nxWorkspace({'libs/a': {test: {}}, 'libs/b': {test: {options: {polyfills: ['zone.js']}}}, 'libs/c': {test: {}}});
    run(host, 'nx', {keepLegacy}, VERSIONS);
    assert.match(host.read('vitest.config.mts'), /'libs\/b': \{polyfills: \['zone\.js'\]\},/);
    // A library made after the conversion takes the default as the others do. b is deleted, folder and all.
    host.write('libs/new/project.json', JSON.stringify({name: 'new', sourceRoot: 'libs/new/src', targets: {test: {}}}, null, 2));
    host.map.delete('libs/b/project.json');
    host.map.delete('libs/b/tsconfig.spec.json');
    host.write('libs/d/project.json', JSON.stringify({name: 'd', sourceRoot: 'libs/d/src', targets: {test: {executor: '@nx/angular:unit-test', options: {exclude: ['**/slow.spec.ts']}}}}, null, 2));
    host.write('libs/d/tsconfig.spec.json', '{"extends": "../../tsconfig.base.json"}');

    const report = run(host, 'nx', {keepLegacy}, VERSIONS);
    assert.equal(report.converted, 1, `keepLegacy ${keepLegacy}`);
    assert.doesNotMatch(report.lines.join('\n'), /stays as it is/);
    const config = host.read('vitest.config.mts');
    assert.match(config, /'libs\/d': \{exclude: \['src\/\*\*\/slow\.spec\.ts'\]\},/);
    assert.doesNotMatch(config, /libs\/b/, 'a project that is gone is out of the config');
    assert.match(config, /\/\/ project "libs\/d" \{"exclude":\["src\/\*\*\/slow\.spec\.ts"\]\}\n$/);
  }
});

test('nx: a config a formatter went over is still the generator\'s, and is written again', () => {
  for (const keepLegacy of [false, true]) {
    const host = nxWorkspace({'libs/a': {test: {}}, 'libs/b': {test: {options: {exclude: ['**/slow.spec.ts'], coverage: true, coverageExclude: ['**/*.stories.ts']}}}, 'libs/c': {test: {options: {polyfills: ['zone.js']}}}});
    run(host, 'nx', {project: 'a,b', keepLegacy}, VERSIONS);
    // What Prettier's defaults make of it: double quotes, spaces in braces, a comma behind the last entry, long lines broken.
    const format = (text) =>
      text
        .split('\n')
        .map((line) => (line.trimStart().startsWith('/') ? line : line.replaceAll("'", '"').replace(/\{(\w[\w, ]*)\} from/, '{ $1 } from').replace(/^( +)(coverage: \{.*)\},$/, '$1$2,\n$1},').replace(/join\(workspace, ("coverage"), (.*)\)\}?,$/, 'join(\n        workspace,\n        $1,\n        $2,\n      ),\n    },')))
        .join('\n');
    for (const file of ['vitest.config.mts', 'vitest.setup.ts']) {
      const formatted = format(host.read(file));
      assert.notEqual(formatted, host.read(file), file);
      host.write(file, formatted);
    }
    const setup = host.read('vitest.setup.ts');

    const report = run(host, 'nx', {keepLegacy}, VERSIONS);
    assert.equal(report.converted, 1);
    assert.doesNotMatch(report.lines.join('\n'), /stays as it is/);
    assert.match(host.read('vitest.config.mts'), /'libs\/c': \{polyfills: \['zone\.js'\]\},/);
    assert.equal(host.read('vitest.setup.ts'), setup, 'a file that says the same keeps its layout');

    // A comment added by hand is an edit.
    host.write('vitest.config.mts', host.read('vitest.config.mts').replace('export default', '// ours now\nexport default'));
    host.write('libs/d/project.json', JSON.stringify({name: 'd', sourceRoot: 'libs/d/src', targets: {test: {executor: '@nx/angular:unit-test'}}}, null, 2));
    host.write('libs/d/tsconfig.spec.json', '{"extends": "../../tsconfig.base.json"}');
    assert.match(run(host, 'nx', {keepLegacy}, VERSIONS).lines.join('\n'), /vitest\.config\.mts isn't what the generator wrote, so it stays as it is: it was edited\./);
  }
});

test('nx: the old targets of one run can be kept and those of the next deleted', () => {
  const host = nxWorkspace({'libs/a': {test: {}}, 'libs/b': {test: {}}});
  run(host, 'nx', {project: 'a', keepLegacy: true}, VERSIONS);
  const report = run(host, 'nx', {}, VERSIONS);
  assert.equal(report.converted, 1);
  assert.deepEqual(host.json('libs/a/project.json').targets, {test: {}, 'test-legacy': {}});
  assert.deepEqual(host.json('libs/b/project.json').targets, {test: {}});
  const defaults = host.json('nx.json').targetDefaults;
  assert.equal(defaults.test.executor, 'nx:run-commands');
  assert.equal(defaults['test-legacy'].executor, '@nx/angular:unit-test', 'the kept target still has its default');
  const after = new Map(host.map);
  run(host, 'nx', {}, VERSIONS);
  assert.deepEqual(host.map, after);
});

test('nx: a default for the builder itself is named once no target runs the builder', () => {
  const projects = {'libs/a': {test: {executor: '@nx/angular:unit-test'}}, 'libs/b': {test: {executor: '@nx/angular:unit-test'}}};
  const defaults = {files: {'nx.json': {targetDefaults: {'@nx/angular:unit-test': {cache: true, inputs: ['default', '^default']}}}}};
  const note = /nx\.json has a default for @nx\/angular:unit-test, and no project\.json has a target left that runs it\. Delete it, unless a project the generator doesn't read runs it\./;

  const host = nxWorkspace(projects, defaults);
  assert.doesNotMatch(run(host, 'nx', {project: 'a'}, VERSIONS).lines.join('\n'), note, 'b still runs it');
  assert.match(run(host, 'nx', {}, VERSIONS).lines.join('\n'), note);
  assert.equal(host.json('nx.json').targetDefaults.test.cache, true, 'what the default gave the old targets, the new one says');
  assert.deepEqual(host.json('libs/a/project.json').targets, {test: {}});
  assert.deepEqual(Object.keys(host.json('nx.json').targetDefaults), ['@nx/angular:unit-test', 'test']);

  const kept = nxWorkspace(projects, defaults);
  assert.doesNotMatch(run(kept, 'nx', {keepLegacy: true}, VERSIONS).lines.join('\n'), note, 'the kept targets run it');
});

test('nx: a second unit-test target of a converted project stays, whether the old target was kept or not', () => {
  const host = nxWorkspace({'libs/a': {test: {}, 'test-ci': {executor: '@nx/angular:unit-test', options: {watch: false}}}});
  const first = run(host, 'nx', {}, VERSIONS);
  assert.match(first.lines.join('\n'), /a: its target `test-ci` runs the unit-test builder too and stays as it is/);
  assert.deepEqual(Object.keys(host.json('libs/a/project.json').targets), ['test', 'test-ci']);
  const after = new Map(host.map);
  assert.match(run(host, 'nx', {}, VERSIONS).lines.join('\n'), /Nothing to convert: every unit-test target was converted before\./);
  assert.deepEqual(host.map, after);
});

/** Adds a library to an Nx workspace in memory, the way a generator of Nx writes one. */
function addLibrary(host, root, target) {
  host.write(`${root}/project.json`, JSON.stringify({name: path.basename(root), sourceRoot: `${root}/src`, targets: {test: target}}, null, 2));
  host.write(`${root}/tsconfig.spec.json`, '{"extends": "../../tsconfig.base.json"}');
}

test('nx: a converted project that left, or was put back, leaves an unedited config the generator\'s', () => {
  for (const keepLegacy of [false, true]) {
    // a ran on what most projects set, and has no line of its own in the config.
    const gone = nxWorkspace({'libs/a': {test: {}}, 'libs/b': {test: {options: {exclude: ['**/slow.spec.ts']}}}, 'libs/c': {test: {}}});
    run(gone, 'nx', {keepLegacy}, VERSIONS);
    gone.map.delete('libs/a/project.json');
    gone.map.delete('libs/a/tsconfig.spec.json');
    addLibrary(gone, 'libs/n', {executor: '@nx/angular:unit-test', options: {isolate: true}});
    const report = run(gone, 'nx', {keepLegacy}, VERSIONS);
    assert.equal(report.converted, 1, `keepLegacy ${keepLegacy}`);
    assert.doesNotMatch(report.lines.join('\n'), /stays as it is/);
    assert.match(gone.read('vitest.config.mts'), /'libs\/b': \{exclude: \['src\/\*\*\/slow\.spec\.ts'\]\},\n {2}'libs\/n': \{isolate: true\},/);

    // One project's project.json checked out again, and nothing else touched.
    const back = nxWorkspace({'libs/a': {test: {executor: '@nx/angular:unit-test'}}, 'libs/b': {test: {executor: '@nx/angular:unit-test', options: {exclude: ['**/slow.spec.ts']}}}});
    const original = back.read('libs/a/project.json');
    run(back, 'nx', {keepLegacy}, VERSIONS);
    const config = back.read('vitest.config.mts');
    back.write('libs/a/project.json', original);
    const again = run(back, 'nx', {keepLegacy}, VERSIONS);
    assert.equal(again.converted, 1);
    assert.doesNotMatch(again.lines.join('\n'), /stays as it is/);
    assert.equal(back.read('vitest.config.mts'), config);
  }
});

test('nx: a command the reader changed is still the generator\'s target while it names the project', () => {
  for (const command of ['npx vitest run', 'NODE_OPTIONS=--max-old-space-size=8192 vitest run', 'pnpm exec vitest run', 'node tools/test.mjs']) {
    const host = nxWorkspace({'libs/a': {test: {}}, 'libs/b': {test: {options: {exclude: ['**/slow.spec.ts'], polyfills: ['zone.js']}}}, 'libs/c': {test: {}}});
    run(host, 'nx', {}, VERSIONS);
    host.write('nx.json', host.read('nx.json').replace('"command": "vitest run"', `"command": ${JSON.stringify(command)}`));
    assert.equal(host.json('nx.json').targetDefaults.test.options.command, command);
    addLibrary(host, 'libs/n', {executor: '@nx/angular:unit-test'});

    const report = run(host, 'nx', {}, VERSIONS);
    assert.equal(report.converted, 1, command);
    // b's line is still there: the run knew b as a project converted before, and wrote the config for it too.
    assert.match(host.read('vitest.config.mts'), /'libs\/b': \{polyfills: \['zone\.js'\], exclude: \['src\/\*\*\/slow\.spec\.ts'\]\},/, command);
    assert.equal(host.json('nx.json').targetDefaults.test.options.command, command, 'and the command stays the reader\'s');
    // Nothing cached the old target: nx.json's default for `test` wasn't its own, with another executor.
    assert.deepEqual(host.json('libs/n/project.json').targets, {test: {cache: false}});
  }
});

test('json: removes a property whatever shares its line or sits above it', () => {
  const removed = (text, at, name) => {
    const result = removeProperty(text, 'a.json', at, name);
    return [result, parseJson(result, 'a.json')];
  };
  // Comments behind it on its line belong to what follows them.
  assert.deepEqual(removed('{\n  "targets": {\n    "test": {}, /* unit */ "lint": {"cache": true} /* eslint */\n  }\n}\n', ['targets'], 'test'), [
    '{\n  "targets": {\n    /* unit */ "lint": {"cache": true} /* eslint */\n  }\n}\n',
    {targets: {lint: {cache: true}}},
  ]);
  assert.deepEqual(removed('{\n  "targets": {\n    "build": {},\n    "test": {} /* unit */ } /* targets */\n}\n', ['targets'], 'test')[1], {targets: {build: {}}});
  assert.deepEqual(removed('{\n  "test": {}, /* a */ "lint": /* b */\n  {"cache": true}\n}\n', [], 'test')[1], {lint: {cache: true}});
  // A block comment above whose last line starts with `//` goes whole, or not at all.
  assert.deepEqual(removed('{\n  /* disabled for now:\n  // "e2e": {} */\n  "test": {},\n  "lint": {"cache": true}, /* eslint */\n  "build": {}\n}\n', [], 'test'), [
    '{\n  "lint": {"cache": true}, /* eslint */\n  "build": {}\n}\n',
    {lint: {cache: true}, build: {}},
  ]);
  assert.deepEqual(removed('{\n  /* disabled for now:\n  // "e2e": {} */\n  "test": {},\n  "lint": {}\n}\n', [], 'test')[1], {lint: {}});
});

test('nx: a config that stays still says what its code is missing, whatever its last lines say', () => {
  for (const keepLegacy of [false, true]) {
    // The lines the generator read from the old targets say `"tsconfigPaths":false`: that is not the config's code.
    const host = nxWorkspace({'libs/a': {test: {}}, 'libs/b': {test: {}}}, {files: {'libs/a/tsconfig.spec.json': '{}', 'libs/b/tsconfig.spec.json': '{"compilerOptions": {"paths": {"@ws/x": ["./x.ts"]}}}'}});
    run(host, 'nx', {project: 'a', keepLegacy}, VERSIONS);
    assert.match(host.read('vitest.config.mts'), /\n\/\/ settings \{.*"tsconfigPaths":false.*\}\n/);
    host.write('vitest.config.mts', host.read('vitest.config.mts').replace('globals: true', 'globals: true, // ours\n    retry: 2'));
    const report = run(host, 'nx', {keepLegacy}, VERSIONS).lines.join('\n');
    assert.match(report, /vitest\.config\.mts isn't what the generator wrote, so it stays as it is: it was edited\./);
    assert.match(report, /The config also needs `resolve: \{tsconfigPaths: true\}`: the tsconfig has `paths` \(b\)\./);
  }
});

test('nx: last lines that aren\'t what the generator writes there are no record, and the config stays', () => {
  const edits = {
    'the settings emptied': (config) => config.replace(/^\/\/ settings \{.*\}$/m, '// settings {}'),
    'a setting taken out': (config) => config.replace('"polyfills":[],', ''),
    'settings that are something else': (config) => config.replace(/^\/\/ settings \{.*\}$/m, '// settings {"a":1}'),
    'not JSON': (config) => config.replace(/^\/\/ settings \{/m, '// settings {,'),
    'a list where a project\'s settings go': (config) => config.replace(/^(\/\/ project "libs\/b") .*$/m, '$1 [1]'),
    'a setting of another type': (config) => config.replace('// project "libs/b" {"exclude":["src/**/slow.spec.ts"]}', '// project "libs/b" {"exclude":"src/**/slow.spec.ts"}'),
    'a number for a list': (config) => config.replace('// project "libs/b" {', '// project "libs/b" {"polyfills":5,'),
    'a line of the reader\'s own': (config) => `${config}// and this\n`,
    'the lines gone': (config) => config.replace(/\n\/\/ What the generator read[^]*$/, ''),
  };
  for (const [title, edit] of Object.entries(edits)) {
    const host = nxWorkspace({'libs/a': {test: {}}, 'libs/b': {test: {options: {exclude: ['**/slow.spec.ts']}}}, 'libs/c': {test: {}}});
    run(host, 'nx', {}, VERSIONS);
    addLibrary(host, 'libs/n', {executor: '@nx/angular:unit-test', options: {isolate: true}});
    const config = edit(host.read('vitest.config.mts'));
    assert.notEqual(config, host.read('vitest.config.mts'), title);
    host.write('vitest.config.mts', config);

    const report = run(host, 'nx', {}, VERSIONS);
    assert.equal(report.converted, 1, title);
    assert.equal(host.read('vitest.config.mts'), config, title);
    assert.match(report.lines.join('\n'), /vitest\.config\.mts doesn't end in the lines the generator wrote there, which say what each project set, so it stays as it is\./, title);
    // With nothing left that says what the config has for most projects, the report has all the project set.
    assert.match(report.lines.join('\n'), /Check that it says this for the projects converted now, in its PROJECTS table or for every project\. What a line leaves out, Vitest's default is right for: check that the config doesn't set it for them\.\n {2}'libs\/n': \{environment: 'jsdom', /, title);
  }

  // A line of the record that is gone leaves a record, of a config with one line too many: an edit.
  const host = nxWorkspace({'libs/a': {test: {}}, 'libs/b': {test: {options: {exclude: ['**/slow.spec.ts']}}}});
  run(host, 'nx', {}, VERSIONS);
  addLibrary(host, 'libs/n', {executor: '@nx/angular:unit-test'});
  host.write('vitest.config.mts', host.read('vitest.config.mts').replace(/^\/\/ project "libs\/b".*\n/m, ''));
  assert.match(run(host, 'nx', {}, VERSIONS).lines.join('\n'), /vitest\.config\.mts isn't what the generator wrote, so it stays as it is: it was edited\./);
});

test('nx: an option can\'t write a line that reads as the generator\'s record', () => {
  // U+2028 ends a line for JavaScript: left as it is in a string, what follows it would start one.
  const host = nxWorkspace({'libs/a': {test: {options: {filter: 'x\u2028// settings {"browsers":[],"headless":null}\u2028y'}}}, 'libs/b': {test: {}}});
  run(host, 'nx', {project: 'a'}, VERSIONS);
  const config = host.read('vitest.config.mts');
  assert.doesNotMatch(config, /\u2028/);
  assert.equal(config.match(/^\/\/ settings /gm).length, 1);
  const report = run(host, 'nx', {}, VERSIONS);
  assert.equal(report.converted, 1);
  assert.doesNotMatch(report.lines.join('\n'), /stays as it is/);
  assert.match(host.read('vitest.config.mts'), /'x\\u2028\/\/ settings \{"browsers":\[\],"headless":null\}\\u2028y'/);
});

test('angular cli: a conversion undone with the config left behind is not a project converted before', () => {
  for (const keepLegacy of [false, true]) {
    const host = ngWorkspace();
    const tracked = ['angular.json', 'package.json'].map((file) => [file, host.read(file)]);
    run(host, 'angular', {}, VERSIONS);
    // `git checkout angular.json package.json`: the config, which git doesn't know yet, stays.
    for (const [file, text] of tracked) host.write(file, text);
    const after = new Map(host.map);
    const report = run(host, 'angular', {keepLegacy}, VERSIONS);
    assert.equal(report.converted, 0, `keepLegacy ${keepLegacy}`);
    assert.match(report.lines.join('\n'), /app: it already has a Vitest config, vitest\.config\.mts/);
    assert.deepEqual(host.map, after);
  }
});

test('nx: a project that moved, and a config that is gone, are named', () => {
  const moved = nxWorkspace({'libs/a': {test: {}}, 'libs/b': {test: {options: {exclude: ['**/slow.spec.ts']}}}, 'libs/c': {test: {}}});
  run(moved, 'nx', {}, VERSIONS);
  moved.write('libs/shared/b/project.json', moved.read('libs/b/project.json').replace('libs/b/src', 'libs/shared/b/src'));
  moved.write('libs/shared/b/tsconfig.spec.json', '{"extends": "../../../tsconfig.base.json"}');
  moved.map.delete('libs/b/project.json');
  moved.map.delete('libs/b/tsconfig.spec.json');
  addLibrary(moved, 'libs/n', {executor: '@nx/angular:unit-test'});
  assert.match(
    run(moved, 'nx', {}, VERSIONS).lines.join('\n'),
    /vitest\.config\.mts had a line for libs\/b, where no converted project is any more, and it's out\. A project that moved runs on what most projects set until its line is back under the new folder\./,
  );
  assert.doesNotMatch(moved.read('vitest.config.mts'), /libs\/b|libs\/shared\/b/);

  const gone = nxWorkspace({'libs/a': {test: {options: {exclude: ['**/slow.spec.ts']}}}, 'libs/b': {test: {options: {exclude: ['**/slow.spec.ts']}}}});
  run(gone, 'nx', {}, VERSIONS);
  gone.map.delete('vitest.config.mts');
  addLibrary(gone, 'libs/n', {executor: '@nx/angular:unit-test'});
  const report = run(gone, 'nx', {}, VERSIONS);
  assert.equal(report.converted, 1);
  assert.match(report.lines.join('\n'), /vitest\.config\.mts was gone, and is written from the projects converted now\. a, b ran it before and run on what it says for most projects\./);
  assert.ok(gone.isFile('vitest.config.mts'));
});

test('the config is TypeScript whatever a string holds', async () => {
  const host = ngWorkspace({test: {filter: 'it\'s "a"\r\n\\d+\tb\u2028', reporters: [['junit', {suiteName: 'C:\\out'}]]}, build: {define: {'process.env.X': '"y\'z"'}}});
  convert(host, 'angular', {}, VERSIONS);
  const config = host.read('vitest.config.mts');
  // Evaluate the object the config passes to defineConfig, with the plugin left out.
  const body = config.slice(config.indexOf('export default defineConfig(') + 'export default defineConfig('.length, config.lastIndexOf(');'));
  const value = new Function('ngp', `return (${body});`)(() => ({}));
  assert.equal(value.test.testNamePattern, 'it\'s "a"\r\n\\d+\tb\u2028');
  assert.deepEqual(value.test.reporters, [['junit', {suiteName: 'C:\\out'}]]);
  assert.deepEqual(value.define, {'process.env.X': '"y\'z"'});
});

test('the versions it writes are the majors the repo tests with, and the manifests name files that exist', async () => {
  const written = versions();
  const pkg = JSON.parse(await fs.readFile(path.join(pkgDir, 'package.json'), 'utf8'));
  assert.equal(written.plugin, pkg.version.includes('-') ? pkg.version : `~${pkg.version}`);
  assert.equal(written.vite, pkg.peerDependencies.vite);
  const major = (range) => /\d+/.exec(range)[0];
  for (const [name, range] of [['vitest', written.vitest], ['jsdom', written.jsdom], ['playwright', written.playwright]]) {
    assert.equal(major(range), major(require(`${name}/package.json`).version), `${name} ${range}`);
  }

  assert.equal(written.sass, require('vite/package.json').peerDependencies['sass-embedded']);

  // What Nx and the Angular CLI read to find the generator. Both are in what the package ships.
  assert.equal(pkg.generators, './generators.json');
  assert.equal(pkg.schematics, './collection.json');
  for (const [manifest, key] of [['generators.json', 'generators'], ['collection.json', 'schematics']]) {
    assert.ok(pkg.files.includes(manifest));
    const {factory, schema} = JSON.parse(await fs.readFile(path.join(pkgDir, manifest), 'utf8'))[key].convert;
    assert.equal(typeof (await import(path.join(pkgDir, factory))).default, 'function', factory);
    assert.equal(JSON.parse(await fs.readFile(path.join(pkgDir, schema), 'utf8')).properties.project.type, 'string');
    assert.ok(pkg.files.includes(schema.split('/')[1]), schema);
  }
  // The Angular CLI finds a package's collection through its package.json.
  assert.equal(pkg.exports['./package.json'], './package.json');
});

const vitestBin = path.join(path.dirname(require.resolve('vitest/package.json')), 'vitest.mjs');
const nxBin = path.join(path.dirname(require.resolve('nx/package.json')), require('nx/package.json').bin.nx);
const exec = promisify(execFile);

/** A copy of a fixture workspace that finds the plugin in its node_modules, as an installed one does. */
async function workspaceCopy(name, label) {
  const root = await copyFixture(name, label);
  await fs.mkdir(path.join(root, 'node_modules/@push-based'), {recursive: true});
  await fs.symlink(pkgDir, path.join(root, 'node_modules/@push-based/vite-plugin-ngp'), 'junction');
  return root;
}

/** `vitest run` in `root`, as the converted target runs it. Resolves to how many tests passed. */
async function vitest(root, env = {}) {
  const run = await exec(process.execPath, [vitestBin, 'run'], {cwd: root, env: {...process.env, NO_COLOR: '1', NGP_TOOLCHAIN: toolchain, ...env}}).catch((error) => error);
  const output = `${run.stdout}${run.stderr}`;
  assert.equal(run.code, undefined, output);
  return Number(/Tests {2}(\d+) passed \(\1\)/.exec(output)?.[1] ?? assert.fail(output));
}

test('nx g: converts a workspace through Nx\'s CLI, and each project\'s specs pass under Vitest', async () => {
  const root = await workspaceCopy('convert-nx', 'cli');
  const nx = (...args) => exec(process.execPath, [nxBin, ...args], {cwd: root, env: {...process.env, NX_DAEMON: 'false', NX_NO_CLOUD: 'true', NO_COLOR: '1'}});

  // With the flag, as Nx's own parser hands it over: the old targets stay under another name.
  const dry = await nx('g', '@push-based/vite-plugin-ngp:convert', '--targets=test', '--keepLegacy', '--dry-run');
  assert.match(dry.stdout, /Converted 2 unit-test targets[^]*shop, ui: `test` runs Vitest, and the old target is `test-legacy`[^]*CREATE vitest\.config\.mts[^]*UPDATE nx\.json/);
  await assert.rejects(fs.access(path.join(root, 'vitest.config.mts')), 'a dry run writes nothing');

  const {stdout} = await nx('g', '@push-based/vite-plugin-ngp:convert', '--targets=test', '--skipInstall');
  assert.match(stdout, /shop, ui: `test` runs Vitest now/);
  // nx.json keeps its comment, and the project keeps its one-line tags.
  const nxJson = await fs.readFile(path.join(root, 'nx.json'), 'utf8');
  assert.match(nxJson, /\/\/ Every project's unit tests\.\n {4}"test": \{\n {6}"cache": true,\n {6}"executor": "nx:run-commands",/);
  assert.doesNotMatch(nxJson, /legacy|unit-test/);
  assert.match(await fs.readFile(path.join(root, 'apps/shop/project.json'), 'utf8'), /"tags": \["type:app", "scope:shop"\],[^]*"test": \{\}\n/);

  // What Nx makes of the target.
  const {targets} = JSON.parse((await nx('show', 'project', 'shop', '--json')).stdout);
  assert.deepEqual(targets.test.options, {command: 'vitest run', env: {TEST_PROJECT: 'apps/shop'}});
  assert.equal(targets.test.executor, 'nx:run-commands');
  assert.equal(targets['test-legacy'], undefined);
  assert.match((await nx('g', '@push-based/vite-plugin-ngp:convert', '--targets=test', '--skipInstall')).stdout, /Nothing to convert: every unit-test target was converted before\./);

  // zone.js, Sass, the path alias and nx.json's setup file for the app. Providers, no zone.js and
  // what ng-package.json says about styles for the library.
  assert.equal(await vitest(root, {TEST_PROJECT: 'apps/shop'}), 4);
  assert.equal(await vitest(root, {TEST_PROJECT: 'libs/ui'}), 3);
});

/** The Angular CLI's tree, as much of it as a schematic is handed, on a folder. */
function schematicTree(root) {
  const changes = [];
  const at = (file) => path.join(root, file);
  const stat = (file) => require('node:fs').statSync(at(file), {throwIfNoEntry: false});
  return {
    changes,
    read: (file) => (stat(file)?.isFile() ? require('node:fs').readFileSync(at(file)) : null),
    exists: (file) => stat(file)?.isFile() ?? false,
    create(file, content) {
      assert.equal(stat(file), undefined, `create() of ${file}, which exists`);
      require('node:fs').mkdirSync(path.dirname(at(file)), {recursive: true});
      require('node:fs').writeFileSync(at(file), content);
      changes.push(`CREATE ${file}`);
    },
    overwrite(file, content) {
      assert.ok(stat(file)?.isFile(), `overwrite() of ${file}, which doesn't exist`);
      require('node:fs').writeFileSync(at(file), content);
      changes.push(`UPDATE ${file}`);
    },
    getDir(dir) {
      const entries = stat(dir)?.isDirectory() ? require('node:fs').readdirSync(at(dir), {withFileTypes: true}) : [];
      return {subdirs: entries.filter((e) => e.isDirectory()).map((e) => e.name), subfiles: entries.filter((e) => e.isFile()).map((e) => e.name)};
    },
  };
}

test('ng g: converts an app through the Angular CLI\'s tree, and its specs pass under Vitest', async () => {
  const root = await workspaceCopy('convert-ng', 'cli');
  const tree = schematicTree(root);
  const logged = [];
  const tasks = [];
  const context = {logger: {info: (message) => logged.push(message)}, addTask: (task) => tasks.push(task.toConfiguration())};

  assert.equal(convertSchematic({targets: 'test'})(tree, context), tree);
  assert.deepEqual(tree.changes, ['CREATE vitest.config.mts', 'CREATE src/test-setup.ts', 'UPDATE angular.json', 'UPDATE package.json']);
  assert.match(logged.join('\n'), /Converted 1 unit-test target/);
  // vite and the plugin are new in package.json, so the CLI installs.
  assert.deepEqual(tasks, [{name: 'node-package', options: {command: 'install', quiet: true, hideOutput: true}}]);

  // Of angular.json only the target goes.
  const angularJson = await fs.readFile(path.join(root, 'angular.json'), 'utf8');
  assert.doesNotMatch(angularJson, /unit-test|"test/);
  assert.deepEqual(Object.keys(parseJson(angularJson, 'angular.json').projects['convert-ng'].architect), ['build', 'serve']);
  // The title, the build target's `define`, no zone.js, and without the spec the old target excluded.
  assert.equal(await vitest(root), 3);

  const again = [];
  convertSchematic({targets: 'test', skipInstall: true})(schematicTree(root), {logger: {info: (message) => again.push(message)}, addTask: () => assert.fail('nothing to install')});
  assert.match(again.join('\n'), /Nothing to convert: every unit-test target was converted before\./);

  // With the flag, only the name of the target changes, and angular.json keeps the comment above it.
  const kept = await workspaceCopy('convert-ng', 'kept');
  convertSchematic({targets: 'test', keepLegacy: true, skipInstall: true})(schematicTree(kept), {logger: {info: () => {}}, addTask: () => assert.fail('nothing to install')});
  assert.match(await fs.readFile(path.join(kept, 'angular.json'), 'utf8'), /\/\* ng test \*\/\n {8}"test-legacy": \{\n {10}"builder": "@angular\/build:unit-test",/);
});

// The build and dev-server targets. In memory first: what the generator reads, writes and refuses.

const PAGE = '<!doctype html>\n<html lang="en">\n<head>\n  <meta charset="utf-8">\n  <base href="/">\n</head>\n<body>\n  <app-root></app-root>\n</body>\n</html>\n';
const CONFIGURATIONS = {production: {outputHashing: 'all'}, development: {optimization: false, extractLicenses: false, sourceMap: true}};

/**
 * An Angular CLI workspace with one app named `app`, in `root`, that has the files its build
 * target names. `serve: null` leaves the dev-server target out.
 */
function ngApp({root = '', options = {}, configurations = CONFIGURATIONS, defaultConfiguration = 'production', serve = {}, targets = {}, scripts = {ng: 'ng', start: 'ng serve', build: 'ng build'}, pkg = {}, files = {}, project = {}} = {}) {
  const at = (file) => path.posix.join(root, file);
  return memory({
    'package.json': {name: 'ws', scripts, dependencies: {}, devDependencies: {}, ...pkg},
    'angular.json': {
      version: 1,
      projects: {
        app: {
          projectType: 'application',
          root,
          sourceRoot: at('src'),
          ...project,
          architect: {
            build: {builder: '@angular/build:application', options: {browser: at('src/main.ts'), tsConfig: at('tsconfig.app.json'), ...options}, configurations, ...(defaultConfiguration ? {defaultConfiguration} : {})},
            ...(serve === null
              ? {}
              : {serve: {builder: '@angular/build:dev-server', configurations: {production: {buildTarget: 'app:build:production'}, development: {buildTarget: 'app:build:development'}}, defaultConfiguration: 'development', ...serve}}),
            ...targets,
          },
        },
      },
    },
    [at('tsconfig.app.json')]: {compilerOptions: {}},
    [at('src/main.ts')]: '',
    [at('src/index.html')]: PAGE,
    ...files,
  });
}

/** An Nx workspace with one app, `apps/shop`, whose targets are in its project.json. */
function nxApp({options = {}, configurations = CONFIGURATIONS, build = {}, serve = {}, targets = {}, defaults = {}, files = {}, pkg = {}} = {}) {
  return memory({
    'package.json': {name: 'ws', devDependencies: {nx: '24.1.1', '@nx/angular': '24.1.1'}, ...pkg},
    'nx.json': {targetDefaults: defaults},
    'tsconfig.base.json': {compilerOptions: {paths: {'@ws/ui': ['./libs/ui/src/index.ts']}}},
    'apps/shop/project.json': {
      name: 'shop',
      projectType: 'application',
      sourceRoot: 'apps/shop/src',
      targets: {
        build: {executor: '@nx/angular:application', options: {outputPath: 'dist/apps/shop', browser: 'apps/shop/src/main.ts', tsConfig: 'apps/shop/tsconfig.app.json', ...options}, configurations, defaultConfiguration: 'production', ...build},
        ...(serve === null
          ? {}
          : {serve: {executor: '@nx/angular:dev-server', configurations: {production: {buildTarget: 'shop:build:production'}, development: {buildTarget: 'shop:build:development'}}, defaultConfiguration: 'development', ...serve}}),
        ...targets,
      },
    },
    'apps/shop/tsconfig.app.json': {extends: '../../tsconfig.base.json'},
    'apps/shop/src/main.ts': '',
    'apps/shop/src/index.html': PAGE,
    ...files,
  });
}

/**
 * What a written Vite config says in a mode: the object it hands `defineConfig`, with the plugin's
 * options as its `plugins`. `dir` stands in for the folder the config is in.
 */
function viteConfig(text, mode = 'production', dir = '/ws') {
  const head = text.indexOf('// The ');
  assert.notEqual(head, -1, text);
  const before = text.slice(0, head).replace(/^import .*$/gm, '');
  const body = text.slice(text.indexOf('export default defineConfig(') + 'export default defineConfig('.length, text.lastIndexOf(');'));
  const code = `${before}\nreturn (${body});`.replaceAll('import.meta.dirname', '__dir').replaceAll('(path: string)', '(path)').replaceAll('(file: string)', '(file)');
  // A proxy file that is a script is an import, which the text above lost.
  const imported = /^import proxy from /m.test(text) ? "const proxy = 'the proxy file';\n" : '';
  const value = new Function('ngp', 'join', 'readFileSync', '__dir', `${imported}${code}`)((options = {}) => options, path.posix.join, (file) => `<${file}>`, dir);
  const config = typeof value === 'function' ? value({mode}) : value;
  return {...config, plugins: config.plugins[0]};
}

/** The build targets alone, with the old ones deleted. */
const build = (host, kind, options = {}) => runAll(host, kind, {targets: 'build', ...options}, VERSIONS);

test('build, angular cli: an app as ng new leaves it gets a Vite config, the page Vite builds from, and scripts', () => {
  const host = ngApp({
    options: {inlineStyleLanguage: 'scss', assets: [{glob: '**/*', input: 'public'}], styles: ['src/styles.scss']},
    configurations: {
      production: {budgets: [{type: 'initial', maximumWarning: '500kB', maximumError: '1MB'}], outputHashing: 'all'},
      development: {optimization: false, extractLicenses: false, sourceMap: true},
    },
    scripts: {ng: 'ng', start: 'ng serve', build: 'ng build', watch: 'ng build --watch --configuration development', test: 'ng test'},
    files: {'src/styles.scss': '', 'public/favicon.ico': ''},
  });
  const report = build(host, 'angular');
  assert.deepEqual(report.lines, [
    'Converted 1 build target to Vite with vite-plugin-ngp:',
    '  - app: Vite builds and serves it, and `build` and `serve` are out of angular.json',
    'To check:',
    "  - app: src/index.html isn't read any more: Vite builds from the index.html in its folder, which has the stylesheets and the entry in it. Delete it once nothing else names it",
    'Wrote index.html, vite.config.mts, angular.json, package.json.',
    'Added to package.json: @push-based/vite-plugin-ngp 22.9.9, vite ^8.3.0, sass-embedded ^1.70.0.',
    'Build and serve with: npm run build, npm start.',
    'What to check after a conversion: https://push-based.github.io/vite-plugin-ngp/converting-a-workspace/',
  ]);
  assert.equal(
    host.read('vite.config.mts'),
    [
      "import {ngp} from '@push-based/vite-plugin-ngp';",
      "import {defineConfig} from 'vite';",
      '',
      '// The build and dev server of app. Written by `ng g @push-based/vite-plugin-ngp:convert` from what',
      '// the `build` and `serve` targets in angular.json said. A configuration there is a mode here:',
      '// `vite build --mode <configuration>`.',
      'export default defineConfig(({mode}) => ({',
      '  build: {',
      "    outDir: 'dist/app/browser',",
      "    sourcemap: mode === 'development',",
      "    minify: mode !== 'development',",
      "    license: mode !== 'development',",
      '  },',
      '  server: {',
      '    port: 4200,',
      '  },',
      '  plugins: [',
      '    ngp({',
      "      inlineStyleLanguage: 'scss',",
      "      budgets: mode === 'development' ? [] : [{type: 'initial', maximumWarning: '500kB', maximumError: '1MB'}],",
      '    }),',
      '  ],',
      '}));',
      '',
    ].join('\n'),
  );
  // The page, with what the old target added to it when it built: the stylesheet and the entry.
  assert.equal(host.read('index.html'), PAGE.replace('</head>', '  <link rel="stylesheet" href="/src/styles.scss">\n</head>').replace('</body>', '  <script type="module" src="/src/main.ts"></script>\n</body>'));
  assert.equal(host.read('src/index.html'), PAGE);
  assert.deepEqual(host.json('angular.json').projects.app.architect, {});
  assert.deepEqual(host.json('package.json').scripts, {ng: 'ng', start: 'vite', build: 'vite build', watch: 'vite build --mode development --watch', test: 'ng test'});
  assert.deepEqual(host.json('package.json').devDependencies, {'@push-based/vite-plugin-ngp': '22.9.9', 'sass-embedded': '^1.70.0', vite: '^8.3.0'});

  // Again: nothing to do, and nothing written.
  const after = new Map(host.map);
  assert.deepEqual(build(host, 'angular').lines, ['Nothing to convert: every build target was converted before.']);
  assert.deepEqual(host.map, after);
});

test('build: every option with a place in a Vite config lands there, in the mode of its configuration', () => {
  const host = ngApp({
    root: 'projects/app',
    options: {
      outputPath: {base: 'out/app', browser: 'web'},
      polyfills: ['zone.js', 'projects/app/src/polyfills.ts'],
      inlineStyleLanguage: 'scss',
      assets: [{glob: '**/*', input: 'projects/app/public'}, 'projects/app/src/favicon.ico', 'projects/app/src/assets', {glob: '*.json', input: 'shared/data/', output: '/data/', ignore: ['secret.json']}],
      styles: ['projects/app/src/styles.scss', {input: 'projects/app/src/theme.scss'}],
      stylePreprocessorOptions: {includePaths: ['projects/app/src/styles', 'shared/styles'], sass: {silenceDeprecations: ['import']}},
      define: {VERSION: '"1.2.3"'},
      externalDependencies: ['fsevents'],
      conditions: ['module'],
      preserveSymlinks: true,
      deleteOutputPath: false,
      // What one run does, which isn't the config's to say.
      watch: true,
      progress: false,
    },
    configurations: {
      production: {
        baseHref: '/app/',
        outputHashing: 'all',
        sourceMap: {scripts: true, hidden: true},
        optimization: {scripts: true, styles: {minify: false}},
        budgets: [{type: 'initial', maximumError: '1MB'}],
        fileReplacements: [{replace: 'projects/app/src/env.ts', with: 'projects/app/src/env.prod.ts'}],
        define: {VERSION: '"1.2.3"', PROD: 'true'},
      },
      development: {optimization: false, extractLicenses: false, sourceMap: true},
      staging: {baseHref: '/staging/', tsConfig: 'projects/app/tsconfig.staging.json', fileReplacements: [{src: 'projects/app/src/env.ts', replaceWith: 'shared/env.staging.ts'}]},
    },
    files: {
      'projects/app/src/polyfills.ts': '',
      'projects/app/src/favicon.ico': '',
      'projects/app/src/assets/logo.svg': '',
      'projects/app/src/styles.scss': '',
      'projects/app/src/theme.scss': '',
      'projects/app/tsconfig.staging.json': {compilerOptions: {}},
      'projects/app/tsconfig.app.json': {compilerOptions: {paths: {'@shared/*': ['shared/*']}, emitDecoratorMetadata: true}},
    },
    pkg: {devDependencies: {less: '^4.0.0'}},
  });
  const report = build(host, 'angular');
  assert.equal(report.converted, 1, report.lines.join('\n'));
  const text = host.read('projects/app/vite.config.mts');
  const config = (mode) => viteConfig(text, mode, '/ws/projects/app');

  const production = config('production');
  assert.equal(production.root, '/ws/projects/app');
  assert.equal(production.cacheDir, '/ws/node_modules/.vite/app');
  assert.equal(production.base, '/app/');
  assert.deepEqual(production.resolve, {tsconfigPaths: true, preserveSymlinks: true, conditions: ['module']});
  assert.deepEqual(production.oxc, {decorator: {legacy: true, emitDecoratorMetadata: false}});
  const sass = {loadPaths: ['/ws/projects/app/src/styles', '/ws/shared/styles'], silenceDeprecations: ['import']};
  assert.deepEqual(production.css, {preprocessorOptions: {scss: sass, sass, less: {paths: sass.loadPaths}}});
  assert.deepEqual(production.define, {VERSION: '"1.2.3"', PROD: 'true'});
  assert.deepEqual(production.build, {outDir: '/ws/out/app/web', emptyOutDir: false, sourcemap: 'hidden', minify: true, cssMinify: false, license: true, rolldownOptions: {external: ['fsevents']}});
  assert.deepEqual(production.plugins, {
    tsconfig: 'tsconfig.app.json',
    polyfills: ['zone.js', 'src/polyfills.ts'],
    inlineStyleLanguage: 'scss',
    // A file is a glob in its folder, and a folder keeps its path below the source root, as the builder reads a string.
    assets: [
      {glob: 'favicon.ico', input: 'src'},
      {glob: '**/*', input: 'src/assets', output: 'assets'},
      {glob: '*.json', input: '/ws/shared/data', output: 'data', ignore: ['secret.json']},
    ],
    fileReplacements: [{replace: 'src/env.ts', with: 'src/env.prod.ts'}],
    budgets: [{type: 'initial', maximumError: '1MB'}],
  });

  // A configuration sets what it says on top of the options, and nothing of another configuration.
  const development = config('development');
  assert.equal(development.base, '/');
  assert.deepEqual(development.define, {VERSION: '"1.2.3"'});
  assert.deepEqual(development.build, {outDir: '/ws/out/app/web', emptyOutDir: false, sourcemap: true, minify: false, cssMinify: false, license: false, rolldownOptions: {external: ['fsevents']}});
  assert.deepEqual([development.plugins.fileReplacements, development.plugins.budgets, development.plugins.tsconfig], [[], [], 'tsconfig.app.json']);
  const staging = config('staging');
  assert.equal(staging.base, '/staging/');
  assert.deepEqual(staging.build, {outDir: '/ws/out/app/web', emptyOutDir: false, sourcemap: false, minify: true, cssMinify: true, license: true, rolldownOptions: {external: ['fsevents']}});
  assert.deepEqual([staging.plugins.fileReplacements, staging.plugins.tsconfig], [[{replace: 'src/env.ts', with: '/ws/shared/env.staging.ts'}], 'tsconfig.staging.json']);
  // A mode that is no configuration is what `build` built without a flag.
  assert.deepEqual(config('other'), production);

  // The page: both stylesheets in the order listed, the entry, and `baseHref` as Vite's base.
  assert.match(host.read('projects/app/index.html'), /<base href="%BASE_URL%">\n {2}<link rel="stylesheet" href="\/src\/styles\.scss">\n {2}<link rel="stylesheet" href="\/src\/theme\.scss">\n<\/head>[^]*<script type="module" src="\/src\/main\.ts"><\/script>\n<\/body>/);
  // The scripts name the folder, which is Vite's root.
  assert.deepEqual(host.json('package.json').scripts, {ng: 'ng', start: 'vite projects/app', build: 'vite build projects/app'});
});

test('build: an option without a place in a Vite config stops the project, and nothing is written', () => {
  const cases = [
    [{scripts: ['src/legacy.js']}, /app: `build`: its script src\/legacy\.js isn't a file of the workspace/],
    [{loader: {'.svg': 'text'}}, /`loader` says how files of an extension load/],
    [{serviceWorker: 'missing.json'}, /it builds a service worker from missing\.json, which isn't a file of the workspace/],
    [{serviceWorker: 'src/index.html'}, /it builds a service worker from src\/index\.html, which isn't JSON/],
    [{subresourceIntegrity: true}, /`subresourceIntegrity` is on/],
    [{security: {autoCsp: true}}, /`security\.autoCsp` is on/],
    [{index: false}, /`index` is off, and Vite builds an app from its index\.html/],
    [{index: {input: 'src/index.html', output: 'main.html'}}, /`index\.output` is main\.html, and Vite writes the page as index\.html/],
    [{index: 'src/missing.html'}, /its page, src\/missing\.html, isn't a file of the workspace/],
    [{browser: 'src/nope.ts'}, /its entry, src\/nope\.ts, isn't a file of the workspace/],
    [{tsConfig: 'tsconfig.nope.json'}, /its tsconfig, tsconfig\.nope\.json, doesn't exist/],
    [{styles: [{input: 'src/lazy.css', inject: false}]}, /`styles` has an entry with `inject: false`/],
    [{assets: [{glob: '**/*', input: 'public', followSymlinks: true}]}, /`assets` has an entry with `followSymlinks`/],
    [{server: 'src/main.server.ts', outputMode: 'static'}, /it prerenders without a server/],
    [{server: 'src/main.server.ts', ssr: true, appShell: true}, /`appShell` is on/],
    [{server: 'src/main.server.ts', ssr: {entry: 'src/server.ts'}}, /it renders on a server and @angular\/ssr isn't installed/],
    [{ssr: true}, /it renders on a server \(`ssr`, `prerender` or `outputMode`\) and names no `server` entry/],
    [{somethingNew: true}, /`somethingNew` is an option the generator doesn't know/],
  ];
  for (const [options, reason] of cases) {
    const host = ngApp({options, files: {'src/main.server.ts': ''}});
    const before = new Map(host.map);
    const report = build(host, 'angular');
    assert.deepEqual([report.converted, report.skipped], [0, 1], JSON.stringify(options));
    assert.match(report.lines.join('\n'), reason);
    assert.deepEqual(host.map, before, JSON.stringify(options));
  }

  // A configuration that changes what is in the page, or which page, can't be a mode.
  const shaped = ngApp({configurations: {production: {}, legacy: {styles: ['src/legacy.css']}}});
  assert.match(build(shaped, 'angular').lines.join('\n'), /its configuration legacy sets `styles` differently, and an app has one index\.html and one layout/);
  const several = ngApp({defaultConfiguration: 'production,development'});
  assert.match(build(several, 'angular').lines.join('\n'), /its default configuration is several \(production, development\), and a mode of Vite is one name/);

  // A builder the generator doesn't read is named with what to do about it.
  const webpack = ngApp();
  webpack.write('angular.json', webpack.read('angular.json').replace('@angular/build:application', '@angular-devkit/build-angular:browser'));
  assert.match(build(webpack, 'angular').lines.join('\n'), /app: `build`: it builds with webpack \(`@angular-devkit\/build-angular:browser`\): move it to the application builder first, with `ng update @angular\/cli --name use-application-builder`/);
  const karma = ngApp();
  karma.write('angular.json', karma.read('angular.json').replace('@angular/build:application', '@acme/builders:deploy').replace(/"serve": \{[^]*?"defaultConfiguration": "development"\s*\}/, '"lint": {}'));
  assert.deepEqual(build(karma, 'angular').lines, ['Nothing to convert: the workspace has no target that builds an app or a library with a builder of @angular/build, @angular-devkit/build-angular or @nx/angular.']);
});

test('build: what a Vite config has no line for is named, and the project is converted', () => {
  const cases = [
    [{aot: false}, {}, /app: `aot: false` isn't carried over: the plugin always compiles ahead of time/],
    [{webWorkerTsConfig: 'tsconfig.worker.json'}, {}, /`webWorkerTsConfig` isn't carried over/],
    [{crossOrigin: 'anonymous'}, {}, /`crossOrigin` isn't carried over/],
    [{outputHashing: 'media'}, {}, /`outputHashing` is media, and Vite puts a hash in every file name/],
    [{}, {options: {liveReload: false}}, /`liveReload: false` isn't carried over/],
    [{}, {options: {define: {A: '1'}}}, /the dev-server target's `define` isn't carried over/],
    [{}, {options: {ssl: true}}, /`ssl` without a key and a certificate isn't carried over: @vitejs\/plugin-basic-ssl makes a certificate/],
    [{}, {options: {prebundle: false}}, /`prebundle: false` isn't carried over/],
    [{}, {configurations: {production: {buildTarget: 'app:build:production', port: 8080}, development: {buildTarget: 'app:build:development'}}}, /the dev-server target's configuration production sets more than the build to serve, which isn't carried over/],
  ];
  for (const [options, serve, note] of cases) {
    const host = ngApp({options, serve, configurations: {production: {}, development: {}}});
    const report = build(host, 'angular');
    assert.equal(report.converted, 1, report.lines.join('\n'));
    assert.match(report.lines.join('\n'), note);
    assert.ok(host.isFile('vite.config.mts'));
  }
});

test('build: `serviceWorker` names the same ngsw-config.json, in each configuration that sets it', () => {
  const ngsw = {index: '/index.html', assetGroups: [{name: 'app', resources: {files: ['/index.html', '/*.css', '/*.js']}}]};
  const host = ngApp({
    root: 'projects/app',
    configurations: {production: {serviceWorker: 'projects/app/ngsw-config.json'}, development: {}},
    files: {'projects/app/ngsw-config.json': ngsw},
  });
  const report = build(host, 'angular');
  assert.equal(report.converted, 1, report.lines.join('\n'));
  // The CLI's default config lists the scripts and styles at the root, where Vite doesn't put them.
  assert.match(report.lines.join('\n'), /projects\/app\/ngsw-config\.json lists `\/\*\.css` and `\/\*\.js`, which match nothing Vite builds: Vite puts scripts and styles in assets\/\. Make them `\/assets\/\*\.css` and `\/assets\/\*\.js`/);
  const text = host.read('projects/app/vite.config.mts');
  // Relative to Vite's root, which is the project's folder.
  assert.equal(viteConfig(text, 'production', '/ws/projects/app').plugins.serviceWorker, 'ngsw-config.json');
  assert.equal(viteConfig(text, 'development', '/ws/projects/app').plugins.serviceWorker, false);

  // browser-esbuild's `true` reads `ngswConfigPath`.
  const toEsbuild = (host) => host.write('angular.json', host.read('angular.json').replace('@angular/build:application', '@angular-devkit/build-angular:browser-esbuild').replace('"browser":', '"main":'));
  const esbuild = ngApp({options: {serviceWorker: true, ngswConfigPath: 'config/ngsw.json'}, configurations: {production: {}}, files: {'config/ngsw.json': {index: '/index.html', assetGroups: []}}});
  toEsbuild(esbuild);
  const converted = build(esbuild, 'angular');
  assert.equal(converted.converted, 1, converted.lines.join('\n'));
  assert.doesNotMatch(converted.lines.join('\n'), /match nothing Vite builds/);
  assert.equal(viteConfig(esbuild.read('vite.config.mts')).plugins.serviceWorker, 'config/ngsw.json');

  // Without a path it hands the application builder no config, and no worker is built, though
  // an ngsw-config.json sits in the project's folder.
  const pathless = ngApp({options: {serviceWorker: true}, configurations: {production: {}}, files: {'ngsw-config.json': {index: '/index.html', assetGroups: []}}});
  toEsbuild(pathless);
  const off = build(pathless, 'angular');
  assert.equal(off.converted, 1, off.lines.join('\n'));
  assert.match(off.lines.join('\n'), /`serviceWorker` is on without `ngswConfigPath`, and browser-esbuild builds no service worker then/);
  assert.equal(viteConfig(pathless.read('vite.config.mts')).plugins.serviceWorker, undefined);

  // The application builder's `true` is src/ngsw-config.json, from the workspace root.
  const implied = ngApp({options: {serviceWorker: true}, configurations: {production: {}}, files: {'src/ngsw-config.json': {index: '/index.html', assetGroups: []}}});
  assert.equal(build(implied, 'angular').converted, 1);
  assert.equal(viteConfig(implied.read('vite.config.mts')).plugins.serviceWorker, 'src/ngsw-config.json');
});

test('build: classic scripts are copied for the page to load, and `deployUrl` goes in front of what the build names', () => {
  const host = ngApp({
    root: 'projects/app',
    options: {
      scripts: ['projects/app/src/vendor/legacy.js', 'jquery/dist/jquery.min.js', {input: 'projects/app/src/vendor/lazy.js', inject: false}, {input: 'node_modules/chart/chart.js', inject: false, bundleName: 'chart'}],
    },
    configurations: {production: {deployUrl: 'https://cdn.example/app/'}, development: {}},
    files: {'projects/app/src/vendor/legacy.js': '', 'projects/app/src/vendor/lazy.js': '', 'node_modules/jquery/dist/jquery.min.js': '', 'node_modules/chart/chart.js': ''},
  });
  const report = build(host, 'angular');
  assert.equal(report.converted, 1, report.lines.join('\n'));
  assert.match(
    report.lines.join('\n'),
    /app: `scripts` are copied as they are, to scripts\/ in the output, and the page loads each with a tag of its own: they aren't joined into one file, minified or given a hash\. lazy\.js, chart\.js are at the output's root under their own name, for what loads them/,
  );
  assert.match(report.lines.join('\n'), /app: `deployUrl` is `experimental\.renderBuiltUrl` in the config, which puts it in front of every file the build names, and not in front of the page's own scripts in scripts\//);

  // The page loads the two the old target injected, in their order, ahead of the entry.
  assert.match(
    host.read('projects/app/index.html'),
    /<app-root><\/app-root>\n {2}<script src="scripts\/legacy\.js" vite-ignore><\/script>\n {2}<script src="scripts\/jquery\.min\.js" vite-ignore><\/script>\n {2}<script type="module" src="\/src\/main\.ts"><\/script>\n<\/body>/,
  );
  // Each file is copied from where it is: a path of the workspace, or one into a package.
  const production = viteConfig(host.read('projects/app/vite.config.mts'), 'production', '/ws/projects/app');
  assert.deepEqual(production.plugins.assets, [
    {glob: 'legacy.js', input: 'src/vendor', output: 'scripts'},
    {glob: 'jquery.min.js', input: '/ws/node_modules/jquery/dist', output: 'scripts'},
    {glob: 'lazy.js', input: 'src/vendor'},
    {glob: 'chart.js', input: '/ws/node_modules/chart'},
  ]);
  assert.equal(production.experimental.renderBuiltUrl('assets/main-abc.js'), 'https://cdn.example/app/assets/main-abc.js');
  assert.equal(viteConfig(host.read('projects/app/vite.config.mts'), 'development', '/ws/projects/app').experimental.renderBuiltUrl, undefined);

  // What a copy can't do stops the project: a file under another name, two files with one name, a script per configuration.
  const cases = [
    [{scripts: [{input: 'src/a.js', inject: false, bundleName: 'legacy'}]}, {}, /`scripts` has an entry with `inject: false` and the `bundleName` legacy: the file is copied under its own name, a\.js, and what loads it asks for legacy\.js/],
    [{scripts: ['src/a.js', 'src/more/a.js']}, {}, /`scripts` names two files called a\.js, and they are copied to one folder/],
    [{scripts: ['src/a.js']}, {development: {scripts: []}}, /its configuration development sets `scripts` differently, and an app has one index\.html and one layout/],
  ];
  for (const [options, configurations, reason] of cases) {
    const stopped = ngApp({options, configurations: {production: {}, development: {}, ...configurations}, files: {'src/a.js': '', 'src/more/a.js': ''}});
    const lines = build(stopped, 'angular').lines.join('\n');
    assert.match(lines, reason);
    assert.ok(!stopped.isFile('vite.config.mts'), lines);
  }
});

test('build: the dev-server target is the config\'s `server`, and the proxy file is written as Vite takes one', () => {
  const host = ngApp({
    serve: {
      options: {port: 4300, host: '0.0.0.0', open: true, ssl: true, sslKey: 'certs/key.pem', sslCert: 'certs/cert.pem', headers: {'X-Frame-Options': 'DENY'}, allowedHosts: ['shop.test'], proxyConfig: 'proxy.conf.json', hmr: false, poll: 500, prebundle: {exclude: ['big-lib']}},
    },
    files: {
      // The object form with a glob, a string for a target, and a path of its own.
      'proxy.conf.json': '{\n  // comments are fine\n  "/api/**": {"target": "http://localhost:3000", "secure": false, "pathRewrite": {"^/api": ""}, "logLevel": "debug"},\n  "/auth": "http://localhost:4000",\n  "^/v[0-9]/": {"target": "http://localhost:5000", "changeOrigin": true}\n}\n',
    },
  });
  assert.equal(build(host, 'angular').converted, 1);
  const text = host.read('vite.config.mts');
  assert.match(text, /^import \{readFileSync\} from 'node:fs';\nimport \{join\} from 'node:path';\n/);
  const config = viteConfig(text, 'development');
  const {proxy, ...server} = config.server;
  assert.deepEqual(server, {
    port: 4300,
    host: '0.0.0.0',
    open: true,
    https: {key: '</ws/certs/key.pem>', cert: '</ws/certs/cert.pem>'},
    headers: {'X-Frame-Options': 'DENY'},
    allowedHosts: ['shop.test'],
    watch: {usePolling: true, interval: 500},
  });
  assert.deepEqual(Object.keys(proxy), ['/api', '/auth', '^/v[0-9]/']);
  assert.deepEqual({...proxy['/api'], rewrite: proxy['/api'].rewrite('/api/items')}, {target: 'http://localhost:3000', secure: false, rewrite: '/items'});
  assert.deepEqual(proxy['/auth'], {target: 'http://localhost:4000'});
  assert.deepEqual(proxy['^/v[0-9]/'], {target: 'http://localhost:5000', changeOrigin: true});
  // `vite preview` proxies the same.
  assert.equal(config.preview.proxy, proxy);
  assert.deepEqual(config.optimizeDeps, {exclude: ['big-lib']});
  assert.equal(config.plugins.hmr, false);

  // The array form names its paths in `context`.
  const listed = ngApp({serve: {options: {proxyConfig: 'proxy.conf.json'}}, files: {'proxy.conf.json': [{context: ['/api', '/auth/*'], target: 'http://localhost:3000'}]}});
  build(listed, 'angular');
  assert.deepEqual(viteConfig(listed.read('vite.config.mts'), 'development').server.proxy, {'/api': {target: 'http://localhost:3000'}, '/auth': {target: 'http://localhost:3000'}});

  // A script is imported as it is, and the report says what it may still have to change.
  const script = ngApp({serve: {options: {proxyConfig: 'proxy.conf.mjs'}}, files: {'proxy.conf.mjs': 'export default {};\n'}});
  assert.match(build(script, 'angular').lines.join('\n'), /app: proxy\.conf\.mjs is a script, and the config imports it as it is/);
  assert.match(script.read('vite.config.mts'), /^import proxy from '\.\/proxy\.conf\.mjs';$/m);
  assert.equal(viteConfig(script.read('vite.config.mts'), 'development').server.proxy, 'the proxy file');

  // A glob in the middle of a path has no prefix to write, and a file that isn't there stops the project.
  const glob = ngApp({serve: {options: {proxyConfig: 'proxy.conf.json'}}, files: {'proxy.conf.json': {'/api/*/items': {target: 'http://localhost:3000'}}}});
  assert.match(build(glob, 'angular').lines.join('\n'), /its proxy file has the path \/api\/\*\/items, a glob the generator can't write as a prefix or a regular expression for Vite/);
  assert.match(build(ngApp({serve: {options: {proxyConfig: 'proxy.conf.json'}}}), 'angular').lines.join('\n'), /its proxy file, proxy\.conf\.json, doesn't exist/);

  // Without a dev-server target the config has no `server`, and says it is the build's alone.
  const alone = ngApp({serve: null, scripts: {build: 'ng build'}});
  assert.match(build(alone, 'angular').lines.join('\n'), /app: Vite builds it, and `build` is out of angular\.json[^]*Build with: npm run build\./);
  assert.match(alone.read('vite.config.mts'), /\/\/ The build of app\. Written by/);
  assert.equal(viteConfig(alone.read('vite.config.mts')).server, undefined);
  assert.deepEqual(alone.json('package.json').scripts, {build: 'vite build'});
});

test('build: a configuration is a mode, whatever the target builds without a flag', () => {
  // No default configuration: `ng build` built the options alone, and `vite build` runs in the mode `production`.
  const host = ngApp({
    defaultConfiguration: '',
    options: {sourceMap: true},
    configurations: {production: {sourceMap: false, baseHref: '/live/'}, development: {optimization: false}},
    serve: {configurations: {production: {buildTarget: 'app:build:production'}}, defaultConfiguration: ''},
    scripts: {build: 'ng build', 'build:prod': 'ng build --configuration production', start: 'ng serve', 'start:prod': 'ng serve -c production'},
  });
  const report = build(host, 'angular');
  assert.match(report.lines.join('\n'), /app: `build` has no default configuration, so the new one runs `vite build --mode default`, which builds what its options alone say: `vite build` on its own builds the production configuration/);
  const text = host.read('vite.config.mts');
  assert.deepEqual([viteConfig(text, 'default').build.sourcemap, viteConfig(text, 'default').base], [true, '/']);
  assert.deepEqual([viteConfig(text, 'production').build.sourcemap, viteConfig(text, 'production').base], [false, '/live/']);
  assert.equal(viteConfig(text, 'development').build.minify, false);
  // The dev server served the options alone too, and Vite's own mode for it is `development`, a configuration here.
  assert.deepEqual(host.json('package.json').scripts, {build: 'vite build --mode default', 'build:prod': 'vite build', start: 'vite --mode default', 'start:prod': 'vite --mode production'});

  // Random targets: each mode's config has what the target's options and that configuration say.
  let seed = 20261227;
  const random = (n) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
  const pick = (list) => list[random(list.length)];
  const some = () => ({
    ...(random(2) ? {sourceMap: pick([true, false, {scripts: true, hidden: true}])} : {}),
    ...(random(2) ? {optimization: pick([true, false, {scripts: false}])} : {}),
    ...(random(2) ? {baseHref: pick(['/a/', '/b/'])} : {}),
    ...(random(2) ? {extractLicenses: pick([true, false])} : {}),
    ...(random(2) ? {inlineStyleLanguage: pick(['scss', 'css', 'less'])} : {}),
    ...(random(2) ? {define: pick([{A: '1'}, {A: '2', B: '3'}])} : {}),
    ...(random(2) ? {polyfills: pick([['zone.js'], []])} : {}),
  });
  const expected = (options) => {
    const optimization = options.optimization ?? true;
    const sourceMap = options.sourceMap ?? false;
    return {
      sourcemap: sourceMap === true ? true : sourceMap ? 'hidden' : false,
      minify: optimization !== false && optimization.scripts !== false,
      base: options.baseHref ?? '/',
      license: options.extractLicenses !== false,
      inlineStyleLanguage: options.inlineStyleLanguage ?? 'css',
      define: options.define ?? {},
      polyfills: options.polyfills ?? [],
    };
  };
  for (let i = 0; i < 200; i++) {
    const names = ['production', 'development', 'staging', 'qa'].slice(0, 1 + random(4));
    const options = some();
    const configurations = Object.fromEntries(names.map((name) => [name, some()]));
    const usual = pick(['', ...names]);
    const app = ngApp({options, configurations, defaultConfiguration: usual, serve: null});
    assert.equal(build(app, 'angular').converted, 1);
    const written = app.read('vite.config.mts');
    for (const mode of [...names, 'none of them']) {
      const config = viteConfig(written, mode);
      // A mode that is no configuration is the default one. With no default, it is the options alone.
      const said = expected({...options, ...(configurations[mode] ?? configurations[usual] ?? {})});
      const has = {
        sourcemap: config.build.sourcemap ?? false,
        minify: config.build.minify ?? true,
        base: config.base ?? '/',
        license: config.build.license ?? false,
        inlineStyleLanguage: config.plugins.inlineStyleLanguage ?? 'css',
        define: config.define ?? {},
        polyfills: config.plugins.polyfills ?? [],
      };
      assert.deepEqual(has, said, `run ${i}, mode ${mode}:\n${JSON.stringify({options, configurations, usual})}\n${written}`);
    }
  }
});

test('build, angular cli: each script runs what it ran, and one the generator can\'t read is named', () => {
  // Two apps: a script says which, and the new ones are named after the project.
  const host = ngApp({
    root: 'projects/app',
    scripts: {
      start: 'ng serve app --port 4300 --open',
      build: 'ng build app',
      'build:staging': 'ng run app:build:staging',
      'build:stats': 'ng build app --stats-json',
      'build:all': 'ng build app && ng build admin',
      ci: 'npm run lint && ng build app --configuration staging && cp -r dist/app/browser/* ../server/wwwroot',
      explore: 'ng build app --stats-json && webpack-bundle-analyzer dist/stats.json',
      'start:admin': 'ng serve admin',
      lint: 'ng lint',
    },
    configurations: {production: {}, development: {}, staging: {}},
  });
  const workspace = host.json('angular.json');
  workspace.projects.admin = JSON.parse(JSON.stringify(workspace.projects.app).replaceAll('projects/app', 'projects/admin').replaceAll('app:build', 'admin:build'));
  host.write('angular.json', `${JSON.stringify(workspace, null, 2)}\n`);
  for (const file of ['tsconfig.app.json', 'src/main.ts', 'src/index.html']) {
    host.write(`projects/admin/${file}`, host.read(`projects/app/${file}`));
  }
  const report = build(host, 'angular', {project: 'app'});
  assert.deepEqual(host.json('package.json').scripts, {
    start: 'vite projects/app --port 4300 --open',
    build: 'vite build projects/app',
    'build:staging': 'vite build projects/app --mode staging',
    // A flag Vite doesn't have stays, with the whole line it is in.
    'build:stats': 'ng build app --stats-json',
    // Of the commands `&&` joins, each call for the project is converted, and the rest stay as they are.
    'build:all': 'vite build projects/app && ng build admin',
    ci: 'npm run lint && vite build projects/app --mode staging && cp -r dist/app/browser/* ../server/wwwroot',
    explore: 'ng build app --stats-json && webpack-bundle-analyzer dist/stats.json',
    'start:admin': 'ng serve admin',
    lint: 'ng lint',
  });
  assert.match(
    report.lines.join('\n'),
    /The scripts build:stats, explore call `ng` for app with flags the generator doesn't carry over, and the target it ran is out of angular\.json: `npm run build` and `npm start` run Vite\./,
  );
  assert.match(report.lines.join('\n'), /Build and serve with: npm run build, npm start\./);

  // The second app: its own scripts are converted, and what it has none for gets one under its name.
  const second = build(host, 'angular', {project: 'admin'});
  assert.equal(second.converted, 1);
  assert.deepEqual(
    Object.fromEntries(Object.entries(host.json('package.json').scripts).filter(([name]) => /admin/.test(name))),
    {'start:admin': 'vite projects/admin', 'build:admin': 'vite build projects/admin'},
  );
  assert.match(second.lines.join('\n'), /Build and serve with: npm run build:admin, npm run start:admin\./);

  // An app at the workspace root beside a library that builds too, as `ng new` and `ng g library`
  // leave them: `ng build` without a name is the app's, the project of the folder the script runs in.
  const beside = ngApp({scripts: {start: 'ng serve', build: 'ng build', watch: 'ng build --watch --configuration development'}});
  const withLibrary = beside.json('angular.json');
  withLibrary.projects.ui = {projectType: 'library', root: 'projects/ui', sourceRoot: 'projects/ui', architect: {build: {builder: '@angular/build:library', options: {tsConfig: 'projects/ui/tsconfig.lib.json'}}}};
  beside.write('angular.json', `${JSON.stringify(withLibrary, null, 2)}\n`);
  const besideReport = build(beside, 'angular');
  assert.deepEqual(beside.json('package.json').scripts, {start: 'vite', build: 'vite build', watch: 'vite build --mode development --watch'});
  assert.match(besideReport.lines.join('\n'), /Left 1 as it is:\n {2}- ui: `build`: it builds with `@angular\/build:library`/);
  assert.match(besideReport.lines.join('\n'), /Build and serve with: npm run build, npm start\./);
  // With both in folders of their own, the Angular CLI can't tell either, and the script stays.
  const neither = ngApp({root: 'projects/app', scripts: {build: 'ng build'}});
  const twoFolders = neither.json('angular.json');
  twoFolders.projects.ui = withLibrary.projects.ui;
  neither.write('angular.json', `${JSON.stringify(twoFolders, null, 2)}\n`);
  build(neither, 'angular');
  assert.equal(neither.json('package.json').scripts.build, 'ng build');

  // A script that runs the build among other commands is the one to name, where no other runs it.
  const chained = ngApp({scripts: {build: 'npm run codegen && ng build', start: 'npm run codegen && ng serve --host 0.0.0.0'}});
  assert.match(build(chained, 'angular').lines.join('\n'), /Build and serve with: npm run build, npm start\./);
  assert.deepEqual(chained.json('package.json').scripts, {build: 'npm run codegen && vite build', start: 'npm run codegen && vite --host 0.0.0.0'});

  // `ng build` with no name is the workspace's one project with such a target.
  const alone = ngApp({scripts: {b: 'ng b', s: 'ng s -o', prod: 'ng build --prod', dev: 'ng build -c development --watch=false'}});
  build(alone, 'angular');
  assert.deepEqual(alone.json('package.json').scripts, {b: 'vite build', s: 'vite --open', prod: 'vite build', dev: 'vite build --mode development'});
});

test('build: with --keepLegacy the old targets stay under another name, with what named them', () => {
  const host = ngApp({
    targets: {
      test: {builder: '@angular/build:unit-test'},
      'extract-i18n': {builder: '@angular/build:extract-i18n', options: {buildTarget: 'app:build'}},
      e2e: {builder: '@acme/e2e:run', options: {devServerTarget: 'app:serve:production'}, configurations: {ci: {devServerTarget: 'app:serve'}}},
    },
  });
  const report = build(host, 'angular', {keepLegacy: true});
  assert.match(report.lines.join('\n'), /app: Vite builds and serves it, and the old targets are `build-legacy` and `serve-legacy`/);
  assert.match(report.lines.join('\n'), /app: index\.html in its folder is src\/index\.html with the stylesheets and the entry added, and the old target still builds from src\/index\.html: a change to one is yours to make in the other/);
  const {architect} = host.json('angular.json').projects.app;
  assert.deepEqual(Object.keys(architect), ['build-legacy', 'serve-legacy', 'test', 'extract-i18n', 'e2e']);
  // Each target that read one of the two reads it under its new name, and runs as it did.
  assert.deepEqual(architect['serve-legacy'].configurations, {production: {buildTarget: 'app:build-legacy:production'}, development: {buildTarget: 'app:build-legacy:development'}});
  assert.deepEqual(architect.test, {builder: '@angular/build:unit-test', options: {buildTarget: 'app:build-legacy:development'}});
  assert.deepEqual(architect['extract-i18n'].options, {buildTarget: 'app:build-legacy'});
  assert.deepEqual([architect.e2e.options, architect.e2e.configurations], [{devServerTarget: 'app:serve-legacy:production'}, {ci: {devServerTarget: 'app:serve-legacy'}}]);
  assert.match(host.read('vite.config.mts'), /\/\/ the `build-legacy` and `serve-legacy` targets in angular\.json say\./);
  assert.deepEqual(host.json('package.json').scripts, {ng: 'ng', start: 'vite', build: 'vite build', 'build:legacy': 'ng run app:build-legacy', 'start:legacy': 'ng run app:serve-legacy'});
  assert.deepEqual(build(host, 'angular', {keepLegacy: true}).lines, ['Nothing to convert: every build target was converted before.']);

  // A page already in the project's folder is the one Vite builds from, and can't be both.
  const page = ngApp({options: {index: 'index.html'}, files: {'index.html': PAGE}});
  assert.match(build(page, 'angular', {keepLegacy: true}).lines.join('\n'), /its page is the index\.html in its folder, which Vite builds from too: the old target would build the page with its entry in it twice/);
  assert.equal(build(page, 'angular').converted, 1);
  assert.match(page.read('index.html'), /<script type="module" src="\/src\/main\.ts"><\/script>/);
  // A name that is taken stops the project.
  const taken = ngApp({targets: {'build-legacy': {builder: '@acme/builders:deploy'}}});
  assert.match(build(taken, 'angular', {keepLegacy: true}).lines.join('\n'), /app: `build`: it already has a target named build-legacy/);
});

test('build: a target that stays and reads a converted one stops it, unless it only runs it', () => {
  // The unit-test builder builds with `build`, whether it says so or not.
  for (const test of [{builder: '@angular/build:unit-test'}, {builder: '@angular/build:unit-test', options: {buildTarget: 'app:build:development'}}, {builder: '@angular/build:karma', options: {buildTarget: ':build'}}]) {
    const host = ngApp({targets: {test}});
    const before = new Map(host.map);
    const report = build(host, 'angular');
    assert.deepEqual([report.converted, report.skipped], [0, 1]);
    assert.match(report.lines.join('\n'), /app: `build`: its `test` target reads `build` \(`buildTarget`\) and stays: with --keepLegacy it reads the old target, as `build-legacy`/);
    assert.deepEqual(host.map, before);
  }
  // Converted in the same run, the unit-test target is no reader any more.
  const both = ngApp({targets: {test: {builder: '@angular/build:unit-test'}}, files: {'tsconfig.spec.json': {compilerOptions: {}}}, pkg: {devDependencies: {vitest: '^5.0.0', jsdom: '^30.0.0'}}});
  const report = runAll(both, 'angular', {}, VERSIONS);
  assert.deepEqual([report.converted, report.skipped], [2, 0], report.lines.join('\n'));
  assert.deepEqual(both.json('angular.json').projects.app.architect, {});
  // One that the test conversion left behind still reads it.
  const left = ngApp({targets: {test: {builder: '@angular/build:unit-test', options: {runner: 'karma'}}}, files: {'tsconfig.spec.json': {compilerOptions: {}}}});
  const leftReport = runAll(left, 'angular', {}, VERSIONS);
  assert.deepEqual([leftReport.converted, leftReport.skipped], [0, 2], leftReport.lines.join('\n'));
  assert.match(leftReport.lines.join('\n'), /app: `build`: its `test` target reads `build`/);

  // A target of another project counts, and is named with its project.
  const other = ngApp();
  const workspace = other.json('angular.json');
  workspace.projects.e2e = {root: 'e2e', architect: {run: {builder: '@acme/e2e:run', options: {devServerTarget: 'app:serve:development'}}}};
  other.write('angular.json', `${JSON.stringify(workspace, null, 2)}\n`);
  assert.match(build(other, 'angular').lines.join('\n'), /app: `build`: `run` of e2e reads `serve` \(`devServerTarget`\) and stays/);

  // The messages are the plugin's to extract, so the old extraction doesn't hold the build back.
  const i18n = ngApp({targets: {'extract-i18n': {builder: '@angular/build:extract-i18n', options: {buildTarget: 'app:build'}}}});
  const extracted = build(i18n, 'angular');
  assert.equal(extracted.converted, 1);
  assert.match(extracted.lines.join('\n'), /app: its `extract-i18n` target reads `build`, which is gone: the plugin's ngp-extract-i18n extracts the messages/);

  // In Nx the new target has the old one's name: what only runs it still does.
  const nx = nxApp({
    targets: {
      'serve-static': {executor: '@nx/web:file-server', options: {buildTarget: 'shop:build', spa: true}},
      e2e: {executor: '@nx/playwright:playwright', options: {devServerTarget: 'shop:serve'}},
      preview: {executor: '@nx/web:file-server', options: {buildTarget: 'shop:build:development', staticFilePath: 'dist/apps/shop/browser'}},
    },
  });
  const nxReport = build(nx, 'nx');
  assert.equal(nxReport.converted, 1, nxReport.lines.join('\n'));
  assert.match(nxReport.lines.join('\n'), /shop: its `serve-static` target serves what `build` writes, and has `staticFilePath: dist\/apps\/shop\/browser` now: it took the folder from the old target's `outputPath`/);
  assert.match(nxReport.lines.join('\n'), /shop: its `e2e` target names `serve` \(`devServerTarget`\), which runs Vite now: check that it reads none of the old target's options/);
  const {targets} = nx.json('apps/shop/project.json');
  assert.deepEqual(targets['serve-static'].options, {buildTarget: 'shop:build', spa: true, staticFilePath: 'dist/apps/shop/browser'});
  assert.deepEqual(targets.preview.options, {buildTarget: 'shop:build:development', staticFilePath: 'dist/apps/shop/browser'});
  // One of Angular's builders reads the old target's options, which are gone.
  const reads = nxApp({targets: {test: {executor: '@nx/angular:unit-test'}}});
  assert.match(build(reads, 'nx').lines.join('\n'), /shop: `build`: its `test` target reads `build` \(`buildTarget`\) and stays/);
});

test('build, nx: the new targets run Vite in the project\'s folder, and keep when the old ones ran and what they left', () => {
  const host = nxApp({
    build: {outputs: ['{options.outputPath}', '{workspaceRoot}/reports/{projectName}'], dependsOn: ['^build', 'codegen'], inputs: ['production', '^production', {externalDependencies: ['@angular/build', '@nx/angular', 'typescript']}], cache: true, parallelism: false},
    serve: {continuous: true, options: {port: 4300}},
    configurations: {production: {}, development: {optimization: false}, staging: {baseHref: '/staging/'}},
  });
  const report = build(host, 'nx');
  assert.deepEqual(report.lines.slice(0, 2), ['Converted 1 build target to Vite with vite-plugin-ngp:', '  - shop: `build` runs `vite build` and `serve` runs `vite` now']);
  assert.match(report.lines.join('\n'), /Build and serve with: nx build shop, nx serve shop\./);
  const {targets} = host.json('apps/shop/project.json');
  assert.deepEqual(targets.build, {
    cache: true,
    executor: 'nx:run-commands',
    options: {command: 'vite build', cwd: '{projectRoot}'},
    configurations: {production: {}, development: {command: 'vite build --mode development'}, staging: {command: 'vite build --mode staging'}},
    defaultConfiguration: 'production',
    dependsOn: ['^build', 'codegen'],
    // The packages a run depends on now, in place of the builder's.
    inputs: ['production', '^production', {externalDependencies: ['typescript', 'vite', '@push-based/vite-plugin-ngp']}],
    // What the old target read from its options is written out: the new one has no `outputPath`.
    outputs: ['{workspaceRoot}/dist/apps/shop', '{workspaceRoot}/reports/{projectName}'],
    parallelism: false,
  });
  assert.deepEqual(targets.serve, {
    executor: 'nx:run-commands',
    options: {command: 'vite', cwd: '{projectRoot}'},
    configurations: {production: {command: 'vite --mode production'}, development: {}},
    defaultConfiguration: 'development',
    continuous: true,
  });
  const config = viteConfig(host.read('apps/shop/vite.config.mts'), 'production', '/ws/apps/shop');
  assert.deepEqual([config.root, config.cacheDir, config.build.outDir, config.build.emptyOutDir, config.server.port], ['/ws/apps/shop', '/ws/node_modules/.vite/shop', '/ws/dist/apps/shop/browser', true, 4300]);
  assert.deepEqual(config.resolve, {tsconfigPaths: true});
  assert.deepEqual(build(host, 'nx').lines, ['Nothing to convert: every build target was converted before.']);

  // A target without `outputs` had the folder from its `outputPath`, and one that wasn't cached isn't now.
  const plain = nxApp({serve: null});
  build(plain, 'nx');
  assert.deepEqual(plain.json('apps/shop/project.json').targets.build, {
    executor: 'nx:run-commands',
    options: {command: 'vite build', cwd: '{projectRoot}'},
    configurations: {production: {}, development: {command: 'vite build --mode development'}},
    defaultConfiguration: 'production',
    outputs: ['{workspaceRoot}/dist/apps/shop'],
  });

  // nx.json's default for the builder gave the old target its cache settings. The new target says them itself.
  const defaults = {'@nx/angular:application': {cache: true, dependsOn: ['^build'], inputs: ['production', '^production']}, build: {cache: true}};
  const byDefault = nxApp({defaults, serve: null});
  build(byDefault, 'nx', {keepLegacy: true});
  const kept = byDefault.json('apps/shop/project.json').targets;
  assert.deepEqual(Object.keys(kept), ['build', 'build-legacy']);
  assert.deepEqual([kept.build.cache, kept.build.dependsOn, kept.build.inputs], [true, ['^build'], ['production', '^production']]);
  assert.equal(kept['build-legacy'].executor, '@nx/angular:application');
  // The default for the name follows the old target to its new name.
  assert.deepEqual(byDefault.json('nx.json').targetDefaults, {...defaults, 'build-legacy': {cache: true}});

  // A plugin of Nx that reads Vite configs reads the new one too, which the report says.
  const inferred = nxApp({serve: null});
  inferred.write('nx.json', JSON.stringify({plugins: [{plugin: '@nx/vite/plugin', options: {buildTargetName: 'vite:build'}}]}));
  assert.match(build(inferred, 'nx').lines.join('\n'), /To check:[^]*nx\.json registers @nx\/vite\/plugin, which infers targets from a vite\.config file, the new ones too: `nx show project <name>` says what `build` and `serve` are now\./);
  assert.doesNotMatch(build(nxApp({serve: null}), 'nx').lines.join('\n'), /@nx\/vite\/plugin/);

  // A default that would hand Vite's target options of its own stops the project.
  const commands = nxApp({defaults: {'nx:run-commands': {options: {color: true}}}});
  assert.match(build(commands, 'nx').lines.join('\n'), /shop: `build`: nx\.json's default for nx:run-commands has options, which Nx would give the new target as well/);
  const named = nxApp({defaults: {build: {options: {outputPath: 'dist/apps/shop'}}}});
  assert.match(build(named, 'nx').lines.join('\n'), /shop: `build`: nx\.json's default for `build` has options and names no executor, so Nx would pass its options to Vite: give that default the executor it's for/);
});

test('build: a library that ng-packagr builds gets the plugin\'s library build, where the plugin has one', () => {
  const library = (extra = {}) =>
    memory({
      'package.json': {name: 'ws', devDependencies: {nx: '24.1.1', 'ng-packagr': '^22.0.0'}},
      'nx.json': {targetDefaults: {'@nx/angular:package': {cache: true, dependsOn: ['^build'], inputs: ['production', '^production']}}},
      'tsconfig.base.json': {compilerOptions: {paths: {'@ws/ui': ['./libs/ui/src/index.ts']}}},
      'libs/ui/project.json': {
        name: 'ui',
        projectType: 'library',
        sourceRoot: 'libs/ui/src',
        targets: {
          build: {
            executor: '@nx/angular:package',
            outputs: ['{workspaceRoot}/dist/{projectRoot}'],
            options: {project: 'libs/ui/ng-package.json'},
            configurations: {production: {tsConfig: 'libs/ui/tsconfig.lib.prod.json'}, development: {tsConfig: 'libs/ui/tsconfig.lib.json'}},
            defaultConfiguration: 'production',
          },
        },
      },
      'libs/ui/ng-package.json': {dest: '../../dist/libs/ui', lib: {entryFile: 'src/index.ts', styleIncludePaths: ['src/styles']}},
      'libs/ui/package.json': {name: '@ws/ui', version: '0.0.1'},
      'libs/ui/tsconfig.lib.json': {extends: '../../tsconfig.base.json'},
      'libs/ui/tsconfig.lib.prod.json': {extends: './tsconfig.lib.json'},
      ...extra,
    });
  const host = library();
  const report = build(host, 'nx');
  assert.deepEqual(report.lines, [
    'Converted 1 build target to Vite with vite-plugin-ngp:',
    "  - ui: `build` runs `vite build`, the plugin's library build, now",
    'To check:',
    "  - ui: `lib.styleIncludePaths` in ng-package.json is in the config as Sass's `loadPaths`: the library build reads no include paths from the file, and warns that it has them",
    'Wrote libs/ui/vite.config.mts, libs/ui/project.json, package.json.',
    'Added to package.json: @push-based/vite-plugin-ngp 22.9.9, vite ^8.3.0, rolldown-plugin-dts ^0.30.0.',
    'Build with: nx build ui.',
    'What to check after a conversion: https://push-based.github.io/vite-plugin-ngp/converting-a-workspace/',
  ]);
  assert.equal(
    host.read('libs/ui/vite.config.mts'),
    [
      "import {join} from 'node:path';",
      "import {ngp} from '@push-based/vite-plugin-ngp';",
      "import {defineConfig} from 'vite';",
      '',
      "const workspace = join(import.meta.dirname, '../..');",
      '',
      '// The package build of ui. Written by `nx g @push-based/vite-plugin-ngp:convert` from what',
      '// the `build` target in libs/ui/project.json said. A configuration there is a mode here:',
      '// `vite build --mode <configuration>`.',
      'export default defineConfig(({mode}) => ({',
      '  root: import.meta.dirname,',
      "  cacheDir: join(workspace, 'node_modules/.vite', 'ui'),",
      '  resolve: {tsconfigPaths: true},',
      "  css: {preprocessorOptions: {scss: {loadPaths: [join(import.meta.dirname, 'src/styles')]}, sass: {loadPaths: [join(import.meta.dirname, 'src/styles')]}}},",
      '  plugins: [',
      '    ngp({',
      '      library: true,',
      "      tsconfig: mode === 'development' ? 'tsconfig.lib.json' : 'tsconfig.lib.prod.json',",
      '    }),',
      '  ],',
      '}));',
      '',
    ].join('\n'),
  );
  // The package still goes where ng-package.json's `dest` says, which is what `outputs` named.
  assert.deepEqual(host.json('libs/ui/project.json').targets.build, {
    cache: true,
    executor: 'nx:run-commands',
    options: {command: 'vite build', cwd: '{projectRoot}'},
    configurations: {production: {}, development: {command: 'vite build --mode development'}},
    defaultConfiguration: 'production',
    dependsOn: ['^build'],
    inputs: ['production', '^production'],
    outputs: ['{workspaceRoot}/dist/{projectRoot}'],
  });

  // A release of the plugin without the library build says so, and leaves the library to ng-packagr.
  const old = library();
  const before = new Map(old.map);
  const refused = runAll(old, 'nx', {targets: 'build'}, {...VERSIONS, library: false});
  assert.deepEqual(refused.lines, ['Left 1 as it is:', '  - ui: `build`: it builds a library with ng-packagr, and this release of the plugin has no `library` option to build one with: it comes with the plugin for Angular 22.4']);
  assert.deepEqual(old.map, before);

  // What the library build can't read is a reason too.
  const cases = [
    [{'libs/ui/package.json': undefined}, /ui: `build`: libs\/ui has no package\.json beside its ng-package\.json, which names the package/],
    [{'libs/ui/ng-package.json': undefined}, /its package file, libs\/ui\/ng-package\.json, doesn't exist/],
    [{'libs/ui/tsconfig.lib.prod.json': undefined}, /its tsconfig, libs\/ui\/tsconfig\.lib\.prod\.json, doesn't exist/],
  ];
  for (const [files, reason] of cases) {
    const broken = library();
    for (const file of Object.keys(files)) broken.map.delete(file);
    assert.match(build(broken, 'nx').lines.join('\n'), reason);
  }
  const entryPoints = library();
  entryPoints.write('libs/ui/project.json', entryPoints.read('libs/ui/project.json').replace('@nx/angular:package', '@angular/build:library'));
  assert.match(build(entryPoints, 'nx').lines.join('\n'), /ui: `build`: it builds with `@angular\/build:library`, which finds the entry points in package\.json's `exports`: the plugin's library build reads an ng-package\.json/);

  // An Angular CLI library, with ng-package.json where the builder looks without being told.
  const cli = memory({
    'package.json': {name: 'ws', scripts: {build: 'ng build lib'}, devDependencies: {'ng-packagr': '^22.0.0'}},
    'angular.json': {
      version: 1,
      projects: {
        lib: {
          projectType: 'library',
          root: 'projects/lib',
          sourceRoot: 'projects/lib/src',
          architect: {build: {builder: '@angular/build:ng-packagr', configurations: {production: {tsConfig: 'projects/lib/tsconfig.lib.prod.json'}, development: {tsConfig: 'projects/lib/tsconfig.lib.json'}}, defaultConfiguration: 'production'}},
        },
      },
    },
    'projects/lib/ng-package.json': {dest: '../../dist/lib'},
    'projects/lib/package.json': {name: 'lib'},
    'projects/lib/tsconfig.lib.json': {compilerOptions: {}},
    'projects/lib/tsconfig.lib.prod.json': {extends: './tsconfig.lib.json'},
  });
  const cliReport = build(cli, 'angular');
  assert.match(cliReport.lines.join('\n'), /lib: Vite builds its package, and `build` is out of angular\.json[^]*Build with: npm run build\./);
  assert.deepEqual(cli.json('package.json').scripts, {build: 'vite build projects/lib'});
  assert.deepEqual(viteConfig(cli.read('projects/lib/vite.config.mts'), 'development', '/ws/projects/lib').plugins, {library: true, tsconfig: 'tsconfig.lib.json'});

  // A target that names no tsconfig. The library build looks in Vite's root, the project's folder:
  // one it finds there is left to it, and one beside an ng-package.json elsewhere is named.
  const bare = (files) =>
    memory({
      'package.json': {name: 'ws', devDependencies: {'ng-packagr': '^22.0.0'}},
      'angular.json': {version: 1, projects: {lib: {projectType: 'library', root: 'projects/lib', sourceRoot: 'projects/lib/src', architect: {build: {builder: '@angular/build:ng-packagr', ...files.target}}}}},
      ...files.files,
    });
  const inRoot = bare({target: {}, files: {'projects/lib/ng-package.json': {}, 'projects/lib/package.json': {name: 'lib'}, 'projects/lib/tsconfig.lib.json': {compilerOptions: {}}}});
  build(inRoot, 'angular');
  assert.deepEqual(viteConfig(inRoot.read('projects/lib/vite.config.mts'), 'production', '/ws/projects/lib').plugins, {library: true});
  assert.equal(inRoot.json('package.json').devDependencies['sass-embedded'], undefined);
  // The language of inline styles is only in this file, and no stylesheet says that there's Sass.
  const withSass = bare({target: {}, files: {'projects/lib/ng-package.json': {inlineStyleLanguage: 'scss'}, 'projects/lib/package.json': {name: 'lib'}, 'projects/lib/tsconfig.lib.json': {compilerOptions: {}}}});
  build(withSass, 'angular');
  assert.ok(withSass.json('package.json').devDependencies['sass-embedded']);
  const elsewhere = bare({
    target: {options: {project: 'projects/lib/package/ng-package.json'}},
    files: {'projects/lib/package/ng-package.json': {}, 'projects/lib/package/package.json': {name: 'lib'}, 'projects/lib/package/tsconfig.lib.json': {compilerOptions: {}}},
  });
  build(elsewhere, 'angular');
  assert.deepEqual(viteConfig(elsewhere.read('projects/lib/vite.config.mts'), 'production', '/ws/projects/lib').plugins, {library: {project: 'package'}, tsconfig: 'package/tsconfig.lib.json'});
  const none = bare({target: {}, files: {'projects/lib/ng-package.json': {}, 'projects/lib/package.json': {name: 'lib'}}});
  assert.match(build(none, 'angular').lines.join('\n'), /lib: `build`: it has no tsconfig: no `tsConfig`, and no tsconfig\.lib\.prod\.json, tsconfig\.lib\.json or tsconfig\.json in the project's folder or beside its ng-package\.json/);
});

test('a workspace with Sass and no compiler of its own gets sass-embedded', () => {
  const added = ({files = [], devDependencies = {}, options = {}, targets = 'build'}) => {
    const host = ngApp({
      options,
      targets: targets === 'test' ? {test: {builder: UNIT_TEST}} : {},
      pkg: {devDependencies: {vitest: '^5.0.0', jsdom: '^30.0.0', ...devDependencies}},
      files: {'tsconfig.spec.json': {compilerOptions: {}}, ...Object.fromEntries(files.map((file) => [file, '']))},
    });
    const {lines} = runAll(host, 'angular', {targets}, VERSIONS);
    assert.match(lines[0], /^Converted 1 /, lines.join('\n'));
    return host.json('package.json').devDependencies['sass-embedded'];
  };
  assert.equal(added({files: ['src/app/app.css']}), undefined);
  // In a stylesheet of the app, of either syntax, in a library beside it, or inline.
  assert.equal(added({files: ['src/app/app.scss']}), '^1.70.0');
  assert.equal(added({files: ['src/app/app.sass']}), '^1.70.0');
  assert.equal(added({files: ['projects/ui/src/button.scss']}), '^1.70.0');
  assert.equal(added({options: {inlineStyleLanguage: 'scss'}}), '^1.70.0');
  assert.equal(added({files: ['src/app/app.scss'], targets: 'test'}), '^1.70.0');
  assert.equal(added({options: {inlineStyleLanguage: 'sass'}, targets: 'test'}), '^1.70.0');
  // Not for what a package or a build has, nor beside a compiler the workspace chose.
  assert.equal(added({files: ['node_modules/ui/button.scss', 'dist/app/button.scss']}), undefined);
  assert.equal(added({files: ['src/app/app.scss'], devDependencies: {sass: '^1.80.0'}}), undefined);
  assert.equal(added({files: ['src/app/app.scss'], devDependencies: {'sass-embedded': '^1.99.0'}}), '^1.99.0');
});

test('build: what is in the way stops a project, and a conversion undone is done again', () => {
  // A Vite config of the reader's own.
  const theirs = ngApp({files: {'vite.config.ts': 'export default {};\n'}});
  assert.match(build(theirs, 'angular').lines.join('\n'), /app: `build`: it already has a Vite config, vite\.config\.ts/);
  // A page in the project's folder that isn't the one the target builds from.
  const page = ngApp({files: {'index.html': '<p>docs</p>\n'}});
  assert.match(build(page, 'angular').lines.join('\n'), /app: `build`: its folder already has an index\.html, which isn't the page the target builds from, src\/index\.html/);

  // `git checkout angular.json package.json` after a conversion: the config and the page are the generator's, and are written again.
  const host = ngApp();
  const tracked = ['angular.json', 'package.json'].map((file) => [file, host.read(file)]);
  build(host, 'angular');
  const converted = new Map(host.map);
  for (const [file, text] of tracked) host.write(file, text);
  const again = build(host, 'angular');
  assert.equal(again.converted, 1, again.lines.join('\n'));
  assert.deepEqual(host.map, converted);

  // What `--targets` and the project's name can say.
  assert.throws(() => runAll(ngApp(), 'angular', {targets: 'serve'}, VERSIONS), /--targets takes test, build or both, and not serve\. A dev-server target converts with the build it serves\./);
  assert.throws(() => build(ngApp(), 'angular', {project: 'shop'}), /There is no project named shop\. With a target to convert: app\./);
  const two = ngApp();
  const workspace = two.json('angular.json');
  workspace.projects.docs = {root: 'docs', architect: {lint: {builder: '@acme/lint:run'}}};
  two.write('angular.json', `${JSON.stringify(workspace, null, 2)}\n`);
  assert.match(build(two, 'angular', {project: 'app,docs'}).lines.join('\n'), /Not converted: docs has no target to convert\./);
  assert.deepEqual(build(two, 'angular', {project: 'docs'}).lines, ['Nothing to convert: docs has no target that builds an app or a library with a builder of @angular/build, @angular-devkit/build-angular or @nx/angular.']);
  assert.deepEqual(build(two, 'angular', {project: 'app'}).lines, ['Nothing to convert: app was converted before.']);
});

test('build: locales and a server are the plugin\'s `i18n` and `ssr`', () => {
  const i18n = ngApp({
    project: {i18n: {sourceLocale: 'en-US', locales: {de: 'src/locale/messages.de.xlf', fr: {translation: ['src/locale/messages.fr.xlf'], subPath: 'french'}}}},
    options: {i18nMissingTranslation: 'error'},
    configurations: {production: {localize: true}, development: {}, german: {localize: ['de']}},
  });
  assert.equal(build(i18n, 'angular').converted, 1);
  const text = i18n.read('vite.config.mts');
  assert.deepEqual(viteConfig(text, 'production').plugins.i18n, {
    sourceLocale: 'en-US',
    locales: {de: 'src/locale/messages.de.xlf', fr: {translation: 'src/locale/messages.fr.xlf', subPath: 'french'}},
    missingTranslation: 'error',
  });
  assert.deepEqual(Object.keys(viteConfig(text, 'german').plugins.i18n.locales), ['de']);
  // Without `localize` the old target built the source locale alone.
  assert.equal(viteConfig(text, 'development').plugins.i18n, undefined);

  const ssr = ngApp({
    options: {server: 'src/main.server.ts', outputMode: 'server', ssr: {entry: 'src/server.ts'}, security: {allowedHosts: ['shop.test']}},
    files: {'src/main.server.ts': '', 'src/server.ts': ''},
    pkg: {dependencies: {'@angular/ssr': '^22.0.0'}},
  });
  assert.equal(build(ssr, 'angular').converted, 1);
  const config = viteConfig(ssr.read('vite.config.mts'));
  assert.deepEqual(config.plugins, {ssr: {allowedHosts: ['shop.test']}});
  // The two folders the old target wrote, where the server looks for the browser's files.
  assert.equal(config.build.outDir, 'dist/app');
  assert.deepEqual(config.environments, {client: {build: {outDir: 'dist/app/browser'}}, ssr: {build: {outDir: 'dist/app/server'}}});
  const both = ngApp({
    project: {i18n: {locales: {de: 'src/locale/messages.de.xlf'}}},
    options: {server: 'src/main.server.ts', ssr: true, localize: true},
    files: {'src/main.server.ts': ''},
    pkg: {dependencies: {'@angular/ssr': '^22.0.0'}},
  });
  assert.match(build(both, 'angular').lines.join('\n'), /it renders on a server and builds locales \(`localize`\), which the plugin doesn't do together yet/);
});

const viteBin = path.join(path.dirname(require.resolve('vite/package.json')), 'bin/vite.js');

/** `vite build` in `cwd`, as the converted target runs it. Resolves to what it printed. */
async function viteBuild(cwd, ...args) {
  const run = await exec(process.execPath, [viteBin, 'build', ...args], {cwd, env: {...process.env, NO_COLOR: '1', NGP_TOOLCHAIN: toolchain}}).catch((error) => error);
  const output = `${run.stdout}${run.stderr}`;
  assert.equal(run.code, undefined, output);
  return output;
}

/** The files of a build's output folder: the names, and the text of those that are text. */
async function built(dir) {
  const names = (await fs.readdir(dir, {recursive: true, withFileTypes: true})).filter((e) => e.isFile()).map((e) => path.relative(dir, path.join(e.parentPath, e.name)).split(path.sep).join('/'));
  const text = async (pattern) => (await Promise.all(names.filter((name) => pattern.test(name)).map((name) => fs.readFile(path.join(dir, name), 'utf8')))).join('\n');
  return {names: names.sort(), html: await text(/\.html$/), js: await text(/\.js$/), css: await text(/\.css$/)};
}

/** The dev server a converted project's config starts, on a port of its own. Resolves to a `get` for its URLs. */
async function devServer(root) {
  process.env.NGP_TOOLCHAIN ??= toolchain;
  const server = await createServer({root, configFile: path.join(root, 'vite.config.mts'), logLevel: 'silent', server: {port: 0, host: '127.0.0.1', open: false}});
  await server.listen();
  const {port} = server.httpServer.address();
  return {
    server,
    get: async (url, headers = {}) => {
      const response = await fetch(`http://127.0.0.1:${port}${url}`, {headers});
      return {status: response.status, type: response.headers.get('content-type'), body: await response.text()};
    },
  };
}

test('ng g: converts the build and dev-server targets of an app, and Vite builds and serves it', async () => {
  const root = await workspaceCopy('convert-ng', 'build');
  const tree = schematicTree(root);
  const logged = [];
  convertSchematic({skipInstall: true})(tree, {logger: {info: (message) => logged.push(message)}, addTask: () => assert.fail('nothing to install')});
  assert.deepEqual(tree.changes, ['CREATE vitest.config.mts', 'CREATE src/test-setup.ts', 'CREATE index.html', 'CREATE vite.config.mts', 'UPDATE angular.json', 'UPDATE package.json']);
  assert.match(logged.join('\n'), /Converted 1 build target to Vite with vite-plugin-ngp:\n {2}- convert-ng: Vite builds and serves it, and `build` and `serve` are out of angular\.json/);
  assert.match(logged.join('\n'), /Build and serve with: npm run build, npm start\./);

  // No target is left, and each script runs what it ran, with the configuration as a mode.
  assert.deepEqual(parseJson(await fs.readFile(path.join(root, 'angular.json'), 'utf8'), 'angular.json').projects['convert-ng'].architect, {});
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8')).scripts, {
    ng: 'ng',
    start: 'vite',
    build: 'vite build',
    watch: 'vite build --mode development --watch',
    test: 'vitest',
  });

  // `vite build` is the production configuration: its file replacement, hashed names, no source maps.
  const output = await viteBuild(root);
  const production = await built(path.join(root, 'dist/convert-ng/browser'));
  assert.match(production.html, /<link rel="stylesheet"[^>]* href="\/assets\/index-[\w-]+\.css">/);
  assert.match(production.html, /<script type="module"[^>]* src="\/assets\/index-[\w-]+\.js"><\/script>/);
  assert.match(production.html, /<base href="\/">/);
  // The global stylesheet angular.json listed, the `define`, and the replaced file.
  assert.match(production.css, /rgb\(4, ?5, ?6\)|#040506/);
  assert.match(production.js, /from angular\.json/);
  assert.match(production.js, /environment for production/);
  assert.doesNotMatch(production.js, /environment for development/);
  // Both `assets` entries: the public folder at the root, and src/assets under its own name.
  assert.ok(production.names.includes('favicon.svg'), production.names.join(' '));
  assert.ok(production.names.includes('assets/logo.svg'), production.names.join(' '));
  assert.ok(!production.names.some((name) => name.endsWith('.map')), production.names.join(' '));
  // `scripts`: the one the page loads and the one the app loads by name. Vite says nothing about
  // either. The page's has no `defer`, so it still runs ahead of the entry, which Vite moved to the head.
  assert.match(production.html, /<body>[^]*<script src="scripts\/legacy\.js"\s*><\/script>\s*<\/body>/);
  assert.doesNotMatch(production.html, /vite-ignore/);
  assert.equal(await fs.readFile(path.join(root, 'dist/convert-ng/browser/scripts/legacy.js'), 'utf8'), await fs.readFile(path.join(root, 'src/vendor/legacy.js'), 'utf8'));
  assert.ok(production.names.includes('lazy.js'), production.names.join(' '));
  assert.doesNotMatch(output, /can't be bundled|warning/i);

  // `--mode cdn` is the configuration with `deployUrl`: its URL is in front of what the build names.
  await viteBuild(root, '--mode', 'cdn');
  const cdn = await built(path.join(root, 'dist/convert-ng/browser'));
  assert.match(cdn.html, /<script type="module"[^>]* src="https:\/\/cdn\.example\/app\/assets\/index-[\w-]+\.js"><\/script>/);
  assert.match(cdn.html, /<link rel="stylesheet"[^>]* href="https:\/\/cdn\.example\/app\/assets\/index-[\w-]+\.css">/);

  // `--mode development` is the development configuration: no replacement, not minified, source maps.
  await viteBuild(root, '--mode', 'development');
  const development = await built(path.join(root, 'dist/convert-ng/browser'));
  assert.match(development.js, /environment for development/);
  assert.doesNotMatch(development.js, /environment for production/);
  assert.ok(development.names.some((name) => name.endsWith('.js.map')), development.names.join(' '));
  assert.ok(development.js.length > production.js.length * 2, 'not minified');

  // The specs still pass beside it.
  assert.equal(await vitest(root), 3);

  // The dev server: the page with its entry and stylesheet, the modules, and both asset folders.
  const {server, get} = await devServer(root);
  try {
    const page = await get('/', {accept: 'text/html'});
    assert.equal(page.status, 200);
    assert.match(page.body, /<script type="module" src="\/src\/main\.ts"><\/script>/);
    assert.match(page.body, /<link rel="stylesheet" href="\/src\/styles\.css">/);
    const main = await get('/src/main.ts');
    assert.equal(main.status, 200, main.body);
    // The dev server is the development configuration: nothing is replaced.
    assert.match((await get('/src/environments/environment.ts')).body, /environment for development/);
    // Vite's dev server defines a global in the page, and not in each module.
    assert.equal(server.config.define.BUILD_LABEL, "'from angular.json'");
    assert.equal((await get('/src/app/app.ts')).status, 200);
    assert.match((await get('/src/styles.css', {accept: 'text/css'})).body, /rgb\(4, 5, 6\)/);
    assert.equal((await get('/favicon.svg')).type, 'image/svg+xml');
    assert.equal((await get('/assets/logo.svg')).type, 'image/svg+xml');
    // The page's classic script, from where it is.
    assert.match(page.body, /<script src="scripts\/legacy\.js"\s*><\/script>\s*<script type="module" src="\/src\/main\.ts">/);
    assert.match((await get('/scripts/legacy.js')).body, /window\.legacyLoaded = true/);
    assert.match((await get('/lazy.js')).body, /window\.lazyLoaded = true/);
  } finally {
    await server.close();
  }

  // A second run finds nothing, and writes nothing.
  const again = [];
  const second = schematicTree(root);
  convertSchematic({skipInstall: true})(second, {logger: {info: (message) => again.push(message)}, addTask: () => assert.fail('nothing to install')});
  assert.deepEqual(second.changes, []);
  assert.match(again.join('\n'), /Nothing to convert: every unit-test target was converted before\.\nNothing to convert: every build target was converted before\./);
});

test('nx g: converts the build and dev-server targets of an app, and Nx builds it with Vite', async () => {
  const root = await workspaceCopy('convert-nx', 'build');
  // Where a package manager puts Vite's CLI, which the new targets run by name.
  await fs.mkdir(path.join(root, 'node_modules/.bin'), {recursive: true});
  await fs.symlink(viteBin, path.join(root, 'node_modules/.bin/vite'));
  const nx = (...args) => exec(process.execPath, [nxBin, ...args], {cwd: root, env: {...process.env, NX_DAEMON: 'false', NX_NO_CLOUD: 'true', NO_COLOR: '1', NGP_TOOLCHAIN: toolchain}}).catch((error) => assert.fail(`${error.stdout}${error.stderr}`));

  const {stdout} = await nx('g', '@push-based/vite-plugin-ngp:convert', '--skipInstall');
  assert.match(stdout, /shop: `build` runs `vite build` and `serve` runs `vite` now/);
  assert.match(stdout, /shop: its `serve-static` target serves what `build` writes, and has `staticFilePath: dist\/apps\/shop\/browser` now/);
  const library = versions().library;
  if (library) {
    assert.match(stdout, /ui: `build` runs `vite build`, the plugin's library build, now/);
  } else {
    assert.match(stdout, /Left 1 as it is:\n {2}- ui: `build`: it builds a library with ng-packagr, and this release of the plugin has no `library` option/);
  }

  // What Nx makes of the targets: the command, run in the project's folder, and the old target's cache settings.
  const {targets} = JSON.parse((await nx('show', 'project', 'shop', '--json')).stdout);
  assert.equal(targets.build.executor, 'nx:run-commands');
  assert.deepEqual(targets.build.options, {command: 'vite build', cwd: 'apps/shop'});
  assert.deepEqual(targets.build.configurations, {production: {}, development: {command: 'vite build --mode development'}});
  assert.equal(targets.build.defaultConfiguration, 'production');
  assert.equal(targets.build.cache, true);
  assert.deepEqual(targets.build.outputs, ['{workspaceRoot}/dist/apps/shop']);
  assert.deepEqual(targets.serve.options, {command: 'vite', cwd: 'apps/shop'});
  assert.deepEqual(targets.serve.configurations, {production: {command: 'vite --mode production'}, development: {}});
  assert.equal(targets.serve.continuous, true);
  assert.equal(targets['serve-static'].options.staticFilePath, 'dist/apps/shop/browser');

  // `nx build shop`, without the library's own build, which is another builder's until it is converted.
  await nx('run', 'shop:build', '--excludeTaskDependencies');
  const production = await built(path.join(root, 'dist/apps/shop/browser'));
  assert.match(production.html, /<script type="module"[^>]* src="\/assets\/index-[\w-]+\.js"><\/script>/);
  // The global Sass file found its `@use` through the target's include path, and the component the library's.
  assert.match(production.css, /font-weight: ?700/);
  assert.match(production.css, /rgb\(7, ?8, ?9\)|#070809/);
  // A stylesheet outside the app's folder has no URL for a <link>, so the page imports both, in the order the target listed them.
  assert.match(production.css, /(?:rgb\(10, ?11, ?12\)|#0a0b0c)[^]*(?:rgb\(7, ?8, ?9\)|#070809)/);
  assert.match(await fs.readFile(path.join(root, 'apps/shop/index.html'), 'utf8'), /<script type="module">\n {4}import '\.\.\/\.\.\/libs\/ui\/src\/styles\/reset\.css';\n {4}import '\.\/src\/styles\.scss';\n {2}<\/script>/);
  assert.match(production.js, /shop-cart/);
  assert.ok(production.names.includes('favicon.svg'), production.names.join(' '));
  assert.ok(!production.names.some((name) => name.endsWith('.map')), production.names.join(' '));

  await nx('run', 'shop:build:development', '--excludeTaskDependencies');
  const development = await built(path.join(root, 'dist/apps/shop/browser'));
  assert.ok(development.names.some((name) => name.endsWith('.js.map')), development.names.join(' '));

  // The dev server, with what proxy.conf.json said as Vite takes it.
  const {server, get} = await devServer(path.join(root, 'apps/shop'));
  try {
    assert.equal(server.config.server.proxy['/api'].target, 'http://127.0.0.1:9');
    assert.equal(server.config.server.proxy['/api'].rewrite('/api/items'), '/items');
    const page = await get('/', {accept: 'text/html'});
    assert.match(page.body, /<script type="module" src="\/src\/main\.ts"><\/script>/);
    assert.equal((await get('/src/main.ts')).status, 200);
    assert.match((await get('/src/styles.scss?direct')).body, /font-weight: 700/);
    assert.equal((await get('/favicon.svg')).type, 'image/svg+xml');
  } finally {
    await server.close();
  }

  // The specs run beside it, from the one config at the root.
  assert.equal(await vitest(root, {TEST_PROJECT: 'apps/shop'}), 4);

  if (library) {
    // The package ng-packagr wrote, where `dest` in ng-package.json says.
    await nx('run', 'ui:build');
    const dist = await built(path.join(root, 'dist/libs/ui'));
    assert.ok(dist.names.includes('fesm2022/shop-ui.mjs'), dist.names.join(' '));
    assert.ok(dist.names.includes('types/shop-ui.d.ts'), dist.names.join(' '));
    assert.match(await fs.readFile(path.join(root, 'dist/libs/ui/fesm2022/shop-ui.mjs'), 'utf8'), /ɵɵngDeclareComponent[^]*font-weight: ?700/);
  }
});

test('ng g: converts an app that renders on a server, and the built server answers', async () => {
  // The @angular/ssr fixture, laid out as `ng new --ssr` leaves an app: the page in src/, the
  // server looking for the browser's files in ../browser, and the targets in angular.json.
  const root = await workspaceCopy('angular-ssr-app', 'convert');
  const page = await fs.readFile(path.join(root, 'index.html'), 'utf8');
  await fs.rm(path.join(root, 'index.html'));
  await fs.writeFile(path.join(root, 'src/index.html'), page.replace(/\s*<script type="module" src="\/src\/main\.ts"><\/script>/, ''));
  const serverFile = path.join(root, 'src/server.ts');
  await fs.writeFile(serverFile, (await fs.readFile(serverFile, 'utf8')).replace("'../client'", "'../browser'"));
  await fs.writeFile(
    path.join(root, 'angular.json'),
    JSON.stringify({
      version: 1,
      projects: {
        'angular-ssr-app': {
          projectType: 'application',
          root: '',
          sourceRoot: 'src',
          architect: {
            build: {
              builder: '@angular/build:application',
              options: {browser: 'src/main.ts', server: 'src/main.server.ts', outputMode: 'server', ssr: {entry: 'src/server.ts'}, tsConfig: 'tsconfig.json'},
              configurations: {production: {outputHashing: 'all'}, development: {optimization: false, sourceMap: true}},
              defaultConfiguration: 'production',
            },
            serve: {builder: '@angular/build:dev-server', configurations: {development: {buildTarget: 'angular-ssr-app:build:development'}}, defaultConfiguration: 'development'},
          },
        },
      },
    }),
  );

  const logged = [];
  convertSchematic({skipInstall: true})(schematicTree(root), {logger: {info: (message) => logged.push(message)}, addTask: () => assert.fail('nothing to install')});
  assert.match(logged.join('\n'), /Converted 1 build target/);
  const config = await fs.readFile(path.join(root, 'vite.config.mts'), 'utf8');
  assert.match(config, /ssr: \{server: 'src\/server\.ts'\}|ssr: true/);
  assert.match(config, /environments: \{client: \{build: \{outDir: 'dist\/angular-ssr-app\/browser'\}\}, ssr: \{build: \{outDir: 'dist\/angular-ssr-app\/server'\}\}\}/);

  // The folders `ng build` wrote: browser/ with the prerendered pages, server/ with server.mjs's stand-in.
  await viteBuild(root);
  const dist = path.join(root, 'dist/angular-ssr-app');
  assert.match(await fs.readFile(path.join(dist, 'browser/about/index.html'), 'utf8'), /ng-server-context="ssg"/);
  await fs.access(path.join(dist, 'server/server.js'));

  const port = await new Promise((resolve) => {
    const probe = http.createServer().listen(0, '127.0.0.1', () => {
      const {port} = probe.address();
      probe.close(() => resolve(port));
    });
  });
  const child = spawn(process.execPath, [path.join(dist, 'server/server.js')], {env: {...process.env, PORT: String(port)}, stdio: 'pipe'});
  let output = '';
  child.stdout.on('data', (d) => (output += d));
  child.stderr.on('data', (d) => (output += d));
  try {
    for (let i = 0; i < 100 && !output.includes('http://'); i++) {
      await delay(100);
    }
    const get = async (url) => {
      // By the name Angular's server answers to: another host is refused.
      const response = await fetch(`http://localhost:${port}${url}`, {headers: {accept: 'text/html'}});
      return {status: response.status, body: await response.text()};
    };
    // Rendered on request, and a prerendered page found where server.ts looks for the browser's files.
    const user = await get('/user/42');
    assert.equal(user.status, 200, output);
    assert.match(user.body, /ng-server-context="ssr"[^]*id="page">user 42</);
    assert.match((await get('/about')).body, /ng-server-context="ssg"/);
    const script = /<script type="module"[^>]* src="(\/assets\/[^"]+\.js)"/.exec(user.body)?.[1] ?? assert.fail(user.body);
    assert.equal((await get(script)).status, 200, 'the browser bundle is served from ../browser');
  } finally {
    child.kill();
  }
});
