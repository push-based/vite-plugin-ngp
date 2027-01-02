import type {ChildProcess} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync} from 'node:fs';
import * as fs from 'node:fs/promises';
import {createRequire} from 'node:module';
import * as path from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import type {ViteDevServer} from 'vite';
import {CheckerProcess} from './checker-process.js';
import {
  codeFrame,
  formatDiagnostic,
  isIgnoredInTcb,
  lineAndColumn,
  locateInTemplate,
  parseTscOutput,
  type Diagnostic,
} from './type-check-diagnostics.js';
import type {Selection} from './entry-tsconfig.js';
import {seeTroubleshooting} from './troubleshooting.js';
import {Tsconfig} from './tsconfig.js';
import {vitePath} from './windows-paths.js';

/** Which TypeScript 7 runs the check: Microsoft's Go port, or Oxc's Rust port. */
export type TypeCheckerKind = 'tsgo' | 'tsrs';

export interface TypeCheckerOptions {
  /** The app's tsconfig. The check extends it. */
  tsconfig: string;
  /** What reads it, when something else reads it too. */
  config?: Tsconfig;
  /** Where the type-check blocks, the check's tsconfig and its build info go. */
  outDir: string;
  /** Working directory for the checker, which prints paths relative to it. `tsrs` is resolved from here. */
  cwd: string;
  /** `tsgo`, which the plugin installs, or `tsrs`, which the app installs. Defaults to `tsgo`. */
  checker?: TypeCheckerKind;
  /** Whether someone waits for the check, as a build does. It then takes some memory to end sooner. */
  isAwaited?: boolean;
}

/**
 * How much more than what's in use `tsgo` lets its memory grow before it looks for garbage, in
 * percent. Go's default is 100. With 400, a large app's check in a build ends 11% sooner, and holds
 * 13% more.
 */
const GARBAGE_PERCENT = '400';

export interface CheckedDiagnostic extends Diagnostic {
  /** Source lines around the error, when it has a location. */
  frame?: string;
}

export interface TypeCheckResult {
  diagnostics: CheckedDiagnostic[];
  durationMs: number;
}

/** What one run of the checker found. */
export interface Checked {
  /** By `fileKey` of the file the checker named, and under '' what it named none for. */
  found: Map<string, CheckedDiagnostic[]>;
  /** Whether it got to the types. It doesn't when a file can't be parsed, or for a mistake in the tsconfig. */
  isComplete: boolean;
}

/** The type-check blocks on disk for one check. */
interface WrittenBlocks {
  paths: string[];
  /** A block's text, or undefined for a file that isn't one. */
  read(path: string): Promise<string | undefined>;
}

/**
 * Type-checks the app the way ngc would: TypeScript 7 (`tsgo`, or `tsrs` when asked) checks the
 * app's own sources together with ngp's type-check blocks, in a child process.
 *
 * The blocks are written under `outDir`, at each component's absolute path, and the check's
 * tsconfig lists them in `rootDirs` next to the filesystem root. Their relative imports, like
 * `import * as i0 from './app'`, then resolve to the app's sources, and TypeScript reports errors
 * in those sources at their real positions. Errors inside a block are mapped to the template.
 */
export class TypeChecker {
  private readonly checker: TypeCheckerKind;
  private readonly tcbDir: string;
  /** The checker's command line before its flags: tsgo's native binary, or Node and tsrs's launcher. */
  private command: string[] | null = null;
  /** Block contents on disk, by block path. */
  private readonly written = new Map<string, string>();
  private writing: Promise<unknown> = Promise.resolve();
  private readonly config: Tsconfig;
  private readonly process = new CheckerProcess();
  /** For `checkEdited`, which doesn't wait for a check of the whole app. */
  private readonly quick = new CheckerProcess();

  /** What the checker's process is told besides. A `GOGC` of the user's own stays. */
  private readonly env: NodeJS.ProcessEnv;

