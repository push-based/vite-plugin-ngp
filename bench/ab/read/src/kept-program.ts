// What a build keeps of its program, so that the next one analyzes and compiles only what changed.
//
// The output cache already saves generating a module's code twice, but its keys hold the module's
// analysis, so finding an entry takes an analysis of the whole program. Here each module has a hash
// of everything its analysis can follow from (toolchain/engine/src/closures.rs): the module, what it
// imports, and where an NgModule may declare its classes, that module. It takes a look at when each
// file changed, or a read of the files where that says nothing, as after a fresh checkout. A module
// with the hash it had last time has the entry it had last time.
//
// A wrong match would put stale code in a build without a word. So whatever the hash doesn't cover
// is compared too: the module's own template and stylesheets, what its inline styles read, those
// styles compiled again (`KeptOutput.styles`), and everything the plugin and the app configure
// (`identity`). When a file changed while the build ran, it keeps nothing.

import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import type {CompiledModule, ComponentStyle, InlineStylePreprocessor, TransformResult} from './compiler.js';
import type {OutputCache} from './output-cache.js';
import {NO_HASH, nthHash, readProgram, type ReadingProgram} from './program-files.js';

/** What our engine exports for this (toolchain/engine/src/lib.rs). */
interface Engine {
  /** 16 bytes for each file's content, zeros for one that isn't there. Null when one has changed since. */
  hashFiles?(files: string[], unlessSince: number | null): Promise<Buffer | null>;
  /** The content of each file, one after the other, and where each ends. Nothing for one that isn't there. */
  readFiles?(files: string[]): Promise<{bytes: Buffer; ends: Uint32Array}>;
}

/** An entry of the output cache that a build on threads wrote: everything a later one asks about the module. */
export interface KeptOutput {
  result: TransformResult | null;
  block?: string | null;
  /** Null in an entry Vitest or a dev server wrote. */
  module?: {
    /** `contentHash` of the code it was compiled from. */
    content: string;
    encapsulations: [className: string, encapsulation: number][];
    componentStyles: ComponentStyle[];
    /** See `TransformResult`. */
    templates?: string[];
    styleDependencies?: string[];
    /** Each inline style as written, and a hash of the CSS it became. */
    styles: {className: string; index: number; css: string; compiled: string}[];
  };
}

export const contentHash = (text: string): string => createHash('sha256').update(text).digest('base64');

/** The compiler leaves the module as it is. */
const UNCHANGED = 0;
/** The entries don't lead to it: it's only type-checked. */
const ONLY_CHECKED = 1;

/** One module, as the manifest has it. */
interface KeptModule {
  file: string;
  /** The hash of what its analysis follows from. */
  closure: string;
  /** Its entry in the output cache. */
  key: string | typeof UNCHANGED | typeof ONLY_CHECKED;
  /** A hash of its type-check block, or null when it has none. */
  block: string | null;
  /** Every other file its output depends on, and a hash of each. */
  resources: [file: string, hash: string][];
}

interface Manifest {
  identity: string;
  modules: KeptModule[];
}

export interface KeptProgramOptions {
  /** The native engine's file. */
  binding: string;
  /** The tsconfig with the program's entries. */
  tsconfig: string;
  /** Where the engine keeps what it read: see `readProgram`. */
  record: string;
  cache: OutputCache;
  /** Every option that a module's output follows from, and what identifies the code that compiles it. */
  identity(): Promise<string>;
  /** Replaced files, with their replacements' text. */
  replaced(): Promise<{filePath: string; content: string}[]>;
  blockPath(file: string): string;
  preprocessInlineStyle: InlineStylePreprocessor | null;
}

/** What a build did with its program, for the next one. */
export interface BuiltProgram {
  /** The files the type-check covers. */
  checked: Iterable<string>;
  /** Null for a module that didn't compile. */
  compiled: Iterable<[file: string, module: CompiledModule | null]>;
  /** The files the compiler leaves as they are. */
  unchanged: Iterable<string>;
  /** The type-check blocks on disk. */
  blocks: Iterable<string>;
}

type Closures = Map<string, {closure: string; reached: boolean}>;

/**
 * Reads the files that are asked for in one turn of the event loop together, on the engine's threads.
 * Rolldown asks for a whole program's modules as fast as it gets them, so while it loads them, what
 * Node's thread does for each is what the build waits for.
 */
