import {existsSync, mkdirSync, readFileSync, statSync, writeFileSync} from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import {contentSlots} from './content-slots.js';
import {diskNow} from './disk-clock.js';
import {hmrCandidates} from './hmr-candidates.js';
import {
  FileUpdateType,
  loadNgp,
  nativeBindingPath,
  type AnalysisResult,
  type Analyzer,
  type ClassMetadata,
  type DeclaringNgModule,
  type Engine,
  type HybridCompiler,
  type NgpDiagnostic,
  type ScopeDeclaration,
  type StylesheetContext,
  type ScannedImport,
} from './ngp-api.js';
import {KeepWhenQuiet, MAX_WAIT_MS, QUIET_MS} from './keep-when-quiet.js';
import {contentHash, type KeptOutput} from './kept-program.js';
import {KeptBlocks} from './kept-blocks.js';
import {KeptSession, type KeptModule, type SessionOutput} from './kept-session.js';
import {canServeFromShared, openSharedAnalyzer, type SharedAnalyzer} from './shared-analyzer.js';
import {StartThreads} from './start-threads.js';
import {stableJson, toolchainId, type OutputCache} from './output-cache.js';
import {analyzeWhatsAsked, readProgram, type ReadingProgram} from './program-files.js';
import {classKey, setScopesCode, type ModuleScope} from './remote-scopes.js';
import {blankHmrInitializers} from './static-defer.js';
import {seeTroubleshooting} from './troubleshooting.js';
import {Tsconfig} from './tsconfig.js';
import type {ServerActivity} from './type-check.js';
import {enginePaths, vitePath, withWindowsPaths} from './windows-paths.js';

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
  /** What reads it, when something else reads it too. */
  config?: Pick<Tsconfig, 'options'>;
  /**
   * The folder ngp writes paths in compiled code relative to (`workspaceRoot`). Default: the
   * tsconfig's folder.
   */
  rootDir?: string;
  /** The tsconfig the analyzer reads. See writeEntryTsconfig for why it can differ. */
  analyzerTsconfig: string;
  /**
   * Emit component HMR code, as the CLI's dev server does. An NgModule's file then sets the scope
   * of the components it declares: see remote-scopes.ts.
   */
  enableHmr: boolean;
  /**
   * Every module is compiled once and the process exits, as in `vite build` without `--watch`:
   * ngp then skips the bookkeeping it keeps for rebuilds.
   */
  oneShot?: boolean;
  /**
   * Start analyzing the whole program on the analyzer's threads as soon as the compiler exists,
   * beside the transforms. For a build on the native engine: see `analyzeAhead`.
   */
  analyzeAhead?: boolean;
  /**
   * For a compiler that's asked about a few files of the program, a dev server's or Vitest's:
   * analyze those, not all of them, with the same results. The path is of a file to keep between
   * runs. Only on the native engine: see program-files.ts.
   */
  programRecord?: string;
  /** The program that `programRecord` stands for, when something else has read it already. */
  program?: ReadingProgram;
  /**
   * Generate a source map with each module, which is the default. Off for a build that won't emit
   * source maps: nothing reads them there, and a module's `map` is then the empty string.
   */
  sourceMaps?: boolean;
  /**
   * File replacements, from replaced file to replacement, as absolute paths. The analyzer reads
   * each replacement's content as the replaced file's, before it compiles anything.
   */
  fileReplacements?: Map<string, string>;
  /** The id of an analyzer another thread opened, for this compiler to use: see compile-pool.ts. */
  sharedAnalyzer?: number;
  /** Compiled output kept between runs. */
  cache?: OutputCache;
  /** What a module's code follows from before this plugin has it: the app's other plugins. */
  setup?: string;
  /**
   * Files that turn out to be compiled from something else than there is: from what another plugin made
   * of a module for the last server, when it makes something else of it now, or see `confirm`.
   */
  onFoundStale?: (files: string[], reason: 'guess' | 'burst') => void;
  /** A dev server's requests and compiles. New output is then stored when there are none: see `KeepWhenQuiet`. */
  activity?: ServerActivity;
  /** Compile on these until the first page is there, if nothing is kept: see start-threads.ts. */
  startThreads?: StartThreads;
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
   * Compiles each inline style before ngp scopes it (`inlineStyleLanguage`, `processInlineCss`).
   * Without it, inline styles reach ngp as written: the plugin leaves it out only for plain CSS
   * with `processInlineCss: false`.
   */
  preprocessInlineStyle?: InlineStylePreprocessor;
  /**
   * Compile a library: partial declarations (`ɵɵngDeclareComponent` and the rest) that the
   * consumer's build links, with each `styleUrl` file compiled by `stylesheet` and written into
   * its component. See library.ts.
   */
  library?: {stylesheet: StylesheetPreprocessor};
}

/** Resolves to a `styleUrl` file's CSS, and the files it read to get there, such as Sass partials. */
export type StylesheetPreprocessor = (code: string, file: string) => Promise<{css: string; dependencies: string[]}>;

/** One entry of a component's `styles`, as written. */
export interface InlineStyle {
  css: string;
  /** The component's file, which relative imports in the style resolve from. */
  file: string;
  className: string;
  /** Its place in `styles`, from 0. */
  index: number;
}

/** Resolves to an inline style's CSS, and the files it read to get there, such as Sass partials. */
export type InlineStylePreprocessor = (style: InlineStyle) => Promise<{css: string; dependencies: string[]}>;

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

/** A component stylesheet: a `styleUrl` file, or an inline style and its size once compiled. */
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
  /**
   * The files the module's inline styles read when they were compiled, such as Sass partials.
   * Vite never loads them either. Empty without `preprocessInlineStyle`. In a library build, also
   * what the module's `styleUrl` files read.
   */
  styleDependencies?: string[];
  /**
   * In a library build, the `styleUrl` files of the module's components. ngp reads them itself
   * there, as it reads a template. Empty in an app, where each is a module of Vite's.
   */
  stylesheets?: string[];
}

/** A module that a thread of its own compiled for the dev server: see start-threads.ts. */
export interface ApartModule {
  result: TransformResult | null;
  block: string | null;
}

/** A file that's type-checked and not compiled. */
export interface CheckedFile {
  file: string;
  /** Its components' external templates. */
  templates: string[];
  /** Where its type-check block was written, or null when it has none. */
  block: string | null;
}

/** One module compiled from disk, and what the rest of a build asks about it. */
export interface CompiledModule {
  /** The content it was compiled from. Null once a build is done with the code, and for a kept one. */
  content: string | null;
  /** For one an earlier build compiled, `contentHash` of that content (kept-program.ts). */
  contentHash?: string;
  /** Its entry in the output cache. */
  key?: string;
  /** Every file but the module's own that its output is known to depend on. */
  resources?: string[];
  /** Null when ngp left it unchanged. */
  result: TransformResult | null;
  /** Whether its type-check block is on disk. */
  wroteBlock: boolean;
  encapsulations: Map<string, number>;
  componentStyles: ComponentStyle[];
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
  /**
   * The modules `hybrid` compiled in a one-shot build, by the path Vite names them by. It holds
   * the type-check block of each: `processFile` generates one to report the template's errors.
   */
  private readonly compiled = new Set<string>();
  /**
   * What each module was last compiled from, and whether that went without diagnostics. Only where
   * a page is served, by an analyzer that takes `analyzeFiles`. See `affected`.
   */
  private readonly compiledFrom = new Map<string, {metadata: FileMetadata; clean: boolean; scopes: string; edit: number; block: string | null | undefined}>();
  /** When an edit last dropped what's known of a file, by `edits`. */
  private readonly droppedAt = new Map<string, number>();
  /** Counts the edits, for `affected` to tell when another came in. */
  private edits = 0;
  /** See slotsOf. Emptied by every edit: a template's owner isn't always reported with it. */
  private readonly slots = new Map<string, Promise<{tags: string; templates: string[]}>>();
  /** When the analyzer may have begun to read files, by `Date.now()`. */
  private openedAt = Date.now();
  /**
   * What was made stale and isn't compiled again for it, until it is. These go with the next reports,
   * whatever files those are for: until the analyzer is asked about one of them again, it doesn't say
   * when a later edit changes it. They come from two places:
   *
   * - A transform that brings an edit, when the browser is faster than the watcher, or code that
   *   another plugin changed. It has nobody to tell.
   * - An edit that the page got in place: see `keep`.
   */
  private readonly untold = new Set<string>();
  /** Those of `untold` that only an edit in place left. */
  private readonly leftInPlace = new Set<string>();
  /** What Vite has asked for, and so what a page can have. */
  private readonly asked = new Set<string>();
  /** The transforms that are compiling a module. */
  private readonly compiling = new Set<Compiling>();
  /** The modules the analyzer has as another plugin left them for the last server, until this one has them too. */
  private readonly guessed = new Set<string>();
  private onFoundStale: CompilerOptions['onFoundStale'];
  /** The text that a transform last brought of each file whose own is another: some plugin rewrites those. */
  private readonly altered = new Map<string, string>();
  /** What's asked of it then fails. */
  isClosed = false;
  /** What the analyzer reported stale for each deleted file, to re-send when the file comes back. */
  private readonly importersOfRemoved = new Map<string, string[]>();
  /** The files whose edits were reported right after one another, as they are from a `git switch`. See `confirm`. */
  private readonly burst = {files: new Set<string>(), hasNewFiles: false, hasNgModule: false, isConfirmed: false, endedAt: -Infinity, timer: undefined as NodeJS.Timeout | undefined};
  /** The files with an edit from the watcher in the queue behind the one that's being handled, and how many each has. */
  private readonly waiting = new Map<string, number>();
  /** The files whose edits left a part of `dropChanged` to the last one in the queue. */
  private readonly owing = new Set<string>();
  /**
   * The metadata, by `stableJson`, of each module that's being compiled, and of each one that was
   * last compiled with a diagnostic or without all it imports (`isResolved`). See nowDifferent.
   */
  private readonly unsettled = new Map<string, string>();
  /**
   * The files each component's inline styles read when they were last compiled, by component file
   * and class name. Only components whose styles read any are listed.
   */
  private readonly styleDependencies = new Map<string, Map<string, string[]>>();
  /**
   * For an NgModule's file, a file with a component it declares, which is where its scope is read
   * from: the first place `moduleScope` looks. Empty without HMR.
   */
  private readonly scopeSources = new Map<string, string>();

  /** What ngp holds of each module that `compileFromDisk` compiled. */
  private readonly held = new HeldModules((files) => {
    this.hybrid.applyInvalidations([], files);
    this.typeCheckHybrid.applyInvalidations([], files);
  });

