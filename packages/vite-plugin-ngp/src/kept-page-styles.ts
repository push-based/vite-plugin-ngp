// Serves a page's stylesheets after a restart as the last dev server had them.
//
// A page paints once its stylesheets are there. They can take seconds to compile, and for some of
// that time Node's only thread does nothing else: Tailwind 3 reads the whole app for class names.
// The result is the same as long as no file it came from changed.
//
// Vite still compiles each of them, once the page is there or something is edited, and has the page
// take the new one if it differs. So what this can't see, such as another version of a PostCSS
// plugin, shows for a few seconds at most. Without Vite's HMR the page couldn't take it, so nothing is
// served then.

import * as fs from 'node:fs/promises';
import type {ServerResponse} from 'node:http';
import * as path from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {isCSSRequest, searchForWorkspaceRoot, type Connect, type DevEnvironment, type EnvironmentModuleNode, type Plugin, type ViteDevServer} from 'vite';
import {isBundledDev} from './bundled-dev.js';
import type {OutputCache} from './output-cache.js';
import {setupOf} from './setup.js';
import type {ServerActivity} from './type-check.js';

/** One stylesheet as the browser got it. A `<link>` asks for CSS and an `import` for a module. */
interface KeptStylesheet {
  id: string;
  /** As Vite's module graph has it: with `?direct` for a `<link>`. */
  url: string;
  content: string;
  /** What it was compiled from, and the folders where more could have appeared. */
  files: [file: string, stamp: string][];
}

export interface KeptPageStylesOptions {
  cache(): OutputCache | null;
  activity: ServerActivity;
}

/** How long the page has to be quiet before Vite compiles what was served. */
const QUIET_MS = 1000;
/** A page that holds a request open would keep it waiting forever. */
const MAX_WAIT_MS = 60_000;
/** How often one that's held back looks for a request that waits for it. */
const LOOK_MS = 50;
/** A file system's clock may be a few milliseconds behind Node's. */
const CLOCK_SLACK_MS = 100;

/** A component's stylesheet, by its flat name or by its query (styles.ts). The engine's cache has those. */
/** A URL that Vite answers with CSS, whatever is asked for it. */
const DIRECT = /[?&]direct\b/;
const OF_COMPONENT = /\.ngp-[0-9a-f]+\.|[?&]ngcomp\b/;
const OTHER_QUERY = /[?&](?:inline|url|raw|t)\b/;
const isPageStylesheet = (url: string) => isCSSRequest(url) && !OTHER_QUERY.test(url) && !OF_COMPONENT.test(url);
const withoutQuery = (url: string) => url.replace(/\?.*$/, '');

/** When a file or a folder last changed, and what tells it from another version. Null without one. */
async function statOf(file: string): Promise<{changed: number; stamp: string} | null> {
  const stat = await fs.stat(file).catch(() => null);
  return stat && {changed: stat.ctimeMs, stamp: stat.isDirectory() ? `${stat.mtimeMs}` : `${stat.mtimeMs} ${stat.size}`};
}