  constructor(private readonly options: TypeCheckerOptions) {
    this.checker = options.checker ?? 'tsgo';
    this.env = this.checker === 'tsgo' && options.isAwaited && !process.env['GOGC'] ? {GOGC: GARBAGE_PERCENT} : {};
    this.config = options.config ?? new Tsconfig(options.tsconfig);
    this.tcbDir = path.join(options.outDir, 'blocks');
  }

  /** The app's .ts files, as its tsconfig includes them: these are what get checked. */
  async programFiles(): Promise<string[]> {
    const {rootNames} = await this.config.read();
    return rootNames.filter((f) => /\.[cm]?ts$/.test(f) && !/\.d\.[cm]?ts$/.test(f)).map((f) => vitePath(path.resolve(f)));
  }

  /** Call when a file is added or deleted, so the next check re-expands the tsconfig's globs. */
  filesChanged(): void {
    this.config.filesChanged();
  }

  get child(): ChildProcess | null {
    return this.process.child;
  }

  /** Runs one check over `blocks`, the type-check block of each component file. */
  check(blocks: Map<string, string>): Promise<TypeCheckResult> {
    return timed(async () => diagnosticsOf([...(await this.checkAll(blocks)).found.values()]));
  }

  /** Runs one check over blocks already written, each to `blockPath` of its component file. */
  checkWritten(blocks: string[]): Promise<TypeCheckResult> {
    return timed(async () => diagnosticsOf([...(await this.checkAllWritten(blocks)).found.values()]));
  }

  /** `checkWritten`, for what's told of each file. */
  checkAllWritten(blocks: string[]): Promise<Checked> {
    const paths = new Set(blocks);
    return this.checkApp({paths: blocks, read: async (block) => (paths.has(block) ? fs.readFile(block, 'utf8') : undefined)});
  }

  /** `check`, for what's told of each file. */
  async checkAll(blocks: Map<string, string>): Promise<Checked> {
    const snapshot = await this.inTurn(() => this.writeBlocks(blocks));
    return this.checkApp({paths: [...snapshot.keys()], read: async (block) => snapshot.get(block)});
  }

  /**
   * A hash of what a check over these blocks follows from, besides what's in the files. Null when that
   * can't be told: the checker isn't installed, or the tsconfig has it look in several places, where a
   * new file can come first.
   */
  async identity(blocks: string[]): Promise<string | null> {
    try {
      const {options, rootNames} = await this.config.read();
      const {paths = {}, rootDirs = [], moduleSuffixes = [], types = []} = options as {paths?: Record<string, string[]>; rootDirs?: string[]; moduleSuffixes?: string[]; types?: string[]};
      if (rootDirs.length + moduleSuffixes.length > 0 || types.includes('*') || Object.entries(paths).some(([from, to]) => from.includes('*') && to.length > 1)) {
        return null;
      }
      const {version} = JSON.parse(await fs.readFile(path.join(path.dirname(this.commandLine().at(-1)!), '../package.json'), 'utf8')) as {version: string};
      const all = [this.checker, version, options, rootNames, await this.configOf('tsconfig', await this.filesOf(blocks))];
      return createHash('sha256').update(JSON.stringify(all)).digest('hex');
    } catch {
      return null;
    }
  }

  private async checkApp(blocks: WrittenBlocks): Promise<Checked> {
    return this.run(this.process, 'tsconfig', await this.filesOf(blocks.paths), blocks);
  }

  private async filesOf(blocks: string[]): Promise<Selection> {
    const {selection} = await this.config.read();
    // The app's own sources are checked too. Its lists are restated, not inherited: the blocks would
    // replace its `files`, an app with neither list would lose its default `include`, and a
    // `${configDir}` in one would mean this config's folder.
    return {...selection, files: [...selection.files, ...[...blocks].sort()]};
  }

  /**
   * Checks `files` and what they import, and nothing else of the app. `read` gives a block's text:
   * by default as `writeEdited` left it.
   */
  checkEdited(files: string[], read: WrittenBlocks['read'] = async (block) => this.written.get(block)): Promise<Checked> {
    return this.run(this.quick, 'edited', {files, include: []}, {paths: [], read});
  }