  private constructor(
    private readonly analyzer: Analyzer,
    private readonly hybrid: HybridCompiler,
    /**
     * Generates the type-check blocks `hybrid` hasn't: those of a file nothing has asked for, of one
     * an edit made stale, and in a one-shot build of a module read from the output cache. It shares
     * the analyzer, without the compiled inline styles: a block has no styles in it. See
     * typeCheckBlocks.
     */
    private readonly typeCheckHybrid: HybridCompiler,
    private readonly rootDir: string,
    private readonly replaced: ReadonlySet<string>,
    private readonly cache: OutputCache | null,
    /** What every cached output of this compiler depends on, besides the module. See cacheKey. */
    private readonly cacheIdentity: string,
    private readonly runtimeScopes: boolean,
    private readonly staticDefer: boolean,
    /** A build that compiles each module once and exits. See CompilerOptions.oneShot. */
    private readonly oneShot: boolean,
    private readonly sourceMaps: boolean,
    private readonly preprocessInlineStyle: InlineStylePreprocessor | null,
    /**
     * With HMR: the components an NgModule declares, as ngp keys them. ngp compiles them, and
     * their update modules, without `dependencies`. Null when the compiler emits no HMR code.
     */
    private readonly remoteScoped: Set<string> | null,
    /**
     * In a library build: the files each `styleUrl` stylesheet read when it was last compiled,
     * such as Sass partials, by component file and stylesheet. Null in an app.
     */
    private readonly stylesheetReads: Map<string, Map<string, string[]>> | null,
    /** In a dev server. */
    private readonly activity: ServerActivity | null,
    /** Whether the cache may hold output of this compiler's. */
    private readonly looksUp: boolean,
    /** Written with what's kept for the next dev server, which then starts no threads. */
    startKey: string | null,
  ) {
    this.keeper =
      cache && activity && startKey
        ? new KeepWhenQuiet<Compile>(
            cache,
            activity,
            async ({file, code, metadata, key}, read) => key ?? this.cacheKey(file, code, metadata, read),
            [cache.key([cacheIdentity, 'kept']), startKey],
            (compile, key, at) => this.noteForNext(compile, key, at),
            async () => this.session?.save(this.rewritten),
          )
        : null;
  }

  private readonly keeper: KeepWhenQuiet<Compile> | null;
  /** The modules an earlier dev server served. Null in a build, and without an engine that can tell what they follow from. */
  private session: KeptSession | null = null;
  /**
   * The code of each module that came otherwise than its file has it, or than the last server had it.
   * Null for one that was edited since: it may have been made of either version.
   */
  private readonly rewritten = new Map<string, string | null>();
  /** The type-check blocks it had. Null with `session`. */
  private blocks: KeptBlocks | null = null;
  /** The external templates of each file in `tcbs`. */
  private readonly templates = new Map<string, string[]>();

  /**
   * The pass `analyzeAhead` started: resolves to the number of files it analyzed, 0 when none was
   * started or it failed. Only `update` waits for it.
   */
  analyzedAhead: Promise<number> = Promise.resolve(0);

  static async create(options: CompilerOptions): Promise<NgpCompiler> {
    const started = options.cache && options.activity ? diskNow(options.cache.dir) : Date.now();
    // Before anything else: the engine reads it while Node loads Angular's compiler.
    const program =
      options.program ??
      (options.programRecord && options.engine === 'native'
        ? // Only what `KeptSession` is made for asks for the closures.
          readProgram(nativeBindingPath(options.toolchainDir), options.analyzerTsconfig, options.programRecord, {
            needsClosures: Boolean(options.cache && options.activity && !options.library),
            // `open` tells the analyzer about each replacement as an edit.
            isEdited: Boolean(options.fileReplacements?.size),
          })
        : null);
    const opened: {shared?: SharedAnalyzer} = {};
    try {
      return await NgpCompiler.open(options, program, started, opened);
    } catch (error) {
      program?.files.close();
      options.startThreads?.close();
      // The engine keeps it, and the program with it, until it's closed.
      void opened.shared?.close();
      throw error;
    }
  }

