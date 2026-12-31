// Experimental, bench/full-send only: compiles with full-send, the pure-Rust Angular compiler
// from alxhub/angular's full-send branch, instead of ngp's HybridCompiler. It builds the
// `analyzer`, `hybrid` and `typeCheckHybrid` NgpCompiler expects out of one FullSendCompiler from
// the `fullsend-native` engine, so NgpCompiler's own code paths stay the same.

import {createHash} from 'node:crypto';
import * as fs from 'node:fs/promises';
import {createRequire} from 'node:module';
import * as path from 'node:path';
import type {StylesheetPreprocessor} from './compiler.js';
import {angularEncapsulateStyle} from './styles.js';
import type {AnalysisResult, Analyzer, FileUpdateType, HybridCompiler, HybridCompilerOptions, NgpDiagnostic, ProcessedFile, ScannedImport} from './ngp-api.js';

/** The `fullsend-native` engine's compiler. Compiles and analysis run on threads of its own. */
interface FullSendCompiler {
  optionDiagnostics(): string;
  getMetadataForFile(filePath: string): Promise<string | null>;
  /** Starts analyzing the whole program ahead of the compiles. */
  analyzeAhead(): void;
  /** The files that pass has finished since the last call, or null when there are no more. */
  analyzed(): Promise<{angular: string[]; others: string[]} | null>;
  /** The text, the metadata and the output in one call. No output with inline styles to compile first. */
  compileFile(filePath: string, tcbPath?: string): Promise<{content: string; metadata: string | null; output: FullSendResult | null}>;
  updateFileContent(updatesJson: string): string;
  invalidateFiles(updatesJson: string): string;
  getTsFileForTemplate(templatePath: string): Promise<string | null>;
  processFile(filePath: string, code: string, stylesJson?: string, tcbPath?: string): Promise<FullSendResult>;
  /**
   * The type-check block: the one the file's compile generated, with `emitTcb`, else one made on
   * its own and reused until the file or a component it uses is edited.
   */
  getTcbForFile(filePath: string, code?: string): Promise<string | null>;
  /** Writes the block of each `[file, path]` that has one; resolves to the paths written. */
  writeTcbs(filesJson: string): Promise<string[]>;
  /** Resolves once every block handed over so far is on disk. */
  tcbsWritten(): Promise<void>;
  emitHmrUpdateModule(filePath: string, className: string, stylesJson?: string): string | null;
  /** Whether a component, as `<file>#<Class>`, gets no `dependencies`: its NgModule sets its scope. */
  setRemoteScoped(classKey: string, isScoped: boolean): void;
  /** Resolves once the program is read, to whether it could be. */
  hasProgram(): Promise<boolean>;
  trim(): Promise<void>;
  /** Resolves once the memory is back with the system. */
  close(): Promise<void>;
}

/** Hybrid reads this set as it compiles; full-send is told of each change. */
class RemoteScopedClasses extends Set<string> {
  constructor(private readonly compiler: FullSendCompiler) {
    super();
  }

  override add(classKey: string): this {
    if (!this.has(classKey)) {
      this.compiler.setRemoteScoped(classKey, true);
    }
    return super.add(classKey);
  }

  override delete(classKey: string): boolean {
    const had = super.delete(classKey);
    if (had) {
      this.compiler.setRemoteScoped(classKey, false);
    }
    return had;
  }
}

interface FullSendBinding {
  encapsulateStyle(css: string, componentId: string): string;
  FullSendCompiler: new (requestJson: string) => FullSendCompiler;
  ProgramScan: new (compiler: FullSendCompiler, followsPaths: boolean) => {imports(file: string): ScannedImport[] | null};
}

interface FullSendResult {
  code?: string;
  map?: string;
  /** JSON `NgpDiagnostic[]`. */
  diagnostics: string;
  /** Whether the type-check block is now at `tcbPath`. */
  wroteTcb: boolean;
}

/** What NgpCompiler has that hybrid takes through its analyzer or its own options. */
export interface FullSendContext {
  /** The analyzer's metadata with inline styles compiled, or null when they ship as written. */
  styledMetadata: ((file: string) => Promise<AnalysisResult | null>) | null;
  /** For a library: compiles a `styleUrl` file, which goes into the component. */
  stylesheet: StylesheetPreprocessor | null;
  sourceMaps: boolean;
  /** Each module is compiled once, so its type-check block is kept for the check that follows. */
  oneShot: boolean;
  /** A build that needs a few modules, and the rest of the program only as far as those lead to it. */
  few: boolean;
  /**
   * There is an output cache. Its key covers a file's whole analysis, of which the engine only
   * hands over what the plugin reads: with this it adds a hash of the rest.
   */
  cached: boolean;
  /** Where the engine keeps which files the program has, and what they import, for the next run. */
  recordPath: string | null;
}

