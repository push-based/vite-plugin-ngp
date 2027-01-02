import {createHash, randomUUID} from 'node:crypto';
import {readFileSync, statSync} from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type {Engine} from './ngp-api.js';
import {seeTroubleshooting} from './troubleshooting.js';
import type {Tsconfig} from './tsconfig.js';
import type * as TS from 'typescript';
import {typescript} from './typescript.js';

/**
 * Writes a tsconfig that extends the user's and lists only the entry points, and returns its path.
 *
 * After every update, ngp's analyzer re-resolves its entry points: it reloads the tsconfig and
 * re-expands the `include` globs, walking the whole source tree. At 5,000 components that makes a
 * one-line edit cost 172 ms; with only `files` to resolve it costs about 1 ms, with identical
 * output (ng-hybrid-preprocessor-bench, spikes/edit-anatomy.mjs). The analyzer still finds every
 * other file by following imports.
 */
export async function writeEntryTsconfig(options: {
  tsconfig: string;
  /** The same tsconfig, asked only when a `${configDir}` in it may matter: the answer takes a while. */
  config: Tsconfig;
  entries: string[];
  outDir: string;
}): Promise<string> {
  const content = {
    extends: options.tsconfig,
    compilerOptions: mayUseConfigDir(options.tsconfig) ? restatedPaths(await options.config.options()) : {},
    files: options.entries,
    include: [],
  };
  return writeTsconfig(options.outDir, 'entry', content);
}

/**
 * Whether a tsconfig or one it extends has a `${configDir}`. When in doubt, it may. `seen` are those
 * looked at already: one that extends itself is TypeScript's to report.
 */
function mayUseConfigDir(file: string, seen = new Set<string>()): boolean {
  if (seen.has(file)) {
    return false;
  }
  seen.add(file);
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    // TypeScript can't read it either.
    return false;
  }
  // `\u0024` is a `$`, and so on.
  if (text.includes('${configDir}') || text.includes('\\u')) {
    return true;
  }
  if (!text.includes('extends')) {
    return false;
  }
  const code = text.replace(/"(?:[^"\\]|\\.)*"|\/\/.*|\/\*[\s\S]*?\*\//g, (part) => (part.startsWith('"') ? part : ''));
  const found = [...code.matchAll(/"extends"\s*:\s*("(?:[^"\\]|\\.)*"|\[(?:[^"\]]|"(?:[^"\\]|\\.)*")*\])/g)];
  if (found.length !== 1) {
    return true;
  }
  const extended = found[0][1].match(/"(?:[^"\\]|\\.)*"/g);
  return !extended?.every((quoted) => {
    // JSON may write a `/` as `\/`.
    const name = quoted.slice(1, -1).replaceAll('\\/', '/');
    if (!name.startsWith('.') || name.includes('\\')) {
      // From a package: finding it is TypeScript's.
      return false;
    }
    const target = path.resolve(path.dirname(file), name);
    return !mayUseConfigDir(name.endsWith('.json') || isFile(target) ? target : `${target}.json`, seen);
  });
}

function isFile(file: string): boolean {
  return statSync(file, {throwIfNoEntry: false})?.isFile() ?? false;
}

/**
 * What a tsconfig selects, as absolute paths, once TypeScript has followed its `extends`. A config
 * that only extends it would read some of it against its own folder.
 */
export interface Selection {
  /** What `files` lists. */
  files: string[];
  /** The patterns of `include`, which is every file below the tsconfig when it has neither list. */
  include: string[];
  exclude: string[];
  /** The `compilerOptions` that have to be written out again with it. */
  paths: ReturnType<typeof restatedPaths>;
  /** What's wrong with the tsconfig, as text, or null. What could be read is in the lists. */
  error: string | null;
}

/**
 * Reads what a tsconfig selects. The disk isn't searched for what `include` matches, unless
 * `expand` asks for those files in `files` too.
 */
