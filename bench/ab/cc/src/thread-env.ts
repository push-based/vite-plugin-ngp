import * as module from 'node:module';
import * as path from 'node:path';

/**
 * The environment for a thread or a process that loads Angular's compiler or TypeScript, which is
 * megabytes of JavaScript for V8 to compile. The `vite` command has Node keep what V8 made of its
 * modules between runs, but that's for the main thread of the process that asks: the others take it
 * from this variable.
 */
export function threadEnv(): NodeJS.ProcessEnv {
  // Of this version of Node, in the folder that the variable names. It isn't there if Node is told
  // not to, or if Vite runs from a script that didn't ask.
  const dir = module.getCompileCacheDir?.();
  return dir && !process.env['NODE_COMPILE_CACHE'] ? {...process.env, NODE_COMPILE_CACHE: path.dirname(dir)} : process.env;
}
