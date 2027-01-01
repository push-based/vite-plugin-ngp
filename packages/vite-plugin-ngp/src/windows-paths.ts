/**
 * On Windows the native engine knows each file by the path Rust's `std::fs::canonicalize` returns,
 * a verbatim path: `\\?\D:\app\src\app.ts`. Vite and the plugin name the same file
 * `D:/app/src/app.ts`. Left alone, the two spellings meet in three places.
 *
 * - The engine keeps its analysis by path, and takes a path it's asked about as it's spelled. Asked
 *   about `D:/app/src/app.ts`, it analyzes a second file next to the verbatim one its own module
 *   resolution found. An edit is filed under the verbatim one, so the other keeps the spans of the
 *   content before the edit (#182). Its imports go from a non-verbatim file to verbatim ones, which
 *   no relative path connects, so a type-check block imports `//?/D:/app/src/child` (#185).
 * - Its results carry verbatim paths, and ngp's backend writes them into the code it emits, such as
 *   the stylesheet imports, where Vite can't resolve them (#148).
 * - ngp's backend works out a component's HMR id with POSIX path rules, so a result path with
 *   backslashes is never inside the root, and the id comes out as the absolute path (#181).
 *
 * `withWindowsPaths` wraps the analyzer so neither side sees the other's spelling. Every path that
 * goes in is first turned into the engine's own, by the engine (`canonicalPaths`). Every string that
 * comes out and starts with the verbatim prefix loses it and gets forward slashes. Only a string
 * that starts with the prefix changes, so file content in the results, such as an inline template,
 * is left as it is.
 *
 * Our own part of the engine (toolchain/engine/src/paths.rs) does the same with the paths it's given
 * and those it lists. The metadata it passes on from the analyzer is rewritten here, by
 * `fromEngineDeep`, in declarations.ts and shared-analyzer.ts.
 */

import {createRequire} from 'node:module';
import * as path from 'node:path';

const VERBATIM_UNC = '\\\\?\\UNC\\';
const VERBATIM = '\\\\?\\';

/** `\\?\D:\x` to `D:/x`, `\\?\UNC\server\share` to `//server/share`; anything else as it is. */
export function fromEngine(value: string): string {
  if (value.startsWith(VERBATIM_UNC)) return '//' + value.slice(VERBATIM_UNC.length).replaceAll('\\', '/');
  if (value.startsWith(VERBATIM)) return value.slice(VERBATIM.length).replaceAll('\\', '/');
  return value;
}

/**
 * A path as Vite names the file: absolute, with forward slashes on Windows too. The module graph
 * and every id a hook receives use that form, so a path in any other finds nothing there. On
 * Windows the analyzer's paths already have it (`withWindowsPaths`). A tsconfig's paths, what
 * `path.resolve` returns and what the file watcher reports don't.
 */
export function vitePath(file: string): string {
  return vitePathOn(path, file);
}

/** `vitePath` under one platform's path rules, so the tests can check Windows anywhere. */
export function vitePathOn(platform: Pick<typeof path, 'resolve' | 'sep'>, file: string): string {
  const resolved = platform.resolve(file);
  return platform.sep === '/' ? resolved : resolved.replaceAll(platform.sep, '/');
}

/**
 * Rewrites every verbatim path in `value`, in place in arrays and plain objects. Class instances
 * are left alone: the analyzer's results are plain data.
 */
export function fromEngineDeep<T>(value: T): T {
  if (typeof value === 'string') return fromEngine(value) as T;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) value[i] = fromEngineDeep(value[i]);
    return value;
  }
  if (value !== null && typeof value === 'object') {
    const proto = Object.getPrototypeOf(value);
    if (proto === Object.prototype || proto === null) {
      const record = value as Record<string, unknown>;
      for (const key of Object.keys(record)) record[key] = fromEngineDeep(record[key]);
    }
  }
  return value;
}

/** A method's arguments that are paths, and the arguments with others in their place. */
interface PathArguments {
  read(args: unknown[]): string[];
  write(args: unknown[], paths: string[]): unknown[];
}

