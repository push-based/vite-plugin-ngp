import {createHash} from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {diskNext} from './disk-clock.js';
import {NO_HASH, nthHash, type FileReader, type SeenFiles} from './program-files.js';
import type {TsconfigContents} from './tsconfig.js';
import {vitePath} from './windows-paths.js';
import {diagnosticsOf, fileKey, type Checked, type CheckedDiagnostic, type TypeChecker, type TypeCheckResult} from './type-check.js';

/** More edited files than this, such as after a checkout, are checked with the whole app. */
export const MOST_EDITED = 32;

/** A module, its types or a file that the checker found nowhere. */
const NOT_FOUND = new Set(['TS2307', 'TS2688', 'TS2732', 'TS2792', 'TS2882', 'TS6053', 'TS7016']);

/** Whether an error can go without a change to any file that was there. */
export function isSomethingMissing(found: CheckedDiagnostic[][]): boolean {
  return found.flat().some(({code}) => NOT_FOUND.has(code));
}

export interface EditChecksOptions {
  checker: TypeChecker;
  /** The type-check block of each component file of the app, as it is now. */
  blocks: () => Promise<Map<string, string>>;
  tsconfig: () => Promise<TsconfigContents>;
  /** The native engine's. Without it, every check is of the whole app. */
  reader: FileReader | null;
}

/** The last check of the whole app. */
interface Whole {
  found: Checked['found'];
  info: CheckedFiles;
  tsconfig: TsconfigContents;
  /** Whether something wasn't there that can have come since. */
  isMissing: boolean;
}

/**
 * The type check in the dev server. The checker reads and binds every file of the app to check one,
 * which takes most of its time and all of its memory on a large app. So after an edit it's first given
 * the edited files alone, with the files they import and those that declare something global.
 *
 * What it says of an edited file is then right, but an edit can also break a file that imports that
 * one. TypeScript tells by the declarations it would emit for the file, and leaves their hash in its
 * build info, but only from the second time on that it checks another text of the file. So the engine
 * says it too, by what's written in the file (outline.rs). While one of the two is what it was when
 * the whole app was checked, what the checker said of every other file still holds. Otherwise the
 * whole app is checked again.
 */
export class EditChecks {
  private whole: Whole | null = null;
  /** The .ts files edited since the last check of the whole app began, by `fileKey`, with the time. */
  private readonly edited = new Map<string, {file: string; at: number}>();
  /** What the last `checkEdits` found, and where it looked. */
  private latest: {files: Set<string>; found: Checked['found']} = {files: new Set(), found: new Map()};
  /** The last one that the engine has looked through. */
  private searched: CheckedFiles | null = null;
  /** What an earlier dev server or a build left is looked at once. */
  private isRestored = false;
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
    const {checker, reader} = this.options;
    const buildInfo = checker.buildInfo('tsconfig');
    this.searched ??= reader && (readKept(buildInfo, reader)?.info ?? null);
    const tsconfig = await this.options.tsconfig();
    const blocks = await this.options.blocks();
    await checker.write(blocks);
    const since = await diskNext(path.dirname(buildInfo));
    const checked = await checker.checkAll(blocks);
    const info = checked.isComplete ? CheckedFiles.read(buildInfo) : null;
    let whole: Whole | null = null;
    if (reader && info) {
      const [identity] = await Promise.all([checker.identity(checker.blockPaths(blocks)), info.search(reader, this.searched, since)]);
      this.searched = info;
      await writeKept(buildInfo, {identity, found: checked.found, info});
      whole = {found: checked.found, info, tsconfig, isMissing: isSomethingMissing([...checked.found.values()])};
    }
    this.whole = at > this.outdated ? whole : null;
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
    const {checker, reader} = this.options;
    if (!this.isRestored) {
      this.isRestored = true;
      await this.restore();
    }
    const {whole} = this;
    if (!reader || !whole || whole.tsconfig !== (await this.options.tsconfig())) {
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
    if (sources.length === 0 && (await whole.info.changedSinceSeen()).length === 0) {
      return {result: {diagnostics: this.merge(whole.found), durationMs: performance.now() - started}, isWhole: true};
    }
    const own = sources.filter((file) => blocks.has(file)).map((file) => checker.blockPath(file));
    const files = [...sources, ...own];
    if (!whole.info.areFew(files)) {
      return null;
    }
    const [checked, changedSince, {shapes}] = await Promise.all([checker.checkEdited([...files, ...whole.info.forOthers]), whole.info.changedSinceSeen(), reader.readFiles(sources, null)]);
    // Another check of the whole app can have ended meanwhile.
    const now = this.whole;
    if (!checked.isComplete || !now) {
      return null;
    }
    this.latest = {files: new Set(files.map(fileKey)), found: checked.found};
    const info = CheckedFiles.read(checker.buildInfo('edited'));
    // No edit was reported for the others: a package that was installed again, or the output of a library.
    const isUnseen = changedSince.some((file) => !this.edited.has(fileKey(file)));
    const isSame = info !== null && now.info.forOthers.join() === whole.info.forOthers.join() && now.info.agreesWith(info, new Map(sources.map((file, i) => [file, nthHash(shapes, i)])), own);
    return {
      result: {diagnostics: this.merge(now.found), durationMs: performance.now() - started},
      isWhole: isSame && !isUnseen && !now.isMissing,
    };
  }

