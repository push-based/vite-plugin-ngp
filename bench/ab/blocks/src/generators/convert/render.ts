// The files the conversion writes: a Vitest config and the setup file that starts TestBed. An
// Angular CLI project gets a config of its own. An Nx workspace gets one for all its projects,
// which holds what most projects' targets said and a table for the ones that said otherwise.

import * as path from 'node:path/posix';
import type {Ref, Settings} from './unit-test.js';

export interface ConfigProject {
  /** The project's folder from the workspace root, `.` for the root itself. */
  key: string;
  /** The project's name, for an Angular CLI project's comment. */
  name: string;
  settings: Settings;
}

export interface ConfigInput {
  kind: 'nx' | 'angular';
  projects: ConfigProject[];
  /** What the config says outside its table, where that isn't what most of `projects` set: a config as its own last lines have it. */
  common?: Settings;
  /** An Angular CLI project's old target: its name, `test-legacy` or `test`, and whether it's still in angular.json. */
  old?: {name: string; kept: boolean};
}

/** What an Nx workspace's config says for its projects, as the lines at its end hold it. */
export interface ConfigRecord {
  common: Settings;
  /** By project, what it sets that `common` doesn't. A project without an entry runs on `common`. */
  own: Map<string, Partial<Settings>>;
}

/** A piece of TypeScript that goes into a literal as it is. */
export class Code {
  constructor(readonly text: string) {}
}

export function quote(text: string): string {
  // JSON's escapes are TypeScript's. Only the quote differs.
  return `'${line(text).slice(1, -1).replaceAll('\\"', '"').replaceAll("'", "\\'")}'`;
}

