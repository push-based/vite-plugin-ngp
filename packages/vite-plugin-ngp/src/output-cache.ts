import {createHash, randomBytes} from 'node:crypto';
import {mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync} from 'node:fs';
import * as fs from 'node:fs/promises';
import {createRequire} from 'node:module';
import * as path from 'node:path';
import {fileURLToPath} from 'node:url';

/**
 * Compiled output kept between runs, so `vite build` and Vitest skip ngp's code generation, the
 * linker and the build optimizer for a module whose inputs haven't changed (decision 66 in
 * docs/decisions.md). Each entry is one JSON file under `dir`, named by a hash of everything its
 * output depends on. A dev server uses it too, so a restart generates no code for a page it has
 * served before (decision 145).
 *
 * Every write goes to a temporary name and is renamed into place, because the client and server
 * environments of one build transform modules at the same time, and with the `cache.dir` option
 * every project of a workspace may share the directory. A read or write that fails is a miss,
 * never an error: the cache only saves time.
 */
export class OutputCache {
  hits = 0;
  misses = 0;
  private counter = 0;
  /** What `putLater` hasn't finished writing. */
  private readonly later = new Set<Promise<void>>();
  /** Those known to exist. */
  private readonly folders = new Set<string>();
  /**
   * Part of every temporary name, with the process id and the counter. Two caches in one process
   * count from zero each, and two machines on one network directory can share a process id, so
   * without it two writers of one entry could pick the same temporary file.
   */
  private readonly writer = randomBytes(6).toString('hex');

  /**
   * `scope` is what every entry depends on: the plugin's code and the versions of the Angular
   * packages that generate or link code. See `cacheScope`.
   */
  constructor(
    readonly dir: string,
    readonly scope: string,
  ) {}

  /** Whether there's an entry, without counting it as a hit or a miss. */
  has(key: string): Promise<boolean> {
    return fs.access(this.file(key)).then(
      () => true,
      () => false,
    );
  }

  /** The entry for `parts`: a hash over the scope and each part, as written or as JSON. */
  key(parts: readonly unknown[]): string {
    const hash = createHash('sha256').update(this.scope).update('\0');
    for (const part of parts) {
      hash.update(typeof part === 'string' ? part : (JSON.stringify(part) ?? 'undefined')).update('\0');
    }
    return hash.digest('hex');
  }

  async get<T>(key: string): Promise<T | undefined> {
    try {
      const value = JSON.parse(await fs.readFile(this.file(key), 'utf8')) as T;
      this.hits++;
      return value;
    } catch {
      this.misses++;
      return undefined;
    }
  }

  async put(key: string, value: unknown): Promise<void> {
    const file = this.file(key);
    const tmp = `${file}.${process.pid}.${this.writer}.${++this.counter}.tmp`;
    try {
      await fs.mkdir(path.dirname(file), {recursive: true});
      await fs.writeFile(tmp, JSON.stringify(value));
      await fs.rename(tmp, file);
    } catch {
      await fs.rm(tmp, {force: true}).catch(() => {});
    }
  }

  /** Deletes an entry, if it's there. */
  remove(key: string): Promise<void> {
    return fs.rm(this.file(key), {force: true}).catch(() => {});
  }

  /** `put`, for whoever has something better to do than wait for it. */
  putLater(key: string, value: unknown): void {
    const written = this.put(key, value).then(() => void this.later.delete(written));
    this.later.add(written);
  }

  /** Resolves once everything `putLater` was given is on disk. */
  async settled(): Promise<void> {
    await Promise.all(this.later);
  }

  /** `compute`'s result for `parts`: read from the cache, or computed and kept for the next run. */
  async reuse<T>(parts: readonly unknown[], compute: () => T | Promise<T>): Promise<T> {
    const key = this.key(parts);
    const hit = await this.get<{result: T}>(key);
    if (hit) {
      return hit.result;
    }
    const result = await compute();
    await this.put(key, {result});
    return result;
  }

  /**
   * `reuse` without a promise, for the hook that links libraries as Node loads them: a module
   * hook has to answer at once. Same entries, same temporary names, same rule that a failed read
   * or write is a miss.
   */
  reuseSync<T>(parts: readonly unknown[], compute: () => T): T {
    const key = this.key(parts);
    const hit = this.getSync<{result: T}>(key);
    if (hit) {
      return hit.result;
    }
    const result = compute();
    this.putSync(key, {result});
    return result;
  }