export function readSelection(tsconfig: string, expand = false): Selection {
  const ts = typescript();
  let include: string[] = [];
  let exclude: string[] = [];
  const formatHost = {
    getCanonicalFileName: (file: string) => file,
    getCurrentDirectory: ts.sys.getCurrentDirectory,
    getNewLine: () => ts.sys.newLine,
  };
  const errors: TS.Diagnostic[] = [];
  const parsed = ts.getParsedCommandLineOfConfigFile(tsconfig, {}, {
    ...ts.sys,
    onUnRecoverableConfigFileDiagnostic: (diagnostic) => errors.push(diagnostic),
    readDirectory: (root, extensions, excludes, includes, depth) => {
      include = (includes ?? []).map((pattern) => toPosix(path.resolve(root, pattern)));
      exclude = (excludes ?? []).map((pattern) => toPosix(path.resolve(root, pattern)));
      return expand ? ts.sys.readDirectory(root, extensions, excludes, includes, depth) : [];
    },
  });
  // TS18002/TS18003 say the selection is empty: always, when `readDirectory` returns nothing, and
  // for an app whose config selects nothing on purpose. Neither is an error here.
  errors.push(...(parsed?.errors ?? []).filter((error) => error.code !== 18002 && error.code !== 18003));
  return {files: parsed?.fileNames ?? [], include, exclude, paths: restatedPaths((parsed?.options ?? {}) as Record<string, unknown>), error: errors.length > 0 ? ts.formatDiagnostics(errors, formatHost) : null};
}

/**
 * `paths` and `typeRoots` as absolute paths, when one may come from a `${configDir}`. Inherited, that
 * would be the folder of the generated tsconfig. `compilerOptions` has it filled in, as an absolute path.
 */
function restatedPaths(compilerOptions: Record<string, unknown>): {paths?: Record<string, string[]>; typeRoots?: string[]} {
  const options = compilerOptions as TS.CompilerOptions & {pathsBasePath?: string};
  const {paths, typeRoots} = options;
  const base = options.baseUrl ?? options.pathsBasePath;
  const isRestated = paths && base && Object.values(paths).some((targets) => targets.some((target) => path.isAbsolute(target)));
  return {
    ...(isRestated
      ? {paths: Object.fromEntries(Object.entries(paths).map(([name, targets]) => [name, targets.map((target) => toPosix(path.resolve(base, target)))]))}
      : {}),
    ...(typeRoots ? {typeRoots} : {}),
  };
}

/**
 * Writes the analyzer's tsconfig for `entryOnlyTsconfig: false`: it extends the user's and selects
 * the same files TypeScript does, and returns its path.
 *
 * ngp's analyzer resolves `files`, `include` and `exclude` inherited through `extends` from the
 * root config's folder instead of the folder that declares them, so a base config in `.wxt/` whose
 * `include` starts with `../` made it walk the project's parent folder and time out (#177). Here
 * TypeScript resolves `extends`, per-list overrides and `${configDir}`, and the generated config
 * restates the result so nothing relative is inherited.
 *
 * - native: the resolved patterns, so the analyzer still picks up a file created later when it
 *   rereads this config. `include` is absolute; `exclude` is relative to this config's folder,
 *   since that is how the analyzer matches it.
 * - wasm: the file list itself, with `include: []`. The wasm engine ignores every `exclude`, in
 *   any form (an ngp bug: native honors the same patterns), so patterns would bring back
 *   excluded files. A file created later is seen only once something imports it.
 */
export async function writeFullTsconfig(options: {tsconfig: string; outDir: string; engine: Engine}): Promise<string> {
  // ngp falls back to **/* when `files` and `include` are both empty, from the config's folder.
  // A folder of its own, holding only these JSON files, makes that fallback find nothing.
  const outDir = path.join(options.outDir, 'tsconfig.full');
  // Only wasm needs the files matched; native gets the patterns.
  const {files, include, exclude, paths, error} = readSelection(options.tsconfig, options.engine === 'wasm');
  if (error !== null) throw new Error(error);
  return writeTsconfig(
    outDir,
    'full',
    options.engine === 'wasm'
      ? {extends: options.tsconfig, compilerOptions: paths, files, include: [], exclude: []}
      : {extends: options.tsconfig, compilerOptions: paths, files, include, exclude: exclude.map((pattern) => toPosix(path.relative(outDir, pattern)))},
  );
}

