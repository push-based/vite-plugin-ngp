import * as fs from 'node:fs';
import * as path from 'node:path';
import type {TsconfigContents} from './tsconfig.js';
import {vitePath} from './windows-paths.js';
import {diagnosticsOf, fileKey, type Checked, type CheckedDiagnostic, type TypeChecker, type TypeCheckResult} from './type-check.js';

/** More edited files than this, such as after a checkout, are checked with the whole app. */
const MOST_EDITED = 32;

export interface EditChecksOptions {
  checker: TypeChecker;
  /** The type-check block of each component file of the app, as it is now. */
  blocks: () => Promise<Map<string, string>>;
  tsconfig: () => Promise<TsconfigContents>;
  /**
   * Those of the files that say something about a module that isn't theirs, as the native engine finds
   * them. Without it, every check is of the whole app.
   */
  declaresForOthers: ((files: string[]) => Promise<string[]>) | null;
}

/** The last check of the whole app. */
interface Whole {
  found: Checked['found'];
  info: CheckedFiles;
  tsconfig: TsconfigContents;
  /** Files that others can depend on without importing them. */
  forOthers: string[];
}

/** The files that `declaresForOthers` found, and those it looked through. */
interface Searched {
  info: CheckedFiles;
  declaring: string[];
}

/**
 * The type check in the dev server. The checker reads and binds every file of the app to check one,
 * which takes most of its time and all of its memory on a large app. So after an edit it's first given
 * the edited files alone, with the files they import and those that declare something global.
 *
 * What it says of an edited file is then right, but an edit can also break a file that imports that
 * one. TypeScript tells by the declarations it would emit for the file, whose hash the checker leaves
 * in its build info. While those are what they were when the whole app was checked, what it said of
 * every other file still holds. Otherwise the whole app is checked again.
 */
export class EditChecks {
  private whole: Whole | null = null;
  /** The .ts files edited since the last check of the whole app began, by `fileKey`, with the time. */
  private readonly edited = new Map<string, {file: string; at: number}>();
  /** What the last `checkEdits` found, and where it looked. */
  private latest: {files: Set<string>; found: Checked['found']} = {files: new Set(), found: new Map()};
  private searched: Searched | null = null;
  /** Counts edits and checks, to tell which was first. */
  private clock = 0;
  /** Before the last file was added or deleted. */
  private outdated = 0;

  constructor(private readonly options: EditChecksOptions) {}

  edit(file: string): void {
    if (/\.[cm]?ts$/.test(file)) {
      this.edited.set(fileKey(file), {file, at: ++this.clock});
    }
  }

  /** Call when a file is added or deleted: an import can now lead elsewhere. */
  filesChanged(): void {
    this.whole = null;
    this.outdated = ++this.clock;
  }

  /** Checks the whole app. `isCurrent` is false when something was edited meanwhile. */
  async checkAll(): Promise<{result: TypeCheckResult; isCurrent: boolean}> {
    const started = performance.now();
    const at = ++this.clock;
    const {checker, declaresForOthers} = this.options;
    this.searched ??= readSearched(checker.buildInfo('tsconfig'));
    const tsconfig = await this.options.tsconfig();
    const checked = await checker.checkAll(await this.options.blocks());
    const info = declaresForOthers && checked.isComplete ? CheckedFiles.read(checker.buildInfo('tsconfig')) : null;
    const forOthers = info ? await this.forOthers(info, declaresForOthers!) : [];
    this.whole = info && at > this.outdated ? {found: checked.found, info, tsconfig, forOthers} : null;
    for (const [key, edit] of this.edited) {
      if (edit.at < at) {
        this.edited.delete(key);
      }
    }
    return {
      result: {diagnostics: this.merge(checked.found), durationMs: performance.now() - started},
      isCurrent: this.edited.size === 0 && at > this.outdated,
    };
  }

  /**
   * Checks the edited files. Null when that can't tell enough. Without `isWhole` the edits can have
   * changed what's wrong in other files, and `checkAll` has to say.
   */
  async checkEdits(): Promise<{result: TypeCheckResult; isWhole: boolean} | null> {
    const started = performance.now();
    const {whole} = this;
    const {checker} = this.options;
    if (!whole || whole.tsconfig !== (await this.options.tsconfig())) {
      return null;
    }
    const blocks = await this.options.blocks();
    const changed = await checker.writeEdited(blocks);
    if (!changed) {
      return null;
    }
    // With the time it was edited at, if it's known to be.
    for (const file of changed) {
      if (!this.edited.has(fileKey(file))) {
        this.edit(file);
      }
    }
    const sources = [...this.edited.values()].map(({file}) => file);
    if (sources.length > MOST_EDITED) {
      return null;
    }
    const own = sources.filter((file) => blocks.has(file)).map((file) => checker.blockPath(file));
    const files = [...sources, ...own];
    if (!whole.info.areFew(files)) {
      return null;
    }
    const checked = await checker.checkEdited([...files, ...whole.forOthers]);
    // Another check of the whole app can have ended meanwhile.
    const now = this.whole;
    if (!checked.isComplete || !now) {
      return null;
    }
    this.latest = {files: new Set(files.map(fileKey)), found: checked.found};
    const info = CheckedFiles.read(checker.buildInfo('edited'));
    return {
      result: {diagnostics: this.merge(now.found), durationMs: performance.now() - started},
      isWhole: info !== null && now.forOthers.join() === whole.forOthers.join() && now.info.agreesWith(info, sources, own),
    };
  }