export function literal(value: unknown): string {
  if (value instanceof Code) {
    return value.text;
  }
  if (typeof value === 'string') {
    return quote(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(literal).join(', ')}]`;
  }
  if (value && typeof value === 'object') {
    const entries = Object.entries(value).filter(([, v]) => v !== undefined);
    return `{${entries.map(([k, v]) => `${/^[A-Za-z_$][\w$]*$/.test(k) ? k : quote(k)}: ${literal(v)}`).join(', ')}}`;
  }
  return String(value);
}

/** The settings a table of projects can hold, with the type each has there. */
const TYPES = {
  tsconfig: 'string',
  polyfills: 'string[]',
  inlineStyleLanguage: "'css' | 'scss' | 'sass' | 'less'",
  loadPaths: 'string[]',
  define: 'Record<string, string>',
  fileReplacements: '{replace: string; with: string}[]',
  preserveSymlinks: 'boolean',
  environment: "'jsdom' | 'happy-dom'",
  isolate: 'boolean',
  include: 'string[]',
  exclude: 'string[]',
  setupFiles: 'string[]',
  reporters: "Test['reporters']",
  outputFile: 'string',
  testNamePattern: 'string',
  coverage: "Test['coverage']",
} satisfies Partial<Record<keyof Settings, string>>;

type Key = keyof typeof TYPES;

/** The settings one config has to agree on, because they change its shape and not a value in it. */
export const SHARED: (keyof Settings)[] = ['browsers', 'headless'];

function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** What most of `values` are. On a tie, the one that comes first. */
function majority<T>(values: T[]): T {
  const counts = new Map<string, {value: T; count: number}>();
  for (const value of values) {
    const key = JSON.stringify(value);
    counts.set(key, {value, count: (counts.get(key)?.count ?? 0) + 1});
  }
  return [...counts.values()].reduce((best, next) => (next.count > best.count ? next : best)).value;
}

/** What most projects set for each setting: what the config says outside its table. */
export function commonSettings(projects: ConfigProject[]): Settings {
  const sorted = [...projects].sort((a, b) => (a.key < b.key ? -1 : 1));
  const keys = Object.keys(sorted[0].settings) as (keyof Settings)[];
  return Object.fromEntries(keys.map((key) => [key, majority(sorted.map((p) => p.settings[key]))])) as unknown as Settings;
}

/** The settings of `project` that differ from `common` and that a config can hold per project. */
export function ownSettings(settings: Settings, common: Settings): Partial<Settings> {
  return Object.fromEntries((Object.keys(TYPES) as Key[]).filter((key) => !same(settings[key], common[key])).map((key) => [key, settings[key]]));
}

/** Everything a config has to say for a project with these settings, when there is nothing to compare them with. */
export function allSettings(settings: Settings): Partial<Settings> {
  return ownSettings(settings, UNSET as Settings);
}

/** JSON on one line: the two characters that end a line for some readers and not in JSON are escaped. */
function line(value: unknown): string {
  return JSON.stringify(value).replace(/[\u2028\u2029]/g, (ch) => `\\u${ch.charCodeAt(0).toString(16)}`);
}

const RECORD = '// What the generator read from the old targets.';

const isText = (value: unknown): boolean => typeof value === 'string';
const isFlag = (value: unknown): boolean => typeof value === 'boolean';
const isList = (of: (value: unknown) => boolean) => (value: unknown): boolean => Array.isArray(value) && value.every(of);
const orNull = (of: (value: unknown) => boolean) => (value: unknown): boolean => value === null || of(value);
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** What each setting has to be for the config's code to be written from it. */
const SHAPE: Record<keyof Settings, (value: unknown) => boolean> = {
  tsconfig: isText,
  polyfills: isList(isText),
  inlineStyleLanguage: isText,
  loadPaths: isList(isText),
  less: isFlag,
  define: (value) => isObject(value) && Object.values(value).every(isText),
  fileReplacements: isList((value) => isObject(value) && isText(value['replace']) && isText(value['with'])),
  preserveSymlinks: isFlag,
  tsconfigPaths: isFlag,
  decoratorMetadata: isFlag,
  environment: isText,
  browsers: isList(isText),
  headless: orNull(isFlag),
  isolate: isFlag,
  include: isList(isText),
  exclude: isList(isText),
  setupFiles: isList(isText),
  providersFile: orNull(isText),
  reporters: orNull(Array.isArray),
  outputFile: orNull(isText),
  testNamePattern: orNull(isText),
  coverage: orNull(isObject),
};

/** Whether `value` holds settings as the generator writes them: all of them, or some for a project's line. */
function isSettings(value: unknown, all: boolean): boolean {
  const keys = Object.keys(SHAPE) as (keyof Settings)[];
  return isObject(value) && Object.keys(value).every((key) => key in SHAPE) && keys.every((key) => (key in value ? SHAPE[key](value[key]) : !all));
}

/**
 * The lines at the end of an Nx workspace's config: every setting the generator read, most of
 * which the config's code doesn't show as data. A later run that converts another project reads
 * them in place of the old targets, which may be gone by then.
 */
function renderRecord(projects: ConfigProject[], common: Settings): string {
  const keys = Object.keys(common) as (keyof Settings)[];
  const own = projects.map((p) => ({key: p.key, own: Object.fromEntries(keys.filter((key) => !same(p.settings[key], common[key])).map((key) => [key, p.settings[key]]))}));
  return (
    `\n${RECORD} It reads these lines when it converts another\n` +
    `// project, and writes the config again from them: leave them as they are.\n` +
    `// settings ${line(common)}\n` +
    own
      .filter((p) => Object.keys(p.own).length > 0)
      .map((p) => `// project ${line(p.key)} ${line(p.own)}\n`)
      .join('')
  );
}

/** A config without those lines: its code, where a word in it means the config does something. */
export function withoutRecord(config: string): string {
  const at = config.lastIndexOf(`\n${RECORD}`);
  return at === -1 ? config : config.slice(0, at);
}

/** Reads those lines back. Nothing when the config doesn't end in them, or they aren't what the generator writes. */
export function readRecord(config: string): ConfigRecord | undefined {
  const at = config.lastIndexOf(`\n${RECORD}`);
  if (at === -1) {
    return undefined;
  }
  try {
    // The two lines of prose, then the settings, then a line for each project that differs.
    const [settings, ...projects] = config.slice(at + 1).replace(/\n$/, '').split('\n').slice(2);
    const common: unknown = settings?.startsWith('// settings ') ? JSON.parse(settings.slice('// settings '.length)) : undefined;
    const own = projects.map((entry): [string, Partial<Settings>] => {
      const [, key, said] = /^\/\/ project ("(?:[^"\\]|\\.)*") (\{.*\})$/.exec(entry)!;
      return [JSON.parse(key), JSON.parse(said)];
    });
    return isSettings(common, true) && own.every(([, said]) => isSettings(said, false)) ? {common: common as Settings, own: new Map(own)} : undefined;
  } catch {
    return undefined;
  }
}

