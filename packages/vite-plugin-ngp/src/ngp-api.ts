// The slice of ngp's API this plugin uses, typed by hand. ngp isn't published, so there's no
// package to take types from; these match `toolchain/out/preprocessor/api.js` at Angular 7450d55 (22.4.0-next.2).

import {existsSync} from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {seeTroubleshooting} from './troubleshooting.js';

export type Engine = 'native' | 'wasm';

export interface MagicStringLike {
  toString(): string;
  hasChanged(): boolean;
  generateMap(options: {hires?: boolean | 'boundary'; source?: string; includeContent?: boolean}): {
    toString(): string;
  };
}

export interface NgpDiagnostic {
  filePath?: string;
  category: number;
  code: number;
  messageText: string;
  span?: {start: number; end: number};
}

export interface ProcessedFile {
  magicString: MagicStringLike;
  diagnostics?: NgpDiagnostic[];
  /** Full-send only: whether it wrote the file's type-check block to `tcbPath`. */
  wroteTcb?: boolean;
}

/** ngp's `FileUpdateType` enum, which crosses into Rust as a number. */
export const FileUpdateType = {Created: 0, Deleted: 1, Changed: 2} as const;
export type FileUpdateType = (typeof FileUpdateType)[keyof typeof FileUpdateType];

/** How one file names a class: an identifier in its own scope, or an import. */
export interface Reference {
  /** The import that brings the class into the file, when it isn't bound there already. */
  consumerImport?: {specifier: string; symbol: string};
  /** The import a type-check block would use. */
  typecheckImport?: {specifier: string; symbol: string};
  /** The identifier the file itself binds the class to. */
  localAlias?: string;
}

/** The NgModule that declares a component, directive or pipe: its file, and its class's id there. */
export interface DeclaringNgModule {
  filePath: string;
  symbolId: number;
}

/** One declaration in a component's compilation scope. */
export interface ScopeDeclaration {
  /** `component`, `directive`, `pipe` or `ngmodule`. */
  declarationType: string;
  /** The declaration's own file. */
  filePath?: string;
  selector?: string;
  /** A pipe's name in templates. */
  pipeName?: string;
  /** A component's slots, where the analyzer knows them. */
  ngContentSelectors?: string[] | null;
  /** The declaration as the file of the component's NgModule names it. */
  refInDeclaringModule?: Reference;
}

export interface ClassMetadata {
  /** The class's id within its file. */
  symbolId: number;
  className?: string;
  component?: {
    /** Whether the component is standalone. NgModule-declared components have `false`. */
    standalone?: boolean;
    /** The NgModule that declares the component, if one does. */
    /** True when something it imports can't be read: ngp compiles it without a scope or a diagnostic. */
    isPoisoned?: boolean;
    declaringNgModule?: DeclaringNgModule;
    /**
     * Everything in the component's compilation scope, used by its template or not. For a
     * component an NgModule declares, that is the module's scope: its declarations, and what
     * the modules it imports export.
     */
    resolvedDeclarations?: ScopeDeclaration[];
    /** The inline `template`, as evaluated. */
    template?: string;
    /** The inline `template` string, as a span of the file. */
    templateSpan?: {start: number; end: number};
    templateUrl?: {url: string; resolvedPath: string; stringLiteralSpan?: {start: number; end: number}};
    /** ViewEncapsulation as its numeric value. Absent means Emulated. */
    encapsulation?: number;
    /** Inline `styles`, as written. */
    styles?: string[];
    /** `styleUrl` has its string literal's span; the entries of a `styleUrls` array don't. */
    styleUrls?: {url: string; resolvedPath: string; stringLiteralSpan?: {start: number; end: number}}[];
  };
  directive?: {declaringNgModule?: DeclaringNgModule};
  pipe?: {declaringNgModule?: DeclaringNgModule};
  /** Set on an `@NgModule` class. `declarations` has each declared class as this file names it. */
  ngModule?: {declarations?: Reference[]};
}

/** What the analyzer knows about one file. */
export interface AnalysisResult {
  filePath: string;
  classes: ClassMetadata[];
  /** The local TypeScript files this file imports or re-exports from, as resolved paths. */
  staticDependencies?: string[];
  /** full-send only: a hash of the whole analysis, which the output cache's key takes in. */
  fingerprint?: string;
}

/** An import, and the file it's in. */
export interface ScannedImport {
  specifier: string;
  importer: string;
}

/** A hash for each file that has one, by its path. */
export type Closures = Pick<ReadonlyMap<string, string>, 'get' | 'has'>;

