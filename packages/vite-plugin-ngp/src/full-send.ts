// Experimental, bench/full-send only: compiles with full-send, the pure-Rust Angular compiler
// from alxhub/angular's full-send branch, instead of ngp's HybridCompiler. It builds the
// `analyzer`, `hybrid` and `typeCheckHybrid` NgpCompiler expects out of one FullSendCompiler from
// the `fullsend-native` engine, so NgpCompiler's own code paths stay the same.

import {createHash} from 'node:crypto';
import * as fs from 'node:fs/promises';
import {createRequire} from 'node:module';
import * as path from 'node:path';
import type {AnalysisResult, Analyzer, FileUpdateType, HybridCompiler, HybridCompilerOptions, NgpDiagnostic, ProcessedFile} from './ngp-api.js';

/** The `fullsend-native` engine's compiler. Complex values cross as JSON strings. */
interface FullSendCompiler {
  optionDiagnostics(): string;
  getMetadataForFile(filePath: string): string | null;
  updateFileContent(updatesJson: string): string;
  invalidateFiles(updatesJson: string): string;
  getTsFileForTemplate(templatePath: string): string | null;
  processFile(filePath: string, code: string): string;
  /** The type-check block alone, reused until the file or a component it uses is edited. */
  getTcbForFile(filePath: string, code?: string): string | null;
  emitHmrUpdateModule(filePath: string, className: string): string | null;
  close(): void;
}

interface FullSendBinding {
  FullSendCompiler: new (requestJson: string) => FullSendCompiler;
}

interface FullSendResult {
  code: string | null;
  map: string | null;
  diagnostics: NgpDiagnostic[];
  tcbCode: string | null;
}

export function fullSendBindingPath(toolchainDir: string): string {
  return path.join(toolchainDir, 'engines/fullsend-native/ng_fullsend.node');
}

/** A hash of the binding, for the output cache: preprocessor/ alone doesn't say which full-send built it. */
export async function fullSendId(toolchainDir: string): Promise<string> {
  return `fullsend:${createHash('sha256').update(await fs.readFile(fullSendBindingPath(toolchainDir))).digest('hex')}`;
}

/**
 * Loads the binding and builds one compiler. Its `getTcbForFile` generates type-check blocks with
 * whitespace preserved and no HMR, as `typeCheckHybrid` does for ngp, from the same analyzer.
 *
 * Not supported: NgModule remote scoping (the caller turns it off) and preprocessed inline styles.
 */
export async function createFullSend(
  toolchainDir: string,
  tsconfigPath: string,
  options: Omit<HybridCompilerOptions, 'tcbConfig' | 'optimize'>,
): Promise<{analyzer: Analyzer; hybrid: HybridCompiler; typeCheckHybrid: HybridCompiler}> {
  const bindingPath = fullSendBindingPath(toolchainDir);
  await fs.access(bindingPath).catch(() => {
    throw new Error(
      `vite-plugin-ngp: ${bindingPath} not found. \`compiler: 'full-send'\` needs a toolchain built ` +
        `with the fullsend-native engine.`,
    );
  });
  const {FullSendCompiler} = createRequire(import.meta.url)(bindingPath) as FullSendBinding;
  const request = {
    tsconfigPath,
    rootDir: options.rootDir,
    enableHmr: options.enableHmr,
    externalRuntimeStyles: options.externalRuntimeStyles,
    supportJitMode: options.supportJitMode,
    enableI18nLegacyMessageIdFormat: options.enableI18nLegacyMessageIdFormat,
    i18nNormalizeLineEndingsInICUs: options.i18nNormalizeLineEndingsInICUs,
    i18nUseExternalIds: options.i18nUseExternalIds,
  };
  const main = new FullSendCompiler(JSON.stringify({...request, emitTcb: false}));

  const analyzer: Analyzer = {
    async getMetadataForFile(filePath) {
      const json = main.getMetadataForFile(filePath);
      return json ? (JSON.parse(json) as AnalysisResult) : null;
    },
    async updateFileContent(updates) {
      return JSON.parse(main.updateFileContent(JSON.stringify(updates))) as string[];
    },
    async invalidateFiles(updates: {filePath: string; updateType: FileUpdateType}[]) {
      return JSON.parse(main.invalidateFiles(JSON.stringify(updates))) as string[];
    },
    async getTsFileForTemplate(templatePath) {
      return tsFilesFor(main.getTsFileForTemplate(templatePath));
    },
    close() {
      main.close();
    },
  };

  const hybrid = {
    analyzer,
    optionDiagnostics: JSON.parse(main.optionDiagnostics()) as HybridCompiler['optionDiagnostics'],
    // full-send keeps its own per-file state, invalidated by the edits the analyzer forwards.
    applyInvalidations() {},
    async processFile(filePath: string, content: string): Promise<ProcessedFile> {
      const result = JSON.parse(main.processFile(filePath, content)) as FullSendResult;
      return {magicString: magicString(filePath, content, result), diagnostics: result.diagnostics};
    },
    async emitHmrUpdateModule(filePath: string, className: string) {
      return main.emitHmrUpdateModule(filePath, className);
    },
    async getTcbForFile(): Promise<string | null> {
      throw new Error('vite-plugin-ngp: full-send generates type-check blocks on its type-check compiler only');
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

/** What `transform()` reads off ngp's MagicString, from full-send's result. Null code means unchanged. */
function magicString(file: string, original: string, result: FullSendResult): ProcessedFile['magicString'] {
  return {
    toString: () => result.code ?? original,
    hasChanged: () => result.code !== null,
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