class ReadTogether {
  private asked: {file: string; done: (text: string) => void; failed: (error: unknown) => void}[] = [];

  constructor(private readonly readFiles: Required<Engine>['readFiles']) {}

  /** Resolves to no text for a file that isn't there. */
  read(file: string): Promise<string> {
    return new Promise((done, failed) => {
      if (this.asked.push({file, done, failed}) === 1) {
        setImmediate(() => void this.readAll());
      }
    });
  }

  private async readAll(): Promise<void> {
    const {asked} = this;
    this.asked = [];
    try {
      const {bytes, ends} = await this.readFiles(asked.map(({file}) => file));
      asked.forEach(({done}, i) => done(bytes.toString('utf8', ends[i - 1] ?? 0, ends[i])));
    } catch (error) {
      asked.forEach(({failed}) => failed(error));
    }
  }
}

/** The program of a build, as the last one left it. */
export class KeptProgram {
  private readonly key: string;
  private readonly engine: Engine;
  private readonly together: ReadTogether | null;
  private readonly started = Date.now();
  /** Those that come out as they did last time. */
  private readonly modules = new Map<string, KeptModule>();
  private closures: Promise<Closures | null> | null = null;
  /** How many modules the last build kept. */
  private count = 0;
  /** For a compiler that's asked about a few modules of it. */
  program: ReadingProgram | null = null;
  /** The program's modules that have to be compiled. */
  readonly missing: string[] = [];
  /** The files outside the program whose type-check blocks have to be made. */
  readonly unchecked: string[] = [];
  /** An entry wasn't what the manifest says, so there's to be none. */
  private broken = false;

  constructor(private readonly options: KeptProgramOptions) {
    this.key = options.cache.key(['program', options.tsconfig]);
    this.engine = createRequire(import.meta.url)(options.binding) as Engine;
    this.together = this.engine.readFiles ? new ReadTogether(this.engine.readFiles) : null;
  }

  /**
   * Finds the modules that come out as they did last time. False when nothing was kept, or for
   * another configuration.
   */
  async restore(checked: () => Promise<Iterable<string>>): Promise<boolean> {
    const {cache, blockPath} = this.options;
    if (!this.engine.hashFiles || !(await cache.has(this.key))) {
      return false;
    }
    const files = new Set(await checked());
    const [manifest, identity, closures] = await Promise.all([cache.get<Manifest>(this.key), this.options.identity(), this.prepare(files)]);
    if (!closures || manifest?.identity !== identity) {
      return false;
    }
    this.count = manifest.modules.length;
    const same = manifest.modules.filter(({file, closure, key}) => {
      const now = closures.get(file);
      return now?.closure === closure && now.reached === (key !== ONLY_CHECKED);
    });
    const hashes = await this.hash(same.flatMap(({file, block, resources}) => [...(block ? [blockPath(file)] : []), ...resources.map(([resource]) => resource)]), null);
    for (const module of same) {
      const {file, block, resources} = module;
      if ((!block || hashes!.get(blockPath(file)) === block) && resources.every(([resource, hash]) => hashes!.get(resource) === hash)) {
        this.modules.set(file, module);
      }
    }
    for (const [file, {reached}] of closures) {
      if (!this.modules.has(file) && (reached || files.has(file))) {
        (reached ? this.missing : this.unchecked).push(file);
      }
    }
    return true;
  }

  /** How many modules come out as they did last time. */
  get size(): number {
    return this.modules.size;
  }

  /** The type-check blocks of these. */
  blocks(): string[] {
    return [...this.modules.values()].flatMap(({file, block}) => (block ? [this.options.blockPath(file)] : []));
  }

  /** What the last build did with a module that comes out the same. Null for any other. */
  has(file: string): 'compiled' | 'unchanged' | null {
    const key = this.modules.get(file)?.key;
    return typeof key === 'string' ? 'compiled' : key === UNCHANGED ? 'unchanged' : null;
  }

