// The `convert` generator, without Nx or the Angular CLI in it: it reads a workspace through a
// `Host`, moves the unit-test targets it can to Vitest with the plugin, and says what it did.
// `nx.ts` and `ng.ts` give it each tool's tree.

import * as path from 'node:path/posix';
import {copyProperty, insertProperty, parseJson, removeProperty, renameProperty, setProperty} from '../json.js';
import {type ConfigProject, SHARED, allSettings, commonSettings, configSource, fromRecord, isConfigOf, ownSettings, readRecord, renderConfig, renderOwn, renderSetup, withoutRecord} from './render.js';
import {type Plan, type Ref, type Settings, planUnitTest, toRef} from './unit-test.js';
import {type Host, type Options, type Project, type Target, type Workspace, isUnitTest, readAngularWorkspace, readNxWorkspace, resolveTarget, targetDefault, unreadDefault} from './workspace.js';

export interface ConvertOptions {
  /** The projects to convert, by name: one, several, or a comma-separated list. All of them when left out. */
  project?: string | string[];
  /** Keeps each old target beside the new one, as `<name>-legacy`. Left out, the old target is deleted. */
  keepLegacy?: boolean;
}

/** The versions the generator writes into package.json for what a workspace doesn't have yet. */
export interface Versions {
  /** This package's own version. */
  plugin: string;
  vite: string;
  vitest: string;
  jsdom: string;
  playwright: string;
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

const CONFIG_NAMES = ['ts', 'mts', 'cts', 'js', 'mjs', 'cjs'].map((ext) => `vitest.config.${ext}`);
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
export function convert(host: Host, kind: Workspace['kind'], options: ConvertOptions, versions: Versions): Report {
  const workspace = kind === 'nx' ? readNxWorkspace(host) : readAngularWorkspace(host);
  const packageText = host.read('package.json');
  if (packageText === undefined) {
    throw new Error('There is no package.json here. Run the generator at the root of the workspace.');
  }
  const pkg = parseJson<PackageJson>(packageText, 'package.json');
  const installed = new Set([...Object.keys(pkg.dependencies ?? {}), ...Object.keys(pkg.devDependencies ?? {})]);
  const tool = kind === 'nx' ? 'nx' : 'ng';
  const keep = options.keepLegacy === true;

  const {found, extra, earlier} = candidates(host, workspace, installed);
  const wanted = names(options.project);
  for (const name of wanted) {
    if (!workspace.projects.some((p) => p.name === name)) {
      const known = found.filter((c) => !c.done).map((c) => c.project.name);
      throw new Error(`There is no project named ${name}.${known.length > 0 ? ` With a unit-test target: ${known.join(', ')}.` : ''}`);
    }
  }
  const selected = found.filter((c) => !c.done && (wanted.length === 0 || wanted.includes(c.project.name)));
  const old = found.filter((c) => c.done);
  const convertedBefore = (name: string): boolean => old.some((c) => c.project.name === name) || earlier.some((e) => e.project.name === name);

  const lines: string[] = [];
  // In an Nx workspace that keeps projects in angular.json, Nx reads those too. This generator's Nx side doesn't.
  const inAngularJson = kind === 'nx' && host.exists('angular.json') ? candidates(host, readAngularWorkspace(host), installed).found.filter((c) => !c.done && c.plan.problems.length === 0).length : 0;
  const elsewhere =
    inAngularJson > 0
      ? `angular.json has ${inAngularJson} unit-test target${inAngularJson === 1 ? '' : 's'}, which \`nx g\` doesn't convert: run \`ng g @push-based/vite-plugin-ngp:convert\` for ${inAngularJson === 1 ? 'it' : 'them'}.`
      : undefined;
  if (selected.length === 0) {
    const asked = wanted.filter((name) => !convertedBefore(name));
    lines.push(
      old.length + earlier.length > 0 && asked.length === 0
        ? `Nothing to convert: ${wanted.length > 0 ? wanted.join(', ') : 'every unit-test target'} was converted before.`
        : `Nothing to convert: ${asked.length > 0 ? asked.join(', ') : 'the workspace'} has no target that runs @angular/build:unit-test or @nx/angular:unit-test.`,
    );
    if (elsewhere) {
      lines.push(elsewhere);
    }
    return {lines, converted: 0, skipped: 0, install: false};
  }
  // A name that was asked for and isn't among them.
  const passed = wanted.filter((name) => !selected.some((c) => c.project.name === name));
  if (passed.length > 0) {
    lines.push(`Not converted: ${passed.map((name) => `${name} ${convertedBefore(name) ? 'was converted before' : 'has no unit-test target'}`).join(', ')}.`);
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

  for (const [file, text] of texts) {
    write(file, text);
  }

  // What the config needs installed, and the scripts. package.json is edited as text too: its layout is the reader's.
  const added: string[] = [];
  if (able.length > 0) {
    let text = packageText;
    for (const [name, command] of Object.entries(scripts)) {
      if (pkg.scripts?.[name] !== command) {
        text = setProperty(text, 'package.json', ['scripts'], name, command);
      }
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
      if (needed && !installed.has(name)) {
        // Where it goes in a sorted list. At the end of any other.
        const after = Object.keys(parseJson<PackageJson>(text, 'package.json').devDependencies ?? {}).find((other) => other > name);
        text = insertProperty(text, 'package.json', ['devDependencies'], name, version, after);
        added.push(`${name} ${version}`);
      }
    }
    // The plugin's setup file is written for Vitest 5. @angular/build runs on 4 and on 5, and the
    // packages Vitest releases under its own version go with it.
    for (const where of ['dependencies', 'devDependencies'] as const) {
      for (const [name, range] of Object.entries(pkg[where] ?? {})) {
        if (WITH_VITEST.has(name) && Number(/\d+/.exec(range)?.[0]) < 5) {
          text = setProperty(text, 'package.json', [where], name, versions.vitest);
          added.push(`${name} ${versions.vitest} (was ${range})`);
        }
      }
    }
    write('package.json', text);
  }

  if (able.length > 0) {
    lines.unshift(
      `Converted ${able.length} unit-test target${able.length === 1 ? '' : 's'} to Vitest with vite-plugin-ngp:`,
      ...group(
        able.map((c) => ({
          project: c.project,
          message: keep ? `\`${c.name}\` runs Vitest, and the old target is \`${c.legacy}\`` : kind === 'nx' ? `\`${c.name}\` runs Vitest now` : `Vitest runs its specs, and \`${c.name}\` is out of angular.json`,
        })),
      ),
    );
  }
  if (skipped.length > 0) {
    lines.push(`Left ${skipped.length} as ${skipped.length === 1 ? 'it is' : 'they are'}:`, ...group(skipped.flatMap((c) => problems.get(c)!.map((message) => ({project: c.project, message})))));
  }
  if (notes.length > 0 || generalNotes.length > 0) {
    lines.push('To check:', ...group(notes), ...generalNotes.map((note) => `  - ${note}`));
  }
  if (elsewhere) {
    lines.push(elsewhere);
  }
  if (written.length > 0) {
    const shown = written.length > 12 ? [...written.slice(0, 10), `${written.length - 10} more`] : written;
    lines.push(`Wrote ${shown.join(', ')}.`);
  }
  if (added.length > 0) {
    lines.push(`Added to package.json: ${added.join(', ')}.`);
  }
  if (next.length > 0) {
    lines.push(`Run them with: ${next.slice(0, 3).join(', ')}${tool === 'nx' ? '' : ngLeft ? ' (`ng test` runs the projects that stay on it)' : ' (`ng test` has no target left)'}.`);
  }
  if (able.length > 0) {
    lines.push('What to check after a conversion: https://push-based.github.io/vite-plugin-ngp/converting-a-workspace/');
  }
  return {lines, converted: able.length, skipped: skipped.length, install: added.length > 0};
}
