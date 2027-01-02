// The `convert` generator, without Nx or the Angular CLI in it: it reads a workspace through a
// `Host`, moves the unit-test targets it can to Vitest with the plugin and the build and dev-server
// targets to Vite, and says what it did. `nx.ts` and `ng.ts` give it each tool's tree.

import * as path from 'node:path/posix';
import {copyProperty, insertProperty, parseJson, removeProperty, renameProperty, setProperty} from '../json.js';
import {type ConfigProject, SHARED, allSettings, commonSettings, configSource, fromRecord, isConfigOf, ownSettings, readRecord, renderConfig, renderOwn, renderSetup, withoutRecord} from './render.js';
import {type BuildPlan, SCRIPTS_FOLDER, buildKind, isDevServer, namesTarget, otherBuild, planApp, planLibrary} from './build.js';
import {type Plan, type Ref, type Settings, planUnitTest, toRef} from './unit-test.js';
import {isViteConfigOf, pageBase, renderIndexHtml, renderViteConfig} from './vite-config.js';
import {type Host, type Options, type Project, type Target, type Workspace, hasFile, isUnitTest, readAngularWorkspace, readNxWorkspace, resolveTarget, targetDefault, targetOptions, unreadDefault} from './workspace.js';

export interface ConvertOptions {
  /** The projects to convert, by name: one, several, or a comma-separated list. All of them when left out. */
  project?: string | string[];
  /** Keeps each old target beside the new one, as `<name>-legacy`. Left out, the old target is deleted. */
  keepLegacy?: boolean;
  /**
   * The kinds of target to convert: `test`, `build`, or both with a comma between. `build` is a build
   * target and the dev-server target that serves it. Both kinds when left out.
   */
  targets?: string | string[];
}

/** The versions the generator writes into package.json for what a workspace doesn't have yet. */
export interface Versions {
  /** This package's own version. */
  plugin: string;
  vite: string;
  vitest: string;
  jsdom: string;
  playwright: string;
  /** sass-embedded, for a workspace with Sass that has had its compiler from Angular's builder. */
  sass: string;
  /** rolldown-plugin-dts, which a library build flattens declarations with. */
  dts: string;
  /** Whether this release of the plugin builds libraries: its `library` option. */
  library: boolean;
}

export interface Report {
  /** What to print. */
  lines: string[];
  converted: number;
  skipped: number;
  /** Whether package.json got new dependencies, which then need an install. */
  install: boolean;
}

interface Candidate {
  project: Project;
  /** The target's name, such as `test`. */
  name: string;
  /** What the unit-test target is called where it's kept: `test-legacy`. */
  legacy: string;
  /** Whether an earlier run converted it already. */
  done: boolean;
  /** The unit-test target, merged with nx.json's default. */
  target: Target;
  plan: Plan;
}

/** A project an earlier run converted, whose old target was deleted then or since: nothing is left to read what it said from. */
interface Earlier {
  project: Project;
  /** The target that runs Vitest. An Angular CLI project has none. */
  name?: string;
}

/** What a script of an Angular CLI workspace runs for one project. */
interface Run {
  project: Project;
  /** The target it had, where the generator still knows. */
  name?: string;
  /** The old target, where it's still in angular.json. */
  legacy?: string;
  /** Whether it runs once where `ng test` would watch. */
  once: boolean;
}

interface PackageJson {
  scripts?: Record<string, string>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
}

/** What both conversions work with: the workspace as it was read, and the files as they will be written. */
interface Context {
  host: Host;
  kind: Workspace['kind'];
  workspace: Workspace;
  pkg: PackageJson;
  /** Every package package.json listed before the run. */
  installed: ReadonlySet<string>;
  keep: boolean;
  /** The projects that were asked for. Empty for all of them. */
  wanted: string[];
  versions: Versions;
  /** Writes a file, unless it says the same already. */
  write(file: string, content: string): void;
  /** Changes a JSON file as text. Every change to one file lands in one write. */
  edit(file: string, change: (text: string) => string): void;
  /** Sets a script in package.json. */
  script(name: string, command: string): void;
  /** Adds a package to package.json's devDependencies, unless the workspace has it. */
  want(name: string, version: string): void;
  /** Moves a package package.json has to another version. */
  upgrade(where: 'dependencies' | 'devDependencies', name: string, version: string, was: string): void;
}

const SASS: ReadonlySet<string> = new Set(['.scss', '.sass']);

/**
 * Adds a Sass compiler to a workspace that has Sass, and that had its compiler from Angular's
 * builder: `ng new --style=scss` puts none in package.json. Of the two Vite takes, the faster one.
 * `inline` is what the converted projects write inline styles in.
 */
function wantSass({host, installed, versions, want}: Context, inline: string[]): void {
  if (!installed.has('sass') && !installed.has('sass-embedded') && (inline.some((language) => SASS.has(`.${language}`)) || hasFile(host, SASS))) {
    want('sass-embedded', versions.sass);
  }
}

/** What one of the two conversions did, as the report says it. */
interface Part {
  converted: number;
  skipped: number;
  /** The projects it had a target of to convert in this run, and those an earlier run converted. */
  now: Set<string>;
  before: Set<string>;
  /** `Converted …`, and a line for each group of projects. */
  done: string[];
  /** What it has to say about a file it left as it was. */
  info: string[];
  /** Why each target it left stays. */
  left: {project: Project; message: string}[];
  notes: {project: Project; message: string}[];
  generalNotes: string[];
  /** What goes after the notes. */
  trailing: string[];
  /** How to run what it converted. */
  run?: string;
  /** What to say when it had nothing to convert. */
  nothing?: string;
  /** Whether it converts the target `name` of `project` in this run. */
  converts(project: Project, name: string): boolean;
}

const CONFIG_NAMES = ['ts', 'mts', 'cts', 'js', 'mjs', 'cjs'].map((ext) => `vitest.config.${ext}`);
const VITE_CONFIG_NAMES = ['ts', 'mts', 'cts', 'js', 'mjs', 'cjs'].map((ext) => `vite.config.${ext}`);
/** The packages that share Vitest's version. `@vitest/eslint-plugin` and others have versions of their own. */
const WITH_VITEST = new Set(['vitest', ...['browser', 'browser-playwright', 'browser-preview', 'browser-webdriverio', 'coverage-istanbul', 'coverage-v8', 'ui', 'web-worker'].map((name) => `@vitest/${name}`)]);
/** What every config the generator writes says of itself. */
const MARKER = '@push-based/vite-plugin-ngp:convert';
/** What a target says about when it runs and what it leaves behind. The new target says the same. */
const RUNS = ['cache', 'dependsOn', 'inputs', 'outputs', 'parallelism'] as const;
/** What Nx takes each for when a target doesn't say. Inputs have no such value: the generator always writes them. */
const UNSAID: Record<string, unknown> = {cache: false, dependsOn: [], outputs: [], parallelism: true};
/** Packages an old target's inputs named for its builder, which the new target doesn't run. */
const BUILDERS = new Set(['@angular/build', '@angular-devkit/build-angular', '@angular/cli', '@nx/angular']);

/** A target's five, so that two targets Nx runs the same way compare equal. */
function runs(target: Record<string, unknown>): string {
  return JSON.stringify([target['cache'] ?? false, target['dependsOn'] ?? [], target['inputs'] ?? null, target['outputs'] ?? [], target['parallelism'] ?? true]);
}

/**
 * The target the generator writes: a command that runs for the project `TEST_PROJECT` names, which is what its
 * config reads. The command itself is the reader's to change, `npx vitest run` or a script that calls Vitest: a
 * target that still names the project still runs the config. A Vitest command that names none is the workspace's own.
 */
function isOurs(target: Target | undefined): boolean {
  const command = String(target?.options?.['command'] ?? '');
  const named = (target?.options?.['env'] as Options | undefined)?.['TEST_PROJECT'] !== undefined || /\bTEST_PROJECT=/.test(command);
  return target?.executor === 'nx:run-commands' && named;
}

/**
 * A TypeScript file without what a formatter decides: blanks, the kind of quote, brackets around
 * an expression, trailing commas and semicolons. What a string or a comment says stays as it is.
 */
function unformatted(text: string): string {
  let out = '';
  for (let at = 0; at < text.length; ) {
    const ch = text[at];
    if (ch === '/' && (text[at + 1] === '/' || text[at + 1] === '*')) {
      const end = text[at + 1] === '/' ? text.indexOf('\n', at) : text.indexOf('*/', at + 2) + 2;
      const stop = end < at + 2 ? text.length : end;
      out += `${text.slice(at, stop).trimEnd()}\n`;
      at = stop;
    } else if (ch === "'" || ch === '"' || ch === '`') {
      let end = at + 1;
      while (end < text.length && text[end] !== ch) {
        end += text[end] === '\\' ? 2 : 1;
      }
      // A quote inside needs its backslash under one kind of quote and not under the other.
      out += `'${text.slice(at + 1, end).replace(/\\(['"])/g, '$1')}'`;
      at = end + 1;
    } else {
      if ((ch === '}' || ch === ']') && out.endsWith(',')) {
        out = out.slice(0, -1);
      }
      if (!/[\s();]/.test(ch) && !(ch === ',' && out.endsWith(','))) {
        out += ch;
      }
      at++;
    }
  }
  return out;
}

/**
 * Whether two TypeScript files say the same, whatever a formatter made of one: Prettier on a
 * commit hook, or the Angular CLI on what a schematic writes.
 */
function sameCode(a: string | undefined, b: string): boolean {
  return a !== undefined && (a === b || unformatted(a) === unformatted(b));
}

/** A script's `--root` for a project: nothing for the one at the workspace root. */
function rootFlag(project: Project): string {
  return project.root ? ` --root ${/^[\w./@-]+$/.test(project.root) ? project.root : JSON.stringify(project.root)}` : '';
}

function key(project: Project): string {
  return project.root || '.';
}

function names(option: ConvertOptions['project']): string[] {
  return [option ?? []].flat().flatMap((name) => name.split(',')).map((name) => name.trim()).filter(Boolean);
}

/** The file of a ref, from the workspace root. */
function fileOf(project: Project, ref: Ref): string {
  const at = ref.indexOf(':');
  return ref.startsWith('project:') ? path.join(project.root, ref.slice(at + 1)) : ref.slice(at + 1);
}

