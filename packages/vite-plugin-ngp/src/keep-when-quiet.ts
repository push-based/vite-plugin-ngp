import * as fs from 'node:fs/promises';
import type {OutputCache} from './output-cache.js';
import type {ServerActivity} from './type-check.js';

/** How long nothing has to be asked of the server before it stores what it compiled. */
export const QUIET_MS = 3000;
/** A page that holds a request open, for server-sent events, would keep it waiting forever. */
export const MAX_WAIT_MS = 60_000;
/** A file system's clock may be a few milliseconds behind Node's. */
const CLOCK_SLACK_MS = 100;

/** What a module was compiled from, and into what. */
export interface Compiled<Inputs> {
  inputs: Inputs;
  /** When the compile started, by `Date.now()`. */
  at: number;
  /** The entry. Null when the cache has it. */
  output: object | null;
}

/**
 * Stores a dev server's output in the cache once the server is quiet. The key of a module is a hash
 * of everything it was compiled from, and making it takes longer than writing the entry. On a cold
 * start that's work for the next start, so the page doesn't wait for it.
 *
 * `keyOf` runs long after the compile, and adds each file it reads to `read`. If one of those has
 * changed since the compile, the key would name an input the output wasn't made from, and the entry
 * is left out.
 */
export class KeepWhenQuiet<Inputs> {
  private readonly pending = new Map<string, Compiled<Inputs>>();
  private running = false;
  private closed = false;

  constructor(
    private readonly cache: OutputCache,
    private readonly activity: ServerActivity,
    private readonly keyOf: (inputs: Inputs, read: Set<string>) => Promise<string | null>,
    /** Written once entries are, so that the next server knows to look for them. */
    private readonly markers: readonly string[],
    /** Hears of each entry the cache has, with a time before the compile that no file it was made from changed since. */
    private readonly kept: (inputs: Inputs, key: string, at: number) => Promise<void> = async () => {},
    /** Once every entry is written. */
    private readonly done: () => Promise<void> = async () => {},
    private readonly quietMs = QUIET_MS,
  ) {}

  add(file: string, compiled: Compiled<Inputs>): void {
    if (this.closed) {
      return;
    }
    this.pending.set(file, compiled);
    if (!this.running) {
      this.running = true;
      void this.run();
    }
  }

  drop(file: string): void {
    this.pending.delete(file);
  }

  /** Forgets what isn't stored yet: the next server compiles it again. */
  close(): void {
    this.closed = true;
    this.pending.clear();
  }

  private async run(): Promise<void> {
    while (this.pending.size > 0) {
      await this.activity.whenIdle(MAX_WAIT_MS, this.quietMs);
      const {begun} = this.activity;
      for (const [file, compiled] of this.pending) {
        // Someone is waiting for the server again.
        if (this.activity.begun !== begun) {
          break;
        }
        this.pending.delete(file);
        await this.keep(compiled).catch(() => {});
      }
      if (this.pending.size === 0 && !this.closed) {
        await this.done().catch(() => {});
      }
    }
    this.running = false;
  }

  private async keep({inputs, at, output}: Compiled<Inputs>): Promise<void> {
    const read = new Set<string>();
    const key = await this.keyOf(inputs, read);
    const since = at - CLOCK_SLACK_MS;
    if (!key || !(await unchangedSince(read, since)) || this.closed) {
      return;
    }
    if (output) {
      this.cache.putLater(key, output);
      this.markers.forEach((marker) => this.cache.putLater(marker, {}));
      await this.cache.settled();
    }
    await this.kept(inputs, key, since);
  }
}

/** By `ctime`, which every change moves. `mtime` can be set back, as a copy that preserves it does. */
async function unchangedSince(files: Iterable<string>, time: number): Promise<boolean> {
  const changed = await Promise.all([...files].map((file) => fs.stat(file).then(({ctimeMs}) => ctimeMs >= time, () => true)));
  return !changed.includes(true);
}