const firstArgument: PathArguments = {
  read: ([file]) => [file as string],
  write: ([, ...rest], [file]) => [file, ...rest],
};

const filePaths: PathArguments = {
  read: ([updates]) => (updates as {filePath: string}[]).map((update) => update.filePath),
  write: ([updates, ...rest], paths) => [(updates as {filePath: string}[]).map((update, i) => ({...update, filePath: paths[i]})), ...rest],
};

/** The analyzer's methods that take paths. */
const PATH_ARGUMENTS: Record<string, PathArguments> = {
  getMetadataForFile: firstArgument,
  getTsFileForTemplate: firstArgument,
  getFileContent: firstArgument,
  readResource: firstArgument,
  updateFileContent: filePaths,
  invalidateFiles: filePaths,
  setEntryPoints: {
    read: ([entryPoints]) => entryPoints as string[],
    write: ([, ...rest], paths) => [paths, ...rest],
  },
};

/** What our native engine translates paths with. Undefined for another engine, and for one of an older toolchain. */
export function enginePaths(nativeBinding: string | undefined): ((paths: string[]) => string[]) | undefined {
  return nativeBinding === undefined ? undefined : (createRequire(import.meta.url)(nativeBinding) as {enginePaths?: (paths: string[]) => string[]}).enginePaths;
}

/**
 * The analyzer, taking paths in any spelling and reporting them the way Vite spells them:
 * `D:/app/src/app.ts`.
 *
 * `enginePaths` is our engine's translation (toolchain/engine/src/paths.rs). With it, a call reaches
 * the analyzer at once. `canonicalPaths` answers later, and a question could get in before an edit.
 */
export function withWindowsPaths<T extends object>(analyzer: T, enginePaths?: (paths: string[]) => string[]): T {
  const engine = analyzer as {canonicalPaths?: (paths: string[]) => Promise<string[]>};
  if (!enginePaths && !engine.canonicalPaths) {
    // An engine without `canonicalPaths` reports paths as given: only its results need rewriting.
    return new Proxy(analyzer, {
      get(target, key, receiver) {
        const member = Reflect.get(target, key, receiver);
        return typeof member === 'function' ? (...args: unknown[]) => translate(member.apply(target, args)) : member;
      },
    });
  }
  /**
   * The engine's path for each path it was asked about, as of the last time it could resolve it.
   * The engine resolves a file that's gone through its folder, and gives up when the folder is gone
   * too. A deleted folder's files are reported one by one, after the folder went, and the engine
   * still knows them by the paths in here.
   */
  const resolved = new Map<string, string>();
  const toEngine = async (paths: string[]) => {
    const canonical = await engine.canonicalPaths!(paths);
    return canonical.map((path, i) => {
      const asked = paths[i]!;
      if (path.startsWith(VERBATIM)) {
        resolved.set(asked, path);
        return path;
      }
      return resolved.get(asked) ?? path;
    });
  };
  return new Proxy(analyzer, {
    get(target, key, receiver) {
      const member = Reflect.get(target, key, receiver);
      if (typeof member !== 'function') return member;
      // Own keys only: `toString` and the rest of Object.prototype aren't in the table.
      const rewrite = typeof key === 'string' && Object.hasOwn(PATH_ARGUMENTS, key) ? PATH_ARGUMENTS[key] : undefined;
      if (!rewrite) return (...args: unknown[]) => translate(member.apply(target, args));
      if (enginePaths) return (...args: unknown[]) => translate(member.apply(target, rewrite.write(args, enginePaths(rewrite.read(args)))));
      return async (...args: unknown[]) => translate(await member.apply(target, rewrite.write(args, await toEngine(rewrite.read(args)))));
    },
  });
}

function translate(result: unknown): unknown {
  if (result instanceof Promise) return result.then(translate);
  if (result !== null && typeof result === 'object' && Symbol.asyncIterator in result) {
    const iterable = result as AsyncIterable<unknown>;
    return (async function* () {
      for await (const item of iterable) yield fromEngineDeep(item);
    })();
  }
  return fromEngineDeep(result);
}
