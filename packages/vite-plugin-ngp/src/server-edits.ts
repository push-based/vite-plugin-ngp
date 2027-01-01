// What the dev server's module runner gets of the app, with the `ssr` option.

import type {DevEnvironment, EnvironmentModuleNode} from 'vite';
import type {FetchFunctionOptions} from 'vite/module-runner';

const MAX_TRIES = 5;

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