  /** Where the checker keeps what it knows of the app, or of the files of the last `checkEdited`. */
  buildInfo(name: 'tsconfig' | 'edited'): string {
    return path.join(this.options.outDir, `${name}.${this.checker}.tsbuildinfo`);
  }

  private async run(checker: CheckerProcess, name: 'tsconfig' | 'edited', files: Partial<Selection>, blocks: WrittenBlocks): Promise<Checked> {
    // A checker the app hasn't installed is one error, reported like any other, until it is.
    let line: string[];
    try {
      line = this.commandLine();
    } catch (error) {
      return failed(error instanceof Error ? error.message : String(error));
    }
    const config = path.join(this.options.outDir, `${name}.json`);
    await this.writeConfig(config, name, files);
    // Both CLIs take tsc's flags and print tsc's `file(line,col): error TSxxxx: message` lines.
    const [command, ...args] = line;
    const output = await checker.run(command!, [...args, '-p', config, '--pretty', 'false'], this.options.cwd, this.env);
    const raw = parseTscOutput(output.text, this.options.cwd);
    // The checker failed without printing a single error: a crash, or a missing binary.
    if (raw.length === 0 && output.code !== 0) {
      return failed(`${this.checker} exited with code ${output.code}:\n${output.text.trim()}` + seeTroubleshooting('checker-exited'));
    }
    return {found: await this.map(raw, blocks), isComplete: raw.every(isAboutTypes)};
  }

  private commandLine(): string[] {
    return (this.command ??= this.checker === 'tsrs' ? [process.execPath, tsrsBin(this.options.cwd)] : [tsgoBin()]);
  }

  /** Stops a running checker. The check it belongs to then resolves with whatever it printed. */
  abort(): void {
    this.process.abort();
    this.quick.abort();
  }

  /** Has a running checker use no processor until `resume`, and one that starts meanwhile wait. */
  pause(): void {
    this.process.pause();
    this.quick.pause();
  }

  resume(): void {
    this.process.resume();
    this.quick.resume();
  }

  blockPaths(blocks: Map<string, string>): string[] {
    return [...blocks.keys()].map((file) => this.blockPath(file));
  }

  /** Where a component file's block goes. */
  blockPath(file: string): string {
    const relative = path.relative(path.parse(file).root, file);
    return path.join(this.tcbDir, relative.replace(/\.[cm]?ts$/, '.ngtypecheck.ts'));
  }

  /**
   * Writes the blocks that changed since the last check, and returns their component files. Null when
   * one is gone, which is left for `check`: a checker that's running may still read it.
   */
  writeEdited(blocks: Map<string, string>): Promise<string[] | null> {
    return this.inTurn(() => this.writeEditedNow(blocks));
  }

  /** Writes every block, for `writeEdited` to go on from. */
  async write(blocks: Map<string, string>): Promise<void> {
    await this.inTurn(() => this.writeBlocks(blocks));
  }

  private async writeEditedNow(blocks: Map<string, string>): Promise<string[] | null> {
    const edited = [...blocks].filter(([file, tcb]) => this.written.get(this.blockPath(file)) !== tcb);
    const added = edited.filter(([file]) => !this.written.has(this.blockPath(file))).length;
    if (this.written.size + added !== blocks.size) {
      return null;
    }
    await Promise.all(edited.map(([file, tcb]) => this.writeBlock(this.blockPath(file), tcb)));
    return edited.map(([file]) => file);
  }

  private async writeBlock(block: string, tcb: string): Promise<void> {
    await fs.mkdir(path.dirname(block), {recursive: true});
    await fs.writeFile(block, tcb);
    this.written.set(block, tcb);
  }

  /** Two checks never write at once: the older text of a block could be the one that stays. */
  private inTurn<T>(write: () => Promise<T>): Promise<T> {
    const turn = this.writing.then(write);
    this.writing = turn.catch(() => {});
    return turn;
  }

