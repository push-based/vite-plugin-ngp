import * as fs from 'node:fs';
import * as path from 'node:path';
import type {FileReader} from './program-files.js';
import {vitePath} from './windows-paths.js';
import {diagnosticsOf, fileKey, type Checked, type CheckedDiagnostic, type TypeChecker, type TypeCheckResult} from './type-check.js';

/** More edited files than this, such as after a checkout, aren't checked ahead of the app. */
const MOST_EDITED = 32;

export interface EditChecksOptions {
  checker: TypeChecker;
  /** The type-check block of each component file of the app, as it is now, and of each of `unloaded`. */
  blocks: (unloaded: string[]) => Promise<Map<string, string>>;
  /**
   * What TypeScript starts from and what Vite has loaded, and the files that are only known from an edit:
   * of a route that no page has been to, or of what isn't in the app, such as its specs.
   */
  files: () => Promise<{inApp: string[]; edited: string[]}>;
  /** The native engine's. Without it, only the whole app is checked. */
  reader: FileReader | null;
}

/**
 * The type check in the dev server. The checker reads and binds every file of the app to check one,
 * which takes most of its time on a large app. So after an edit it's first given the edited files
 * alone, with the files they import and those that declare something global, and what it says of them
 * is shown at once.
 *
 * That's a preview. An edit can also break a file that imports the edited one, and only a check of the
 * whole app tells. So one follows every time, and what it finds replaces all that was shown.
 */
export class EditChecks {
  /** The last check of the whole app. */
  private whole: {found: Checked['found']; info: CheckedFiles} | null = null;
  /** What the last check that got to the types read. */
  private program: CheckedFiles | null = null;
  /** The .ts files edited since the last check of the whole app began, by `fileKey`, with the time. */
  private readonly edited = new Map<string, {file: string; at: number}>();
  /** What the last `checkEdits` found, and where it looked. */
  private latest: {files: Set<string>; found: Checked['found']} = {files: new Set(), found: new Map()};
  /** Counts edits and checks, to tell which was first. */
  private clock = 0;

  constructor(private readonly options: EditChecksOptions) {}

  edit(file: string): void {
    console.log('PROBE edit', performance.now() | 0, file);
    if (/\.[cm]?ts$/.test(file)) {
      this.edited.set(fileKey(file), {file, at: ++this.clock});
    }
  }

  /** Checks the whole app. In a file that was edited meanwhile, what `checkEdits` found since still counts. */
  async checkAll(): Promise<TypeCheckResult> {
    const started = performance.now();
    const at = ++this.clock;
    const {checker, reader} = this.options;
    let unloaded = await this.unloaded();
    let checked = await checker.checkAll(await this.options.blocks(unloaded));
    if (this.readProgram(checked)) {
      // An edit before the first check, or one that the app gets a file by.
      const now = await this.unloaded();
      if (now.some((file) => !unloaded.includes(file))) {
        unloaded = now;
        checked = await checker.checkAll(await this.options.blocks(unloaded));
        this.readProgram(checked);
      }
    }
    console.log('PROBE all', performance.now() | 0, JSON.stringify({files: await this.options.files(), unloaded, complete: checked.isComplete, diags: [...checked.found].length, program: this.program && [...(this.program as any).places.keys()].filter((n: string) => n.includes('src/')), lazy: this.program?.placeOf((await this.options.files()).edited[0] ?? 'x')}));
    const info = reader && checked.isComplete ? this.program : null;
    await info?.search(reader!, this.whole?.info ?? null);
    this.whole = info && {found: checked.found, info};
    for (const [key, edit] of this.edited) {
      if (edit.at < at) {
        this.edited.delete(key);
      }
    }
    return {diagnostics: this.merge(checked.found), durationMs: performance.now() - started};
  }

  /** Checks the edited files. Null when that can't tell enough, or would take about as long as the whole app. */
  async checkEdits(): Promise<TypeCheckResult | null> {
    const started = performance.now();
    const {checker} = this.options;
    const {whole} = this;
    if (!whole) {
      return null;
    }
    const blocks = await this.options.blocks(await this.unloaded());
    const changed = await checker.writeEdited(blocks);
    if (!changed) {
      return null;
    }
    // An edited template counts as an edit to its component, and a check that runs hasn't seen it.
    changed.forEach((file) => this.edit(file));
    // The dev server also hears of files that aren't in the app's program, such as its specs.
    const sources = [...this.edited.values()].map(({file}) => file).filter((file) => whole.info.has(file));
    const files = [...sources, ...sources.filter((file) => blocks.has(file)).map((file) => checker.blockPath(file))];
    if (sources.length === 0 || sources.length > MOST_EDITED || !whole.info.areFew(files)) {
      return null;
    }
    const checked = await checker.checkEdited([...files, ...whole.info.forOthers]);
    // A check of the whole app can have ended meanwhile, and not have got to the types.
    if (!checked.isComplete || !this.whole) {
      return null;
    }
    this.latest = {files: new Set(files.map(fileKey)), found: checked.found};
    return {diagnostics: this.merge(this.whole.found), durationMs: performance.now() - started};
  }

