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

import {readFile} from 'node:fs/promises';
import {contentHash, type KeptProgram} from './kept-program.js';
import type {CheckedFile, CompiledModule, ComponentStyle, NgpCompiler, TransformResult} from './compiler.js';
import type {ProgramFile} from './ngp-api.js';
import type {PluginEdits} from './plugin-edits.js';
import type {TypeCheckResult} from './type-check.js';

/** The type-check of a program, from blocks its compiler has written. */
export interface ProgramCheck {
  /** Every file the app's tsconfig includes, whether or not the program has it. */
  files(): Iterable<string> | Promise<Iterable<string>>;
  /** Where a component file's block goes. */
  blockPath(file: string): string;
  /** None for a build that doesn't report types. It keeps the blocks for the next one all the same. */
  run?(blocks: string[]): Promise<TypeCheckResult>;
  abort(): void;
  /** Called when no environment is being built. One that starts later may still ask for a path. */
  close(): void;
}

/** What compiles a program from disk, on threads of its own. */
export interface ProgramCompiler {
  /** Analyzes the whole program, and hands out its files as they're done. */
  analyzeProgram(): AsyncIterable<ProgramFile[]>;
  /** With `blockPath`, the module's type-check block is written there, if it has one. */
  compileFromDisk(file: string, blockPath?: string): Promise<CompiledModule>;
  /** Writes the block of each file that has one to the path beside it. */
  writeTypeCheckBlocks(files: [file: string, path: string][]): Promise<CheckedFile[]>;
  /** Resolves once it has given its memory back. */
  close(): void | Promise<void>;
}

export interface AheadProgramOptions {
  /** Opens a compiler over the entries' tsconfig. */
  open(): Promise<ProgramCompiler>;
  /** What the last build kept of the program. None with the cache off. */
  kept?(): Promise<KeptProgram>;
  /** Whether to keep it for the next one too. */
  keeps?: boolean;
  /** Opens a compiler for a few modules of a program that `kept` has read. */
  openFew?(program: KeptProgram): Promise<Pick<ProgramCompiler, 'compileFromDisk' | 'writeTypeCheckBlocks' | 'close'>>;
  /** A file's text as the program has it: its replacement's, or what's on disk. */
  read(file: string): Promise<string>;
  /** What a build does to a compiled module before anything else sees it. */
  finish(module: CompiledModule): CompiledModule;
  /** Checks the program's types. Null with `typeCheck` off. */
  check: ProgramCheck | null;
  /** Where the time went, for `DEBUG=vite-plugin-ngp`. */
  log?: (step: string) => void;
}

/**
 * With more modules than this to compile, and more than a tenth of the program, a build analyzes and
 * compiles all of it, as one that has nothing kept does: that has every core, and this one thread.
 */