/** A project's unit-test target: one to convert, or one an earlier run converted. And the projects converted with nothing of the kind left. */
function candidates(host: Host, workspace: Workspace, installed: ReadonlySet<string>): {found: Candidate[]; extra: Map<Project, string[]>; earlier: Earlier[]} {
  const found: Candidate[] = [];
  const extra = new Map<Project, string[]>();
  const earlier: Earlier[] = [];
  for (const project of workspace.projects) {
    const targets = Object.keys(project.targets)
      .map((name) => ({name, target: resolveTarget(workspace, project, name)!}))
      .filter(({target}) => isUnitTest(target))
      // `test` ahead of any other, then by name.
      .sort((a, b) => Number(b.name === 'test') - Number(a.name === 'test') || (a.name < b.name ? -1 : 1));
    const usable = targets.flatMap(({name, target}): Candidate[] => {
      const base = name.endsWith('-legacy') ? name.slice(0, -'-legacy'.length) : undefined;
      const now = base === undefined ? undefined : resolveTarget(workspace, project, base);
      // In an Nx workspace the new target sits where the old one was. angular.json has none.
      const done = base !== undefined && (workspace.kind === 'nx' ? isOurs(now) : now === undefined);
      if (base !== undefined && !done) {
        return [];
      }
      return [{project, name: base ?? name, legacy: base === undefined ? `${name}-legacy` : name, done, target, plan: planUnitTest(host, workspace, project, target, installed)}];
    });
    const done = usable.find((c) => c.done);
    // Without the old target, what shows a conversion is what it wrote: in an Nx workspace a target that
    // runs the generator's command, in an Angular CLI one the config in the project's folder.
    const ran = workspace.kind === 'nx' ? Object.keys(project.targets).find((name) => isOurs(resolveTarget(workspace, project, name))) : undefined;
    // A config whose target is back in angular.json is left from a conversion that was undone.
    const config = workspace.kind === 'angular' ? host.read(path.join(project.root, 'vitest.config.mts')) : undefined;
    const written = isConfigOf(config, project.name) && project.targets[configSource(config) ?? ''] === undefined;
    if (!done && (ran !== undefined || written)) {
      // Another target that runs the builder there stays as it is, as it did in that run.
      earlier.push({project, name: ran});
      continue;
    }
    // A project has one set of settings: the target an earlier run converted, or the first.
    const chosen = done ?? usable[0];
    if (chosen) {
      found.push(chosen);
      if (usable.length > 1) {
        extra.set(project, usable.filter((c) => c !== chosen).map((c) => c.name));
      }
    }
  }
  return {found, extra, earlier};
}

/** Where a project's own setup file goes: the first of two names that's free, or that the generator wrote. */
function ownSetupFile(host: Host, project: Project, providersFile: string | undefined, done: boolean): string | undefined {
  const files = ['test-setup.ts', 'test-setup.testbed.ts'].map((name) => path.join(project.sourceRoot, name));
  const written = files.find((file) => sameCode(host.read(file), renderSetup(file, providersFile)));
  // After an earlier run the file may have been edited: it's the one that still starts TestBed the plugin's way.
  const edited = done ? files.find((file) => host.read(file)?.includes('@push-based/vite-plugin-ngp/testing')) : undefined;
  return written ?? edited ?? files.find((file) => !host.exists(file));
}

function group(messages: {project: Project; message: string}[]): string[] {
  const byMessage = new Map<string, string[]>();
  for (const {project, message} of messages) {
    byMessage.set(message, [...(byMessage.get(message) ?? []), project.name]);
  }
  return [...byMessage].map(([message, projects]) => `  - ${projects.length > 4 ? `${projects.slice(0, 3).join(', ')} and ${projects.length - 3} more` : projects.join(', ')}: ${message}`);
}

/**
 * Converts the unit-test targets of a workspace. Nothing is written for a project whose target
 * says something the conversion can't carry over: the report names the project and the option.
 */
