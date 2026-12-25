// The `convert` generator, without Nx or the Angular CLI in it: it reads a workspace through a
// `Host`, moves the unit-test targets it can to Vitest with the plugin, and says what it did.
// `nx.ts` and `ng.ts` give it each tool's tree.

import * as path from 'node:path/posix';
import {copyProperty, insertProperty, parseJson, renameProperty, setProperty} from '../json.js';
import {type ConfigProject, SHARED, allSettings, commonSettings, ownSettings, renderConfig, renderOwn, renderSetup} from './render.js';
import {type Plan, type Ref, type Settings, planUnitTest, toRef} from './unit-test.js';
import {type Host, type Options, type Project, type Target, type Workspace, isUnitTest, isVitestCommand, readAngularWorkspace, readNxWorkspace, resolveTarget, targetDefault, unreadDefault} from './workspace.js';

export interface ConvertOptions {
  /** The projects to convert, by name: one, several, or a comma-separated list. All of them when left out. */
  project?: string | string[];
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
  /** What the unit-test target is, or will be, called: `test-legacy`. */
  legacy: string;
  /** Whether an earlier run converted it already. */
  done: boolean;
  /** The unit-test target, merged with nx.json's default. */
  target: Target;
  plan: Plan;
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

/** The target the generator writes: a command that runs Vitest for the project `TEST_PROJECT` names. Any other Vitest command is the workspace's own. */
function isOurs(target: Target | undefined): boolean {
  return isVitestCommand(target) && (target?.options?.['env'] as Options | undefined)?.['TEST_PROJECT'] !== undefined;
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

/** A project's unit-test target: one to convert, or one an earlier run converted. */
function candidates(host: Host, workspace: Workspace, installed: ReadonlySet<string>): {found: Candidate[]; extra: Map<Project, string[]>} {
  const found: Candidate[] = [];
  const extra = new Map<Project, string[]>();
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
    // A project has one set of settings: the target an earlier run converted, or the first.
    const chosen = usable.find((c) => c.done) ?? usable[0];
    if (chosen) {
      found.push(chosen);
      if (usable.length > 1) {
        extra.set(project, usable.filter((c) => c !== chosen).map((c) => c.name));
      }
    }
  }
  return {found, extra};
}

/** Where a project's own setup file goes: the first of two names that's free, or that the generator wrote. */
function ownSetupFile(host: Host, project: Project, providersFile: string | undefined, done: boolean): string | undefined {
  const files = ['test-setup.ts', 'test-setup.testbed.ts'].map((name) => path.join(project.sourceRoot, name));
  const written = files.find((file) => host.read(file) === renderSetup(file, providersFile));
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

  const {found, extra} = candidates(host, workspace, installed);
  const wanted = names(options.project);
  for (const name of wanted) {
    if (!workspace.projects.some((p) => p.name === name)) {
      const known = found.filter((c) => !c.done).map((c) => c.project.name);
      throw new Error(`There is no project named ${name}.${known.length > 0 ? ` With a unit-test target: ${known.join(', ')}.` : ''}`);
    }
  }
  const selected = found.filter((c) => !c.done && (wanted.length === 0 || wanted.includes(c.project.name)));
  const old = found.filter((c) => c.done);

  const lines: string[] = [];
  // In an Nx workspace that keeps projects in angular.json, Nx reads those too. This generator's Nx side doesn't.
  const inAngularJson = kind === 'nx' && host.exists('angular.json') ? candidates(host, readAngularWorkspace(host), installed).found.filter((c) => !c.done && c.plan.problems.length === 0).length : 0;
  const elsewhere =
    inAngularJson > 0
      ? `angular.json has ${inAngularJson} unit-test target${inAngularJson === 1 ? '' : 's'}, which \`nx g\` doesn't convert: run \`ng g @push-based/vite-plugin-ngp:convert\` for ${inAngularJson === 1 ? 'it' : 'them'}.`
      : undefined;
  if (selected.length === 0) {
    const asked = wanted.filter((name) => !old.some((c) => c.project.name === name));
    lines.push(
      old.length > 0 && asked.length === 0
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
    lines.push(`Not converted: ${passed.map((name) => `${name} ${old.some((c) => c.project.name === name) ? 'was converted before' : 'has no unit-test target'}`).join(', ')}.`);
  }

  // What stops a project: its own target, a name that's taken, or a config that can't hold it.
  const problems = new Map<Candidate, string[]>(selected.map((c) => [c, [...c.plan.problems]]));
  const setups = new Map<Candidate, string>();
  for (const candidate of [...old, ...selected]) {
    const {project, plan, legacy, done} = candidate;
    const providers = plan.settings.providersFile ? fileOf(project, plan.settings.providersFile) : undefined;
    if (!done && project.targets[legacy]) {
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
      const unread = unreadDefault(workspace, [candidate.name, legacy], project.targets[candidate.name]?.executor) ?? unreadDefault(workspace, [], 'nx:run-commands');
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
  // A project an earlier run converted, with its old target deleted since: nothing says any more what the config holds for it.
  const orphans =
    kind !== 'nx'
      ? []
      : workspace.projects.flatMap((project) => (old.some((c) => c.project === project) ? [] : Object.keys(project.targets).map((name) => resolveTarget(workspace, project, name)).filter(isOurs)));
  // An earlier run's command says which file it wrote.
  const earlier = [...old.map((c) => resolveTarget(workspace, c.project, c.name)), ...orphans].map((target) => / --config (\S+)/.exec(String(target?.options?.['command']))?.[1] ?? 'vitest.config.mts')[0];
  // A root config that isn't the generator's is the workspace's own, and the generator writes beside it. So
  // it does where a plugin of Nx loads every vitest.config it finds: this one loads for one project at a time.
  const theirs = CONFIG_NAMES.some((name) => host.exists(name) && !host.read(name)?.includes(MARKER));
  const configFile = earlier ?? (theirs || workspace.readsVitestConfigs ? 'vitest.ngp.config.mts' : 'vitest.config.mts');
  const atConfig = kind === 'nx' ? host.read(configFile) : undefined;
  const inUse = old.length + orphans.length > 0;
  // A config of the generator's that no target runs is left from a conversion that was undone, and is written again.
  const existing = !inUse && atConfig?.includes(MARKER) ? undefined : atConfig;
  // With old targets deleted, the generator can't write the config again: it would drop what it said for their projects.
  const gone = existing !== undefined && orphans.length > 0;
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
      workspace.projects.every((p) => !p.targets[name] || mineOrOld.has(p) || (isOurs(byName) && p.targets[name].executor === undefined));
    const oldDefault = byName !== undefined && !isOurs(byName) && (byName.executor === undefined || isUnitTest(byName));
    // An earlier run that converted some projects left the old default in place, with a copy for the renamed targets.
    const copied = oldDefault && JSON.stringify(workspace.targetDefaults[legacy]) === JSON.stringify(byName);
    const free = byName === undefined || isOurs(byName) || (oldDefault && (workspace.targetDefaults[legacy] === undefined || copied));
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
    const reference = commonSettings((old.length > 0 ? old : able.length > 0 ? able : selected).map((c) => ({key: key(c.project), name: c.project.name, settings: c.plan.settings})));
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
    if (host.read(file) !== content) {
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
      write(path.join(project.root, 'vitest.config.mts'), renderConfig({kind, projects: [{key: key(project), name: project.name, settings}], legacy}));
      write(setup, renderSetup(setup, plan.settings.providersFile ? fileOf(project, plan.settings.providersFile) : undefined));
      edit('angular.json', (text) => renameProperty(text, 'angular.json', project.targetsPath, name, legacy));
    }
    // `ng test` has no target left to run for these, so the scripts say how to run each.
    // In angular.json's order, whatever order the projects were converted in: a later run finds the script it wrote.
    const all = [...old, ...able].sort((a, b) => workspace.projects.indexOf(a.project) - workspace.projects.indexOf(b.project));
    const root = rootFlag;
    // What `ng test` still runs: a `test` target of a project the generator left, or never looked at.
    const stillNg = workspace.projects.some((p) => p.targets['test'] && !all.some((c) => c.project === p && c.name === 'test'));
    ngLeft = stillNg;
    const test = pkg.scripts?.['test'];
    const once = test !== undefined && /^ng test (--no-watch|--watch=false)$/.test(test);
    // What an earlier run wrote for the projects it converted, and nothing else: a script that was edited since is
    // the reader's, and so is one that ran Vitest before any run.
    const chain = old.map(({project}) => `vitest run${root(project)}`).join(' && ');
    const wrote = old.length === 0 ? [] : [...(old.length === 1 ? [`vitest${root(old[0].project)}`] : []), chain, ...['ng test', 'ng test --no-watch', 'ng test --watch=false'].map((ng) => `${chain} && ${ng}`)];
    const earlierScript = test !== undefined && wrote.includes(test);
    const mine = test === undefined || test === 'ng test' || once || earlierScript;
    // What runs a project that stays on `ng test`: the script as it was.
    const ngTest = once ? test : ((earlierScript ? / && (ng test.*)$/.exec(test)?.[1] : undefined) ?? 'ng test');
    if (all.length === 1) {
      scripts['test:legacy'] = pkg.scripts?.['test:legacy'] ?? `ng run ${all[0].project.name}:${all[0].legacy}`;
    } else {
      for (const {project, legacy, plan} of all) {
        scripts[`test:${project.name}`] = pkg.scripts?.[`test:${project.name}`] ?? `vitest${plan.once ? ' run' : ''}${root(project)}`;
        scripts[`test:${project.name}:legacy`] = pkg.scripts?.[`test:${project.name}:legacy`] ?? `ng run ${project.name}:${legacy}`;
      }
    }
    if (mine) {
      // On its own `vitest` watches in a terminal and runs once on CI, as `ng test` did.
      scripts['test'] =
        all.length === 1 && !stillNg
          ? `vitest${once || all[0].plan.once || /^vitest run\b/.test(test ?? '') ? ' run' : ''}${root(all[0].project)}`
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
    const legacyOf = (old[0] ?? able[0]).legacy;

    const before = old.map((c) => withSetup(c, setupFile));
    const all = [...before, ...able.map((c) => withSetup(c, setupFile))];
    if (existing === undefined || (!gone && before.length > 0 && existing === renderConfig({kind, projects: before, legacy: legacyOf}))) {
      write(configFile, renderConfig({kind, projects: all, legacy: legacyOf}));
    } else {
      lines.push(
        gone
          ? `${configFile} was written for projects whose old targets are gone, so it stays as it is.`
          : `${configFile} isn't what the generator would write today for the projects converted before, so it stays as it is: it was edited, or what their old targets and the workspace say has changed.`,
      );
      const common = gone || before.length === 0 ? undefined : commonSettings(before);
      const additions = able.map((c) => withSetup(c, setupFile)).flatMap((p) => {
        const own = common ? ownSettings(p.settings, common) : allSettings(p.settings);
        return Object.keys(own).length > 0 ? [`  ${renderOwn(kind, p.key, own)},`] : [];
      });
      if (additions.length > 0) {
        lines.push(
          gone
            ? 'Check that it says this for the projects converted now, in its PROJECTS table or for every project:'
            : "These projects set what the others it was written for don't. Give each a line in its PROJECTS table, and read the setting from `own` where the config uses it:",
          ...additions,
        );
        if (additions.some((line) => line.includes('coverageConfigDefaults')) && !existing.includes('coverageConfigDefaults')) {
          lines.push("`coverageConfigDefaults` comes from 'vitest/config'.");
        }
      }
      // What a config says once for every project, and a table line can't.
      const needs = (what: (settings: Settings) => boolean, said: string, code: string, why: string): void => {
        const who = able.filter((c) => what(c.plan.settings)).map((c) => c.project.name);
        if (who.length > 0 && !existing.includes(said)) {
          lines.push(`The config also needs \`${code}\`: ${why} (${who.length > 4 ? `${who.slice(0, 3).join(', ')} and ${who.length - 3} more` : who.join(', ')}).`);
        }
      };
      needs((settings) => settings.tsconfigPaths, 'tsconfigPaths', 'resolve: {tsconfigPaths: true}', 'the tsconfig has `paths`');
      needs((settings) => settings.decoratorMetadata, 'emitDecoratorMetadata', 'oxc: {decorator: {legacy: true, emitDecoratorMetadata: false}}', 'the tsconfig has `emitDecoratorMetadata`');
    }
    if (all.some((p) => p.settings.setupFiles[0] === `workspace:${setupFile}`)) {
      if (host.exists(setupFile) && host.read(setupFile) !== renderSetup(setupFile, undefined)) {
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
          if (copied) {
            return setProperty(text, 'nx.json', ['targetDefaults'], name, definition);
          }
          const renamed = byName ? renameProperty(text, 'nx.json', ['targetDefaults'], name, legacy) : text;
          return insertProperty(renamed, 'nx.json', ['targetDefaults'], name, definition, legacy);
        });
        // What that earlier run wrote out in each project is the default now, but for what the project said itself.
        for (const candidate of old.filter((c) => c.name === name)) {
          const {project} = candidate;
          const now = project.targets[name] as Record<string, unknown>;
          const untouched = JSON.stringify(now['options']) === JSON.stringify(definition['options']) && Object.keys(now).every((k) => k === 'executor' || k === 'options' || (RUNS as readonly string[]).includes(k));
          if (untouched) {
            edit(project.file, (text) => setProperty(text, project.file, project.targetsPath, name, below(now, ownOf(project.targets[candidate.legacy]))));
          }
        }
      } else if (!shared && oldDefault && workspace.targetDefaults[legacy] === undefined) {
        // The renamed targets keep the default they had under the old name, as it's written.
        edit('nx.json', (text) => copyProperty(text, 'nx.json', ['targetDefaults'], name, legacy));
      }
      for (const candidate of mine) {
        const {project} = candidate;
        const full = definitionOf(candidate.target);
        // Where the default isn't taken, the target says all of it, and says away what a default that stays would add.
        const said = Object.fromEntries(Object.entries(UNSAID).filter(([k]) => stay?.value[k as keyof Target] !== undefined && full[k] === undefined));
        const now = shared ? below(full, ownOf(project.targets[name])) : {...full, ...said};
        edit(project.file, (text) => insertProperty(renameProperty(text, project.file, project.targetsPath, name, legacy), project.file, project.targetsPath, name, now, legacy));
      }
    }
    if (workspace.unknownPlugins.length > 0) {
      generalNotes.push(
        `nx.json registers ${workspace.unknownPlugins.join(', ')}, and a plugin can give projects a target no project.json shows. So nx.json's default stays as it is, and each converted project says its target in full.`,
      );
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
      ...group(able.map((c) => ({project: c.project, message: `\`${c.name}\` runs Vitest, and the old target is \`${c.legacy}\``}))),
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