  /**
   * Starts with what the last dev server or build found, if that still holds but for some files. They
   * count as edited. Otherwise a restarted server checks an app that it has checked before.
   */
  private async restore(): Promise<void> {
    const {checker, reader} = this.options;
    const buildInfo = checker.buildInfo('tsconfig');
    const at = this.clock;
    const kept = reader && readKept(buildInfo, reader);
    this.searched = kept?.info ?? null;
    if (!kept || isSomethingMissing([...kept.found.values()])) {
      return;
    }
    const tsconfig = await this.options.tsconfig();
    const blocks = await this.options.blocks();
    if (kept.identity === null || kept.identity !== (await checker.identity(checker.blockPaths(blocks)))) {
      return;
    }
    await checker.write(blocks);
    const {info, found} = kept;
    const changed = await info.changedOnDisk(reader);
    const ofBlock = new Map([...blocks.keys()].map((file) => [fileKey(checker.blockPath(file)), file]));
    const edited = changed.map((file) => ofBlock.get(fileKey(file)) ?? file);
    if (edited.length > 2 * MOST_EDITED || !edited.every((file) => info.isSource(file)) || at < this.outdated || this.whole) {
      return;
    }
    edited.forEach((file) => this.edit(file));
    this.whole = {found, info, tsconfig, isMissing: false};
  }

  /** What `checkEdits` found in the files that are edited since the whole app was checked, and `found` in every other one. */
  private merge(found: Checked['found']): CheckedDiagnostic[] {
    const {checker} = this.options;
    const edited = new Set([...this.edited.values()].flatMap(({file}) => [file, checker.blockPath(file)]).map(fileKey).filter((key) => this.latest.files.has(key)));
    const of = (from: Checked['found'], isEdited: boolean) => [...from].filter(([key]) => edited.has(key) === isEdited).map(([, each]) => each);
    return diagnosticsOf([...of(found, false), ...of(this.latest.found, true)]);
  }
}

/** What a check of the whole app leaves for the next dev server or build, next to its build info. */
export interface KeptCheck {
  /** `TypeChecker.identity`: what the check follows from, besides what's in the files. */
  identity: string | null;
  found: Checked['found'];
  info: CheckedFiles;
}

/** Null when there's none, or when the build info is no longer the one it was written for. */
export function readKept(buildInfo: string, reader: FileReader): KeptCheck | null {
  try {
    const {of, found, identity, ...read} = JSON.parse(fs.readFileSync(`${buildInfo}.kept`, 'utf8')) as ReturnType<typeof keptOf>;
    const info = CheckedFiles.read(buildInfo);
    return info?.id === of ? {identity, found: new Map(found), info: info.restore(read, reader)} : null;
  } catch {
    return null;
  }
}

/** Without it, the next one checks the whole app, and looks through its files again. */
export async function writeKept(buildInfo: string, kept: KeptCheck): Promise<void> {
  await fs.promises.writeFile(`${buildInfo}.kept`, JSON.stringify(keptOf(kept))).catch(() => {});
}

function keptOf({identity, found, info}: KeptCheck) {
  return {of: info.id, identity, found: [...found], ...info.read()};
}

/** How the disk spells a file's name, where it ignores case and a build info doesn't keep it: the checker reports two spellings of one. */
export function realCase(file: string): string {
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
  /** Those it read, and those it looked for and didn't find. */
  packageJsons?: string[];
  missingPackageJsons?: string[];
  /** The files that the tsconfig names, alone or from one to another. */
  root?: (number | [first: number, last: number])[];
}

/** Of a hash in `CheckedFiles.hashes` and `shapes`, in bytes. */
const HASH = 16;

