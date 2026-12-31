// `vite build` compiles its whole program before Vite asks for it.
//
// Vite asks for one module at a time, on Node's main thread, and it learns of a module only when
// it has parsed the one that imports it. The compiler needs none of that: the entries' tsconfig
// already names the program, and the engine has a thread for each core. So a one-shot build runs
// the compiler over the program as soon as it starts, and the transform hook hands out what's
// ready. Three things follow from having the whole program early:
//
// - the compiler, the type-check and Rolldown run one after the other, each on every core, so a big
//   build holds the memory of one of them at a time;
// - a type error stops the build before Rolldown has rendered anything;
// - the browser and server bundles take the same modules, which compile the same way in a build.
//
// The program is compiled from the files on disk, or from their replacements. A module another
// plugin changed before it got here, or one the program doesn't have, is compiled by a compiler of
// the environment's own, from the code Vite hands over, exactly as without any of this.

import type {CompiledModule, ComponentStyle, NgpCompiler, TransformResult} from './compiler.js';
import type {ProgramFile} from './ngp-api.js';
import type {TypeCheckResult} from './type-check.js';

/** The type-check of a program, from blocks its compiler has written. */
export interface ProgramCheck {
  /** Every file the app's tsconfig includes, whether or not the program has it. */
  files(): Iterable<string> | Promise<Iterable<string>>;
  /** Where a component file's block goes. */
  blockPath(file: string): string;
  run(blocks: string[]): Promise<TypeCheckResult>;
  abort(): void;
}

/** What compiles a program from disk, on threads of its own. */
export interface ProgramCompiler {
  /** Analyzes the whole program, and hands out its files as they're done. */
  analyzeProgram(): AsyncIterable<ProgramFile[]>;
  /** With `blockPath`, the module's type-check block is written there, if it has one. */
  compileFromDisk(file: string, blockPath?: string): Promise<CompiledModule>;
  /** Writes the block of each file that has one to the path beside it. Resolves to the paths written. */
  writeTypeCheckBlocks(files: [file: string, path: string][]): Promise<string[]>;
  /** Resolves once the blocks asked for so far are on disk. The compiler can be closed before. */
  blocksWritten(): Promise<void>;
  /** Resolves once it has given its memory back. */
  close(): Promise<void>;
}

export interface AheadProgramOptions {
  /** Opens a compiler over the entries' tsconfig. */
  open(): Promise<ProgramCompiler>;
  /** How many modules to compile at a time. */
  concurrency: number;
  /** A file's text as the program has it: its replacement's, or what's on disk. */
  read(file: string): Promise<string>;
  /** What a build does to a compiled module before anything else sees it. */
  finish(module: CompiledModule): CompiledModule;
  /** Checks the program's types. Null with `typeCheck` off. */
  check: ProgramCheck | null;
  /** Where the time went, for `DEBUG=vite-plugin-ngp`. */
  log?: (step: string) => void;
}

/** The most files a program has for its modules to be handed out as they're done. */
const SMALL = 1000;

const MODULE = /(?<!\.d)\.[cm]?ts$/;

/**
 * Code the compiler may change: it has a decorator, or imports from Angular, whose signal functions
 * get a `debugName`. Nothing else in a module concerns it. A quote in front of the `@` makes it a
 * package's name.
 */
