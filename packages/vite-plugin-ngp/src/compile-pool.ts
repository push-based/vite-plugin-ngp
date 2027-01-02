import {Worker} from 'node:worker_threads';
import * as fs from 'node:fs/promises';
import type {ProgramCompiler} from './build-ahead.js';
import type {FromWorker, ToWorker, WorkerData} from './compile-worker.js';
import type {CheckedFile, CompiledModule, CompilerOptions} from './compiler.js';
import {nativeBindingPath, type ProgramFile} from './ngp-api.js';
import {openSharedAnalyzer, type SharedAnalyzer} from './shared-analyzer.js';
import {sendable} from './thread-errors.js';
import type {TsconfigContents} from './tsconfig.js';
import {vitePath} from './windows-paths.js';

type Request = Extract<ToWorker, {type: 'compile' | 'blocks'}>;

/** Modules a thread has at a time: the next one is there when it's done, or waits for a style. */
const AHEAD = 4;
/**
 * A thread loads Angular's compiler first and runs it cold, so another starts only when this many
 * modules wait for each there is. On four cores a second one made a build of 550 modules slower and
 * one of 1,600 faster (decision 143).
 */
const MODULES_PER_THREAD = 500;
/** The files whose type-check blocks are written in one request. */
const BLOCKS = 40;

interface Thread {
  worker: Worker;
  waiting: number;
}

/**
 * Compiles a build's program with ngp on several threads.
 *
 * ngp generates its code in JavaScript, one module at a time, and that's most of a large build. The
 * modules don't need each other's output, only the analysis, and the engine has that once for all
 * of them (shared-analyzer.ts). So each thread has a compiler of its own over the one analyzer.
 */
export class CompilePool implements ProgramCompiler {
  private readonly threads: Thread[] = [];
  private readonly asked = new Map<number, {resolve(result: never): void; reject(error: unknown): void}>();
  private readonly queue: {message: Request}[] = [];
  private count = 0;
  private failure: unknown;

  private constructor(
    private readonly analyzer: SharedAnalyzer,
    private readonly data: WorkerData,
    private readonly options: CompilerOptions,
    private size: number,
    private readonly ngOptions: Promise<TsconfigContents['options']>,
  ) {}

  static async open(options: CompilerOptions, cache: WorkerData['cache'], size: number): Promise<CompilePool> {
    const {config, cache: _, preprocessInlineStyle, onFoundStale: _g, ...rest} = options;
    const analyzer = openSharedAnalyzer(nativeBindingPath(options.toolchainDir), {tsconfigPath: options.analyzerTsconfig, optimize: true, enableHmr: false});
    try {
      for (const [file, replacement] of options.fileReplacements ?? []) {
        await analyzer.updateFileContent([{filePath: file, content: await fs.readFile(replacement, 'utf8')}]);
      }
      const data: WorkerData = {analyzer: analyzer.id, options: rest, cache, styles: Boolean(preprocessInlineStyle)};
      const pool = new CompilePool(analyzer, data, options, size, config!.options());
      pool.ngOptions.catch((error) => pool.fail(error));
      pool.start();
      return pool;
    } catch (error) {
      // The engine keeps it, and the program with it, until it's closed.
      await analyzer.close();
      throw error;
    }
  }

  async *analyzeProgram(): AsyncIterable<ProgramFile[]> {
    for await (const files of this.analyzer.analyzeProgram()) {
      yield files.map((file) => ({...file, filePath: vitePath(file.filePath)}));
    }
  }

  compileFromDisk(file: string, blockPath?: string): Promise<CompiledModule> {
    return this.ask((id) => ({type: 'compile', id, file, blockPath}));
  }

  async writeTypeCheckBlocks(files: [file: string, path: string][]): Promise<CheckedFile[]> {
    const parts: Promise<CheckedFile[]>[] = [];
    for (let i = 0; i < files.length; i += BLOCKS) {
      parts.push(this.ask((id) => ({type: 'blocks', id, files: files.slice(i, i + BLOCKS)})));
    }
    return (await Promise.all(parts)).flat();
  }

  /** Resolves once the threads are gone, and the analysis with them. */
  async close(): Promise<void> {
    this.fail(new Error('the compiler is closed'));
    await Promise.all(this.threads.map(({worker}) => worker.terminate()));
    await this.analyzer.close();
  }

  private ask<T>(message: (id: number) => Request): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      if (this.failure) {
        return reject(this.failure);
      }
      const id = this.count++;
      this.asked.set(id, {resolve, reject});
      this.queue.push({message: message(id)});
      this.send();
      if (this.threads.length < this.size && this.queue.length > this.threads.length * MODULES_PER_THREAD) {
        try {
          this.start();
        } catch {
          // The ones there are do it all.
          this.size = this.threads.length;
        }
      }
    });
  }

  private send(): void {
    for (const thread of this.threads) {
      while (thread.waiting < AHEAD && this.queue.length > 0) {
        thread.waiting++;
        thread.worker.postMessage(this.queue.shift()!.message);
      }
    }
  }

  private start(): void {
    const thread: Thread = {worker: new Worker(new URL('./compile-worker.js', import.meta.url), {workerData: this.data}), waiting: 0};
    this.threads.push(thread);
    this.ngOptions.then(
      (options) => thread.worker.postMessage({type: 'options', options} satisfies ToWorker),
      () => {},
    );
    thread.worker.on('message', async (message: FromWorker) => {
      if (message.type === 'style') {
        const {id, style} = message;
        const answer = await this.options.preprocessInlineStyle!(style).then(
          (result): ToWorker => ({type: 'style', id, result}),
          (error): ToWorker => ({type: 'style', id, result: null, error: sendable(error)}),
        );
        return thread.worker.postMessage(answer);
      }
      if (message.type === 'ready') {
        return;
      }
      const request = this.asked.get(message.id);
      this.asked.delete(message.id);
      thread.waiting--;
      this.send();
      if (message.error !== undefined) {
        request?.reject(message.error);
      } else {
        request?.resolve(message.result as never);
      }
    });
    thread.worker.on('error', (error) => this.fail(error));
    thread.worker.on('messageerror', (error) => this.fail(error));
    // Nobody would answer what it was asked. After `close` nobody waits.
    thread.worker.on('exit', (code) => this.fail(new Error(`vite-plugin-ngp: a thread that compiles the app stopped with exit code ${code}.`)));
  }

  private fail(error: unknown): void {
    this.failure ??= error;
    this.queue.length = 0;
    for (const {reject} of this.asked.values()) {
      reject(this.failure);
    }
    this.asked.clear();
  }
}
