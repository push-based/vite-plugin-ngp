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
   * Whether a plugin in nx.json loads every `vitest.config.*` it finds to infer targets. The
   * generator's root config only loads for one project at a time, so it needs another name there.
   */
  readsVitestConfigs: boolean;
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

const SKIPPED = new Set(['node_modules', 'dist', 'tmp', 'coverage']);

/** Every file called `name` below `dir`, leaving out dependencies, output and dot folders. */
function filesNamed(host: Host, name: string, dir = '', found: string[] = []): string[] {
  for (const entry of host.children(dir).sort()) {
    const file = path.join(dir, entry);
    if (host.isFile(file)) {
      if (entry === name) {
        found.push(file);
      }
    } else if (!entry.startsWith('.') && !SKIPPED.has(entry)) {
      filesNamed(host, name, file, found);
    }
  }
  return found;
}

interface ProjectJson {
  name?: string;
  sourceRoot?: string;
  targets?: Record<string, Target>;
}

interface ProjectPackageJson {
  name?: string;
  scripts?: Record<string, string>;
  nx?: {targets?: Record<string, unknown>};
  workspaces?: string[] | {packages?: string[]};
}

/** The folders a package manager's workspace globs name: `libs/*`, `packages/**`, `!libs/old`. */
function inWorkspaces(globs: string[]): (dir: string) => boolean {
  const matcher = (glob: string): RegExp =>
    new RegExp(
      `^${glob
        .replace(/^\.\//, '')
        .replace(/\/$/, '')
        .split('/')
        .map((part) => (part === '**' ? '.*' : part.replace(/[.+^${}()|[\]\\]/g, '\\$&').replaceAll('*', '[^/]*')))
        .join('/')}$`,
    );
  const included = globs.filter((glob) => !glob.startsWith('!')).map(matcher);
  const excluded = globs.filter((glob) => glob.startsWith('!')).map((glob) => matcher(glob.slice(1)));
  return (dir) => included.some((glob) => glob.test(dir)) && !excluded.some((glob) => glob.test(dir));
}

/** Nx's plugins that infer a test target, and the option of each that names it. `test` when unset. */
const TEST_PLUGINS: Record<string, string> = {
  '@nx/jest/plugin': 'targetName',
  '@nx/vite/plugin': 'testTargetName',
  '@nx/vitest': 'testTargetName',
  '@nx/vitest/plugin': 'testTargetName',
};

interface AngularJson {
  projects?: Record<string, {root?: string; sourceRoot?: string; architect?: Record<string, AngularTarget>; targets?: Record<string, AngularTarget>}>;
}

type AngularTarget = Target & {builder?: string};

interface NxJson {
  targetDefaults?: Record<string, Target>;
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
    };
  });

  // A package.json is a project of its own where the package manager's workspaces name its folder.
  const rootPackage = packageOf('');
  const globs = [
    ...(Array.isArray(rootPackage?.workspaces) ? rootPackage.workspaces : (rootPackage?.workspaces?.packages ?? [])),
    // pnpm-workspace.yaml's `packages:` list, read without a YAML parser: one quoted or bare glob a line.
    ...[...(/^packages:\s*\n((?:[ \t]+-.*\n?|[ \t]*#.*\n?|[ \t]*\n)*)/m.exec(host.read('pnpm-workspace.yaml') ?? '')?.[1] ?? '').matchAll(/^[ \t]+-[ \t]*['"]?([^'"#\n]+?)['"]?[ \t]*(?:#.*)?$/gm)].map((match) => match[1]),
  ];
  const isPackage = inWorkspaces(globs);

  const unseenTargets = new Set<string>();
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
  }
  const readsVitestConfigs = (nx.plugins ?? []).some((entry) => ['@nx/vitest', '@nx/vitest/plugin', '@nx/vite/plugin'].includes((typeof entry === 'string' ? entry : entry.plugin) ?? ''));
  return {kind: 'nx', projects, targetDefaults: nx.targetDefaults ?? {}, namedInputs: nx.namedInputs ?? {}, unseenTargets, readsVitestConfigs};
}

export function readAngularWorkspace(host: Host): Workspace {
  const json = readJson<AngularJson>(host, 'angular.json') ?? {};
  const projects = Object.entries(json.projects ?? {}).map(([name, project]): Project => {
    const key = project.architect ? 'architect' : 'targets';
    const root = clean(project.root ?? '');
    const targets = Object.fromEntries(
      Object.entries(project[key] ?? {}).map(([target, {builder, ...rest}]) => [target, {...rest, executor: rest.executor ?? builder}]),
    );
    return {name, root, sourceRoot: clean(project.sourceRoot ?? path.join(root, 'src')), file: 'angular.json', targetsPath: ['projects', name, key], targets};
  });
  return {kind: 'angular', projects, targetDefaults: {}, namedInputs: {}, unseenTargets: new Set(), readsVitestConfigs: false};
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
