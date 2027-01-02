// The thread that a build's CompilePool and a dev server's StartThreads start
// (src/compile-worker.ts). Run `pnpm build` first. It imports nothing of Vite's here: what the
// process has loaded is what the thread did.

import assert from 'node:assert/strict';
import {once} from 'node:events';
import {test} from 'node:test';
import {Worker} from 'node:worker_threads';

const hasWatcher = () => process.report.getReport().sharedObjects.some((file) => file.endsWith('fsevents.node'));

test('a thread loads no file watcher, which ends the process when the thread is stopped meanwhile', {skip: process.platform !== 'darwin'}, async (t) => {
  const worker = new Worker(new URL('../dist/compile-worker.js', import.meta.url), {
    workerData: {analyzer: 0, options: {}, cache: null, styles: false},
  });
  t.after(() => worker.terminate());
  // It answers once it has loaded Vite, whose parser the linker uses.
  worker.postMessage({type: 'link', id: 1, file: '/a.mjs', code: 'export const a = 1;', jit: false});
  const [answer] = await once(worker, 'message');
  assert.equal(answer.type, 'done');
  assert.equal(answer.error, undefined);
  assert.equal(hasWatcher(), false);

  await import('vite');
  assert.equal(hasWatcher(), true, "Vite doesn't load fsevents any more: src/no-fsevents.ts can go");
});
