import {existsSync} from 'node:fs';
import {createRequire} from 'node:module';
import {Declarations, type DeclarationsEngine, type HashedMetadata} from './declarations.js';
import type {AnalysisResult, Analyzer, Closures as Hashes, FileUpdateType, ScannedImport} from './ngp-api.js';

/**
 * Which files of the program can declare an NgModule, as the native engine reads them
 * (toolchain/engine). Paths are the engine's own.
 */
interface ProgramFiles {
  /** Reads the program on threads of its own. Resolves once `entryPoints` has the answer. */
  /** With `isPartial`, what a library's files say is read, and the record written, once `closures` or `changedSince` asks. */
  read(isPartial?: boolean): Promise<void>;
  /** In program order. Null while the program is being read, and for good when it can't be. */
  entryPoints(): string[] | null;
  /** Both take what the analyzer's own take, and return whether `entryPoints` changed. */
  updateFileContent(updates: {filePath: string; content: string}[]): boolean;
  invalidateFiles(updates: {filePath: string; updateType: FileUpdateType}[]): boolean;
  /** The files whose component may use the template, whether or not they've been analyzed. */
  ownersOfTemplate(template: string): string[];
  /**
   * For each of the app's modules, a hash of all that its analysis follows from. Reads `extra` too,
   * and takes `replaced` as edits. Null when the program can't be read. See kept-program.ts.
   */
  closures?(extra: string[], replaced: {filePath: string; content: string}[]): Promise<Closures | null>;
  /**
   * Those that are another than in the last `closures`, by the edits since. Null when that takes
   * another look at every file: one came or went, or a template has other `<ng-content>` tags.
   */
  changedClosures?(): Promise<Pick<Closures, 'files' | 'hashes'> | null>;
  /** The program's files that have changed since then, in milliseconds since 1970. Null when it can't be read. */
  changedSince?(time: number): Promise<string[] | null>;
  close(): void;
}

interface Closures {
  files: string[];
  /** 16 bytes for each. Zeros for one that can't be told. */
  hashes: Buffer;
  /** 1 for each file the tsconfig's lead to, 0 for one that only `extra` does. */
  reached: Buffer;
}

/** What our engine exports next to ngp's own `Analyzer`. */
interface Engine extends DeclarationsEngine {
  ProgramFiles?: new (tsconfig: string, record: string) => ProgramFiles;
  /** `imports` gives each import once, and null for a file that has to be read. */
  ProgramScan?: new (program: ProgramFiles, isVerbatim: boolean, paths: string[]) => {imports(file: string): ScannedImport[] | null};
  /** 16 bytes for each file's content, zeros for one that isn't there. Null when one has changed since. */
  hashFiles?(files: string[], unlessSince: number | null): Promise<Buffer | null>;
  /** Those of `files` that declare something for files that don't import them, in a way that a build info doesn't tell. */
  declaringForOthers?(files: string[]): Promise<string[]>;
  /** Analyzes files on the engine's threads. Resolves once `getMetadataForFile` has them ready. */
  analyzeFiles(analyzer: object, files: string[]): Promise<void>;
  SharedAnalyzer?: new () => object;
}

/** Of 16 bytes, in hexadecimal digits. */
const HASH = 32;
/** For what can't be told or read. */
export const NO_HASH = '0'.repeat(HASH);

export function nthHash(hashes: Buffer, i: number): string {
  return hashes.toString('hex', (i * HASH) / 2, ((i + 1) * HASH) / 2);
}

export function closuresByFile({files, hashes}: Pick<Closures, 'files' | 'hashes'>): Map<string, string> {
  return new Map(files.map((file, i) => [file, nthHash(hashes, i)]));
}

/** Null when the program can't be read. */
async function closuresOf(program: ProgramFiles): Promise<Map<string, string> | null> {
  const found = await program.closures!([], []);
  return found && closuresByFile(found);
}

/** What `first` has of each file, else `then`. */
function lookUp(first: Map<string, string>, then: Map<string, string>): Hashes {
  const get = (file: string) => {
    const hash = first.get(file) ?? then.get(file);
    return hash === NO_HASH ? undefined : hash;
  };
  return {get, has: (file) => get(file) !== undefined};
}

/** What the engine tells the type check of the files on the disk: see type-check-edits.ts. */
export type FileReader = Required<Pick<Engine, 'declaringForOthers'>>;

/** Null for an engine that an older toolchain built. */
export function fileReader(nativeBinding: string): FileReader | null {
  const {declaringForOthers} = createRequire(import.meta.url)(nativeBinding) as Engine;
  return declaringForOthers ? {declaringForOthers} : null;
}