function convertTests(context: Context, {found, extra, earlier}: ReturnType<typeof candidates>): Part {
  const {host, kind, workspace, pkg, installed, keep, wanted, versions, write, edit} = context;
  const tool = kind === 'nx' ? 'nx' : 'ng';
  const selected = found.filter((c) => !c.done && (wanted.length === 0 || wanted.includes(c.project.name)));
  const old = found.filter((c) => c.done);
  const before = new Set([...old.map((c) => c.project.name), ...earlier.map((e) => e.project.name)]);

  const lines: string[] = [];
  // In an Nx workspace that keeps projects in angular.json, Nx reads those too. This generator's Nx side doesn't.
  const inAngularJson = kind === 'nx' && host.exists('angular.json') ? candidates(host, readAngularWorkspace(host), installed).found.filter((c) => !c.done && c.plan.problems.length === 0).length : 0;
  const elsewhere =
    inAngularJson > 0
      ? `angular.json has ${inAngularJson} unit-test target${inAngularJson === 1 ? '' : 's'}, which \`nx g\` doesn't convert: run \`ng g @push-based/vite-plugin-ngp:convert\` for ${inAngularJson === 1 ? 'it' : 'them'}.`
      : undefined;
  const part: Part = {converted: 0, skipped: 0, now: new Set(selected.map((c) => c.project.name)), before, done: [], info: lines, left: [], notes: [], generalNotes: [], trailing: elsewhere ? [elsewhere] : [], converts: () => false};
  if (selected.length === 0) {
    const asked = wanted.filter((name) => !before.has(name));
    return {
      ...part,
      nothing:
        old.length + earlier.length > 0 && asked.length === 0
          ? `Nothing to convert: ${wanted.length > 0 ? wanted.join(', ') : 'every unit-test target'} was converted before.`
          : `Nothing to convert: ${asked.length > 0 ? asked.join(', ') : 'the workspace'} has no target that runs @angular/build:unit-test or @nx/angular:unit-test.`,
    };
  }

  // What stops a project: its own target, a name that's taken, or a config that can't hold it.
  const problems = new Map<Candidate, string[]>(selected.map((c) => [c, [...c.plan.problems]]));
  const setups = new Map<Candidate, string>();
  for (const candidate of [...old, ...selected]) {
    const {project, plan, legacy, done} = candidate;
    const providers = plan.settings.providersFile ? fileOf(project, plan.settings.providersFile) : undefined;
    if (keep && !done && project.targets[legacy]) {
      problems.get(candidate)!.push(`it already has a target named ${legacy}`);
    }
    if (kind === 'angular' && !done) {
      const config = CONFIG_NAMES.map((name) => path.join(project.root, name)).find((file) => host.exists(file));
      const twin = selected.slice(0, selected.indexOf(candidate)).find((other) => other.project.root === project.root && problems.get(other)!.length === 0);
      if (config) {
        problems.get(candidate)!.push(`it already has a Vitest config, ${config}`);
      } else if (twin) {
        problems.get(candidate)!.push(`it shares its folder with ${twin.project.name}, and a folder holds one vitest.config.mts`);
      }
    }
    if (kind === 'nx' && !done) {
      // The old target's default, and what Nx will give the two targets that take its place.
      const unread = unreadDefault(workspace, keep ? [candidate.name, legacy] : [candidate.name], project.targets[candidate.name]?.executor) ?? unreadDefault(workspace, [], 'nx:run-commands');
      if (unread) {
        problems.get(candidate)!.push(`nx.json's default \`${unread.key}\` ${unread.why}, which the generator doesn't read, and Nx gives it to this target or to the one that takes its place`);
      }
    }
    if (kind === 'angular' || providers) {
      const file = ownSetupFile(host, project, providers, done);
      if (file) {
        setups.set(candidate, file);
      } else if (!done) {
        problems.get(candidate)!.push(`${path.join(project.sourceRoot, 'test-setup.ts')} and test-setup.testbed.ts are both taken`);
      }
    }
  }

  let able = selected.filter((c) => problems.get(c)!.length === 0);
  const refuse = (candidates: Candidate[], problem: string): void => {
    for (const candidate of candidates) {
      problems.get(candidate)!.push(problem);
    }
    able = able.filter((c) => problems.get(c)!.length === 0);
  };

  // An Nx workspace's one config: where it is, and whether the generator can still write it.
  // An earlier run's command says which file it wrote.
  const ranConfig = (kind === 'nx' ? [...old, ...earlier] : []).map(({project, name}) => / --config (\S+)/.exec(String(resolveTarget(workspace, project, name!)?.options?.['command']))?.[1] ?? 'vitest.config.mts')[0];
  // A root config that isn't the generator's is the workspace's own, and the generator writes beside it. So
  // it does where a plugin of Nx loads every vitest.config it finds: this one loads for one project at a time.
  const theirs = CONFIG_NAMES.some((name) => host.exists(name) && !host.read(name)?.includes(MARKER));
  const configFile = ranConfig ?? (theirs || workspace.readsVitestConfigs ? 'vitest.ngp.config.mts' : 'vitest.config.mts');
  const atConfig = kind === 'nx' ? host.read(configFile) : undefined;
  const inUse = old.length + earlier.length > 0;
  // A config of the generator's that no target runs is left from a conversion that was undone, and is written again.
  const existing = !inUse && atConfig?.includes(MARKER) ? undefined : atConfig;
  // What the config says for its projects: the lines at its end have it, and they say it for the projects without an old target.
  const record = existing === undefined ? undefined : readRecord(existing);
  const recorded: ConfigProject[] = record ? earlier.map(({project}) => fromRecord(record, key(project), project.name)) : [];
  // The config is the generator's to write again while it's what those lines come to, whatever became of the projects since.
  const unedited = record !== undefined && sameCode(existing, renderConfig({kind, projects: [...record.own.keys()].map((k) => fromRecord(record, k, k)), common: record.common}));
  // Without those lines nothing says what the config holds for the projects whose old target is gone.
  const gone = existing !== undefined && earlier.length > 0 && record === undefined;
  const command = configFile === 'vitest.config.mts' ? 'vitest run' : `vitest run --config ${configFile}`;

  /** Whether nx.json's default for `name` is the generator's to take, and what is there now. */
  const defaultOf = (name: string, mine: Candidate[]) => {
    const legacy = mine[0].legacy;
    const byName = workspace.targetDefaults[name];
    const mineOrOld = new Set([...mine, ...old.filter((c) => c.name === name)].map((c) => c.project));
    // A target of that name the generator can't read, from a package.json or a plugin, has the default too. A
    // project whose old target is gone already runs the default an earlier run wrote.
    const everyProject =
      workspace.unknownPlugins.length === 0 &&
      !workspace.unseenTargets.has(name) &&
      workspace.projects.every((p) => !p.targets[name] || mineOrOld.has(p) || isOurs(p.targets[name]) || (isOurs(byName) && p.targets[name].executor === undefined));
    const oldDefault = byName !== undefined && !isOurs(byName) && (byName.executor === undefined || isUnitTest(byName));
    // An earlier run that converted some projects left the old default in place, with a copy for the renamed targets.
    const copied = oldDefault && JSON.stringify(workspace.targetDefaults[legacy]) === JSON.stringify(byName);
    // Where the old targets are kept, the old default moves to their name, which has to be free for it.
    const free = byName === undefined || isOurs(byName) || (oldDefault && (!keep || workspace.targetDefaults[legacy] === undefined || copied));
    const shared = host.exists('nx.json') && everyProject && free;
    // Where the default isn't taken, Nx gives a target that says everything itself one default all the same: the
    // one for its executor, else the one for its name when that names no other executor.
    // Of two targets that each run a command, Nx merges only those that run the same one.
    const applies = (value: Target): boolean => value.options?.['command'] === undefined || value.options['command'] === command;
    const runCommands = workspace.targetDefaults['nx:run-commands'];
    const stay = shared
      ? undefined
      : runCommands
        ? applies(runCommands)
          ? {key: 'nx:run-commands', value: runCommands}
          : undefined
        : byName && (byName.executor === undefined || (byName.executor === 'nx:run-commands' && applies(byName)))
          ? {key: name, value: byName}
          : undefined;
    return {legacy, byName, oldDefault, copied, shared, stay};
  };

  if (kind === 'nx' && able.length + old.length > 0) {
    if (existing !== undefined && !inUse) {
      refuse(able, `${configFile} is taken by a file the generator didn't write`);
    }
    // Every project in the one config runs in Node, or in the same browsers.
    const read = (list: Candidate[]): ConfigProject[] => list.map((c) => ({key: key(c.project), name: c.project.name, settings: c.plan.settings}));
    const reference = commonSettings(old.length + recorded.length > 0 ? [...read(old), ...recorded] : read(able.length > 0 ? able : selected));
    for (const candidate of [...able]) {
      // A config that can't be written again is the measure itself, not the projects that come to it.
      const differs = gone ? [] : SHARED.filter((k) => JSON.stringify(candidate.plan.settings[k]) !== JSON.stringify(reference[k]));
      if (differs.length > 0) {
        refuse([candidate], `it sets ${differs.map((k) => `\`${k}\`` ).join(' and ')} differently from most projects, and the workspace's one config has to agree on it`);
      } else if (gone && candidate.plan.settings.browsers.length > 0 !== /\bbrowser:\s*\{/.test(existing!)) {
        refuse([candidate], `it runs ${candidate.plan.settings.browsers.length > 0 ? 'in a browser' : 'without a browser'}, and ${configFile}, which the generator can't write again, doesn't`);
      }
    }
    // The options and configurations of a default that stays would reach the new target too: as flags of the command.
    for (const name of new Set(able.map((c) => c.name))) {
      const mine = able.filter((c) => c.name === name);
      const {stay} = defaultOf(name, mine);
      // The generator's own default says what the new target says: nothing of it is new to the target.
      const has = isOurs(stay?.value) ? [] : [
        ...(Object.keys(stay?.value.options ?? {}).length > 0 ? ['options'] : []),
        ...(Object.keys(stay?.value.configurations ?? {}).length > 0 || stay?.value.defaultConfiguration ? ['configurations'] : []),
      ];
      if (stay && has.length > 0) {
        refuse(
          mine,
          stay.key === name
            ? `nx.json's default for \`${name}\` has ${has.join(' and ')} and ${stay.value.executor ? 'runs a command too' : 'names no executor'}, and other projects keep it, so Nx would pass ${has.length === 1 && has[0] === 'options' ? 'its options' : 'them'} to Vitest${stay.value.executor ? '' : ": give that default the executor it's for"}`
            : `nx.json's default for nx:run-commands has ${has.join(' and ')}, which Nx would give the new target as well`,
        );
      }
    }
  }
  const skipped = selected.filter((c) => !able.includes(c));

  const notes: {project: Project; message: string}[] = able.flatMap((c) => c.plan.notes.map((message) => ({project: c.project, message})));
  for (const candidate of able) {
    for (const name of extra.get(candidate.project) ?? []) {
      notes.push({project: candidate.project, message: `its target \`${name}\` runs the unit-test builder too and stays as it is: a project has one set of settings`});
    }
  }

  const next: string[] = [];
  const scripts: Record<string, string> = {};
  const generalNotes: string[] = [];
  let ngLeft = false;
  if (able.length > 0 && kind === 'angular') {
    for (const candidate of able) {
      const {project, plan, name, legacy} = candidate;
      const setup = setups.get(candidate)!;
      const settings: Settings = {...plan.settings, setupFiles: [toRef(project, setup), ...plan.settings.setupFiles]};
      write(path.join(project.root, 'vitest.config.mts'), renderConfig({kind, projects: [{key: key(project), name: project.name, settings}], old: {name: keep ? legacy : name, kept: keep}}));
      write(setup, renderSetup(setup, plan.settings.providersFile ? fileOf(project, plan.settings.providersFile) : undefined));
      edit('angular.json', (text) => (keep ? renameProperty(text, 'angular.json', project.targetsPath, name, legacy) : removeProperty(text, 'angular.json', project.targetsPath, name)));
    }
    // `ng test` has no target left to run for these, so the scripts say how to run each.
    // In angular.json's order, whatever order the projects were converted in: a later run finds the script it wrote.
    const inOrder = (list: Run[]): Run[] => list.sort((a, b) => workspace.projects.indexOf(a.project) - workspace.projects.indexOf(b.project));
    const test = pkg.scripts?.['test'];
    // What the earlier runs converted. Of a project without its old target, only a script for it alone says whether it ran once.
    const prior = inOrder([
      ...old.map((c): Run => ({project: c.project, name: c.name, legacy: c.legacy, once: c.plan.once})),
      ...earlier.map(({project}): Run => ({project, once: old.length + earlier.length === 1 && test === `vitest run${rootFlag(project)}`})),
    ]);
    const all = inOrder([...prior, ...able.map((c): Run => ({project: c.project, name: c.name, legacy: keep ? c.legacy : undefined, once: c.plan.once}))]);
    const root = rootFlag;
    // What `ng test` still runs: a `test` target of a project the generator left, or never looked at.
    const stillNg = workspace.projects.some((p) => p.targets['test'] && !all.some((c) => c.project === p && c.name === 'test'));
    ngLeft = stillNg;
    const once = test !== undefined && /^ng test (--no-watch|--watch=false)$/.test(test);
    // What an earlier run wrote for the projects it converted, and nothing else: a script that was edited since is
    // the reader's, and so is one that ran Vitest before any run.
    const chain = prior.map(({project}) => `vitest run${root(project)}`).join(' && ');
    const wrote = prior.length === 0 ? [] : [...(prior.length === 1 ? [`vitest${root(prior[0].project)}`] : []), chain, ...['ng test', 'ng test --no-watch', 'ng test --watch=false'].map((ng) => `${chain} && ${ng}`)];
    const earlierScript = test !== undefined && wrote.includes(test);
    const mine = test === undefined || test === 'ng test' || once || earlierScript;
    // What runs a project that stays on `ng test`: the script as it was.
    const ngTest = once ? test : ((earlierScript ? / && (ng test.*)$/.exec(test)?.[1] : undefined) ?? 'ng test');
    // A script for each old target that's still there.
    if (all.length === 1 && all[0].legacy) {
      scripts['test:legacy'] = pkg.scripts?.['test:legacy'] ?? `ng run ${all[0].project.name}:${all[0].legacy}`;
    }
    for (const {project, legacy, once} of all.length === 1 ? [] : all) {
      scripts[`test:${project.name}`] = pkg.scripts?.[`test:${project.name}`] ?? `vitest${once ? ' run' : ''}${root(project)}`;
      if (legacy) {
        scripts[`test:${project.name}:legacy`] = pkg.scripts?.[`test:${project.name}:legacy`] ?? `ng run ${project.name}:${legacy}`;
      }
    }
    if (mine) {
      // On its own `vitest` watches in a terminal and runs once on CI, as `ng test` did.
      scripts['test'] =
        all.length === 1 && !stillNg
          ? `vitest${once || all[0].once || /^vitest run\b/.test(test ?? '') ? ' run' : ''}${root(all[0].project)}`
          : [...all.map(({project}) => `vitest run${root(project)}`), ...(stillNg ? [ngTest] : [])].join(' && ');
    }
    // A script that was there under the name may run something else: the command is named then.
    const own = `test:${able[0].project.name}`;
    next.push(all.length === 1 && mine ? 'npm test' : all.length > 1 && /^vitest\b/.test(scripts[own] ?? '') ? `npm run ${own}` : `npx vitest${root(able[0].project)}`);
    // A script of the reader's own that calls `ng test` runs nothing of these projects any more.
    const calling = Object.entries(pkg.scripts ?? {}).filter(([name, command]) => /\bng test\b/.test(command) && !(name === 'test' && mine)).map(([name]) => name);
    if (calling.length > 0) {
      generalNotes.push(
        `${calling.length === 1 ? `The \`${calling[0]}\` script calls` : `The scripts ${calling.join(', ')} call`} \`ng test\`, which ${stillNg ? 'no longer runs' : 'has no target left for'} ${able.map((c) => c.project.name).join(', ')}: put \`${able.map(({project}) => `vitest run${root(project)}`).join(' && ')}\` there.`,
      );
    }
  }

  if (able.length > 0 && kind === 'nx') {
    const withSetup = (candidate: Candidate, shared: string): ConfigProject => {
      const setup = setups.get(candidate);
      const first: Ref = setup ? toRef(candidate.project, setup) : `workspace:${shared}`;
      return {key: key(candidate.project), name: candidate.project.name, settings: {...candidate.plan.settings, setupFiles: [first, ...candidate.plan.settings.setupFiles]}};
    };
    const setupFile = configFile.replace(/config\.mts$/, 'setup.ts');

    const before = [...old.map((c) => withSetup(c, setupFile)), ...recorded];
    const all = [...before, ...able.map((c) => withSetup(c, setupFile))];
    if (existing === undefined || unedited) {
      write(configFile, renderConfig({kind, projects: all}));
      // A line of the config for a folder no converted project is in any more goes out with this.
      const dropped = [...(record?.own.keys() ?? [])].filter((k) => !all.some((p) => p.key === k));
      if (dropped.length > 0) {
        generalNotes.push(`${configFile} had a line for ${dropped.join(', ')}, where no converted project is any more, and it's out. A project that moved runs on what most projects set until its line is back under the new folder.`);
      }
      if (atConfig === undefined && earlier.length > 0) {
        const names = earlier.map((e) => e.project.name);
        generalNotes.push(`${configFile} was gone, and is written from the projects converted now. ${names.length > 4 ? `${names.slice(0, 3).join(', ')} and ${names.length - 3} more` : names.join(', ')} ran it before and run on what it says for most projects.`);
      }
    } else {
      lines.push(
        record === undefined
          ? `${configFile} doesn't end in the lines the generator wrote there, which say what each project set, so it stays as it is.`
          : `${configFile} isn't what the generator wrote, so it stays as it is: it was edited.`,
      );
      // What the config has as most projects' settings: its own last lines say, where it still has them.
      const common = record?.common ?? (gone || before.length === 0 ? undefined : commonSettings(before));
      // The config's code: a word in the lines behind it says nothing of what the code does.
      const source = withoutRecord(existing);
      const additions = able.map((c) => withSetup(c, setupFile)).flatMap((p) => {
        const own = common ? ownSettings(p.settings, common) : allSettings(p.settings);
        return Object.keys(own).length > 0 ? [`  ${renderOwn(kind, p.key, own)},`] : [];
      });
      if (additions.length > 0) {
        lines.push(
          common === undefined
            ? "Check that it says this for the projects converted now, in its PROJECTS table or for every project. What a line leaves out, Vitest's default is right for: check that the config doesn't set it for them."
            : "These projects set what the others it was written for don't. Give each a line in its PROJECTS table, and read the setting from `own` where the config uses it:",
          ...additions,
        );
        if (additions.some((line) => line.includes('coverageConfigDefaults')) && !source.includes('coverageConfigDefaults')) {
          lines.push("`coverageConfigDefaults` comes from 'vitest/config'.");
        }
      }
      // What a config says once for every project, and a table line can't.
      const needs = (what: (settings: Settings) => boolean, said: string, code: string, why: string): void => {
        const who = able.filter((c) => what(c.plan.settings)).map((c) => c.project.name);
        if (who.length > 0 && !source.includes(said)) {
          lines.push(`The config also needs \`${code}\`: ${why} (${who.length > 4 ? `${who.slice(0, 3).join(', ')} and ${who.length - 3} more` : who.join(', ')}).`);
        }
      };
      needs((settings) => settings.tsconfigPaths, 'tsconfigPaths', 'resolve: {tsconfigPaths: true}', 'the tsconfig has `paths`');
      needs((settings) => settings.decoratorMetadata, 'emitDecoratorMetadata', 'oxc: {decorator: {legacy: true, emitDecoratorMetadata: false}}', 'the tsconfig has `emitDecoratorMetadata`');
    }
    if (all.some((p) => p.settings.setupFiles[0] === `workspace:${setupFile}`)) {
      if (host.exists(setupFile) && !sameCode(host.read(setupFile), renderSetup(setupFile, undefined))) {
        lines.push(`${setupFile} exists and stays as it is. It has to call setupTestBed() from @push-based/vite-plugin-ngp/testing.`);
      } else {
        write(setupFile, renderSetup(setupFile, undefined));
      }
    }
    for (const candidate of able) {
      const setup = setups.get(candidate);
      if (setup) {
        write(setup, renderSetup(setup, fileOf(candidate.project, candidate.plan.settings.providersFile!)));
      }
    }

    for (const name of [...new Set(able.map((c) => c.name))]) {
      const mine = able.filter((c) => c.name === name);
      const {legacy} = mine[0];
      const environment = mine[0].plan.settings.browsers.length > 0 ? '@vitest/browser-playwright' : mine[0].plan.settings.environment;
      const ours = [`{workspaceRoot}/${configFile}`, `{workspaceRoot}/${setupFile}`];
      const packages = {externalDependencies: ['vitest', 'vite', '@push-based/vite-plugin-ngp', environment]};
      /** The old inputs with the generator's files behind them, and the packages a run depends on in place of the builder's. */
      const inputsOf = (inputs: unknown[]): unknown[] => {
        const kept = inputs.flatMap((input) => {
          if (!(input && typeof input === 'object' && 'externalDependencies' in input && Array.isArray(input.externalDependencies))) {
            return [input];
          }
          const others = input.externalDependencies.filter((dependency: string) => !BUILDERS.has(dependency) && !packages.externalDependencies.includes(dependency));
          return others.length > 0 ? [{...input, externalDependencies: others}] : [];
        });
        return [...kept, ...ours.filter((file) => !kept.includes(file)), packages];
      };
      /** What a project's own target says of the five. */
      const ownOf = (own: Target | undefined): Record<string, unknown> => ({
        ...(own?.cache !== undefined ? {cache: own.cache} : {}),
        ...(own?.dependsOn ? {dependsOn: own.dependsOn} : {}),
        ...(own?.inputs ? {inputs: inputsOf(own.inputs)} : {}),
        ...(own?.outputs ? {outputs: own.outputs} : {}),
        ...(own?.parallelism !== undefined ? {parallelism: own.parallelism} : {}),
      });
      /** The new target in full. A target without inputs ran on Nx's own: every file of the project and of what it depends on. */
      const definitionOf = (from: Target | undefined): Record<string, unknown> => {
        const {cache, ...rest} = ownOf({...from, inputs: from?.inputs ?? ['default', '^default']});
        return {...(cache !== undefined ? {cache} : {}), executor: 'nx:run-commands', options: {command, env: {TEST_PROJECT: '{projectRoot}'}}, ...rest};
      };
      /** What `target` says of the five that `under`, the default below it, doesn't. What only the default says is said away. */
      const above = (target: Record<string, unknown>, under: Record<string, unknown>): Record<string, unknown> =>
        Object.fromEntries(RUNS.filter((k) => JSON.stringify(target[k]) !== JSON.stringify(under[k])).map((k) => [k, target[k] ?? UNSAID[k]]));

      // nx.json's default for the name is the generator's to take when every project with a
      // target of that name runs the generator's, and nothing else is written there.
      const {byName, oldDefault, copied, shared, stay} = defaultOf(name, mine);
      // What nx.json's default says for every project: what an earlier run put there, or what most projects' old default came to.
      const each = mine.map((c) => definitionOf(targetDefault(workspace, name, c.project.targets[name] ?? c.target)));
      const count = (definition: Record<string, unknown>): number => each.filter((other) => JSON.stringify(other) === JSON.stringify(definition)).length;
      const definition = isOurs(byName) ? (byName as Record<string, unknown>) : each.reduce((best, next) => (count(next) > count(best) ? next : best));
      /** A project's target below that default: what it said itself, when that comes to `full`, the target it had, and else what differs. */
      const below = (full: Record<string, unknown>, own: Record<string, unknown>): Record<string, unknown> =>
        runs({...definition, ...own}) === runs(full) ? own : above(full, definition);

      if (shared && !isOurs(byName)) {
        edit('nx.json', (text) => {
          // The old default is replaced where nothing keeps it: its targets are deleted, or have a copy of it.
          if (copied || !keep) {
            return setProperty(text, 'nx.json', ['targetDefaults'], name, definition);
          }
          const renamed = byName ? renameProperty(text, 'nx.json', ['targetDefaults'], name, legacy) : text;
          return insertProperty(renamed, 'nx.json', ['targetDefaults'], name, definition, legacy);
        });
        // What an earlier run wrote out in each project is the default now, but for what the project said itself:
        // its old target has that, where it's still there.
        const wroteOut = [...old.filter((c) => c.name === name).map((c) => ({project: c.project, own: ownOf(c.project.targets[c.legacy])})), ...earlier.filter((e) => e.name === name).map(({project}) => ({project, own: {}}))];
        for (const {project, own} of wroteOut) {
          const now = project.targets[name] as Record<string, unknown>;
          const untouched = JSON.stringify(now['options']) === JSON.stringify(definition['options']) && Object.keys(now).every((k) => k === 'executor' || k === 'options' || (RUNS as readonly string[]).includes(k));
          if (untouched) {
            edit(project.file, (text) => setProperty(text, project.file, project.targetsPath, name, below(now, own)));
          }
        }
      } else if (!shared && keep && oldDefault && workspace.targetDefaults[legacy] === undefined) {
        // The renamed targets keep the default they had under the old name, as it's written.
        edit('nx.json', (text) => copyProperty(text, 'nx.json', ['targetDefaults'], name, legacy));
      }
      for (const candidate of mine) {
        const {project} = candidate;
        const full = definitionOf(candidate.target);
        // Where the default isn't taken, the target says all of it, and says away what a default that stays would add.
        const said = Object.fromEntries(Object.entries(UNSAID).filter(([k]) => stay?.value[k as keyof Target] !== undefined && full[k] === undefined));
        const now = shared ? below(full, ownOf(project.targets[name])) : {...full, ...said};
        edit(project.file, (text) =>
          keep ? insertProperty(renameProperty(text, project.file, project.targetsPath, name, legacy), project.file, project.targetsPath, name, now, legacy) : setProperty(text, project.file, project.targetsPath, name, now),
        );
      }
    }
    if (workspace.unknownPlugins.length > 0) {
      generalNotes.push(
        `nx.json registers ${workspace.unknownPlugins.join(', ')}, and a plugin can give projects a target no project.json shows. So nx.json's default stays as it is, and each converted project says its target in full.`,
      );
    }
    // A default written for the builder itself, with every target that ran the builder deleted.
    const builders = Object.keys(workspace.targetDefaults).filter((executor) => isUnitTest({executor}));
    const left = workspace.projects.some((p) => Object.keys(p.targets).some((n) => !able.some((c) => c.project === p && c.name === n) && isUnitTest(resolveTarget(workspace, p, n))));
    if (!keep && builders.length > 0 && !left) {
      generalNotes.push(`nx.json has a default for ${builders.join(' and ')}, and no project.json has a target left that runs it. Delete it, unless a project the generator doesn't read runs it.`);
    }
    next.push(`nx ${able[0].name} ${able[0].project.name}`);
  }

  // What the config needs installed, and the scripts.
  if (able.length > 0) {
    for (const [name, command] of Object.entries(scripts)) {
      context.script(name, command);
    }
    const settings = able.map((c) => c.plan.settings);
    const wants: [string, string, boolean][] = [
      ['@push-based/vite-plugin-ngp', versions.plugin, true],
      ['vite', versions.vite, true],
      ['vitest', versions.vitest, true],
      ['jsdom', versions.jsdom, settings.some((s) => s.browsers.length === 0 && s.environment === 'jsdom')],
      ['@vitest/browser-playwright', versions.vitest, settings.some((s) => s.browsers.length > 0)],
      ['playwright', versions.playwright, settings.some((s) => s.browsers.length > 0)],
      // The provider the config names, where a target measures coverage.
      ['@vitest/coverage-istanbul', versions.vitest, settings.some((s) => s.coverage?.['enabled'] === true && s.coverage['provider'] === 'istanbul')],
      ['@vitest/coverage-v8', versions.vitest, settings.some((s) => s.coverage?.['enabled'] === true && s.coverage['provider'] !== 'istanbul')],
    ];
    for (const [name, version, needed] of wants) {
      if (needed) {
        context.want(name, version);
      }
    }
    wantSass(context, settings.map((s) => s.inlineStyleLanguage));
    // The plugin's setup file is written for Vitest 5. @angular/build runs on 4 and on 5, and the
    // packages Vitest releases under its own version go with it.
    for (const where of ['dependencies', 'devDependencies'] as const) {
      for (const [name, range] of Object.entries(pkg[where] ?? {})) {
        if (WITH_VITEST.has(name) && Number(/\d+/.exec(range)?.[0]) < 5) {
          context.upgrade(where, name, versions.vitest, range);
        }
      }
    }
  }

  return {
    ...part,
    converted: able.length,
    skipped: skipped.length,
    done:
      able.length > 0
        ? [
            `Converted ${able.length} unit-test target${able.length === 1 ? '' : 's'} to Vitest with vite-plugin-ngp:`,
            ...group(
              able.map((c) => ({
                project: c.project,
                message: keep ? `\`${c.name}\` runs Vitest, and the old target is \`${c.legacy}\`` : kind === 'nx' ? `\`${c.name}\` runs Vitest now` : `Vitest runs its specs, and \`${c.name}\` is out of angular.json`,
              })),
            ),
          ]
        : [],
    left: skipped.flatMap((c) => problems.get(c)!.map((message) => ({project: c.project, message}))),
    notes,
    generalNotes,
    run: next.length > 0 ? `Run them with: ${next.slice(0, 3).join(', ')}${tool === 'nx' ? '' : ngLeft ? ' (\`ng test\` runs the projects that stay on it)' : ' (\`ng test\` has no target left)'}.` : undefined,
    converts: (project, name) => able.some((c) => c.project === project && c.name === name),
  };
}