/** The target an Angular CLI project's config says it was written from. */
export function configSource(config: string | undefined): string | undefined {
  return /^\/\/ the `(.+)` target in angular\.json sa(?:ys|id)\.$/m.exec(config ?? '')?.[1];
}

/** A project as the record has it. One the record doesn't name runs on what most projects set, as the config has it do. */
export function fromRecord(record: ConfigRecord, key: string, name: string): ConfigProject {
  return {key, name, settings: {...record.common, ...record.own.get(key)}};
}

/** Whether `config` is the one the generator wrote for the Angular CLI project `name`. */
export function isConfigOf(config: string | undefined, name: string): boolean {
  return config?.includes(`// The unit tests of ${name}. Written by \`ng g @push-based/vite-plugin-ngp:convert\``) === true;
}

/** `own` as the line a reader adds to the table of a config the generator didn't write. */
export function renderOwn(kind: ConfigInput['kind'], key: string, own: Partial<Settings>): string {
  const scope = new Scope(kind, key);
  return `${quote(key)}: ${literal(Object.fromEntries(Object.entries(own).map(([k, v]) => [k, scope.code(k as Key, v)])))}`;
}

/** Turns settings into the code that says them, in one kind of config. */
class Scope {
  usesJoin = false;
  usesCoverageDefaults = false;

  constructor(
    readonly kind: ConfigInput['kind'],
    /** An Angular CLI project's folder: its config is in it, so other paths start there. */
    readonly projectRoot: string,
  ) {}

  private get root(): string {
    return this.kind === 'nx' ? 'root' : 'import.meta.dirname';
  }

  /** A file as the plugin and Vitest take it: relative to the project. `absolute` for what Sass takes. */
  ref(ref: Ref, absolute = false): Code | string {
    const at = ref.indexOf(':');
    const [from, file] = [ref.slice(0, at), ref.slice(at + 1)];
    if (from === 'package') {
      return file;
    }
    if (this.kind === 'nx' && from === 'workspace') {
      this.usesJoin = true;
      return new Code(`join(workspace, ${quote(file)})`);
    }
    const local = from === 'workspace' ? path.join(path.relative(this.projectRoot || '.', '.'), file) : file;
    if (!absolute) {
      return local;
    }
    this.usesJoin = true;
    return new Code(`join(${this.root}, ${quote(local)})`);
  }

  code(key: Key, value: unknown): unknown {
    switch (key) {
      case 'tsconfig':
      case 'outputFile':
        return value === null ? null : this.ref(value as Ref);
      case 'polyfills':
      case 'setupFiles':
        return (value as Ref[]).map((r) => this.ref(r));
      case 'loadPaths':
        return (value as Ref[]).map((r) => this.ref(r, true));
      case 'fileReplacements':
        return (value as Settings['fileReplacements']).map((r) => ({replace: this.ref(r.replace), with: this.ref(r.with)}));
      case 'coverage': {
        const coverage = value as Settings['coverage'];
        if (!Array.isArray(coverage?.['exclude'])) {
          return coverage;
        }
        // A list of one's own replaces Vitest's, and the builder puts Vitest's back behind it.
        this.usesCoverageDefaults = true;
        return {...coverage, exclude: new Code(`[...${literal(coverage['exclude'])}, ...coverageConfigDefaults.exclude]`)};
      }
      default:
        return value;
    }
  }
}

/** What a setting is when no target says anything: the config leaves these out. */
const UNSET: Partial<Settings> = {
  tsconfig: 'project:tsconfig.spec.json',
  polyfills: [],
  inlineStyleLanguage: 'css',
  loadPaths: [],
  define: {},
  fileReplacements: [],
  preserveSymlinks: false,
  // Vitest's own default.
  isolate: true,
  exclude: [],
  reporters: null,
  outputFile: null,
  testNamePattern: null,
  coverage: null,
};

