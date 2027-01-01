// Serves a page's stylesheets after a restart as the last dev server had them.
//
// A page paints once its stylesheets are there. They can take seconds to compile, and for some of
// that time Node's only thread does nothing else: Tailwind 3 reads the whole app for class names.
// The result is the same as long as no file it came from changed.
//
// Vite still compiles each of them, once the page is there or something is edited, and has the page
// take the new one if it differs. So what this can't see, such as another version of a PostCSS
// plugin, shows for a few seconds at most.

import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import {isCSSRequest, type Connect, type DevEnvironment, type Plugin, type ViteDevServer} from 'vite';
import type {OutputCache} from './output-cache.js';
import type {ServerActivity} from './type-check.js';

/** One stylesheet as the browser got it. A `<link>` asks for CSS and an `import` for a module. */
interface KeptStylesheet {
  /** As Vite's module graph has it: with `?direct` for a `<link>`. */
  url: string;
  content: string;
  isLink: boolean;
  /** What it was compiled from, and the folders where more could have appeared, with their times and sizes. */
  files: [file: string, stamp: string][];
}

export interface KeptPageStylesOptions {
  cache(): OutputCache | null;
  activity: ServerActivity;
  /** What else the stylesheets follow from. */
  identity(): string;
  /** Whether a module is a component's stylesheet. The plugin has other ways with those. */
  isOfComponent(url: string): boolean;
}

/** How long the page has to be quiet, and the most to wait for that. */
const QUIET_MS = 1000;
const MAX_WAIT_MS = 60_000;

const stampOf = async (file: string): Promise<string | null> => {
  const stat = await fs.stat(file).catch(() => null);
  return stat && (stat.isDirectory() ? `${stat.mtimeMs}` : `${stat.mtimeMs} ${stat.size}`);
};

export function keptPageStyles(options: KeptPageStylesOptions): Plugin {
  let key = '';
  let environment: DevEnvironment;
  /** When Vite started on each, by id. */
  const startedAt = new Map<string, number>();
  let kept: Promise<Map<string, KeptStylesheet>> = Promise.resolve(new Map());
  const served = new Set<string>();
  let release = () => {};
  let released = false;
  const isReleased = new Promise<void>((resolve) => {
    release = () => {
      released = true;
      resolve();
    };
  });

  async function read(): Promise<Map<string, KeptStylesheet>> {
    const sheets = (await options.cache()?.get<KeptStylesheet[]>(key)) ?? [];
    const stamps = new Map<string, Promise<string | null>>();
    const stamp = (file: string) => stamps.get(file) ?? stamps.set(file, stampOf(file)).get(file)!;
    const same = await Promise.all(sheets.map(async ({files}) => (await Promise.all(files.map(async ([file, before]) => (await stamp(file)) === before))).every(Boolean)));
    return new Map(sheets.filter((_, i) => same[i]).map((sheet) => [sheet.url, sheet]));
  }

  /** Has Vite compile what was served, and the page take what differs. Then keeps them all for the next start. */
  async function check(): Promise<void> {
    const before = await kept;
    for (const url of served) {
      const result = await environment.transformRequest(url).catch(() => null);
      const module = await environment.moduleGraph.getModuleByUrl(url);
      if (result && module && result.code !== before.get(url)!.content) {
        await environment.reloadModule(module);
      }
    }
    await options.activity.whenIdle(MAX_WAIT_MS);
    await save(before);
  }

  async function save(before: Map<string, KeptStylesheet>): Promise<void> {
    const root = environment.config.root;
    const sheets = new Map(before);
    for (const module of environment.moduleGraph.idToModuleMap.values()) {
      const result = module.transformResult;
      const began = startedAt.get(module.id!);
      if (!result || began === undefined || !isKeepable(module.url) || (result.map && 'version' in result.map && result.map.mappings)) {
        continue;
      }
      const files = new Set([module.file!, ...[...module.importedModules].flatMap(({file}) => file ?? [])].filter((file) => path.isAbsolute(file)));
      const folders = new Set<string>();
      for (const file of files) {
        for (let folder = path.dirname(file); !folders.has(folder) && !folder.includes('/node_modules') && folder.length >= root.length; folder = path.dirname(folder)) {
          folders.add(folder);
        }
      }
      const stamps = await Promise.all([...files, ...folders].map(async (file): Promise<[string, string | null]> => [file, await stampOf(file)]));
      // One that's younger may have changed since it was read.
      if (stamps.every(([, stamp]) => stamp !== null && parseFloat(stamp) < began)) {
        sheets.set(module.url, {url: module.url, content: result.code, isLink: /[?&]direct\b/.test(module.url), files: stamps as [string, string][]});
      } else {
        sheets.delete(module.url);
      }
    }
    await options.cache()?.put(key, [...sheets.values()]);
  }

  const isKeepable = (url: string) => isCSSRequest(url) && !/[?&](?:inline|url|raw|t=)/.test(url) && !options.isOfComponent(url);

  const middleware =
    (server: ViteDevServer): Connect.NextHandleFunction =>
    async (req, res, next) => {
      const {base} = server.config;
      if (released || req.method !== 'GET' || !req.url?.startsWith(base) || !isCSSRequest(req.url)) {
        return next();
      }
      const isLink = Boolean(req.headers.accept?.includes('text/css'));
      const plain = decodeURI(req.url.slice(base.length - 1)).replace(/\?import$/, '');
      const url = isLink ? `${plain}${plain.includes('?') ? '&' : '?'}direct` : plain;
      const sheet = (await kept).get(url);
      if (!sheet || released) {
        return next();
      }
      served.add(url);
      res.setHeader('Content-Type', isLink ? 'text/css' : 'text/javascript');
      res.setHeader('Cache-Control', 'no-cache');
      for (const [name, value] of Object.entries(server.config.server.headers ?? {})) {
        res.setHeader(name, value!);
      }
      res.end(sheet.content);
    };

  return {
    name: 'vite-plugin-ngp:kept-page-styles',
    apply: 'serve',
    enforce: 'pre',
    applyToEnvironment: ({name}) => name === 'client',
    configureServer(server) {
      const cache = options.cache();
      if (!cache) {
        return;
      }
      environment = server.environments.client;
      key = cache.key(['page-styles', options.identity()]);
      kept = read().catch(() => new Map());
      server.middlewares.use(middleware(server));
      void options.activity
        .whenIdle(MAX_WAIT_MS, QUIET_MS)
        .then(() => {
          release();
          return check();
        })
        .catch(() => {});
    },
    watchChange() {
      release();
    },
    load: {
      order: 'pre',
      filter: {id: /\.(?:css|scss|sass|less|styl|stylus|pcss|postcss|sss)(?:$|\?)/},
      async handler(id) {
        // Vite compiles what a module imports before the browser asks for it.
        if (!released && served.size + (await kept).size > 0 && !options.isOfComponent(id)) {
          const url = environment.moduleGraph.getModuleById(id)?.url;
          if (url && (await kept).has(url)) {
            await isReleased;
          }
        }
        startedAt.set(id, Date.now());
        return null;
      },
    },
  };
}
