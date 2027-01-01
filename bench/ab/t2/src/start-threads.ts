// The first page of a dev server that has nothing kept takes the longest, and most of that is ngp's
// JavaScript, on the thread that also answers every request. A module only needs the analysis to
// compile, not the others' output, so threads can do it, as they do for a build (compile-pool.ts).
//
// They're here for that page and nothing else. The first edit ends them: a compiler that has seen
// edits is the server's own, and so is everything HMR reads.

import {Worker} from 'node:worker_threads';
import type {FromWorker, ToWorker, WorkerData} from './compile-worker.js';
import type {ApartModule, InlineStylePreprocessor} from './compiler.js';
import type {TsconfigContents} from './tsconfig.js';

/** Modules a thread has at a time. With all of them at that, the server's own thread compiles as well. */
const AHEAD = Number(process.env.NGP_START_AHEAD ?? 8);

interface Thread {
  worker: Worker;
  ready: boolean;
  asked: Map<number, (module: ApartModule | null) => void>;
}

export class StartThreads {
  private readonly threads: Thread[] = [];
  private count = 0;
  private closed = false;
  taken = 0;

  constructor(
    data: WorkerData,
    size: number,
    private readonly preprocessInlineStyle: InlineStylePreprocessor | undefined,
  ) {
    for (let i = 0; i < size; i++) {
      this.start(data);
    }
  }

  configure(contents: TsconfigContents): void {
    for (const {worker} of this.threads) {
      worker.postMessage({type: 'tsconfig', contents} satisfies ToWorker);
    }
  }

  /** Whether a thread can take a module now. */
  get isFree(): boolean {
    return this.next() !== undefined;
  }

  /** Resolves to null when the server's own thread has to compile it after all. */
  async compile(file: string, code: string): Promise<ApartModule | null> {
    const thread = this.next();
    if (!thread) {
      return null;
    }
    const id = this.count++;
    this.taken++;
    return new Promise((resolve) => {
      thread.asked.set(id, resolve);
      thread.worker.postMessage({type: 'module', id, file, code} satisfies ToWorker);
    });
  }

  /** Nothing is being compiled while an edit is made: see `Analyzer.whileUnedited`. */
  drop(files: string[]): void {
    for (const {worker} of this.threads) {
      worker.postMessage({type: 'drop', files} satisfies ToWorker);
    }
  }

  close(): void {
    this.closed = true;
    for (const {worker, asked} of this.threads.splice(0)) {
      asked.forEach((resolve) => resolve(null));
      void worker.terminate();
    }
  }

  private next(): Thread | undefined {
    const free = this.threads.filter(({ready, asked}) => ready && asked.size < AHEAD);
    return free.sort((a, b) => a.asked.size - b.asked.size)[0];
  }

  private start(workerData: WorkerData): void {
    const thread: Thread = {worker: new Worker(new URL('./compile-worker.js', import.meta.url), {workerData}), ready: false, asked: new Map()};
    this.threads.push(thread);
    const {worker, asked} = thread;
    worker.unref();
    worker.on('message', async (message: FromWorker) => {
      if (message.type === 'ready') {
        thread.ready = true;
      } else if (message.type === 'style') {
        const {id, style} = message;
        const answer = await this.preprocessInlineStyle!(style).then(
          (result): ToWorker => ({type: 'style', id, result}),
          (error): ToWorker => ({type: 'style', id, result: null, error}),
        );
        if (!this.closed) {
          worker.postMessage(answer);
        }
      } else {
        // What went wrong is the server's own compile to report.
        asked.get(message.id)?.(message.error === undefined ? (message.result as ApartModule) : null);
        asked.delete(message.id);
      }
    });
    worker.on('error', () => this.close());
  }
}
