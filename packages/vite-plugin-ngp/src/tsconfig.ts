import {fork} from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {fileURLToPath} from 'node:url';
import type {AbsoluteFsPath} from '@angular/compiler-cli';
import {readSelection, type Selection} from './entry-tsconfig.js';
import {packageVersion, type OutputCache} from './output-cache.js';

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
  asked: Asked;
}

/**
 * What the disk was asked for the options, with its answers: the text of each file, null for one that
 * can't be read, and whether a file is there. Following an `extends` takes nothing else.
 */
interface Asked {
  texts: [file: string, text: string | null][];
  exists: [file: string, isThere: boolean][];
}

/** What the output cache keeps of a tsconfig. */
type KeptOptions = Pick<TsconfigContents, 'options' | 'asked'>;

/** Reads a tsconfig as ngc does. It loads TypeScript and Angular's compiler. */
export async function readTsconfig(file: string): Promise<TsconfigContents> {
  const {NodeJSFileSystem, readConfiguration} = await import('@angular/compiler-cli');
  const texts = new Map<string, string | null>();
  const exists = new Map<string, boolean>();
  class RecordingFileSystem extends NodeJSFileSystem {
    override readFile(path: AbsoluteFsPath): string {
      texts.set(path, null);
      const text = super.readFile(path);
      texts.set(path, text);
      return text;
    }
    override exists(path: AbsoluteFsPath): boolean {
      const isThere = super.exists(path);
      exists.set(path, isThere);
      return isThere;
    }
  }
  const {options, rootNames} = readConfiguration(file, undefined, new RecordingFileSystem());
  return {options: options as Record<string, unknown>, rootNames, selection: readSelection(file), configFiles: [...texts.keys()], asked: {texts: [...texts], exists: [...exists]}};
}

/**
 * The app's tsconfig, read when it's first asked for and again once that's out of date.
 *
 * A dev server reads it in a process that exits. TypeScript and Angular's compiler take 130 MB,
 * which a server that stays up all day would otherwise hold for one answer. It takes 40 ms longer,
 * and none of the server's own time.
 *
 * The page would wait for that process too, so with a cache the next server takes the options from
 * there, as long as the disk still answers everything they came from the same way. The included files
 * aren't kept: only the type check needs those, and it runs once the page is there.
 */
export class Tsconfig {
  private latest: {contents: Promise<TsconfigContents>; stamp: string | null} | null = null;

  constructor(
    readonly file: string,
    private readonly apart = false,
    private readonly cache: OutputCache | null = null,
  ) {}

  /** `options` alone, which take no process when the last server kept them. */
  async options(): Promise<TsconfigContents['options']> {
    if (!this.latest) {
      const kept = await this.cache?.get<KeptOptions>(this.key());
      if (kept && !this.latest && isAnsweredTheSame(kept.asked)) {
        return kept.options;
      }
    }
    return (await this.read()).options;
  }

  private key(): string {
    return this.cache!.key(['tsconfig', this.file, packageVersion('typescript')]);
  }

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
      ({configFiles, options, asked}) => {
        // A save while it was read has to be read too.
        const stamp = stampOf(configFiles);
        next.stamp = isAnsweredTheSame(asked) ? stamp : 'outdated';
        this.cache?.putLater(this.key(), {options, asked} satisfies KeptOptions);
      },
      () => this.latest === next && (this.latest = null),
    );
    return contents;
  }

  /** Call when a file is added or deleted, so the next read expands the tsconfig's globs again. */
  filesChanged(): void {
    this.latest = null;
  }
}

function isAnsweredTheSame({texts, exists}: Asked): boolean {
  return exists.every(([file, isThere]) => fs.existsSync(file) === isThere) && texts.every(([file, text]) => textOf(file) === text);
}

function textOf(file: string): string | null {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

/** When each file was last written, and how long it is: two writes can have the same time. */
function stampOf(files: string[]): string {
  return files
    .map((file) => {
      const {mtimeMs, ctimeMs, size} = fs.statSync(file, {throwIfNoEntry: false}) ?? {mtimeMs: 0, ctimeMs: 0, size: 0};
      return [mtimeMs, ctimeMs, size].join(' ');
    })
    .join();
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
