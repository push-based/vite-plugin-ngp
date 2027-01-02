// One thread of a CompilePool or of a dev server's StartThreads: an NgpCompiler over the analyzer
// that those opened.

// Before anything that imports Vite.
import './no-fsevents.js';
import {parentPort, workerData} from 'node:worker_threads';
import type {Linked} from './linker.js';
import {NgpCompiler, type ApartModule, type CheckedFile, type CompiledModule, type CompilerOptions, type InlineStyle} from './compiler.js';
import {OutputCache} from './output-cache.js';
import {sendable} from './thread-errors.js';
import type {TsconfigContents} from './tsconfig.js';

/** What each thread starts with. */
export interface WorkerData {
  /** The analyzer to attach to. */
  analyzer: number;
  options: Omit<CompilerOptions, 'cache' | 'config' | 'preprocessInlineStyle'>;
  cache: {dir: string; scope: string} | null;
  /** Whether inline styles are compiled first, which the thread that started this one does: Vite is there. */
  styles: boolean;
}

export type ToWorker =
  /** The first one: a thread starts before the tsconfig is read, and loads Angular's compiler. */
  | {type: 'options'; options: TsconfigContents['options']}
  | {type: 'compile'; id: number; file: string; blockPath?: string}
  | {type: 'module'; id: number; file: string; code: string}
  | {type: 'link'; id: number; file: string; code: string; jit: boolean}
  /** An edit made these stale. */
  | {type: 'drop'; files: string[]}
  | {type: 'blocks'; id: number; files: [file: string, path: string][]}
  | {type: 'style'; id: number; result: {css: string; dependencies: string[]} | null; error?: unknown};

export type FromWorker =
  /** It has loaded Angular's compiler. */
  | {type: 'ready'}
  | {type: 'done'; id: number; result: CompiledModule | ApartModule | {linked: Linked | null} | CheckedFile[] | null; error?: unknown}
  | {type: 'style'; id: number; style: InlineStyle};

const {analyzer, options, cache, styles} = workerData as WorkerData;
const port = parentPort!;
const asked = new Map<number, {resolve(result: {css: string; dependencies: string[]}): void; reject(error: unknown): void}>();
let count = 0;
let configure: (options: TsconfigContents['options']) => void;
const ngOptions = new Promise<TsconfigContents['options']>((resolve) => (configure = resolve));

const compiler = NgpCompiler.create({
  ...options,
  sharedAnalyzer: analyzer,
  config: {options: () => ngOptions},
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
  if (message.type === 'options') {
    return configure(message.options);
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
    port.postMessage({type: 'done', id, result: await answer(message)} satisfies FromWorker);
  } catch (error) {
    port.postMessage({type: 'done', id, result: null, error: sendable(error)} satisfies FromWorker);
  }
});

async function answer(message: Extract<ToWorker, {type: 'compile' | 'module' | 'link' | 'blocks'}>) {
  if (message.type === 'link') {
    const {link} = await import('./linker.js');
    return {linked: link(message.code, message.file, message.jit)};
  }
  const ngp = await compiler;
  switch (message.type) {
    case 'compile':
      return ngp.compileFromDisk(message.file, message.blockPath);
    case 'module':
      return ngp.compileApart(message.file, message.code);
    case 'blocks':
      return ngp.writeTypeCheckBlocks(message.files);
  }
}