export interface Analyzer {
  getMetadataForFile(filePath: string): Promise<AnalysisResult | null>;
  /** Tells the analyzer a file changed. Resolves to every file whose analysis is now stale. */
  updateFileContent(updates: {filePath: string; content: string}[]): Promise<string[]>;
  /**
   * Drops each file from the analyzer's in-memory overlay, so it reads the file from disk again (or
   * finds it gone). Resolves to every TypeScript file whose analysis is now stale. Since
   * 22.3.0-next.3 `updateType` matters: `Created` and `Deleted` also make the analyzer resolve
   * module specifiers and read the tsconfig's file list again, which `Changed` doesn't.
   */
  invalidateFiles(updates: {filePath: string; updateType: FileUpdateType}[]): Promise<string[]>;
  /**
   * Replaces the tsconfig's files as what the program starts from. Resolves to every file whose
   * analysis is now stale: none when they're the same files in the same order. Full-send finds them
   * itself.
   */
  setEntryPoints?(files: string[]): Promise<string[]>;
  getTsFileForTemplate(templatePath: string): Promise<{tsFilePath: string}[] | null>;
  /**
   * Analyzes the whole program, yielding its files a chunk at a time. The native engine works
   * through it on its own threads, and a file it has analyzed is then ready for
   * `getMetadataForFile`. `updateFileContent` and `invalidateFiles` cancel a pass under way, which
   * then ends early without an error.
   */
  analyzeOptimized(): AsyncIterable<{files: ProgramFile[]}>;
  /**
   * Not ngp's: `analyzeWhatsAsked` adds it. Analyzes files on the engine's threads, so that
   * `getMetadataForFile` doesn't have to do it on Node's. Safe beside edits and everything else.
   */
  analyzeFiles?(files: string[]): Promise<void>;
  /** Not ngp's either: gives the system back what the engine's threads hold and don't use. */
  trim?(): Promise<void>;
  /** Not ngp's either. Holds edits back while `work` asks the analyzer things from another thread. */
  whileUnedited?(work: () => Promise<void>): Promise<void>;
  /**
   * Not ngp's either. `analyzeFiles` for one file whose metadata is asked for next: the engine's
   * threads get that ready too. The next `getMetadataForFile` takes it, unless there's an edit first.
   */
  prepareMetadata?(file: string): Promise<void>;
  /**
   * Not ngp's either. For each module of the program, a hash of all that its analysis follows from,
   * edits included: see toolchain/engine/src/closures.rs. Null when the program can't be read.
   *
   * After an edit it only makes those again that can be another. With `isThorough` it looks at every
   * template too, for a change nobody reported.
   */
  closures?(isThorough?: boolean): Promise<Closures | null>;
  /** Nor this: a hash of each file, or null when one has changed since `unlessSince`. */
  hashFiles?(files: string[], unlessSince: number | null): Promise<string[] | null>;
  /**
   * Nor this: the program's files that have changed since then, by `Date.now()`, whether or not the
   * analyzer heard of it. Null when the program can't be read.
   */
  changedSince?(time: number): Promise<string[] | null>;
  /**
   * Not ngp's either. Starts a scan for the packages the program loads: a function that says which
   * imports the scan goes on with from a file, or null for a file it has to read. `followsPaths` is
   * whether Vite resolves the tsconfig's `paths` as well. Resolves to null when the program can't be
   * read.
   */
  scanImports?(followsPaths: boolean): Promise<((file: string) => ScannedImport[] | null) | null>;
  /** The one threads share (shared-analyzer.ts) resolves a promise once it has given its memory back. */
  close(): void | Promise<void>;
}

/** A file the analyzer went through. */
export interface ProgramFile {
  filePath: string;
  /** Full-send only: a compile leaves the file as it is. */
  unchanged?: boolean;
}

