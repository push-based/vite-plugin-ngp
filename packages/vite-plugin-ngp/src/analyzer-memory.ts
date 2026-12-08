/**
 * Keeps what ngp holds per file small enough for apps with large NgModule scopes.
 *
 * The analyzer's metadata for a component lists every declaration in its compilation scope
 * (`resolvedDeclarations`), each with its selector, inputs, outputs and import path. A component
 * declared in an NgModule that imports a shared module exporting 500 declarations carries all
 * 500: ThingsBoard's average is 1.7 MB as JSON, for every component. Each call to the analyzer
 * returns a fresh copy, and ngp keeps one per file it compiles and one per component it reads a
 * template from. On ThingsBoard that took the JS heap past 10 GB before the login page loaded.
 *
 * `DeclarationPool` makes every file share one object per declaration: two components in the same
 * scope get the same 500 objects instead of 500 copies each. A declaration is pooled by its whole
 * content, as JSON, so declarations that differ in anything, such as an import path relative to
 * the consuming file or a selector before and after an edit, stay apart. Pooled declarations are
 * frozen: ngp copies a declaration to change it, and freezing makes it throw if that ever stops
 * being true, instead of one file's change showing up in another's.
 */

/** The analyzer's metadata for one file, as far as the pool reads it. */
interface PooledMetadata {
  classes?: {component?: PooledComponent}[];
}

interface PooledComponent {
  resolvedDeclarations?: object[];
  resolvedDeferredDeclarations?: object[];
  resolvedDeferredDeclarationsByBlock?: Record<string, object[]>;
}

export class DeclarationPool {
  /** Declarations by their JSON. Weak, so a declaration no file uses any more can go. */
  private readonly entries = new Map<string, WeakRef<object>>();
  private readonly collected = new FinalizationRegistry<string>((key) => {
    if (this.entries.get(key)?.deref() === undefined) {
      this.entries.delete(key);
    }
  });

  /** How many distinct declarations the pool holds. */
  get size(): number {
    return this.entries.size;
  }

  /** `metadata`, with the declarations of every component's scope replaced by pooled ones, in place. */
  intern<T extends PooledMetadata | null | undefined>(metadata: T): T {
    for (const cls of metadata?.classes ?? []) {
      const component = cls.component;
      if (!component) {
        continue;
      }
      if (component.resolvedDeclarations) {
        component.resolvedDeclarations = component.resolvedDeclarations.map((d) => this.declaration(d));
      }
      if (component.resolvedDeferredDeclarations) {
        component.resolvedDeferredDeclarations = component.resolvedDeferredDeclarations.map((d) => this.declaration(d));
      }
      const byBlock = component.resolvedDeferredDeclarationsByBlock;
      for (const block of Object.keys(byBlock ?? {})) {
        byBlock![block] = byBlock![block]!.map((d) => this.declaration(d));
      }
    }
    return metadata;
  }

  private declaration(declaration: object): object {
    const key = JSON.stringify(declaration);
    const pooled = this.entries.get(key)?.deref();
    if (pooled) {
      return pooled;
    }
    deepFreeze(declaration);
    this.entries.set(key, new WeakRef(declaration));
    this.collected.register(declaration, key);
    return declaration;
  }
}

function deepFreeze(value: unknown): void {
  if (value === null || typeof value !== 'object' || Object.isFrozen(value)) {
    return;
  }
  Object.freeze(value);
  for (const member of Object.values(value)) {
    deepFreeze(member);
  }
}

/** The analyzer methods `withDeclarationPool` changes; the rest pass through. */
interface PoolableAnalyzer {
  getMetadataForFile(filePath: string): Promise<unknown>;
}

/**
 * How many metadata requests may be in the analyzer at once. Compiling one component asks for the
 * metadata of every component in its scope at once, 500 on ThingsBoard, and the native analyzer
 * holds each answer until JavaScript has converted it: 4 GB for one compile there. 16 keeps the
 * analyzer's threads busy.
 */
export const MAX_PENDING_REQUESTS = 16;

/**
 * The analyzer, with its metadata pooled, at most `MAX_PENDING_REQUESTS` metadata requests in it
 * at once, and `onAnswer` called with each file whose metadata it returned, to the plugin or to ngp.
 */
export function withDeclarationPool<T extends PoolableAnalyzer>(analyzer: T, pool: DeclarationPool, onAnswer: (file: string) => void): T {
  let pending = 0;
  const waiting: (() => void)[] = [];
  return new Proxy(analyzer, {
    get(target, key, receiver) {
      if (key === 'getMetadataForFile') {
        return async (filePath: string) => {
          if (pending >= MAX_PENDING_REQUESTS) {
            await new Promise<void>((resolve) => waiting.push(resolve));
          }
          pending++;
          try {
            const metadata = pool.intern((await target.getMetadataForFile(filePath)) as PooledMetadata | null);
            onAnswer(filePath);
            return metadata;
          } finally {
            pending--;
            waiting.shift()?.();
          }
        };
      }
      const member = Reflect.get(target, key, receiver);
      return typeof member === 'function' ? member.bind(target) : member;
    },
  });
}
