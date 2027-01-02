// A dev server with nothing kept (compiler.ts, `KeptSession`) is slowest to show its first page, and
// what it waits for is mostly JavaScript on the thread that answers every request: ngp's, for the
// app's modules, and Angular's linker, for the libraries that Vite pre-bundles. Neither needs the
// result of another module, so threads can do both, as they compile a build (compile-pool.ts).
//
// They're here for that page and nothing else. The first edit ends them, so that what HMR compares
// with is the server's own, and so does a server that has gone quiet, for their memory.

import {availableParallelism} from 'node:os';
import {Worker} from 'node:worker_threads';
import type {FromWorker, ToWorker, WorkerData} from './compile-worker.js';
import type {ApartModule, InlineStylePreprocessor} from './compiler.js';
import type {Linked} from './linker.js';
import {sendable} from './thread-errors.js';
import type {TsconfigContents} from './tsconfig.js';

/**
 * On four cores a second thread made the first page later than one did, since Vite's own threads and
 * the browser want them too. On 14 a second one helped, and a third didn't (decision 162). With fewer
 * than four it hasn't been measured.
 */
function threadsFor(cores: number): number {
  return cores < 4 ? 0 : cores < 8 ? 1 : 2;
}

/** Modules a thread has at a time. With all of them at that, the server's own thread compiles too. */
const AHEAD = 8;

interface Thread {
  worker: Worker;
  /** It has loaded Angular's compiler. Until then the server's own thread is as soon done with a module. */
  ready: boolean;
  asked: Map<number, (result: unknown) => void>;
}

export class StartThreads {
  /** What they did, for the debug log. */
  compiled = 0;
  linked = 0;
  private readonly threads: Thread[] = [];
  private asked = 0;
  private preprocessInlineStyle: InlineStylePreprocessor | undefined;
  private closed = false;

  constructor(private readonly size = threadsFor(availableParallelism())) {}

  /** Whether `start` would start any. */
  get canStart(): boolean {
    return this.size > 0 && !this.closed;
  }

  start(data: Omit<WorkerData, 'styles'>, preprocessInlineStyle: InlineStylePreprocessor | undefined): void {
    this.preprocessInlineStyle = preprocessInlineStyle;
    try {
      for (let i = 0; i < this.size && !this.closed; i++) {
        this.threads.push(this.open({...data, styles: preprocessInlineStyle !== undefined}));
      }
    } catch {
      // Node may not start any, as under `--permission`. The server's own thread does it all then.
    }
  }

  /** They start before the tsconfig is read. */
  configure(options: TsconfigContents['options']): void {
    this.tell({type: 'options', options});
  }

  /** An edit by a plugin that writes code of its own, as some do when the server starts. */
  drop(files: string[]): void {
    this.tell({type: 'drop', files});
  }

  /** Whether one can take a module. */
  get isFree(): boolean {
    return this.threads.some(isFree);
  }

  /** Resolves to null when the server's own thread has to do it after all. */
  async compile(file: string, code: string): Promise<ApartModule | null> {
    const module = await this.ask<ApartModule>(this.threads.filter(isFree), (id) => ({type: 'module', id, file, code}));
    this.compiled += module ? 1 : 0;
    return module;
  }

  /** `link` of linker.ts. Resolves to null when the server's own thread has to do it after all. */
  async link(code: string, file: string, jit: boolean): Promise<{linked: Linked | null} | null> {
    // Also to one that isn't ready: the linker is a module of its own, and loads in a few milliseconds.
    const library = await this.ask<{linked: Linked | null}>(this.threads, (id) => ({type: 'link', id, file, code, jit}));
    this.linked += library ? 1 : 0;
    return library;
  }

  close(): void {
    this.closed = true;
    for (const {worker, asked} of this.threads.splice(0)) {
      void worker.terminate();
      asked.forEach((answer) => answer(null));
    }
  }

  private tell(message: ToWorker): void {
    this.threads.forEach(({worker}) => worker.postMessage(message));
  }

  private ask<T>(threads: Thread[], message: (id: number) => ToWorker): Promise<T | null> {
    const [thread] = threads.toSorted((a, b) => a.asked.size - b.asked.size);
    if (!thread) {
      return Promise.resolve(null);
    }
    const id = this.asked++;
    return new Promise((resolve) => {
      thread.asked.set(id, resolve as (result: unknown) => void);
      thread.worker.postMessage(message(id));
    });
  }

  private open(workerData: WorkerData): Thread {
    const worker = new Worker(new URL('./compile-worker.js', import.meta.url), {workerData});
    const thread: Thread = {worker, ready: false, asked: new Map()};
    worker.unref();
    worker.on('message', async (message: FromWorker) => {
      if (message.type === 'ready') {
        thread.ready = true;
      } else if (message.type === 'style') {
        const {id, style} = message;
        worker.postMessage(
          await this.preprocessInlineStyle!(style).then(
            (result): ToWorker => ({type: 'style', id, result}),
            (error): ToWorker => ({type: 'style', id, result: null, error: sendable(error)}),
          ),
        );
      } else {
        // What went wrong is for the server's own thread to run into, and report.
        thread.asked.get(message.id)?.(message.error === undefined ? message.result : null);
        thread.asked.delete(message.id);
      }
    });
    worker.on('error', () => this.close());
    worker.on('exit', () => this.close());
    return thread;
  }
}

function isFree({ready, asked}: Thread): boolean {
  return ready && asked.size < AHEAD;
}
