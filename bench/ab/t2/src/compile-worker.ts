// One thread of a CompilePool: an NgpCompiler over the analyzer the pool opened.

import {parentPort, workerData} from 'node:worker_threads';
import {NgpCompiler, type ApartModule, type CompiledModule, type CompilerOptions, type InlineStyle} from './compiler.js';
import {OutputCache} from './output-cache.js';
import type {TsconfigContents} from './tsconfig.js';

/** What a pool starts each thread with. */
export interface WorkerData {
  /** The analyzer to attach to. */
  analyzer: number;
  options: Omit<CompilerOptions, 'cache' | 'config' | 'preprocessInlineStyle'>;
  cache: {dir: string; scope: string} | null;
  /** Whether inline styles are compiled first, which the pool's own thread does: Vite is there. */
  styles: boolean;
}

export type ToWorker =
  /** The first one: a thread starts before the tsconfig is read, and loads Angular's compiler. */
  | {type: 'tsconfig'; contents: TsconfigContents}
  | {type: 'compile'; id: number; file: string; blockPath?: string}
  | {type: 'module'; id: number; file: string; code: string}
  /** An edit made these stale. */
  | {type: 'drop'; files: string[]}
  | {type: 'blocks'; id: number; files: [file: string, path: string][]}
  | {type: 'style'; id: number; result: {css: string; dependencies: string[]} | null; error?: unknown};

export type FromWorker =
  /** It has loaded Angular's compiler. */
  | {type: 'ready'}
  | {type: 'done'; id: number; result: CompiledModule | ApartModule | string[] | null; error?: unknown}
  | {type: 'style'; id: number; style: InlineStyle};

const {analyzer, options, cache, styles} = workerData as WorkerData;
const port = parentPort!;
const asked = new Map<number, {resolve(result: {css: string; dependencies: string[]}): void; reject(error: unknown): void}>();
let count = 0;
let configure: (contents: TsconfigContents) => void;
const tsconfig = new Promise<TsconfigContents>((resolve) => (configure = resolve));

const compiler = NgpCompiler.create({
  ...options,
  sharedAnalyzer: analyzer,
  config: {read: () => tsconfig},
  ...(cache ? {cache: new OutputCache(cache.dir, cache.scope)} : {}),
  ...(styles
    ? {
        preprocessInlineStyle: (style: InlineStyle) =>
          new Promise((resolve, reject) => {
            const id = count++;
            asked.set(id, {resolve, reject});
            port.postMessage({type: 'style', id, style} satisfies FromWorker);
          }),
      }
    : {}),
});
// Each request reports it.
compiler.then(
  () => port.postMessage({type: 'ready'} satisfies FromWorker),
  () => {},
);

port.on('message', async (message: ToWorker) => {
  if (message.type === 'tsconfig') {
    return configure(message.contents);
  }
  if (message.type === 'drop') {
    return void compiler.then((ngp) => ngp.dropApart(message.files), () => {});
  }
  if (message.type === 'style') {
    const {resolve, reject} = asked.get(message.id)!;
    asked.delete(message.id);
    return message.result ? resolve(message.result) : reject(message.error);
  }
  const {id} = message;
  try {
    const ngp = await compiler;
    const result =
      message.type === 'module'
        ? await ngp.compileApart(message.file, message.code)
        : message.type === 'compile' ? await ngp.compileFromDisk(message.file, message.blockPath) : await ngp.writeTypeCheckBlocks(message.files);
    port.postMessage({type: 'done', id, result} satisfies FromWorker);
  } catch (error) {
    port.postMessage({type: 'done', id, result: null, error: error instanceof Error ? error : String(error)} satisfies FromWorker);
  }
});
