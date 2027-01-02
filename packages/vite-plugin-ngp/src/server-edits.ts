// What the dev server's module runner runs again after an edit, with the `ssr` option.
//
// Vite throws away every module the runner has, Angular and the app's own server included, and runs
// them all again for the next page. Only the edited file and what imports it can have changed, and
// the runner can tell: it asks the server about each import of a module it runs, and runs that one
// again too if the server has dropped its code since. So an edit drops the code of those modules and
// Vite hears that there's nothing left to do.

import * as path from 'node:path';
import {isRunnableDevEnvironment, type DevEnvironment, type EnvironmentModuleNode, type Plugin, type RunnableDevEnvironment} from 'vite';
import {normalizeModuleId, type FetchFunctionOptions} from 'vite/module-runner';

const MAX_TRIES = 5;

/** Environments where a page's modules didn't all run. Why may have nothing to do with a file. */
const failed = new WeakSet<DevEnvironment>();

/** `runner.import` for a page. */
export async function importForPage<T>(environment: DevEnvironment, id: string): Promise<T> {
  if (!isRunnableDevEnvironment(environment)) {
    throw new Error('the ssr environment has no module runner');
  }
  try {
    return await environment.runner.import<T>(id);
  } catch (error) {
    failed.add(environment);
    throw error;
  }
}

/**
 * Has the runner fetch a module again when it was invalidated since. The runner asks whether what it
 * has is still good, and Vite says yes if it has code for the module. That's wrong once modules are
 * transformed before the runner asks for them, as the code can be newer than the runner's.
 */
export function fetchInvalidated(environment: DevEnvironment): void {
  /** When each module the runner has was last invalidated before the runner got it. */
  const fetched = new WeakMap<EnvironmentModuleNode, number>();
  const invalidated = (mod: EnvironmentModuleNode) => Math.max(mod.lastInvalidationTimestamp, mod.lastHMRTimestamp);
  const fetchModule = environment.fetchModule.bind(environment);
  environment.fetchModule = async (url: string, importer?: string, options: FetchFunctionOptions = {}) => {
    // A package that stays with Node.
    if (importer && !/^[./]/.test(url)) {
      return fetchModule(url, importer, options);
    }
    let mod = await environment.moduleGraph.getModuleByUrl(unwrapId(url));
    for (let tries = 1; ; tries++) {
      const before = mod ? invalidated(mod) : 0;
      const cached = !!options.cached && !!mod && fetched.get(mod) === before;
      const result = await fetchModule(url, importer, {...options, cached});
      mod ??= 'id' in result ? environment.moduleGraph.getModuleById(result.id) : undefined;
      if (!mod || !('code' in result)) {
        return result;
      }
      // Otherwise an edit came while the module was transformed, and this can be the code from before.
      const isCurrent = invalidated(mod) === before;
      if (isCurrent) {
        fetched.set(mod, before);
      }
      // A plugin may invalidate a module each time it transforms it.
      if (isCurrent || tries === MAX_TRIES) {
        return {...result, invalidate: result.invalidate || !cached};
      }
    }
  };
}

/** As Vite writes the id of a virtual module into an import. */
function unwrapId(url: string): string {
  return url.startsWith('/@id/') ? url.slice('/@id/'.length).replace('__x00__', '\0') : url;
}

/** Keeps the modules an edit can't have changed. Goes last, after every plugin that adds modules. */
export function serverEditsPlugin(): Plugin {
  return {
    name: 'vite-plugin-ngp:server-edits',
    apply: 'serve',
    applyToEnvironment: (environment) => environment.name === 'ssr',
    hotUpdate: {
      order: 'post',
      handler({modules, file, timestamp, server}) {
        const {environment} = this;
        if (modules.length === 0 || !isRunnableDevEnvironment(environment) || failed.delete(environment) || handlesEdits(environment.runner, modules)) {
          return;
        }
        invalidate(environment, modules, timestamp, true);
        // Vite reports the page's reload for a file the browser has too.
        if (!server.environments.client.moduleGraph.getModulesByFile(file)?.size) {
          environment.logger.info(`server update ${path.posix.relative(environment.config.root, file)}`, {timestamp: true});
        }
        return [];
      },
    },
  };
}

/**
 * Drops the code of `modules` and of what imports them, also from a path that the importer made while
 * the runner ran it. The runner then runs those again for the next page.
 */
export function invalidate(environment: DevEnvironment, modules: EnvironmentModuleNode[], timestamp = Date.now(), isHmr = false): void {
  const seen = new Set<EnvironmentModuleNode>();
  for (const mod of modules) {
    environment.moduleGraph.invalidateModule(mod, seen, timestamp, isHmr);
  }
  if (!isRunnableDevEnvironment(environment)) {
    return;
  }
  // `seen` grows as the loop goes.
  for (const mod of seen) {
    for (const importer of importersThatRan(environment, mod)) {
      environment.moduleGraph.invalidateModule(importer, seen, timestamp, isHmr);
    }
  }
}

/** With those that import it from a path they make while they run, which Vite's graph doesn't have. */
function importersThatRan({moduleGraph, runner}: RunnableDevEnvironment, {id}: EnvironmentModuleNode): EnvironmentModuleNode[] {
  const importers = id ? runner.evaluatedModules.getModuleById(normalizeModuleId(id))?.importers : undefined;
  return [...(importers ?? [])].flatMap((importer) => moduleGraph.getModuleById(importer) ?? []);
}

/** Whether the app's own code takes part in this edit, through `import.meta.hot`. Then it's Vite's to handle. */
function handlesEdits(runner: {hmrClient?: {customListenersMap: Map<string, unknown>}}, modules: EnvironmentModuleNode[]): boolean {
  if (runner.hmrClient?.customListenersMap.has('vite:beforeFullReload')) {
    return true;
  }
  const seen = new Set(modules);
  for (const mod of seen) {
    if (mod.isSelfAccepting || mod.acceptedHmrExports || mod.acceptedHmrDeps.size > 0) {
      return true;
    }
    for (const importer of mod.importers) {
      seen.add(importer);
    }
  }
  return false;
}
