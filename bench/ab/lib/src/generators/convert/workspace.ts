// What the generator reads of a workspace: its projects and their targets, from an Nx workspace's
// project.json files and nx.json, or from an Angular CLI workspace's angular.json. Both become one
// model, so the conversion itself doesn't care which it came from.

import * as path from 'node:path/posix';
import {parseJson} from '../json.js';

/**
 * The files of a workspace, as Nx's tree and the Angular CLI's both offer them. Every path is
 * relative to the workspace root, with forward slashes.
 */
export interface Host {
  read(file: string): string | undefined;
  write(file: string, content: string): void;
  exists(file: string): boolean;
  /** The names of a directory's entries. */
  children(dir: string): string[];
  isFile(file: string): boolean;
}

export type Options = Record<string, unknown>;

export interface Target {
  /** `executor` in Nx, `builder` in angular.json. */
  executor?: string;
  options?: Options;
  configurations?: Record<string, Options>;
  defaultConfiguration?: string;
  inputs?: unknown[];
  outputs?: unknown[];
  dependsOn?: unknown[];
  cache?: boolean;
  parallelism?: boolean;
  /** Nx's mark of a target that doesn't end, such as a dev server. */
  continuous?: boolean;
}

export interface Project {
  name: string;
  /** The project's folder, `''` for the workspace root. */
  root: string;
  sourceRoot: string;
  /** The file its targets are written in. */
  file: string;
  /** Where the targets object is in that file. */
  targetsPath: string[];
  targets: Record<string, Target>;
  /** The project's `i18n` block, as angular.json and project.json both hold it. */
  i18n?: unknown;
}

export interface Workspace {
  kind: 'nx' | 'angular';
  projects: Project[];
  /** nx.json's `targetDefaults`. Empty in an Angular CLI workspace. */
  targetDefaults: Record<string, Target>;
  /** nx.json's `namedInputs`. */
  namedInputs: Record<string, unknown>;
  /**
   * Names of targets that projects get from somewhere other than a project.json: a package.json's
   * scripts or its `nx.targets`, or a plugin in nx.json that infers them. The generator can't
   * read those targets, and nx.json's default for such a name is theirs too.
   */
  unseenTargets: Set<string>;
  /**
   * Plugins in nx.json the generator doesn't know. One of them may infer a target of any name, so
   * with one registered no default in nx.json is the generator's to take.
   */
  unknownPlugins: string[];
  /**
   * Keys of nx.json's `targetDefaults` the generator doesn't read: a list of entries with filters,
   * or a pattern such as `test*`.
   */
  unreadDefaults: {key: string; why: string}[];
  /**
   * Whether a plugin in nx.json loads every `vitest.config.*` it finds to infer targets. The
   * generator's root config only loads for one project at a time, so it needs another name there.
   */
  readsVitestConfigs: boolean;
  /** Whether a plugin of Nx infers targets from each project's Vite config. */
  readsViteConfigs: boolean;
}

const UNIT_TEST = new Set(['@angular/build:unit-test', '@nx/angular:unit-test']);

export function isUnitTest(target: Target | undefined): boolean {
  return target?.executor !== undefined && UNIT_TEST.has(target.executor);
}

/** A `nx:run-commands` target that runs Vitest: what the generator writes. */
export function isVitestCommand(target: Target | undefined): boolean {
  return target?.executor === 'nx:run-commands' && /^vitest\b/.test(String(target.options?.['command'] ?? ''));
}

export function readJson<T>(host: Host, file: string): T | undefined {
  const text = host.read(file);
  return text === undefined ? undefined : parseJson<T>(text, file);
}

/** Output folders at the workspace root. Further down, a folder of that name can be a project. */
const OUTPUT = new Set(['dist', 'tmp', 'coverage']);

/** Every file called `name` below `dir`, leaving out dependencies, the root's output and dot folders. */
function filesNamed(host: Host, name: string, dir = '', found: string[] = []): string[] {
  for (const entry of host.children(dir).sort()) {
    const file = path.join(dir, entry);
    if (host.isFile(file)) {
      if (entry === name) {
        found.push(file);
      }
    } else if (!entry.startsWith('.') && entry !== 'node_modules' && !(dir === '' && OUTPUT.has(entry))) {
      filesNamed(host, name, file, found);
    }
  }
  return found;
}

/** Whether a file with one of these extensions is anywhere a `filesNamed` looks. */
export function hasFile(host: Host, extensions: ReadonlySet<string>, dir = ''): boolean {
  return host.children(dir).some((entry) => {
    const file = path.join(dir, entry);
    return host.isFile(file)
      ? extensions.has(path.extname(entry))
      : !entry.startsWith('.') && entry !== 'node_modules' && !(dir === '' && OUTPUT.has(entry)) && hasFile(host, extensions, file);
  });
}