export const ANGULAR_CODE = /@angular\/|(?:^|[^'"`])@[\w$(]/;

/**
 * One build's program, for its environments to share. The first to start compiles it, under its own
 * config, and doesn't end before that's done: Vite starts and stops an environment's Sass
 * compiler, which the inline styles need, with its build.
 */
export interface SharedProgram {
  program: AheadProgram | null;
  /** How many environments build from it. */
  users: number;
}

/** One build's program, compiled ahead. */
export class AheadProgram {
  /** Each module asked for or reached so far. Null: it has to come from a compiler of its own. */
  private readonly modules = new Map<string, Promise<CompiledModule | null>>();
  /** The files a compile leaves as they are, once the analyzer has listed them. */
  private readonly unchanged = new Set<string>();
  private readonly compiler: Promise<ProgramCompiler>;
  /** Resolves when modules can be handed out: see `module`. */
  private readonly open: Promise<void>;
  private handOut!: () => void;
  /** How many environments build from it, and how many of those have each module. */
  private readonly environments: number;
  private readonly takenBy = new Map<string, number>();
  private closed = false;
  private closing: Promise<void> | undefined;
  /** Resolves when every module is compiled and the compiler is closed. Never rejects. */
  readonly done: Promise<void>;
  /** The program's type-check, or null with `typeCheck` off. */
  readonly checked: Promise<TypeCheckResult> | null;
  private readonly made = new Map<string, unknown>();

  constructor(
    readonly options: AheadProgramOptions,
    /** How many of its environments haven't finished. */
    private users: number,
  ) {
    this.environments = users;
    this.open = new Promise((resolve) => (this.handOut = resolve));
    this.compiler = options.open();
    const blocks = this.run();
    this.done = blocks.then(
      () => this.closing,
      () => this.closing,
    );
    this.checked = options.check && blocks.then((b) => options.check!.run(b));
    // What it found is reported at the end of the build, if it gets that far.
    const checked = this.checked?.then(
      () => options.log?.('checked the types'),
      () => {},
    );
    // The compiler and the check are done, and their memory is back with the system.
    // NGP_BESIDE_CHECK is only here to race it (bench/full-build).
    void Promise.allSettled([this.done, process.env['NGP_BESIDE_CHECK'] ? null : checked]).then(this.handOut);
  }

  /**
   * The module as compiled from disk, or null when it can't be: it isn't there, or doesn't compile.
   *
   * It waits until the program is compiled, the compiler has given its memory back and the
   * type-check is through. Once it can, Rolldown reads the whole program within half a second, and
   * it holds that to the end, so whatever still runs then adds its memory to Rolldown's. The
   * compiler and the checker keep the cores busy in the meantime.
   *
   * A small program has no memory to speak of, and doesn't keep the cores busy. There Rolldown gets
   * each module as soon as it's compiled.
   */
  async module(file: string): Promise<CompiledModule | null> {
    await this.open;
    return this.compile(file);
  }

  /** The module, if it was compiled. */
  compiled(file: string): Promise<CompiledModule | null> | undefined {
    return this.modules.get(file);
  }

  /** Forgets a module's code once every environment has it: Rolldown has its own copy. */
  taken(file: string, module: CompiledModule): void {
    const users = (this.takenBy.get(file) ?? 0) + 1;
    this.takenBy.set(file, users);
    if (users >= this.environments) {
      this.modules.set(file, Promise.resolve({...module, content: null, result: null}));
    }
  }

  private compile(file: string): Promise<CompiledModule | null> {
    let module = this.modules.get(file);
    if (!module) {
      if (this.unchanged.has(file)) {
        // One the filter lets through all the same, for a decorator that isn't Angular's.
        module = this.options.read(file).then(unchangedModule, () => null);
        this.modules.set(file, module);
        return module;
      }
      if (this.closed) {
        return Promise.resolve(null);
      }
      module = this.compiler.then((compiler) => compiler.compileFromDisk(file, this.options.check?.blockPath(file))).then(this.options.finish).catch(() => null);
      this.modules.set(file, module);
    }
    return module;
  }

  /**
   * Compiles the program, writes its type-check blocks and closes the compiler. Resolves to the
   * blocks, which the check can start on while the compiler still gives its memory back.
   */
  private async run(): Promise<string[]> {
    const {check, log} = this.options;
    const compiler = await this.compiler;
    const blocks: string[] = [];
    log?.('opened');
    try {
      const program = new Set<string>();
      // Expanding the tsconfig's globs takes this thread, which has little to do until the analyzer
      // is through.
      const checked = check ? [...(await check.files())] : [];
      const queue = new Queue(this.options.concurrency, (file: string) => this.compile(file));
      for await (const files of compiler.analyzeProgram()) {
        for (const {filePath, unchanged} of files) {
          program.add(filePath);
          if (unchanged) {
            this.unchanged.add(filePath);
          } else if (MODULE.test(filePath) && !filePath.includes('/node_modules/')) {
            queue.add(filePath);
          }
        }
      }
      if (program.size <= SMALL) {
        this.handOut();
      }
      log?.(`analyzed ${program.size} files, compiled ${this.modules.size} modules`);
      // Each module's block is written as it's compiled. The app's other files are only checked.
      if (check) {
        blocks.push(...(await compiler.writeTypeCheckBlocks(checked.filter((file) => !program.has(file)).map((file) => [file, check.blockPath(file)]))));
      }
      await queue.done();
      log?.(`compiled ${this.modules.size} modules`);
      this.closed = true;
      // A module Vite asked for in the meantime may still be compiling.
      for (const [file, module] of this.modules) {
        if ((await module)?.wroteBlock) {
          blocks.push(check!.blockPath(file));
        }
      }
      await compiler.blocksWritten();
      log?.('wrote the type-check blocks');
      return blocks;
    } finally {
      this.closed = true;
      this.closing = compiler.close().then(() => log?.('closed the compiler'));
    }
  }

  /** `make()`, or what it returned for `key` before. */
  once<T>(key: string, make: () => T): T {
    if (!this.made.has(key)) {
      this.made.set(key, make());
    }
    return this.made.get(key) as T;
  }

  /** Whether every environment has finished. */
  get released(): boolean {
    return this.users === 0;
  }

  /** The last environment to finish stops whatever is still running, after a failed build. */
  release(): void {
    if (--this.users === 0) {
      this.closed = true;
      this.options.check?.abort();
    }
  }
}

function unchangedModule(content: string): CompiledModule {
  return {content, result: null, wroteBlock: false, encapsulations: new Map(), componentStyles: []};
}

/** Works through what's added to it, so many at a time. */
class Queue<T> {
  private readonly waiting: T[] = [];
  private next = 0;
  private running = 0;
  private drained: (() => void) | null = null;

  constructor(
    private readonly concurrency: number,
    /** Never rejects. */
    private readonly work: (item: T) => Promise<unknown>,
  ) {}

  add(item: T): void {
    this.waiting.push(item);
    this.start();
  }

  /** Resolves when everything added is done. Nothing can be added after. */
  done(): Promise<void> {
    return new Promise((resolve) => {
      this.drained = resolve;
      this.start();
    });
  }

  private start(): void {
    while (this.running < this.concurrency && this.next < this.waiting.length) {
      this.running++;
      void this.work(this.waiting[this.next++]!).then(() => {
        this.running--;
        this.start();
      });
    }
    if (this.running === 0) {
      this.drained?.();
    }
  }
}

/** One environment's compiler in a build: the shared program, and what that one doesn't cover. */
export class BuildCompiler {
  private own: Promise<NgpCompiler> | null = null;
  /** The modules `own` compiled. */
  private readonly changed = new Set<string>();

  constructor(
    readonly program: AheadProgram,
    /** Opens a compiler for the modules that differ from the program's. */
    private readonly open: () => Promise<NgpCompiler>,
  ) {}

  async transform(file: string, code: string, readAt?: number): Promise<TransformResult | null> {
    const module = await this.program.module(file);
    if (module?.content === code) {
      this.program.taken(file, module);
      return module.result;
    }
    this.changed.add(file);
    const compiler = await (this.own ??= this.open());
    const result = await compiler.transform(file, code, readAt);
    return this.program.options.finish({content: code, result, wroteBlock: false, encapsulations: await compiler.encapsulations(file), componentStyles: []}).result;
  }

  // Both are asked about modules this has compiled. Any other has no component in it.
  async encapsulations(file: string): Promise<Map<string, number>> {
    return this.changed.has(file) ? (await this.own!).encapsulations(file) : ((await this.program.compiled(file))?.encapsulations ?? new Map());
  }

  async componentStyles(file: string): Promise<ComponentStyle[]> {
    return this.changed.has(file) ? (await this.own!).componentStyles(file) : ((await this.program.compiled(file))?.componentStyles ?? []);
  }

  /**
   * The type-check, or null with `typeCheck` off. The program's own check read the files on disk,
   * so when another plugin changed a component's code, `again` checks what was really compiled.
   */
  async checked(again: (compiler: NgpCompiler) => Promise<TypeCheckResult>): Promise<TypeCheckResult | null> {
    const checked = this.program.checked;
    if (checked && this.own) {
      const compiler = await this.own;
      for (const file of this.changed) {
        if ((await compiler.encapsulations(file)).size > 0) {
          // Both write their blocks to the same folder.
          await checked.catch(() => {});
          return again(compiler);
        }
      }
    }
    return checked;
  }

  async close(): Promise<void> {
    this.program.release();
    (await this.own?.catch(() => null))?.close();
  }
}