export interface HybridCompiler {
  readonly analyzer: Analyzer;
  /**
   * Drops ngp's cached analysis and metadata for `invalidatedTsFiles`, for invalidations already
   * sent to the analyzer directly. With no `updates`, nothing is recorded for incremental emit.
   */
  applyInvalidations(updates: readonly {filePath: string; updateType: FileUpdateType}[], invalidatedTsFiles: readonly string[]): void;
  /** `metadata` is the analyzer's result for the file, if already fetched; ngp looks it up otherwise. */
  /** Full-send only: with `tcbPath`, it writes the file's type-check block there, if it has one. */
  processFile(filePath: string, content: string, metadata?: AnalysisResult, tcbPath?: string): Promise<ProcessedFile>;
  /**
   * The components that get no `dependencies`, as `<file>#<Class>`: something else sets their
   * scope with `ɵɵsetComponentScope`. ngp's own driver works the set out for each chunk of files
   * it compiles together and passes it to `processFile`. `HybridCompiler` doesn't declare this
   * property, but ngp's processor reads it off the compiler when no chunk is passed, and
   * `emitHmrUpdateModule`, which takes no chunk, compiles with a copy of the compiler. So a set
   * assigned here reaches both a file's compile and its update modules. See remote-scopes.ts.
   */
  remoteScopedClasses?: Set<string>;
  /** The update module for one component, as TypeScript, or null if HMR is off. */
  emitHmrUpdateModule(filePath: string, className: string): Promise<string | null>;
  /**
   * The file's type-check block (what the CLI writes as `.ngtypecheck.ts`), or null if the file
   * has no components or directives to check. Cached until the file is invalidated. Optimize mode only.
   */
  getTcbForFile(filePath: string): Promise<string | null>;
  /**
   * What's wrong with the tsconfig's `angularCompilerOptions`, found when the compiler is built
   * and never part of `processFile`'s diagnostics: an `extendedDiagnostics` check or category
   * that doesn't exist, or `extendedDiagnostics` next to `strictTemplates: false`. With any of
   * these ngp keeps compiling but runs no extended diagnostic at all, where ngtsc stops.
   */
  readonly optionDiagnostics: readonly {code: number; category: number; messageText: string}[];
  /**
   * Full-send only: `getMetadataForFile` and `processFile` in one, from the text the analyzer has.
   * `processed` is null when the file has inline styles, which the plugin compiles first.
   */
  compileFile?(filePath: string, tcbPath?: string): Promise<{content: string; metadata: AnalysisResult | null; processed: ProcessedFile | null}>;
  /**
   * Full-send only (full-send.ts): writes the type-check block of each file that has one to the path
   * beside it, and resolves to the paths written.
   */
  writeTcbs?(files: [file: string, path: string][]): Promise<string[]>;
  /**
   * Full-send only: it writes blocks in the background. Resolves once every one handed over so far
   * is on disk, also after the analyzer is closed.
   */
  tcbsWritten?(): Promise<void>;
}

/** Which stylesheet ngp is asking `transformStylesheet` about. */
export type StylesheetContext =
  | {origin: 'external'; id: string; idKind?: 'path' | 'virtual'; containingFile: string; className: string}
  | {origin: 'component' | 'template'; containingFile: string; className: string; index: number};

export interface HybridCompilerOptions {
  optimize: boolean;
  /**
   * `partial` emits declarations for the consumer's linker (`ɵɵngDeclareComponent`) instead of
   * final definitions. Since Angular 22.4.0-next.2. Default: full.
   */
  compilationMode?: 'full' | 'partial';
  /**
   * Called for every stylesheet of a component before ngp scopes it: `styleUrl` files, which ngp
   * reads itself, inline `styles`, and a template's `<style>` blocks. Resolves to the CSS to use,
   * or null to keep the text as it is. Only reached for `styleUrl` files without
   * `externalRuntimeStyles`.
   */
  transformStylesheet?: (code: string, context: StylesheetContext) => Promise<{code: string; dependencies?: string[]} | null>;
  tcbConfig: unknown;
  rootDir: string;
  supportJitMode?: boolean;
  enableHmr: boolean;
  /** Keep whitespace in templates. A component's own `preserveWhitespaces` wins. */
  preserveWhitespaces?: boolean;
  /**
   * Fingerprint every file's inputs and keep its processed output, to reuse across the rebuilds of
   * a session. ngp defaults to true.
   */
  incremental?: boolean;
  /**
   * Leave `styleUrl` files out of the component and emit `ɵɵExternalStylesFeature([paths])`, for
   * the runtime to load them. Inline styles are compiled in either way.
   */
  externalRuntimeStyles: boolean;
  /** Add legacy message ids (`␟<id>`) to each `$localize` message. ngp defaults to true, like ngc. */
  enableI18nLegacyMessageIdFormat?: boolean;
  i18nNormalizeLineEndingsInICUs?: boolean;
  /** Closure Compiler message names only (`MSG_EXTERNAL_<id>`); no effect on `$localize`. */
  i18nUseExternalIds?: boolean;
}

export interface NgpApi {
  createAnalyzer(
    tsconfigPath: string,
    options: {optimize: boolean; enableHmr: boolean; backend: Engine; nativeBinding?: string; wasmBinding?: string},
  ): Promise<Analyzer>;
  HybridCompiler: new (analyzer: Analyzer, options: HybridCompilerOptions) => HybridCompiler;
  buildTypeCheckingConfig(ngOptions: unknown, enableTemplateTypeChecker: boolean): unknown;
}

