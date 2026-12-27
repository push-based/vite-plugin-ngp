// What a `unit-test` target of @angular/build or @nx/angular says, as the settings a Vitest
// config with the plugin needs. Nothing here writes: it reads the target, the build target it
// points at and the tsconfig, and says what it found, what it can't carry over and why.

import * as path from 'node:path/posix';
import {type Host, type Options, type Project, type Target, type Workspace, findTarget, readJson, targetOptions} from './workspace.js';

/**
 * A file or a package, tagged with where a path starts: `project:src/polyfills.ts` in the
 * project's folder, `workspace:tools/setup.ts` at the workspace root, `package:zone.js` in
 * node_modules. Two projects that each name their own `src/test-setup.ts` then have equal settings.
 */
export type Ref = `project:${string}` | `workspace:${string}` | `package:${string}`;

export interface Settings {
  tsconfig: Ref;
  polyfills: Ref[];
  inlineStyleLanguage: string;
  /** `stylePreprocessorOptions.includePaths` of the build target. */
  loadPaths: Ref[];
  /** Whether Less is installed: it takes those paths under a name of its own. */
  less: boolean;
  define: Record<string, string>;
  fileReplacements: {replace: Ref; with: Ref}[];
  preserveSymlinks: boolean;
  /** The tsconfig has `paths`, which Vite resolves only when told to. */
  tsconfigPaths: boolean;
  /** The tsconfig has `emitDecoratorMetadata`, which breaks modules compiled one at a time. */
  decoratorMetadata: boolean;
  environment: 'jsdom' | 'happy-dom';
  /** Playwright's names. Empty when the specs run in Node. */
  browsers: string[];
  /** `null` when the target leaves it to the builder: headless on CI, a window elsewhere, as Vitest's own default. */
  headless: boolean | null;
  isolate: boolean;
  include: string[];
  exclude: string[];
  /** The target's own setup files. The one that starts TestBed is added when the config is written. */
  setupFiles: Ref[];
  providersFile: Ref | null;
  reporters: unknown[] | null;
  outputFile: Ref | null;
  testNamePattern: string | null;
  coverage: Record<string, unknown> | null;
}

export interface Plan {
  settings: Settings;
  /** Why the target can't be converted. Empty when it can. */
  problems: string[];
  /** What the reader should know about a target that was converted. */
  notes: string[];
  /** Whether the target says `watch: false`: it runs once where `ng test` would watch. */
  once: boolean;
}

/** What the conversion reads of each option: every option of the unit-test builder as of Angular 22.3. */
const CONVERTED = new Set([
  'buildTarget',
  'tsConfig',
  'runner',
  'browsers',
  'headless',
  'include',
  'exclude',
  'filter',
  'isolate',
  'coverage',
  'coverageInclude',
  'coverageExclude',
  'coverageReporters',
  'coverageThresholds',
  'coverageWatermarks',
  'reporters',
  'outputFile',
  'providersFile',
  'polyfills',
  'setupFiles',
]);

/** Options that say how one run behaves. Vitest has its own flag for each, so the config needs none. */
const RUN_ONLY = new Set(['watch', 'debug', 'ui', 'quiet', 'progress', 'listTests', 'dumpVirtualFiles', 'splitting']);

const PLAYWRIGHT: Record<string, string> = {chrome: 'chromium', chromium: 'chromium', edge: 'chromium', firefox: 'firefox', safari: 'webkit', webkit: 'webkit'};

export function strings(value: unknown): string[] {
  return value === undefined || value === null ? [] : [value].flat().map(String);
}

/** A path from the workspace root, as angular.json writes them, tagged with where it starts. */
export function toRef(project: Project, file: string): Ref {
  const normal = path.normalize(file);
  const inside = project.root === '' ? !normal.startsWith('..') : normal.startsWith(`${project.root}/`);
  return inside ? `project:${path.relative(project.root || '.', normal)}` : `workspace:${normal}`;
}

