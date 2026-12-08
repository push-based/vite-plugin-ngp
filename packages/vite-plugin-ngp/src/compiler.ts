import {readFileSync} from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import {readConfiguration} from '@angular/compiler-cli';
import {hmrCandidates} from './hmr-candidates.js';
import {DeclarationPool, withDeclarationPool} from './analyzer-memory.js';
import {FileUpdateType, loadNgp, type Analyzer, type ClassMetadata, type Engine, type HybridCompiler, type NgpDiagnostic} from './ngp-api.js';
import {stableJson, toolchainId, type OutputCache} from './output-cache.js';
import {blankHmrInitializers} from './static-defer.js';
import {seeTroubleshooting} from './troubleshooting.js';
import {withoutVerbatimPaths} from './windows-paths.js';

/**
 * Compiler options that only say where a project's tsconfig is and where `tsc` would write. They
 * differ between two projects with the same settings, and nothing the plugin hands to ngp reads
 * them: `HybridCompiler` gets its options from `hybridOptions`, with the root passed on its own.
 * `configFilePath`, `basePath` and `genDir` are the ones compiler-cli adds from the tsconfig's
 * path.
 */
const LOCATION_OPTIONS = ['configFilePath', 'basePath', 'genDir', 'outDir', 'declarationDir', 'tsBuildInfoFile', 'rootDir'];

/**
 * `ngOptions` for the cache key: every option but the ones in `LOCATION_OPTIONS`. Whatever isn't
 * known to be about location stays in, the template checks among them, so two projects share a
 * compiled module only when they would also report the same diagnostics for it.
 */
export function withoutLocation(ngOptions: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(ngOptions).filter(([name]) => !LOCATION_OPTIONS.includes(name)));
}

export interface CompilerOptions {
  toolchainDir: string;
  engine: Engine;
  /** The user's tsconfig: compiler options come from here, and rootDir when none is given. */
  tsconfig: string;
  /**
   * The folder ngp writes paths in compiled code relative to (`workspaceRoot`). Default: the
   * tsconfig's folder.
   */
  rootDir?: string;
  /** The tsconfig the analyzer reads. See writeEntryTsconfig for why it can differ. */
  analyzerTsconfig: string;
  /** Emit component HMR code, as the CLI's dev server does. */
  enableHmr: boolean;
  /**
   * File replacements, from replaced file to replacement, as absolute paths. The analyzer reads
   * each replacement's content as the replaced file's, before it compiles anything.
   */
  fileReplacements?: Map<string, string>;
  /** Compiled output kept between runs. Builds and Vitest set it; the dev server doesn't. */
  cache?: OutputCache;
  /**
   * Drop the scope errors TestBed resolves at runtime (`test.runtimeScopes`): see
   * `dropRuntimeScoped`. Changes what's reported, not the output.
   */
  runtimeScopes?: boolean;
  /**
   * Keep `@defer` dependencies as static imports, so class metadata stays synchronous
   * (`test.jitCompat`). Compiles with ngp's HMR mode, without its HMR code: see static-defer.ts.
   */
  staticDefer?: boolean;
  /**
   * How many files the analyzer may answer for before the plugin drops its cached answers. See
   * `evict`. Default: `EVICT_AFTER`. Tests set it low.
   */
  evictAfter?: number;
}

/**
 * The default for `evictAfter`. The native analyzer keeps its answer for every file it's asked
 * about, which on ThingsBoard is about 8 MB a file; 200 files bound that near 1.6 GB, and dropping
 * them costs one re-analysis per file asked about again.
 */
export const EVICT_AFTER = 200;

/** One component's HMR update: Angular's id for it, and the update module as TypeScript. */
export interface HmrUpdate {
  id: string;
  code: string;
}

/** What an edit did: the files whose output may have changed, and the content it replaced. */
export interface FileUpdate {
  stale: string[];
  /** The content the analyzer had before, or undefined if it never saw the file. */
  previous: string | undefined;
}

/** What the analyzer knows about one file, or null for a file it has nothing on. */
type FileMetadata = Awaited<ReturnType<Analyzer['getMetadataForFile']>>;