  /** A compiled module's output. Null when it isn't usable after all, and then this build keeps nothing. */
  async read(file: string): Promise<CompiledModule | null> {
    const {key, block} = this.modules.get(file)!;
    const {cache} = this.options;
    const entry = this.together ? await cache.getWith<KeptOutput>(key as string, (path) => this.together!.read(path)) : cache.getSync<KeptOutput>(key as string);
    if (!entry?.module || !(await this.stylesAreSame(file, entry.module.styles))) {
      this.broken = true;
      await cache.remove(this.key);
      return null;
    }
    const {content, encapsulations, componentStyles, templates, styleDependencies} = entry.module;
    return {
      content: null,
      contentHash: content,
      result: entry.result && {...entry.result, cached: true, templates, styleDependencies},
      wroteBlock: block !== null,
      encapsulations: new Map(encapsulations),
      componentStyles,
    };
  }

  /** Vite's CSS options can hold functions and plugins, so only the CSS tells whether a style is the same. */
  private async stylesAreSame(file: string, styles: NonNullable<KeptOutput['module']>['styles']): Promise<boolean> {
    const preprocess = this.options.preprocessInlineStyle;
    if (!preprocess) {
      return true;
    }
    const compiled = styles.map(async ({className, index, css, compiled}) => contentHash((await preprocess({css, file, className, index})).css) === compiled);
    return (await Promise.all(compiled).catch(() => [false])).every((same) => same);
  }

  /** Forgets what the last build left, for this one to compile everything. */
  drop(): void {
    this.modules.clear();
  }

  /** Keeps the program for the next build, unless a file changed while this one ran. */
  async save(built: BuiltProgram): Promise<void> {
    const {cache, blockPath} = this.options;
    if (!this.engine.hashFiles || this.broken) {
      return;
    }
    const checked = new Set(built.checked);
    const closures = await this.prepare(checked);
    if (!closures) {
      return;
    }
    const [compiled, unchanged, blocks] = [new Map(built.compiled), new Set(built.unchanged), new Set(built.blocks)];
    const added: Omit<KeptModule, 'block' | 'resources'>[] = [];
    for (const [file, {closure, reached}] of closures) {
      const module = compiled.get(file);
      const key = !reached ? checked.has(file) && ONLY_CHECKED : (module?.key ?? (!compiled.has(file) && unchanged.has(file) && UNCHANGED));
      if (closure !== NO_HASH && key !== false && !this.modules.has(file)) {
        added.push({file, closure, key});
      }
    }
    if (added.length === 0 && this.modules.size === this.count) {
      return;
    }
    const hasBlock = ({file}: {file: string}) => blocks.has(blockPath(file));
    const resourcesOf = ({file}: {file: string}) => compiled.get(file)?.resources ?? [];
    const [resourceHashes, blockHashes, isSettled] = await Promise.all([
      this.hash(added.flatMap(resourcesOf), this.started),
      this.hash(added.filter(hasBlock).map(({file}) => blockPath(file)), null),
      this.program!.files.isOlderThan!(this.started),
    ]);
    if (!resourceHashes || !isSettled) {
      return;
    }
    const modules = [
      ...this.modules.values(),
      ...added.map((module) => ({
        ...module,
        block: hasBlock(module) ? blockHashes!.get(blockPath(module.file))! : null,
        resources: resourcesOf(module).map((resource): [string, string] => [resource, resourceHashes.get(resource)!]),
      })),
    ];
    await cache.put(this.key, {identity: await this.options.identity(), modules} satisfies Manifest);
    if (this.broken) {
      await cache.remove(this.key);
    }
  }

  private async hash(files: string[], unlessSince: number | null): Promise<Map<string, string> | null> {
    const each = [...new Set(files)];
    const hashes = await this.engine.hashFiles!(each, unlessSince);
    return hashes && new Map(each.map((file, i) => [file, nthHash(hashes, i)]));
  }

  /** Reads the program, unless that has begun. `checked` are the files the type-check covers. */
  prepare(checked: Iterable<string>): Promise<Closures | null> {
    return (this.closures ??= this.readClosures(checked).catch(() => null));
  }

  private async readClosures(checked: Iterable<string>): Promise<Closures | null> {
    const {binding, tsconfig, record, replaced} = this.options;
    this.program = readProgram(binding, tsconfig, record);
    await this.program?.read;
    const found = await this.program?.files.closures?.([...checked], await replaced());
    return found ? new Map(found.files.map((file, i) => [file, {closure: nthHash(found.hashes, i), reached: found.reached[i] === 1}])) : null;
  }

  close(): void {
    this.program?.files.close();
  }
}
