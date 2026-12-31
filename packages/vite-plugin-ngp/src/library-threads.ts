import {createRequire} from 'node:module';
import {availableParallelism} from 'node:os';
import {Worker} from 'node:worker_threads';
import type {link} from './linker.js';
import type {optimize} from './optimizer.js';

export type LibraryRequest = {type: 'link'; args: Parameters<typeof link>} | {type: 'optimize'; args: Parameters<typeof optimize>};
export type LibraryResult = ReturnType<typeof link>;

interface Task {
  request: LibraryRequest;
  resolve(result: LibraryResult): void;
  reject(error: unknown): void;
}

interface Thread {
  worker: Worker;
  tasks: Map<number, Task>;
}

/** Requests a thread has at a time, so the next one is there when it's done. */
const AHEAD = 2;
/** A thread takes about 80 ms to start, so another starts only when this many requests wait. */
const WAITING_PER_THREAD = 4;
const MAX_THREADS = Math.min(Number(process.env.NGP_LIBRARY_THREADS ?? 2), availableParallelism() - 1);
/** How long the threads stay with nothing to do. A build links and optimizes in one go. */
const IDLE_MS = 500;

const threads = new Set<Thread>();
const queue: Task[] = [];
let count = 0;
let idle: NodeJS.Timeout | undefined;

/**
 * Links or optimizes a module on another thread. Both run on every Angular library an app imports,
 * parse it and edit it, and the main thread has every other plugin's hooks to run meanwhile. With
 * one or two cores there's no other thread to give it to.
 */
export function onLibraryThread(request: LibraryRequest): Promise<LibraryResult> {
  if (MAX_THREADS < 2) {
    return Promise.resolve().then(() => here(request));
  }
  return new Promise((resolve, reject) => {
    queue.push({request, resolve, reject});
    clearTimeout(idle);
    if (threads.size === 0 || (threads.size < MAX_THREADS && queue.length > threads.size * WAITING_PER_THREAD)) {
      start();
    }
    send();
  });
}

function here(request: LibraryRequest): LibraryResult {
  const load = createRequire(import.meta.url);
  return request.type === 'link'
    ? (load('./linker.js') as {link: typeof link}).link(...request.args)
    : (load('./optimizer.js') as {optimize: typeof optimize}).optimize(...request.args);
}

function send(): void {
  for (const thread of threads) {
    while (thread.tasks.size < AHEAD && queue.length > 0) {
      const id = count++;
      const task = queue.shift()!;
      thread.tasks.set(id, task);
      // Node doesn't wait for a thread with nothing to do before it exits.
      thread.worker.ref();
      thread.worker.postMessage({id, request: task.request});
    }
  }
}

function start(): void {
  const thread: Thread = {worker: new Worker(new URL('./library-worker.js', import.meta.url)), tasks: new Map()};
  threads.add(thread);
  thread.worker.on('message', ({id, result, error}: {id: number; result: LibraryResult; error?: unknown}) => {
    const task = thread.tasks.get(id)!;
    thread.tasks.delete(id);
    if (error === undefined) {
      task.resolve(result);
    } else {
      task.reject(error);
    }
    send();
    if (thread.tasks.size === 0) {
      thread.worker.unref();
      stopWhenIdle();
    }
  });
  const gone = (error: unknown) => {
    threads.delete(thread);
    thread.tasks.forEach((task) => task.reject(error));
    thread.tasks.clear();
    // One that couldn't start won't the next time either.
    if (threads.size === 0) {
      queue.splice(0).forEach((task) => task.reject(error));
    }
  };
  thread.worker.on('error', gone);
  thread.worker.on('exit', () => gone(new Error('vite-plugin-ngp: a thread that links libraries stopped.')));
}

function stopWhenIdle(): void {
  if (queue.length > 0 || [...threads].some((thread) => thread.tasks.size > 0)) {
    return;
  }
  clearTimeout(idle);
  idle = setTimeout(() => {
    for (const thread of threads) {
      threads.delete(thread);
      void thread.worker.terminate();
    }
  }, IDLE_MS).unref();
}
