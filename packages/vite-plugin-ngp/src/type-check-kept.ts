import {createHash} from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import {diskNow} from './disk-clock.js';
import {nthHash, type FileReader} from './program-files.js';
import {CheckedFiles, isSomethingMissing, MOST_EDITED, realCase} from './type-check-edits.js';
import {diagnosticsOf, fileKey, type Checked, type CheckedDiagnostic, type TypeChecker, type TypeCheckResult} from './type-check.js';
import {vitePath} from './windows-paths.js';

/** What a check of the whole app leaves. */
interface Kept {
  /** Everything but the files that its answer follows from. */
  identity: string;
  /** A hash of its build info. */
  buildInfo: string;
  /** Of each file that `CheckedFiles.onDisk` has, one after the other: see `ReadFiles`. */
  hashes: string;
  shapes: string;
  forOthers: string[];
  found: [file: string, errors: CheckedDiagnostic[]][];
}

/**
 * The type check of `vite build`. It goes on from what the last one found, by the rule of
 * `EditChecks`: only the files that changed since are checked, and the whole app when one of them can
 * have changed what's wrong elsewhere.
 *
 * It goes by what's in the files, not by when they changed: a CI job can have the cache of another.
 */
export class KeptCheck {
  private isAborted = false;
  /** Resolves when the next build has what it needs. Never rejects. */
  saved: Promise<void> = Promise.resolve();

  constructor(
    private readonly checker: TypeChecker,
    private readonly reader: FileReader,
  ) {}

  /** `blocks` are the type-check blocks of the app, as they are on the disk. */
  async check(blocks: string[]): Promise<TypeCheckResult> {
    const started = performance.now();
    const diagnostics = await this.find(blocks);
    return {diagnostics, durationMs: performance.now() - started};
  }

  abort(): void {
    this.isAborted = true;
    this.checker.abort();
  }

  private async find(blocks: string[]): Promise<CheckedDiagnostic[]> {
    // A checker that isn't installed has no version. To run it says so.
    const identity = await this.checker.identity(blocks).then((text) => createHash('sha256').update(text).digest('hex'), () => null);
    const found = identity && (await this.goOn(identity).catch(() => null));
    if (found || this.isAborted) {
      return found || [];
    }
    const since = diskNow(path.dirname(this.buildInfo));
    const checked = await this.checker.checkAllWritten(blocks);
    if (identity && checked.isComplete && !this.isAborted) {
      this.saved = this.save(identity, checked.found, since).catch(() => {});
    }
    return diagnosticsOf([...checked.found.values()]);
  }

  /** What's wrong in the app, or null when it takes a check of all of it to tell. */
  private async goOn(identity: string): Promise<CheckedDiagnostic[] | null> {
    const kept = JSON.parse(await fs.readFile(this.kept, 'utf8')) as Kept;
    const info = kept.identity === identity && !isSomethingMissing(kept.found.map(([, errors]) => errors)) ? CheckedFiles.read(this.buildInfo) : null;
    if (!info) {
      return null;
    }
    const files = info.onDisk();
    const hashes = (await this.reader.hashFiles([this.buildInfo, ...files], null))!;
    if (nthHash(hashes, 0) !== kept.buildInfo) {
      return null;
    }
    const before = Buffer.from(kept.hashes, 'base64');
    const changed = files.filter((_, i) => nthHash(hashes, i + 1) !== nthHash(before, i));
    if (changed.length === 0) {
      return diagnosticsOf(kept.found.map(([, errors]) => errors));
    }
    if (!changed.every((file) => /\.[cm]?ts$/.test(file)) || changed.length > 2 * MOST_EDITED || !info.areFew(changed)) {
      return null;
    }
    info.takeShapes(files, Buffer.from(kept.shapes, 'base64'));
    const folder = `${vitePath(path.dirname(this.buildInfo))}/`;
    const sources = changed.filter((file) => !file.startsWith(folder));
    const own = changed.filter((file) => file.startsWith(folder));
    const [{shapes}, checked] = await Promise.all([
      this.reader.readFiles(sources, null),
      this.checker.checkEdited([...changed.map(realCase), ...kept.forOthers], (file) => fs.readFile(file, 'utf8').catch(() => undefined)),
    ]);
    const later = checked.isComplete ? CheckedFiles.read(this.checker.buildInfo('edited')) : null;
    if (!later || !info.agreesWith(later, new Map(sources.map((file, i) => [file, nthHash(shapes, i)])), own)) {
      return null;
    }
    const isChanged = new Set(changed.map(fileKey));
    return diagnosticsOf([...kept.found.filter(([file]) => !isChanged.has(file)), ...[...checked.found].filter(([file]) => isChanged.has(file))].map(([, errors]) => errors));
  }

  /** `since` is from before the check. A file that changed after it may not be what was checked. */
  private async save(identity: string, found: Checked['found'], since: number): Promise<void> {
    const info = CheckedFiles.read(this.buildInfo);
    if (!info) {
      return;
    }
    const files = info.onDisk();
    const [read, buildInfo] = await Promise.all([this.reader.readFiles(files, since), this.reader.hashFiles([this.buildInfo], null)]);
    if (!read.hasNew) {
      const forOthers = [...new Set([...info.globals(), ...read.forOthers].map(realCase))].sort();
      const [hashes, shapes] = [read.hashes.toString('base64'), read.shapes.toString('base64')];
      await fs.writeFile(this.kept, JSON.stringify({identity, buildInfo: nthHash(buildInfo!, 0), hashes, shapes, forOthers, found: [...found]} satisfies Kept));
    }
  }

  private get buildInfo(): string {
    return this.checker.buildInfo('tsconfig');
  }

  private get kept(): string {
    return `${this.buildInfo}.kept`;
  }
}
