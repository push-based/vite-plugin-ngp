// What a dev server keeps of the modules it served, so that the next one serves them without
// analyzing them.
//
// The output cache names an entry by the module's analysis, so finding one takes that analysis, and
// in an app of NgModules the first module's takes the whole program's. A build gets around that with
// a hash of everything a module's analysis can follow from (kept-program.ts). This does the same for
// the modules of a page.
//
// Then an edit comes in, and the analyzer can't tell whether it changed a module it never saw. So
// the hashes are made again, which takes milliseconds, and the compiler analyzes the modules whose
// hash is another: see `recheck` in compiler.ts.

import * as fs from 'node:fs/promises';
import type {InlineStylePreprocessor, TransformResult} from './compiler.js';
import {contentHash, type KeptOutput} from './kept-program.js';
import type {Analyzer, Closures} from './ngp-api.js';
import type {OutputCache} from './output-cache.js';

export interface KeptModule {
  file: string;
  /** Of everything its analysis can follow from. See toolchain/engine/src/closures.rs. */
  closure: string;
  /** `contentHash` of the code Vite had. */
  code: string;
  /** Its entry in the output cache. */
  key: string;
  /** Its templates and stylesheets, with a hash of each. */
  resources: [file: string, hash: string][];
  templates: string[];
  styles: NonNullable<KeptOutput['module']>['styles'];
  /** The code that sets the scopes of the components its NgModules declare: see remote-scopes.ts. */
  scopes: string;
  /** Its components, each with the file of the NgModule that declares it. */
  components: [className: string, owner: string | null][];
  /** It has an NgModule. What follows from that isn't all in its key. */
  hasNgModule: boolean;
  /** ngp warns about it. A warning can name a place in another file, and that isn't in its key. */
  hasWarning: boolean;
}

/** An entry of the output cache that a dev server wrote. */
export interface SessionOutput {
  result: TransformResult | null;
  block?: string | null;
}

interface Manifest {
  modules: KeptModule[];
}

/** A module whose code isn't what its file says: another plugin changed it before ngp saw it. */
export interface RewrittenModule {
  file: string;
  /** `contentHash` of the file. */
  source: string;
  code: string;
}

export interface TakenModule {
  module: KeptModule;
  output: SessionOutput;
  /** The files its inline styles read, by class name. */
  styleDependencies: Map<string, string[]>;
}

export interface KeptSessionOptions {
  analyzer: Required<Pick<Analyzer, 'closures' | 'hashFiles' | 'changedSince'>>;
  cache: OutputCache;
  /** The manifest's. It holds every option an output follows from. */
  key: string;
  /** `RewrittenModule`s. */
  rewrittenKey: string;
  preprocessInlineStyle: InlineStylePreprocessor | null;
  /** Before the program was read, by `Date.now()`. */
  started: number;
}

/**
 * For how long one look at the program's files answers for the modules a page asks for. It takes a few
 * milliseconds, and a page asks for thousands at a time.
 */
const LOOK_AGAIN_MS = 250;

export class KeptSession {
  private readonly modules = new Map<string, KeptModule>();
  /** The modules served as they were kept. The analyzer doesn't say when an edit changes one. */
  private readonly served = new Set<string>();
  private readonly restored: Promise<void>;
  private start: Promise<Closures | null> | null = null;
  /** As it is now. Null after an edit, until someone asks. */
  private now: Promise<Closures | null> | null = null;
  private checked: Promise<Closures | null> | null = null;
  /** The files whose edits the analyzer has heard of. */
  private readonly reported = new Set<string>();
  private looked: {at: number; isTrusted: Promise<boolean>} | null = null;
  /** The modules noted since the last `save`. */
  private noted = new Set<string>();

  constructor(private readonly options: KeptSessionOptions) {
    this.restored = this.restore();
  }