  /** Writes blocks that changed, deletes ones that are gone, and returns what's on disk now. */
  private async writeBlocks(blocks: Map<string, string>): Promise<Map<string, string>> {
    const next = new Map<string, string>();
    for (const [file, tcb] of blocks) {
      next.set(this.blockPath(file), tcb);
    }
    const writes: Promise<unknown>[] = [];
    for (const [block, tcb] of next) {
      if (this.written.get(block) !== tcb) {
        writes.push(this.writeBlock(block, tcb));
      }
    }
    for (const block of this.written.keys()) {
      if (!next.has(block)) {
        this.written.delete(block);
        writes.push(fs.rm(block, {force: true}));
      }
    }
    await Promise.all(writes);
    return next;
  }

  private async writeConfig(file: string, name: 'tsconfig' | 'edited', files: Partial<Selection>): Promise<void> {
    const config = await this.configOf(name, files);
    await fs.mkdir(this.options.outDir, {recursive: true});
    await fs.writeFile(file, config);
  }

  private async configOf(name: 'tsconfig' | 'edited', files: Partial<Selection>): Promise<string> {
    const fsRoot = path.parse(this.options.tsconfig).root;
    // A mistake in the tsconfig is the checker's to report: its own config extends that one.
    const {options, selection} = await this.config.read();
    const config = {
      extends: this.options.tsconfig,
      compilerOptions: {
        noEmit: true,
        emitDeclarationOnly: false,
        declaration: false,
        // TypeScript rejects these three without `declaration`. `ng generate library` writes a
        // tsconfig.lib.json with `declarationMap` on.
        declarationMap: false,
        declarationDir: null,
        isolatedDeclarations: false,
        composite: false,
        // Rechecks only what an edit can affect. The build info is a cache, kept next to the blocks,
        // one per checker: neither reads the other's.
        incremental: true,
        tsBuildInfoFile: this.buildInfo(name),
        // The blocks live outside the app. With a narrower rootDir, TypeScript would reject them.
        rootDir: fsRoot,
        rootDirs: [this.tcbDir, fsRoot, ...((options['rootDirs'] as string[] | undefined) ?? [])],
        ...selection.paths,
      },
      files: files.files,
      include: files.include,
      exclude: files.exclude,
    };
    return JSON.stringify(config, null, 2) + '\n';
  }

  private async map(raw: Diagnostic[], blocks: WrittenBlocks): Promise<Checked['found']> {
    const texts = new Map<string, Promise<string | null>>();
    const read = (file: string) => {
      let text = texts.get(file);
      if (!text) {
        text = fs.readFile(file, 'utf8').catch(() => null);
        texts.set(file, text);
      }
      return text;
    };
    const found: Checked['found'] = new Map();
    for (const d of raw) {
      let mapped: CheckedDiagnostic = d;
      const tcb = d.file ? await blocks.read(path.resolve(d.file)) : undefined;
      if (tcb !== undefined && d.line && d.column) {
        if (isIgnoredInTcb(d.code)) {
          continue;
        }
        const location = locateInTemplate(tcb, d.line, d.column);
        if (location === 'ignore') {
          continue;
        }
        if (location) {
          const text = await read(location.file);
          if (text !== null) {
            mapped = {...d, file: location.file, ...lineAndColumn(text, location.offset)};
          }
        }
      }
      if (mapped.file && mapped.line && mapped.column) {
        const text = await read(mapped.file);
        if (text !== null) {
          mapped = {...mapped, frame: codeFrame(text, mapped.line, mapped.column)};
        }
      }
      const key = d.file ? fileKey(d.file) : '';
      const others = found.get(key);
      if (others) {
        others.push(mapped);
      } else {
        found.set(key, [mapped]);
      }
    }
    return found;
  }
}

/**
 * How one file is told from another. A checker's build info has the paths of a disk that ignores case
 * in lower case.
 */
