import type {AnalysisResult, ScopeDeclaration} from './ngp-api.js';
import {fromEngineDeep} from './windows-paths.js';

/** `getMetadataForFile` as the engine numbers it (toolchain/engine/src/scopes.rs). */
interface NumberedMetadata {
  metadata: AnalysisResult;
  scopes: (Uint32Array | null | undefined)[];
  added: ScopeDeclaration[];
}

interface EngineDeclarations {
  metadata(analyzer: object, file: string): NumberedMetadata | null;
  sharedMetadata(analyzer: object, file: string): NumberedMetadata | null;
  /** `metadata`, from an analyzer that threads share. */
  metadataOfShared?(analyzer: object, file: string): NumberedMetadata | null;
  hash?(analyzer: object, file: string): Promise<HashedMetadata | null>;
  hashShared?(analyzer: object, file: string): Promise<HashedMetadata | null>;
  hashed(metadata: HashedMetadata): NumberedMetadata | null;
}

/** A file's metadata as the engine's threads leave it. Only the engine can read it. */
export type HashedMetadata = object & {readonly hashed?: never};

/** What our engine exports for it. Missing from one an older toolchain built. */
export interface DeclarationsEngine {
  Analyzer: new () => object;
  Declarations?: new () => EngineDeclarations;
}

/**
 * How many declarations to hold on to. An edit that moves a class gives everyone who can use it a
 * new one, so a dev server that ran for days would keep them all. The largest app we've measured
 * has 2,800.
 */
const MOST = 50_000;

/**
 * Files' metadata, in which equal declarations are the same object. A component that an NgModule
 * declares has the module's whole scope in `resolvedDeclarations`, a megabyte in a large app, and
 * every component next to it has it again. ngp only reads them.
 */
export class Declarations {
  private numbered: EngineDeclarations;
  private known: ScopeDeclaration[] = [];
  /** Starts over with `known`, so that no two scopes ever have the same `toJSON`. */
  private round = 0;

  constructor(
    private readonly engine: Required<DeclarationsEngine>,
    private readonly most = MOST,
  ) {
    this.numbered = new engine.Declarations();
  }

  /** `analyzer.getMetadataForFile(file)`, for the engine's own `Analyzer` or its `SharedAnalyzer`. */
  metadata(analyzer: object, file: string): AnalysisResult | null {
    return this.answer((numbered) => (analyzer instanceof this.engine.Analyzer ? numbered.metadata(analyzer, file) : numbered.sharedMetadata(analyzer, file)));
  }

  /** `metadata`, as the engine's own `Analyzer` has it, whichever of the two is asked. */
  plain(analyzer: object, file: string): AnalysisResult | null {
    return this.answer((numbered) => (analyzer instanceof this.engine.Analyzer ? numbered.metadata(analyzer, file) : numbered.metadataOfShared!(analyzer, file)));
  }

  /**
   * As much of `metadata` as the engine's threads can do, for `hashed`. Resolves to null when there's
   * nothing to make the rest from: the file has none, or an older toolchain built the engine.
   */
  async hash(analyzer: object, file: string): Promise<HashedMetadata | null> {
    return (await (analyzer instanceof this.engine.Analyzer ? this.numbered.hash?.(analyzer, file) : this.numbered.hashShared!(analyzer, file))) ?? null;
  }

  /** The rest of it. Null if it was read before, or if this has started over since. */
  hashed(metadata: HashedMetadata): AnalysisResult | null {
    return this.answer((numbered) => numbered.hashed(metadata));
  }

  private answer(ask: (numbered: EngineDeclarations) => NumberedMetadata | null): AnalysisResult | null {
    if (this.known.length > this.most) {
      this.numbered = new this.engine.Declarations();
      this.known = [];
      this.round++;
    }
    const answer = ask(this.numbered);
    if (!answer) {
      return null;
    }
    if (process.platform === 'win32') {
      // Before the scopes are put together: they'd be gone through again with every file.
      fromEngineDeep(answer.added);
      fromEngineDeep(answer.metadata);
    }
    for (const declaration of answer.added) {
      this.known.push(declaration);
    }
    answer.metadata.classes.forEach(({component}, index) => {
      const numbers = answer.scopes[index];
      if (component && numbers) {
        component.resolvedDeclarations = this.scope(numbers);
      }
    });
    return answer.metadata;
  }

  private scope(numbers: Uint32Array): ScopeDeclaration[] {
    const scope = Array.from(numbers, (number) => this.known[number]!);
    // ngp tells the declarations of one scope apart by object, equal or not.
    if (new Set(numbers).size < numbers.length) {
      const seen = new Set<ScopeDeclaration>();
      scope.forEach((declaration, index) => {
        if (seen.has(declaration)) {
          scope[index] = {...declaration};
        }
        seen.add(declaration);
      });
    }
    // ngp compares a file's metadata as JSON with what it was before an edit. The numbers say the
    // same as a megabyte of declarations: equal ones have equal numbers.
    return Object.defineProperty(scope, 'toJSON', {value: () => `${this.round}:${numbers.join()}`});
  }
}