/** A component stylesheet: a `styleUrl` file, or an inline style and its size. */
export type ComponentStyle = {label: string; file: string} | {label: string; size: number};

export interface TransformResult {
  code: string;
  map: string;
  diagnostics: NgpDiagnostic[];
  /** The output came from the cache, not from ngp. */
  cached?: boolean;
  /**
   * The `templateUrl` files of the module's components. ngp reads them itself, so Vite never
   * loads them and, outside its root, never watches them unless the plugin says so.
   */
  templates?: string[];
}

/**
 * One long-lived ngp compiler, driven the way Vite drives a plugin: per module, from the code
 * Vite hands over, in optimize mode, without ever running the whole-program delta pass.
 */
export class NgpCompiler {
  /** What the analyzer believes each file contains, so edits are sent to it exactly once. */
  private readonly known = new Map<string, string>();
  /** When the watcher last sent each file, or reported it deleted, by `performance.now()`. */
  private readonly edited = new Map<string, number>();
  /** Analyzer updates run one at a time, in call order. */
  private updates: Promise<unknown> = Promise.resolve();
  /** Type-check blocks as last generated, null for files without one. Stale files are dropped. */
  private readonly tcbs = new Map<string, string | null>();
  /** What the analyzer reported stale for each deleted file, to re-send when the file comes back. */
  private readonly importersOfRemoved = new Map<string, string[]>();
  /** Files whose content the analyzer holds in memory, from updateFileContent. See `evict`. */
  private readonly overlaid = new Set<string>();
  /** Files the analyzer answered for since the last eviction, to the plugin or to ngp. */
  private readonly answered = new Set<string>();
  private evicting = false;

  private constructor(
    private readonly analyzer: Analyzer,
    private readonly hybrid: HybridCompiler,
    /**
     * Generates type-check blocks only. It shares the analyzer but parses templates with
     * whitespace preserved, as ngtsc's type-check parse (`diagNodes`) does. With whitespace
     * collapsed, every span after a collapsed run points too early: `<h1>\n  {{ titel }}` puts
     * the error 2 columns before `titel`. ngp marks this TODO(parity) in parseComponentTemplate.
     */
    private readonly typeCheckHybrid: HybridCompiler,
    private readonly rootDir: string,
    private readonly replaced: ReadonlySet<string>,
    private readonly cache: OutputCache | null,
    /** What every cached output of this compiler depends on, besides the module. See cacheKey. */
    private readonly cacheIdentity: string,
    private readonly runtimeScopes: boolean,
    private readonly staticDefer: boolean,
    private readonly evictAfter: number,
  ) {}

