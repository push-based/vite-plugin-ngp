// The routes `@angular/ssr` answers page requests from, in the dev server.
//
// Angular reads them out of the running app before its first page: it starts the app, and loads the
// file behind every `loadChildren`. A build writes what it found into the app's manifest, and a dev
// server starts without. In an app with thousands of routes that was a third of the time a restarted
// server took to show its first page, for the same routes as the time before.
//
// So a server keeps them for the next one, which starts with those if no file they came from has
// changed. Routes are what code returns, though, and it may ask more than its files: an environment
// variable, or a service. So once the page is there and the server is quiet, they're read as ever,
// and if they turn out to differ, the page reloads with the right ones.

import * as fs from 'node:fs';
import * as path from 'node:path';
import {normalizePath, type RunnableDevEnvironment} from 'vite';
import {MAX_WAIT_MS, QUIET_MS} from './keep-when-quiet.js';
import type {OutputCache} from './output-cache.js';
import type {ServerActivity} from './type-check.js';

/** One route of `@angular/ssr`'s serialized route tree. */
export interface SerializedRoute {
  route: string;
  renderMode?: number;
  redirectTo?: string;
}

/** What this needs of the server entry's module, `MAIN_SERVER_ID`. */
export interface RoutedServer {
  ngpManifest: {routes?: SerializedRoute[] | undefined};
  ɵextractRoutesAndCreateRouteTree(options: {url: URL}): Promise<{routeTree: {toObject(): SerializedRoute[]}; errors: string[]}>;
  ɵdestroyAngularServerApp(): void;
}

interface KeptRoutes {
  routes: SerializedRoute[];
  /** Each file of the app's that had run when the routes were known, and its `stamp`. */
  files: [file: string, stamp: string][];
}

export class ServerRoutes {
  /** Counts the edits, each of which may change the routes. */
  private edits = 0;
  private reading: {main: RoutedServer; edits: number; done: Promise<void>} | null = null;
  /** What the last server left. It's good for one start, and only until an edit. */
  private left: Promise<KeptRoutes | undefined> | null = null;
  /** The files the routes came from: what had run when they were known, before a page rendered. */
  private files: Set<string> | null = null;
  /** Files that ran for a page after that. They run on after an edit, and have no say in the routes. */
  private readonly pageFiles = new Set<string>();
  private areEditsNew = true;
  private readonly key: string | null;

  constructor(
    private readonly environment: () => RunnableDevEnvironment,
    private readonly cache: OutputCache | null,
    private readonly activity: ServerActivity,
    /** Loads the open pages again. */
    private readonly reload: () => void,
    /** What the routes follow from that isn't one of their files. */
    identity: unknown,
    private readonly quietMs = QUIET_MS,
  ) {
    this.key = cache && cache.key(['angular ssr routes', identity]);
    this.left = this.key ? cache!.get<KeptRoutes>(this.key) : null;
  }

  /** After this, the next page's routes are read from the app again. */
  edited(): void {
    this.edits++;
    this.left = null;
    // Once for all the files that a change of branch touches.
    if (this.areEditsNew) {
      this.areEditsNew = false;
      this.notePageFiles();
    }
  }

  /**
   * Puts the routes in the app's manifest, where Angular looks before it reads them itself. If they
   * can't be read it doesn't, and Angular fails on them as it always did.
   */
  async provide(main: RoutedServer, url: URL): Promise<void> {
    while (!main.ngpManifest.routes) {
      const {edits} = this;
      if (this.reading?.main !== main || this.reading.edits !== edits) {
        this.reading = {main, edits, done: this.find(main, url)};
      }
      await this.reading.done;
      if (this.edits === edits) {
        return;
      }
    }
  }

  private async find(main: RoutedServer, url: URL): Promise<void> {
    const {edits} = this;
    this.areEditsNew = true;
    const left = await this.left;
    this.left = null;
    if (left && this.edits === edits && left.files.every(([file, stamp]) => stampOf(file) === stamp)) {
      main.ngpManifest.routes = left.routes;
      this.files = new Set(left.files.map(([file]) => file));
      void this.check(main, url, left.routes);
      return;
    }
    const routes = await read(main, url);
    if (this.edits !== edits) {
      return;
    }
    main.ngpManifest.routes = routes;
    if (routes) {
      void this.keep(routes, this.listFiles());
    }
  }

  /** Reads the routes after all, and has the page reload if the last server's weren't right. */
  private async check(main: RoutedServer, url: URL, used: SerializedRoute[]): Promise<void> {
    const {edits} = this;
    await this.activity.whenIdle(MAX_WAIT_MS, this.quietMs);
    if (this.edits !== edits || this.environment().runner.isClosed()) {
      return;
    }
    this.notePageFiles();
    const routes = await read(main, url);
    if (this.edits !== edits || this.environment().runner.isClosed() || (routes && JSON.stringify(routes) === JSON.stringify(used))) {
      return;
    }
    main.ngpManifest.routes = routes;
    main.ɵdestroyAngularServerApp();
    this.reload();
    if (routes) {
      await this.keep(routes, this.listFiles());
    } else {
      await this.cache!.remove(this.key!);
    }
  }

  private async keep(routes: SerializedRoute[], files: Set<string>): Promise<void> {
    if (!this.key) {
      return;
    }
    const {edits} = this;
    await this.activity.whenIdle(MAX_WAIT_MS, this.quietMs);
    if (this.edits !== edits || this.environment().runner.isClosed()) {
      return;
    }
    const kept: KeptRoutes = {routes, files: [...files].map((file) => [file, stampOf(file)])};
    await this.cache!.put(this.key, kept);
  }

  private notePageFiles(): void {
    for (const file of this.files ? this.filesThatRan() : []) {
      if (!this.files!.has(file)) {
        this.pageFiles.add(file);
      }
    }
  }

  private listFiles(): Set<string> {
    // Angular resolves them against the page's <base>.
    const index = path.join(this.environment().config.root, 'index.html');
    const files = [index, ...this.filesThatRan().filter((file) => !this.pageFiles.has(file))].filter((file) => fs.existsSync(file));
    return (this.files = new Set(files));
  }

  /** Of the app's, and not the libraries that Vite bundled, in a cache folder outside `node_modules`. */
  private filesThatRan(): string[] {
    const {runner, config} = this.environment();
    const cached = `${normalizePath(config.cacheDir)}/`;
    return [...runner.evaluatedModules.fileToModulesMap.keys()].filter(
      (file) => path.isAbsolute(file) && !/[\\/]node_modules[\\/]/.test(file) && !normalizePath(file).startsWith(cached),
    );
  }
}

/** As Angular does it for a manifest without routes. Undefined when that fails. */
async function read(main: RoutedServer, url: URL): Promise<SerializedRoute[] | undefined> {
  try {
    const {routeTree, errors} = await main.ɵextractRoutesAndCreateRouteTree({url});
    // As they are in a build's manifest: without the members that JSON has no value for.
    return errors.length > 0 ? undefined : (JSON.parse(JSON.stringify(routeTree.toObject())) as SerializedRoute[]);
  } catch {
    return undefined;
  }
}

/** By `ctime`, which every change moves. `mtime` can be set back, as a copy that preserves it does. */
function stampOf(file: string): string {
  const stats = fs.statSync(file, {throwIfNoEntry: false});
  return stats ? `${stats.ctimeMs} ${stats.size}` : '';
}
