// Angular's own server rendering, `@angular/ssr`, on top of the plugin's `ssr` option: the
// `AngularNodeAppEngine` a CLI app's `server.ts` uses, server routes with render modes, status
// codes and redirects, and prerendering in `vite build`.
//
// `@angular/ssr` reads two manifests the Angular CLI writes next to the server bundle: the app
// manifest (how to bootstrap, the HTML it renders into, the route tree, the prerendered pages) and
// the engine manifest (which server bundle answers which URL). The plugin writes the same two.
import {createHash} from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {Worker} from 'node:worker_threads';
import {isRunnableDevEnvironment, type Connect, type InlineConfig, type Plugin, type ResolvedConfig, type ViteDevServer} from 'vite';
import {appPackageJson} from './angular-libraries.js';
import {addEventDispatchContract} from './event-dispatch.js';
import type {OutputCache} from './output-cache.js';
import {polyfillImports} from './polyfills.js';
import {ServerRoutes, type RoutedServer, type SerializedRoute} from './server-routes.js';
import {importForPage} from './server-edits.js';
import {setupOf} from './setup.js';
import {seeTroubleshooting} from './troubleshooting.js';
import type {ServerActivity} from './type-check.js';

/** The app's server entry and Node server, as absolute paths in Vite's form (`vitePath`). */
export interface AngularSsrFiles {
  /** `src/main.server.ts`: default-exports the bootstrap function, as in a CLI app. */
  mainServer: string;
  /** `src/server.ts`: the Node server, built into `server.js`. Null when the app has none. */
  server: string | null;
}

/** The generated entries. `vite build` writes them as `main.server.js` and `server.js`. */
export const MAIN_SERVER_ID = 'virtual:ngp-ssr/main-server';
export const SERVER_ID = 'virtual:ngp-ssr/server';
/** Imported first by each entry, so the manifest is set before any app code reads it. */
const APP_MANIFEST_ID = 'virtual:ngp-ssr/app-manifest';
const ENGINE_MANIFEST_ID = 'virtual:ngp-ssr/engine-manifest';
const VIRTUAL = /^virtual:ngp-ssr\//;

/**
 * Starts the dev manifest's `index.server.html`, so the hook that transforms both documents can
 * tell the one Angular renders into from the one a `Client` route gets as it is. The hook takes
 * it off again. A comment, so a document that kept it would still be the same page.
 */
const SERVER_TEMPLATE_MARK = '<!--ngp:server-template-->';

/** The CLI's file names. Written after the bundle, since they hold the prerendered pages. */
const APP_MANIFEST_FILE = 'angular-app-manifest.mjs';
const ENGINE_MANIFEST_FILE = 'angular-app-engine-manifest.mjs';
const ASSETS_DIR = 'assets-chunks';

/** What the prerender worker reports. */
interface PrerenderResult {
  routes: SerializedRoute[];
  pages: {route: string; html: string}[];
  errors: string[];
}

/** The slice of `@angular/ssr` that the dev middleware calls, through `MAIN_SERVER_ID`. */
interface MainServerExports extends RoutedServer {
  ɵgetOrCreateAngularServerApp(options: {allowStaticRouteRender: boolean}): AngularServerApp;
  createWebRequestFromNodeRequest(req: Connect.IncomingMessage): Request;
  writeResponseToNodeResponse(response: Response, res: unknown): Promise<void>;
}

interface AngularServerApp {
  hooks: Hooks;
  handle(request: Request): Promise<Response | null>;
}

interface Hooks {
  on(name: 'html:transform:pre', handler: (context: {html: string; url: URL}) => Promise<string>): void;
}

/** The slice of `SERVER_ID`'s exports the dev middleware uses. */
interface ServerExports {
  reqHandler?: unknown;
  AngularAppEngine: {ɵallowStaticRouteRender: boolean; ɵdisableAllowedHostsCheck: boolean; ɵhooks: Hooks};
}