  static async create(options: CompilerOptions): Promise<NgpCompiler> {
    const {api, binding} = await loadNgp(options.toolchainDir, options.engine);
    // ngp keeps `@defer` dependencies static only in HMR mode.
    const enableHmr = options.enableHmr || options.staticDefer === true;
    const ngOptions = readConfiguration(options.tsconfig).options;
    const nativeAnalyzer = await api.createAnalyzer(options.analyzerTsconfig, {
      optimize: true,
      enableHmr,
      backend: options.engine,
      ...binding,
    });
    // On Windows the engine returns verbatim paths, which Vite can't resolve: see windows-paths.ts.
    const engineAnalyzer = process.platform === 'win32' ? withoutVerbatimPaths(nativeAnalyzer) : nativeAnalyzer;
    // Every file the analyzer answers for, to ngp or the plugin, is noted for `evict`. `compiler`
    // is set below, before the first request.
    let compiler: NgpCompiler | undefined;
    const analyzer = withDeclarationPool(engineAnalyzer, new DeclarationPool(), (file) => compiler?.noteAnswer(file));
    const rootDir = options.rootDir ?? path.dirname(options.tsconfig);
    // No tsconfigPath: with one, ngp rewrites .ngdiag.json after every chunk.
    const hybridOptions = {
      optimize: true,
      tcbConfig: api.buildTypeCheckingConfig(ngOptions, false),
      rootDir,
      supportJitMode: ngOptions['supportJitMode'] !== false,
      enableHmr,
      // Stylesheets go through Vite's CSS pipeline instead: see styles.ts.
      externalRuntimeStyles: true,
      // The i18n options ngc reads from angularCompilerOptions. They change the message ids in the
      // `$localize` calls ngp emits, so they have to match what the translation files were made with.
      enableI18nLegacyMessageIdFormat: ngOptions['enableI18nLegacyMessageIdFormat'] as boolean | undefined,
      i18nNormalizeLineEndingsInICUs: ngOptions['i18nNormalizeLineEndingsInICUs'] as boolean | undefined,
      i18nUseExternalIds: ngOptions['i18nUseExternalIds'] as boolean | undefined,
      // ngp's incremental mode keeps each file's output, bound templates and metadata to decide
      // what a whole-program rebuild re-emits. The plugin never runs one: Vite asks again for what
      // changed. See `transform` for what's dropped after each file instead.
      incremental: false,
    };
    const hybrid = new api.HybridCompiler(analyzer, hybridOptions);
    // A mistyped `extendedDiagnostics` check or category, or `extendedDiagnostics` next to
    // `strictTemplates: false`. ngc reports these and compiles nothing; ngp compiles on but turns
    // every extended diagnostic off, which would hide the lot without a word. Fail as ngc does.
    if (hybrid.optionDiagnostics.length > 0) {
      analyzer.close();
      throw new Error(hybrid.optionDiagnostics.map((d) => `NG${d.code}: ${d.messageText}`).join('\n\n') + seeTroubleshooting('angular-compiler-options'));
    }
    const typeCheckHybrid = new api.HybridCompiler(analyzer, {...hybridOptions, enableHmr: false, preserveWhitespaces: true});
    const replacements = options.fileReplacements ?? new Map<string, string>();
    // The ngp build, the engine, and every option that reaches ngp. `tcbConfig` is left out of
    // `hybrid` because it follows from the compiler options below. The root stays in: ngp writes
    // paths relative to it into the code.
    const cacheIdentity = options.cache
      ? JSON.stringify({
          toolchain: await toolchainId(options.toolchainDir),
          engine: options.engine,
          staticDefer: options.staticDefer === true,
          hybrid: {...hybridOptions, tcbConfig: undefined},
          ngOptions: stableJson(withoutLocation(ngOptions)),
        })
      : '';
    compiler = new NgpCompiler(
      analyzer,
      hybrid,
      typeCheckHybrid,
      rootDir,
      new Set(replacements.keys()),
      options.cache ?? null,
      cacheIdentity,
      options.runtimeScopes ?? false,
      options.staticDefer === true,
      options.evictAfter ?? EVICT_AFTER,
    );
    // The analyzer follows imports on disk, so it would read the replaced file. Giving it the
    // replacement's content under the replaced file's path makes every file that imports it, and
    // every decorator that reads a value from it, compile against the replacement.
    for (const [file, replacement] of replacements) {
      await compiler.update(file, await fs.readFile(replacement, 'utf8'), 'watcher');
    }
    return compiler;
  }

  /**
   * Compiles one module. `readAt` is when Vite read the file, by `performance.now()`, if known.
   * Resolves to null when ngp leaves it unchanged.
   */
  async transform(file: string, code: string, readAt?: number): Promise<TransformResult | null> {
    await this.update(file, code, 'transform', readAt);
    const metadata = await this.analyzer.getMetadataForFile(file);
    const key = await this.cacheKey(file, code, metadata);
    if (key) {
      const hit = await this.cache!.get<{result: TransformResult | null}>(key);
      if (hit) {
        return hit.result && this.reported({...hit.result, cached: true}, file, metadata);
      }
    }
    const processed = await this.hybrid.processFile(file, code, metadata ?? undefined);
    releaseBindings(this.hybrid, metadata && metadata.filePath !== file ? [file, metadata.filePath] : [file]);
    const result = processed.magicString.hasChanged()
      ? {
          code: this.staticDefer ? blankHmrInitializers(processed.magicString.toString(), file) : processed.magicString.toString(),
          map: processed.magicString.generateMap({hires: 'boundary', source: file, includeContent: true}).toString(),
          diagnostics: [...(processed.diagnostics ?? []), ...(await this.missingTemplates(file, metadata))],
        }
      : null;
    if (key) {
      await this.cache!.put(key, {result});
    }
    return result && this.reported(result, file, metadata);
  }

