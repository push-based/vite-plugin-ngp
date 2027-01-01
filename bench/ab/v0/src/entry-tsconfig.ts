import {createHash, randomUUID} from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type {Engine} from './ngp-api.js';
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
  entries: string[];
  outDir: string;
}): Promise<string> {
  const content = {
    extends: options.tsconfig,
    files: options.entries,
    include: [],
  };
  return writeTsconfig(options.outDir, 'entry', content);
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
  const ts = typescript();
  let include: string[] = [];
  let exclude: string[] = [];
  const formatHost = {
    getCanonicalFileName: (file: string) => file,
    getCurrentDirectory: ts.sys.getCurrentDirectory,
    getNewLine: () => ts.sys.newLine,
  };
  const parsed = ts.getParsedCommandLineOfConfigFile(options.tsconfig, {}, {
    ...ts.sys,
    onUnRecoverableConfigFileDiagnostic: (diagnostic) => {
      throw new Error(ts.formatDiagnostics([diagnostic], formatHost));
    },
    readDirectory: (root, extensions, excludes, includes, depth) => {
      include = (includes ?? []).map((pattern) => path.resolve(root, pattern));
      exclude = (excludes ?? []).map((pattern) => toPosix(path.relative(outDir, path.resolve(root, pattern))));
      // Only wasm needs the files matched; native gets the patterns.
      return options.engine === 'wasm' ? ts.sys.readDirectory(root, extensions, excludes, includes, depth) : [];
    },
  });
  if (!parsed) throw new Error(`vite-plugin-ngp: could not read ${options.tsconfig}`);
  // TS18002/TS18003 say the selection is empty: always, for native, whose readDirectory returns
  // nothing; and for an app whose config selects nothing on purpose. Neither is an error here.
  const errors = parsed.errors.filter((error) => error.code !== 18002 && error.code !== 18003);
  if (errors.length > 0) throw new Error(ts.formatDiagnostics(errors, formatHost));
  return writeTsconfig(
    outDir,
    'full',
    options.engine === 'wasm'
      ? {extends: options.tsconfig, files: parsed.fileNames, include: [], exclude: []}
      : {extends: options.tsconfig, files: parsed.fileNames, include, exclude},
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
  const content = {
    extends: options.tsconfig,
    compilerOptions: {paths: options.paths},
    ...(options.entries ? {files: options.entries, include: []} : {}),
  };
  return writeTsconfig(options.outDir, options.entries ? 'library' : 'library-check', content);
}

function toPosix(file: string): string {
  return file.split(path.sep).join('/');
}

async function writeTsconfig(outDir: string, kind: string, content: object): Promise<string> {
  const json = JSON.stringify(content, null, 2) + '\n';
  // Named by its content, so two Vite processes sharing the cache directory with different
  // entries, like a dev server next to a test run, never overwrite each other's; and written
  // whole, then moved into place, so neither ever reads a half-written file. The analyzer rereads
  // it after every update.
  const hash = createHash('sha256').update(json).digest('hex').slice(0, 8);
  const file = path.join(outDir, `tsconfig.${kind}.${hash}.json`);
  await fs.mkdir(outDir, {recursive: true});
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
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }
}