export function fileKey(file: string): string {
  const named = vitePath(file);
  return process.platform === 'linux' ? named : named.toLowerCase();
}

/** TypeScript checks no types before every file parses and the options are right. Those are errors 1000 to 1999, and ones elsewhere. */
function isAboutTypes({file, code}: Diagnostic): boolean {
  return file !== undefined && /\.[cm]?tsx?$/.test(file) && !/^TS1\d{3}$/.test(code);
}

function failed(message: string): Checked {
  return {found: new Map([['', [{code: 'TS0', message}]]]), isComplete: false};
}

async function timed(check: () => Promise<CheckedDiagnostic[]>): Promise<TypeCheckResult> {
  const started = performance.now();
  return {diagnostics: await check(), durationMs: performance.now() - started};
}

/** In order, and each once: two components can share a template. */
export function diagnosticsOf(found: CheckedDiagnostic[][]): CheckedDiagnostic[] {
  const each = new Map(found.flat().map((d) => [`${d.file}:${d.line}:${d.column}:${d.code}:${d.message}`, d]));
  return [...each.values()].sort(
    (a, b) => (a.file ?? '').localeCompare(b.file ?? '') || (a.line ?? 0) - (b.line ?? 0) || (a.column ?? 0) - (b.column ?? 0),
  );
}

/**
 * TypeScript 7's CLI: the native binary in `@typescript/typescript-<platform>-<arch>`, one of the
 * plugin's optional dependencies, the way esbuild ships its binaries. The `typescript@7` package is
 * only a Node launcher for the same binary, and under any alias pnpm 11 and later link it as
 * `typescript` inside the plugin, where it stood in for the app's TypeScript 6 peer.
 * `platform` and `arch` are parameters for tests.
 */
export function tsgoBin(platform: string = process.platform, arch: string = process.arch): string {
  const require = createRequire(import.meta.url);
  const name = `@typescript/typescript-${platform}-${arch}`;
  let pkg: string;
  try {
    pkg = require.resolve(`${name}/package.json`);
  } catch {
    const {optionalDependencies = {}} = require('../package.json') as {optionalDependencies?: Record<string, string>};
    throw new Error(
      name in optionalDependencies
        ? `typeCheck needs ${name}, TypeScript 7's binary for ${platform}-${arch}, which isn't installed. It's an optional dependency of @push-based/vite-plugin-ngp, and the install left it out: install again with optional dependencies, not --no-optional or --omit=optional, or set typeCheck: false.`
        : `typeCheck needs ${name}, and TypeScript 7 publishes no binary for ${platform}-${arch}. Set typeCheck: false on this platform.`,
    );
  }
  // The same path TypeScript's own launcher runs (typescript/lib/getExePath.js).
  let exe = path.join(path.dirname(pkg), 'lib', platform === 'win32' ? 'tsc.exe' : 'tsc');
  if (!existsSync(exe)) {
    throw new Error(`typeCheck needs TypeScript 7's binary at ${exe}, and ${name} has none there. Reinstall it.`);
  }
  if (platform === 'win32' && exe.length >= 248) {
    exe = `\\\\?\\${exe}`;
  }
  return exe;
}

/**
 * tsrs's CLI, resolved from the app: the plugin lists tsrs only as an optional peer dependency, so
 * the app picks the version and pays for the binary only if it asks for it.
 */
function tsrsBin(root: string): string {
  const require = createRequire(path.join(root, 'package.json'));
  let pkg: string;
  try {
    pkg = require.resolve('tsrs/package.json');
  } catch {
    throw new Error(
      `typeChecker: 'tsrs' needs the tsrs package, which isn't installed in ${root}. Run \`npm install -D tsrs\`, or set typeChecker: 'tsgo'.` + seeTroubleshooting('tsrs-not-installed'),
    );
  }
  return path.join(path.dirname(pkg), 'bin/tsrs');
}

/**
 * Runs checks after edits without ever running two at once. Each `schedule()` restarts a short
 * wait, and after it the check waits for `ready`. A request that arrives while a check runs starts
 * one more check when it finishes.
 */