  /**
   * `result` with the diagnostics this compiler reports. The cache keeps them all, so turning
   * `runtimeScopes` on or off needs no new compile.
   */
  private reported(result: TransformResult, file: string, metadata: FileMetadata): TransformResult {
    const templates = (metadata?.classes ?? []).flatMap((cls) => (cls.component?.templateUrl ? [cls.component.templateUrl.resolvedPath] : []));
    return {
      ...result,
      templates,
      ...(this.runtimeScopes ? {diagnostics: dropRuntimeScoped(result.diagnostics, file, metadata)} : {}),
    };
  }

  /**
   * The cache entry for one module's output, or null when there's no cache, or a template or
   * stylesheet file is missing, which the compile has to report.
   *
   * The output is a function of: the ngp build, its options and the root (`cacheIdentity`); the module's
   * path and code as Vite hands it over; the content of its external templates and stylesheets;
   * and the analyzer's metadata for the file, which carries the selector, inputs, outputs,
   * standalone flag and host directives of every declaration its templates use, and the value of
   * every constant its decorators read. So a change to a used component's public shape misses,
   * and a comment edit in that component's file hits. The analyzer runs either way: only ngp's
   * code generation is skipped. A missing input here would serve a wrong module with no error,
   * which is why there's a test for each kind.
   */
  private async cacheKey(file: string, code: string, metadata: FileMetadata): Promise<string | null> {
    if (!this.cache) {
      return null;
    }
    const resources: string[] = [];
    for (const cls of metadata?.classes ?? []) {
      for (const url of [cls.component?.templateUrl, ...(cls.component?.styleUrls ?? [])]) {
        if (!url) {
          continue;
        }
        const content = await fs.readFile(url.resolvedPath, 'utf8').catch(() => undefined);
        if (content === undefined) {
          return null;
        }
        resources.push(url.resolvedPath, content);
      }
    }
    return this.cache.key([this.cacheIdentity, file, code, resources, stableJson(metadata)]);
  }

  /**
   * ngp compiles a component whose `templateUrl` file doesn't exist into an empty template, with
   * no diagnostic, even in a fresh compiler. ngc fails with NG2008, so report it the same way.
   */
  private async missingTemplates(file: string, metadata: FileMetadata): Promise<NgpDiagnostic[]> {
    const missing: NgpDiagnostic[] = [];
    for (const cls of metadata?.classes ?? []) {
      const templateUrl = cls.component?.templateUrl;
      if (templateUrl && !(await fs.access(templateUrl.resolvedPath).then(() => true, () => false))) {
        missing.push({
          filePath: file,
          category: 1, // ts.DiagnosticCategory.Error
          code: 2008,
          messageText: `Could not find template file '${templateUrl.url}'.`,
          span: templateUrl.stringLiteralSpan,
        });
      }
    }
    return missing;
  }