export function fullSendBindingPath(toolchainDir: string): string {
  return path.join(toolchainDir, 'engines/fullsend-native/ng_fullsend.node');
}

/**
 * `encapsulateStyle` of `@angular/compiler`, without loading it. JavaScript counts a byte order
 * mark as white space and Rust doesn't, and U+0085 is the other way around, so a rule after either
 * is scoped differently: Angular's own takes those.
 */
export function fullSendEncapsulateStyle(toolchainDir: string, css: string, componentId: string): string {
  if (/[\ufeff\u0085]/.test(css)) {
    return angularEncapsulateStyle(css, componentId);
  }
  return (createRequire(import.meta.url)(fullSendBindingPath(toolchainDir)) as FullSendBinding).encapsulateStyle(css, componentId);
}

/** A hash of the binding, for the output cache: preprocessor/ alone doesn't say which full-send built it. */
export async function fullSendId(toolchainDir: string): Promise<string> {
  return `fullsend:${createHash('sha256').update(await fs.readFile(fullSendBindingPath(toolchainDir))).digest('hex')}`;
}

/**
 * Loads the binding and builds one compiler. Its `getTcbForFile` generates type-check blocks with
 * whitespace preserved and no HMR, as `typeCheckHybrid` does for ngp, from the same analyzer.
 */