/** A project's build target: an app's, or a library's. */
interface BuildCandidate {
  project: Project;
  /** The target's name, such as `build`. */
  name: string;
  /** The build target, merged with nx.json's default. */
  target: Target;
  /** What it says. Nothing for a builder the generator doesn't read: `reason` says which. */
  plan?: BuildPlan;
  reason?: string;
  /** The project's other targets that build with a builder the generator reads. */
  others: string[];
}

/** An option of some target that names a target the generator converts, as `project:target:configuration`. */
interface Reference {
  project: Project;
  target: string;
  /** Where the option is in the target: `options`, or `configurations` and a name. Nothing for what the builder takes when no option says. */
  where?: string[];
  option: string;
  value: string;
  /** The converted target it names. */
  to: string;
}

/** The targets the generator's config for a project's build says it was written from, without `-legacy`. */
function viteConfigSource(config: string | undefined): string[] {
  const said = /^\/\/ the (.+) targets? in .+ sa(?:ys?|id)\./m.exec(config ?? '')?.[1] ?? '';
  return [...said.matchAll(/`([^`]+)`/g)].map(([, name]) => name.replace(/-legacy$/, ''));
}

/** Each project's build target, and the projects an earlier run converted the build of. */
function buildCandidates(host: Host, workspace: Workspace, installed: ReadonlySet<string>): {found: BuildCandidate[]; earlier: Project[]} {
  const found: BuildCandidate[] = [];
  const earlier: Project[] = [];
  for (const project of workspace.projects) {
    const builds = Object.keys(project.targets)
      .map((name) => ({name, target: resolveTarget(workspace, project, name)!}))
      .filter(({target}) => buildKind(target) !== undefined || otherBuild(target) !== undefined);
    // A config of the generator's whose target is a build again is left from a conversion that was undone.
    const config = host.read(path.join(project.root, 'vite.config.mts'));
    const [source] = viteConfigSource(config);
    if (isViteConfigOf(config, project.name) && source !== undefined && !builds.some(({name}) => name === source)) {
      earlier.push(project);
      continue;
    }
    const usable = builds
      // A target an earlier run kept beside the new one.
      .filter(({name}) => !(name.endsWith('-legacy') && project.targets[name.slice(0, -'-legacy'.length)]))
      // `build` ahead of any other, then by name.
      .sort((a, b) => Number(b.name === 'build') - Number(a.name === 'build') || (a.name < b.name ? -1 : 1));
    // A project has one config: the first target the generator reads, or the first that builds.
    const chosen = usable.find(({target}) => buildKind(target) !== undefined) ?? usable[0];
    if (chosen) {
      const kind = buildKind(chosen.target);
      found.push({
        project,
        name: chosen.name,
        target: chosen.target,
        plan: kind === 'app' ? planApp(host, workspace, project, chosen.name, chosen.target, installed) : kind === 'library' ? planLibrary(host, project, chosen.target, installed) : undefined,
        reason: otherBuild(chosen.target),
        others: usable.filter((other) => other !== chosen && buildKind(other.target) !== undefined).map((other) => other.name),
      });
    }
  }
  return {found, earlier};
}

/** Every option, of any project's targets, that names one of `names`, targets of `project`. */
function references(workspace: Workspace, project: Project, names: string[]): Reference[] {
  const found: Reference[] = [];
  for (const other of workspace.projects) {
    for (const [target, own] of Object.entries(other.targets)) {
      const layers: [string[], Options | undefined][] = [[['options'], own.options], ...Object.entries(own.configurations ?? {}).map(([name, values]): [string[], Options] => [['configurations', name], values])];
      for (const [where, values] of layers) {
        for (const [option, value] of Object.entries(values ?? {})) {
          const to = names.find((name) => namesTarget(value, project, name, other === project) !== undefined);
          if (to !== undefined) {
            found.push({project: other, target, where, option, value: value as string, to});
          }
        }
      }
      // The unit-test builder builds with the project's `build` target when no option names one.
      const resolved = resolveTarget(workspace, other, target);
      const says = [resolved?.options, ...Object.values(resolved?.configurations ?? {})].some((values) => values?.['buildTarget'] !== undefined);
      if (other === project && names.includes('build') && isUnitTest(resolved) && !says) {
        found.push({project: other, target, option: 'buildTarget', value: `${project.name}:build:development`, to: 'build'});
      }
    }
  }
  return found;
}

/** nx.json's default that Nx gives a target the generator writes in full: the one for its executor, else the one for its name. */
function stayingDefault(workspace: Workspace, name: string, command: string): {key: string; value: Target} | undefined {
  // Of two targets that each run a command, Nx merges only those that run the same one.
  const applies = (value: Target): boolean => value.options?.['command'] === undefined || value.options['command'] === command;
  const runCommands = workspace.targetDefaults['nx:run-commands'];
  const byName = workspace.targetDefaults[name];
  if (runCommands) {
    return applies(runCommands) ? {key: 'nx:run-commands', value: runCommands} : undefined;
  }
  return byName && (byName.executor === undefined || (byName.executor === 'nx:run-commands' && applies(byName))) ? {key: name, value: byName} : undefined;
}

/** A word of a command, quoted where a shell would split it. */
function word(text: string): string {
  return /^[\w./@:=-]+$/.test(text) ? text : JSON.stringify(text);
}

/**
 * Converts the build targets of a workspace, and with each app's the dev-server target that serves
 * it. A project gets a `vite.config.mts` in its folder, and an app the `index.html` Vite builds
 * from. Nothing is written for a project whose target says something a Vite config can't.
 */
function convertBuilds(context: Context, {found, earlier}: ReturnType<typeof buildCandidates>, tests: Part | undefined): Part {
  const {host, kind, workspace, pkg, keep, wanted, versions, write, edit} = context;
  const tool = kind === 'nx' ? 'nx' : 'ng';
  const selected = found.filter((c) => wanted.length === 0 || wanted.includes(c.project.name));
  const before = new Set(earlier.map((project) => project.name));
  const part: Part = {converted: 0, skipped: 0, now: new Set(selected.map((c) => c.project.name)), before, done: [], info: [], left: [], notes: [], generalNotes: [], trailing: [], converts: () => false};
  if (selected.length === 0) {
    const asked = wanted.filter((name) => !before.has(name));
    return {
      ...part,
      nothing:
        earlier.length > 0 && asked.length === 0
          ? `Nothing to convert: ${wanted.length > 0 ? wanted.join(', ') : 'every build target'} was converted before.`
          : `Nothing to convert: ${asked.length > 0 ? asked.join(', ') : 'the workspace'} has no target that builds an app or a library with a builder of @angular/build, @angular-devkit/build-angular or @nx/angular.`,
    };
  }

  const serveOf = (c: BuildCandidate) => (c.plan?.kind === 'app' ? c.plan.serve : null);
  /** The targets a candidate's conversion takes the place of. */
  const targetsOf = (c: BuildCandidate): string[] => [c.name, ...(serveOf(c) ? [serveOf(c)!.name] : [])];
  /** A candidate's modes: a flag for a configuration of its build target, `''` for the target's options alone. */
  const flagOf = (c: BuildCandidate) => {
    const modes = [...(c.plan?.byMode.keys() ?? [])];
    const spare = ['default', 'none', 'base'].find((name) => !modes.includes(name))!;
    return (configuration: string, usual: 'production' | 'development'): string => {
      // Vite's own mode for the command is the options alone, unless a configuration has that name.
      const mode = configuration !== '' ? configuration : modes.includes(usual) ? spare : usual;
      return mode === usual ? '' : ` --mode ${word(mode)}`;
    };
  };
  const buildCommand = (c: BuildCandidate, configuration = c.plan!.usualMode): string => `vite build${flagOf(c)(configuration, 'production')}`;
  const serveCommand = (c: BuildCandidate, served = serveOf(c)!.usual): string => `vite${flagOf(c)(served, 'development')}`;

  // What stops a project: its own target, a file or a name that's taken, or a target that stays and reads this one.
  const problems = new Map<BuildCandidate, string[]>(selected.map((c) => [c, [...(c.reason ? [c.reason] : []), ...(c.plan?.problems ?? [])]]));
  const pages = new Map<BuildCandidate, {source: string; page: string; base: string}>();
  const refs = new Map<BuildCandidate, Reference[]>();
  /** The targets that serve a build's files and took the folder from the old target's options. */
  const served = new Map<BuildCandidate, Reference[]>();
  const notes: Part['notes'] = [];
  for (const candidate of selected) {
    const {project, plan} = candidate;
    const list = problems.get(candidate)!;
    if (!plan) {
      continue;
    }
    if (plan.kind === 'library' && !versions.library) {
      list.push('it builds a library with ng-packagr, and this release of the plugin has no `library` option to build one with: it comes with the plugin for Angular 22.4');
    }
    const config = VITE_CONFIG_NAMES.map((name) => path.join(project.root, name)).find((file) => host.exists(file));
    const twin = selected.slice(0, selected.indexOf(candidate)).find((other) => other.project.root === project.root && problems.get(other)!.length === 0);
    if (config && !isViteConfigOf(host.read(config), project.name)) {
      list.push(`it already has a Vite config, ${config}`);
    } else if (twin) {
      list.push(`it shares its folder with ${twin.project.name}, and a folder holds one vite.config.mts`);
    }
    for (const name of targetsOf(candidate)) {
      if (keep && project.targets[`${name}-legacy`]) {
        list.push(`it already has a target named ${name}-legacy`);
      }
    }
    // The page Vite builds from goes in the project's folder.
    const source = plan.kind === 'app' ? fileOf(project, plan.shape.index) : undefined;
    const html = source === undefined ? undefined : host.read(source);
    if (plan.kind === 'app' && source !== undefined && html !== undefined) {
      const file = path.join(project.root, 'index.html');
      const inFolder = plan.shape.styles.every((style) => style.startsWith('project:'));
      const rendered = renderIndexHtml(html, {
        entry: plan.shape.entry.slice('project:'.length),
        links: inFolder ? plan.shape.styles.map((style) => style.slice('project:'.length)) : [],
        // A stylesheet outside Vite's root has no URL, so a module script imports them all, in the same order.
        imports: inFolder ? [] : plan.shape.styles.map((style) => (style.startsWith('project:') ? `./${style.slice('project:'.length)}` : path.relative(project.root || '.', fileOf(project, style)))),
        base: [plan.usual, ...plan.byMode.values()].some((settings) => settings.base !== null),
        scripts: plan.shape.scripts.filter((script) => script.inject).map((script) => `${SCRIPTS_FOLDER}/${script.name}`),
      });
      pages.set(candidate, {source, page: rendered, base: pageBase(html)});
      if (source === file && keep) {
        list.push('its page is the index.html in its folder, which Vite builds from too: the old target would build the page with its entry in it twice');
      } else if (source !== file && host.exists(file) && host.read(file) !== rendered) {
        list.push(`its folder already has an index.html, which isn't the page the target builds from, ${source}`);
      }
    }
    if (kind === 'nx') {
      for (const name of targetsOf(candidate)) {
        const unread = unreadDefault(workspace, keep ? [name, `${name}-legacy`] : [name], resolveTarget(workspace, project, name)?.executor) ?? unreadDefault(workspace, [], 'nx:run-commands');
        const stay = stayingDefault(workspace, name, name === candidate.name ? buildCommand(candidate) : serveCommand(candidate));
        const has = [...(Object.keys(stay?.value.options ?? {}).length > 0 ? ['options'] : []), ...(Object.keys(stay?.value.configurations ?? {}).length > 0 || stay?.value.defaultConfiguration ? ['configurations'] : [])];
        if (unread) {
          list.push(`nx.json's default \`${unread.key}\` ${unread.why}, which the generator doesn't read, and Nx gives it to \`${name}\` or to the target that takes its place`);
        } else if (stay && has.length > 0) {
          list.push(
            stay.key === name
              ? `nx.json's default for \`${name}\` has ${has.join(' and ')} and ${stay.value.executor ? 'runs a command too' : 'names no executor'}, so Nx would pass ${has.length === 1 && has[0] === 'options' ? 'its options' : 'them'} to Vite${stay.value.executor ? '' : ": give that default the executor it's for"}`
              : `nx.json's default for nx:run-commands has ${has.join(' and ')}, which Nx would give the new target as well`,
          );
        }
      }
    }
    // A target that stays and names one that goes: it builds with it, or serves it.
    const naming = references(workspace, project, targetsOf(candidate));
    refs.set(candidate, naming);
    const going = (ref: Reference): boolean => (ref.project === project && targetsOf(candidate).includes(ref.target)) || tests?.converts(ref.project, ref.target) === true;
    for (const ref of keep ? [] : naming.filter((ref) => !going(ref))) {
      const whose = ref.project === project ? `its \`${ref.target}\` target` : `\`${ref.target}\` of ${ref.project.name}`;
      const executor = resolveTarget(workspace, ref.project, ref.target)?.executor ?? '';
      if (/:extract-i18n$/.test(executor)) {
        notes.push({project, message: `${whose} reads \`${ref.to}\`, which ${kind === 'nx' ? 'has none of the options it reads any more' : 'is gone'}: the plugin's ngp-extract-i18n extracts the messages`});
      } else if (kind === 'nx' && !BUILDERS.has(executor.split(':')[0]!)) {
        // In Nx the new target has the old one's name, so what only runs it still does. Angular's
        // builders read the options of the target they name, and those are gone.
        if (executor === '@nx/web:file-server' && plan.kind === 'app') {
          const resolved = resolveTarget(workspace, ref.project, ref.target)!;
          if (![resolved.options, ...Object.values(resolved.configurations ?? {})].some((values) => values?.['staticFilePath'] !== undefined)) {
            served.set(candidate, [...(served.get(candidate) ?? []), ref]);
          }
        } else {
          notes.push({project, message: `${whose} names \`${ref.to}\` (\`${ref.option}\`), which runs Vite now: check that it reads none of the old target's options`});
        }
      } else {
        const message = `${whose} reads \`${ref.to}\` (\`${ref.option}\`) and stays: with --keepLegacy it reads the old target, as \`${ref.to}-legacy\``;
        if (!list.includes(message)) {
          list.push(message);
        }
      }
    }
  }

  const able = selected.filter((c) => problems.get(c)!.length === 0);
  const skipped = selected.filter((c) => !able.includes(c));
  notes.splice(0, notes.length, ...notes.filter((note) => able.some((c) => c.project === note.project)));
  const generalNotes: string[] = [];
  const next: string[] = [];
  const copied = new Set<string>();
  // The scripts as they'll be, so that a name one project took isn't given to the next.
  const scripts: Record<string, string> = {...pkg.scripts};

  for (const candidate of able) {
    const {project, name, target} = candidate;
    const plan = candidate.plan!;
    const serve = serveOf(candidate);
    const targets = targetsOf(candidate);
    const page = pages.get(candidate);
    notes.push(...plan.notes.map((message) => ({project, message})));
    for (const other of candidate.others) {
      notes.push({project, message: `its target \`${other}\` builds too and stays as it is: a project has one Vite config`});
    }
    if (plan.usualMode === '' && plan.byMode.has('production')) {
      notes.push({project, message: `\`${name}\` has no default configuration, so the new one runs \`${buildCommand(candidate)}\`, which builds what its options alone say: \`vite build\` on its own builds the production configuration`});
    }

    if (page) {
      const file = path.join(project.root, 'index.html');
      write(file, page.page);
      if (page.source !== file) {
        notes.push({
          project,
          message: keep
            ? `index.html in its folder is ${page.source} with the stylesheets and the entry added, and the old target still builds from ${page.source}: a change to one is yours to make in the other`
            : `${page.source} isn't read any more: Vite builds from the index.html in its folder, which has the stylesheets and the entry in it. Delete it once nothing else names it`,
        });
      }
    }
    write(
      path.join(project.root, 'vite.config.mts'),
      renderViteConfig({tool, name: project.name, root: project.root, targets: keep ? targets.map((t) => `${t}-legacy`) : targets, file: project.file, kept: keep, plan, pageBase: page?.base ?? '/'}),
    );

    if (kind === 'nx') {
      const usual = targetOptions(target, project, plan.usualMode);
      const outputPath = usual['outputPath'];
      const base = String((outputPath && typeof outputPath === 'object' ? (outputPath as Options)['base'] : outputPath) ?? path.join('dist', project.name));
      /** The old outputs, with what they read from the old target's options written out. */
      const outputsOf = (outputs: unknown[]): unknown[] =>
        outputs.map((output) =>
          typeof output !== 'string'
            ? output
            : output.replace(/\{options\.([\w.]+)\}/g, (token, option: string) => {
                const value = option === 'outputPath' || option === 'outputPath.base' ? base : option.split('.').reduce<unknown>((at, part) => (at && typeof at === 'object' ? (at as Options)[part] : undefined), usual);
                return typeof value === 'string' ? `{workspaceRoot}/${value}` : token;
              }),
        );
      /** The old inputs, with the packages a run depends on now in place of the builder's. */
      const inputsOf = (inputs: unknown[]): unknown[] =>
        inputs.map((input) =>
          input && typeof input === 'object' && 'externalDependencies' in input && Array.isArray(input.externalDependencies)
            ? {...input, externalDependencies: [...new Set([...input.externalDependencies.filter((dependency: string) => !BUILDERS.has(dependency) && dependency !== 'ng-packagr'), 'vite', '@push-based/vite-plugin-ngp'])]}
            : input,
        );
      /** The target that runs Vite, with when the old one ran and what it left behind. */
      const definitionOf = (targetName: string, from: Target, usualCommand: string, configurations: [string, string][], outputs: unknown[] | undefined): Record<string, unknown> => {
        const stay = stayingDefault(workspace, targetName, usualCommand);
        const full: Record<string, unknown> = {
          ...(from.cache !== undefined ? {cache: from.cache} : {}),
          executor: 'nx:run-commands',
          options: {command: usualCommand, cwd: '{projectRoot}'},
          ...(configurations.length > 0 ? {configurations: Object.fromEntries(configurations.map(([configuration, command]) => [configuration, command === usualCommand ? {} : {command}]))} : {}),
          ...(from.defaultConfiguration ? {defaultConfiguration: from.defaultConfiguration} : {}),
          ...(from.continuous !== undefined ? {continuous: from.continuous} : {}),
          ...(from.dependsOn ? {dependsOn: from.dependsOn} : {}),
          ...(from.inputs ? {inputs: inputsOf(from.inputs)} : {}),
          ...(outputs ? {outputs} : {}),
          ...(from.parallelism !== undefined ? {parallelism: from.parallelism} : {}),
        };
        // What a default that stays would add, the target says away.
        const said = Object.fromEntries(Object.entries(UNSAID).filter(([k]) => stay?.value[k as keyof Target] !== undefined && full[k] === undefined));
        return {...full, ...said};
      };
      const definitions: [string, Record<string, unknown>][] = [
        [
          name,
          definitionOf(
            name,
            target,
            buildCommand(candidate),
            [...plan.byMode.keys()].map((configuration) => [configuration, buildCommand(candidate, configuration)]),
            // Without outputs Nx took the folder from the old target's `outputPath`, which the new one doesn't have.
            target.outputs ? outputsOf(target.outputs) : plan.kind === 'app' ? [`{workspaceRoot}/${base}`] : undefined,
          ),
        ],
        ...(serve ? [[serve.name, definitionOf(serve.name, serve.target, serveCommand(candidate), [...serve.modes].map(([configuration, served]) => [configuration, serveCommand(candidate, served)]), serve.target.outputs)] as [string, Record<string, unknown>]] : []),
      ];
      for (const [targetName, definition] of definitions) {
        const legacy = `${targetName}-legacy`;
        edit(project.file, (text) =>
          keep ? insertProperty(renameProperty(text, project.file, project.targetsPath, targetName, legacy), project.file, project.targetsPath, targetName, definition, legacy) : setProperty(text, project.file, project.targetsPath, targetName, definition),
        );
        // The renamed target keeps the default it had under the old name, as it's written.
        const byName = workspace.targetDefaults[targetName];
        const applied = byName && (byName.executor === undefined || byName.executor === resolveTarget(workspace, project, targetName)?.executor);
        if (keep && applied && workspace.targetDefaults[legacy] === undefined && !copied.has(targetName)) {
          copied.add(targetName);
          edit('nx.json', (text) => copyProperty(text, 'nx.json', ['targetDefaults'], targetName, legacy));
        }
      }
      next.push(`nx ${name} ${project.name}`, ...(serve ? [`nx ${serve.name} ${project.name}`] : []));
    } else {
      for (const targetName of targets) {
        edit('angular.json', (text) => (keep ? renameProperty(text, 'angular.json', project.targetsPath, targetName, `${targetName}-legacy`) : removeProperty(text, 'angular.json', project.targetsPath, targetName)));
      }
      // No target is left for `ng build` and `ng serve` to run, so the scripts call Vite.
      const root = project.root ? ` ${word(project.root)}` : '';
      /**
       * Whether `ng build` without a project's name is this project's, as the Angular CLI picks one
       * for a command that runs on a single project: the only project with the target, or else
       * the one whose folder the command runs in, which for a script is the workspace root.
       */
      const sole = (targetName: string): boolean => {
        const having = workspace.projects.filter((p) => p.targets[targetName]);
        const here = workspace.projects.filter((p) => p.root === '');
        return having.length === 1 ? having[0] === project : here.length === 1 && here[0] === project && having.includes(project);
      };
      /** One call of `ng` that runs one of the two targets with flags Vite has too, as the command that does the same. */
      const call = (command: string): {command: string; serves: boolean} | undefined => {
        const [ng, verb, ...rest] = command.trim().split(/\s+/);
        if (ng !== 'ng' || /[&|;<>"'`$()]/.test(command)) {
          return undefined;
        }
        let [named, targetName, configuration]: (string | undefined)[] = [];
        if (verb === 'run') {
          [named, targetName, configuration] = (rest.shift() ?? '').split(':');
        } else {
          targetName = {serve: 'serve', s: 'serve', build: 'build', b: 'build'}[verb];
          named = rest[0] !== undefined && !rest[0].startsWith('-') ? rest.shift() : undefined;
        }
        const serves = serve !== null && targetName === serve.name;
        if (targetName === undefined || (!serves && targetName !== name) || (named ? named !== project.name : !sole(targetName))) {
          return undefined;
        }
        let flags = '';
        while (rest.length > 0) {
          const [flag, inline] = rest.shift()!.split('=');
          const value = (): string | undefined => inline ?? rest.shift();
          if (flag === '--configuration' || flag === '-c') {
            configuration = value();
          } else if (flag === '--prod') {
            configuration = 'production';
          } else if (flag === '--watch' && !serves) {
            flags += inline === 'false' ? '' : ' --watch';
          } else if ((flag === '--port' || flag === '--host') && serves) {
            flags += ` ${flag} ${value()}`;
          } else if ((flag === '--open' || flag === '-o') && serves) {
            flags += inline === 'false' ? '' : ' --open';
          } else {
            return undefined;
          }
        }
        const flagFor = flagOf(candidate);
        const mode = serves ? flagFor(configuration ? (serve!.modes.get(configuration) ?? serve!.usual) : serve!.usual, 'development') : flagFor(configuration || plan.usualMode, 'production');
        return {command: `${serves ? 'vite' : 'vite build'}${root}${mode}${flags}`, serves};
      };
      const named = project.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      /** Whether a command calls `ng` for one of the two targets. */
      const calls = (command: string): boolean =>
        targets.some((targetName) =>
          new RegExp(`\\bng\\s+(?:${targetName === 'build' ? 'build|b' : targetName === 'serve' ? 'serve|s' : '\\0'})(?:\\s+(?:${named}\\b|-)|\\s*(?:$|[&|;]))|\\bng\\s+run\\s+${named}:${targetName}\\b`).test(command),
        );
      /** A script with each such call converted. The commands `&&` joins are each one, and the others stay. Nothing for a script with a call the generator can't read. */
      const converted = (script: string): {command: string; kinds: ('serve' | 'build')[]; alone: boolean} | undefined => {
        const kinds: ('serve' | 'build')[] = [];
        let unread = false;
        const parts = script.split(/(\s*&&\s*)/).map((part) => {
          const now = call(part);
          if (now) {
            kinds.push(now.serves ? 'serve' : 'build');
            return now.command;
          }
          unread ||= calls(part);
          return part;
        });
        return unread || kinds.length === 0 ? undefined : {command: parts.join(''), kinds, alone: parts.length === 1};
      };
      /** The scripts that ran each of the two and nothing else, and run Vite now. */
      const ran: Record<'serve' | 'build', string[]> = {serve: [], build: []};
      /** Those that run it among other commands. */
      const within: Record<'serve' | 'build', string[]> = {serve: [], build: []};
      const calling: string[] = [];
      for (const [script, command] of Object.entries(pkg.scripts ?? {})) {
        const now = converted(command);
        if (now) {
          scripts[script] = now.command;
          context.script(script, now.command);
          for (const kindOf of new Set(now.kinds)) {
            (now.alone ? ran : within)[kindOf].push(script);
          }
        } else if (calls(command)) {
          calling.push(script);
        }
      }
      // A script for each of the two that has none yet, under a name that's free.
      const alone = workspace.projects.length === 1;
      const commands: string[] = [];
      for (const [what, short, command] of [
        ['build', 'build', `vite build${root}${flagOf(candidate)(plan.usualMode, 'production')}`],
        ...(serve ? [['serve', 'start', `vite${root}${flagOf(candidate)(serve.usual, 'development')}`]] : []),
      ] as ['build' | 'serve', string, string][]) {
        const script = alone ? short : `${short}:${project.name}`;
        const existing = Object.entries(scripts).find(([, said]) => said === command)?.[0];
        if (ran[what].length === 0 && existing === undefined && scripts[script] === undefined) {
          scripts[script] = command;
          context.script(script, command);
        }
        // The script that runs it as the target did, or else the first that ran the target, alone or with other commands.
        const found = Object.entries(scripts).find(([, said]) => said === command)?.[0] ?? ran[what][0] ?? within[what][0];
        commands.push(found === undefined ? `npx ${command}` : found === 'start' ? 'npm start' : `npm run ${found}`);
        // The old target, where it's kept.
        const legacy = `${script}:legacy`;
        if (keep && scripts[legacy] === undefined) {
          scripts[legacy] = `ng run ${project.name}:${what === 'build' ? name : serve!.name}-legacy`;
          context.script(legacy, scripts[legacy]);
        }
      }
      next.push(...commands);
      if (calling.length > 0) {
        generalNotes.push(
          `${calling.length === 1 ? `The \`${calling[0]}\` script calls` : `The scripts ${calling.join(', ')} call`} \`ng\` for ${project.name} with flags the generator doesn't carry over, and ${keep ? 'the target it ran has another name now' : 'the target it ran is out of angular.json'}: ${commands.map((command) => `\`${command}\``).join(' and ')} run${commands.length === 1 ? 's' : ''} Vite.`,
        );
      }
    }

    // @nx/web:file-server took the folder to serve from the old target's `outputPath`.
    for (const ref of served.get(candidate) ?? []) {
      const folder = fileOf(project, (plan as Extract<BuildPlan, {kind: 'app'}>).usual.outDir);
      edit(ref.project.file, (text) => insertProperty(text, ref.project.file, [...ref.project.targetsPath, ref.target, 'options'], 'staticFilePath', folder));
      notes.push({project, message: `${ref.project === project ? `its \`${ref.target}\` target` : `\`${ref.target}\` of ${ref.project.name}`} serves what \`${ref.to}\` writes, and has \`staticFilePath: ${folder}\` now: it took the folder from the old target's \`outputPath\``});
    }

    // With the old targets kept, what named them reads them under their new name, and runs as it did.
    for (const ref of keep ? refs.get(candidate)! : []) {
      const holder = (ref.project === project && targets.includes(ref.target)) || tests?.converts(ref.project, ref.target) ? `${ref.target}-legacy` : ref.target;
      const [named, , configuration] = ref.value.split(':');
      const value = [named, `${ref.to}-legacy`, ...(configuration === undefined ? [] : [configuration])].join(':');
      const at = [...ref.project.targetsPath, holder];
      edit(ref.project.file, (text) => (ref.where ? setProperty(text, ref.project.file, [...at, ...ref.where], ref.option, value) : insertProperty(text, ref.project.file, [...at, 'options'], ref.option, value)));
    }

    context.want('@push-based/vite-plugin-ngp', versions.plugin);
    context.want('vite', versions.vite);
    if (plan.kind === 'library') {
      context.want('rolldown-plugin-dts', versions.dts);
    }
  }
  if (able.length > 0) {
    wantSass(context, able.flatMap(({plan}) => (plan!.kind === 'app' ? [plan!.usual, ...plan!.byMode.values()] : [plan!]).map((s) => s.inlineStyleLanguage)));
  }

  if (workspace.readsViteConfigs && able.length > 0) {
    generalNotes.push('nx.json registers @nx/vite/plugin, which infers targets from a vite.config file, the new ones too: `nx show project <name>` says what `build` and `serve` are now.');
  }
  const described = (c: BuildCandidate): string => {
    const serve = serveOf(c);
    const olds = targetsOf(c).map((name) => `\`${name}${keep ? '-legacy' : ''}\``).join(' and ');
    const library = c.plan!.kind === 'library';
    if (kind === 'nx') {
      const runs = `\`${c.name}\` runs \`vite build\`${library ? ", the plugin's library build" : ''}${serve ? ` and \`${serve.name}\` runs \`vite\`` : ''}`;
      return keep ? `${runs}, and the old target${serve ? 's are' : ' is'} ${olds}` : `${runs}${library ? ',' : ''} now`;
    }
    const does = library ? 'Vite builds its package' : serve ? 'Vite builds and serves it' : 'Vite builds it';
    return keep ? `${does}, and the old target${serve ? 's are' : ' is'} ${olds}` : `${does}, and ${olds} ${serve ? 'are' : 'is'} out of angular.json`;
  };
  return {
    ...part,
    converted: able.length,
    skipped: skipped.length,
    done: able.length > 0 ? [`Converted ${able.length} build target${able.length === 1 ? '' : 's'} to Vite with vite-plugin-ngp:`, ...group(able.map((c) => ({project: c.project, message: described(c)})))] : [],
    left: skipped.flatMap((c) => problems.get(c)!.map((message) => ({project: c.project, message: `\`${c.name}\`: ${message}`}))),
    notes,
    generalNotes,
    run: next.length > 0 ? `Build${able.some((c) => serveOf(c)) ? ' and serve' : ''} with: ${next.slice(0, 4).join(', ')}.` : undefined,
    converts: (project, name) => able.some((c) => c.project === project && targetsOf(c).includes(name)),
  };
}