export class CheckScheduler {
  private timer: NodeJS.Timeout | null = null;
  /** Which request the next check is for. One that waits for `ready` gives way to a later one. */
  private latest = 0;
  private running: Promise<void> | null = null;
  private again = false;
  private closed = false;

  constructor(
    private readonly run: () => Promise<void>,
    private readonly delayMs: number,
    private readonly ready: () => Promise<void> = async () => {},
  ) {}

  schedule(delayMs = this.delayMs): void {
    if (this.closed) {
      return;
    }
    if (this.running) {
      this.again = true;
      return;
    }
    if (this.timer) {
      clearTimeout(this.timer);
    }
    const request = ++this.latest;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.ready().then(() => {
        if (request === this.latest) {
          this.start();
        }
      });
    }, delayMs);
  }

  private start(): void {
    this.running = this.run().finally(() => {
      this.running = null;
      if (this.again) {
        this.again = false;
        this.schedule();
      }
    });
  }

  /** Cancels a pending check, and resolves when a running one has finished. */
  async close(): Promise<void> {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.again = false;
    this.closed = true;
    this.latest++;
    await this.running;
  }
}

/**
 * Whether the dev server is busy: answering a request, or compiling a module. `whenIdle` tells
 * when it has done neither for a while, which on a big app is when the first page has loaded.
 */
export class ServerActivity {
  /** How many requests and compiles have started. */
  begun = 0;
  private inFlight = 0;
  private readonly waiters = new Set<{quietMs: number; timer: NodeJS.Timeout | null; done(): void}>();

  /** @param quietMs how long nothing has to be in flight before the server counts as idle. */
  constructor(private readonly quietMs: number) {}

  /** Marks the start of a request or a compile. Returns what marks its end; calling it twice is fine. */
  begin(): () => void {
    this.begun++;
    this.inFlight++;
    for (const waiter of this.waiters) {
      if (waiter.timer) {
        clearTimeout(waiter.timer);
        waiter.timer = null;
      }
    }
    let ended = false;
    return () => {
      if (ended) {
        return;
      }
      ended = true;
      this.inFlight--;
      this.arm();
    };
  }

  /** A middleware that counts every request the server answers, until its response closes. */
  middleware = (_req: unknown, res: {once(event: 'close', listener: () => void): unknown}, next: () => void): void => {
    res.once('close', this.begin());
    next();
  };

  /** Resolves once nothing has been in flight for `quietMs`, or after `maxWaitMs`, whichever is first. */
  whenIdle(maxWaitMs: number, quietMs = this.quietMs): Promise<void> {
    return new Promise((resolve) => {
      const waiter = {
        quietMs,
        timer: null as NodeJS.Timeout | null,
        done: () => {
          clearTimeout(cap);
          if (waiter.timer) {
            clearTimeout(waiter.timer);
          }
          this.waiters.delete(waiter);
          resolve();
        },
      };
      const cap = setTimeout(waiter.done, maxWaitMs);
      cap.unref();
      this.waiters.add(waiter);
      this.arm();
    });
  }

  private arm(): void {
    if (this.inFlight > 0) {
      return;
    }
    for (const waiter of this.waiters) {
      waiter.timer ??= setTimeout(waiter.done, waiter.quietMs).unref();
    }
  }
}

/** The browser module that shows type errors in Vite's overlay, served at this URL in dev. */
export const OVERLAY_CLIENT_URL = '/@ngp/type-check-client.js';
export const OVERLAY_CLIENT_ID = '\0vite-plugin-ngp:type-check-client';
const EVENT = 'ngp:type-check';

/**
 * Opens Vite's own error overlay for type errors and closes it when they're fixed. Vite closes its
 * overlay only on the next module update or reload, and a template edit applied in place is
 * neither, so the overlay is driven from here. It only closes overlays it opened itself.
 */