export async function createFullSend(
  toolchainDir: string,
  tsconfigPath: string,
  options: Omit<HybridCompilerOptions, 'tcbConfig' | 'optimize'>,
  context: FullSendContext,
): Promise<{analyzer: Analyzer; hybrid: HybridCompiler; typeCheckHybrid: HybridCompiler}> {
  const bindingPath = fullSendBindingPath(toolchainDir);
  await fs.access(bindingPath).catch(() => {
    throw new Error(
      `vite-plugin-ngp: ${bindingPath} not found. \`compiler: 'full-send'\` needs a toolchain built ` +
        `with the fullsend-native engine.`,
    );
  });
  const require = createRequire(import.meta.url);
  const {FullSendCompiler, ProgramScan} = require(bindingPath) as FullSendBinding;
  const request = {
    tsconfigPath,
    rootDir: options.rootDir,
    enableHmr: options.enableHmr,
    externalRuntimeStyles: options.externalRuntimeStyles,
    supportJitMode: options.supportJitMode,
    enableI18nLegacyMessageIdFormat: options.enableI18nLegacyMessageIdFormat,
    i18nNormalizeLineEndingsInICUs: options.i18nNormalizeLineEndingsInICUs,
    i18nUseExternalIds: options.i18nUseExternalIds,
    partial: options.compilationMode === 'partial',
    angularVersion: (require('@angular/compiler/package.json') as {version: string}).version,
    transformStyles: context.styledMetadata !== null || context.stylesheet !== null,
    sourceMaps: context.sourceMaps,
    emitTcb: context.oneShot,
    fingerprint: context.cached,
    // A dev server or Vitest compiles the modules it's asked for, often a small part of the program.
    fewFiles: !context.oneShot || context.few,
    recordPath: context.oneShot && !context.few ? null : context.recordPath,
  };
  const main = new FullSendCompiler(JSON.stringify(request));

  /** The compiled styles of a file's components, as the engine takes them. */
  const stylesOf = async (metadata: AnalysisResult | null | undefined): Promise<string | undefined> => {
    if (!metadata || !request.transformStyles) {
      return undefined;
    }
    const inline: Record<string, string[]> = {};
    const external: Record<string, string> = {};
    for (const {className, component} of metadata.classes) {
      if (className && component?.styles?.length) {
        inline[className] = component.styles;
      }
      if (context.stylesheet) {
        for (const {resolvedPath} of component?.styleUrls ?? []) {
          external[resolvedPath] = (await context.stylesheet(await fs.readFile(resolvedPath, 'utf8'), resolvedPath)).css;
        }
      }
    }
    return JSON.stringify({inline, external});
  };

  const analyzer: Analyzer = {
    async getMetadataForFile(filePath) {
      const json = await main.getMetadataForFile(filePath);
      return json ? (JSON.parse(json) as AnalysisResult) : null;
    },
    async updateFileContent(updates) {
      return JSON.parse(main.updateFileContent(JSON.stringify(updates))) as string[];
    },
    async invalidateFiles(updates: {filePath: string; updateType: FileUpdateType}[]) {
      return JSON.parse(main.invalidateFiles(JSON.stringify(updates))) as string[];
    },
    async getTsFileForTemplate(templatePath) {
      return tsFilesFor(await main.getTsFileForTemplate(templatePath));
    },
    async *analyzeOptimized() {
      main.analyzeAhead();
      for (let ready = await main.analyzed(); ready; ready = await main.analyzed()) {
        yield {files: [...ready.angular.map((filePath) => ({filePath})), ...ready.others.map((filePath) => ({filePath, unchanged: true}))]};
      }
    },
    async scanImports(followsPaths) {
      if (!(await main.hasProgram())) {
        return null;
      }
      const scan = new ProgramScan(main, followsPaths);
      return (file) => scan.imports(file);
    },
    trim() {
      return main.trim();
    },
    close() {
      return main.close();
    },
  };

  const hybrid = {
    analyzer,
    optionDiagnostics: JSON.parse(main.optionDiagnostics()) as HybridCompiler['optionDiagnostics'],
    remoteScopedClasses: new RemoteScopedClasses(main),
    // full-send keeps its own per-file state, invalidated by the edits the analyzer forwards.
    applyInvalidations() {},
    async processFile(filePath: string, content: string, metadata?: AnalysisResult, tcbPath?: string): Promise<ProcessedFile> {
      return processedFile(filePath, content, await main.processFile(filePath, content, await stylesOf(metadata), tcbPath));
    },
    async compileFile(filePath: string, tcbPath?: string) {
      const {content, metadata, output} = await main.compileFile(filePath, tcbPath);
      return {
        content,
        metadata: metadata ? (JSON.parse(metadata) as AnalysisResult) : null,
        processed: output && processedFile(filePath, content, output),
      };
    },
    async emitHmrUpdateModule(filePath: string, className: string) {
      return main.emitHmrUpdateModule(filePath, className, await stylesOf(await context.styledMetadata?.(filePath)));
    },
    async getTcbForFile(filePath: string) {
      return main.getTcbForFile(filePath);
    },
    writeTcbs(files: [string, string][]) {
      return main.writeTcbs(JSON.stringify(files));
    },
    tcbsWritten() {
      return main.tcbsWritten();
    },
  } satisfies HybridCompiler;

  const typeCheckHybrid = {
    analyzer,
    optionDiagnostics: [],
    applyInvalidations() {},
    async processFile(): Promise<ProcessedFile> {
      throw new Error('vite-plugin-ngp: full-send compiles modules on its main compiler only');
    },
    async emitHmrUpdateModule() {
      return null;
    },
    // The text the analyzer has: the last content it was sent, else the file on disk.
    async getTcbForFile(filePath: string) {
      return main.getTcbForFile(filePath);
    },
  } satisfies HybridCompiler;

  return {analyzer, hybrid, typeCheckHybrid};
}

function processedFile(file: string, content: string, result: FullSendResult): ProcessedFile {
  return {
    magicString: magicString(file, content, result),
    diagnostics: result.diagnostics === '[]' ? [] : (JSON.parse(result.diagnostics) as NgpDiagnostic[]),
    wroteTcb: result.wroteTcb,
  };
}

/** What `transform()` reads off ngp's MagicString, from full-send's result. Null code means unchanged. */
function magicString(file: string, original: string, result: FullSendResult): ProcessedFile['magicString'] {
  return {
    toString: () => result.code ?? original,
    hasChanged: () => result.code != null,
    generateMap: () => ({
      toString: () => result.map ?? JSON.stringify({version: 3, sources: [file], sourcesContent: [original], names: [], mappings: ''}),
    }),
  };
}

/**
 * The analyzer's `getTsFileForTemplate` result from full-send's string: a JSON list of usages
 * (`{tsFilePath}` objects or plain paths), or a single path.
 */
function tsFilesFor(result: string | null): {tsFilePath: string}[] | null {
  if (!result) {
    return null;
  }
  if (!result.trimStart().startsWith('[')) {
    return [{tsFilePath: result}];
  }
  const usages = JSON.parse(result) as (string | {tsFilePath: string})[];
  return usages.map((usage) => (typeof usage === 'string' ? {tsFilePath: usage} : usage));
}