/**
 * Writes the tsconfig a library build compiles with, and returns its path. It extends the
 * library's and replaces `paths`, so that the library's own entry points resolve to their source:
 * `paths` in a config that extends another replaces the other's whole map, so the caller passes
 * every entry, as absolute paths. With `entries` it lists only those files, like
 * `writeEntryTsconfig`, for the analyzer; with `null` it selects what the library's tsconfig
 * does, for the type-check.
 */
export async function writeLibraryTsconfig(options: {
  tsconfig: string;
  paths: Record<string, string[]>;
  entries: string[] | null;
  outDir: string;
}): Promise<string> {
  const selection = readSelection(options.tsconfig);
  const {files, include, exclude} = options.entries ? {files: options.entries, include: [], exclude: []} : selection;
  const content = {extends: options.tsconfig, compilerOptions: {...selection.paths, paths: options.paths}, files, include, exclude};
  return writeTsconfig(options.outDir, options.entries ? 'library' : 'library-check', content);
}

function toPosix(file: string): string {
  return file.split(path.sep).join('/');
}

const UNWRITABLE = ['EACCES', 'EPERM', 'EROFS', 'ENOTDIR', 'EEXIST'];

/** The error of a write to the plugin's folder in Vite's cache directory, with what to do about it. */
export function explainUnwritable(error: unknown, folder: string): unknown {
  const code = (error as NodeJS.ErrnoException).code ?? '';
  return UNWRITABLE.includes(code)
    ? new Error(`[vite-plugin-ngp] Can't write to ${folder} (${code}), where the plugin keeps files for Angular's compiler and the type check. Set Vite's \`cacheDir\` to a folder that can be written.${seeTroubleshooting('unwritable-cache')}`, {cause: error})
    : error;
}

async function writeTsconfig(outDir: string, kind: string, content: object): Promise<string> {
  const json = JSON.stringify(content, null, 2) + '\n';
  // Named by its content, so two Vite processes sharing the cache directory with different
  // entries, like a dev server next to a test run, never overwrite each other's; and written
  // whole, then moved into place, so neither ever reads a half-written file. The analyzer rereads
  // it after every update.
  const hash = createHash('sha256').update(json).digest('hex').slice(0, 8);
  const file = path.join(outDir, `tsconfig.${kind}.${hash}.json`);
  await fs.mkdir(outDir, {recursive: true}).catch((error) => Promise.reject(explainUnwritable(error, outDir)));
  // A name of its own for every write. The browser's and the server's compiler are created at
  // the same time in a dev server that renders pages, with the same entries: named by process
  // alone, both wrote one partial file, and the second to move it found it gone.
  const partial = `${file}.${randomUUID()}.tmp`;
  // Windows refuses to replace a file while another compiler moves the same one into place or reads
  // it. What's there is then what this one has to write, or is about to be.
  // One from an earlier run stays as it is too: what the engine recorded then holds only while the
  // tsconfigs it read are the same files (toolchain/engine/src/record.rs).
  for (let tries = 0; ; tries++) {
    if ((await fs.readFile(file, 'utf8').catch(() => null)) === json) {
      await fs.rm(partial, {force: true});
      return file;
    }
    try {
      await fs.writeFile(partial, json);
      await fs.rename(partial, file);
      return file;
    } catch (error) {
      if (tries === 20 || !['EPERM', 'EACCES', 'EBUSY'].includes((error as NodeJS.ErrnoException).code ?? '')) {
        throw explainUnwritable(error, outDir);
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }
}