/** Whether the app depends on `@angular/ssr`, which switches the `ssr` option to Angular's engine. */
export function usesAngularSsr(root: string): boolean {
  const manifest = appPackageJson(root);
  if (!manifest) {
    return false;
  }
  try {
    const pkg = JSON.parse(fs.readFileSync(manifest, 'utf8')) as Record<string, Record<string, string> | undefined>;
    return '@angular/ssr' in {...pkg['dependencies'], ...pkg['devDependencies']};
  } catch {
    return false;
  }
}

/** `base` as Angular's `baseHref`: always absolute, with a trailing slash. */
function baseHrefOf(base: string): string {
  return base.startsWith('/') ? (base.endsWith('/') ? base : `${base}/`) : '/';
}

/** The engine's `basePath`: the base href without its trailing slash, except for `/`. */
function basePathOf(baseHref: string): string {
  return baseHref.length > 1 ? baseHref.slice(0, -1) : baseHref;
}

const posix = (file: string) => file.split(path.sep).join('/');

/**
 * The generated entries and manifests. In the dev server the manifests are modules that read
 * index.html from the project. In `vite build` the entries import the manifest files, which are
 * left out of the bundle and written once the prerendered pages are known.
 */
export function angularSsrPlugin(getFiles: () => AngularSsrFiles | null, allowedHosts: string[], polyfills: () => string[]): Plugin[] {
  let config: ResolvedConfig;
  const manifestFiles = new Set([`./${APP_MANIFEST_FILE}`, `./${ENGINE_MANIFEST_FILE}`]);
  const entries: Plugin = {
    name: 'vite-plugin-ngp:angular-ssr',
    enforce: 'pre',
    configResolved(resolved) {
      config = resolved;
    },
    resolveId: {
      filter: {id: [VIRTUAL, /^\.\/angular-app(?:-engine)?-manifest\.mjs$/]},
      handler(id, importer) {
        if (!getFiles()) {
          return null;
        }
        if (VIRTUAL.test(id)) {
          return `\0${id}`;
        }
        // The manifest files, imported only by the generated modules, in builds.
        return importer?.startsWith('\0virtual:ngp-ssr/') && manifestFiles.has(id) ? {id, external: true} : null;
      },
    },
    load: {
      filter: {id: /^\0virtual:ngp-ssr\//},
      handler(id) {
        const files = getFiles();
        if (!files) {
          return null;
        }
        const build = config.command === 'build';
        const imports = (specifiers: string[]) => specifiers.map((s) => `import ${JSON.stringify(s)};`);
        // The server's polyfills come first, as in the CLI's server bundle: zone.js has to patch
        // Promise before @angular/core loads.
        const server = polyfillImports(polyfills(), config.root, 'server');
        const mainServer = JSON.stringify(posix(files.mainServer));
        switch (id.slice(1)) {
          case MAIN_SERVER_ID:
            return [
              ...imports([...server, APP_MANIFEST_ID]),
              `export { ɵdestroyAngularServerApp, ɵextractRoutesAndCreateRouteTree, ɵgetOrCreateAngularServerApp } from '@angular/ssr';`,
              // What the dev middleware needs: Node's side, loaded with the same Angular, and the
              // manifest, for its routes.
              ...(build
                ? []
                : [
                    `export { createWebRequestFromNodeRequest, writeResponseToNodeResponse } from '@angular/ssr/node';`,
                    `export { manifest as ngpManifest } from ${JSON.stringify(APP_MANIFEST_ID)};`,
                  ]),
              `export { default } from ${mainServer};`,
              `export * from ${mainServer};`,
            ].join('\n');
          case SERVER_ID: {
            const serverFile = JSON.stringify(posix(files.server!));
            return [
              ...imports([...server, ENGINE_MANIFEST_ID]),
              `import * as server from ${serverFile};`,
              `export * from ${serverFile};`,
              // A default export only when server.ts has one, without a bundler warning when it doesn't.
              `const name = 'default';`,
              `export default server[name];`,
              `export { AngularAppEngine } from '@angular/ssr';`,
            ].join('\n');
          }
          case APP_MANIFEST_ID: {
            const set = `import { ɵsetAngularAppManifest } from '@angular/ssr';`;
            if (build) {
              return `${set}\nimport manifest from './${APP_MANIFEST_FILE}';\nɵsetAngularAppManifest(manifest);`;
            }
            const index = JSON.stringify(posix(path.join(config.root, 'index.html')));
            return [
              set,
              `import { readFile } from 'node:fs/promises';`,
              // Angular reads the routes from the page's <base> before Vite transforms the page, and Vite's
              // names for its variables, such as %BASE_URL%, aren't ones it can read.
              `const env = ${JSON.stringify(config.env)};`,
              `const index = { hash: '', size: 0, text: async () => (await readFile(${index}, 'utf8')).replace(/%(\\S+?)%/g, (text, name) => String(env[name] ?? text)) };`,
              `const server = { ...index, text: async () => ${JSON.stringify(SERVER_TEMPLATE_MARK)} + (await index.text()) };`,
              `export const manifest = {`,
              `  baseHref: ${JSON.stringify(baseHrefOf(config.base))},`,
              `  bootstrap: () => import(${mainServer}).then((m) => m.default),`,
              `  assets: { 'index.server.html': server, 'index.csr.html': index },`,
              `};`,
              `ɵsetAngularAppManifest(manifest);`,
            ].join('\n');
          }
          case ENGINE_MANIFEST_ID: {
            const set = `import { ɵsetAngularAppEngineManifest } from '@angular/ssr';`;
            if (build) {
              return `${set}\nimport manifest from './${ENGINE_MANIFEST_FILE}';\nɵsetAngularAppEngineManifest(manifest);`;
            }
            return `${set}\nɵsetAngularAppEngineManifest(${engineManifest(basePathOf(baseHrefOf(config.base)), allowedHosts, `() => import(${JSON.stringify(MAIN_SERVER_ID)})`)});`;
          }
        }
        return null;
      },
    },
  };

  // Before the dev server's first page, Angular goes through all of the app's routes and waits for
  // the file behind each `loadChildren`, one after another. So each is transformed once the routes
  // that name it are, as Vite does with a static import. One that's missed is only as late as before.
  const routesAhead: Plugin = {
    name: 'vite-plugin-ngp:angular-ssr-routes',
    enforce: 'pre',
    apply: 'serve',
    applyToEnvironment: (environment) => environment.name === 'ssr' && getFiles() !== null,
    transform: {
      filter: {id: {include: /\.[cm]?ts$/, exclude: /[\\/]node_modules[\\/]/}, code: /\bloadChildren\b/},
      handler(code, id) {
        const {environment} = this;
        if (environment.mode !== 'dev' || !environment.config.dev.preTransformRequests) {
          return;
        }
        for (const [, , specifier] of code.matchAll(LAZY_ROUTES)) {
          void this.resolve(specifier!, id).then(
            (resolved) => {
              if (resolved && !resolved.external) {
                void environment.warmupRequest(devUrl(resolved.id, config.root));
              }
            },
            // Angular's own import reports it.
            () => {},
          );
        }
      },
    },
  };

  // The next two are plugins of their own because Rolldown copies every chunk into JavaScript for
  // each plugin with an output hook, whether or not the hook looks at it.
  const zoneFirst: Plugin = {
    name: 'vite-plugin-ngp:angular-ssr-zone',
    enforce: 'pre',
    apply: 'build',
    applyToEnvironment: (environment) =>
      environment.name === 'ssr' && getFiles() !== null && polyfillImports(polyfills(), config.root, 'server').includes('zone.js/node'),

    // Rolldown puts the chunk the two entries share, Angular included, ahead of the polyfills
    // each entry imports first. zone.js has to patch Promise before anything else loads, so it
    // goes first in each entry chunk, as the CLI's server bundle has it in a banner.
    renderChunk(code, chunk) {
      return chunk.isEntry ? {code: `import 'zone.js/node';\n${code}`, map: null} : null;
    },
  };

  const output: Plugin = {
    name: 'vite-plugin-ngp:angular-ssr-output',
    enforce: 'pre',
    apply: 'build',
    applyToEnvironment: ({name, config: {build}}) => (name === 'ssr' || (name === 'client' && Boolean(build.watch))) && getFiles() !== null,

    async buildStart() {
      if (this.environment.config.build.watch) {
        const bundles = watchedBundles(config);
        bundles.isBuilding.set(this.environment.name, true);
        // It reads one bundle and writes into both.
        await bundles.writing;
      }
    },

    // After the server bundle is written: write the manifests, then prerender in a worker, which
    // loads the bundle with a fresh copy of Angular and its own globals, and write the manifest
    // again with the pages and the route tree.
    async writeBundle(output) {
      if (!output.dir) {
        return;
      }
      const {name} = this.environment;
      const clientConfig = this.environment.getTopLevelConfig().environments['client'];
      const clientDir = path.resolve(config.root, clientConfig?.build.outDir ?? config.build.outDir);
      const indexFile = path.join(clientDir, 'index.html');
      const bundles = this.environment.config.build.watch ? watchedBundles(config) : null;
      if (bundles) {
        if (name === 'ssr') {
          bundles.serverDir = output.dir;
        } else {
          bundles.shell = await fs.promises.readFile(indexFile, 'utf8').catch(() => null);
        }
        bundles.isBuilding.set(name, false);
        const {isBuilding, serverDir, shell} = bundles;
        // A server bundle that's watched by itself has the browser's from an earlier build.
        if (isBuilding.has('client')) {
          // The other one does it once it's written, or repaired.
          if (![...isBuilding.values()].includes(true) && serverDir !== null && shell !== null) {
            const writing = write.call(this, serverDir, clientDir, shell, bundles.pages);
            bundles.writing = writing.catch(() => {});
            await writing;
          }
          return;
        }
      }
      if (!fs.existsSync(indexFile)) {
        this.error(`[vite-plugin-ngp] ${indexFile} is missing: the browser build has to run before the server build` + seeTroubleshooting('browser-build-first'));
      }
      const index = await fs.promises.readFile(indexFile, 'utf8');
      // The last build of this bundle put its page of `/` there.
      const shell = bundles && bundles.shell !== null && bundles.pages.get('index.html') === index ? bundles.shell : index;
      if (bundles) {
        bundles.shell = shell;
      }
      await write.call(this, output.dir, clientDir, shell, bundles?.pages);
    },

    // A script can start another build with the same configuration after this one.
    closeWatcher() {
      const bundles = watchedBundles(config);
      bundles.isBuilding.delete(this.environment.name);
      if (this.environment.name === 'ssr') {
        // The browser's goes on by itself, and this one is of the app as it was.
        bundles.serverDir = null;
      }
      if (bundles.isBuilding.size === 0) {
        watched.delete(config.inlineConfig);
      }
    },
  };

  return [entries, routesAhead, zoneFirst, output];

  /**
   * `shell` is the browser build's index.html, which the prerendered page of `/` replaces. `before` has
   * the pages an earlier build of the same watcher wrote, and gets this one's.
   */
  async function write(this: {error(message: string): never}, serverDir: string, clientDir: string, shell: string, before = new Map<string, string>()): Promise<void> {
    const baseHref = baseHrefOf(config.base);
    // Only the document Angular renders into gets the event dispatch contract. A `Client` route
    // is answered with the other one, which has nothing to replay.
    const assets = new Map([
      ['index.server.html', addEventDispatchContract(shell, config.root, config.html?.cspNonce)],
      ['index.csr.html', shell],
    ]);
    await fs.promises.writeFile(
      path.join(serverDir, ENGINE_MANIFEST_FILE),
      `export default ${engineManifest(basePathOf(baseHref), allowedHosts, `() => import('./main.server.js')`)};\n`,
    );
    await writeAppManifest(serverDir, baseHref, assets, undefined);

    const started = performance.now();
    const result = await prerender(path.join(serverDir, 'main.server.js'));
    if (result.errors.length > 0) {
      this.error(`[vite-plugin-ngp] prerendering failed:\n${result.errors.map((e) => `- ${e}`).join('\n')}` + seeTroubleshooting('prerendering-failed'));
    }
    const written: string[] = [];
    for (const {route, html} of result.pages) {
      const page = pagePath(route, baseHref);
      assets.set(page, html);
      await fs.promises.mkdir(path.dirname(path.join(clientDir, page)), {recursive: true});
      await fs.promises.writeFile(path.join(clientDir, page), html);
      written.push(page);
    }
    // A route that's no longer prerendered.
    for (const page of [...before.keys()].filter((page) => !written.includes(page))) {
      if (page === 'index.html') {
        await fs.promises.writeFile(path.join(clientDir, page), shell);
      } else {
        await removePage(clientDir, page);
      }
      before.delete(page);
    }
    for (const page of written) {
      before.set(page, assets.get(page)!);
    }
    await writeAppManifest(serverDir, baseHref, assets, result.routes);
    if (written.length > 0) {
      config.logger.info(
        `[vite-plugin-ngp] prerendered ${written.length} ${written.length === 1 ? 'route' : 'routes'} in ${Math.round(performance.now() - started)} ms`,
      );
    }
  }
}

/**
 * The two bundles of a `vite build --watch`, which builds both at once. The pages and manifests need
 * both, so they're written once neither is being built.
 */
interface WatchedBundles {
  /** By environment, once its first build has started. */
  isBuilding: Map<string, boolean>;
  serverDir: string | null;
  /** The browser build's index.html, as Vite wrote it. */
  shell: string | null;
  /** The prerendered pages in the browser build's folder, with what was written. */
  pages: Map<string, string>;
  /** Never rejects. */
  writing: Promise<void>;
}

/**
 * By the configuration that Vite's builder was made with. That's what its environments have in common:
 * each has a resolved one of its own, and plugins too if they come from a config file.
 */
const watched = new WeakMap<InlineConfig, WatchedBundles>();

function watchedBundles({inlineConfig}: ResolvedConfig): WatchedBundles {
  let bundles = watched.get(inlineConfig);
  if (!bundles) {
    bundles = {isBuilding: new Map(), serverDir: null, shell: null, pages: new Map(), writing: Promise.resolve()};
    watched.set(inlineConfig, bundles);
  }
  return bundles;
}

/** `loadChildren: () => import('./admin.routes')`, as the router's docs and schematics write it. */
const LAZY_ROUTES = /\bloadChildren\s*:\s*(?:async\s*)?\(\s*\)\s*=>\s*\(?\s*(?:await\s+)?import\(\s*(['"`])([^'"`]+)\1\s*\)/g;

/** The URL Vite gives a file's module. Under another one, a module that's being transformed is transformed twice. */
function devUrl(id: string, root: string): string {
  const folder = root.endsWith('/') ? root : `${root}/`;
  return id.startsWith(folder) ? id.slice(folder.length - 1) : path.posix.join('/@fs/', id);
}

/** The engine manifest's source. `entry` is the code that imports the server entry. */
function engineManifest(basePath: string, allowedHosts: string[], entry: string): string {
  return [
    '{',
    `  basePath: ${JSON.stringify(basePath)},`,
    `  allowedHosts: ${JSON.stringify(allowedHosts)},`,
    // One locale, at the root. `@angular/ssr` only uses the keys to pick a locale's bundle.
    `  supportedLocales: { 'en-US': '' },`,
    `  entryPoints: { '': ${entry} },`,
    '}',
  ].join('\n');
}

/**
 * Writes the app manifest and one module per HTML asset, which the manifest imports when a page
 * asks for it, as the CLI does.
 */
async function writeAppManifest(serverDir: string, baseHref: string, assets: Map<string, string>, routes: SerializedRoute[] | undefined) {
  const assetsDir = path.join(serverDir, ASSETS_DIR);
  await fs.promises.rm(assetsDir, {recursive: true, force: true});
  await fs.promises.mkdir(assetsDir, {recursive: true});
  const entries: string[] = [];
  for (const [name, html] of assets) {
    const file = `${ASSETS_DIR}/${name.replace(/[./]/g, '_')}.mjs`;
    await fs.promises.writeFile(path.join(serverDir, file), `export default ${JSON.stringify(html)};\n`);
    const hash = createHash('sha256').update(html).digest('hex').slice(0, 16);
    entries.push(
      `    ${JSON.stringify(name)}: { size: ${Buffer.byteLength(html)}, hash: ${JSON.stringify(hash)}, text: () => import(${JSON.stringify(`./${file}`)}).then((m) => m.default) },`,
    );
  }
  const source = [
    'export default {',
    `  bootstrap: () => import('./main.server.js').then((m) => m.default),`,
    `  baseHref: ${JSON.stringify(baseHref)},`,
    ...(routes ? [`  routes: ${JSON.stringify(routes)},`] : []),
    '  assets: {',
    ...entries,
    '  },',
    '};',
    '',
  ].join('\n');
  await fs.promises.writeFile(path.join(serverDir, APP_MANIFEST_FILE), source);
}

/** Where a prerendered route's page goes, relative to the browser build: `about/index.html`. */
function pagePath(route: string, baseHref: string): string {
  let page = route;
  if (baseHref.length > 1 && page.startsWith(baseHref.slice(0, -1))) {
    page = page.slice(baseHref.length - 1);
  }
  page = page.replace(/^\/+|\/+$/g, '');
  return page ? `${page}/index.html` : 'index.html';
}

/** Removes a prerendered page, and the folders that only held it. */
async function removePage(clientDir: string, page: string): Promise<void> {
  await fs.promises.rm(path.join(clientDir, page), {force: true});
  for (let dir = path.posix.dirname(page); dir !== '.'; dir = path.posix.dirname(dir)) {
    try {
      await fs.promises.rmdir(path.join(clientDir, dir));
    } catch {
      return;
    }
  }
}

/** Runs the prerender worker on the built server entry. */
function prerender(entry: string): Promise<PrerenderResult> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./prerender-worker.js', import.meta.url), {workerData: {entry}});
    worker.once('message', (result: PrerenderResult) => {
      resolve(result);
      // The app may leave timers running; nothing else is coming.
      void worker.terminate();
    });
    worker.once('error', reject);
    worker.once('exit', (code) => reject(new Error(`the prerender worker exited with code ${code}`)));
  });
}

/** Whether a request is for a page: what Vite's SPA fallback rewrote to an `.html` file. */
function isPageRequest(req: Connect.IncomingMessage): boolean {
  const pathname = (req.url ?? '').replace(/[?#].*$/, '');
  return req.method === 'GET' && pathname.endsWith('.html') && (req.headers.accept ?? '').includes('text/html');
}

/** `createNodeRequestHandler` and `createRequestHandler` from `@angular/ssr` mark what they return. */
function handlerKind(value: unknown): 'node' | 'web' | null {
  if (typeof value !== 'function') {
    return null;
  }
  return '__ng_node_request_handler__' in value ? 'node' : '__ng_request_handler__' in value ? 'web' : null;
}

/**
 * Renders pages in the dev server with `@angular/ssr`. With a `server.ts` that exports
 * `reqHandler`, every request Vite doesn't answer goes to it, so its own routes work in dev too.
 * Otherwise the plugin hands page requests to Angular's server app directly. Prerendered routes
 * render on each request, as `ng serve` renders them.
 */
export function angularSsrDevMiddleware(server: ViteDevServer, files: AngularSsrFiles, cache: OutputCache | null, activity: ServerActivity): Connect.NextHandleFunction {
  const ssrEnvironment = () => {
    const environment = server.environments['ssr'];
    if (!environment || !isRunnableDevEnvironment(environment)) {
      throw new Error('the ssr environment has no module runner');
    }
    return environment;
  };
  const {hmr, ws} = server.config.server;
  const routes = new ServerRoutes(
    ssrEnvironment,
    // A page that can't be told to load again would stay as the last server's routes had it.
    hmr === false || ws === false ? null : cache,
    activity,
    () => {
      server.config.logger.info(`[vite-plugin-ngp] the app's routes aren't those of the last run: reloading the page`, {timestamp: true});
      server.environments.client.hot.send({type: 'full-reload', path: '*'});
    },
    [files.mainServer, setupOf(server.config)],
  );
  // Angular keeps one server app, with its route tree and bootstrap, for the life of the process.
  // After an edit, the next request starts a new one from the reloaded modules.
  let stale = false;
  for (const event of ['change', 'add', 'unlink'] as const) {
    server.watcher.on(event, () => {
      stale = true;
      routes.edited();
    });
  }
  // Both of the manifest's documents come through here. The contract goes into the one Angular
  // renders into, after Vite's transform, so it reaches Angular as its own build wrote it.
  const transform = async ({html, url}: {html: string; url: URL}) => {
    const rendered = html.startsWith(SERVER_TEMPLATE_MARK);
    const page = await server.transformIndexHtml(url.pathname, rendered ? html.slice(SERVER_TEMPLATE_MARK.length) : html, url.pathname + url.search);
    return rendered ? addEventDispatchContract(page, server.config.root, server.config.html?.cspNonce) : page;
  };
  // A page can ask while an edit is still being handled, and get the modules from before it.
  let lastMain: MainServerExports | null = null;
  let hookedApp: AngularServerApp | null = null;
  let hookedEngine: ServerExports['AngularAppEngine'] | null = null;
  let warned = false;
  return (req, res, next) => {
    void (async () => {
      const environment = ssrEnvironment();
      const main = await importForPage<MainServerExports>(environment, MAIN_SERVER_ID);
      if (stale || main !== lastMain) {
        stale = false;
        lastMain = main;
        main.ɵdestroyAngularServerApp();
        main.ngpManifest.routes = undefined;
      }
      // Vite's SPA fallback rewrote page requests to /index.html; Angular needs the URL asked for.
      const page = isPageRequest(req);
      req.url = req.originalUrl ?? req.url;
      // Any other request may be one that server.ts answers itself, without Angular.
      if (page) {
        await routes.provide(main, new URL(req.url ?? '/', `${server.config.server.https ? 'https' : 'http'}://${req.headers.host ?? 'localhost'}`));
      }
      if (files.server) {
        const exports = await importForPage<ServerExports>(environment, SERVER_ID);
        const kind = handlerKind(exports.reqHandler);
        if (kind) {
          const engine = exports.AngularAppEngine;
          if (hookedEngine !== engine) {
            // Vite checks the Host header itself (`server.allowedHosts`).
            engine.ɵdisableAllowedHostsCheck = true;
            engine.ɵallowStaticRouteRender = true;
            engine.ɵhooks.on('html:transform:pre', transform);
            hookedEngine = engine;
          }
          if (kind === 'node') {
            await (exports.reqHandler as (req: unknown, res: unknown, next: (error?: unknown) => void) => Promise<void>)(req, res, next);
            return;
          }
          const response = await (exports.reqHandler as (request: Request) => Promise<Response | null>)(main.createWebRequestFromNodeRequest(req));
          return response ? main.writeResponseToNodeResponse(response, res) : next();
        }
        if (!warned) {
          warned = true;
          server.config.logger.warn(
            `[vite-plugin-ngp] ${path.relative(server.config.root, files.server)} doesn't export a reqHandler made by createNodeRequestHandler or createRequestHandler, so the dev server renders pages without it` + seeTroubleshooting('no-req-handler'),
          );
        }
      }
      if (!page) {
        return next();
      }
      const app = main.ɵgetOrCreateAngularServerApp({allowStaticRouteRender: true});
      if (hookedApp !== app) {
        app.hooks.on('html:transform:pre', transform);
        hookedApp = app;
      }
      const response = await app.handle(main.createWebRequestFromNodeRequest(req));
      return response ? main.writeResponseToNodeResponse(response, res) : next();
    })().catch((error: unknown) => {
      if (error instanceof Error) {
        server.ssrFixStacktrace(error);
      }
      next(error);
    });
  };
}