/** The program that `readProgram` started to read. */
export interface ReadingProgram {
  binding: Engine & Required<Pick<Engine, 'ProgramFiles'>>;
  files: ProgramFiles;
  /** Resolves to its entry points. Never rejects: a program that can't be read has none to give. */
  read: Promise<string[] | null>;
  /** The closures as they were then, if they're needed. */
  closures: Promise<Map<string, string> | null> | null;
}

/**
 * Starts to read the program on the engine's threads, for `analyzeWhatsAsked`. It needs nothing but
 * the engine, so it goes on while Node loads Angular's compiler.
 *
 * `record` is a file that keeps what was read, so the next start only looks at what changed since.
 * Null when the engine has no `ProgramFiles`: one built by an older toolchain.
 *
 * With `needsClosures` the engine goes on with those when an earlier start left a record. They too
 * take nothing but the program, and the first module of a restarted server waits for them. In a first
 * start nothing does, and the page's own work would share the processors with them.
 *
 * So in a first start, what a library's files say is left until the closures are asked for, and the
 * record with it. An edit before that makes the record untrue, and there's none until the next start.
 * With `isEdited` one will come for sure, and everything is read at once.
 */
export function readProgram(nativeBinding: string, tsconfig: string, record: string, {needsClosures = false, isEdited = false} = {}): ReadingProgram | null {
  const binding = createRequire(import.meta.url)(nativeBinding) as Engine;
  if (!binding.ProgramFiles) {
    return null;
  }
  const isRestart = existsSync(record);
  const files = new binding.ProgramFiles(tsconfig, record);
  // Asked for before the closures are, which hold the program while they're made: this call would
  // keep Node's thread waiting for them.
  const read = files.read(needsClosures && !isRestart && !isEdited).then(
    () => files.entryPoints(),
    () => (files.close(), null),
  );
  return {
    binding: binding as ReadingProgram['binding'],
    files,
    read,
    closures: needsClosures && isRestart && files.closures ? read.then(() => closuresOf(files)).catch(() => null) : null,
  };
}

/**
 * Keeps edits apart from what the engine's threads analyze. The analyzer lets go of a request when
 * an edit comes in and starts it again after, but what the request had already started runs on, and
 * can leave its answer about the file as it was behind the edit, for good.
 *
 * So an edit waits for the requests under way, and those that come after it wait for the edit.
 *
 * The first request after an edit has the analyzer find out again which NgModule declares what, and
 * drop its answers about the components for which that changed. Any other request that comes in
 * meanwhile doesn't wait for that, and can be given such an answer. So the others wait for the first.
 */
class Threads {
  private readonly working = new Set<Promise<void>>();
  /** The last of the edits that wait. */
  private waiting: Promise<unknown> | null = null;
  /** The first request since the last edit, while it's under way. Never rejects. */
  private first: Promise<void> | null = null;
  /** Whether nothing was requested since the last edit. */
  private isEdited = false;

  /** Resolves once no edit waits. What's read before anything else is awaited is as they left it. */
  async edited(): Promise<void> {
    while (this.held) {
      await this.held;
    }
  }

  private get held(): Promise<unknown> | null {
    return this.waiting ?? this.first;
  }

  /** Resolves once the analyzer knows again which NgModule declares what. An edit may wait by then. */
  async settled(): Promise<void> {
    await this.first;
  }

  async work(start: () => Promise<void>): Promise<void> {
    // Not `edited`: of those that it lets go at the same time, one can hold up the next.
    while (this.held) {
      await this.held;
    }
    return this.begin(start);
  }

  /** `work` that asks the analyzer for a file's metadata. */
  async request(start: () => Promise<void>): Promise<void> {
    while (this.held) {
      await this.held;
    }
    const request = this.begin(start);
    if (this.isEdited) {
      this.isEdited = false;
      const done = () => {
        this.first = null;
      };
      this.first = request.then(done, done);
    }
    return request;
  }

  private begin(start: () => Promise<void>): Promise<void> {
    const work = start().finally(() => this.working.delete(work));
    this.working.add(work);
    return work;
  }

  /** Makes the edit at once when nothing is under way. */
  edit<T>(make: () => Promise<T>): Promise<T> {
    const edit = () => {
      this.isEdited = true;
      return make();
    };
    if (!this.waiting && this.working.size === 0) {
      return edit();
    }
    const made = Promise.allSettled([this.waiting, ...this.working]).then(edit);
    const waiting = made.then(
      () => {},
      () => {},
    ).then(() => {
      if (this.waiting === waiting) {
        this.waiting = null;
      }
    });
    this.waiting = waiting;
    return made;
  }
}

