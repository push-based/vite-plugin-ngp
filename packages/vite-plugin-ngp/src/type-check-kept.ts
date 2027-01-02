import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import {diskNext} from './disk-clock.js';
import {nthHash, type FileReader} from './program-files.js';
import {CheckedFiles, isSomethingMissing, MOST_EDITED, readKept, realCase, writeKept, type KeptCheck} from './type-check-edits.js';
import {diagnosticsOf, fileKey, type CheckedDiagnostic, type TypeChecker, type TypeCheckResult} from './type-check.js';
import {vitePath} from './windows-paths.js';

/**
 * The type check of `vite build`. It goes on from what the last one found, by the rule of
 * `EditChecks`: only the files that changed since are checked, and the whole app when one of them can
 * have changed what's wrong elsewhere.
 *
 * It goes by what's in the files, not by when they changed: a CI job can have the cache of another.
 */
export class BuildCheck {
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
    const buildInfo = this.checker.buildInfo('tsconfig');
    const [identity, kept] = [await this.checker.identity(blocks), readKept(buildInfo, this.reader)];
    const found = kept && identity !== null && kept.identity === identity ? await this.goOn(kept).catch(() => null) : null;
    if (found || this.isAborted) {
      return found ?? [];
    }
    const since = await diskNext(path.dirname(buildInfo));
    const checked = await this.checker.checkAllWritten(blocks);
    if (checked.isComplete && !this.isAborted) {
      this.saved = this.save({identity, found: checked.found}, kept?.info ?? null, since).catch(() => {});
    }
    return diagnosticsOf([...checked.found.values()]);
  }

  /** What's wrong in the app, or null when it takes a check of all of it to tell. */
  private async goOn({info, found}: KeptCheck): Promise<CheckedDiagnostic[] | null> {
    if (isSomethingMissing([...found.values()])) {
      return null;
    }
    const changed = await info.changedOnDisk(this.reader);
    if (changed.length === 0) {
      return diagnosticsOf([...found.values()]);
    }
    if (!changed.every((file) => info.isSource(file)) || changed.length > 2 * MOST_EDITED || !info.areFew(changed)) {
      return null;
    }
    const folder = `${vitePath(path.dirname(this.checker.buildInfo('tsconfig')))}/`;
    const sources = changed.filter((file) => !file.startsWith(folder));
    const own = changed.filter((file) => file.startsWith(folder));
    const [{shapes}, checked] = await Promise.all([
      this.reader.readFiles(sources, null),
      this.checker.checkEdited([...changed.map(realCase), ...info.forOthers], (file) => fs.readFile(file, 'utf8').catch(() => undefined)),
    ]);
    const later = checked.isComplete ? CheckedFiles.read(this.checker.buildInfo('edited')) : null;
    if (!later || !info.agreesWith(later, new Map(sources.map((file, i) => [file, nthHash(shapes, i)])), own)) {
      return null;
    }
    const isChanged = new Set(changed.map(fileKey));
    return diagnosticsOf([...[...found].filter(([file]) => !isChanged.has(file)), ...[...checked.found].filter(([file]) => isChanged.has(file))].map(([, errors]) => errors));
  }

  /** `before` had been searched, and `since` is from before the check. */
  private async save(kept: Omit<KeptCheck, 'info'>, before: CheckedFiles | null, since: number): Promise<void> {
    const buildInfo = this.checker.buildInfo('tsconfig');
    const info = CheckedFiles.read(buildInfo);
    if (info) {
      await info.search(this.reader, before, since);
      await writeKept(buildInfo, {...kept, info});
    }
  }
}
