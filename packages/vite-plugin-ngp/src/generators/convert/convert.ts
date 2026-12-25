// The `convert` generator, without Nx or the Angular CLI in it: it reads a workspace through a
// `Host`, moves the unit-test targets it can to Vitest with the plugin, and says what it did.
// `nx.ts` and `ng.ts` give it each tool's tree.

import * as path from 'node:path/posix';
import {insertProperty, parseJson, renameProperty, setProperty} from '../json.js';
import {type ConfigProject, SHARED, commonSettings, ownSettings, renderConfig, renderOwn, renderSetup} from './render.js';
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
    if (usable.length > 0) {
      found.push(usable[0]);
      if (usable.length > 1) {
        extra.set(project, usable.slice(1).map((c) => c.name));
      }
    }
  }
  return {found, extra};
}

/** Where a project's own setup file goes: the first of two names that's free, or that the generator wrote. */
function ownSetupFile(host: Host, project: Project, providersFile: string | undefined): string | undefined {
  const files = ['test-setup.ts', 'test-setup.testbed.ts'].map((name) => path.join(project.sourceRoot, name));
  return files.find((file) => host.read(file) === renderSetup(file, providersFile)) ?? files.find((file) => !host.exists(file));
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
      const file = ownSetupFile(host, project, providers);
      if (file) {
        setups.set(candidate, file);
      } else if (!done) {
        problems.get(candidate)!.push(`${path.join(project.sourceRoot, 'test-setup.ts')} and test-setup.testbed.ts are both taken`);
      }
    }
  }

  // One config for an Nx workspace: every project in it runs in Node, or in the same browsers.
  let able = selected.filter((c) => problems.get(c)!.length === 0);
  if (kind === 'nx' && able.length + old.length > 0) {
    const reference = commonSettings((old.length > 0 ? old : able).map((c) => ({key: key(c.project), name: c.project.name, settings: c.plan.settings})));
    for (const candidate of able) {
      const differs = SHARED.filter((k) => JSON.stringify(candidate.plan.settings[k]) !== JSON.stringify(reference[k]));
      if (differs.length > 0) {
        problems.get(candidate)!.push(`it sets ${differs.map((k) => `\`${k}\``).join(' and ')} differently from most projects, and the workspace's one config has to agree on it`);
      }
    }
    able = able.filter((c) => problems.get(c)!.length === 0);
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
  if (able.length > 0 && kind === 'angular') {
    for (const candidate of able) {
      const {project, plan, name, legacy} = candidate;
      const setup = setups.get(candidate)!;
      const settings: Settings = {...plan.settings, setupFiles: [toRef(project, setup), ...plan.settings.setupFiles]};
      write(path.join(project.root, 'vitest.config.mts'), renderConfig({kind, projects: [{key: key(project), name: project.name, settings}], legacy}));
      write(setup, renderSetup(setup, plan.settings.providersFile ? fileOf(project, plan.settings.providersFile) : undefined));
      edit('angular.json', (text) => renameProperty(text, 'angular.json', project.targetsPath, name, legacy));
    }
    // `ng test` has no target left to run, so the scripts say how to run each.
    const all = [...old, ...able];
    const scripts: Record<string, string> = {};
    const root = (project: Project): string => (project.root ? ` --root ${project.root}` : '');
    const test = pkg.scripts?.['test'];
    const mine = test === undefined || /^(ng test|vitest)\b/.test(test);
    if (all.length === 1) {
      if (mine) {
        // Watches in a terminal and runs once on CI, as `ng test` did.
        scripts['test'] = `vitest${root(all[0].project)}`;
        scripts['test:legacy'] ??= pkg.scripts?.['test:legacy'] ?? `ng run ${all[0].project.name}:${all[0].legacy}`;
      }
      next.push(mine ? 'npm test' : `npx vitest${root(all[0].project)}`);
    } else {
      for (const {project, legacy} of all) {
        scripts[`test:${project.name}`] = pkg.scripts?.[`test:${project.name}`] ?? `vitest${root(project)}`;
        scripts[`test:${project.name}:legacy`] = pkg.scripts?.[`test:${project.name}:legacy`] ?? `ng run ${project.name}:${legacy}`;
      }
      if (mine) {
        scripts['test'] = all.map(({project}) => `vitest run${root(project)}`).join(' && ');
      }
      next.push(...able.map(({project}) => `npm run test:${project.name}`));
    }
    pkg.scripts = {...pkg.scripts, ...scripts};
  }

  if (able.length > 0 && kind === 'nx') {
    const withSetup = (candidate: Candidate, shared: string): ConfigProject => {
      const setup = setups.get(candidate);
      const first: Ref = setup ? toRef(candidate.project, setup) : `workspace:${shared}`;
      return {key: key(candidate.project), name: candidate.project.name, settings: {...candidate.plan.settings, setupFiles: [first, ...candidate.plan.settings.setupFiles]}};
    };
    // An earlier run's command says which config it wrote.
    const earlier = old.map((c) => / --config (\S+)/.exec(String(resolveTarget(workspace, c.project, c.name)?.options?.['command']))?.[1]).find(Boolean);
    const configFile = earlier ?? (old.length === 0 && CONFIG_NAMES.some((name) => host.exists(name)) ? 'vitest.ngp.config.mts' : 'vitest.config.mts');
    const setupFile = configFile.replace(/config\.mts$/, 'setup.ts');
    const command = configFile === 'vitest.config.mts' ? 'vitest run' : `vitest run --config ${configFile}`;
    const legacyOf = able[0].legacy;

    const existing = host.read(configFile);
    const before = old.map((c) => withSetup(c, setupFile));
    const all = [...before, ...able.map((c) => withSetup(c, setupFile))];
    if (existing === undefined || (before.length > 0 && existing === renderConfig({kind, projects: before, legacy: legacyOf}))) {
      write(configFile, renderConfig({kind, projects: all, legacy: legacyOf}));
    } else {
      lines.push(`${configFile} has changed since the generator wrote it, so it stays as it is.`);
      const common = before.length > 0 ? commonSettings(before) : undefined;
      const additions = able.map((c) => withSetup(c, setupFile)).flatMap((p) => {
        const own = common ? ownSettings(p.settings, common) : {};
        return Object.keys(own).length > 0 ? [`  ${renderOwn(kind, p.key, own)},`] : [];
      });
      if (additions.length > 0) {
        lines.push('These projects set something the others it was written for don\'t. Add them to its PROJECTS table:', ...additions);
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
      const inherited = targetDefault(workspace, name, target)?.inputs ?? target.inputs;
      const definition = {
        cache: true,
        executor: 'nx:run-commands',
        options: {command, env: {TEST_PROJECT: '{projectRoot}'}},
        inputs: [
          ...new Set([
            ...(inherited ?? ['default', workspace.namedInputs['production'] ? '^production' : '^default']).filter((input): input is string => typeof input === 'string'),
            `{workspaceRoot}/${configFile}`,
            `{workspaceRoot}/${setupFile}`,
          ]),
          {externalDependencies: ['vitest', 'vite', '@push-based/vite-plugin-ngp', environment]},
        ],
      };

      // nx.json's default for the name is the generator's to take when every project with a
      // target of that name runs the generator's, and nothing else is written there.
      const byName = workspace.targetDefaults[name];
      const mineOrOld = new Set([...mine, ...old.filter((c) => c.name === name)].map((c) => c.project));
      const everyProject = workspace.projects.every((p) => !p.targets[name] || mineOrOld.has(p));
      const oldDefault = byName !== undefined && !isVitestCommand(byName) && (byName.executor === undefined || isUnitTest(byName));
      // An earlier run that converted some projects left the old default in place, with a copy for the renamed targets.
      const copied = oldDefault && JSON.stringify(workspace.targetDefaults[legacy]) === JSON.stringify(byName);
      const free = byName === undefined || isVitestCommand(byName) || (oldDefault && (workspace.targetDefaults[legacy] === undefined || copied));
      const shared = host.exists('nx.json') && everyProject && free;
      if (shared && !isVitestCommand(byName)) {
        edit('nx.json', (text) => {
          if (copied) {
            return setProperty(text, 'nx.json', ['targetDefaults'], name, definition);
          }
          const renamed = byName ? renameProperty(text, 'nx.json', ['targetDefaults'], name, legacy) : text;
          return insertProperty(renamed, 'nx.json', ['targetDefaults'], name, definition, legacy);
        });
        // What that earlier run wrote out in each project is the default now.
        for (const {project} of old.filter((c) => c.name === name)) {
          if (JSON.stringify(project.targets[name]) === JSON.stringify(definition)) {
            edit(project.file, (text) => setProperty(text, project.file, project.targetsPath, name, {}));
          }
        }
      } else if (!shared && oldDefault && workspace.targetDefaults[legacy] === undefined) {
        // The renamed targets keep the default they had under the old name.
        edit('nx.json', (text) => insertProperty(text, 'nx.json', ['targetDefaults'], legacy, byName));
      }
      for (const {project} of mine) {
        edit(project.file, (text) => insertProperty(renameProperty(text, project.file, project.targetsPath, name, legacy), project.file, project.targetsPath, name, shared ? {} : definition, legacy));
      }
    }
    next.push(`nx ${able[0].name} ${able[0].project.name}`);
  }

  for (const [file, text] of texts) {
    write(file, text);
  }

  // What the config needs installed.
  const added: string[] = [];
  if (able.length > 0) {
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
        pkg.devDependencies = {...pkg.devDependencies, [name]: version};
        added.push(`${name} ${version}`);
      }
    }
    // The plugin's setup file is written for Vitest 5. @angular/build runs on 4 and on 5.
    const vitest = pkg.devDependencies?.['vitest'] ?? pkg.dependencies?.['vitest'];
    const major = Number(/\d+/.exec(vitest ?? '')?.[0]);
    if (vitest && major < 5) {
      const where = pkg.devDependencies?.['vitest'] ? 'devDependencies' : 'dependencies';
      pkg[where] = {...pkg[where], vitest: versions.vitest};
      added.push(`vitest ${versions.vitest} (was ${vitest})`);
    }
    if (pkg.devDependencies) {
      pkg.devDependencies = Object.fromEntries(Object.entries(pkg.devDependencies).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
    }
    const indent = /\n([ \t]+)"/.exec(packageText)?.[1] ?? '  ';
    write('package.json', `${JSON.stringify(pkg, null, indent)}${packageText.endsWith('\n') ? '\n' : ''}`);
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
  if (notes.length > 0) {
    lines.push('To check:', ...group(notes));
  }
  if (written.length > 0) {
    const shown = written.length > 12 ? [...written.slice(0, 10), `${written.length - 10} more`] : written;
    lines.push(`Wrote ${shown.join(', ')}.`);
  }
  if (added.length > 0) {
    lines.push(`Added to package.json: ${added.join(', ')}.`);
  }
  if (next.length > 0) {
    lines.push(`Run them with: ${next.slice(0, 3).join(', ')}${tool === 'nx' ? '' : ' (`ng test` has no target left)'}.`);
  }
  if (able.length > 0) {
    lines.push('What to check after a conversion: https://push-based.github.io/vite-plugin-ngp/converting-a-workspace/');
  }
  return {lines, converted: able.length, skipped: skipped.length, install: added.length > 0};
}