export function keptPageStyles(options: KeptPageStylesOptions): Plugin {
  let key = '';
  let environment: DevEnvironment;
  let isOn = false;
  let closed = false;
  /** What's as it was when the last server stored it, by URL. */
  let kept: Promise<Map<string, KeptStylesheet>> = Promise.resolve(new Map());
  const served = new Set<string>();
  /** When Vite started on each, by id. */
  const startedAt = new Map<string, number>();
  let checked: Promise<void> = Promise.resolve();
  let saving = false;

  let released = false;
  let release = () => {};
  const isReleased = new Promise<void>((resolve) => {
    release = () => {
      if (isOn && !released) {
        released = true;
        resolve();
        checked = check().catch(() => {});
      }
    };
  });

  /** The requests that someone else is answering, and how often one came or went. */
  const open = new Set<Connect.IncomingMessage>();
  let moves = 0;

  function follow(req: Connect.IncomingMessage, res: ServerResponse): void {
    open.add(req);
    moves++;
    res.once('close', () => {
      open.delete(req);
      moves++;
    });
  }

  /** The path Vite knows a request by, as it is now: another plugin's middleware may have changed it. */
  function pathOf({url = ''}: Connect.IncomingMessage): string {
    const {base} = environment.config;
    const plain = withoutQuery(url);
    try {
      return decodeURI(plain.startsWith(base) ? plain.slice(base.length - 1) : plain);
    } catch {
      return '';
    }
  }

  /**
   * Resolves once Vite may compile a stylesheet: when the page is there, or waits for it by another
   * URL. That request keeps the server from ever being quiet, and has come to have the stylesheet's
   * own. Or Vite was asked by another plugin: then no request comes or goes either, and some are open.
   */
  async function heldBack({url}: KeptStylesheet): Promise<void> {
    const name = withoutQuery(url);
    for (let before = moves, stillMs = 0; !released; ) {
      if ([...open].some((req) => pathOf(req) === name)) {
        return;
      }
      if (stillMs >= QUIET_MS) {
        return release();
      }
      await Promise.race([isReleased, sleep(LOOK_MS, undefined, {ref: false})]);
      stillMs = open.size > 0 && moves === before ? stillMs + LOOK_MS : 0;
      before = moves;
    }
  }

  async function read(): Promise<Map<string, KeptStylesheet>> {
    const sheets = (await options.cache()?.get<KeptStylesheet[]>(key)) ?? [];
    const stamps = new Map<string, Promise<string | undefined>>();
    const isSame = async ([file, before]: [string, string]) => {
      let stamp = stamps.get(file);
      if (!stamp) {
        stamp = statOf(file).then((stat) => stat?.stamp);
        stamps.set(file, stamp);
      }
      return (await stamp) === before;
    };
    const same = await Promise.all(sheets.map(async ({files}) => !(await Promise.all(files.map(isSame))).includes(false)));
    return new Map(sheets.filter((_, i) => same[i]).map((sheet) => [sheet.url, sheet]));
  }

  /** Has Vite compile what was served, and the page take what differs. */
  async function check(): Promise<void> {
    const before = await kept;
    let hasFailed = false;
    for (const url of served) {
      if (closed) {
        return;
      }
      const result = await environment.transformRequest(url).catch(() => undefined);
      if (result === undefined) {
        hasFailed = true;
        before.delete(url);
      }
      const module = await environment.moduleGraph.getModuleByUrl(url);
      // With a timestamp, Vite has told the page already.
      if (result && module && !module.lastHMRTimestamp && result.code !== before.get(url)!.content) {
        await environment.reloadModule(module);
      }
    }
    if (hasFailed && !closed) {
      // The page asks for it again, and shows the error as it would have without this.
      environment.hot.send({type: 'full-reload'});
    }
  }

  /** Stores them once the page is quiet, each time Vite has compiled one. */
  async function saveWhenQuiet(): Promise<void> {
    if (saving) {
      return;
    }
    saving = true;
    await options.activity.whenIdle(MAX_WAIT_MS);
    await checked;
    saving = false;
    if (!closed) {
      await save();
    }
  }

  async function save(): Promise<void> {
    const sheets = new Map(await kept);
    const configs = await postcssConfigs(environment.config.root);
    for (const module of environment.moduleGraph.idToModuleMap.values()) {
      const began = startedAt.get(module.id!);
      const result = module.transformResult;
      // One with a source map is sent with the map in it.
      if (began === undefined || !result || (result.map && result.map.mappings)) {
        continue;
      }
      sheets.delete(module.url);
      const stats = await Promise.all([...sourcesOf(module), ...configs].map(async (file) => ({file, stat: await statOf(file)})));
      // What changed since Vite started on it may not be in it.
      if (stats.every(({stat}) => stat && stat.changed < began - CLOCK_SLACK_MS)) {
        sheets.set(module.url, {id: module.id!, url: module.url, content: result.code, files: stats.map(({file, stat}) => [file, stat!.stamp])});
      }
    }
    await options.cache()?.put(key, [...sheets.values()]);
  }

  /** The files a stylesheet was compiled from, and their folders: Tailwind also reads a new file. */
  function sourcesOf(module: EnvironmentModuleNode): Set<string> {
    const {root} = environment.config;
    const sources = new Set<string>();
    for (const {file} of [module, ...module.importedModules]) {
      if (!file || !path.isAbsolute(file)) {
        continue;
      }
      sources.add(file);
      for (let folder = path.posix.dirname(file); !sources.has(folder) && folder.startsWith(root) && !folder.includes('/node_modules'); folder = path.posix.dirname(folder)) {
        sources.add(folder);
      }
    }
    return sources;
  }

  const middleware =
    ({config}: ViteDevServer): Connect.NextHandleFunction =>
    (req, res, next) => {
      const url = req.url ?? '';
      if (released) {
        return next();
      }
      if ((req.method !== 'GET' && req.method !== 'HEAD') || !url.startsWith(config.base) || !isCSSRequest(url) || OF_COMPONENT.test(url)) {
        follow(req, res);
        return next();
      }
      void kept.then((sheets) => {
        // What Vite does with a request: the browser says what a <link> is.
        const plain = decodeURI(url.slice(config.base.length - 1)).replace(/\?import$/, '');
        const isLink = !DIRECT.test(plain) && Boolean(req.headers.accept?.includes('text/css'));
        const asked = isLink ? `${plain}${plain.includes('?') ? '&' : '?'}direct` : plain;
        const sheet = sheets.get(asked);
        if (!sheet || released) {
          follow(req, res);
          return next();
        }
        served.add(sheet.url);
        res.setHeader('Content-Type', DIRECT.test(asked) ? 'text/css' : 'text/javascript');
        res.setHeader('Cache-Control', 'no-cache');
        for (const [name, value] of Object.entries(config.server.headers ?? {})) {
          res.setHeader(name, value!);
        }
        res.end(sheet.content);
      }).catch(next);
    };

  /** A first start on new dependencies bundles them once Vite has loaded every module the page imports. */
  const isWaitedFor = () => {
    const optimizer = environment.depsOptimizer;
    return optimizer !== undefined && Object.keys(optimizer.metadata.optimized).length === 0;
  };

  return {
    name: 'vite-plugin-ngp:kept-page-styles',
    apply: 'serve',
    enforce: 'pre',
    applyToEnvironment: ({name}) => name === 'client',
    configureServer(server) {
      const cache = options.cache();
      if (!cache || server.config.server.hmr === false || server.config.server.ws === false || isBundledDev(server.config)) {
        return;
      }
      isOn = true;
      environment = server.environments.client;
      key = cache.key(['page-styles', setupOf(server.config, false)]);
      kept = read().catch(() => new Map());
      server.httpServer?.once('close', () => {
        closed = true;
        release();
      });
      server.middlewares.use(middleware(server));
      void options.activity.whenIdle(MAX_WAIT_MS, QUIET_MS).then(release);
    },
    watchChange() {
      release();
    },
    load: {
      order: 'pre',
      async handler(id) {
        if (!isOn || !isPageStylesheet(id)) {
          return null;
        }
        // Vite compiles what a module imports before the browser asks for it.
        const sheet = released || isWaitedFor() ? undefined : [...(await kept).values()].find((other) => other.id === id);
        if (sheet) {
          await heldBack(sheet);
        }
        startedAt.set(id, Date.now());
        void saveWhenQuiet().catch(() => {});
        return null;
      },
    },
  };
}

/** Where PostCSS's settings can be. Vite reads them, and doesn't say from where. */
async function postcssConfigs(root: string): Promise<string[]> {
  const top = searchForWorkspaceRoot(root);
  const configs: string[] = [];
  for (let folder = root; ; folder = path.posix.dirname(folder)) {
    const names = await fs.readdir(folder).catch(() => []);
    configs.push(...names.filter((name) => /^(?:\.postcssrc|postcss\.config\.)/.test(name)).map((name) => path.posix.join(folder, name)));
    if (folder === top || folder === path.posix.dirname(folder)) {
      return configs;
    }
  }
}
