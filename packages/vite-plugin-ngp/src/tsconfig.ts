import {fork} from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {fileURLToPath} from 'node:url';
import type {AbsoluteFsPath} from '@angular/compiler-cli';
import {readSelection, type Selection} from './entry-tsconfig.js';

/** What a tsconfig comes to, once its `extends` and `include` are followed. */
export interface TsconfigContents {
  /** `compilerOptions` and `angularCompilerOptions`. */
  options: Record<string, unknown>;
  /** The files it includes. */
  rootNames: string[];
  /** What it selects them by. */
  selection: Selection;
  /** Every file its options come from: itself, and what it extends. */
  configFiles: string[];
}

/** Reads a tsconfig as ngc does. It loads TypeScript and Angular's compiler. */
export async function readTsconfig(file: string): Promise<TsconfigContents> {
  const {NodeJSFileSystem, readConfiguration} = await import('@angular/compiler-cli');
  const configFiles = new Set<string>();
  class RecordingFileSystem extends NodeJSFileSystem {
    override readFile(path: AbsoluteFsPath): string {
      configFiles.add(path);
      return super.readFile(path);
    }
  }
  const {options, rootNames} = readConfiguration(file, undefined, new RecordingFileSystem());
  return {options: options as Record<string, unknown>, rootNames, selection: readSelection(file), configFiles: [...configFiles]};
}

/**
 * The app's tsconfig, read when it's first asked for and again once that's out of date.
 *
 * A dev server reads it in a process that exits. TypeScript and Angular's compiler take 130 MB,
 * which a server that stays up all day would otherwise hold for one answer. It takes 40 ms longer,
 * and none of the server's own time.
 */
export class Tsconfig {
  private latest: {contents: Promise<TsconfigContents>; stamp: string | null} | null = null;

  constructor(
    readonly file: string,
    private readonly apart = false,
  ) {}

  async read(): Promise<TsconfigContents> {
    const latest = this.latest;
    // Without a stamp it's still being read.
    if (latest && (latest.stamp === null || latest.stamp === stampOf((await latest.contents).configFiles))) {
      return latest.contents;
    }
    const contents = this.apart ? readApart(this.file) : readTsconfig(this.file);
    const next: NonNullable<typeof this.latest> = {contents, stamp: null};
    this.latest = next;
    contents.then(
      ({configFiles}) => (next.stamp = stampOf(configFiles)),
      () => this.latest === next && (this.latest = null),
    );
    return contents;
  }

  /** Call when a file is added or deleted, so the next read expands the tsconfig's globs again. */
  filesChanged(): void {
    this.latest = null;
  }
}

/** When each file was last written. */
function stampOf(files: string[]): string {
  return files.map((file) => fs.statSync(file, {throwIfNoEntry: false})?.mtimeMs ?? 0).join();
}

async function readApart(file: string): Promise<TsconfigContents> {
  const contents = await new Promise<TsconfigContents | null>((resolve) => {
    // Without this process's flags: with `--inspect` it would ask for the same port.
    const child = fork(path.join(path.dirname(fileURLToPath(import.meta.url)), 'tsconfig-reader.js'), {execArgv: []});
    child.once('message', (message) => resolve(message as TsconfigContents));
    child.once('error', () => resolve(null));
    child.once('exit', () => resolve(null));
    child.send(file, () => {});
  });
  // The child failed: failing here says why.
  return contents ?? readTsconfig(file);
}