  getSync<T>(key: string): T | undefined {
    try {
      const value = JSON.parse(readFileSync(this.file(key), 'utf8')) as T;
      this.hits++;
      return value;
    } catch {
      this.misses++;
      return undefined;
    }
  }

  putSync(key: string, value: unknown): void {
    const file = this.file(key);
    try {
      const dir = path.dirname(file);
      if (!this.folders.has(dir)) {
        mkdirSync(dir, {recursive: true});
        this.folders.add(dir);
      }
      writeFileSync(file, JSON.stringify(value));
    } catch {
      rmSync(file, {force: true});
    }
  }

  /** Stores a value under a hash of it, which it returns. `settled` waits for the write. */
  putByContent(value: unknown): string {
    const text = JSON.stringify(value);
    const key = this.key([text]);
    const file = this.file(key);
    const written = (async () => {
      const dir = path.dirname(file);
      if (!this.folders.has(dir)) {
        await fs.mkdir(dir, {recursive: true});
        this.folders.add(dir);
      }
      await fs.writeFile(file, text);
    })()
      .catch(() => fs.rm(file, {force: true}).catch(() => {}))
      .then(() => void this.later.delete(written));
    this.later.add(written);
    return key;
  }

  private file(key: string): string {
    return path.join(this.dir, key.slice(0, 2), `${key.slice(2)}.json`);
  }
}

/**
 * Entries of which the cache keeps only those the last build used. It's for a build's chunks: they're
 * megabytes each, and most edits make a new one of the largest.
 */
export class LastUsedEntries {
  private readonly used = new Set<string>();

  /** `name` says whose they are, such as one environment of one project. */
  constructor(
    private readonly cache: OutputCache,
    private readonly name: readonly unknown[],
  ) {}

  /** `OutputCache.reuse`, without waiting for a new entry to be written. */
  async reuse<T>(parts: readonly unknown[], compute: () => Promise<T>): Promise<T> {
    const key = this.cache.key(parts);
    this.used.add(key);
    const hit = await this.cache.get<{result: T}>(key);
    if (hit) {
      return hit.result;
    }
    const result = await compute();
    this.cache.putLater(key, {result});
    return result;
  }

  /** At the end of a build: deletes what the last one used and this one didn't. */
  async removeOthers(): Promise<void> {
    await this.cache.settled();
    const list = this.cache.key(this.name);
    const before = (await this.cache.get<string[]>(list)) ?? [];
    const gone = before.filter((key) => !this.used.has(key));
    if (gone.length > 0 || before.length !== this.used.size) {
      await Promise.all(gone.map((key) => this.cache.remove(key)));
      await this.cache.put(list, [...this.used]);
    }
    this.used.clear();
  }
}

/**
 * `value` as JSON, without what differs between runs of the same code: the ids ngp's analyzer
 * hands out in the order it meets files and symbols (`fileId`, `symbolId`), and every span, which
 * follows from the module's own code, already in the key.
 *
 * Nor most of `publicMethods`, the names of a class's public methods. Angular asks for three of
 * them, to tell a form control (`CONTROL_METHODS`), and with the rest in here a method added to a
 * component changed everyone who can use it. A test reads Angular's code for others.
 */
export function stableJson(value: unknown): string {
  return (
    JSON.stringify(value, function (this: Record<string, unknown>, key, v: unknown) {
      if (key === 'fileId' || key === 'symbolId' || /span/i.test(key)) {
        return undefined;
      }
      if (key === 'publicMethods' && Array.isArray(v)) {
        return CONTROL_METHODS.filter((name) => v.includes(name));
      }
      // An app's component without slots says so where a build's threads share an analyzer, and leaves
      // it open anywhere else. The key has the slots of those that have any: see slotsUsedBy.
      if (key === 'ngContentSelectors' && Array.isArray(v) && v.length === 0 && typeof this['filePath'] === 'string' && !/\.d\.[cm]?ts$/.test(this['filePath'])) {
        return undefined;
      }
      // Not `v`, which is what the scope's `toJSON` made of it: numbers that mean nothing to
      // another run (declarations.ts).
      const scope = key === 'resolvedDeclarations' ? this[key] : null;
      return Array.isArray(scope) ? (scope as object[]).map(declarationKey) : v;
    }) ?? 'undefined'
  );
}

