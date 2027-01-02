import {closuresByFile, NO_HASH, type ReadingProgram} from './program-files.js';

/**
 * Which modules compile to something else because another plugin changed a file they import: a
 * component can have its template from any module. The engine's closures tell (kept-program.ts),
 * and reading the program for them costs a build nothing until a plugin does change one.
 */
export class PluginEdits {
  private readonly edits: {filePath: string; content: string}[] = [];
  /** Takes the edits that came while the last ones were followed. Never rejects. */
  private following: Promise<void> | null = null;
  private program: ReadingProgram | null = null;
  /** What each module's output followed from before the first edit. */
  private first: Map<string, string> | null = null;
  /** Those that were outdated when every closure was last asked for, and those that can't be told. */
  private outdatedThen = new Set<string>();
  /** Null when it can't be told. */
  private outdated: Set<string> | null = new Set();

  constructor(
    private readonly open: () => Promise<ReadingProgram | null>,
    /** Replaced files, with their replacements' text. */
    private readonly replaced: () => Promise<{filePath: string; content: string}[]>,
  ) {}

  add(filePath: string, content: string): void {
    this.edits.push({filePath, content});
    this.following ??= this.follow()
      .catch(() => {
        this.outdated = null;
      })
      .finally(() => {
        this.following = null;
      });
  }

  /** Whether one of the edits so far has an effect on `file`, or may have. */
  async affect(file: string): Promise<boolean> {
    const affected = await this.affected();
    return affected === null || affected.has(file);
  }

  /** Every file that one of the edits so far has an effect on. Null when it can't be told. */
  async affected(): Promise<ReadonlySet<string> | null> {
    while (this.following) {
      await this.following;
    }
    return this.outdated;
  }

  private async follow(): Promise<void> {
    if (!this.first) {
      this.program = await this.open();
      await this.program?.read;
      this.first = await this.closures(await this.replaced());
      this.outdatedThen = this.outdatedOf(this.first);
    }
    while (this.edits.length > 0) {
      const {files} = this.program!;
      files.updateFileContent(this.edits.splice(0));
      // It answers for all edits since every closure was last asked for, or not at all.
      const changed = await files.changedClosures!();
      if (changed) {
        const closures = closuresByFile(changed);
        const outdated = new Set([...this.outdatedThen].filter((file) => !closures.has(file)));
        this.outdated = new Set([...outdated, ...this.outdatedOf(closures)]);
      } else {
        this.outdated = this.outdatedThen = this.outdatedOf(await this.closures([]));
      }
    }
  }

  private outdatedOf(closures: Map<string, string>): Set<string> {
    const {first} = this;
    return new Set([...closures].filter(([file, closure]) => closure === NO_HASH || first!.get(file) !== closure).map(([file]) => file));
  }

  private async closures(replaced: {filePath: string; content: string}[]): Promise<Map<string, string>> {
    const found = await this.program?.files.closures?.([], replaced);
    if (!found) {
      throw new Error('the program can\u2019t be read');
    }
    return closuresByFile(found);
  }

  async close(): Promise<void> {
    this.edits.length = 0;
    await this.following;
    this.program?.files.close();
  }
}