  /** Whether there's one. Without it, the last one stays. */
  private readProgram({isComplete}: Checked): boolean {
    const program = isComplete ? CheckedFiles.read(this.options.checker.buildInfo('tsconfig')) : null;
    this.program = program ?? this.program;
    return program !== null;
  }

  /** The edited files that the app imports, though Vite hasn't loaded them. */
  private async unloaded(): Promise<string[]> {
    const {program} = this;
    const {inApp, edited} = await this.options.files();
    if (!program || edited.length === 0) {
      return [];
    }
    const reached = program.reachedFrom(inApp);
    return edited.filter((file) => reached.has(program.placeOf(file) ?? -1));
  }

  /** What `checkEdits` found in the files that are edited since the whole app was checked, and `found` in every other one. */
  private merge(found: Checked['found']): CheckedDiagnostic[] {
    const {checker} = this.options;
    const edited = new Set([...this.edited.values()].flatMap(({file}) => [file, checker.blockPath(file)]).map(fileKey).filter((key) => this.latest.files.has(key)));
    const of = (from: Checked['found'], isEdited: boolean) => [...from].filter(([key]) => edited.has(key) === isEdited).map(([, each]) => each);
    return diagnosticsOf([...of(found, false), ...of(this.latest.found, true)]);
  }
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
  /** A string is a version. */
  fileInfos: (string | {version: string; affectsGlobalScope?: boolean})[];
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
  private readonly global: string[];
  /** Which list has each one's imports, where each list starts, and the places in all of them. */
  private readonly listOf: Uint32Array;
  private readonly starts: Uint32Array;
  private readonly listed: Uint32Array;
  private declaring: string[] = [];
  /** Files that others can depend on without importing them. Known after `search`. */
  forOthers: string[] = [];

  private constructor(
    {fileNames, fileInfos, fileIdsList = [], referencedMap = []}: BuildInfo,
    private readonly folder: string,
  ) {
    const names = fileNames.slice(0, fileInfos.length);
    this.places = new Map(names.map((name, i) => [name, i]));
    this.versions = fileInfos.map((info) => (typeof info === 'string' ? info : info.version));
    this.global = names.filter((name, i) => isPath(name) && typeof fileInfos[i] === 'object' && fileInfos[i].affectsGlobalScope);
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
      return new CheckedFiles(JSON.parse(fs.readFileSync(file, 'utf8')) as BuildInfo, path.dirname(file));
    } catch {
      return null;
    }
  }

  /** Has the engine look through the files whose text `before` didn't have. */
  async search(reader: FileReader, before: CheckedFiles | null): Promise<void> {
    const changed = this.changedSince(before);
    const isNew = new Set(changed);
    const isOld = (file: string) => this.has(file) && !isNew.has(file);
    this.declaring = [...(before?.declaring ?? []).filter(isOld), ...(await reader.declaringForOthers(changed))];
    this.forOthers = [...new Set([...this.global.map((name) => this.pathOf(name)), ...this.declaring].map(realCase))].sort();
  }

  has(file: string): boolean {
    return this.placeOf(file) !== undefined;
  }

  placeOf(file: string): number | undefined {
    return this.places.get(this.nameOf(file));
  }

  /** The places of `files` and of all they lead to. */
  reachedFrom(files: string[]): Set<number> {
    const reached = new Set(files.map((file) => this.placeOf(file)).filter((place) => place !== undefined));
    // A set goes on with what's added to it meanwhile.
    for (const place of reached) {
      this.importsOf(place).forEach((imported) => reached.add(imported));
    }
    return reached;
  }

  /** The files with another text than `before`, or that weren't there. TypeScript's own aren't among them. */
  changedSince(before: CheckedFiles | null): string[] {
    const isChanged = ([name, place]: [string, number]) => {
      const then = before?.places.get(name);
      return isPath(name) && (then === undefined || before!.versions[then] !== this.versions[place]);
    };
    return [...this.places].filter(isChanged).map(([name]) => this.pathOf(name));
  }

  /** Whether `files` and all they lead to are less than half of the app's sources. Otherwise a check of them saves little. */
  areFew(files: string[]): boolean {
    const names = [...this.places.keys()];
    const isSource = (place: number) => place < names.length && !/\.d\.[cm]?ts$/.test(names[place]!);
    const sources = [...this.reachedFrom(files)].filter(isSource).length;
    return sources < names.filter((_, place) => isSource(place)).length / 2;
  }

  private importsOf(place: number): Uint32Array {
    const list = this.listOf[place]!;
    return this.listed.subarray(this.starts[list], this.starts[list + 1]);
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