  /** What `checkEdits` found in the files that are edited since the whole app was checked, and `found` in every other one. */
  private merge(found: Checked['found']): CheckedDiagnostic[] {
    const {checker} = this.options;
    const edited = new Set([...this.edited.values()].flatMap(({file}) => [file, checker.blockPath(file)]).map(fileKey).filter((key) => this.latest.files.has(key)));
    const of = (from: Checked['found'], isEdited: boolean) => [...from].filter(([key]) => edited.has(key) === isEdited).map(([, each]) => each);
    return diagnosticsOf([...of(found, false), ...of(this.latest.found, true)]);
  }

  /** Files that others can depend on without importing them. Only those with another text than last time are read. */
  private async forOthers(info: CheckedFiles, find: NonNullable<EditChecksOptions['declaresForOthers']>): Promise<string[]> {
    const changed = info.changedSince(this.searched?.info ?? null);
    const isOld = (file: string) => info.has(file) && !changed.includes(file);
    this.searched = {info, declaring: [...(this.searched?.declaring ?? []).filter(isOld), ...(changed.length > 0 ? await find(changed) : [])]};
    writeSearched(this.options.checker.buildInfo('tsconfig'), this.searched.declaring);
    return [...new Set([...info.globals(), ...this.searched.declaring].map(realCase))].sort();
  }
}

/**
 * What the last dev server found, if the build info is still the one it was found with. To look through
 * 25,000 files takes the processor a second.
 */
function readSearched(buildInfo: string): Searched | null {
  try {
    const kept = JSON.parse(fs.readFileSync(`${buildInfo}.searched`, 'utf8')) as {of: string; declaring: string[]};
    const info = kept.of === identityOf(buildInfo) ? CheckedFiles.read(buildInfo) : null;
    return info && {info, declaring: kept.declaring};
  } catch {
    return null;
  }
}

function writeSearched(buildInfo: string, declaring: string[]): void {
  try {
    fs.writeFileSync(`${buildInfo}.searched`, JSON.stringify({of: identityOf(buildInfo), declaring}));
  } catch {
    // The next dev server looks through the files again.
  }
}

function identityOf(buildInfo: string): string {
  const {ino, size, mtimeMs} = fs.statSync(buildInfo);
  return [buildInfo, ino, size, mtimeMs].join();
}

/** How the disk spells a file's name, where it ignores case and a build info doesn't keep it: the checker reports two spellings of one. */
function realCase(file: string): string {
  if (process.platform === 'linux') {
    return file;
  }
  const real = fs.realpathSync.native(file);
  return fileKey(real) === fileKey(file) ? real : file;
}

/** TypeScript's `.tsbuildinfo`, in which a file is a number, counted from 1. */
interface BuildInfo {
  /** The files it checked, and after them those that one of them refers to and that aren't there. */
  fileNames: string[];
  /** A string is a version, which is then the signature too. */
  fileInfos: (string | {version: string; signature?: string | false; affectsGlobalScope?: boolean})[];
  fileIdsList?: number[][];
  /** The list of the files that each one imports. */
  referencedMap?: [file: number, list: number][];
}

/** What the checker knows of the files it checked. In typed arrays: an app has tens of thousands of files. */
export class CheckedFiles {
  /** By the file's name here, which is relative. A file's place is where its name is in this. */
  private readonly places: Map<string, number>;
  /** The hash of each one's text. */
  private readonly versions: string[];
  /** The hash of its declarations, where that isn't the one of its text. Null when the checker can't tell. */
  private readonly signatures = new Map<number, string | null>();
  private readonly global: string[];
  /** Which list has each one's imports, where each list starts, and the places in all of them. */
  private readonly listOf: Uint32Array;
  private readonly starts: Uint32Array;
  private readonly listed: Uint32Array;

