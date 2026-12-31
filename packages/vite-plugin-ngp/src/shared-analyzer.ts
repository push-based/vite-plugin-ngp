import {createRequire} from 'node:module';
import {Declarations, type DeclarationsEngine} from './declarations.js';
import type {AnalysisResult, Analyzer, FileUpdateType, ProgramFile} from './ngp-api.js';

/** The native engine's analyzer for several threads (toolchain/engine/src/shared.rs). */
interface SharedEngineAnalyzer {
  readonly id: number;
  analyzeProgram(): void;
  analyzed(): Promise<{angular: string[]; others: string[]} | null>;
  getMetadataWithoutScopes(file: string): AnalysisResult | null;
  getTemplatesWithSlots(file: string): string[];
  getFileContent(file: string): string;
  readResource(containingFile: string, url: string): unknown;
  canonicalPaths(paths: string[]): string[];
  getTsFileForTemplate(template: string): {tsFilePath: string}[] | null;
  writeLater(path: string, text: string, isRequired: boolean): void;
  written(): Promise<void>;
  updateFileContent(updates: {filePath: string; content: string}[]): string[];
  invalidateFiles(updates: {filePath: string; updateType: FileUpdateType}[]): string[];
  close(): Promise<void>;
}

interface Engine extends DeclarationsEngine {
  SharedAnalyzer?: {
    new (options: {tsconfigPath: string; optimize: boolean; enableHmr: boolean}): SharedEngineAnalyzer;
    attach(id: number): SharedEngineAnalyzer;
    prototype: Partial<SharedEngineAnalyzer>;
  };
}

/** What ngp's `HybridCompiler` asks of an analyzer besides what the plugin does. */
export interface SharedAnalyzer extends Omit<Analyzer, 'setEntryPoints'> {
  /** What a thread attaches with. */
  readonly id: number;
  getFileContent(file: string): Promise<string>;
  /** `getMetadataForFile` without any component's `resolvedDeclarations`. `readScopesLate` adds them. */
  getMetadataWithoutScopes(file: string): Promise<AnalysisResult | null>;
  /**
   * Gives each component of `getMetadataWithoutScopes(file)` its `resolvedDeclarations`, read from
   * the engine when something asks for them.
   */
  readScopesLate(file: string, metadata: AnalysisResult): AnalysisResult;
  /**
   * The template of each class in `file`, or an empty one where that's not a component whose template
   * has an `<ng-content>`.
   */
  getTemplatesWithSlots(file: string): Promise<string[]>;
  /**
   * Writes a file on a thread of the engine's, and its folder if that's not there yet. A required one
   * that can't be written fails `written`; any other is left out.
   */
  writeLater(path: string, text: string, isRequired: boolean): void;
  /** Resolves once everything any thread gave to `writeLater` is on disk. */
  written(): Promise<void>;
  /** Analyzes the whole program on the engine's threads, and hands out its files as they're done. */
  analyzeProgram(): AsyncIterable<ProgramFile[]>;
}

/** Whether the engine has an analyzer that threads can share. One built by an older toolchain doesn't. */
export function canShareAnalyzer(nativeBinding: string): boolean {
  return Boolean((createRequire(import.meta.url)(nativeBinding) as Engine).SharedAnalyzer?.prototype.writeLater);
}

/**
 * An analyzer that several threads can use: a new one for a tsconfig, or by its id, the one another
 * thread made. The engine has to have it: see `canShareAnalyzer`.
 */
export function openSharedAnalyzer(nativeBinding: string, from: {tsconfigPath: string; optimize: boolean; enableHmr: boolean} | number): SharedAnalyzer {
  const binding = createRequire(import.meta.url)(nativeBinding) as Required<Engine>;
  const {SharedAnalyzer: Shared} = binding;
  const declarations = new Declarations(binding);
  const engine = typeof from === 'number' ? Shared.attach(from) : new Shared(from);
  const analyzer = {
    id: engine.id,
    getMetadataForFile: async (file: string) => declarations.metadata(engine, file),
    getFileContent: async (file: string) => engine.getFileContent(file),
    getMetadataWithoutScopes: async (file: string) => engine.getMetadataWithoutScopes(file) ?? null,
    getTemplatesWithSlots: async (file: string) => engine.getTemplatesWithSlots(file),
    readScopesLate(file: string, metadata: AnalysisResult) {
      let whole: AnalysisResult | null | undefined;
      metadata.classes.forEach(({component}, index) => {
        if (component) {
          Object.defineProperty(component, 'resolvedDeclarations', {
            enumerable: true,
            configurable: true,
            get: () => (whole ??= declarations.metadata(engine, file))?.classes[index]?.component?.resolvedDeclarations,
          });
        }
      });
      return metadata;
    },
    readResource: async (containingFile: string, url: string) => engine.readResource(containingFile, url) ?? null,
    canonicalPaths: async (paths: string[]) => engine.canonicalPaths(paths),
    getTsFileForTemplate: async (template: string) => engine.getTsFileForTemplate(template),
    updateFileContent: async (updates: Parameters<Analyzer['updateFileContent']>[0]) => engine.updateFileContent(updates),
    invalidateFiles: async (updates: Parameters<Analyzer['invalidateFiles']>[0]) => engine.invalidateFiles(updates),
    writeLater: (path: string, text: string, isRequired: boolean) => engine.writeLater(path, text, isRequired),
    written: () => engine.written(),
    async *analyzeProgram() {
      engine.analyzeProgram();
      for (let files = await engine.analyzed(); files; files = await engine.analyzed()) {
        yield [...files.angular.map((filePath) => ({filePath})), ...files.others.map((filePath) => ({filePath, unchanged: true}))];
      }
    },
    async *analyzeOptimized() {
      for await (const files of analyzer.analyzeProgram()) {
        yield {files};
      }
    },
    close: () => engine.close(),
  };
  return analyzer;
}