  /**
   * Sends a file's content to the analyzer if it differs from what the analyzer has, and resolves
   * to the TypeScript files whose output may have changed, and to the content it replaced. Works
   * for templates too.
   *
   * This skips HybridCompiler.updateFileContent on purpose: that runs analyzeOptimizedDelta, which
   * re-streams every file in the program after each edit. Vite re-requests what the page still
   * uses, so dropping the stale files from the cache is enough.
   *
   * From a transform, `readAt` is when Vite read the file, as for `transform`.
   */
  update(file: string, content: string, origin: 'transform' | 'watcher', readAt?: number): Promise<FileUpdate> {
    if (origin === 'watcher') {
      this.edited.set(file, performance.now());
    }
    return this.enqueue(async () => {
      // A replaced file's content comes from its replacement on disk: once at startup, then from
      // the watcher. A transform's code can be older than the last watcher edit, when Vite loaded
      // the module just before it, and sending it would undo that edit.
      if (origin === 'transform' && this.replaced.has(file)) {
        return {stale: [], previous: this.known.get(file)};
      }
      // The same race for any file: Vite read it, the watcher then sent an edit, and now this
      // transform brings the code from before the edit. Vite transforms the module again once
      // it's invalidated, so the analyzer keeps the edit, unless the code is what's on disk now.
      if (origin === 'transform' && content !== this.known.get(file) && (await this.predatesEdit(file, content, readAt))) {
        return {stale: [], previous: this.known.get(file)};
      }
      // A file we haven't seen yet: from a transform, the analyzer has read (or will read) the
      // same disk content, so compare against disk. From the watcher, disk already holds the edit,
      // so the only safe answer is that it changed.
      const unseen = !this.known.has(file);
      const previous =
        this.known.get(file) ??
        (origin === 'transform' ? await fs.readFile(file, 'utf8').catch(() => undefined) : undefined);
      this.known.set(file, content);
      if (previous === content) {
        return {stale: [], previous};
      }
      // A file the analyzer may be seeing for the first time: only the watcher reports those, since
      // at startup every file is unseen and arrives from a transform. The analyzer re-resolves
      // module specifiers and re-reads the tsconfig's file list only for a file it's told was
      // created, and updateFileContent can't tell it that — by the time the watcher reports a new
      // file it's already on disk, so the analyzer takes it for an ordinary change.
      const created = unseen && origin === 'watcher';
      const invalidated = created
        ? await this.analyzer.invalidateFiles([{filePath: file, updateType: FileUpdateType.Created}])
        : [];
      invalidated.push(...(await this.analyzer.updateFileContent([{filePath: file, content}])));
      this.overlaid.add(file);
      if (created) {
        invalidated.push(...(await this.resendImporters(file)));
      }
      return {stale: this.dropStale(file, invalidated), previous};
    });
  }

  /**
   * Tells the analyzer a file was deleted, and resolves to the TypeScript files whose output may
   * have changed: for a `.ts` file its importers, for a template the component that uses it.
   *
   * update() can't say this. The analyzer keeps every file it's sent in an in-memory overlay
   * that's never dropped, so it would go on compiling against the deleted content.
   * invalidateFiles drops the overlay, and the analyzer then finds the file gone from disk.
   */
  remove(file: string): Promise<string[]> {
    this.edited.set(file, performance.now());
    return this.enqueue(async () => {
      this.known.delete(file);
      const invalidated = await this.analyzer.invalidateFiles([{filePath: file, updateType: FileUpdateType.Deleted}]);
      this.overlaid.delete(file);
      const importers = invalidated.map((f) => path.resolve(f)).filter((f) => f !== file);
      if (importers.length > 0) {
        this.importersOfRemoved.set(file, importers);
      }
      return this.dropStale(file, invalidated);
    });
  }

  /**
   * Re-sends, unchanged, the content of the files the analyzer reported stale when `file` was
   * deleted, and resolves to what that made stale.
   *
   * Deleting a file drops the edge from each importer to it, so when the file comes back the
   * analyzer has nothing to connect them: it reports only the file itself as stale and leaves
   * every importer analyzed as it was, failed resolution and all. Sending an importer's content
   * is the only way to ask for it to be analyzed again. The content is what the analyzer already
   * has, so this costs one analysis per importer and changes nothing else.
   */
  private async resendImporters(file: string): Promise<string[]> {
    const importers = this.importersOfRemoved.get(file);
    this.importersOfRemoved.delete(file);
    if (!importers) {
      return [];
    }
    const updates: {filePath: string; content: string}[] = [];
    for (const importer of importers) {
      const content = this.known.get(importer) ?? (await fs.readFile(importer, 'utf8').catch(() => undefined));
      if (content !== undefined) {
        updates.push({filePath: importer, content});
        this.overlaid.add(importer);
      }
    }
    return updates.length > 0 ? this.analyzer.updateFileContent(updates) : [];
  }

  /**
   * Whether a transform's code may be older than the watcher's last edit to the file: Vite read
   * it before the edit, or nobody said when, and it isn't what's on disk now.
   */
  private async predatesEdit(file: string, code: string, readAt: number | undefined): Promise<boolean> {
    const editedAt = this.edited.get(file);
    if (editedAt === undefined || (readAt !== undefined && readAt > editedAt)) {
      return false;
    }
    return (await fs.readFile(file, 'utf8').catch(() => undefined)) !== code;
  }

  /** Runs analyzer updates one at a time, in call order. */
  private enqueue<T>(update: () => Promise<T>): Promise<T> {
    const run = this.updates.then(update);
    this.updates = run.catch(() => {});
    return run;
  }