const FEW = 20;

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
  /** The app's other files, which are only type-checked. */
  private onlyChecked: CheckedFile[] = [];
  private compiler: Promise<Pick<ProgramCompiler, 'compileFromDisk'>> | null = null;
  /** With the modules that come out as they did in the last build. */
  private kept: KeptProgram | null = null;
  /** Resolves when modules can be handed out: see `module`. */
  private readonly open: Promise<void>;
  private handOut!: () => void;
  /** How many environments build from it, and how many of those have each module. */
  private readonly environments: number;
  private readonly takenBy = new Map<string, number>();
  private closed = false;
  private closing: Promise<void> | undefined;
  private isDone = false;
  /** How many environments are being built. One that failed can keep the others from ever starting. */
  private building = 0;
  /** See `files`. */
  private readonly covered = new Set<string>();
  /** The type-check blocks the program wrote. */
  private readonly blocks: Promise<Set<string>>;
  /** Resolves when every module is compiled and the compiler is closed. Never rejects. */
  readonly done: Promise<void>;
  /** The program's type-check, or null when it has none. */
  readonly checked: Promise<TypeCheckResult> | null;
  private readonly made = new Map<string, unknown>();
  /** Resolves when the program is kept for the next build. Never rejects. */
  keeping: Promise<void> = Promise.resolve();

  constructor(
    readonly options: AheadProgramOptions,
    /** How many of its environments haven't finished. */
    private users: number,
  ) {
    this.environments = users;
    this.open = new Promise((resolve) => (this.handOut = resolve));
    const blocks = this.run();
    this.blocks = blocks.then((paths) => new Set(paths));
    this.blocks.catch(() => {});
    this.done = blocks.then(
      () => this.closing,
      () => this.closing,
    );
    void this.done.then(() => (this.isDone = true));
    const run = options.check?.run;
    this.checked = run ? blocks.then(run) : null;
    // What it found is reported at the end of the build, if it gets that far.
    const checked = this.checked?.then(
      () => options.log?.('checked the types'),
      () => {},
    );
    // The compiler and the check are done, and their memory is back with the system.
    void Promise.allSettled([this.done, checked]).then(this.handOut);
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
      this.modules.set(file, Promise.resolve({...module, content: null, contentHash: undefined, result: null}));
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
      const kept = this.kept?.has(file);
      if (kept) {
        module = (kept === 'compiled' ? this.kept!.read(file) : this.options.read(file).then(unchangedModule)).then((read) => read && this.options.finish(read)).catch(() => null);
        this.modules.set(file, module);
        return module;
      }
      if (this.closed || !this.compiler) {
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
    const kept = (await this.options.kept?.().catch(() => null)) ?? null;
    if (await kept?.restore(async () => (await check?.files()) ?? []).catch(() => false)) {
      log?.(`read what the last build kept: ${kept!.size} modules, without ${kept!.missing.length}`);
      if (kept!.missing.length <= Math.max(FEW, kept!.size / 10)) {
        return this.compileMissing(kept!);
      }
      kept!.drop();
    }
    const opening = this.options.open();
    this.compiler = opening;
    const compiler = await opening;
    const blocks: string[] = [];
    log?.('opened');
    const program = new Set<string>();
    let checked: string[] = [];
    try {
      // Expanding the tsconfig's globs takes this thread, which has little to do until the analyzer
      // is through.
      checked = check ? [...(await check.files())] : [];
      checked.forEach((file) => this.covered.add(file));
      for await (const files of compiler.analyzeProgram()) {
        for (const {filePath, unchanged} of files) {
          program.add(filePath);
          if (unchanged) {
            this.unchanged.add(filePath);
          } else if (MODULE.test(filePath) && !filePath.includes('/node_modules/')) {
            this.covered.add(filePath);
            void this.compile(filePath);
          }
        }
      }
      if (program.size <= SMALL) {
        this.handOut();
      }
      // Beside the compile, which leaves a core idle.
      kept?.prepare(checked);
      log?.(`analyzed ${program.size} files, compiled ${this.modules.size} modules`);
      // Each module's block is written as it's compiled. The app's other files are only checked.
      if (check) {
        blocks.push(...(await this.checkOnly(compiler, checked.filter((file) => !program.has(file)), check)));
      }
      const failed: string[] = [];
      for (const [file, compiling] of this.modules) {
        const module = await compiling;
        if (!module) {
          failed.push(file);
        } else if (module.wroteBlock) {
          blocks.push(check!.blockPath(file));
        }
      }
      blocks.push(...(await this.checkFailed(compiler, failed)));
      log?.(`compiled ${this.modules.size} modules`);
      return blocks;
    } finally {
      this.closed = true;
      this.closing = Promise.resolve(compiler.close()).then(() => log?.('closed the compiler'));
      if (kept) {
        this.keeping = this.keep(kept, checked, blocks);
      }
    }
  }

  /**
   * Compiles the modules that changed, on this thread, while Vite has the others already. Their
   * output is on disk, and so is the memory they'd take.
   */
  private async compileMissing(kept: KeptProgram): Promise<string[]> {
    const {check, log} = this.options;
    const {missing, unchecked} = kept;
    const blocks = kept.blocks();
    [...kept.files(), ...missing, ...unchecked].forEach((file) => this.covered.add(file));
    const compiler = missing.length + unchecked.length > 0 ? this.options.openFew!(kept) : null;
    this.compiler = compiler;
    this.kept = kept;
    const compiled = missing.map((file) => this.compile(file));
    this.handOut();
    try {
      if (check && unchecked.length > 0) {
        blocks.push(...(await this.checkOnly(await compiler!, unchecked, check)));
      }
      const modules = await Promise.all(compiled);
      blocks.push(...missing.filter((_, i) => modules[i]?.wroteBlock).map((file) => check!.blockPath(file)));
      const failed = missing.filter((_, i) => !modules[i]);
      if (failed.length > 0) {
        blocks.push(...(await this.checkFailed(await compiler!, failed)));
      }
      log?.(`compiled ${missing.length} modules`);
      return blocks;
    } finally {
      this.closed = true;
      // In this order: what it reads belongs to the compiler too.
      this.keeping = this.keep(kept, unchecked, blocks);
      this.closing = this.keeping.then(async () => (await compiler)?.close()).catch(() => {});
    }
  }

  /** Writes the type-check blocks of files that nothing else compiles. Resolves to the blocks' paths. */
  private async checkOnly(compiler: Pick<ProgramCompiler, 'writeTypeCheckBlocks'>, files: string[], check: ProgramCheck): Promise<string[]> {
    this.onlyChecked = await compiler.writeTypeCheckBlocks(files.map((file) => [file, check.blockPath(file)]));
    return this.onlyChecked.flatMap(({block}) => block ?? []);
  }

  /**
   * The same for modules that didn't compile, for a style that isn't valid say. Vite asks for most of
   * them and reports that, but not for one that's only imported for its type.
   */
  private async checkFailed(compiler: Pick<ProgramCompiler, 'writeTypeCheckBlocks'>, files: string[]): Promise<string[]> {
    const {check} = this.options;
    if (!check || files.length === 0) {
      return [];
    }
    const written = await compiler.writeTypeCheckBlocks(files.map((file) => [file, check.blockPath(file)]));
    return written.flatMap(({block}) => block ?? []);
  }

  /** Keeps the program for the next build. What goes wrong there isn't this one's concern. */
  private async keep(kept: KeptProgram, checked: string[], blocks: string[]): Promise<void> {
    // Without what Vite has begun to ask for: modules that come out the same, or that stay as they are.
    const modules = [...this.modules].filter(([file]) => !kept.has(file) && !this.unchanged.has(file));
    const compiled = await Promise.all(modules.map(async ([file, module]) => [file, await module] as [string, CompiledModule | null]));
    if (!this.options.keeps) {
      return kept.close();
    }
    await kept.save({checked, compiled, unchanged: this.unchanged, onlyChecked: this.onlyChecked, blocks}).catch((error) => this.options.log?.(`could not keep the program: ${error}`));
    kept.close();
    this.options.log?.('kept the program');
  }

  /** `make()`, or what it returned for `key` before. */
  once<T>(key: string, make: () => T): T {
    if (!this.made.has(key)) {
      this.made.set(key, make());
    }
    return this.made.get(key) as T;
  }

  /** Every file that can have a type-check block, once `checked` has settled. */
  files(): string[] {
    return [...this.covered];
  }

  /** The type-check block of a file as it's on disk, if it has one. */
  async block(file: string): Promise<string | undefined> {
    const path = this.options.check!.blockPath(file);
    const written = await this.blocks.catch(() => null);
    return written?.has(path) ? readFile(path, 'utf8').catch(() => undefined) : undefined;
  }

  /** An environment's build has started. */
  begin(): void {
    this.building++;
  }

  /** Whether every environment has finished. */
  get released(): boolean {
    return this.users === 0;
  }

  /**
   * An environment has finished. The last one stops whatever is still running, after a failed build.
   * Resolves once the program is kept, and doesn't wait for a failed one.
   */
  async release(): Promise<void> {
    this.building--;
    if (--this.users === 0) {
      this.closed = true;
      this.options.check?.abort();
    }
    if (this.building === 0) {
      const over = Promise.allSettled([this.checked, this.done.then(() => this.keeping)]).then(() => {
        if (this.building === 0) {
          this.options.check?.close();
        }
      });
      if (this.isDone) {
        await over;
      }
    }
    await this.keeping;
  }
}