interface ProjectJson {
  name?: string;
  sourceRoot?: string;
  targets?: Record<string, Target>;
  i18n?: unknown;
}

interface ProjectPackageJson {
  name?: string;
  scripts?: Record<string, string>;
  nx?: {targets?: Record<string, unknown>};
  workspaces?: string[] | {packages?: string[]};
}

/**
 * A glob as a pattern: `*`, `**`, `?` and `{a,b}`. Nothing for a glob with more in it, which the
 * caller then has to take for one that matches.
 */
export function globPattern(glob: string): RegExp | undefined {
  const clean = glob.replace(/^\.\//, '').replace(/\/$/, '');
  if (/[[\]()!]/.test(clean) || /\{[^}]*\{/.test(clean)) {
    return undefined;
  }
  const source = clean
    .split('/')
    .map((part) =>
      part === '**'
        ? '.*'
        : part
            .replace(/[.+^$|\\]/g, '\\$&')
            .replaceAll('*', '[^/]*')
            .replaceAll('?', '[^/]')
            .replace(/\{([^}]*)\}/g, (_, list: string) => `(?:${list.replaceAll(',', '|')})`),
    )
    .join('/');
  try {
    return new RegExp(`^${source}$`);
  } catch {
    return undefined;
  }
}

/**
 * The globs that say where the package manager's packages are: package.json's `workspaces`,
 * lerna.json's `packages` and pnpm-workspace.yaml's. Nothing when a file names packages in a way
 * this can't read: every package.json is then taken for a package.
 */
function packageGlobs(host: Host, rootPackage: ProjectPackageJson | undefined): string[] | undefined {
  const globs: string[] = Array.isArray(rootPackage?.workspaces) ? rootPackage.workspaces : (rootPackage?.workspaces?.packages ?? []);
  try {
    globs.push(...(readJson<{packages?: string[]}>(host, 'lerna.json')?.packages ?? []));
  } catch {
    return undefined;
  }
  // pnpm-workspace.yaml without a YAML parser: `packages:` and its list, in block or flow form.
  const lines = (host.read('pnpm-workspace.yaml') ?? '').split(/\r?\n/);
  const at = lines.findIndex((line) => /^(['"]?)packages\1\s*:/.test(line));
  if (at >= 0) {
    const unquote = (item: string): string => item.trim().replace(/^(['"])(.*)\1$/, '$2');
    const rest = lines[at].slice(lines[at].indexOf(':') + 1).replace(/\s#.*$/, '').trim();
    const found: string[] = [];
    if (rest.startsWith('[')) {
      const flow = [rest, ...lines.slice(at + 1)].join('\n');
      const end = flow.indexOf(']');
      if (end < 0) {
        return undefined;
      }
      found.push(...flow.slice(1, end).split(/[,\n]/).map((item) => unquote(item.replace(/\s#.*$/, ''))).filter(Boolean));
    } else if (rest === '') {
      for (const line of lines.slice(at + 1)) {
        const item = /^\s*-\s+(.*)$/.exec(line);
        if (item) {
          found.push(unquote(/^(['"]).*?\1/.exec(item[1].trim())?.[0] ?? item[1].replace(/\s#.*$/, '')));
        } else if (line.trim() !== '' && !line.trim().startsWith('#')) {
          break;
        }
      }
    }
    if (found.length === 0) {
      return undefined;
    }
    globs.push(...found);
  }
  return globs;
}

/** Whether a folder is one of the package manager's packages: `libs/*`, `packages/**`, `!libs/old`. */
function inWorkspaces(globs: string[] | undefined): (dir: string) => boolean {
  if (globs === undefined) {
    return () => true;
  }
  const included = globs.filter((glob) => !glob.startsWith('!')).map(globPattern);
  // An exclusion that can't be read excludes nothing: a folder too many is a package, never one too few.
  const excluded = globs.filter((glob) => glob.startsWith('!')).map((glob) => globPattern(glob.slice(1)));
  return (dir) => included.some((glob) => glob === undefined || glob.test(dir)) && !excluded.some((glob) => glob?.test(dir));
}

/** Nx's plugins that infer a test target, and the option of each that names it. `test` when unset. */
const TEST_PLUGINS: Record<string, string> = {
  '@nx/detox/plugin': 'testTargetName',
  '@nx/gradle': 'testTargetName',
  '@nx/jest/plugin': 'targetName',
  '@nx/vite/plugin': 'testTargetName',
  '@nx/vitest': 'testTargetName',
  '@nx/vitest/plugin': 'testTargetName',
};

/** Nx's plugins that infer targets with names of their own, all of them options, and none a test target. */
const OTHER_PLUGINS = new Set([
  '@nx/cypress/plugin',
  '@nx/docker',
  '@nx/eslint/plugin',
  '@nx/expo/plugin',
  '@nx/js/typescript',
  '@nx/next/plugin',
  '@nx/nuxt/plugin',
  '@nx/playwright/plugin',
  '@nx/react-native/plugin',
  '@nx/react/router-plugin',
  '@nx/remix/plugin',
  '@nx/rollup/plugin',
  '@nx/rsbuild/plugin',
  '@nx/rspack/plugin',
  '@nx/storybook/plugin',
  '@nx/webpack/plugin',
]);

interface AngularJson {
  projects?: Record<string, {root?: string; sourceRoot?: string; i18n?: unknown; architect?: Record<string, AngularTarget>; targets?: Record<string, AngularTarget>}>;
}

type AngularTarget = Target & {builder?: string};

interface NxJson {
  targetDefaults?: Record<string, Target | Target[]>;
  namedInputs?: Record<string, unknown>;
  plugins?: (string | {plugin?: string; options?: Record<string, unknown>})[];
}

function clean(dir: string): string {
  const normal = path.normalize(dir).replace(/\/$/, '');
  return normal === '.' ? '' : normal;
}

export function readNxWorkspace(host: Host): Workspace {
  const nx = readJson<NxJson>(host, 'nx.json') ?? {};
  const packageOf = (root: string): ProjectPackageJson | undefined => {
    try {
      return readJson<ProjectPackageJson>(host, path.join(root, 'package.json'));
    } catch {
      return undefined;
    }
  };
  const projects = filesNamed(host, 'project.json').map((file): Project => {
    const json = readJson<ProjectJson>(host, file)!;
    const root = clean(path.dirname(file));
    return {
      // As Nx names a project: project.json's name, the package's, then the folder's.
      name: json.name ?? packageOf(root)?.name ?? (path.basename(root) || 'root'),
      root,
      sourceRoot: clean(json.sourceRoot ?? path.join(root, 'src')),
      file,
      targetsPath: ['targets'],
      targets: json.targets ?? {},
      i18n: json.i18n,
    };
  });

  // A package.json is a project of its own where the package manager's workspaces name its folder.
  const rootPackage = packageOf('');
  const globs = packageGlobs(host, rootPackage);
  const isPackage = inWorkspaces(globs);

  const unseenTargets = new Set<string>();
  const unknownPlugins: string[] = [];
  for (const file of filesNamed(host, 'package.json')) {
    const root = clean(path.dirname(file));
    const project = projects.find((p) => p.root === root);
    const json = packageOf(root);
    // The root package.json is a project only when it says so, or beside a project.json. Any
    // other is one beside a project.json or in the package manager's workspaces.
    if (!json || (root === '' ? !json.nx && !project : !project && !isPackage(root))) {
      continue;
    }
    for (const name of [...Object.keys(json.scripts ?? {}), ...Object.keys(json.nx?.targets ?? {})]) {
      if (!project?.targets[name]) {
        unseenTargets.add(name);
      }
    }
  }
  // Nx reads the projects of an angular.json too. Their targets get nx.json's defaults, and the generator's Nx side doesn't convert them.
  if (host.exists('angular.json')) {
    for (const project of readAngularWorkspace(host).projects) {
      for (const name of Object.keys(project.targets)) {
        unseenTargets.add(name);
      }
    }
  }
  for (const entry of nx.plugins ?? []) {
    const plugin = typeof entry === 'string' ? entry : entry.plugin;
    const options = typeof entry === 'string' ? {} : (entry.options ?? {});
    for (const value of Object.values(options)) {
      if (typeof value === 'string') {
        unseenTargets.add(value);
      }
    }
    const option = plugin === undefined ? undefined : TEST_PLUGINS[plugin];
    if (option !== undefined && options[option] === undefined) {
      unseenTargets.add('test');
    }
    if (plugin !== undefined && option === undefined && !OTHER_PLUGINS.has(plugin)) {
      unknownPlugins.push(plugin);
    }
  }
  // Nx 23 takes a list of entries, each with a filter, where a default was one object. A key can also be a pattern.
  const targetDefaults: Record<string, Target> = {};
  const unreadDefaults: Workspace['unreadDefaults'] = [];
  for (const [key, value] of Object.entries(nx.targetDefaults ?? {})) {
    if (Array.isArray(value)) {
      unreadDefaults.push({key, why: 'is a list of entries'});
    } else if (/[*?{[]/.test(key) && !key.includes(':')) {
      unreadDefaults.push({key, why: 'is a pattern'});
    } else {
      targetDefaults[key] = value;
    }
  }
  const readsVitestConfigs = (nx.plugins ?? []).some((entry) => ['@nx/vitest', '@nx/vitest/plugin', '@nx/vite/plugin'].includes((typeof entry === 'string' ? entry : entry.plugin) ?? ''));
  const readsViteConfigs = (nx.plugins ?? []).some((entry) => (typeof entry === 'string' ? entry : entry.plugin) === '@nx/vite/plugin');
  return {kind: 'nx', projects, targetDefaults, namedInputs: nx.namedInputs ?? {}, unseenTargets, unknownPlugins, unreadDefaults, readsVitestConfigs, readsViteConfigs};
}

export function readAngularWorkspace(host: Host): Workspace {
  const json = readJson<AngularJson>(host, 'angular.json') ?? {};
  const projects = Object.entries(json.projects ?? {}).map(([name, project]): Project => {
    const key = project.architect ? 'architect' : 'targets';
    const root = clean(project.root ?? '');
    const targets = Object.fromEntries(
      Object.entries(project[key] ?? {}).map(([target, {builder, ...rest}]) => [target, {...rest, executor: rest.executor ?? builder}]),
    );
    return {name, root, sourceRoot: clean(project.sourceRoot ?? path.join(root, 'src')), file: 'angular.json', targetsPath: ['projects', name, key], targets, i18n: project.i18n};
  });
  return {kind: 'angular', projects, targetDefaults: {}, namedInputs: {}, unseenTargets: new Set(), unknownPlugins: [], unreadDefaults: [], readsVitestConfigs: false, readsViteConfigs: false};
}

/** nx.json's default for a target: the one under its executor, else the one under its name. */
export function targetDefault(workspace: Workspace, name: string, target: Target): Target | undefined {
  const byExecutor = target.executor === undefined ? undefined : workspace.targetDefaults[target.executor];
  if (byExecutor) {
    return byExecutor;
  }
  const byName = workspace.targetDefaults[name];
  // Nx doesn't give a default written for one executor to a target that names another.
  return byName && (byName.executor === undefined || target.executor === undefined || byName.executor === target.executor) ? byName : undefined;
}

/** A default in nx.json that Nx gives a target of this name or executor, in a shape the generator doesn't read. */
export function unreadDefault(workspace: Workspace, names: string[], executor: string | undefined): Workspace['unreadDefaults'][number] | undefined {
  return workspace.unreadDefaults.find(({key, why}) => {
    if (why !== 'is a pattern') {
      return names.includes(key) || key === executor;
    }
    const pattern = globPattern(key);
    return names.some((name) => pattern === undefined || pattern.test(name));
  });
}

/** A project's target as Nx runs it: its own definition over nx.json's default for it. */
export function resolveTarget(workspace: Workspace, project: Project, name: string): Target | undefined {
  const own = project.targets[name];
  if (!own) {
    return undefined;
  }
  const defaults = targetDefault(workspace, name, own);
  if (!defaults) {
    return own;
  }
  const configurations = Object.fromEntries(
    [...new Set([...Object.keys(defaults.configurations ?? {}), ...Object.keys(own.configurations ?? {})])].map((c) => [
      c,
      {...defaults.configurations?.[c], ...own.configurations?.[c]},
    ]),
  );
  return {...defaults, ...own, options: {...defaults.options, ...own.options}, configurations};
}

/** Nx's tokens in an option's strings: `{projectRoot}`, `{projectName}` and `{workspaceRoot}`. */
export function interpolate<T>(value: T, project: Project): T {
  if (typeof value === 'string') {
    const text = value
      .replaceAll('{projectRoot}', project.root || '.')
      .replaceAll('{projectName}', project.name)
      .replace(/\{workspaceRoot\}\/?/g, '');
    return text as T;
  }
  if (Array.isArray(value)) {
    return value.map((item) => interpolate(item as unknown, project)) as T;
  }
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, interpolate(v, project)])) as T;
  }
  return value;
}

/** A target's options with a configuration's on top: `name`, or its `defaultConfiguration`. */
export function targetOptions(target: Target, project: Project, configuration = target.defaultConfiguration): Options {
  const layers = (configuration ?? '').split(',').filter(Boolean).map((name) => target.configurations?.[name.trim()] ?? {});
  return interpolate(Object.assign({}, target.options, ...layers), project);
}

/**
 * The target a `project:target:configuration` string names, with its options. Both project and
 * target may be left out, as in the `::development` the unit-test builder defaults to.
 */
export function findTarget(workspace: Workspace, from: Project, specifier: string): {target: Target; options: Options} | undefined {
  const [projectName, targetName, configuration] = specifier.split(':');
  const project = projectName ? workspace.projects.find((p) => p.name === projectName) : from;
  const name = targetName || 'build';
  // A build that was converted keeps what it was under `<name>-legacy`.
  const target = project && [name, `${name}-legacy`].map((n) => resolveTarget(workspace, project, n)).find((t) => t && !isVitestCommand(t) && t.executor !== 'nx:run-commands');
  return target && project ? {target, options: targetOptions(target, project, configuration || undefined)} : undefined;
}