/** What the checker knows of the files it checked. In typed arrays: an app has tens of thousands of files. */
export class CheckedFiles {
  /** By the file's name here, which is relative. A file's place is where its name is in this. */
  private readonly places: Map<string, number>;
  /** The hash of each one's text. */
  private readonly versions: string[];
  /** The hash of its declarations, where that isn't the one of its text. Null when the checker can't tell. */
  private readonly signatures = new Map<number, string | null>();
  private readonly global: string[];
  /**
   * What else the answer follows from, by its path: each package.json that the checker read or looked
   * for, and files that aren't there and that an import can lead to once they are.
   */
  private readonly others: string[];
  /** Which list has each one's imports, where each list starts, and the places in all of them. */
  private readonly listOf: Uint32Array;
  private readonly starts: Uint32Array;
  private readonly listed: Uint32Array;
  private readonly roots: number[];
  /** What the engine found of each file, by its place, and after them of each of `others`: see `ReadFiles`. */
  private hashes: Buffer;
  private shapes: Buffer;
  /** The files of `onDisk` but for the blocks, as they were then. */
  private seen: SeenFiles | null = null;
  private declaring: string[] = [];
  /** Files that others can depend on without importing them. Known after `search`. */
  forOthers: string[] = [];

  private constructor(
    {fileNames, fileInfos, fileIdsList = [], referencedMap = [], packageJsons = [], missingPackageJsons = [], root = []}: BuildInfo,
    private readonly folder: string,
    /** A hash of the build info. */
    readonly id: string,
  ) {
    const names = fileNames.slice(0, fileInfos.length);
    this.places = new Map(names.map((name, i) => [name, i]));
    const missing = [...missingPackageJsons, ...fileNames.slice(names.length), ...names.filter((name) => isPath(name) && !isInstalled(name)).flatMap(comeBefore)];
    this.others = [...packageJsons, ...new Set(missing.filter((name) => !this.places.has(name)))].map((name) => this.pathOf(name));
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
    this.roots = root.flatMap((id) => (typeof id === 'number' ? [id - 1] : Array.from({length: id[1] - id[0] + 1}, (_, i) => id[0] - 1 + i)));
    this.hashes = Buffer.alloc((names.length + this.others.length) * HASH);
    this.shapes = Buffer.alloc(this.hashes.length);
  }

  /** Null when it isn't there, or isn't what TypeScript writes today. */
  static read(file: string): CheckedFiles | null {
    try {
      const text = fs.readFileSync(file);
      return new CheckedFiles(JSON.parse(text.toString()) as BuildInfo, path.dirname(file), createHash('sha256').update(text).digest('hex'));
    } catch {
      return null;
    }
  }

  /** What `search` found, as JSON. */
  read(): {declaring: string[]; hashes: string; shapes: string; stamps: string} {
    return {declaring: this.declaring, hashes: this.hashes.toString('base64'), shapes: this.shapes.toString('base64'), stamps: this.seen!.stamps.toString('base64')};
  }

  restore({declaring, hashes, shapes, stamps}: ReturnType<CheckedFiles['read']>, reader: FileReader): this {
    this.seen = new reader.SeenFiles(this.notOwn(), Buffer.from(stamps, 'base64'));
    this.hashes = Buffer.from(hashes, 'base64');
    this.shapes = Buffer.from(shapes, 'base64');
    return this.declare(declaring);
  }

  /** Has the engine look through the files whose text `before` didn't have. */
  async search(reader: FileReader, before: CheckedFiles | null, since: number): Promise<void> {
    const changed = this.changedSince(before);
    const isNew = new Set(changed);
    const sources = this.places.size;
    const [{hashes, shapes, forOthers}, seen] = await Promise.all([reader.readFiles([...changed, ...this.others], since), reader.seeFiles(this.notOwn(), since)]);
    this.seen = seen;
    for (const [name, place] of before?.places ?? []) {
      const now = this.places.get(name);
      if (now !== undefined) {
        before!.hashes.copy(this.hashes, now * HASH, place * HASH, (place + 1) * HASH);
        before!.shapes.copy(this.shapes, now * HASH, place * HASH, (place + 1) * HASH);
      }
    }
    const places = [...changed.map((file) => this.places.get(this.nameOf(file))!), ...this.others.map((_, i) => sources + i)];
    for (const [i, place] of places.entries()) {
      hashes.copy(this.hashes, place * HASH, i * HASH, (i + 1) * HASH);
      shapes.copy(this.shapes, place * HASH, i * HASH, (i + 1) * HASH);
    }
    const isOld = (file: string) => this.has(file) && !isNew.has(file);
    this.declare([...(before?.declaring ?? []).filter(isOld), ...forOthers.filter((file) => isNew.has(file))]);
  }

  private declare(declaring: string[]): this {
    this.declaring = declaring;
    this.forOthers = [...new Set([...this.globals(), ...declaring].map(realCase))].sort();
    return this;
  }

