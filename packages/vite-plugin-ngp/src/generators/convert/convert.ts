// The `convert` generator, without Nx or the Angular CLI in it: it reads a workspace through a
// `Host`, moves the unit-test targets it can to Vitest with the plugin, and says what it did.
// `nx.ts` and `ng.ts` give it each tool's tree.

import * as path from 'node:path/posix';
import {copyProperty, insertProperty, parseJson, renameProperty, setProperty} from '../json.js';
import {type ConfigProject, SHARED, allSettings, commonSettings, ownSettings, renderConfig, renderOwn, renderSetup} from './render.js';
import {type Plan, type Ref, type Settings, planUnitTest, toRef} from './unit-test.js';
import {type Host, type Project, type Target, type Workspace, isUnitTest, isVitestCommand, readAngularWorkspace, readNxWorkspace, resolveTarget, targetDefault} from './workspace.js';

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
      const done = base !== undefined && (workspace.kind === 'nx' ? isVitestCommand(now) : now === undefined);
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
  if (selected.length === 0) {
    const asked = wanted.filter((name) => !old.some((c) => c.project.name === name));
    lines.push(
      old.length > 0 && asked.length === 0
        ? `Nothing to convert: ${wanted.length > 0 ? wanted.join(', ') : 'every unit-test target'} was converted before.`
        : `Nothing to convert: ${asked.length > 0 ? asked.join(', ') : 'the workspace'} has no target that runs @angular/build:unit-test or @nx/angular:unit-test.`,
    );
    return {lines, converted: 0, skipped: 0, install: false};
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
      if (config) {
        problems.get(candidate)!.push(`it already has a Vitest config, ${config}`);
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
  const earlier = old.map((c) => / --config (\S+)/.exec(String(resolveTarget(workspace, c.project, c.name)?.options?.['command']))?.[1]).find(Boolean);
  // A root config that isn't the generator's is the workspace's own, and the generator writes beside it. So
  // it does where a plugin of Nx loads every vitest.config it finds: this one loads for one project at a time.
  const theirs = CONFIG_NAMES.some((name) => host.exists(name) && !host.read(name)?.includes(MARKER));
  const configFile = earlier ?? (old.length === 0 && (theirs || workspace.readsVitestConfigs) ? 'vitest.ngp.config.mts' : 'vitest.config.mts');
  const existing = kind === 'nx' ? host.read(configFile) : undefined;
  // The generator's own config, with the old targets it was written from deleted, can't be written again.
  const gone = old.length === 0 && existing !== undefined;

  /** Whether nx.json's default for `name` is the generator's to take, and what is there now. */
  const defaultOf = (name: string, mine: Candidate[]) => {
    const legacy = mine[0].legacy;
    const byName = workspace.targetDefaults[name];
    const mineOrOld = new Set([...mine, ...old.filter((c) => c.name === name)].map((c) => c.project));
    // A target of that name the generator can't read, from a package.json or a plugin, has the default too.
    const everyProject = !workspace.unseenTargets.has(name) && workspace.projects.every((p) => !p.targets[name] || mineOrOld.has(p));
    const oldDefault = byName !== undefined && !isVitestCommand(byName) && (byName.executor === undefined || isUnitTest(byName));
    // An earlier run that converted some projects left the old default in place, with a copy for the renamed targets.
    const copied = oldDefault && JSON.stringify(workspace.targetDefaults[legacy]) === JSON.stringify(byName);
    const free = byName === undefined || isVitestCommand(byName) || (oldDefault && (workspace.targetDefaults[legacy] === undefined || copied));
    return {legacy, byName, oldDefault, copied, shared: host.exists('nx.json') && everyProject && free};
  };

  if (kind === 'nx' && able.length + old.length > 0) {
    // Every project in the one config runs in Node, or in the same browsers.
    const reference = commonSettings((old.length > 0 ? old : able).map((c) => ({key: key(c.project), name: c.project.name, settings: c.plan.settings})));
    for (const candidate of [...able]) {
      const differs = SHARED.filter((k) => JSON.stringify(candidate.plan.settings[k]) !== JSON.stringify(reference[k]));
      if (differs.length > 0) {
        refuse([candidate], `it sets ${differs.map((k) => `\`${k}\`` ).join(' and ')} differently from most projects, and the workspace's one config has to agree on it`);
      } else if (gone && candidate.plan.settings.browsers.length > 0 !== /\bbrowser:\s*\{/.test(existing!)) {
        refuse([candidate], `it runs ${candidate.plan.settings.browsers.length > 0 ? 'in a browser' : 'without a browser'}, and ${configFile}, which the generator can't write again, doesn't`);
      }
    }
    // Where nx.json's default stays, Nx gives the new target the default's options as well: as flags of the command.
    for (const name of new Set(able.map((c) => c.name))) {
      const mine = able.filter((c) => c.name === name);
      const {byName, shared} = defaultOf(name, mine);
      if (!shared && byName && byName.executor === undefined && Object.keys(byName.options ?? {}).length > 0) {
        refuse(mine, `nx.json's default for \`${name}\` has options and names no executor, and other projects keep it, so Nx would pass its options to Vitest: give that default the executor it's for`);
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
  const scriptNotes: string[] = [];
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
    const all = [...old, ...able];
    const root = (project: Project): string => (project.root ? ` --root ${project.root}` : '');
    // What `ng test` still runs: a `test` target of a project the generator left, or never looked at.
    const stillNg = workspace.projects.some((p) => p.targets['test'] && !all.some((c) => c.project === p && c.name === 'test'));
    ngLeft = stillNg;
    const test = pkg.scripts?.['test'];
    const once = test !== undefined && /^ng test (--no-watch|--watch=false)$/.test(test);
    // What an earlier run wrote, and nothing more: a script that was edited since is the reader's, and
    // so is one that ran Vitest before any run.
    const earlierScript = old.length > 0 ? /^vitest( run)?( --root \S+)?( && vitest run( --root \S+)?)*( && (ng test( --no-watch| --watch=false)?))?$/.exec(test ?? '') : null;
    const mine = test === undefined || test === 'ng test' || once || earlierScript !== null;
    // What runs a project that stays on `ng test`: the script as it was.
    const ngTest = once ? test : (earlierScript?.[6] ?? 'ng test');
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
      next.push(all.length === 1 ? 'npm test' : `npm run test:${able[0].project.name}`);
    } else {
      next.push(all.length === 1 ? `npx vitest${root(able[0].project)}` : `npm run test:${able[0].project.name}`);
    }
    // A script of the reader's own that calls `ng test` runs nothing of these projects any more.
    const calling = Object.entries(pkg.scripts ?? {}).filter(([name, command]) => /\bng test\b/.test(command) && !(name === 'test' && mine)).map(([name]) => name);
    if (calling.length > 0) {
      scriptNotes.push(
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
    const command = configFile === 'vitest.config.mts' ? 'vitest run' : `vitest run --config ${configFile}`;
    const legacyOf = (old[0] ?? able[0]).legacy;

    const before = old.map((c) => withSetup(c, setupFile));
    const all = [...before, ...able.map((c) => withSetup(c, setupFile))];
    if (existing === undefined || (before.length > 0 && existing === renderConfig({kind, projects: before, legacy: legacyOf}))) {
      write(configFile, renderConfig({kind, projects: all, legacy: legacyOf}));
    } else {
      lines.push(
        gone
          ? `${configFile} was written for projects whose old targets are gone, so it stays as it is.`
          : `${configFile} has changed since the generator wrote it, so it stays as it is.`,
      );
      const common = gone ? undefined : commonSettings(before);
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
      const {legacy, target} = mine[0];
      const environment = mine[0].plan.settings.browsers.length > 0 ? '@vitest/browser-playwright' : mine[0].plan.settings.environment;
      const ours = [`{workspaceRoot}/${configFile}`, `{workspaceRoot}/${setupFile}`];
      const packages = {externalDependencies: ['vitest', 'vite', '@push-based/vite-plugin-ngp', environment]};
      /** The old inputs with the generator's files behind them. The packages a run depends on are new. */
      const inputsOf = (inputs: unknown[]): unknown[] => {
        const kept = inputs.filter((input) => typeof input === 'string' || !(input && typeof input === 'object' && 'externalDependencies' in input));
        return [...kept, ...ours.filter((file) => !kept.includes(file)), packages];
      };
      /** What a target says about when it runs and what it leaves behind, which the new one says too. */
      const kept = (from: Target | undefined): {before: Record<string, unknown>; after: Record<string, unknown>} => ({
        before: {...(from?.cache !== undefined ? {cache: from.cache} : {})},
        after: {
          ...(from?.dependsOn ? {dependsOn: from.dependsOn} : {}),
          ...(from?.inputs ? {inputs: inputsOf(from.inputs)} : {}),
          ...(from?.outputs ? {outputs: from.outputs} : {}),
          ...(from?.parallelism !== undefined ? {parallelism: from.parallelism} : {}),
        },
      });
      /** The new target in full. Without inputs of its own it takes Nx's usual ones, and the generator's files. */
      const definitionOf = (from: Target | undefined): Record<string, unknown> => {
        const {before, after} = kept({...from, inputs: from?.inputs ?? ['default', workspace.namedInputs['production'] ? '^production' : '^default']});
        return {...before, executor: 'nx:run-commands', options: {command, env: {TEST_PROJECT: '{projectRoot}'}}, ...after};
      };
      /** What a project's own target adds to nx.json's default. */
      const ownOf = (own: Target | undefined): Record<string, unknown> => {
        const {before, after} = kept(own);
        return {...before, ...after};
      };

      // nx.json's default for the name is the generator's to take when every project with a
      // target of that name runs the generator's, and nothing else is written there.
      const {byName, oldDefault, copied, shared} = defaultOf(name, mine);
      // What nx.json's default says for every project.
      const definition = definitionOf(targetDefault(workspace, name, target));
      if (shared && !isVitestCommand(byName)) {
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
          if (JSON.stringify(project.targets[name]) === JSON.stringify(definitionOf(candidate.target))) {
            edit(project.file, (text) => setProperty(text, project.file, project.targetsPath, name, ownOf(project.targets[candidate.legacy])));
          }
        }
      } else if (!shared && oldDefault && workspace.targetDefaults[legacy] === undefined) {
        // The renamed targets keep the default they had under the old name, as it's written.
        edit('nx.json', (text) => copyProperty(text, 'nx.json', ['targetDefaults'], name, legacy));
      }
      for (const candidate of mine) {
        const {project} = candidate;
        const now = shared ? ownOf(project.targets[name]) : definitionOf(candidate.target);
        edit(project.file, (text) => insertProperty(renameProperty(text, project.file, project.targetsPath, name, legacy), project.file, project.targetsPath, name, now, legacy));
      }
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
      ['@vitest/coverage-v8', versions.vitest, settings.some((s) => s.coverage?.['enabled'] === true) && !installed.has('@vitest/coverage-istanbul')],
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
  if (notes.length > 0 || scriptNotes.length > 0) {
    lines.push('To check:', ...group(notes), ...scriptNotes.map((note) => `  - ${note}`));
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