/** A compiler option of a tsconfig, looked up through its `extends`. */
export function compilerOption(host: Host, file: string, name: string, seen = new Set<string>()): unknown {
  if (seen.has(file)) {
    return undefined;
  }
  seen.add(file);
  let json: {extends?: string | string[]; compilerOptions?: Record<string, unknown>} | undefined;
  try {
    json = readJson(host, file);
  } catch {
    return undefined;
  }
  if (json?.compilerOptions && name in json.compilerOptions) {
    return json.compilerOptions[name];
  }
  // The last of several bases wins, and a base in a package isn't the workspace's to read.
  for (const base of strings(json?.extends).reverse()) {
    if (base.startsWith('.')) {
      const resolved = path.join(path.dirname(file), base);
      const value = compilerOption(host, path.extname(resolved) ? resolved : `${resolved}.json`, name, seen);
      if (value !== undefined) {
        return value;
      }
    }
  }
  return undefined;
}

/**
 * `include` and `exclude` are relative to the source root, and take a pattern that starts at the
 * workspace root too. Vitest's are globs relative to its root, the project's folder. In `include`
 * a folder stands for the specs in it and a file for the spec beside it, as the builder finds them.
 */
function patterns(host: Host, project: Project, list: string[], resolve: boolean): string[] {
  const prefix = path.relative(project.root || '.', project.sourceRoot || '.');
  return list.map((written) => {
    const pattern = project.sourceRoot && written.startsWith(`${project.sourceRoot}/`) ? written.slice(project.sourceRoot.length + 1) : written;
    const file = path.join(project.sourceRoot, pattern);
    const local = path.join(prefix, pattern);
    if (!resolve || /[*?{}[\]!]|[@+]\(/.test(pattern)) {
      return local;
    }
    if (host.exists(file) && !host.isFile(file)) {
      return `${local}/**/*.{spec,test}.{ts,tsx}`;
    }
    // `app/cart.ts` is `app/cart.spec.ts` when that exists, then `app/cart.test.ts`, then the file itself.
    const extension = path.extname(local);
    const spec = ['.spec', '.test'].map((infix) => `${extension ? local.slice(0, -extension.length) : local}${infix}${extension}`).find((name) => host.isFile(path.join(project.root, name)));
    return spec ?? local;
  });
}

/**
 * Reads a unit-test target of `project`, already merged with nx.json's default, as settings.
 * `installed` is every package the workspace's package.json lists.
 */
export function planUnitTest(host: Host, workspace: Workspace, project: Project, target: Target, installed: ReadonlySet<string>): Plan {
  const options = targetOptions(target, project);
  const problems: string[] = [];
  const notes: string[] = [];

  for (const option of Object.keys(options)) {
    if (option === 'plugins' || option === 'indexHtmlTransformer') {
      problems.push(`\`${option}\` names esbuild plugins of @nx/angular, which Vite doesn't run`);
    } else if (option === 'runnerConfig') {
      if (options[option]) {
        problems.push('`runnerConfig` names a Vitest config of its own, which the generator can\'t merge into the one it writes');
      }
    } else if (option === 'browserViewport') {
      notes.push('`browserViewport` isn\'t carried over: set `viewport` on the browser instances in the config');
    } else if (!CONVERTED.has(option) && !RUN_ONLY.has(option)) {
      problems.push(`\`${option}\` is an option the generator doesn't know`);
    }
  }
  // `options` has the default configuration's in it. Any other configuration is a run nobody can ask the config for.
  const inDefault = (target.defaultConfiguration ?? '').split(',').map((name) => name.trim());
  const configurations = Object.entries(target.configurations ?? {})
    .filter(([name, values]) => !inDefault.includes(name) && Object.keys(values ?? {}).some((option) => !RUN_ONLY.has(option)))
    .map(([name]) => name);
  if (configurations.length > 0) {
    notes.push(
      `its ${configurations.length === 1 ? 'configuration' : 'configurations'} ${configurations.join(', ')} ${configurations.length === 1 ? "isn't" : "aren't"} carried over: the config says what \`options\` says, and Vitest's flags or a mode say the rest`,
    );
  }
  if (options['runner'] !== undefined && options['runner'] !== 'vitest') {
    problems.push(`it runs ${String(options['runner'])} (\`runner\`), and only the Vitest runner converts`);
  }

  // The unit-test builder takes what the app is built with from the build target.
  const found = findTarget(workspace, project, String(options['buildTarget'] ?? '::development'));
  const build: Options = {...found?.options};
  const packagr = /:(ng-packagr|ng-packagr-lite|package)$/.test(found?.target.executor ?? '');
  if (packagr) {
    // A library built with ng-packagr says in its ng-package.json what an app's build target says in its options.
    const file = typeof build['project'] === 'string' ? build['project'] : path.join(project.root, 'ng-package.json');
    let ngPackage: {inlineStyleLanguage?: string; lib?: {styleIncludePaths?: string[]}} | undefined;
    try {
      ngPackage = readJson(host, file);
    } catch {
      // The builder stops on a file it can't read. The conversion goes on without what the file says.
    }
    build['inlineStyleLanguage'] ??= ngPackage?.inlineStyleLanguage;
    const includePaths = strings(ngPackage?.lib?.styleIncludePaths).map((dir) => path.join(path.dirname(file), dir));
    if (includePaths.length > 0) {
      build['stylePreprocessorOptions'] ??= {includePaths};
    }
  }
  for (const option of ['loader', 'conditions', 'externalDependencies']) {
    if (build[option] !== undefined && JSON.stringify(build[option]) !== '{}' && JSON.stringify(build[option]) !== '[]') {
      notes.push(`the build target's \`${option}\` isn't carried over: Migrating from ng build says where it goes in a Vite config`);
    }
  }

  const explicit = typeof options['tsConfig'] === 'string' ? options['tsConfig'] : undefined;
  const tsconfigFile =
    explicit ??
    // Of a library built with ng-packagr the builder takes the styles' settings and nothing else.
    [path.join(project.root, 'tsconfig.spec.json'), packagr ? undefined : build['tsConfig'], path.join(project.root, 'tsconfig.json')]
      .filter((file): file is string => typeof file === 'string')
      .find((file) => host.exists(file));
  if (!tsconfigFile) {
    problems.push('it has no tsconfig: no `tsConfig`, no tsconfig.spec.json and no tsconfig.json in its folder');
  } else if (!host.exists(tsconfigFile)) {
    problems.push(`its tsconfig, ${tsconfigFile}, doesn't exist`);
  }

  let polyfills = options['polyfills'] ?? build['polyfills'];
  if (polyfills === undefined && installed.has('zone.js')) {
    // The builder does this too, and warns that it's deprecated.
    polyfills = ['zone.js'];
    notes.push('no target names its polyfills and zone.js is installed, so `ng test` loaded zone.js and the config does too: take `polyfills` out if the project is zoneless');
  }
  const polyfillRefs = strings(polyfills)
    // The plugin loads zone.js/testing itself for an app on zone.js.
    .filter((p) => p !== 'zone.js/testing')
    .map((p): Ref => (path.extname(p) && host.exists(p) ? toRef(project, p) : `package:${p}`));
  if (installed.has('@angular/localize') && !polyfillRefs.some((p) => p.startsWith('package:@angular/localize'))) {
    // The builder imports it into every spec of a workspace that has the package.
    polyfillRefs.push('package:@angular/localize/init');
  }

  const browsers: string[] = [];
  const named: boolean[] = [];
  for (const browser of strings(options['browsers'])) {
    const lower = browser.toLowerCase();
    const bare = lower.endsWith('headless') ? lower.slice(0, -'headless'.length) : lower;
    named.push(bare !== lower);
    if (PLAYWRIGHT[bare]) {
      browsers.push(PLAYWRIGHT[bare]);
    } else {
      problems.push(`\`browsers\` names ${browser}, which Playwright doesn't run`);
    }
  }
  // Without browsers the builder ignores `headless`. With them, the option decides, and without it Karma's
  // names do: `ChromeHeadless` is headless everywhere.
  let headless: boolean | null = null;
  if (named.length > 0) {
    headless = typeof options['headless'] === 'boolean' ? options['headless'] : named.some(Boolean) ? true : null;
    if (typeof options['headless'] !== 'boolean' && named.some(Boolean) && !named.every(Boolean)) {
      notes.push('`browsers` names some browsers headless and some not, and the config runs them all headless: set `headless` on a browser instance to open its window');
    }
  }
  if (browsers.length > 0 && !installed.has('@vitest/browser-playwright') && ['@vitest/browser-webdriverio', '@vitest/browser-preview'].some((p) => installed.has(p))) {
    problems.push('its browsers run through a provider other than Playwright, the only one the generator writes');
  }

  // In a browser the builder links the build target's global stylesheets into the page. On jsdom it doesn't.
  // Vitest takes a stylesheet as a setup file, which puts it in the page ahead of every spec file.
  const styles = (browsers.length > 0 && Array.isArray(build['styles']) ? (build['styles'] as (string | Options)[]) : [])
    .filter((style) => typeof style === 'string' || style['inject'] !== false)
    .map((style) => (typeof style === 'string' ? style : String(style['input'])));
  const missing = styles.filter((style) => !host.isFile(style));
  if (missing.length > 0) {
    notes.push(`the old target loaded the build target's global styles in the browser, and ${missing.join(', ')} isn't a file of the workspace: import it from a setup file if a spec needs it`);
  }

  const replacements = (Array.isArray(build['fileReplacements']) ? build['fileReplacements'] : []) as Record<string, string>[];
  const coverage: Record<string, unknown> = {};
  for (const [from, to] of [
    ['coverage', 'enabled'],
    ['coverageInclude', 'include'],
    ['coverageExclude', 'exclude'],
    ['coverageReporters', 'reporter'],
    ['coverageThresholds', 'thresholds'],
    ['coverageWatermarks', 'watermarks'],
  ]) {
    if (options[from] !== undefined) {
      coverage[to] = options[from];
    }
  }
  // The provider the builder picks when a run measures coverage, also one started with `--coverage`. Vitest's
  // own pick is v8.
  const istanbul =
    browsers.some((browser) => browser !== 'chromium') || (installed.has('@vitest/coverage-istanbul') && (browsers.length > 0 || !installed.has('@vitest/coverage-v8')));
  if (istanbul) {
    coverage['provider'] = 'istanbul';
  }
  if (coverage['include'] || coverage['exclude']) {
    notes.push('the coverage globs are copied as they are: Vitest reads them from the project\'s folder');
  }

  const tsconfig = tsconfigFile ?? path.join(project.root, 'tsconfig.spec.json');
  const settings: Settings = {
    tsconfig: toRef(project, tsconfig),
    polyfills: polyfillRefs,
    inlineStyleLanguage: String(build['inlineStyleLanguage'] ?? 'css'),
    loadPaths: strings((build['stylePreprocessorOptions'] as Options | undefined)?.['includePaths']).map((p) => toRef(project, p)),
    less: installed.has('less'),
    define: (build['define'] as Record<string, string> | undefined) ?? {},
    fileReplacements: replacements.map((r) => ({replace: toRef(project, r['replace'] ?? r['src']), with: toRef(project, r['with'] ?? r['replaceWith'])})),
    preserveSymlinks: build['preserveSymlinks'] === true,
    tsconfigPaths: compilerOption(host, tsconfig, 'paths') !== undefined,
    decoratorMetadata: compilerOption(host, tsconfig, 'emitDecoratorMetadata') === true,
    // The builder picks happy-dom when it's installed, and jsdom otherwise.
    environment: installed.has('happy-dom') ? 'happy-dom' : 'jsdom',
    browsers: [...new Set(browsers)],
    headless,
    // The builder's default: the spec files of a worker share one context, as under Karma.
    isolate: options['isolate'] === true,
    include: patterns(host, project, strings(options['include'] ?? ['**/*.spec.ts', '**/*.test.ts']), true),
    // The builder hands `exclude` to its glob as it is: a file there is that file, and not the spec beside it.
    exclude: patterns(host, project, strings(options['exclude']), false),
    setupFiles: [...strings(options['setupFiles']), ...styles.filter((style) => !missing.includes(style))].map((p) => toRef(project, p)),
    providersFile: typeof options['providersFile'] === 'string' ? toRef(project, options['providersFile']) : null,
    reporters: Array.isArray(options['reporters']) ? options['reporters'] : null,
    outputFile: typeof options['outputFile'] === 'string' ? toRef(project, options['outputFile']) : null,
    testNamePattern: typeof options['filter'] === 'string' ? options['filter'] : null,
    coverage: Object.keys(coverage).length > 0 ? coverage : null,
  };
  return {settings, problems, notes, once: options['watch'] === false};
}
