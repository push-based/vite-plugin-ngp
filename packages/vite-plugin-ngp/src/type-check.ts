import {spawn, type ChildProcess} from 'node:child_process';
import {existsSync} from 'node:fs';
import * as fs from 'node:fs/promises';
import {createRequire} from 'node:module';
import type {Socket} from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import type {ViteDevServer} from 'vite';
import {
  codeFrame,
  formatDiagnostic,
  isIgnoredInTcb,
  lineAndColumn,
  locateInTemplate,
  parseTscOutput,
  type Diagnostic,
} from './type-check-diagnostics.js';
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
}

export interface CheckedDiagnostic extends Diagnostic {
  /** Source lines around the error, when it has a location. */
  frame?: string;
}

export interface TypeCheckResult {
  diagnostics: CheckedDiagnostic[];
  durationMs: number;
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
  private readonly configFile: string;
  /** The checker's command line before its flags: tsgo's native binary, or Node and tsrs's launcher. */
  private command: string[] | null = null;
  /** Block contents on disk, by block path. */
  private readonly written = new Map<string, string>();
  private readonly config: Tsconfig;
  private child: ChildProcess | null = null;
  /** The child that ends with this process even while it's paused. */
  private guarded: ChildProcess | null = null;
  private isPaused = false;

  constructor(private readonly options: TypeCheckerOptions) {
    this.checker = options.checker ?? 'tsgo';
    this.config = options.config ?? new Tsconfig(options.tsconfig);
    this.tcbDir = path.join(options.outDir, 'blocks');
    this.configFile = path.join(options.outDir, 'tsconfig.json');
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

  /** Runs one check over `blocks`, the type-check block of each component file. */
  check(blocks: Map<string, string>): Promise<TypeCheckResult> {
    return this.checkBlocks(async () => {
      const snapshot = await this.writeBlocks(blocks);
      return {paths: [...snapshot.keys()], read: async (block) => snapshot.get(block)};
    });
  }

  /** Runs one check over blocks already written, each to `blockPath` of its component file. */
  checkWritten(blocks: string[]): Promise<TypeCheckResult> {
    const paths = new Set(blocks);
    return this.checkBlocks(async () => ({
      paths: blocks,
      read: async (block) => (paths.has(block) ? fs.readFile(block, 'utf8') : undefined),
    }));
  }

  private async checkBlocks(write: () => Promise<WrittenBlocks>): Promise<TypeCheckResult> {
    const started = performance.now();
    // A checker the app hasn't installed is one error, reported like any other, until it is.
    try {
      this.command ??= this.checker === 'tsrs' ? [process.execPath, tsrsBin(this.options.cwd)] : [tsgoBin()];
    } catch (error) {
      return {diagnostics: [{code: 'TS0', message: error instanceof Error ? error.message : String(error)}], durationMs: performance.now() - started};
    }
    const blocks = await write();
    await this.writeConfig(blocks.paths);
    const output = await this.run(this.command);
    const raw = parseTscOutput(output.text, this.options.cwd);
    const diagnostics = await this.map(raw, blocks);
    // The checker failed without printing a single error: a crash, or a missing binary.
    if (raw.length === 0 && output.code !== 0) {
      diagnostics.push({code: 'TS0', message: `${this.checker} exited with code ${output.code}:\n${output.text.trim()}` + seeTroubleshooting('checker-exited')});
    }
    return {diagnostics, durationMs: performance.now() - started};
  }

  /** Stops a running checker. The check it belongs to then resolves with whatever it printed. */
  abort(): void {
    this.child?.kill();
    // A paused process ends only once it goes on.
    this.resume();
  }

  /** Has a running checker use no processor until `resume`, and one that starts meanwhile wait. */
  pause(): void {
    this.isPaused = true;
    this.hold();
  }

  private stop(child: ChildProcess): void {
    child.kill('SIGSTOP');
    if (this.guarded === child || child.pid === undefined) {
      return;
    }
    this.guarded = child;
    // If this process is killed, nothing would ever have the paused one go on, or end it. `read`
    // returns once the pipe closes, which it does however this process ends. Ctrl+C isn't for it.
    const guard = spawn('/bin/sh', ['-c', 'read _; kill -9 "$1"', 'sh', String(child.pid)], {stdio: ['pipe', 'ignore', 'ignore'], detached: true});
    guard.on('error', () => {});
    guard.unref();
    (guard.stdin as Socket).unref();
    child.once('close', () => guard.kill());
  }

  resume(): void {
    if (this.isPaused) {
      this.isPaused = false;
      this.hold();
    }
  }

  /**
   * Windows can't stop a process. At the lowest priority it gets what no other wants, and that's
   * nothing while an edit keeps the processor busy.
   */
  private hold(): void {
    if (process.platform !== 'win32') {
      if (!this.isPaused) {
        this.child?.kill('SIGCONT');
      } else if (this.child) {
        this.stop(this.child);
      }
    } else if (this.child?.pid !== undefined) {
      const {PRIORITY_LOW, PRIORITY_NORMAL} = os.constants.priority;
      try {
        os.setPriority(this.child.pid, this.isPaused ? PRIORITY_LOW : PRIORITY_NORMAL);
      } catch {
        // It's done.
      }
    }
  }

  /** Both CLIs take tsc's flags and print tsc's `file(line,col): error TSxxxx: message` lines. */
  private run([command, ...args]: string[]): Promise<{code: number | null; text: string}> {
    return new Promise((resolve, reject) => {
      const child = spawn(command, [...args, '-p', this.configFile, '--pretty', 'false'], {cwd: this.options.cwd});
      this.child = child;
      if (this.isPaused) {
        this.hold();
      }
      let text = '';
      child.stdout.on('data', (chunk) => (text += chunk));
      child.stderr.on('data', (chunk) => (text += chunk));
      child.on('error', reject);
      child.on('close', (code) => {
        this.child = null;
        resolve({code, text});
      });
    });
  }

  /** Where a component file's block goes. */
  blockPath(file: string): string {
    const relative = path.relative(path.parse(file).root, file);
    return path.join(this.tcbDir, relative.replace(/\.[cm]?ts$/, '.ngtypecheck.ts'));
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
        writes.push(fs.mkdir(path.dirname(block), {recursive: true}).then(() => fs.writeFile(block, tcb)));
      }
    }
    for (const block of this.written.keys()) {
      if (!next.has(block)) {
        writes.push(fs.rm(block, {force: true}));
      }
    }
    await Promise.all(writes);
    this.written.clear();
    for (const [block, tcb] of next) {
      this.written.set(block, tcb);
    }
    return next;
  }

  private async writeConfig(blocks: string[]): Promise<void> {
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
        tsBuildInfoFile: path.join(this.options.outDir, `tsconfig.${this.checker}.tsbuildinfo`),
        // The blocks live outside the app. With a narrower rootDir, TypeScript would reject them.
        rootDir: fsRoot,
        rootDirs: [this.tcbDir, fsRoot, ...((options['rootDirs'] as string[] | undefined) ?? [])],
        ...selection.paths,
      },
      // The app's own sources are checked too. Its lists are restated, not inherited: the blocks would
      // replace its `files`, an app with neither list would lose its default `include`, and a
      // `${configDir}` in one would mean this config's folder.
      files: [...selection.files, ...blocks.sort()],
      include: selection.include,
      exclude: selection.exclude,
    };
    await fs.mkdir(this.options.outDir, {recursive: true});
    await fs.writeFile(this.configFile, JSON.stringify(config, null, 2) + '\n');
  }

  private async map(raw: Diagnostic[], blocks: WrittenBlocks): Promise<CheckedDiagnostic[]> {
    const texts = new Map<string, Promise<string | null>>();
    const read = (file: string) => {
      let text = texts.get(file);
      if (!text) {
        text = fs.readFile(file, 'utf8').catch(() => null);
        texts.set(file, text);
      }
      return text;
    };
    const out = new Map<string, CheckedDiagnostic>();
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
      // Two components can share a template; report each error there once.
      out.set(`${mapped.file}:${mapped.line}:${mapped.column}:${mapped.code}:${mapped.message}`, mapped);
    }
    return [...out.values()].sort(
      (a, b) => (a.file ?? '').localeCompare(b.file ?? '') || (a.line ?? 0) - (b.line ?? 0) || (a.column ?? 0) - (b.column ?? 0),
    );
  }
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
  run: () => Promise<TypeCheckResult>;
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

  const scheduler = new CheckScheduler(async () => {
    let result: TypeCheckResult;
    try {
      result = await options.run();
    } catch (error) {
      if (closed) {
        return;
      }
      logger.error(`[vite-plugin-ngp] type-check failed: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}` + seeTroubleshooting('type-check-failed'), {timestamp: true});
      return;
    }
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
  }, EDIT_CHECK_DELAY_MS, () => options.activity.whenIdle(EDIT_CHECK_MAX_WAIT_MS, EDIT_CHECK_QUIET_MS));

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
    },
  };
}