/** Few, since an edit waits for them, and so do a page's requests while Node's thread looks each up. */
const FILES_AT_ONCE = 10;

/**
 * `analyzer`, made to analyze what it's asked about instead of the whole program, with the same
 * results. For a compiler that's asked about a few files: a dev server's, or Vitest's.
 *
 * To compile a directive or a pipe, the analyzer looks for the NgModule that declares it in every
 * file its entry points reach, so the first one costs an analysis of the whole program, which stays
 * in memory. Only a file that imports `NgModule` can hold one. The engine finds those without
 * analyzing anything, and they become the entry points, in program order: the analyzer then finds
 * the same NgModules in the same order. Nothing is analyzed before that's done.
 *
 * `options` are the tsconfig's compiler options, for `scanImports`.
 *
 * Resolves the analyzer's questions as before, entry points and all, when the program can't be read.
 */
export function analyzeWhatsAsked(analyzer: Analyzer, {binding, files: program, read, closures: first}: ReadingProgram, options: Record<string, unknown> = {}): Analyzer {
  /** What each file's metadata is, as far as it's made, until the next edit: that can change any file's. */
  const prepared = new Map<string, {hashed: HashedMetadata} | {answer: AnalysisResult}>();
  /** What the engine's threads are asked for. Many modules use the same few files, at the same time. */
  const asking = new Map<string, Promise<void>>();
  /** Makes the current entry points the analyzer's, at once. Resolves to the files that makes stale. */
  const setEntryPoints = async (files = program.entryPoints()): Promise<string[]> => {
    prepared.clear();
    return files ? analyzer.setEntryPoints(files) : [];
  };
  // Closed, it has no entry points to give, and the analyzer keeps the tsconfig's.
  const ready = read.then(setEntryPoints).then(() => {}, () => program.close());
  const threads = new Threads();
  /**
   * The edits that `program` hasn't heard of. For a file it doesn't know, it reads the tsconfig's file
   * list and resolves the app's imports again, on this thread: 30 ms in an app of 1,400 modules. A
   * `git switch` can have hundreds, and one look at what they come to is enough. Each file's last
   * content is all that counts, behind whether it came or went.
   */
  const behind = {moved: new Map<string, FileUpdateType>(), contents: new Map<string, string>()};
  let isMoreComing = false;
  /** An edit since `program` caught up in one left that to the next. */
  let hasEarlier = false;
  /**
   * What `program` caught up with for a question, until the next edit reports what that made stale. An
   * edit waits for these, so one that waits for an edit itself isn't here until it's begun.
   */
  const caughtUp: Promise<string[]>[] = [];
  const late: string[] = [];
  /** The one that waits for an edit. Never rejects. */
  let catchingUp: Promise<void> | null = null;
  const catchUp = (): string[] | Promise<string[]> => {
    const moved = [...behind.moved].map(([filePath, updateType]) => ({filePath, updateType}));
    const contents = [...behind.contents].map(([filePath, content]) => ({filePath, content}));
    behind.moved.clear();
    behind.contents.clear();
    const isOther = [moved.length > 0 && program.invalidateFiles(moved), contents.length > 0 && program.updateFileContent(contents)];
    return isOther.includes(true) ? setEntryPoints() : [];
  };
  /** Both sides take an edit in the same tick, so no question is answered between the two. */
  const follow = async (stale: Promise<string[]>): Promise<string[]> => {
    prepared.clear();
    if (isMoreComing) {
      hasEarlier = true;
      return stale;
    }
    const isLate = hasEarlier;
    hasEarlier = false;
    const made = Promise.all([...caughtUp.splice(0), catchUp()]);
    const [own, more] = [await stale, (await made).flat()];
    if (isLate) {
      late.push(...more);
    }
    return [...own, ...more];
  };
  /** Before a question. */
  const upToDate = async (): Promise<void> => {
    if (catchingUp || (behind.moved.size === 0 && behind.contents.size === 0)) {
      return catchingUp ?? undefined;
    }
    let isBegun = false;
    const done = threads
      .edit(async () => {
        isBegun = true;
        catchingUp = null;
        const made = Promise.resolve(catchUp());
        caughtUp.push(made);
        return made;
      })
      .then(
        () => {},
        () => {},
      );
    catchingUp = isBegun ? null : done;
    return done;
  };
  /** The last closures of the whole program. */
  let closures = first ?? Promise.resolve(null);
  /**
   * The last question about them. One waits for the other: the engine says what changed since the
   * closures it made last, and its threads can make them in another order than they were asked for.
   */
  let question: Promise<unknown> = closures;
  // ngp's class around the engine's `Analyzer`, which it keeps in a field that's private to its types.
  const engine = (analyzer as {analyzer?: object}).analyzer;
  const isShared = binding.SharedAnalyzer !== undefined && engine instanceof binding.SharedAnalyzer;
  const isOurs = isShared || engine instanceof binding.Analyzer;
  const declarations = binding.Declarations && isOurs ? new Declarations(binding as Required<Engine>) : null;
  let closed = false;
  const asked: Partial<Analyzer> = {
    expectMore(isMore) {
      isMoreComing = isMore;
    },
    takeLate: () => late.splice(0),
    async analyzeFiles(files) {
      await ready;
      void upToDate();
      if (!isOurs) {
        return;
      }
      for (let i = 0; i < files.length && !closed; i += FILES_AT_ONCE) {
        const some = files.slice(i, i + FILES_AT_ONCE);
        await threads.request(() => (isShared ? (engine as {analyzeFiles(files: string[]): Promise<void>}).analyzeFiles(some) : binding.analyzeFiles(engine!, some)));
      }
    },
    whileUnedited: (work) => threads.work(work),
    async scanImports(followsPaths) {
      await ready;
      await upToDate();
      if (!binding.ProgramScan || !program.entryPoints()) {
        return null;
      }
      const scan = new binding.ProgramScan(program, options['verbatimModuleSyntax'] === true, followsPaths ? Object.keys(options['paths'] ?? {}) : []);
      return (file) => scan.imports(file);
    },
    async prepareMetadata(file) {
      await ready;
      if (closed || !declarations) {
        return asked.analyzeFiles!([file]);
      }
      void upToDate();
      // An answer from before an edit that waits isn't one to share.
      await threads.edited();
      if (prepared.has(file)) {
        return;
      }
      let request = asking.get(file);
      if (!request) {
        request = threads
          .request(async () => {
            const hashed = await declarations.hash(engine!, file);
            if (hashed) {
              prepared.set(file, {hashed});
            }
          })
          .finally(() => asking.delete(file));
        asking.set(file, request);
      }
      await request;
    },
    ...(binding.hashFiles && program.closures && program.changedSince
      ? {
          async closures(isThorough = false) {
            await ready;
            await upToDate();
            const answer = question.then(async () => {
              const changed = isThorough ? null : await program.changedClosures?.();
              if (!changed) {
                closures = closuresOf(program);
              }
              const all = await closures;
              return all && lookUp(changed ? closuresByFile(changed) : new Map(), all);
            });
            question = answer.catch(() => {});
            return answer;
          },
          async hashFiles(files: string[], unlessSince: number | null) {
            const hashes = files.length > 0 ? await binding.hashFiles!(files, unlessSince) : Buffer.alloc(0);
            return hashes && files.map((_, i) => nthHash(hashes, i));
          },
          async changedSince(time: number) {
            await ready;
            await upToDate();
            return program.changedSince!(time);
          },
        }
      : {}),
    async getMetadataForFile(file) {
      await ready;
      void upToDate();
      if (!declarations) {
        return analyzer.getMetadataForFile(file);
      }
      await threads.settled();
      const known = prepared.get(file);
      if (known && 'answer' in known) {
        return known.answer;
      }
      const answer = (known && declarations.hashed(known.hashed)) ?? declarations.plain(engine!, file);
      if (answer) {
        prepared.set(file, {answer});
      }
      return answer;
    },
    updateFileContent: (updates) =>
      threads.edit(() => {
        updates.forEach(({filePath, content}) => behind.contents.set(filePath, content));
        return follow(analyzer.updateFileContent(updates));
      }),
    invalidateFiles: (updates) =>
      threads.edit(() => {
        for (const {filePath, updateType} of updates) {
          behind.contents.delete(filePath);
          behind.moved.set(filePath, updateType);
        }
        return follow(analyzer.invalidateFiles(updates));
      }),
    async getTsFileForTemplate(template) {
      await ready;
      await upToDate();
      // The analyzer knows a template from analyzing its components, which nothing may have asked for.
      await asked.analyzeFiles!(program.ownersOfTemplate(template));
      return analyzer.getTsFileForTemplate(template);
    },
    close() {
      closed = true;
      program.close();
      analyzer.close();
    },
  };
  return new Proxy(analyzer, {
    get(target, key) {
      if (Object.hasOwn(asked, key)) {
        return asked[key as keyof Analyzer];
      }
      const member = Reflect.get(target, key, target) as unknown;
      return typeof member === 'function' ? member.bind(target) : member;
    },
  });
}