  /**
   * The files that don't have the text on the disk that they had for `search`, and those of `others`
   * that aren't the same. One with another stamp can have the same text, in another checkout.
   */
  async changedOnDisk(reader: FileReader): Promise<string[]> {
    const since = await diskNext(this.folder);
    const touched = await this.seen!.changed();
    if (touched.length > 0) {
      this.seen = await reader.seeFiles(this.notOwn(), since);
    }
    const files = [...touched, ...this.onDisk().filter((file) => this.isOwn(file))];
    const now = (await reader.hashFiles(files, null))!;
    const others = new Map(this.others.map((file, i) => [file, this.places.size + i]));
    return files.filter((file, i) => {
      const hash = nthHash(now, i);
      const place = others.get(file) ?? this.places.get(this.nameOf(file))!;
      return hash !== nthHash(this.hashes, place) || (hash === NO_HASH && place < this.places.size);
    });
  }

  /** Those that aren't as they were for `search`, or for the last `changedOnDisk`. Not the blocks, which the dev server writes. */
  async changedSinceSeen(): Promise<string[]> {
    return this.seen!.changed();
  }

  private notOwn(): string[] {
    return this.onDisk().filter((file) => !this.isOwn(file));
  }

  private isOwn(file: string): boolean {
    return file.startsWith(`${vitePath(this.folder)}/`);
  }

  /** Whether the checker can check it alone: it was there, and isn't JSON. */
  isSource(file: string): boolean {
    return /\.[cm]?ts$/.test(file) && this.has(file);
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

  /** The files, and `others`. */
  onDisk(): string[] {
    return [...[...this.places.keys()].filter(isPath).map((name) => this.pathOf(name)), ...this.others];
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
   * those the same, every file that was there still is, and the others are as they were. `edited` has
   * the shape of each now. `own` are files that no other imports.
   */
  agreesWith(later: CheckedFiles, edited: Map<string, string>, own: string[]): boolean {
    const shapes = new Map([...edited].map(([file, shape]) => [this.nameOf(file), shape]));
    const blocks = new Set(own.map((file) => this.nameOf(file)));
    const imports = new Map<number, number[]>();
    const isSame = ([name, now]: [string, number]) => {
      const then = this.places.get(name);
      if (then === undefined || blocks.has(name)) {
        return blocks.has(name);
      }
      const shape = shapes.get(name);
      if (shape === undefined) {
        return this.versions[then] === later.versions[now];
      }
      const signature = this.signatureOf(then);
      const isShape = shape !== NO_HASH && shape === nthHash(this.shapes, then);
      imports.set(then, later.importedNames(now).map((imported) => this.places.get(imported)!));
      return isShape || (signature !== null && signature === later.signatureOf(now));
    };
    return [...shapes.keys()].every((name) => later.places.has(name)) && [...later.places].every(isSame) && this.reachesAll(imports);
  }

  /** Whether the program still has each file that one of these imported, with what they import now. */
  private reachesAll(imports: Map<number, number[]>): boolean {
    const lost = new Set([...imports].flatMap(([place, now]) => [...this.importsOf(place)].filter((imported) => !now.includes(imported))));
    if (lost.size === 0) {
      return true;
    }
    const reached = new Set(this.roots);
    for (const place of reached) {
      for (const imported of imports.get(place) ?? this.importsOf(place)) {
        reached.add(imported);
      }
    }
    return [...lost].every((place) => reached.has(place));
  }

  private signatureOf(place: number): string | null {
    const signature = this.signatures.get(place);
    return signature === undefined ? this.versions[place]! : signature;
  }

  private importsOf(place: number): Uint32Array {
    const list = this.listOf[place]!;
    return this.listed.subarray(this.starts[list], this.starts[list + 1]);
  }

  private importedNames(place: number): string[] {
    const imports = new Set(this.importsOf(place));
    return [...this.places].filter(([, of]) => imports.has(of)).map(([name]) => name);
  }

  private pathOf(name: string): string {
    return vitePath(path.isAbsolute(name) ? name : `${this.folder}/${name}`);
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

function isInstalled(name: string): boolean {
  return name.includes('/node_modules/');
}

/** What an import that leads to this file would lead to instead, were it there: `a.ts` comes before `a.d.ts` and `a/index.ts`. */
function comeBefore(name: string): string[] {
  const [, folder] = /^(.*[^./][^/]*)\/index\.(?:d\.)?[cm]?tsx?$/.exec(name) ?? [];
  const [, before, extension] = /^(.*?)(\.d\.ts|\.tsx|\.jsx?)$/.exec(name) ?? [];
  const first = ['.ts', '.tsx', '.d.ts'];
  const of = (path: string | undefined, extensions: string[]) => (path === undefined ? [] : extensions.map((each) => path + each));
  return [...of(folder, first), ...of(before, extension === '.tsx' ? ['.ts'] : extension === '.d.ts' ? ['.ts', '.tsx'] : first)];
}