  /**
   * As the program was when the server started. Every edit waits for it: a plugin that changes a
   * module's code makes one before the first module is served, and without these nothing could be
   * kept for the next server. Where no edit comes first, they're made once a module needs them. In a
   * first start that's when the page is done, which would share the processors with them.
   */
  get atStart(): Promise<Closures | null> {
    return (this.start ??= this.closures());
  }

  private async restore(): Promise<void> {
    for (const module of await this.read()) {
      this.modules.set(module.file, module);
    }
  }

  /**
   * What other plugins made of the app's modules for the last server, of those whose file is the same.
   * They'll most likely do it again, and every module that imports one was compiled from that.
   */
  static async rewritten(cache: OutputCache, key: string): Promise<RewrittenModule[]> {
    const modules = (await cache.get<RewrittenModule[]>(key)) ?? [];
    const sources = await Promise.all(modules.map(({file}) => fs.readFile(file, 'utf8').catch(() => null)));
    return modules.filter(({source}, i) => sources[i] !== null && contentHash(sources[i]!) === source);
  }

  /** Of each of the app's modules, as it is now. */
  closures(): Promise<Closures | null> {
    return (this.now ??= this.options.analyzer.closures().catch(() => null));
  }

  /** As `closures`, for what's written: no edit tells of a template that changed without a report. */
  checkedClosures(): Promise<Closures | null> {
    return (this.checked ??= this.reported.size > 0 ? this.options.analyzer.closures(true).catch(() => null) : this.closures());
  }

  /** Whether nothing was edited since `closures` or `checkedClosures` returned this. */
  isCurrent(closures: Promise<Closures | null>): boolean {
    return this.now === closures || this.checked === closures;
  }

  /**
   * False when a file of the program changed and nobody said so. Vite watches its root, and a file
   * outside it once it has loaded it, so a library in the workspace can change unseen, and a package
   * can. The analyzer may have read such a file before or after, and the closures have it as it was.
   */
  async isTrusted(): Promise<boolean> {
    const changed = await this.options.analyzer.changedSince(this.options.started);
    return changed !== null && changed.every((file) => this.reported.has(file));
  }

  /** `isTrusted`, as of a moment ago. */
  private wasTrusted(): Promise<boolean> {
    const at = performance.now();
    if (!this.looked || at - this.looked.at > LOOK_AGAIN_MS) {
      this.looked = {at, isTrusted: this.isTrusted().catch(() => false)};
    }
    return this.looked.isTrusted;
  }

  private async read(): Promise<KeptModule[]> {
    return (await this.options.cache.get<Manifest>(this.options.key))?.modules ?? [];
  }

  /** Whether an earlier server kept a module of that file. */
  async has(file: string): Promise<boolean> {
    await this.restored;
    return this.modules.has(file);
  }

  /** The module as an earlier server had it, if it comes out the same. Null for any other. */
  async take(file: string, code: string): Promise<TakenModule | null> {
    const module = this.modules.get(file);
    if (!module || contentHash(code) !== module.code) {
      return null;
    }
    const {cache, analyzer} = this.options;
    const now = this.closures();
    const [closures, hashes, isTrusted] = await Promise.all([now, analyzer.hashFiles(module.resources.map(([path]) => path), null), this.wasTrusted()]);
    if (!isTrusted || closures?.get(file) !== module.closure || !module.resources.every(([, hash], i) => hashes?.[i] === hash)) {
      return null;
    }
    const [output, styleDependencies] = await Promise.all([cache.get<SessionOutput>(module.key), this.compileStyles(module)]);
    return output && styleDependencies && this.isCurrent(now) ? {module, output, styleDependencies} : null;
  }

