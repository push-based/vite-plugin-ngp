import type {Plugin, ResolvedConfig} from 'vite';
import {CLIENT_ID, scopeStylesheet, stylesheetFile, stylesheetName, type StylesPluginContext} from './styles.js';

// Vite's bundled dev mode (`experimental.bundledDev`): Rolldown bundles the app in the dev server,
// and the page loads chunks from memory instead of a module at a time. This plugin turns on with
// Vite's setting. Three things differ from the dev server as it was:
//
// - Edits: Vite calls no plugin's `hotUpdate`, and Rolldown watches only what it has bundled. Its dev
//   engine has a `hotUpdate` of its own, off by default, which gets the ids of the modules an edit
//   reaches and may return others. This turns it on, and keeps it away from plugins written for
//   Vite's. Where an engine doesn't call it, an edited template reloads the page.
// - Component stylesheets: nothing serves `/card.ngp-1a2b3c4d.css`, because Vite serves no single
//   modules. So each component imports its stylesheets into the bundle, where Vite compiles and
//   watches them, and a middleware answers the <link>s with the result. An edit swaps the links.
// - Files that aren't in the bundle, such as a component of a route nobody has opened: Vite watches
//   the root no more, and the analyzer would keep what it read at the start. This watches it again.

/** What Rolldown's dev engine calls `hotUpdate` with. Vite's own call has a `server` too. */
export interface EngineUpdate {
  type: 'create' | 'update' | 'delete';
  file: string;
  /** The ids of the modules the edit reaches: the file's own, and those that watch it. */
  modules: string[];
}

export function isBundledDev(config: {command: string; experimental?: {bundledDev?: boolean}}): boolean {
  return config.command === 'serve' && config.experimental?.bundledDev === true;
}

/** Set on the import that has Vite compile a component stylesheet into the bundle. */
const LINKED_QUERY = 'ngp-link';
const LINKED = /\?ngp-link&inline$/;
/** A module that imports one of those, and swaps its <link>s after an edit instead of reloading the page. */
const SWAP_ID = '/@ng/linked-stylesheet/';
/** Not ending in the stylesheet's extension, or Vite would compile this as CSS. */
const RESOLVED_SWAP_ID = '\0ngp:linked-stylesheet:';
const SWAP_SUFFIX = '.js';
/** What Vite writes for a file a stylesheet refers to, until it knows the file's name. */
const ASSET = /__VITE_ASSET__([\w$]{22})(?:_[a-f\d]{24})?__/g;

/** The compiled component stylesheets of a bundle, by file. */
export type LinkedStylesheets = Map<string, string>;

/** Imports `files`, the stylesheets of a component, into the bundle. With `hmr`, an edit to one swaps its <link>s. */
export function importLinked(files: string[], hmr: boolean): string {
  return [...new Set(files)].map((file) => `\nimport ${JSON.stringify(hmr ? SWAP_ID + encodeURIComponent(file) : `${file}?${LINKED_QUERY}&inline`)};`).join('');
}