  /**
   * Drops the analyzer's stale files from ngp's caches, and returns the TypeScript ones.
   * applyInvalidations clears both of ngp's per-file caches, the analysis and the analyzer
   * metadata it keeps since 22.3.0-rc.0; clearing only the first leaves type-check blocks
   * generated from the file as it was.
   */
  private dropStale(file: string, invalidated: string[]): string[] {
    const stale = invalidated.filter((f) => f.endsWith('.ts')).map((f) => path.resolve(f));
    const dropped = [...stale, file];
    this.hybrid.applyInvalidations([], dropped);
    this.typeCheckHybrid.applyInvalidations([], dropped);
    for (const f of dropped) {
      this.tcbs.delete(f);
    }
    return stale;
  }

  /**
   * The type-check block of each file that has one, generated only for files that changed since
   * the last call. Most of a block's work is synchronous even though ngp's call is async, so this
   * yields to the event loop between files to keep transforms flowing.
   */
  async typeCheckBlocks(files: Iterable<string>): Promise<Map<string, string>> {
    await this.updates;
    const blocks = new Map<string, string>();
    for (const file of files) {
      let tcb = this.tcbs.get(file);
      if (tcb === undefined) {
        await new Promise((resolve) => setImmediate(resolve));
        tcb = await this.typeCheckHybrid.getTcbForFile(file);
        this.tcbs.set(file, tcb);
        // The block is kept in `tcbs`; what ngp bound to make it isn't.
        releaseBindings(this.typeCheckHybrid, [file]);
      }
      if (tcb) {
        blocks.set(file, tcb);
      }
    }
    return blocks;
  }

  /**
   * Called with each file the analyzer answers for. A single compile can ask about hundreds:
   * ngp reads the template of every component in scope. So evictions run between those answers
   * too, not only between compiles.
   */
  noteAnswer(file: string): void {
    this.answered.add(file);
    this.evictIfDue();
  }

  /** Queues `evict` once the analyzer has answered for `evictAfter` files since the last one. */
  private evictIfDue(): void {
    if (this.evicting || this.answered.size < this.evictAfter) {
      return;
    }
    this.evicting = true;
    // A failed eviction only leaves memory where it was; the next one tries again.
    void this.enqueue(() => this.evict())
      .catch(() => {})
      .finally(() => {
        this.evicting = false;
      });
  }

  /**
   * Drops the analyzer's cached answers for the files it answered for since the last eviction.
   *
   * The native analyzer keeps the metadata it computed for every file it's asked about, scope and
   * all, for as long as it runs: about 8 MB a file on ThingsBoard, whose login page loads 1,400
   * modules. ngp has no call that drops only that cache. Telling the analyzer each file changed
   * does, and costs one analysis for each file asked about again. The content stays the same, so
   * whatever the analyzer reports stale is left alone.
   *
   * It also drops the content the analyzer was sent for a file and reads it from disk again, so
   * files in `overlaid` are left out. A file saved since the analyzer last read it, whose edit
   * the watcher hasn't reported yet, would now be read in its new form, ahead of the plugin: its
   * importers would never be told it changed. So each such file gets the content the plugin last
   * sent back, and the watcher's report then goes through `update` as usual.
   */
  private async evict(): Promise<void> {
    const files = [...this.answered].filter((f) => !this.overlaid.has(f));
    this.answered.clear();
    if (files.length === 0) {
      return;
    }
    await this.analyzer.invalidateFiles(files.map((filePath) => ({filePath, updateType: FileUpdateType.Changed})));
    // Read synchronously: the native analyzer's requests run on libuv's thread pool too, and an
    // async read waits behind every one of them, seconds at a time in a large app.
    const restore = files.flatMap((filePath) => {
      const content = this.known.get(filePath);
      return content === undefined || readIfExists(filePath) === content ? [] : [{filePath, content}];
    });
    if (restore.length > 0) {
      await this.analyzer.updateFileContent(restore);
      for (const {filePath} of restore) {
        this.overlaid.add(filePath);
      }
    }
  }