/** The Vitest config for `input.projects`: one project of an Angular CLI workspace, or all of an Nx one. */
export function renderConfig(input: ConfigInput): string {
  const nx = input.kind === 'nx';
  const projects = [...input.projects].sort((a, b) => (a.key < b.key ? -1 : 1));
  const common = input.common ?? commonSettings(projects);
  const scope = new Scope(input.kind, nx || projects[0].key === '.' ? '' : projects[0].key);
  scope.usesJoin = nx;
  const varying = (Object.keys(TYPES) as Key[]).filter((key) => projects.some((p) => !same(p.settings[key], common[key])));

  /** The expression for one setting, or nothing when every project leaves it as it comes. */
  const value = (key: Key, wrap: (code: string) => string = (code) => code): string | undefined => {
    const usual = literal(scope.code(key, common[key]));
    if (!varying.includes(key)) {
      return key in UNSET && same(common[key], UNSET[key]) ? undefined : wrap(usual);
    }
    // A project's entry can say `null` to take a value away, where most projects have one.
    const takesAway = common[key] !== null && projects.some((p) => p.settings[key] === null);
    if (common[key] === null) {
      return wrap(`own.${key}`);
    }
    return wrap(takesAway ? `own.${key} === null ? undefined : (own.${key} ?? ${usual})` : `own.${key} ?? ${usual}`);
  };

  const object = (entries: (string | undefined | false)[], indent: string): string => {
    const lines = entries.filter((e): e is string => typeof e === 'string');
    return lines.length === 0 ? '{}' : `{\n${lines.map((l) => `${indent}  ${l},\n`).join('')}${indent}}`;
  };
  const entry = (name: string, code: string | undefined): string | undefined => (code === undefined ? undefined : `${name}: ${code}`);

  const browsers = common.browsers;
  // What one project needs, the config has for all. What most set, at least one does.
  const any = (key: 'tsconfigPaths' | 'decoratorMetadata' | 'less'): boolean => common[key] || projects.some((p) => p.settings[key]);
  const anyPaths = any('tsconfigPaths');
  const anyMetadata = any('decoratorMetadata');
  const preserveSymlinks = value('preserveSymlinks');
  const loadPaths = value('loadPaths');
  const exclude = value('exclude');
  const hasExclude = exclude !== undefined;

  const ngpOptions = object(
    [
      entry('tsconfig', value('tsconfig')),
      entry('polyfills', value('polyfills')),
      entry('inlineStyleLanguage', value('inlineStyleLanguage')),
      entry('fileReplacements', value('fileReplacements')),
      nx && '// One compiled copy of a library for every project that imports it.\n      workspaceRoot: workspace',
      nx && "cache: {dir: join(workspace, 'node_modules/.cache/vite-plugin-ngp')}",
    ],
    '    ',
  );

  const isolate = value('isolate');
  // The builder writes every project's reports to coverage/<name> at the workspace root, also for `--coverage`.
  const reports = nx
    ? "join(workspace, 'coverage', process.env['NX_TASK_TARGET_PROJECT'] ?? project)"
    : quote(path.join(path.relative(scope.projectRoot || '.', '.'), 'coverage', projects[0].name));
  const coverage = value('coverage');
  const coverageEntry =
    '// Where the old target wrote its reports.\n    ' +
    (coverage === undefined
      ? `coverage: {reportsDirectory: ${reports}}`
      : coverage.startsWith('{') && !varying.includes('coverage')
        ? `coverage: ${coverage.slice(0, -1)}, reportsDirectory: ${reports}}`
        : `coverage: {...(${coverage}), reportsDirectory: ${reports}}`);
  const test = object(
    [
      // The unit-test builder turns Vitest's globals on, and specs written for it use them.
      'globals: true',
      "// The old target compiled the components' stylesheet files. Vitest empties them unless told not to.\n    css: true",
      browsers.length > 0
        ? `browser: {enabled: true, ${common.headless === null ? '' : `headless: ${common.headless}, `}provider: playwright(), instances: ${literal(browsers.map((browser) => ({browser})))}}`
        : entry('environment', value('environment')),
      isolate && `// As the old target ran them: the spec files of a worker share one context.\n    isolate: ${isolate}`,
      entry('include', value('include')),
      hasExclude && `exclude: [...configDefaults.exclude, ...${varying.includes('exclude') ? `(${exclude})` : exclude}]`,
      entry('setupFiles', value('setupFiles')),
      entry('testNamePattern', value('testNamePattern')),
      entry('reporters', value('reporters')),
      entry('outputFile', value('outputFile')),
      coverageEntry,
    ],
    '  ',
  );

  const config = object(
    [
      nx ? 'root' : scope.projectRoot !== '' && 'root: import.meta.dirname',
      nx && "cacheDir: join(workspace, 'node_modules/.vite', project)",
      (anyPaths || preserveSymlinks) && `resolve: ${literal({tsconfigPaths: anyPaths ? true : undefined, preserveSymlinks: preserveSymlinks ? new Code(preserveSymlinks) : undefined})}`,
      // Compiled one module at a time, the metadata of a parameter typed with an interface is an import of nothing.
      anyMetadata && 'oxc: {decorator: {legacy: true, emitDecoratorMetadata: false}}',
      entry('define', value('define')),
      loadPaths && `css: {preprocessorOptions: {scss: {loadPaths: ${loadPaths}}, sass: {loadPaths: ${loadPaths}}${any('less') ? `, less: {paths: ${loadPaths}}` : ''}}}`,
      `plugins: [${ngpOptions === '{}' ? 'ngp()' : `\n    ngp(${ngpOptions}),\n  `}]`,
      `test: ${test}`,
    ],
    '',
  );

  const usesTestType = varying.includes('reporters') || varying.includes('coverage');
  const table =
    varying.length === 0
      ? ''
      : `/** What a project's old target set that most others didn't. */\n` +
        `const PROJECTS: Record<string, {${varying.map((key) => `${key}?: ${TYPES[key]}${common[key] !== null && projects.some((p) => p.settings[key] === null) ? ' | null' : ''}`).join('; ')}}> = {\n` +
        projects
          .map((p) => ({p, own: Object.fromEntries(varying.filter((key) => !same(p.settings[key], common[key])).map((key) => [key, scope.code(key, p.settings[key])]))}))
          .filter(({own}) => Object.keys(own).length > 0)
          .map(({p, own}) => `  ${quote(p.key)}: ${literal(own)},\n`)
          .join('') +
        `};\nconst own = PROJECTS[project] ?? {};\n\n`;

  const vitestImports = [hasExclude && 'configDefaults', scope.usesCoverageDefaults && 'coverageConfigDefaults', 'defineConfig'].filter(Boolean).join(', ');
  const imports = [
    scope.usesJoin && "import {join} from 'node:path';",
    "import {ngp} from '@push-based/vite-plugin-ngp';",
    browsers.length > 0 && "import {playwright} from '@vitest/browser-playwright';",
    `import {${vitestImports}${usesTestType ? ', type ViteUserConfig' : ''}} from 'vitest/config';`,
  ]
    .filter(Boolean)
    .join('\n');

  if (!nx) {
    return (
      `${imports}\n\n` +
      `// The unit tests of ${projects[0].name}. Written by \`ng g @push-based/vite-plugin-ngp:convert\` from what\n` +
      `// the \`${input.old?.name}\` target in angular.json ${input.old?.kept ? 'says' : 'said'}.\n` +
      `export default defineConfig(${config});\n`
    );
  }
  return (
    `${imports}\n\n` +
    `// One config for the unit tests of every project. Written by\n` +
    `// \`nx g @push-based/vite-plugin-ngp:convert\` from what each project's unit-test target said. Nx runs\n` +
    `// Vitest with TEST_PROJECT set to the folder of the project under test.\n` +
    `const workspace = import.meta.dirname;\n` +
    `const project = process.env['TEST_PROJECT'];\n` +
    `if (!project) {\n  throw new Error('Run the tests through Nx: nx test <project>');\n}\n` +
    `const root = join(workspace, project);\n\n` +
    (usesTestType ? `type Test = NonNullable<ViteUserConfig['test']>;\n\n` : '') +
    table +
    `export default defineConfig(${config});\n` +
    renderRecord(projects, common)
  );
}

/** The setup file: TestBed, with the providers of the target's `providersFile` when it has one. */
export function renderSetup(file: string, providersFile: string | undefined): string {
  const head = `// Starts TestBed once and resets it around every test, as the unit-test builder did.\nimport {setupTestBed} from '@push-based/vite-plugin-ngp/testing';\n`;
  if (!providersFile) {
    return `${head}\nsetupTestBed();\n`;
  }
  const relative = path.relative(path.dirname(file), providersFile).replace(/\.[cm]?ts$/, '');
  return `${head}import providers from ${quote(relative.startsWith('.') ? relative : `./${relative}`)};\n\nsetupTestBed({providers});\n`;
}
