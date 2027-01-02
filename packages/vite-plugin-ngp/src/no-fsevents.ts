// What a thread of a CompilePool or of a dev server's StartThreads imports first. It uses Vite's
// parser, and Vite's package loads `fsevents`, the macOS file watcher, as soon as it's imported. A
// thread that's stopped while that loads ends the whole process, the dev server with it: fsevents
// calls `abort()` where Node-API refuses it. An edit stops the threads whenever it comes, so they go
// without the watcher, which they don't use. Vite takes that as it does on Linux, which has none.

import Module from 'node:module';

const loader = Module as unknown as {_load(request: string, ...rest: unknown[]): unknown};
const load = loader._load;

loader._load = function (request, ...rest) {
  if (request === 'fsevents') {
    throw Object.assign(new Error("vite-plugin-ngp: a thread doesn't load fsevents."), {code: 'MODULE_NOT_FOUND'});
  }
  return load.call(this, request, ...rest);
};