export const OVERLAY_CLIENT = `
if (import.meta.hot) {
  const owned = 'data-ngp-type-check';
  import.meta.hot.on(${JSON.stringify(EVENT)}, ({error}) => {
    document.querySelectorAll('vite-error-overlay[' + owned + ']').forEach((el) => el.close());
    const Overlay = customElements.get('vite-error-overlay');
    if (error && Overlay) {
      const overlay = new Overlay(error);
      overlay.setAttribute(owned, '');
      document.body.appendChild(overlay);
    }
  });
  import.meta.hot.send(${JSON.stringify(EVENT + ':ready')});
}
`;

/** The errors as text: `file:line:col - error TSxxxx: message`, each followed by its frame if asked. */
export function formatReport(diagnostics: CheckedDiagnostic[], root: string, frames: boolean): string {
  return diagnostics
    .map((d) => formatDiagnostic(d, root) + (frames && d.frame ? '\n' + d.frame : ''))
    .join(frames ? '\n\n' : '\n');
}

function summary(diagnostics: CheckedDiagnostic[], durationMs: number): string {
  const n = diagnostics.length;
  return `type-check: ${n === 0 ? 'no errors' : `${n} error${n === 1 ? '' : 's'}`} (${Math.round(durationMs)} ms)`;
}

/** Fails the build on any error. */
export function buildReport(result: TypeCheckResult, root: string): {error?: string; info: string} {
  const info = `[vite-plugin-ngp] ${summary(result.diagnostics, result.durationMs)}`;
  return result.diagnostics.length > 0 ? {info, error: `${info}\n\n${formatReport(result.diagnostics, root, true)}`} : {info};
}

/** The first check starts this long after the dev server last answered a request or compiled a module. */
export const FIRST_CHECK_QUIET_MS = 500;
/** Or this long after the server started listening, if it never goes quiet for that long. */
export const FIRST_CHECK_MAX_WAIT_MS = 60_000;
/** A check after an edit starts this long after the last edit, */
const EDIT_CHECK_DELAY_MS = 200;
/**
 * and once the server has been quiet for this long: an edit can reload the page, and on a machine
 * with few cores the check takes them from the page.
 */
const EDIT_CHECK_QUIET_MS = 100;
/** Or this long after the edit, for an app that always has a request open, such as an event stream. */
const EDIT_CHECK_MAX_WAIT_MS = 2000;

/**
 * Checks once the dev server has gone idle, after starting and after every edit, debounced, and
 * reports to the terminal and the overlay. Reports go out only when the set of errors changes, so
 * an unrelated edit doesn't print the same errors again.
 */