  /** Vite's CSS options can hold functions and plugins, so only the CSS tells whether a style is the same. */
  private async compileStyles({file, styles}: KeptModule): Promise<Map<string, string[]> | null> {
    const read = new Map<string, string[]>();
    const preprocess = this.options.preprocessInlineStyle;
    if (!preprocess) {
      return read;
    }
    const same = await Promise.all(
      styles.map(async ({className, index, css, compiled}) => {
        const style = await preprocess({css, file, className, index});
        if (style.dependencies.length > 0) {
          read.set(className, [...new Set([...(read.get(className) ?? []), ...style.dependencies])]);
        }
        return contentHash(style.css) === compiled;
      }),
    ).catch(() => [false]);
    return same.every(Boolean) ? read : null;
  }

  /** The page has it as it was kept. */
  serve(file: string): void {
    this.served.add(file);
  }

  isServed(file: string): boolean {
    return this.served.has(file);
  }

  /** From here on the analyzer says when it changes. */
  settle(file: string): void {
    this.served.delete(file);
  }

  /** Hears of an edit once the analyzer has. */
  edited(file: string): void {
    this.reported.add(file);
    this.now = this.checked = null;
  }

  /** The modules served as they were kept that an edit of `file` may have changed. */
  async changedBy(file: string): Promise<KeptModule[]> {
    if (this.served.size === 0) {
      return [];
    }
    const served = [...this.served].map((path) => this.modules.get(path)!);
    if (file.endsWith('.html')) {
      return served.filter(({templates}) => templates.includes(file));
    }
    const closures = await this.closures();
    return served.filter((module) => closures?.get(module.file) !== module.closure);
  }

  /**
   * Keeps a module that was compiled at `at`, for `save` to write.
   *
   * Only with the hash it has had since the server started. An edit may have changed it, and then
   * the output follows from what the analyzer made of that edit. The next server analyzes the file
   * from scratch, so a restart always clears up what an edit left behind.
   */
  async note(module: Omit<KeptModule, 'closure' | 'resources'>, resources: string[], at: number): Promise<void> {
    const now = this.closures();
    const [atStart, closures, hashes] = await Promise.all([this.atStart, now, this.options.analyzer.hashFiles(resources, at), this.restored]);
    const closure = atStart?.get(module.file);
    if (hashes && closure && closure === closures?.get(module.file) && this.isCurrent(now)) {
      this.modules.set(module.file, {...module, closure, resources: resources.map((path, i) => [path, hashes[i]!])});
      this.noted.add(module.file);
    }
  }

  /** Writes what the next server can use. `rewritten` has the code of each such module, or null. */
  async save(rewritten: Map<string, string | null>): Promise<void> {
    if (!(await this.isTrusted())) {
      return;
    }
    await this.saveRewritten(rewritten);
    if (this.noted.size === 0) {
      return;
    }
    const {noted} = this;
    this.noted = new Set();
    const closures = await this.checkedClosures();
    for (const file of noted) {
      if (!this.served.has(file) && closures?.get(file) !== this.modules.get(file)?.closure) {
        this.modules.delete(file);
      }
    }
    // The server's other compiler may have the same options, and another server too.
    const [others, atStart] = await Promise.all([this.read(), this.atStart]);
    const modules = [...new Map([...others, ...this.modules.values()].map((module) => [module.file, module])).values()];
    await this.options.cache.put(this.options.key, {modules: modules.filter(({file}) => atStart?.has(file))} satisfies Manifest);
  }

  private async saveRewritten(rewritten: Map<string, string | null>): Promise<void> {
    if (rewritten.size === 0) {
      return;
    }
    const {cache, rewrittenKey} = this.options;
    const modules: RewrittenModule[] = [];
    for (const [file, code] of rewritten) {
      const source = code === null ? null : await fs.readFile(file, 'utf8').catch(() => null);
      if (source !== null && source !== code) {
        modules.push({file, source: contentHash(source), code: code!});
      }
    }
    // Those of another page are still what they were.
    const others = ((await cache.get<RewrittenModule[]>(rewrittenKey)) ?? []).filter(({file}) => !rewritten.has(file));
    await cache.put(rewrittenKey, [...others, ...modules]);
  }
}