function unchangedModule(content: string): CompiledModule {
  return {content, result: null, wroteBlock: false, encapsulations: new Map(), componentStyles: []};
}

function isCompiledFrom({content, contentHash: hash}: CompiledModule, code: string): boolean {
  return content === null && hash !== undefined ? contentHash(code) === hash : content === code;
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
    /** Whether this environment's build is the one that started the program. */
    readonly startedProgram: boolean,
    /** What the modules that another plugin changed mean for the others. */
    private readonly edits: PluginEdits,
  ) {
    program.begin();
  }

  async transform(file: string, code: string, readAt?: number): Promise<TransformResult | null> {
    const module = await this.program.module(file);
    const isChanged = !module || !isCompiledFrom(module, code);
    if (!isChanged && !(await this.edits.affect(file))) {
      this.program.taken(file, module);
      return module.result;
    }
    this.changed.add(file);
    const compiler = await (this.own ??= this.open());
    // The compiler has the change before a module that it has an effect on asks for it.
    const compiling = compiler.transform(file, code, readAt);
    if (isChanged && this.program.compiled(file)) {
      this.edits.add(file, code);
    }
    const result = await compiling;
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
   * so when another plugin's change gives a file another block, or takes its block away, `again`
   * checks what was really compiled, with the rest of the program.
   */
  async checked(again: (compiler: NgpCompiler, files: string[]) => Promise<TypeCheckResult>): Promise<TypeCheckResult | null> {
    const checked = this.program.checked;
    if (checked && this.own) {
      const compiler = await this.own;
      if (await this.hasOtherBlocks(compiler)) {
        // Two at once would take the memory of both.
        await checked.catch(() => {});
        return again(compiler, this.program.files());
      }
    }
    return checked;
  }

  private async hasOtherBlocks(compiler: NgpCompiler): Promise<boolean> {
    // With those that Vite had asked for before the change came.
    const affected = await this.edits.affected();
    if (!affected) {
      return true;
    }
    const files = new Set([...this.changed, ...affected].filter((file) => MODULE.test(file) && !file.includes('/node_modules/')));
    const blocks = await compiler.typeCheckBlocks(files);
    for (const file of files) {
      if (blocks.get(file) !== (await this.program.block(file))) {
        return true;
      }
    }
    return false;
  }

  async close(): Promise<void> {
    const released = this.program.release();
    (await this.own?.catch(() => null))?.close();
    await Promise.all([this.edits.close(), released]);
  }
}
