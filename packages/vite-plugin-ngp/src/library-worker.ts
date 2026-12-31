// Links and optimizes modules on a thread (library-threads.ts). One answer for each request.

import {parentPort} from 'node:worker_threads';
import type {LibraryRequest, LibraryResult} from './library-threads.js';
import {link} from './linker.js';
import {optimize} from './optimizer.js';

function run(request: LibraryRequest): LibraryResult {
  const result = request.type === 'link' ? link(...request.args) : optimize(...request.args);
  // A SourceMap is an instance of a class, and only its fields arrive.
  return result && {code: result.code, map: {...(result.map as object)}};
}

parentPort!.on('message', ({id, request}: {id: number; request: LibraryRequest}) => {
  try {
    parentPort!.postMessage({id, result: run(request)});
  } catch (error) {
    parentPort!.postMessage({id, error});
  }
});