  /** Every file the analyzer has been sent, by a transform or an edit. */
  knownFiles(): string[] {
    return [...this.known.keys()];
  }

  /** The component file for an external template, or null if no component uses it. */
  async componentForTemplate(templateFile: string): Promise<string | null> {
    const result = await this.analyzer.getTsFileForTemplate(templateFile);
    return result?.[0] ? path.resolve(result[0].tsFilePath) : null;
  }

  /**
   * Update modules for the components in `tsFile` that use `templateFile` as their external
   * template. Resolves to an empty list when no component in the file uses it.
   */
  async hmrUpdates(tsFile: string, templateFile: string): Promise<HmrUpdate[]> {
    await this.updates;
    const metadata = await this.analyzer.getMetadataForFile(tsFile);
    const classes = (metadata?.classes ?? []).filter((cls) => {
      const template = cls.component?.templateUrl?.resolvedPath;
      return template && path.resolve(template) === templateFile;
    });
    return (await this.emitUpdates(tsFile, classes.map((cls) => cls.className))) ?? [];
  }

  /**
   * Update modules for an edit to a component's `.ts` file that only changed inline `template` or
   * `styles` values: one per component whose values changed, and none when no component's did.
   * Resolves to null when the edit changed anything else, which needs a page reload. `previous`
   * is the file's content before the edit, as `update` returned it.
   */
  async inlineHmrUpdates(tsFile: string, previous: string, current: string): Promise<HmrUpdate[] | null> {
    await this.updates;
    const metadata = await this.analyzer.getMetadataForFile(tsFile);
    const components = new Set((metadata?.classes ?? []).filter((cls) => cls.component).map((cls) => cls.className));
    const changed = hmrCandidates(tsFile, previous, current, (name) => components.has(name));
    return changed && this.emitUpdates(tsFile, changed);
  }

  /** Resolves to null if ngp has no update module for one of the classes. */
  private async emitUpdates(tsFile: string, classNames: (string | undefined)[]): Promise<HmrUpdate[] | null> {
    const updates: HmrUpdate[] = [];
    for (const className of classNames) {
      const code = className && (await this.hybrid.emitHmrUpdateModule(tsFile, className));
      if (!code) {
        return null;
      }
      updates.push({id: this.componentId(tsFile, className), code});
    }
    return updates;
  }

  /** Each component's ViewEncapsulation in `tsFile`, by class name. */
  async encapsulations(tsFile: string): Promise<Map<string, number>> {
    await this.updates;
    const metadata = await this.analyzer.getMetadataForFile(tsFile);
    const result = new Map<string, number>();
    for (const cls of metadata?.classes ?? []) {
      if (cls.className && cls.component) {
        result.set(cls.className, cls.component.encapsulation ?? 0);
      }
    }
    return result;
  }

  /**
   * Each component stylesheet in `tsFile`: one per `styleUrl` file, with its path, and one per
   * inline style, with its size in bytes as written. ngp compiles inline styles itself, so they
   * reach the bundle as written. `styleUrl` files go through Vite's CSS pipeline.
   */
  async componentStyles(tsFile: string): Promise<ComponentStyle[]> {
    await this.updates;
    const metadata = await this.analyzer.getMetadataForFile(tsFile);
    const styles: ComponentStyle[] = [];
    for (const cls of metadata?.classes ?? []) {
      for (const url of cls.component?.styleUrls ?? []) {
        styles.push({label: this.relative(url.resolvedPath), file: path.resolve(url.resolvedPath)});
      }
      cls.component?.styles?.forEach((css, i) => {
        styles.push({label: `${this.relative(tsFile)} (${cls.className} inline style ${i + 1})`, size: Buffer.byteLength(css)});
      });
    }
    return styles;
  }

  private relative(file: string): string {
    return path.relative(this.rootDir, file).split(path.sep).join('/');
  }

  /**
   * Angular's HMR id for a component: `encodeURIComponent('<path>@<ClassName>')`, the same id
   * the compiled component's HMR initializer listens for. The path is relative to rootDir for a
   * file inside it and the file's own path for one outside, such as a library next to the app in
   * a monorepo: that is how ngp's `getHmrFilePath` picks it, as ngtsc does.
   */
  componentId(tsFile: string, className: string): string {
    const relative = this.relative(tsFile);
    const file = relative.startsWith('..') || path.isAbsolute(relative) ? tsFile : relative;
    return encodeURIComponent(`${file}@${className}`);
  }