  private constructor(
    {fileNames, fileInfos, fileIdsList = [], referencedMap = []}: BuildInfo,
    private readonly folder: string,
  ) {
    const names = fileNames.slice(0, fileInfos.length);
    this.places = new Map(names.map((name, i) => [name, i]));
    this.versions = fileInfos.map((info) => (typeof info === 'string' ? info : info.version));
    this.global = names.filter((name, i) => isPath(name) && typeof fileInfos[i] === 'object' && fileInfos[i].affectsGlobalScope);
    for (const [i, info] of fileInfos.entries()) {
      if (typeof info === 'object' && info.signature !== undefined) {
        this.signatures.set(i, info.signature || null);
      }
    }
    // The first list is empty, for a file that has none.
    const lists = [[], ...fileIdsList];
    this.starts = new Uint32Array(lists.length + 1);
    lists.forEach((list, i) => (this.starts[i + 1] = this.starts[i]! + list.length));
    this.listed = new Uint32Array(this.starts[lists.length]!);
    lists.forEach((list, i) => list.forEach((id, j) => (this.listed[this.starts[i]! + j] = id - 1)));
    this.listOf = new Uint32Array(fileNames.length);
    referencedMap.forEach(([id, list]) => (this.listOf[id - 1] = list));
  }

  /** Null when it isn't there, or isn't what TypeScript writes today. */
  static read(file: string): CheckedFiles | null {
    try {
      const info = JSON.parse(fs.readFileSync(file, 'utf8')) as BuildInfo;
      return new CheckedFiles(info, path.dirname(file));
    } catch {
      return null;
    }
  }

  has(file: string): boolean {
    return this.places.has(this.nameOf(file));
  }

  /** The files with another text than `before`, or that weren't there. TypeScript's own aren't among them. */
  changedSince(before: CheckedFiles | null): string[] {
    const isChanged = ([name, place]: [string, number]) => {
      const then = before?.places.get(name);
      return isPath(name) && (then === undefined || before!.versions[then] !== this.versions[place]);
    };
    return [...this.places].filter(isChanged).map(([name]) => this.pathOf(name));
  }

  /** Those that declare something global, without TypeScript's own. */
  globals(): string[] {
    return this.global.map((name) => this.pathOf(name));
  }

  /** Whether `files` and all they lead to are less than half of the app's sources. Otherwise a check of them saves little. */
  areFew(files: string[]): boolean {
    const names = [...this.places.keys()];
    const isSource = (place: number) => place < names.length && !/\.d\.[cm]?ts$/.test(names[place]!);
    const reached = new Set(files.map((file) => this.places.get(this.nameOf(file))).filter((place) => place !== undefined));
    let sources = 0;
    // A set goes on with what's added to it meanwhile.
    for (const place of reached) {
      sources += isSource(place) ? 1 : 0;
      this.importsOf(place).forEach((imported) => reached.add(imported));
    }
    return sources < names.filter((_, place) => isSource(place)).length / 2;
  }

  /**
   * Whether what was wrong in other files still is, and nothing else: `edited`, checked later, show
   * those the same and import the same, and every other file there is as it was. `own` are files that
   * no other imports.
   */
  agreesWith(later: CheckedFiles, edited: string[], own: string[]): boolean {
    const sources = new Set(edited.map((file) => this.nameOf(file)));
    const blocks = new Set(own.map((file) => this.nameOf(file)));
    const isSame = ([name, now]: [string, number]) => {
      const then = this.places.get(name);
      if (then === undefined || blocks.has(name)) {
        return blocks.has(name);
      }
      if (!sources.has(name)) {
        return this.versions[then] === later.versions[now];
      }
      const signature = this.signatureOf(then);
      return signature !== null && signature === later.signatureOf(now) && this.importedNames(then) === later.importedNames(now);
    };
    return [...sources].every((name) => later.places.has(name)) && [...later.places].every(isSame);
  }

  private signatureOf(place: number): string | null {
    const signature = this.signatures.get(place);
    return signature === undefined ? this.versions[place]! : signature;
  }

  private importsOf(place: number): Uint32Array {
    const list = this.listOf[place]!;
    return this.listed.subarray(this.starts[list], this.starts[list + 1]);
  }

  private importedNames(place: number): string {
    const imports = new Set(this.importsOf(place));
    return [...this.places].filter(([, of]) => imports.has(of)).map(([name]) => name).sort().join();
  }

  private pathOf(name: string): string {
    return vitePath(path.resolve(this.folder, name));
  }

  /** A path as TypeScript has it here: relative, where it can be. */
  private nameOf(file: string): string {
    const name = path.relative(this.folder, file).replaceAll(path.sep, '/');
    const spelled = process.platform === 'linux' ? name : name.toLowerCase();
    return spelled.startsWith('.') || path.isAbsolute(name) ? spelled : `./${spelled}`;
  }
}

/** The files of TypeScript's own library have no folder in a build info. */
function isPath(name: string): boolean {
  return name.includes('/');
}
