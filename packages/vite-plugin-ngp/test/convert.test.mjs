// The `convert` generator: what it reads from a workspace's unit-test targets, what it writes, and
// that the specs then pass under Vitest. The first tests run the conversion on files in memory.
// The last ones run it through Nx's own CLI and through the Angular CLI's tree, on copies of
// test/fixtures/convert-nx and convert-ng, and then run Vitest on what was written. Run
// `pnpm build` first; the runs at the end need an ngp toolchain build.

import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import * as fs from 'node:fs/promises';
import {createRequire} from 'node:module';
import * as path from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {convert} from '../dist/generators/convert/convert.js';
import convertSchematic from '../dist/generators/convert/ng.js';
import {versions} from '../dist/generators/convert/versions.js';
import {copyProperty, insertProperty, parseJson, renameProperty, setProperty} from '../dist/generators/json.js';
import {copyFixture, toolchain} from './fixture.mjs';

const require = createRequire(import.meta.url);
const pkgDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const VERSIONS = {plugin: '22.9.9', vite: '^8.3.0', vitest: '^5.0.0', jsdom: '^30.0.0', playwright: '^1.0.0'};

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

const UNIT_TEST = '@angular/build:unit-test';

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
  assert.deepEqual(pkg.devDependencies, {'@push-based/vite-plugin-ngp': '22.9.9', jsdom: '^31.0.0', vite: '^8.3.0', vitest: '^5.0.0'}, 'only what was missing is added');
  assert.equal(report.install, true);
  assert.match(report.lines.join('\n'), /Converted 1 unit-test target[^]*Added to package\.json: @push-based\/vite-plugin-ngp 22\.9\.9, vite \^8\.3\.0\.[^]*npm test/);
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
    "include: ['src/app/**/*.spec.ts', 'src/app/**/*.test.ts'],",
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
  assert.deepEqual(host.json('package.json').devDependencies, {'@push-based/vite-plugin-ngp': '22.9.9', jsdom: '^27.1.0', nx: '24.1.1', vite: '^8.3.0', vitest: '^5.1.2'});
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
    /vitest\.config\.mts has changed since the generator wrote it, so it stays as it is\.\n.*Give each a line in its PROJECTS table, and read the setting from `own` where the config uses it:\n {2}'apps\/shop': \{polyfills: \['zone\.js'\]\},/,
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
  assert.doesNotMatch(report.lines.join('\n'), /has changed since/);
  assert.match(host.read('vitest.config.mts'), /'libs\/a': \{setupFiles: \['src\/test-setup\.ts'\]\},/);
  assert.match(host.read('libs/a/src/test-setup.ts'), /^\/\/ ours now\n/);
  assert.equal(host.exists('libs/a/src/test-setup.testbed.ts'), false);
});

test('nx: with the old targets deleted, a new project gets no second config', () => {
  const host = nxWorkspace({'libs/a': {test: {}}, 'libs/b': {test: {}}});
  convert(host, 'nx', {}, VERSIONS);
  // The cleanup the docs describe: the legacy targets and their default go.
  for (const lib of ['a', 'b']) {
    host.write(`libs/${lib}/project.json`, JSON.stringify({name: lib, sourceRoot: `libs/${lib}/src`, targets: {test: {}}}, null, 2));
  }
  const nx = host.json('nx.json');
  delete nx.targetDefaults['test-legacy'];
  host.write('nx.json', JSON.stringify(nx, null, 2));
  const config = host.read('vitest.config.mts');

  host.write('libs/c/project.json', JSON.stringify({name: 'c', sourceRoot: 'libs/c/src', targets: {test: {executor: '@nx/angular:unit-test', options: {exclude: ['**/slow.spec.ts']}}}}, null, 2));
  host.write('libs/c/tsconfig.spec.json', '{}');
  const report = convert(host, 'nx', {}, VERSIONS);
  assert.equal(report.converted, 1);
  assert.equal(host.exists('vitest.ngp.config.mts'), false);
  assert.equal(host.read('vitest.config.mts'), config);
  assert.match(
    report.lines.join('\n'),
    /vitest\.config\.mts was written for projects whose old targets are gone, so it stays as it is\.\nCheck that it says this for the projects converted now, in its PROJECTS table or for every project:\n {2}'libs\/c': \{.*exclude: \['src\/\*\*\/slow\.spec\.ts'\]/,
  );
  assert.equal(host.json('libs/c/project.json').targets.test.options.command, 'vitest run');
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
    assert.doesNotMatch(report.lines.join('\n'), /has changed since/, project);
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
  assert.match(report.lines.join('\n'), /c: it runs in a browser, and vitest\.config\.mts, which the generator can't write again, doesn't/);
  assert.deepEqual(host.map, before);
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

  const dry = await nx('g', '@push-based/vite-plugin-ngp:convert', '--dry-run');
  assert.match(dry.stdout, /Converted 2 unit-test targets[^]*CREATE vitest\.config\.mts[^]*UPDATE nx\.json/);
  await assert.rejects(fs.access(path.join(root, 'vitest.config.mts')), 'a dry run writes nothing');

  const {stdout} = await nx('g', '@push-based/vite-plugin-ngp:convert', '--skipInstall');
  assert.match(stdout, /shop, ui: `test` runs Vitest, and the old target is `test-legacy`/);
  // nx.json keeps its comment, and the project keeps its one-line tags.
  assert.match(await fs.readFile(path.join(root, 'nx.json'), 'utf8'), /\/\/ Every project's unit tests\.\n {4}"test": \{\n {6}"cache": true,\n {6}"executor": "nx:run-commands",/);
  assert.match(await fs.readFile(path.join(root, 'apps/shop/project.json'), 'utf8'), /"tags": \["type:app", "scope:shop"\],[^]*"test": \{\},\n {4}"test-legacy": \{\}/);

  // What Nx makes of the two targets.
  const {targets} = JSON.parse((await nx('show', 'project', 'shop', '--json')).stdout);
  assert.deepEqual(targets.test.options, {command: 'vitest run', env: {TEST_PROJECT: 'apps/shop'}});
  assert.equal(targets.test.executor, 'nx:run-commands');
  assert.equal(targets['test-legacy'].executor, '@nx/angular:unit-test');
  assert.deepEqual(targets['test-legacy'].options, {setupFiles: ['tools/test-setup.ts'], watch: false});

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

  assert.equal(convertSchematic({})(tree, context), tree);
  assert.deepEqual(tree.changes, ['CREATE vitest.config.mts', 'CREATE src/test-setup.ts', 'UPDATE angular.json', 'UPDATE package.json']);
  assert.match(logged.join('\n'), /Converted 1 unit-test target/);
  // vite and the plugin are new in package.json, so the CLI installs.
  assert.deepEqual(tasks, [{name: 'node-package', options: {command: 'install', quiet: true, hideOutput: true}}]);

  // angular.json keeps its comment, and only the name of the target changes.
  assert.match(await fs.readFile(path.join(root, 'angular.json'), 'utf8'), /\/\* ng test \*\/\n {8}"test-legacy": \{\n {10}"builder": "@angular\/build:unit-test",/);
  // The title, the build target's `define`, no zone.js, and without the spec the old target excluded.
  assert.equal(await vitest(root), 3);

  const again = [];
  convertSchematic({skipInstall: true})(schematicTree(root), {logger: {info: (message) => again.push(message)}, addTask: () => assert.fail('nothing to install')});
  assert.match(again.join('\n'), /Nothing to convert/);
});