  /** Puts an analyzer that's shared with threads, and that it opened itself, in `own`. */
  private static async open(options: CompilerOptions, program: ReadingProgram | null, started: number, own: {shared?: SharedAnalyzer}): Promise<NgpCompiler> {
    const {api, binding} = await loadNgp(options.toolchainDir, options.engine);
    // ngp keeps `@defer` dependencies static only in HMR mode.
    const enableHmr = options.enableHmr || options.staticDefer === true;
    const startKey = options.cache?.key(['start', options.analyzerTsconfig, enableHmr]);
    // With nothing kept, the first page has to wait for all it shows to be compiled.
    const threads =
      options.startThreads?.canStart && program && canServeFromShared(binding.nativeBinding!) && !(startKey && (await options.cache!.has(startKey)))
        ? options.startThreads
        : null;
    const sharedAnalyzer = threads ? {tsconfigPath: options.analyzerTsconfig, optimize: true, enableHmr} : options.sharedAnalyzer;
    const opened = sharedAnalyzer === undefined ? null : (openSharedAnalyzer(binding.nativeBinding!, sharedAnalyzer) as SharedAnalyzer & Analyzer);
    if (threads) {
      own.shared = opened!;
      const {config: _c, cache: _, preprocessInlineStyle, activity: _a, program: _p, programRecord: _r, fileReplacements: _f, startThreads: _s, onFoundStale: _g, ...rest} = options;
      threads.start({analyzer: opened!.id, options: {...rest, oneShot: true}, cache: null}, preprocessInlineStyle);
    }
    const [engineAnalyzer, ngOptions] = await Promise.all([
      opened ??
        api.createAnalyzer(options.analyzerTsconfig, {
          optimize: true,
          enableHmr,
          backend: options.engine,
          ...binding,
        }),
      (options.config ?? new Tsconfig(options.tsconfig)).options(),
    ]);
    threads?.configure(ngOptions);
    // On Windows the engine and Vite spell a file's path differently: see windows-paths.ts.
    const spelled = process.platform === 'win32' && !opened ? withWindowsPaths(engineAnalyzer, enginePaths(binding.nativeBinding)) : engineAnalyzer;
    const analyzer = program ? analyzeWhatsAsked(spelled, program, ngOptions) : spelled;
    const rootDir = options.rootDir ?? path.dirname(options.tsconfig);
    // No tsconfigPath: with one, ngp rewrites .ngdiag.json after every chunk.
    const library = options.library;
    const stylesheetReads = library ? new Map<string, Map<string, string[]>>() : null;
    const hybridOptions = {
      optimize: true,
      // Partial mode keeps `optimize`: ngp still resolves each template's dependencies and
      // generates its type-check block, and only the emitted definitions change.
      ...(library ? {compilationMode: 'partial' as const} : {}),
      tcbConfig: api.buildTypeCheckingConfig(ngOptions, false),
      rootDir,
      supportJitMode: ngOptions['supportJitMode'] !== false,
      enableHmr,
      // An app's stylesheets go through Vite's CSS pipeline instead: see styles.ts. A library's
      // have to be in the component, since the package ships no stylesheet for a runtime to load.
      externalRuntimeStyles: !library,
      ...(library
        ? {
            // ngp reads each `styleUrl` file itself and asks for its CSS here. Inline styles and a
            // template's <style> blocks pass through: `preprocessInlineStyle` compiles the first
            // before ngp sees them, and the second are plain CSS, as in an app.
            transformStylesheet: async (code: string, context: StylesheetContext) => {
              if (context.origin !== 'external' || context.idKind === 'virtual') {
                return null;
              }
              const {css, dependencies} = await library.stylesheet(code, context.id);
              // ngp does nothing with `dependencies` that the plugin can ask it for, so they're
              // kept here: a build that watches has to watch them too.
              const owner = vitePath(context.containingFile);
              stylesheetReads!.set(owner, (stylesheetReads!.get(owner) ?? new Map<string, string[]>()).set(vitePath(context.id), dependencies.map(vitePath)));
              return {code: css, dependencies};
            },
          }
        : {}),
      // The i18n options ngc reads from angularCompilerOptions. They change the message ids in the
      // `$localize` calls ngp emits, so they have to match what the translation files were made with.
      enableI18nLegacyMessageIdFormat: ngOptions['enableI18nLegacyMessageIdFormat'] as boolean | undefined,
      i18nNormalizeLineEndingsInICUs: ngOptions['i18nNormalizeLineEndingsInICUs'] as boolean | undefined,
      i18nUseExternalIds: ngOptions['i18nUseExternalIds'] as boolean | undefined,
    };
    // ngp asks the analyzer for a file's metadata and compiles the `styles` it finds there, in a
    // module and in an HMR update alike. So the analyzer it's given answers with each inline style
    // already compiled to CSS. `compiler` exists by the time ngp asks.
    let compiler: NgpCompiler | undefined;
    const answering = (getMetadataForFile: Analyzer['getMetadataForFile']): Analyzer =>
      new Proxy(analyzer, {
        get(target, key) {
          if (key === 'getMetadataForFile') {
            return getMetadataForFile;
          }
          const member = Reflect.get(target, key, target) as unknown;
          return typeof member === 'function' ? member.bind(target) : member;
        },
      });
    // The file a compile is for comes with its metadata. What ngp asks for here is the components
    // its template can use, each once, for the `<ng-content>` in their templates. A shared analyzer
    // can answer that without each one's own scope, a megabyte in a large app of NgModules.
    const shared = options.sharedAnalyzer === undefined ? null : (analyzer as unknown as SharedAnalyzer);
    const late = async (file: string, styled: (metadata: FileMetadata) => Promise<FileMetadata>) => {
      const metadata = await styled(await shared!.getMetadataWithoutScopes(file));
      return metadata && shared!.readScopesLate(file, metadata);
    };
    const unstyledAnalyzer = shared ? answering((file) => late(file, async (metadata) => metadata)) : analyzer;
    const checkedAnalyzer = shared
      ? unstyledAnalyzer
      : answering(async (file) => {
          const metadata = await analyzer.getMetadataForFile(file);
          compiler!.templates.set(vitePath(file), templateFilesOf(metadata));
          return metadata;
        });
    const styledAnalyzer = options.preprocessInlineStyle
      ? answering((file) => (shared ? late(file, (metadata) => compiler!.withCompiledStyles(file, metadata)) : compiler!.metadata(file)))
      : unstyledAnalyzer;
    // ngp keeps, for a session of rebuilds, a fingerprint of every file's inputs and every file's
    // processed output, to reuse what an edit didn't touch. A build compiles each module once and
    // exits, so there it's a hash over every file and its dependencies, and the whole app's output
    // held until the end, for nothing. Not part of `hybridOptions`: the output is the same either
    // way, so the output cache's key shouldn't change with it.
    const session = options.oneShot ? {incremental: false} : {};
    const hybrid = new api.HybridCompiler(styledAnalyzer, {...hybridOptions, ...session});
    // A mistyped `extendedDiagnostics` check or category, or `extendedDiagnostics` next to
    // `strictTemplates: false`. ngc reports these and compiles nothing; ngp compiles on but turns
    // every extended diagnostic off, which would hide the lot without a word. Fail as ngc does.
    if (hybrid.optionDiagnostics.length > 0) {
      void analyzer.close();
      throw new Error(hybrid.optionDiagnostics.map((d) => `NG${d.code}: ${d.messageText}`).join('\n\n') + seeTroubleshooting('angular-compiler-options'));
    }
    // On the analyzer as it is: a type-check block has no styles in it, and the check covers every
    // file of the program, most of which the page never asks for. `preserveWhitespaces` dates from
    // when ngp built a block from the compile's own parse, which collapses whitespace and so put
    // every span after a collapsed run too early. It builds one from `diagNodes` now, either way.
    const typeCheckHybrid = new api.HybridCompiler(checkedAnalyzer, {...hybridOptions, ...session, enableHmr: false, preserveWhitespaces: true});
    // Not under `staticDefer`, which compiles in HMR mode for another reason and runs no HMR.
    const remoteScoped = options.enableHmr ? new Set<string>() : null;
    if (remoteScoped) {
      hybrid.remoteScopedClasses = remoteScoped;
    }
    // The thread that opened a shared analyzer gave it these.
    const replacements = (options.sharedAnalyzer === undefined && options.fileReplacements) || new Map<string, string>();
    // The ngp build, the engine, and every option that reaches ngp. `tcbConfig` is left out of
    // `hybrid` because it follows from the compiler options below. The root stays in: ngp writes
    // paths relative to it into the code.
    const cacheIdentity = options.cache
      ? JSON.stringify({
          toolchain: toolchainId(options.toolchainDir),
          engine: options.engine,
          staticDefer: options.staticDefer === true,
          // An entry holds the module's map, so one written without can't serve a build with.
          // Left out when on, so the entries written before the option existed still hit.
          ...(options.sourceMaps === false ? {sourceMaps: false} : {}),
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
      options.oneShot === true,
      options.sourceMaps !== false,
      options.preprocessInlineStyle ?? null,
      remoteScoped,
      stylesheetReads,
      options.activity ?? null,
      // A dev server's first start, or its first with this version, finds nothing. Making the key of
      // every module to learn that takes longer than some of the compiles.
      !options.cache || !options.activity || (await options.cache.has(options.cache.key([cacheIdentity, 'kept']))),
      startKey ?? null,
    );
    compiler.openedAt = started;
    compiler.onFoundStale = options.onFoundStale;
    // The analyzer follows imports on disk, so it would read the replaced file. Giving it the
    // replacement's content under the replaced file's path makes every file that imports it, and
    // every decorator that reads a value from it, compile against the replacement.
    for (const [file, replacement] of replacements) {
      await compiler.update(file, await fs.readFile(replacement, 'utf8'), 'watcher');
    }
    compiler.endBurst();
    const {closures, hashFiles, changedSince} = analyzer;
    // The hashes are of the files on disk, and only a source is hashed as it was replaced.
    const replacesResource = [...replacements.keys()].some(isResource);
    const keepsSession = compiler.keeper && !library && !replacesResource && closures && hashFiles && changedSince;
    const rewrittenKey = options.cache?.key([cacheIdentity, 'rewritten', options.analyzerTsconfig, options.setup ?? null]) ?? '';
    if (keepsSession) {
      const rewritten = (await KeptSession.rewritten(options.cache!, rewrittenKey)).filter(({file}) => !replacements.has(file));
      if (rewritten.length > 0) {
        rewritten.forEach(({file, code}) => {
          compiler.known.set(file, code);
          compiler.guessed.add(file);
        });
        await analyzer.updateFileContent(rewritten.map(({file, code}) => ({filePath: file, content: code})));
      }
    }
    // Not before: those edits would end them.
    compiler.threads = threads;
    if (keepsSession) {
      const {size, mtimeMs} = await fs.stat(nativeBindingPath(options.toolchainDir));
      compiler.session = new KeptSession({
        analyzer: {closures, hashFiles, changedSince},
        cache: options.cache!,
        key: options.cache!.key([cacheIdentity, 'session', options.analyzerTsconfig, size, mtimeMs, Boolean(options.preprocessInlineStyle)]),
        rewrittenKey,
        preprocessInlineStyle: options.preprocessInlineStyle ?? null,
        started,
      });
      compiler.blocks = new KeptBlocks({
        session: compiler.session,
        analyzer: {hashFiles},
        cache: options.cache!,
        key: (part) => options.cache!.key([cacheIdentity, 'blocks', options.analyzerTsconfig, size, mtimeMs, part]),
        activity: options.activity!,
        started,
      });
    }
    if (options.analyzeAhead) {
      compiler.analyzedAhead = analyzeAhead(engineAnalyzer);
    }
    return compiler;
  }

  /** See `Analyzer.scanImports`. Null too for an analyzer that has none. */
  async scanImports(followsPaths: boolean): Promise<((file: string) => ScannedImport[] | null) | null> {
    return (await this.analyzer.scanImports?.(followsPaths)) ?? null;
  }

  /**
   * Compiles one module. `readAt` is when Vite read the file, by `performance.now()`, and `original`
   * the text it read, which another plugin may have made `code` of, if known.
   * Resolves to null when ngp leaves it unchanged.
   */
  async transform(file: string, code: string, readAt?: number, original?: string): Promise<TransformResult | null> {
    const transform: Compiling = {file, hasToConfirm: false};
    try {
      return await this.transformOnce(transform, code, readAt, original);
    } finally {
      this.compiling.delete(transform);
      if (transform.hasToConfirm) {
        void this.confirmOne(file).catch(() => {});
      }
    }
  }

  private async transformOnce(transform: Compiling, code: string, readAt?: number, original?: string): Promise<TransformResult | null> {
    const {file} = transform;
    const started = Date.now();
    this.asked.add(file);
    const kept = await this.takeKept(file, code);
    if (kept) {
      return kept.result;
    }
    // Metadata that isn't prepared when it's asked for blocks Node until the file is analyzed. So wait
    // for it on the engine's threads, where a dev server's modules are analyzed side by side.
    await this.analyzer.prepareMetadata?.(file).catch(() => {});
    await this.update(file, code, 'transform', readAt, original);
    const isAltered = original === undefined ? this.altered.has(file) : original !== code;
    const own = code;
    // Vite read it just before an edit. What the analyzer says of the new text doesn't fit the old.
    // The edit may still be in the queue, or be reported while this waits for the analyzer.
    const asSaved = async () => {
      if (readAt === undefined || readAt > (this.edited.get(file) ?? 0) || isAltered) {
        return own;
      }
      await this.updates;
      return this.known.get(file) ?? own;
    };
    code = await asSaved();
    this.forgetUntold(file);
    // An edit to any file undoes that, and at startup a plugin that writes code of its own makes some.
    await this.analyzer.prepareMetadata?.(file).catch(() => {});
    const startedAt = this.edits;
    const sent = code;
    const apart = this.compileOnThread(file, sent);
    // Until it's compiled: an edit in the meantime has nothing to compare with.
    this.compiledFrom.delete(file);
    this.compiling.add(transform);
    let edit: number;
    let written: FileMetadata;
    do {
      edit = this.edits;
      written = await this.analyzer.getMetadataForFile(file);
      code = await asSaved();
    } while (edit !== this.edits);
    this.unsettled.set(file, stableJson(written));
    // With an edit in between, the thread may have compiled it from older metadata than this.
    const isApartCurrent = edit === startedAt && !this.editing && code === sent;
    this.session?.settle(file);
    this.blocks?.settle(file);
    const metadata = await this.withCompiledStyles(file, written);
    // A file edited since the server started will most likely be edited again. The next start finds
    // it changed and keeps what it is then, so a day's work leaves one entry and not one per save.
    const reuses = !(this.keeper && this.edited.has(file));
    const key = reuses && this.looksUp ? await this.cacheKey(file, code, metadata) : null;
    const hit = key ? await this.cache!.get<{result: TransformResult | null; block?: string | null}>(key) : null;
    // Before the compile: ngp reads which components are remote-scoped while it compiles. They follow
    // from other files too, so an entry doesn't have them.
    const scopes = await this.remoteScopes(metadata);
    const made = hit || !isApartCurrent ? null : await apart;
    // ngp keeps a file's parsed template for as long as the code is the same. Made of metadata from
    // before an edit that has come in since, it would be there for every later compile.
    const isOutdated = () => this.wasDropped(file, edit) && this.known.get(file) === code;
    if (isOutdated()) {
      return this.transform(file, code, readAt, isAltered ? original : code);
    }
    const result = hit ? hit.result : made ? made.result : await this.compile(file, code, metadata);
    // The compile made the file's type-check block to report the template's errors. The check would
    // have `typeCheckHybrid` parse the template and make the same one again.
    const block = made ? made.block : hit || this.oneShot ? hit?.block : await this.hybrid.getTcbForFile(file);
    if (isOutdated()) {
      this.hybrid.applyInvalidations([], [file]);
    }
    // With an edit under way, `nowDifferent` has yet to ask about it.
    if (!result?.diagnostics.length && isResolved(written) && edit === this.edits && !this.editing) {
      this.unsettled.delete(file);
    }
    const isCurrent = edit === this.edits && this.known.get(file) === code;
    if (block !== undefined && isCurrent) {
      this.tcbs.set(file, block);
      this.templates.set(file, templateFilesOf(metadata));
    }
    // Edited meanwhile, it may have been compiled from either version, and `dropStale` has been here.
    const isLasting = !this.wasDropped(file, edit);
    if (isLasting && this.keeper && reuses && (!hit || this.session)) {
      const output = {result, block: isCurrent ? block : undefined} satisfies SessionOutput;
      this.keeper.add(file, {inputs: {file, code, written, metadata, scopes, diagnosed: worst(result), key: hit ? key : null}, at: started, output: hit ? null : output});
    } else if (isLasting && !hit && key) {
      await this.cache!.put(key, {result});
    }
    if (this.analyzer.analyzeFiles && !this.oneShot) {
      this.compiledFrom.set(file, {metadata: written, clean: !result?.diagnostics.length, scopes, edit, block: isCurrent ? block : undefined});
    }
    const whole = result && scopes ? {...result, code: result.code + scopes} : result;
    return whole && this.reported(hit ? {...whole, cached: true} : whole, file, metadata);
  }

  /** On one of `threads`. Null when this thread has to compile it. */
  private compileOnThread(file: string, code: string): Promise<ApartModule | null> | null {
    const {threads, analyzer} = this;
    if (!threads) {
      return null;
    }
    // From the page's first module on, which may all be done before a thread is ready for one.
    this.retiring ??= this.activity!.whenIdle(MAX_WAIT_MS, QUIET_MS).then(() => this.endThreads());
    if (!threads.isFree || !analyzer.whileUnedited || this.editing) {
      return null;
    }
    return new Promise((resolve) => {
      // An edit it had to wait for is made by then, and the threads may not have heard of it.
      analyzer.whileUnedited!(async () => resolve(this.editing ? null : await threads.compile(file, code))).catch(() => resolve(null));
    });
  }

  /** On such a thread, which the analyzer has the code for already. */
  async compileApart(file: string, code: string): Promise<ApartModule> {
    const metadata = await this.metadata(file);
    if (metadata) {
      this.scopeRemotely(file, ownersOf(metadata));
    }
    const result = await this.compile(file, code, metadata);
    return {result, block: await this.takeTypeCheckBlock(file)};
  }

  /** `compileApart`'s part of `dropStale`. */
  dropApart(files: string[]): void {
    this.slots.clear();
    this.hybrid.applyInvalidations([], files);
    this.typeCheckHybrid.applyInvalidations([], files);
  }

  /** A dev server's, until its first page is there. */
  private threads: StartThreads | null = null;
  /** Whether the analyzer has an edit, or is given one, that `dropStale` hasn't heard of. */
  private editing = false;
  /** Once the first page is there, by the time the server has been quiet for a while. */
  private retiring: Promise<void> | null = null;

  /** What they had under way is compiled here. */
  private endThreads(): void {
    this.threads?.close();
    this.threads = null;
  }

  /** A module as an earlier dev server served it, without analyzing it. Null when it may come out another way. */
  private async takeKept(file: string, code: string): Promise<{result: TransformResult | null} | null> {
    const {session} = this;
    if (!session || !(await session.has(file))) {
      return null;
    }
    await this.updates;
    const edit = this.edits;
    const taken = await session.take(file, code);
    if (!taken || this.edits !== edit || (this.known.get(file) ?? code) !== code) {
      return null;
    }
    const {module, output, styleDependencies} = taken;
    session.serve(file);
    this.blocks?.settle(file);
    this.known.set(file, code);
    // It wasn't compiled in this session, so an edit has nothing to compare with.
    this.compiledFrom.delete(file);
    if (output.block !== undefined) {
      this.tcbs.set(file, output.block);
      this.templates.set(file, module.templates);
    }
    if (styleDependencies.size > 0) {
      this.styleDependencies.set(file, styleDependencies);
    } else {
      this.styleDependencies.delete(file);
    }
    this.scopeRemotely(file, module.components);
    const {result} = output;
    return {
      result: result && {
        ...result,
        code: result.code + module.scopes,
        cached: true,
        templates: module.templates,
        styleDependencies: [...new Set([...styleDependencies.values()].flat())],
        stylesheets: [],
      },
    };
  }

  /** Gives the session a module that's in the output cache, for the next server. */
  private async noteForNext({file, code, written, metadata, scopes, diagnosed}: Compile, key: string, at: number): Promise<void> {
    // An error stays on the screen until somebody repairs it, and then the module is another.
    if (!this.session || diagnosed === 'error') {
      return;
    }
    const classes = metadata?.classes ?? [];
    const templates = templateFilesOf(metadata);
    const stylesheets = classes.flatMap(({component}) => (component?.styleUrls ?? []).map((url) => url.resolvedPath));
    const module = {
      file,
      code: contentHash(code),
      key,
      templates,
      styles: inlineStylesOf(written, metadata),
      scopes,
      components: ownersOf(metadata),
      hasNgModule: classes.some((cls) => cls.ngModule),
      hasWarning: diagnosed === 'warning',
    };
    await this.session.note(module, [...new Set([...templates, ...stylesheets])], at);
  }

  /**
   * The modules served as an earlier server kept them that come out another way since an edit of
   * `file`. The analyzer never saw them, so it can't say. The others it has seen by the time this
   * resolves, and says so from then on.
   */
  private async recheck(file: string): Promise<string[]> {
    const {session} = this;
    const modules = (await session?.changedBy(file)) ?? [];
    const stale: string[] = [];
    // Its components use it, whatever it says now.
    const isTemplate = file.endsWith('.html');
    // The first few are asked before the rest: when the edit changed what others see of `file`, all
    // of them come out another way, and there's nothing to win.
    for (const some of [modules.slice(0, FIRST), modules.slice(FIRST)]) {
      const hopeless = isTemplate || stale.length === FIRST;
      await Promise.all(
        some.map(async (module) => {
          const same = !hopeless && module.file !== file && !module.hasNgModule && !module.hasWarning && (await this.comesOutAs(module).catch(() => false));
          if (!same) {
            stale.push(module.file);
          }
          session!.settle(module.file);
        }),
      );
    }
    return stale;
  }

  private async comesOutAs({file, key}: KeptModule): Promise<boolean> {
    const written = await this.askFor(file);
    if ((await this.cacheKey(file, this.known.get(file)!, await this.withCompiledStyles(file, written))) !== key) {
      return false;
    }
    const scopes = await this.remoteScopes(written);
    this.compiledFrom.set(file, {metadata: written, clean: true, scopes, edit: this.edits, block: this.tcbs.get(file)});
    return true;
  }

  /**
   * Compiles one module from its content on disk, or its replacement's, before Vite asks for it.
   * Resolves to everything a build reads about it later, so the compiler can be closed by then. With
   * `blockPath`, the module's type-check block is written there.
   */
  async compileFromDisk(file: string, blockPath?: string): Promise<CompiledModule> {
    const shared = this.analyzer as Partial<SharedAnalyzer>;
    const content = await (shared.getFileContent?.(file) ?? this.known.get(file) ?? fs.readFile(file, 'utf8'));
    const written = await this.analyzer.getMetadataForFile(file);
    const metadata = await this.withCompiledStyles(file, written);
    const key = await this.cacheKey(file, content, metadata);
    const hit = (key && this.cache!.getSync<KeptOutput>(key)) || null;
    const compiled = hit ? hit.result : await this.compile(file, content, metadata);
    const result = compiled && this.reported(hit ? {...compiled, cached: true} : compiled, file, metadata);
    // The block follows from what the key has, as the output does. An entry has none when the build
    // that wrote it didn't check types.
    const block = blockPath === undefined || hit?.block !== undefined ? hit?.block : await this.takeTypeCheckBlock(file);
    const [encapsulations, componentStyles] = [encapsulationsOf(metadata), this.componentStylesOf(file, metadata)];
    if (key) {
      const module = {content: contentHash(content), encapsulations: [...encapsulations], componentStyles, styles: inlineStylesOf(written, metadata), templates: result?.templates, styleDependencies: result?.styleDependencies};
      // The key says nothing about a style's source, only what it became.
      if (!hit || block !== hit.block || JSON.stringify(module) !== JSON.stringify(hit.module)) {
        this.cache!.putSync(key, {result: compiled, block, module} satisfies KeptOutput);
      }
    }
    return {
      content,
      result,
      wroteBlock: blockPath !== undefined && writeBlock(block, blockPath),
      encapsulations,
      componentStyles,
      ...(key ? {key, resources: [...(result?.templates ?? []), ...componentStyles.flatMap((style) => ('file' in style ? [style.file] : [])), ...(result?.styleDependencies ?? [])]} : {}),
    };
  }

  private async compile(file: string, code: string, metadata: FileMetadata): Promise<TransformResult | null> {
    const processed = await this.held.use(() => {
      // ngp goes on with the template it bound before if it couldn't tell what that was made of, as
      // when the page came before the components it uses. Mostly an edit has dropped it. But not if the
      // analyzer didn't report the file (see `confirm`). Anyone who reads the file's slots meanwhile
      // finds them: `processFile` has them back before it waits for anything.
      if (!this.oneShot) {
        this.hybrid.applyInvalidations([], [file]);
      }
      return this.hybrid.processFile(file, code, metadata ?? undefined);
    });
    if (this.oneShot) {
      this.compiled.add(file);
    }
    return processed.magicString.hasChanged()
      ? {
          code: this.staticDefer ? blankHmrInitializers(processed.magicString.toString(), file) : processed.magicString.toString(),
          map: this.sourceMaps ? processed.magicString.generateMap({hires: 'boundary', source: file, includeContent: true}).toString() : '',
          diagnostics: [...(processed.diagnostics ?? []), ...(await this.missingResources(file, metadata))],
        }
      : null;
  }

  /**
   * Marks each component in `file` that an NgModule declares as remote-scoped, and resolves to
   * the code to append to the file's output: what gives those components a scope that warns, and
   * what sets the scope of the components `file`'s own NgModules declare. Empty without HMR, and
   * for a file with neither.
   */
  private async remoteScopes(metadata: FileMetadata): Promise<string> {
    if (!this.remoteScoped || !metadata) {
      return '';
    }
    const owners = ownersOf(metadata);
    this.scopeRemotely(metadata.filePath, owners);
    const components = owners.flatMap(([className, owner]) => (owner ? [className] : []));
    const modules: ModuleScope[] = [];
    for (const cls of metadata.classes) {
      const declarations = cls.ngModule?.declarations ?? [];
      const scope = declarations.length > 0 ? await this.moduleScope(metadata, cls.symbolId, declarations.length) : null;
      if (scope) {
        modules.push({declarations, scope});
      }
    }
    return setScopesCode(components, modules);
  }

  private scopeRemotely(file: string, components: KeptModule['components']): void {
    for (const [className, owner] of this.remoteScoped ? components : []) {
      const key = classKey(file, className);
      if (owner) {
        this.remoteScoped!.add(key);
        this.scopeSources.set(owner, file);
      } else {
        // Standalone, or declared nowhere: it keeps its own dependencies.
        this.remoteScoped!.delete(key);
      }
    }
  }

  /**
   * The compilation scope of the components that one NgModule of the file `module` declares, or
   * null if it declares none. The scope is the module's, but the analyzer only reports it with
   * each component, and an NgModule's metadata names its declarations by import, not by file. So
   * this looks for one component the module declares, and every component, directive and pipe
   * says which NgModule declares it.
   *
   * It looks in a file whose component named this module before, then at each declaration's own
   * path, which the analyzer gives without the extension, then through the module file's imports,
   * nearest first. The walk is what finds a declaration behind a barrel or an alias. It ends at
   * the first component, or once every declaration has turned up as a directive or a pipe.
   */
  private async moduleScope(module: AnalysisResult, symbolId: number, declarations: number): Promise<ScopeDeclaration[] | null> {
    const declaredHere = (owner: DeclaringNgModule | undefined) => owner?.filePath === module.filePath && owner.symbolId === symbolId;
    /** Declarations not found yet. A file's classes are counted once, however often it's reached. */
    let missing = declarations;
    /** Each file read so far, and the local files it imports. */
    const importsOf = new Map<string, string[]>();
    /** The scope, if `file` has a component the module declares, and the files `file` imports. */
    const read = async (file: string | AnalysisResult): Promise<{scope: ScopeDeclaration[] | null; imports: string[]}> => {
      const result = typeof file === 'string' ? await this.askFor(file) : file;
      if (!result) {
        return {scope: null, imports: []};
      }
      const imports = importsOf.get(result.filePath);
      if (imports) {
        return {scope: null, imports};
      }
      importsOf.set(result.filePath, result.staticDependencies ?? []);
      for (const cls of result.classes) {
        if (cls.component && declaredHere(cls.component.declaringNgModule)) {
          this.scopeSources.set(module.filePath, result.filePath);
          return {scope: cls.component.resolvedDeclarations ?? [], imports: []};
        }
        if (declaredHere(cls.directive?.declaringNgModule) || declaredHere(cls.pipe?.declaringNgModule)) {
          missing--;
        }
      }
      return {scope: null, imports: result.staticDependencies ?? []};
    };

    const ngModule = module.classes.find((cls) => cls.symbolId === symbolId)?.ngModule;
    const guesses = (ngModule?.declarations ?? []).flatMap((ref) => {
      const specifier = ref.typecheckImport?.specifier;
      return specifier?.startsWith('.') ? [`${path.resolve(path.dirname(module.filePath), specifier)}.ts`] : [];
    });
    const source = this.scopeSources.get(module.filePath);
    for (const file of source ? [source, ...guesses] : guesses) {
      const {scope} = await read(file);
      if (scope || missing <= 0) {
        return scope;
      }
    }
    const queued = new Set([module.filePath]);
    const queue: (string | AnalysisResult)[] = [module];
    for (let i = 0; i < queue.length; i++) {
      const {scope, imports} = await read(queue[i]!);
      if (scope || missing <= 0) {
        return scope;
      }
      for (const file of imports) {
        if (!queued.has(file)) {
          queued.add(file);
          queue.push(file);
        }
      }
    }
    return null;
  }

  /**
   * `result` with the diagnostics this compiler reports. The cache keeps them all, so turning
   * `runtimeScopes` on or off needs no new compile.
   */
  private reported(result: TransformResult, file: string, metadata: FileMetadata): TransformResult {
    const templates = templateFilesOf(metadata);
    const stylesheets = this.stylesheetReads ? (metadata?.classes ?? []).flatMap((cls) => (cls.component?.styleUrls ?? []).map((url) => url.resolvedPath)) : [];
    const styleDependencies = [...new Set([...(this.styleDependencies.get(file)?.values() ?? []), ...(this.stylesheetReads?.get(file)?.values() ?? [])].flat())];
    return {
      ...result,
      templates,
      styleDependencies,
      stylesheets,
      ...(this.runtimeScopes ? {diagnostics: dropRuntimeScoped(result.diagnostics, file, metadata)} : {}),
    };
  }

  /**
   * The analyzer's metadata for a file, with each inline style compiled to CSS when there's a
   * preprocessor (`inlineStyleLanguage`, `processInlineCss`). ngp scopes and emits whatever
   * `styles` holds, and it never looks at the decorator's own text for them.
   *
   * `<style>` elements in a template aren't in the metadata: ngp finds them when it parses the
   * template, so they stay as written.
   */
  async metadata(file: string): Promise<FileMetadata> {
    return this.withCompiledStyles(file, await this.askFor(file));
  }

  /** The analyzer's metadata for a file, without blocking Node while it's made. */
  private async askFor(file: string): Promise<FileMetadata> {
    await this.analyzer.prepareMetadata?.(file).catch(() => {});
    return this.analyzer.getMetadataForFile(file);
  }

  private async withCompiledStyles(file: string, metadata: FileMetadata): Promise<FileMetadata> {
    const preprocess = this.preprocessInlineStyle;
    if (!preprocess || !metadata) {
      return metadata;
    }
    const dependencies = new Map<string, string[]>();
    const classes = await Promise.all(
      metadata.classes.map(async (cls) => {
        const {className, component} = cls;
        if (!className || !component?.styles?.length) {
          return cls;
        }
        const compiled = await Promise.all(
          component.styles.map((css, index) => (css.trim() === '' ? {css, dependencies: []} : preprocess({css, file, className, index}))),
        );
        const read = [...new Set(compiled.flatMap((style) => style.dependencies))];
        if (read.length > 0) {
          dependencies.set(className, read);
        }
        return {...cls, component: {...component, styles: compiled.map((style) => style.css)}};
      }),
    );
    if (dependencies.size > 0) {
      this.styleDependencies.set(file, dependencies);
    } else {
      this.styleDependencies.delete(file);
    }
    return {...metadata, classes};
  }

  /**
   * The component files with an inline style that read `file` when it was compiled, as a Sass
   * partial is read. Their output is stale once `file` changes. Nothing has to be dropped for
   * that: ngp reuses a file's output only while its metadata is the same, compiled styles included.
   */
  inlineStyleOwners(file: string): string[] {
    return [...this.styleDependencies].filter(([, classes]) => [...classes.values()].some((read) => read.includes(file))).map(([owner]) => owner);
  }

  /**
   * In a library build: tells ngp that `file` changed, a file a `styleUrl` stylesheet read when it
   * was compiled, as a Sass partial is read. ngp drops the output of each component that read it.
   *
   * An inline style needs none of this, since its CSS is in the metadata ngp compares. A `styleUrl`
   * file's isn't, and the analyzer never reads a partial, so it has no update to report stale.
   * ngp does keep the files `transformStylesheet` said each stylesheet read.
   */
  stylesheetReadChanged(file: string): Promise<void> {
    return this.enqueue(async () => {
      this.hybrid.applyInvalidations([{filePath: file, updateType: FileUpdateType.Changed}], [], await this.analyzer.canonicalPaths?.([file]));
    });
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
   * and a comment edit in that component's file hits. With `preprocessInlineStyle` the metadata
   * holds each inline style compiled, so an edit to a Sass partial one of them uses misses too.
   * What isn't in it is the `<ng-content>` tags of those components, which ngp reads from their
   * templates to tell content that misses its slot (NG8011): see slotsUsedBy.
   * The analyzer runs either way: only ngp's code generation is skipped. A missing input here
   * would serve a wrong module with no error, which is why there's a test for each kind.
   *
   * `read` collects the files it reads, for a key made after the compile. It's null then if one of
   * them is replaced (`fileReplacements`): the file on disk says nothing about its content.
   */
  private async cacheKey(file: string, code: string, metadata: FileMetadata, read?: Set<string>): Promise<string | null> {
    if (!this.cache) {
      return null;
    }
    const resources: string[] = [];
    const templates = new Map<string, string>();
    for (const cls of metadata?.classes ?? []) {
      for (const url of [cls.component?.templateUrl, ...(cls.component?.styleUrls ?? [])]) {
        if (!url) {
          continue;
        }
        let content: string;
        try {
          content = readFileSync(url.resolvedPath, 'utf8');
        } catch {
          return null;
        }
        resources.push(url.resolvedPath, content);
        read?.add(url.resolvedPath);
        if (url === cls.component?.templateUrl) {
          templates.set(url.resolvedPath, content);
        }
      }
    }
    const slots = await this.slotsUsedBy(metadata, templates, read);
    if (read && [...read].some((path) => this.replaced.has(path))) {
      return null;
    }
    return this.cache.key([this.cacheIdentity, file, code, resources, slots, stableJson(metadata)]);
  }

  /**
   * The slots of the app's components that a template in `metadata` may use: see content-slots.ts.
   * `templates` has the text of those in a file of their own, by path.
   */
  private async slotsUsedBy(metadata: FileMetadata, templates: ReadonlyMap<string, string>, read?: Set<string>): Promise<string[]> {
    const used = new Set<string>();
    for (const {component} of metadata?.classes ?? []) {
      // Only a control flow block can keep content from its slot.
      const template = component?.template ?? templates.get(component?.templateUrl?.resolvedPath ?? '');
      if (!template?.includes('@')) {
        continue;
      }
      for (const {declarationType, filePath, selector, ngContentSelectors} of component?.resolvedDeclarations ?? []) {
        // With `ngContentSelectors` its slots are in the metadata, as those of a library's component are.
        if (declarationType !== 'component' || ngContentSelectors || !filePath || filePath.endsWith('.d.ts') || used.has(filePath)) {
          continue;
        }
        // A selector can only match a template that has one of its names in it.
        if (selector?.match(/[\w-]+/g)?.some((name) => template.includes(name))) {
          used.add(filePath);
        }
      }
    }
    const slots = await Promise.all(
      [...used].sort().map(async (file) => {
        const {tags, templates} = await this.slotsOf(file);
        for (const path of read ? [file, ...templates] : []) {
          read!.add(path);
        }
        // The shared analyzer leaves out the components with none: see stableJson.
        return tags ? [`${file}\0${tags}`] : [];
      }),
    );
    return slots.flat();
  }

  /** The slots in the templates of `file`'s components, empty if there are none, and those templates' files. Each file is read once. */
  private slotsOf(file: string): Promise<{tags: string; templates: string[]}> {
    let slots = this.slots.get(file);
    if (!slots) {
      slots = (async () => {
        const {analyzer} = this;
        const shared = 'getTemplatesWithSlots' in analyzer;
        const classes = shared ? [] : ((await this.askFor(file))?.classes ?? []);
        // One for each class, empty for any that isn't a component.
        const templates = shared
          ? await (analyzer as unknown as SharedAnalyzer).getTemplatesWithSlots(file)
          : await Promise.all(classes.map(({component}) => (component ? this.templateOf(component) : '')));
        const tags = templates.map(contentSlots);
        return {
          tags: tags.some((found) => found.length > 0) ? JSON.stringify(tags) : '',
          templates: classes.flatMap(({component}) => component?.templateUrl?.resolvedPath ?? []),
        };
      })();
      this.slots.set(file, slots);
    }
    return slots;
  }

  /** A component's template, or an empty one when its file is missing, which its own compile reports. */
  private async templateOf(component: NonNullable<ClassMetadata['component']>): Promise<string> {
    return component.template ?? (component.templateUrl ? await fs.readFile(component.templateUrl.resolvedPath, 'utf8').catch(() => '') : '');
  }

  /**
   * ngp compiles a component whose `templateUrl` file doesn't exist into an empty template, and
   * one whose `styleUrl` or `styleUrls` file doesn't exist into a reference to that file, with no
   * diagnostic, even in a fresh compiler. ngc fails with NG2008, so report both the same way.
   */
  private async missingResources(file: string, metadata: FileMetadata): Promise<NgpDiagnostic[]> {
    const missing: NgpDiagnostic[] = [];
    for (const cls of metadata?.classes ?? []) {
      const component = cls.component;
      const resources = [
        ...(component?.templateUrl ? [{kind: 'template', ...component.templateUrl}] : []),
        ...(component?.styleUrls ?? []).map((url) => ({kind: 'stylesheet', ...url})),
      ];
      for (const resource of resources) {
        if (!existsSync(resource.resolvedPath)) {
          missing.push({
            filePath: file,
            category: 1, // ts.DiagnosticCategory.Error
            code: 2008,
            messageText: `Could not find ${resource.kind} file '${resource.url}'.`,
            span: resource.stringLiteralSpan,
          });
        }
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
   * From a transform, `readAt` and `original` are as for `transform`. The content can be a
   * promise: the update still takes its place in the queue now, and waits for the content there.
   */
  update(file: string, pending: string | Promise<string>, origin: 'transform' | 'watcher', readAt?: number, original?: string): Promise<FileUpdate> {
    const reportedAt = performance.now();
    if (origin === 'watcher') {
      this.endThreads();
      this.edited.set(file, performance.now());
      this.rewritten.set(file, null);
      this.wait(file);
    }
    return this.enqueue(async () => {
      if (origin === 'watcher') {
        this.waited(file);
      }
      const content = await pending;
      const isLast = !this.leavesRest(file);
      // A replaced file's content comes from its replacement on disk: once at startup, then from
      // the watcher. A transform's code can be older than the last watcher edit, when Vite loaded
      // the module just before it, and sending it would undo that edit.
      if (origin === 'transform' && this.replaced.has(file)) {
        return {stale: [], previous: this.known.get(file)};
      }
      // The same race for any file: Vite read it, the watcher then sent an edit, and now this
      // transform brings the code from before the edit. Vite transforms the module again once
      // it's invalidated, so the analyzer keeps the edit, unless Vite read what's on disk now.
      if (origin === 'transform' && content !== this.known.get(file) && (await this.predatesEdit(file, original ?? content, readAt))) {
        return {stale: [], previous: this.known.get(file)};
      }
      // A file we haven't seen yet: from a transform, the analyzer has read (or will read) the
      // same disk content, so compare against disk. But not one that changed since the analyzer
      // opened: it may have read that for a file that imports it, before the change. From the
      // watcher, disk already holds the edit, so the only safe answer is that it changed.
      const unseen = !this.known.has(file);
      if (origin === 'watcher') {
        this.addToBurst(file, unseen, reportedAt, [this.known.get(file), content]);
      }
      const previous =
        this.known.get(file) ??
        (origin === 'transform' && !changedSince(file, this.openedAt) ? await fs.readFile(file, 'utf8').catch(() => undefined) : undefined);
      this.known.set(file, content);
      const isGuess = this.guessed.delete(file);
      if (previous === content && (this.owing.size === 0 || !isLast)) {
        // What the watcher told of, or the file has, and not what a plugin made of it before.
        if (origin === 'transform' && this.altered.get(file) !== content) {
          this.altered.delete(file);
        }
        return {stale: origin === 'watcher' ? this.untoldOfRepeat(file) : [], previous};
      }
      if (origin === 'transform') {
        // Not one that Vite read after a save the watcher hasn't told of yet, or that was saved before
        // its first transform: that's the file's own text, and the analyzer only hasn't had it.
        if (content === (await fs.readFile(file, 'utf8').catch(() => undefined))) {
          this.altered.delete(file);
        } else {
          this.altered.set(file, content);
        }
        if (!this.edited.has(file)) {
          this.rewritten.set(file, content);
        }
      }
      // The analyzer cancels a pass under way and waits for it on this thread, and ngp's pass can then
      // wait forever: its files queue their results for a loop that stopped reading. So let it finish.
      await this.analyzedAhead;
      await this.session?.atStart;
      this.editing = true;
      // A file the analyzer may be seeing for the first time: only the watcher reports those, since
      // at startup every file is unseen and arrives from a transform. The analyzer re-resolves
      // module specifiers and re-reads the tsconfig's file list only for a file it's told was
      // created, and updateFileContent can't tell it that — by the time the watcher reports a new
      // file it's already on disk, so the analyzer takes it for an ordinary change.
      const created = unseen && origin === 'watcher';
      this.analyzer.expectMore?.(!isLast);
      const invalidated = created
        ? await this.analyzer.invalidateFiles([{filePath: file, updateType: FileUpdateType.Created}])
        : [];
      invalidated.push(...(await this.analyzer.updateFileContent([{filePath: file, content}])));
      if (created) {
        invalidated.push(...(await this.resendImporters(file)));
      }
      const stale = await this.dropChanged(file, invalidated, isLast);
      if (origin === 'watcher') {
        return {stale: this.withUntold(file, stale), previous};
      }
      const others = stale.filter((f) => f !== file);
      others.forEach((f) => this.untold.add(f));
      // The watcher's report of this edit is a repeat, and has to hand out all of them.
      this.leftInPlace.clear();
      if (isGuess && others.length > 0) {
        this.onFoundStale?.(others, 'guess');
      }
      return {stale, previous};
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
    this.endThreads();
    const reportedAt = performance.now();
    this.edited.set(file, reportedAt);
    this.wait(file);
    return this.enqueue(async () => {
      this.waited(file);
      const isLast = !this.leavesRest(file);
      this.addToBurst(file, true, reportedAt, [this.known.get(file)]);
      await this.session?.atStart;
      this.editing = true;
      this.known.delete(file);
      this.asked.delete(file);
      this.compiledFrom.delete(file);
      this.unsettled.delete(file);
      this.analyzer.expectMore?.(!isLast);
      const invalidated = await this.analyzer.invalidateFiles([{filePath: file, updateType: FileUpdateType.Deleted}]);
      const importers = invalidated.map(vitePath).filter((f) => f !== file);
      if (importers.length > 0) {
        this.importersOfRemoved.set(file, importers);
      }
      return this.withUntold(file, await this.dropChanged(file, invalidated, isLast));
    });
  }

  private wait(file: string): void {
    this.waiting.set(file, (this.waiting.get(file) ?? 0) + 1);
  }

  private waited(file: string): void {
    const left = this.waiting.get(file)! - 1;
    if (left > 0) {
      this.waiting.set(file, left);
    } else {
      this.waiting.delete(file);
    }
  }

  /**
   * Whether the edit of `file` leaves a part of `dropChanged` to the last one in the queue. A few files
   * saved at once are each looked at in full: what's found late costs the page a reload. So is a
   * file that's reported twice.
   */
  private leavesRest(file: string): boolean {
    const others = this.waiting.size - (this.waiting.has(file) ? 1 : 0);
    return others >= MANY_EDITS || (this.owing.size > 0 && this.waiting.size > 0);
  }

  /** `isUnseen` is whether the analyzer hasn't heard of it, or has to forget it. `contents` are what it had and has. */
  private addToBurst(file: string, isUnseen: boolean, reportedAt: number, contents: (string | undefined)[]): void {
    const {burst} = this;
    if (reportedAt - burst.endedAt > BURST_PAUSE_MS) {
      this.endBurst();
    }
    burst.files.add(file);
    // A template declares nothing, and isn't seen before its first edit.
    if (TS_FILE.test(file)) {
      burst.hasNewFiles ||= isUnseen;
      burst.hasNgModule ||= contents.some((content) => content?.includes('NgModule'));
    }
    burst.endedAt = reportedAt;
    burst.isConfirmed = false;
    this.confirmLater();
  }

  private confirmLater(): void {
    clearTimeout(this.burst.timer);
    if (this.hasToConfirm() && !this.isClosed) {
      this.burst.timer = setTimeout(() => void this.confirm().catch(() => {}), CONFIRM_AFTER_MS).unref();
    }
  }

  /**
   * An NgModule can have its list of components from another file, which then doesn't say so. But the
   * analyzer reports the NgModule's file for it. One that no page has loaded counts as an NgModule's
   * once a page has any.
   */
  private addStaleToBurst(files: string[]): void {
    const {burst} = this;
    let hasAny: boolean | undefined;
    const isNgModule = (file: string) =>
      this.known.get(file)?.includes('NgModule') ?? (hasAny ??= [...this.known.values()].some((content) => content.includes('NgModule')));
    if (!burst.hasNgModule && files.some((file) => TS_FILE.test(file) && isNgModule(file))) {
      burst.hasNgModule = true;
      this.confirmLater();
    }
  }

  private endBurst(): void {
    clearTimeout(this.burst.timer);
    this.burst.files.clear();
    this.burst.hasNewFiles = false;
    this.burst.hasNgModule = false;
  }

  private hasToConfirm(): boolean {
    const {files, hasNewFiles, hasNgModule, isConfirmed} = this.burst;
    return !isConfirmed && (hasNgModule || (hasNewFiles && files.size > 1));
  }

  /**
   * After an edit of an NgModule or of what one is made of, and after several edits with new or deleted
   * files among them, finds the modules that the analyzer didn't report.
   *
   * Whenever a component belongs to another NgModule than before, the analyzer forgets what it knows of
   * everyone who uses that component, without a word. What it hasn't analyzed it doesn't report later
   * either, when an edit is theirs. Two edits do it: one that adds a component to an NgModule, and one
   * that takes it from the NgModule it was in. So does one new file, when the disk has more edits than
   * the analyzer has heard of: it then finds an NgModule without a component whose file has another
   * name already.
   *
   * So each module a page has is compared with what it was compiled from. A type-check block of any
   * other file is made again. The wasm engine knows only what the modules in `unsettled` were made of.
   */
  confirm(): Promise<void> {
    return this.enqueue(async () => {
      if (!this.hasToConfirm()) {
        return;
      }
      clearTimeout(this.burst.timer);
      // What's being compiled can have its metadata from some time in the middle.
      const compiling = new Set([...this.compiling].map((transform) => ((transform.hasToConfirm = true), transform.file)));
      // One it analyzed in the middle can stay without its NgModule for good. Sent again, it's analyzed again.
      const again = [...this.unsettled.keys()].flatMap((filePath) => {
        const content = this.known.get(filePath);
        return content === undefined ? [] : [{filePath, content}];
      });
      const before = [...new Set([...this.compiledFrom.keys(), ...this.unsettled.keys()])]
        .filter((file) => !compiling.has(file))
        .flatMap((file) => this.madeFrom(file) ?? []);
      if (again.length > 0) {
        await this.analyzer.updateFileContent(again);
      }
      const different: string[] = [];
      for (let i = 0; i < before.length; i += CONFIRM_AT_ONCE) {
        const some = before.slice(i, i + CONFIRM_AT_ONCE);
        await Promise.all(some.map(({file}) => this.analyzer.prepareMetadata?.(file).catch(() => {})));
        for (const from of some) {
          if (await this.isDifferent(from)) {
            different.push(from.file);
          }
        }
        await new Promise((resolve) => setImmediate(resolve));
      }
      this.drop([...different, ...[...this.tcbs.keys()].filter((file) => !this.compiledFrom.has(file))]);
      this.burst.isConfirmed = true;
      if (different.length > 0) {
        this.onFoundStale?.(different, 'burst');
      }
    });
  }

  /** `confirm`, for a module that was being compiled then. */
  private confirmOne(file: string): Promise<void> {
    return this.enqueue(async () => {
      const from = this.madeFrom(file);
      if (from && (await this.isDifferent(from))) {
        this.drop([file]);
        this.onFoundStale?.([file], 'burst');
      }
    });
  }

  /** What the page's module was compiled from. Null for one that an edit has reported, which is compiled again anyway. */
  private madeFrom(file: string): MadeFrom | null {
    const from = this.compiledFrom.get(file);
    if (from) {
      const hasOwnEdit = this.wasDropped(file, from.edit);
      // Unless the page got that edit in place. So it may have got one of the module's own template too.
      return !hasOwnEdit || this.untold.has(file) ? {file, metadata: describe(from.metadata, hasOwnEdit), scopes: from.scopes, hasOwnEdit} : null;
    }
    // Without an engine that compares, and after a compile that failed, this is all there is.
    const metadata = this.unsettled.get(file);
    return metadata === undefined ? null : {file, metadata, hasOwnEdit: false};
  }

  private async isDifferent({file, metadata, scopes, hasOwnEdit}: MadeFrom): Promise<boolean> {
    const now = await this.analyzer.getMetadataForFile(file).catch(() => null);
    // What an NgModule gives its components names their files, and isn't in the metadata.
    return metadata !== describe(now, hasOwnEdit) || (scopes !== undefined && (await this.remoteScopes(now)) !== scopes);
  }

  /**
   * The page has these as they were, though `update` reported them. Said at once, for an edit that's
   * next in the queue, and taken back with `told`.
   */
  keep(files: string[]): void {
    for (const file of files.filter((f) => !this.untold.has(f))) {
      this.untold.add(file);
      this.leftInPlace.add(file);
    }
  }

  /** Vite compiles these again once they're asked for. */
  told(files: string[]): void {
    files.forEach((file) => this.forgetUntold(file));
  }

  private forgetUntold(file: string): void {
    this.untold.delete(file);
    this.leftInPlace.delete(file);
  }

  private withUntold(file: string, stale: string[]): string[] {
    return TS_FILE.test(file) ? [...new Set([...stale, ...this.untold])] : stale;
  }

  /** For a write that the compiler has already. That's news only when a transform brought it. */
  private untoldOfRepeat(file: string): string[] {
    return this.untold.size > this.leftInPlace.size ? this.withUntold(file, []) : [];
  }

  /**
   * `dropStale`, for what the analyzer doesn't report too: modules it never saw, and `nowDifferent`.
   *
   * Of many edits in the queue, only the last asks for the latter, and what came of the modules a kept
   * session served (see `leavesRest`). After each of a few hundred, as in a `git switch`, that took most
   * of the time until the page was right. What it finds then isn't that edit's own, and a page that
   * gets the edit in place would leave it for the next one (see `keep`).
   */
  private async dropChanged(file: string, invalidated: string[], isLast: boolean): Promise<string[]> {
    const {session} = this;
    session?.edited(file);
    // `dropStale` does both, but a compile under way has to know before anything is analyzed.
    this.edits++;
    this.slots.clear();
    const {owing} = this;
    const different = isLast ? await this.nowDifferent() : [];
    const isReported = (f: string) => !session?.isServed(vitePath(f));
    const reported = invalidated.filter(isReported);
    const ofEarlier = (this.analyzer.takeLate?.() ?? []).filter((f) => TS_FILE.test(f) && isReported(f)).map(vitePath);
    const kept: string[] = [];
    if (session) {
      // A template is asked about by its name. For any other file, closures tell what all edits so far changed.
      const isTemplate = file.endsWith('.html');
      for (const edited of [isTemplate && file, isLast && (isTemplate ? owing.size > 0 && '' : file)]) {
        if (edited !== false) {
          kept.push(...(await this.recheck(edited)), ...(await this.blocks!.changedBy(edited)));
        }
      }
    }
    // Not for what another plugin makes of a file.
    if (TS_FILE.test(file) && this.burst.files.has(file)) {
      this.addStaleToBurst([...invalidated.map(vitePath), ...kept]);
    }
    const stale = this.dropStale(file, [...reported, ...different, ...kept]);
    if (!isLast) {
      owing.add(file);
    } else if (owing.size > 0) {
      const late = [...new Set([...ofEarlier, ...different, ...kept])].filter((f) => f !== file && !owing.has(f));
      owing.clear();
      if (late.length > 0) {
        this.onFoundStale?.(late, 'burst');
      }
    }
    return stale;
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
      }
    }
    return updates.length > 0 ? this.analyzer.updateFileContent(updates) : [];
  }

  /**
   * The files among `unsettled` whose metadata is something else since the last edit.
   *
   * The analyzer finds no NgModule for any component of one that it can't read in full: with a class
   * in its `declarations` that isn't exported, say, or a syntax error, as there is while you type. A
   * standalone component that imports such a module gets nothing from it either. When that's repaired
   * it gives each component its scope, but it doesn't report their files. So the page kept them as
   * they were, with an error for each element in the scope.
   */
  private async nowDifferent(): Promise<string[]> {
    const ask = async ([file, before]: [string, string]) => {
      // One it can't analyze stays as it is. Its own edit reports it.
      await this.analyzer.prepareMetadata?.(file).catch(() => {});
      const metadata = await this.analyzer.getMetadataForFile(file).catch(() => null);
      return metadata && stableJson(metadata) !== before ? [file] : [];
    };
    return (await Promise.all([...this.unsettled].map(ask))).flat();
  }

  /**
   * Whether the text that Vite read may be older than the watcher's last edit to the file: it read
   * it before the edit, or nobody said when, and it isn't what's on disk now.
   */
  private async predatesEdit(file: string, code: string, readAt: number | undefined): Promise<boolean> {
    const editedAt = this.edited.get(file);
    if (editedAt === undefined || (readAt !== undefined && readAt > editedAt)) {
      return false;
    }
    return (await fs.readFile(file, 'utf8').catch(() => undefined)) !== code;
  }

  /** Whether an edit has dropped what's known of `file` since `edit`, by `edits`. */
  private wasDropped(file: string, edit: number): boolean {
    return (this.droppedAt.get(file) ?? 0) > edit;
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
    this.slots.clear();
    const stale = invalidated.filter((f) => TS_FILE.test(f)).map(vitePath);
    this.drop([...stale, file]);
    return stale;
  }

  private drop(dropped: string[]): void {
    this.edits++;
    this.hybrid.applyInvalidations([], dropped);
    this.typeCheckHybrid.applyInvalidations([], dropped);
    this.threads?.drop(dropped);
    this.editing = false;
    for (const f of dropped) {
      this.droppedAt.set(f, this.edits);
      this.tcbs.delete(f);
      this.blocks?.settle(f);
      this.compiled.delete(f);
      this.keeper?.drop(f);
    }
  }

  /**
   * The files among `stale` that an edit of `file` can have changed the output of, `file` apart.
   *
   * The analyzer reports each file whose analysis differs, and a class that moved a line down is a
   * difference to everyone who can use it. In an app of NgModules that's every component the
   * module declares, for a method added to one of them. A module comes out the same when its own
   * code is the same and its metadata is, without spans: what the output cache's key goes by too
   * (see cacheKey). Three things aren't in the metadata, so these all count as changed:
   *
   * - a file with an NgModule, which sets the scope of components in other files;
   * - one that was compiled with a diagnostic, which can name a place in `file`;
   * - with a template that differs, every file: ngp checks what a component is given against the
   *   `<ng-content>` in its template.
   *
   * A file that no page has asked for isn't behind any of the three. An edit of it still has to look at
   * the others: an edit before it may have left them for the next (see `keep`).
   */
  affected(file: string, stale: string[]): Promise<string[]> {
    const edit = this.edits;
    return this.enqueue(async () => {
      const others = stale.filter((f) => f !== file && this.compiledFrom.has(f));
      const isLoaded = this.asked.has(file);
      // With many edits in the queue, this one's comparison is out of date before it's done.
      const isOutdated = this.edits !== edit || this.leavesRest(file);
      if (!others.length || isOutdated || (isLoaded && !this.compiledFrom.has(file))) {
        return stale;
      }
      const own = isLoaded ? [file] : [];
      const unchanged = new Set<string>();
      try {
        // The first few are asked before the rest: when what the edit changed is what others see of
        // `file`, it's in the metadata of all of them, and there's nothing to win.
        const ready = new Map([...own, ...others].map((f) => [f, this.analyzer.prepareMetadata!(f)]));
        ready.forEach((waiting) => waiting.catch(() => {}));
        for (const files of [own, others.slice(0, FIRST), others.slice(FIRST)]) {
          await Promise.all(files.map((f) => ready.get(f)));
          for (const f of files) {
            const {metadata: before, clean, scopes} = this.compiledFrom.get(f)!;
            const now = await this.analyzer.getMetadataForFile(f);
            if (this.edits !== edit || templatesOf(before) !== templatesOf(now)) {
              return stale;
            }
            const hasNgModule = now?.classes.some((cls) => cls.ngModule);
            const isOutOfReach = isLoaded ? clean && !hasNgModule : !hasNgModule || (await this.remoteScopes(now)) === scopes;
            if (f !== file && isOutOfReach && stableJson(before) === stableJson(now)) {
              unchanged.add(f);
            }
          }
          if (files !== own && !unchanged.size) {
            return stale;
          }
        }
      } catch {
        // The file's own compile reports it.
        return stale;
      }
      for (const f of unchanged) {
        // Made from the metadata that's the same again, not from what an edit in between left.
        const from = this.compiledFrom.get(f)!;
        from.edit = edit;
        const {block} = from;
        if (block !== undefined && !this.tcbs.has(f)) {
          this.tcbs.set(f, block);
        }
        this.forgetUntold(f);
      }
      return stale.filter((f) => !unchanged.has(f));
    });
  }

  /**
   * The type-check block of each file that has one, by the path Vite names the file by, generated
   * only for files that changed since the last call. Most of a block's work is synchronous even
   * though ngp's call is async, so this yields to the event loop between files to keep transforms
   * flowing.
   *
   * A module `hybrid` compiled gets the block `hybrid` generated during that compile, instead of a
   * second analysis, template parse and block from `typeCheckHybrid`. In the dev server `transform`
   * puts it in `tcbs`. The two write the same block: ngp builds it from a parse of its own that
   * keeps whitespace and line endings (`diagNodes`), whatever the compiler's options say.
   */
  async typeCheckBlocks(files: Iterable<string>): Promise<Map<string, string>> {
    await this.updates;
    await this.confirm();
    const blocks = new Map<string, string>();
    // Kept by the path Vite names each file by, which is how dropStale finds the ones to drop. A
    // tsconfig's file list spells them with backslashes on Windows; elsewhere they're in that form
    // already, and resolving each one again would cost every check about 0.5 µs a file.
    const named = path.sep === '/' ? [...files] : [...new Set(Array.from(files, vitePath))];
    const edit = this.edits;
    const kept = await this.blocks?.take(new Set(named.filter((file) => !this.tcbs.has(file))));
    if (kept && edit === this.edits) {
      for (const {file, templates, block} of kept) {
        if (!this.tcbs.has(file)) {
          this.tcbs.set(file, block);
          this.templates.set(file, templates);
        }
      }
    }
    // The first check asks for the whole program, of which a dev server has analyzed what the page
    // needed. Nothing waits for this: a file it hasn't reached is analyzed when its block is made,
    // and a failure is that file's to report.
    this.analyzer.analyzeFiles?.(named.filter((file) => !this.tcbs.has(file))).catch(() => {});
    for (const file of named) {
      let tcb = this.tcbs.get(file);
      if (tcb === undefined) {
        await new Promise((resolve) => setImmediate(resolve));
        const edit = this.edits;
        tcb = await this.typeCheckBlock(file);
        if (edit === this.edits) {
          this.tcbs.set(file, tcb);
          const from = this.compiledFrom.get(file);
          if (from && from.block === undefined && !this.wasDropped(file, from.edit)) {
            from.block = tcb;
          }
        }
      }
      if (tcb) {
        blocks.set(file, tcb);
      }
    }
    void this.blocks?.keep(this.tcbs, this.templates, (file) => this.edited.has(file)).catch(() => {});
    return blocks;
  }

  /**
   * `typeCheckBlocks` for the files a build that compiles ahead has no module for: writes each block
   * to the path beside its file.
   */
  async writeTypeCheckBlocks(files: [file: string, path: string][]): Promise<CheckedFile[]> {
    const checked: CheckedFile[] = [];
    for (const [file, blockPath] of files) {
      const templates = templateFilesOf(await this.analyzer.getMetadataForFile(file));
      checked.push({file, templates, block: writeBlock(await this.takeTypeCheckBlock(file), blockPath) ? blockPath : null});
    }
    return checked;
  }

  /** One module's block, if it has one. Drops what ngp keeps of the module. */
  private async takeTypeCheckBlock(file: string): Promise<string | null> {
    const block = await this.held.use(() => this.typeCheckBlock(file));
    this.compiled.delete(file);
    this.held.drop(file);
    return block;
  }

  private typeCheckBlock(file: string): Promise<string | null> {
    return (this.compiled.has(file) ? this.hybrid : this.typeCheckHybrid).getTcbForFile(file);
  }

  /** What Vite has loaded. */
  loadedFiles(): string[] {
    return [...this.asked];
  }

  /** What the watcher reported and Vite hasn't loaded: nothing in the app may import it, as with its specs. */
  unloadedFiles(): string[] {
    return [...this.known.keys()].filter((file) => !this.asked.has(file));
  }

  /** The text the analyzer has of a file: as Vite last loaded it, or as the watcher last reported it. */
  textOf(file: string): string | undefined {
    return this.known.get(file);
  }

  /** Whether the analyzer may have `file` as it was: nobody has reported it, and it changed since the analyzer opened. */
  mayBeOutdated(file: string): boolean {
    return !this.known.has(file) && changedSince(file, this.openedAt);
  }

  /**
   * The files of every component that uses an external template. ngp moves a file to the end of its
   * list when it analyzes it again, so they're sorted.
   */
  async componentsForTemplate(templateFile: string): Promise<string[]> {
    const result = await this.analyzer.getTsFileForTemplate(templateFile);
    return [...new Set((result ?? []).map(({tsFilePath}) => vitePath(tsFilePath)))].sort();
  }

  /**
   * Update modules for the components in `tsFile` that use `file`: as their external template, or
   * as a file one of their inline styles read when it was compiled. Resolves to an empty list
   * when no component in the file uses it.
   */
  async hmrUpdates(tsFile: string, file: string): Promise<HmrUpdate[]> {
    await this.updates;
    const metadata = await this.askFor(tsFile);
    const styleDependencies = this.styleDependencies.get(tsFile);
    const classes = (metadata?.classes ?? []).filter((cls) => {
      const template = cls.component?.templateUrl?.resolvedPath;
      return (template && vitePath(template) === file) || (cls.className && styleDependencies?.get(cls.className)?.includes(file));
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
    // Most edits change more, and the page can reload without waiting for the file's new analysis.
    const changed = hmrCandidates(tsFile, previous, current);
    if (!changed?.length) {
      return changed && [];
    }
    await this.updates;
    const metadata = await this.askFor(tsFile);
    const components = new Set((metadata?.classes ?? []).filter((cls) => cls.component).map((cls) => cls.className));
    return changed.every((name) => components.has(name)) ? this.emitUpdates(tsFile, changed) : null;
  }

  /**
   * What a compile of `tsFile` reports as it is now. An update module comes without it, and a page
   * that got one doesn't ask for the module again in Vite's bundled dev mode.
   */
  async diagnose(tsFile: string): Promise<NgpDiagnostic[]> {
    await this.updates;
    const code = this.known.get(tsFile);
    const metadata = await this.metadata(tsFile);
    return (code === undefined ? null : await this.compile(tsFile, code, metadata))?.diagnostics ?? [];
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
    return encapsulationsOf(await this.analyzer.getMetadataForFile(tsFile));
  }

  /**
   * Each component stylesheet in `tsFile`: one per `styleUrl` file, with its path, and one per
   * inline style, with its size in bytes. ngp compiles inline styles itself, so they reach the
   * bundle as written, or as `inlineStyleLanguage` compiled them. `styleUrl` files go through
   * Vite's CSS pipeline.
   */
  async componentStyles(tsFile: string): Promise<ComponentStyle[]> {
    await this.updates;
    return this.componentStylesOf(tsFile, await this.metadata(tsFile));
  }

  private componentStylesOf(tsFile: string, metadata: FileMetadata): ComponentStyle[] {
    const styles: ComponentStyle[] = [];
    for (const cls of metadata?.classes ?? []) {
      for (const url of cls.component?.styleUrls ?? []) {
        styles.push({label: this.relative(url.resolvedPath), file: vitePath(url.resolvedPath)});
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
    this.isClosed = true;
    // Another compiler may have taken over, for a page this one knows nothing of.
    this.onFoundStale = undefined;
    this.endThreads();
    this.endBurst();
    this.keeper?.close();
    this.blocks?.close();
    void this.analyzer.close();
  }
}

/** A module that was compiled, for the output cache to keep. */
interface Compile {
  file: string;
  code: string;
  /** The analyzer's. */
  written: FileMetadata;
  /** With each inline style compiled to CSS. */
  metadata: FileMetadata;
  /** See `remoteScopes`. */
  scopes: string;
  /** The worst that ngp says about it. */
  diagnosed: 'error' | 'warning' | null;
  /** Of its entry, when the cache had one. */
  key: string | null;
}

function worst(result: TransformResult | null): Compile['diagnosed'] {
  // ts.DiagnosticCategory.Error
  return !result?.diagnostics.length ? null : result.diagnostics.some(({category}) => category === 1) ? 'error' : 'warning';
}

function templateFilesOf(metadata: FileMetadata): string[] {
  return (metadata?.classes ?? []).flatMap(({component}) => (component?.templateUrl ? [component.templateUrl.resolvedPath] : []));
}

/** Each component, with the file of the NgModule that declares it. */
function ownersOf(metadata: FileMetadata): KeptModule['components'] {
  return (metadata?.classes ?? []).flatMap(({className, component}) => (className && component ? [[className, component.declaringNgModule?.filePath ?? null] as [string, string | null]] : []));
}

/** Each inline style as it's written, and a hash of what it was compiled to. */
function inlineStylesOf(written: FileMetadata, compiled: FileMetadata): NonNullable<KeptOutput['module']>['styles'] {
  return (written?.classes ?? []).flatMap(({className, component}, i) =>
    (component?.styles ?? []).flatMap((css, index) =>
      className && css.trim() !== '' ? [{className, index, css, compiled: contentHash(compiled!.classes[i]!.component!.styles![index]!)}] : [],
    ),
  );
}

function encapsulationsOf(metadata: FileMetadata): Map<string, number> {
  const result = new Map<string, number>();
  for (const cls of metadata?.classes ?? []) {
    if (cls.className && cls.component) {
      result.set(cls.className, cls.component.encapsulation ?? 0);
    }
  }
  return result;
}

/**
 * Runs the analyzer over the whole program and resolves to the number of files it got through.
 *
 * A transform asks for its file's metadata with a synchronous call into the engine, so without
 * this a build analyzes its program one file at a time on Node's main thread, between the
 * transforms that wait for it. The pass does the same work on the engine's threads while the first
 * modules compile. Nothing waits for it: a transform whose file it hasn't reached analyzes that
 * file itself, as before. One that has to tell the analyzer about changed content waits for the end:
 * see `update`.
 * A failure here is not the build's: the transform of the file that caused it reports it.
 */
async function analyzeAhead(analyzer: Analyzer): Promise<number> {
  let files = 0;
  try {
    for await (const chunk of analyzer.analyzeOptimized()) {
      files += chunk.files.length;
    }
  } catch {
    return 0;
  }
  return files;
}

/** How many modules ngp holds on to before it forgets them. */
const MOST_HELD = 32;

/**
 * Makes ngp forget modules, but never while it compiles one. It reads the templates of the
 * components a module uses first and looks them up later, and one that's gone by then has no slots:
 * the module loses its warning about content that misses one (NG8011).
 */
class HeldModules {
  private readonly dropped: string[] = [];
  private readonly waiting: (() => void)[] = [];
  private users = 0;

  constructor(private readonly forget: (files: string[]) => void) {}

  /** Runs `work`, which reads them. */
  async use<T>(work: () => Promise<T>): Promise<T> {
    while (this.dropped.length >= MOST_HELD) {
      await new Promise<void>((resolve) => this.waiting.push(resolve));
    }
    this.users++;
    try {
      return await work();
    } finally {
      this.users--;
      this.forgetDropped();
    }
  }

  /** Nothing compiles this one again. */
  drop(file: string): void {
    this.dropped.push(file);
    this.forgetDropped();
  }

  private forgetDropped(): void {
    if (this.users === 0 && this.dropped.length >= MOST_HELD) {
      this.forget(this.dropped.splice(0));
      this.waiting.splice(0).forEach((resume) => resume());
    }
  }
}

/** Writes a type-check block to its path, if there is one. */
function writeBlock(block: string | null | undefined, blockPath: string): boolean {
  if (!block) {
    return false;
  }
  mkdirSync(path.dirname(blockPath), {recursive: true});
  writeFileSync(blockPath, block);
  return true;
}

/** A transform that's compiling `file`, and whether `confirm` came by meanwhile. */
interface Compiling {
  file: string;
  hasToConfirm: boolean;
}

/** The metadata by `describe`, and what `remoteScopes` made of it, if that's known. */
interface MadeFrom {
  file: string;
  metadata: string;
  scopes?: string;
  /** Whether the page may have a newer template of the file's components than the metadata. */
  hasOwnEdit: boolean;
}

/** `stableJson`, with or without the templates and the inline styles of the file's own components. */
function describe(metadata: FileMetadata, leavesOutTemplates: boolean): string {
  if (!metadata || !leavesOutTemplates) {
    return stableJson(metadata);
  }
  const classes = metadata.classes.map((cls) => (cls.component ? {...cls, component: {...cls.component, template: undefined, styles: undefined}} : cls));
  return stableJson({...metadata, classes});
}

/** How many files `affected` looks at before it goes on to the rest. */
const FIRST = 4;

/** With edits of this many other files in the queue, one leaves a part of the work to the last. */
const MANY_EDITS = 8;

/** Edits further apart than this aren't one burst. */
const BURST_PAUSE_MS = 2_000;

/** How long after the last edit of a burst `confirm` looks at it. */
const CONFIRM_AFTER_MS = 300;

/** How many modules `confirm` compares before it lets the rest of Vite have a turn. */
const CONFIRM_AT_ONCE = 32;

const TS_FILE = /\.[cm]?ts$/;

/** Every template in a file: its text when it's in the file, else where it is. */
function templatesOf(metadata: FileMetadata): string {
  return JSON.stringify(metadata?.classes.map(({component}) => component && [component.template, component.templateUrl?.resolvedPath]));
}

/** Whether a replaced file is a template or a stylesheet, and not a module or data. */
export function isResource(file: string): boolean {
  return !/\.(?:[cm]?[jt]sx?|json)$/.test(file);
}

/** Whether ngp found the NgModule of each component that needs one, and could read what each imports. */
function isResolved(metadata: FileMetadata): boolean {
  return !metadata?.classes.some(({component}) => component && (component.isPoisoned || (component.standalone === false && !component.declaringNgModule)));
}

/** Whether `file` was written since `time`. */
function changedSince(file: string, time: number): boolean {
  const stat = statSync(file, {throwIfNoEntry: false});
  return stat !== undefined && Math.max(stat.mtimeMs, stat.ctimeMs) >= time;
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