export function startDevTypeCheck(options: {
  server: ViteDevServer;
  /** What the server is doing. The middleware is installed here; compiles are marked by the caller. */
  activity: ServerActivity;
  /** Checks the whole app. `isCurrent` is false when something was edited meanwhile. */
  checkAll: () => Promise<{result: TypeCheckResult; isCurrent: boolean}>;
  /** Checks the edited files. Without `isWhole`, or for null, the whole app has to be checked next. */
  checkEdits: () => Promise<{result: TypeCheckResult; isWhole: boolean} | null>;
  /** Called when a .ts file is added or deleted. */
  filesChanged: () => void;
  /** Null until the first check. */
  checker: () => Pick<TypeChecker, 'abort' | 'pause' | 'resume'> | null;
  overlay: boolean;
}): {schedule(): void; close(): Promise<void>} {
  const {server} = options;
  const logger = server.config.logger;
  const root = server.config.root;
  const hot = server.environments.client.hot;
  let reported = '';
  let overlayError: object | null = null;
  let closed = false;
  let edits = 0;

  /** What the check returns, or null if it failed. */
  const attempt = async <T>(check: () => Promise<T>): Promise<T | null> => {
    try {
      return await check();
    } catch (error) {
      if (!closed) {
        logger.error(`[vite-plugin-ngp] type-check failed: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}` + seeTroubleshooting('type-check-failed'), {timestamp: true});
      }
      return null;
    }
  };

  const scheduler = new CheckScheduler(async () => {
    const checked = await attempt(options.checkEdits);
    if (checked) {
      report(checked.result);
    }
    if (!checked?.isWhole && !closed) {
      if (whole) {
        isWholeAgain = true;
      } else {
        whole = checkAll().finally(() => (whole = null));
      }
    }
  }, EDIT_CHECK_DELAY_MS, () => options.activity.whenIdle(EDIT_CHECK_MAX_WAIT_MS, EDIT_CHECK_QUIET_MS));

  /** The check of the whole app, while it runs. An edit doesn't wait for it: on a large app it takes seconds. */
  let whole: Promise<void> | null = null;
  /** Whether an edit called for another one meanwhile. */
  let isWholeAgain = false;
  const checkAll = async () => {
    isWholeAgain = false;
    const checked = await attempt(options.checkAll);
    if (checked) {
      report(checked.result);
    }
    // The edits made meanwhile are judged by this check now, and may not call for another.
    if (isWholeAgain || (checked && !checked.isCurrent)) {
      scheduler.schedule(0);
    }
  };

  const report = (result: TypeCheckResult) => {
    const {diagnostics} = result;
    const text = formatReport(diagnostics, root, true);
    if (closed || text === reported) {
      return;
    }
    const firstReport = reported === '' && diagnostics.length === 0;
    reported = text;
    if (diagnostics.length > 0) {
      logger.error(`[vite-plugin-ngp] ${summary(diagnostics, result.durationMs)}\n\n${text}\n`, {timestamp: true});
    } else if (!firstReport) {
      logger.info(`[vite-plugin-ngp] ${summary(diagnostics, result.durationMs)}`, {timestamp: true});
    }
    const first = diagnostics[0];
    overlayError = first
      ? {
          plugin: 'vite-plugin-ngp:type-check',
          message: `${summary(diagnostics, result.durationMs)}\n\n${formatReport(diagnostics, root, false)}`,
          id: first.file,
          frame: first.frame,
          loc: first.file && first.line ? {file: first.file, line: first.line, column: first.column} : undefined,
          stack: '',
        }
      : null;
    if (options.overlay) {
      hot.send(EVENT, {error: overlayError});
    }
  };

  /** Pauses the check an earlier edit started, as long as the next would wait to start: the page comes first. */
  const makeRoom = async () => {
    const edit = ++edits;
    options.checker()?.pause();
    await sleep(EDIT_CHECK_DELAY_MS, undefined, {ref: false});
    await options.activity.whenIdle(EDIT_CHECK_MAX_WAIT_MS, EDIT_CHECK_QUIET_MS);
    if (edit === edits) {
      options.checker()?.resume();
    }
  };

  if (options.overlay) {
    // A page that loads after the check ran asks for the current errors.
    hot.on(`${EVENT}:ready`, (_data: unknown, client: {send(event: string, payload?: unknown): void}) => {
      client.send(EVENT, {error: overlayError});
    });
  }
  // A new or deleted .ts file can change what the tsconfig includes.
  const filesChanged = (file: string) => {
    if (/\.[cm]?ts$/.test(file)) {
      options.filesChanged();
      scheduler.schedule();
    }
  };
  server.watcher.on('add', filesChanged);
  server.watcher.on('unlink', filesChanged);
  // The first check waits until the server is idle. Generating every component's block runs on the
  // server's thread, and while the first page is compiling, everything on that thread waits for it.
  // In the middleware chain this runs before Vite's own, so it sees every request.
  server.middlewares.use(options.activity.middleware);
  const first = () => {
    void options.activity.whenIdle(FIRST_CHECK_MAX_WAIT_MS).then(() => scheduler.schedule(0));
  };
  if (server.httpServer) {
    server.httpServer.once('listening', first);
  } else {
    first();
  }
  return {
    schedule() {
      void makeRoom();
      scheduler.schedule();
    },
    async close() {
      closed = true;
      options.checker()?.abort();
      await scheduler.close();
      await whole;
    },
  };
}