export function bundledDevPlugin(context: Pick<StylesPluginContext, 'linkStyles'>, linked: LinkedStylesheets): Plugin {
  let config: ResolvedConfig;
  /** Whether the app asked for the engine's `hotUpdate` itself, and its plugins expect the call. */
  let isOwnChoice = false;
  const isOn = () => context.linkStyles() && isBundledDev(config);

  return {
    name: 'vite-plugin-ngp:bundled-dev',
    apply: 'serve',

    config(userConfig) {
      if (!userConfig.experimental?.bundledDev) {
        return;
      }
      const devMode = [userConfig, userConfig.environments?.['client']].map((options) => options?.build?.rolldownOptions?.experimental?.devMode);
      isOwnChoice = devMode.some((mode) => typeof mode === 'object' && mode.hotUpdate !== undefined);
      return isOwnChoice ? undefined : {environments: {client: {build: {rolldownOptions: {experimental: {devMode: {hotUpdate: true}}}}}}};
    },

    configResolved(resolved) {
      config = resolved;
      if (!isOn()) {
        return;
      }
      for (const plugin of config.plugins) {
        // The compiler's takes both calls.
        if (plugin.hotUpdate && plugin.name !== 'vite-plugin-ngp' && (!isOwnChoice || plugin.name.startsWith('vite-plugin-ngp:'))) {
          keepFromEngine(plugin);
        }
      }
    },

    configureServer(server) {
      if (!isOn()) {
        return;
      }
      server.watcher.add(config.root);
      const scoped = new Map<string, {css: string; scoped: string}>();
      server.middlewares.use((req, res, next) => {
        const [url, query = ''] = (req.url ?? '').split('?', 2);
        const file = stylesheetFile(url!);
        const css = file === undefined ? undefined : linked.get(file);
        if (css === undefined) {
          return next();
        }
        const params = new URLSearchParams(query);
        const key = `${file}\0${params.get('ngcomp')}`;
        let answer = scoped.get(key);
        try {
          if (answer?.css !== css) {
            scoped.set(key, (answer = {css, scoped: scopeStylesheet(css, params) ?? css}));
          }
        } catch (error) {
          return next(error);
        }
        for (const [name, value] of Object.entries(config.server.headers ?? {})) {
          if (value !== undefined) {
            res.setHeader(name, value);
          }
        }
        res.setHeader('Content-Type', 'text/css');
        res.setHeader('Cache-Control', 'no-cache');
        res.end(answer!.scoped);
      });
    },

    resolveId: {
      order: 'pre',
      filter: {id: new RegExp(`^${SWAP_ID}`)},
      handler: (id) => RESOLVED_SWAP_ID + id.slice(SWAP_ID.length) + SWAP_SUFFIX,
    },

    load: {
      filter: {id: new RegExp(`^${RESOLVED_SWAP_ID}`)},
      handler(id) {
        const file = decodeURIComponent(id.slice(RESOLVED_SWAP_ID.length, -SWAP_SUFFIX.length));
        // The stylesheet's module has the CSS as its text, so an edit that changes nothing in the CSS
        // is no update.
        return [
          `import ${JSON.stringify(`${file}?${LINKED_QUERY}&inline`)};`,
          `import {reloadLinks} from ${JSON.stringify(CLIENT_ID)};`,
          `if (import.meta.hot) import.meta.hot.accept(() => reloadLinks([${JSON.stringify(stylesheetName(file))}], Date.now()));`,
          // Something for Rolldown to keep: a module with imports alone has nothing to run again.
          `export default ${JSON.stringify(file)};`,
        ].join('\n');
      },
    },

    // After `vite:css`, which has compiled the stylesheet, and before `vite:css-post` makes it a module.
    transform: {
      filter: {id: LINKED},
      handler(code, id) {
        linked.set(
          id.replace(/\?.*$/, ''),
          code.replace(ASSET, (_, reference: string) => (config.server.origin ?? '') + config.base + encodeURI(this.getFileName(reference))),
        );
        return null;
      },
    },

    // `vite:css-post` makes a string of an `?inline` stylesheet without a source map, and Rolldown warns
    // of it. The browser never gets a map of that string.
    onLog(_level, {code, id}) {
      return code === 'SOURCEMAP_BROKEN' && id !== undefined && LINKED.test(id) ? false : undefined;
    },
  };
}

/** Has `plugin` miss the calls of Rolldown's engine, as it does when the engine's hook is off. */
function keepFromEngine(plugin: Plugin): void {
  const hook = plugin.hotUpdate!;
  const handler = typeof hook === 'function' ? hook : hook.handler;
  const guarded: typeof handler = function (options) {
    return 'server' in options ? handler.call(this, options) : undefined;
  };
  plugin.hotUpdate = typeof hook === 'function' ? guarded : {...hook, handler: guarded};
}