/** `ControlValueAccessor`'s, which the compiler looks for in a directive's `publicMethods`. */
export const CONTROL_METHODS = ['writeValue', 'registerOnChange', 'registerOnTouched'];

const declarationKeys = new WeakMap<object, string>();

/** A hash of a declaration's `stableJson`. The files that can use it share the object. */
function declarationKey(declaration: object): string {
  let key = declarationKeys.get(declaration);
  if (key === undefined) {
    key = createHash('sha256').update(stableJson(declaration)).digest('base64');
    declarationKeys.set(declaration, key);
  }
  return key;
}

/**
 * What identifies an ngp build: a hash of every `.js` file under `preprocessor/`, the code that
 * generates the output. Not the Angular commit in `BUILD.json`: a patched or locally rebuilt
 * preprocessor keeps that commit and generates other code. About 50 files and 0.6 MB, hashed once
 * per compiler. The native engine isn't hashed: its analysis is in the key already, as metadata.
 *
 * On this thread, where it takes 3 ms. Read one after the other without blocking, each file waited
 * for its turn between everything else a dev server does as it starts, 60 ms in all.
 */
export function toolchainId(toolchainDir: string): string {
  const dir = path.join(toolchainDir, 'preprocessor');
  const files = (readdirSync(dir, {recursive: true}) as string[]).filter((name) => name.endsWith('.js')).sort();
  const hash = createHash('sha256');
  for (const name of files) {
    // Names hashed with `/` as the separator. The order isn't portable yet: `files` is sorted
    // with the platform's own separator, so Windows can order a build differently (#50).
    hash.update(name.split(path.sep).join('/')).update('\0').update(readFileSync(path.join(dir, name))).update('\0');
  }
  return `preprocessor:${hash.digest('hex')}`;
}

/**
 * A hash of the plugin's own compiled modules. The linker and the optimizer are code in this
 * package, and so is everything that prepares a module for ngp, so any change to them has to miss.
 * The version alone wouldn't: it stays the same between releases, while the repo's own builds and
 * tests run every commit against one cache directory.
 */
function pluginId(): string {
  const dir = path.dirname(fileURLToPath(import.meta.url));
  const hash = createHash('sha256');
  for (const name of readdirSync(dir).sort()) {
    if (name.endsWith('.js')) {
      hash.update(name).update('\0').update(readFileSync(path.join(dir, name))).update('\0');
    }
  }
  return hash.digest('hex');
}

/** The version of a package this plugin uses, for the key of what that package made. */
export function packageVersion(name: string): string {
  return (createRequire(import.meta.url)(`${name}/package.json`) as {version: string}).version;
}

/**
 * What every cached output depends on: this plugin's code, and the versions of `@angular/compiler`
 * (ngp generates code with it) and `@angular/compiler-cli` (the linker). Each version is resolved
 * from the app, then from the plugin.
 *
 * `linker` is the `@angular/compiler-cli` this plugin itself resolves, which is the one linker.ts
 * imports and so the one that links. In one install it's the app's. Projects that share a
 * directory (`cache.dir`) may come from installs where it isn't, and a library entry must never
 * be read by a project whose linker is another version.
 */
export function cacheScope(root: string): string {
  const fromApp = createRequire(path.join(root, 'package.json'));
  const fromPlugin = createRequire(import.meta.url);
  const version = (name: string, requires: NodeJS.Require[]): string => {
    for (const require of requires) {
      try {
        return (require(`${name}/package.json`) as {version: string}).version;
      } catch {
        // Not resolvable from here: try the next.
      }
    }
    return 'unknown';
  };
  return JSON.stringify({
    plugin: pluginId(),
    compiler: version('@angular/compiler', [fromApp, fromPlugin]),
    compilerCli: version('@angular/compiler-cli', [fromApp, fromPlugin]),
    linker: version('@angular/compiler-cli', [fromPlugin]),
  });
}