/**
 * Converts a workspace: its unit-test targets to Vitest with the plugin, and its build and
 * dev-server targets to Vite. Nothing is written for a target that says something the conversion
 * can't carry over: the report names the project and the reason.
 */
export function convert(host: Host, kind: Workspace['kind'], options: ConvertOptions, versions: Versions): Report {
  const workspace = kind === 'nx' ? readNxWorkspace(host) : readAngularWorkspace(host);
  const packageText = host.read('package.json');
  if (packageText === undefined) {
    throw new Error('There is no package.json here. Run the generator at the root of the workspace.');
  }
  const pkg = parseJson<PackageJson>(packageText, 'package.json');
  const installed = new Set([...Object.keys(pkg.dependencies ?? {}), ...Object.keys(pkg.devDependencies ?? {})]);
  const wanted = names(options.project);
  const kinds = names(options.targets);
  for (const kindOf of kinds) {
    if (kindOf !== 'test' && kindOf !== 'build') {
      throw new Error(`--targets takes test, build or both, and not ${kindOf}. A dev-server target converts with the build it serves.`);
    }
  }
  const testCandidates = kinds.length === 0 || kinds.includes('test') ? candidates(host, workspace, installed) : undefined;
  const builds = kinds.length === 0 || kinds.includes('build') ? buildCandidates(host, workspace, installed) : undefined;
  for (const name of wanted) {
    if (!workspace.projects.some((p) => p.name === name)) {
      const known = [...new Set([...(testCandidates?.found.filter((c) => !c.done).map((c) => c.project.name) ?? []), ...(builds?.found.map((c) => c.project.name) ?? [])])];
      throw new Error(`There is no project named ${name}.${known.length > 0 ? ` With ${builds ? 'a target to convert' : 'a unit-test target'}: ${known.join(', ')}.` : ''}`);
    }
  }

  const written: string[] = [];
  const write = (file: string, content: string): void => {
    // A file that says the same in a formatter's layout stays in that layout.
    if (!(/\.[cm]?ts$/.test(file) ? sameCode(host.read(file), content) : host.read(file) === content)) {
      host.write(file, content);
      written.push(file);
    }
  };
  const texts = new Map<string, string>();
  const edit = (file: string, change: (text: string) => string): void => {
    texts.set(file, change(texts.get(file) ?? host.read(file)!));
  };
  // package.json is edited as text too: its layout is the reader's.
  const added: string[] = [];
  const has = new Set(installed);
  const context: Context = {
    host,
    kind,
    workspace,
    pkg,
    installed,
    keep: options.keepLegacy === true,
    wanted,
    versions,
    write,
    edit,
    script: (name, command) => {
      if (parseJson<PackageJson>(texts.get('package.json') ?? packageText, 'package.json').scripts?.[name] !== command) {
        edit('package.json', (text) => setProperty(text, 'package.json', ['scripts'], name, command));
      }
    },
    want: (name, version) => {
      if (!has.has(name)) {
        has.add(name);
        // Where it goes in a sorted list. At the end of any other.
        edit('package.json', (text) => insertProperty(text, 'package.json', ['devDependencies'], name, version, Object.keys(parseJson<PackageJson>(text, 'package.json').devDependencies ?? {}).find((other) => other > name)));
        added.push(`${name} ${version}`);
      }
    },
    upgrade: (where, name, version, was) => {
      edit('package.json', (text) => setProperty(text, 'package.json', [where], name, version));
      added.push(`${name} ${version} (was ${was})`);
    },
  };

  const tests = testCandidates ? convertTests(context, testCandidates) : undefined;
  const built = builds ? convertBuilds(context, builds, tests) : undefined;
  const parts = [tests, built].filter((part): part is Part => part !== undefined);
  const trailing = parts.flatMap((part) => part.trailing);
  if (parts.every((part) => part.nothing !== undefined)) {
    return {lines: [...parts.map((part) => part.nothing!), ...trailing], converted: 0, skipped: 0, install: false};
  }
  for (const [file, text] of texts) {
    if (file !== 'package.json') {
      write(file, text);
    }
  }
  if (texts.has('package.json')) {
    write('package.json', texts.get('package.json')!);
  }

  const converted = parts.reduce((sum, part) => sum + part.converted, 0);
  const skipped = parts.reduce((sum, part) => sum + part.skipped, 0);
  const lines = parts.flatMap((part) => part.done);
  // A name that was asked for and that nothing had a target of to convert.
  const passed = wanted.filter((name) => !parts.some((part) => part.now.has(name)));
  if (passed.length > 0) {
    lines.push(`Not converted: ${passed.map((name) => `${name} ${parts.some((part) => part.before.has(name)) ? 'was converted before' : builds ? 'has no target to convert' : 'has no unit-test target'}`).join(', ')}.`);
  }
  lines.push(...parts.flatMap((part) => part.info));
  if (skipped > 0) {
    lines.push(`Left ${skipped} as ${skipped === 1 ? 'it is' : 'they are'}:`, ...group(parts.flatMap((part) => part.left)));
  }
  const notes = parts.flatMap((part) => part.notes);
  const generalNotes = parts.flatMap((part) => part.generalNotes);
  if (notes.length > 0 || generalNotes.length > 0) {
    lines.push('To check:', ...group(notes), ...generalNotes.map((note) => `  - ${note}`));
  }
  lines.push(...trailing);
  if (written.length > 0) {
    const shown = written.length > 12 ? [...written.slice(0, 10), `${written.length - 10} more`] : written;
    lines.push(`Wrote ${shown.join(', ')}.`);
  }
  if (added.length > 0) {
    lines.push(`Added to package.json: ${added.join(', ')}.`);
  }
  lines.push(...parts.flatMap((part) => (part.run ? [part.run] : [])));
  if (converted > 0) {
    lines.push('What to check after a conversion: https://push-based.github.io/vite-plugin-ngp/converting-a-workspace/');
  }
  return {lines, converted, skipped, install: added.length > 0};
}