  close(): void {
    this.analyzer.close();
  }
}

function readIfExists(file: string): string | undefined {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return undefined;
  }
}

/** The part of ngp's per-file cache `releaseBindings` drops. Not in ngp's API: see there. */
interface FileAnalysis {
  preparedTcbData?: unknown;
  tcb?: unknown;
}

/**
 * Drops what `hybrid` bound to compile or type-check `files`, and keeps the rest.
 *
 * To compile a file, ngp binds each template against its scope, and keeps the result, with a copy
 * of every directive in scope, until the file is invalidated: 2.7 MB a file in a 600-declaration
 * scope. Nothing reads it again before the file's next compile, which binds afresh, as ngp's
 * incremental mode is off. The same cache holds the file's parsed templates, which ngp reads
 * whenever another component has this one in scope: `applyInvalidations` would drop them too, and
 * each would cost a metadata request to get back, 20 ms on ThingsBoard. So this clears only the
 * bindings, through a field ngp's API doesn't offer, and falls back to `applyInvalidations` if a
 * later ngp doesn't have it.
 */
export function releaseBindings(hybrid: HybridCompiler, files: string[]): void {
  const cache = (hybrid as {fileCache?: unknown}).fileCache;
  if (!(cache instanceof Map)) {
    hybrid.applyInvalidations([], files);
    return;
  }
  for (const file of files) {
    const analysis = cache.get(file) as FileAnalysis | undefined;
    if (analysis) {
      analysis.preparedTcbData = undefined;
      analysis.tcb = undefined;
    }
  }
}

/** NG8001 to NG8004: unknown element, property, reference target and pipe. */
const SCOPE_ERRORS = new Set([8001, 8002, 8003, 8004]);
/** NG8008: a required input left out. */
const MISSING_REQUIRED_INPUTS = 8008;
/** A spec file, by Vitest's default `include` pattern. */
const SPEC_FILE = /\.(?:spec|test)\.[cm]?[jt]sx?$/;

/**
 * `diagnostics` without the errors TestBed resolves at runtime, which compiling one file can't
 * see (`test.runtimeScopes`):
 *
 * - NG8001 to NG8004 in a non-standalone component, which gets its scope from an NgModule or from
 *   `TestBed.configureTestingModule({declarations})`, or in a component declared in a spec file,
 *   which often gets its imports from `TestBed.overrideComponent`;
 * - NG8008 in a component declared in a spec file, a test host whose template the spec overrides.
 *   JIT never checked required inputs.
 *
 * A diagnostic belongs to the component whose inline template contains it, or whose `templateUrl`
 * is the diagnostic's file. One that belongs to no component is kept. Everything else is kept too:
 * TestBed still throws at runtime for what's really missing, or logs it for an unknown element.
 */
export function dropRuntimeScoped(diagnostics: NgpDiagnostic[], file: string, metadata: FileMetadata): NgpDiagnostic[] {
  const inSpec = SPEC_FILE.test(file);
  return diagnostics.filter((d) => {
    const scope = SCOPE_ERRORS.has(d.code);
    if (!scope && d.code !== MISSING_REQUIRED_INPUTS) {
      return true;
    }
    const component = owner(d, file, metadata);
    if (!component) {
      return true;
    }
    if (inSpec) {
      return false;
    }
    return !(scope && component.standalone === false);
  });
}

/** The component a template diagnostic is in, from its inline template's span or its templateUrl. */
function owner(d: NgpDiagnostic, file: string, metadata: FileMetadata): NonNullable<ClassMetadata['component']> | undefined {
  for (const cls of metadata?.classes ?? []) {
    const component = cls.component;
    if (!component) {
      continue;
    }
    if (d.filePath && d.filePath !== file) {
      if (component.templateUrl?.resolvedPath === d.filePath) {
        return component;
      }
    } else if (d.span && component.templateSpan && d.span.start >= component.templateSpan.start && d.span.end <= component.templateSpan.end) {
      return component;
    }
  }
  return undefined;
}