/**
 * The ngp build inside the published package, which toolchain/bundle.mjs assembles before a
 * release. A clone of the repo has none: there, `toolchain` or NGP_TOOLCHAIN points at
 * toolchain/out.
 */
export const BUNDLED_TOOLCHAIN = fileURLToPath(new URL('../ngp/', import.meta.url));

/** The platforms the published package carries a native engine for, as `<platform>-<arch>`. */
export const NATIVE_PLATFORMS = ['darwin-arm64', 'darwin-x64', 'linux-x64', 'linux-arm64', 'win32-x64'];

/** The toolchain to load: the option, then NGP_TOOLCHAIN, then the bundled build if there is one. */
export function resolveToolchain(option: string | undefined, env = process.env): string {
  const dir = option ?? env['NGP_TOOLCHAIN'] ?? (existsSync(BUNDLED_TOOLCHAIN) ? BUNDLED_TOOLCHAIN : undefined);
  if (!dir) {
    throw new Error(
      'vite-plugin-ngp: no ngp build found. This copy of the plugin has none bundled, so set the ' +
        '`toolchain` option or NGP_TOOLCHAIN to an ngp build, such as the repo\'s toolchain/out.' + seeTroubleshooting('no-ngp-build'),
    );
  }
  return dir;
}

/**
 * The native engine for this machine. The published package keeps one per platform under
 * `engines/native/<platform>-<arch>/`; `pnpm toolchain` writes the host's to `engines/native/`.
 * The per-platform builds link against glibc, so they're skipped on musl (Alpine).
 */
export function nativeBindingPath(toolchainDir: string, platform = `${process.platform}-${process.arch}`, musl = isMusl()) {
  const perPlatform = path.join(toolchainDir, 'engines/native', platform, 'ng_analyze.node');
  if (!musl && existsSync(perPlatform)) return perPlatform;
  const host = path.join(toolchainDir, 'engines/native/ng_analyze.node');
  if (existsSync(host)) return host;
  const missing = `vite-plugin-ngp: ${toolchainDir} has no native ngp engine for ${platform}${musl ? ' (musl)' : ''}. `;
  // The wasm engine reads paths by Unix rules, so on Windows it can't find the app's tsconfig.
  if (platform.startsWith('win32-')) {
    throw new Error(
      missing +
        `The package carries a Windows engine for x64 only, and \`engine: 'wasm'\` doesn't work on ` +
        `Windows. Run it under WSL 2, which gets the Linux engine.` + seeTroubleshooting('no-native-engine'),
    );
  }
  throw new Error(
    missing +
      `Set \`engine: 'wasm'\`, which analyzes up to twice as slowly, or build ngp on this machine ` +
      `with \`pnpm toolchain\` in the vite-plugin-ngp repo.` + seeTroubleshooting('no-native-engine'),
  );
}

let musl: boolean | undefined;

/** Asked for more than once while a server starts, and Node writes a whole report about itself to tell. */
function isMusl() {
  return (musl ??= readsMusl());
}

function readsMusl() {
  if (process.platform !== 'linux') return false;
  const report = process.report?.getReport() as {header?: {glibcVersionRuntime?: string}} | undefined;
  return !report?.header?.glibcVersionRuntime;
}

/**
 * Loads ngp from a toolchain directory: `preprocessor/api.js` and `engines/{native,wasm}/`, as
 * `pnpm toolchain` lays out toolchain/out and toolchain/bundle.mjs lays out the bundled build.
 */
export async function loadNgp(toolchainDir: string, engine: Engine) {
  const apiPath = path.join(toolchainDir, 'preprocessor/api.js');
  const binding =
    engine === 'native'
      ? {nativeBinding: nativeBindingPath(toolchainDir)}
      : {wasmBinding: path.join(toolchainDir, 'engines/wasm/ng_analyze.js')};
  for (const file of [apiPath, ...Object.values(binding)]) {
    await fs.access(file).catch(() => {
      throw new Error(
        `vite-plugin-ngp: ${file} not found. Build ngp with \`pnpm toolchain\` in the ` +
          `vite-plugin-ngp repo root, then point the plugin's \`toolchain\` option or ` +
          `NGP_TOOLCHAIN at its toolchain/out directory.` + seeTroubleshooting('toolchain-file-missing'),
      );
    });
  }
  const api = (await import(pathToFileURL(apiPath).href)) as NgpApi;
  return {api, binding};
}
