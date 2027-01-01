// The type-check blocks of the whole program, kept for the next dev server.
//
// The page's modules bring theirs along (kept-session.ts). The check wants those of every other file
// too, and to make them again, all of those files have to be analyzed: more work than the page, in
// an app whose start page is a small part of it.

import type {KeptSession} from './kept-session.js';
import {NO_HASH} from './program-files.js';
import type {Analyzer} from './ngp-api.js';
import type {OutputCache} from './output-cache.js';
import type {ServerActivity} from './type-check.js';

interface KeptBlock {
  file: string;
  /** Of everything its analysis can follow from. */
  closure: string;
  /** Its templates, with a hash of each. */
  templates: [file: string, hash: string][];
  /** Null for a file without one, which takes the analysis to find out too. */
  block: string | null;
}

/** Files in an entry. One entry for a program of thousands would take Node's thread too long at once. */
const AT_ONCE = 500;
/** How long the server has had nothing to do before they're written, and how long that's waited for. */
const QUIET_MS = 3000;
const MAX_WAIT_MS = 60_000;

export interface KeptBlocksOptions {
  session: KeptSession;
  analyzer: Required<Pick<Analyzer, 'hashFiles'>>;
  cache: OutputCache;
  /** Of the entries. It holds every option a block follows from. */
  key: (part: number) => string;
  activity: ServerActivity;
  /** Before the program was read, by `Date.now()`. */
  started: number;
}

export class KeptBlocks {
  /** The blocks in use as they were kept. The analyzer doesn't say when an edit changes one. */
  private readonly held = new Map<string, KeptBlock>();
  /** The files whose blocks the cache has. */
  private readonly stored = new Set<string>();
  private wasRead = false;
  private isWaiting = false;
  private closed = false;

  constructor(private readonly options: KeptBlocksOptions) {}

  /** Those of `files` that come out the same as an earlier server had them. Reads them once. */
  async take(files: ReadonlySet<string>): Promise<{file: string; templates: string[]; block: string | null}[]> {
    if (this.wasRead) {
      return [];
    }
    this.wasRead = true;
    const {session, analyzer, cache, key} = this.options;
    // First, for a server that has none: it's still at its first page, which waits for no closures.
    let kept = await cache.get<KeptBlock[]>(key(0));
    if (!kept) {
      return [];
    }
    const now = session.closures();
    const closures = await now;
    const same: KeptBlock[] = [];
    for (let part = 1; closures && kept; part++) {
      const candidates = kept.filter(({file, closure}) => closures.get(file) === closure);
      const hashes = await analyzer.hashFiles(candidates.flatMap(({templates}) => templates.map(([path]) => path)), null);
      let at = 0;
      for (const block of candidates) {
        // Every one of them, or `at` would be another's.
        const isSame = block.templates.map(([, hash]) => hash === hashes?.[at++]).every(Boolean);
        if (isSame) {
          same.push(block);
        }
      }
      kept = await cache.get<KeptBlock[]>(key(part));
    }
    // An edit since then may have changed any of them, reported or not.
    if (!(await session.isTrusted()) || !session.isCurrent(now)) {
      return [];
    }
    // Those of the page came with its modules, and the next server has them here all the same.
    same.forEach(({file}) => this.stored.add(file));
    const taken = same.filter(({file}) => files.has(file));
    taken.forEach((block) => this.held.set(block.file, block));
    return taken.map(({file, templates, block}) => ({file, block, templates: templates.map(([path]) => path)}));
  }

  /** The files whose blocks are in use as they were kept, and that an edit of `file` may have changed. */
  async changedBy(file: string): Promise<string[]> {
    if (this.held.size === 0) {
      return [];
    }
    const held = [...this.held.values()];
    if (file.endsWith('.html')) {
      return held.filter(({templates}) => templates.some(([path]) => path === file)).map((block) => block.file);
    }
    const closures = await this.options.session.closures();
    return held.filter((block) => closures?.get(block.file) !== block.closure).map((block) => block.file);
  }

  /** From here on the analyzer says when it changes, or its module's own entry does. */
  settle(file: string): void {
    this.held.delete(file);
  }

  /** Writes `blocks` once the server is quiet, if there are any the next one doesn't have yet. */
  async keep(blocks: ReadonlyMap<string, string | null>, templatesOf: ReadonlyMap<string, string[]>, wasEdited: (file: string) => boolean): Promise<void> {
    // As a rule after a restart, and then the server is done.
    if (this.isWaiting || [...blocks.keys()].every((file) => this.stored.has(file))) {
      return;
    }
    this.isWaiting = true;
    await this.options.activity.whenIdle(MAX_WAIT_MS, QUIET_MS);
    this.isWaiting = false;
    const {session, analyzer, cache, key, started} = this.options;
    const now = session.checkedClosures();
    const [atStart, closures] = await Promise.all([session.atStart, now]);
    if (this.closed || !session.isCurrent(now) || !(await session.isTrusted())) {
      return;
    }
    // As for a module: only with the hash it has had since the server started.
    const found = [...blocks].flatMap(([file, block]) => {
      const closure = closures?.get(file);
      const templates = templatesOf.get(file);
      return closure && closure === atStart?.get(file) && templates && ![file, ...templates].some(wasEdited) ? [{file, closure, templates, block}] : [];
    });
    if (found.every(({file}) => this.stored.has(file))) {
      return;
    }
    // Null when one has changed without a report, and the block may be of either version.
    const hashes = await analyzer.hashFiles(found.flatMap(({templates}) => templates), started);
    if (!hashes || !session.isCurrent(now)) {
      return;
    }
    let at = 0;
    const kept = found
      .map((block): KeptBlock => ({...block, templates: block.templates.map((path) => [path, hashes[at++]!])}))
      .filter(({templates}) => templates.every(([, hash]) => hash !== NO_HASH));
    for (let part = 0; part * AT_ONCE < kept.length && !this.closed; part++) {
      cache.putLater(key(part), kept.slice(part * AT_ONCE, (part + 1) * AT_ONCE));
      await cache.settled();
    }
    kept.forEach(({file}) => this.stored.add(file));
  }

  close(): void {
    this.closed = true;
  }
}
