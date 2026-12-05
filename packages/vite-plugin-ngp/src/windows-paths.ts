/**
 * On Windows, the native engine resolves files with Rust's `std::fs::canonicalize`, which returns
 * verbatim paths: `\\?\D:\app\src\app.css` instead of `D:\app\src\app.css`. They reach the
 * plugin in the analyzer's results, and ngp's backend writes them into the code it emits, such as
 * the stylesheet imports, where Vite can't resolve them (#148).
 *
 * `withoutVerbatimPaths` wraps the analyzer so every string in its results that starts with that
 * prefix loses it, before the plugin or ngp's backend sees it. Only a string that starts with it
 * changes, so file content in the results, such as an inline template, is left as it is.
 */

const VERBATIM_UNC = '\\\\?\\UNC\\';
const VERBATIM = '\\\\?\\';

/** `\\?\D:\x` to `D:\x`, `\\?\UNC\server\share` to `\\server\share`; anything else as it is. */
export function stripVerbatim(value: string): string {
  if (value.startsWith(VERBATIM_UNC)) return '\\\\' + value.slice(VERBATIM_UNC.length);
  if (value.startsWith(VERBATIM)) return value.slice(VERBATIM.length);
  return value;
}

/**
 * Strips verbatim prefixes from every string in `value`, in place in arrays and plain objects.
 * Class instances are left alone: the analyzer's results are plain data.
 */
export function stripVerbatimDeep<T>(value: T): T {
  if (typeof value === 'string') return stripVerbatim(value) as T;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) value[i] = stripVerbatimDeep(value[i]);
    return value;
  }
  if (value !== null && typeof value === 'object') {
    const proto = Object.getPrototypeOf(value);
    if (proto === Object.prototype || proto === null) {
      const record = value as Record<string, unknown>;
      for (const key of Object.keys(record)) record[key] = stripVerbatimDeep(record[key]);
    }
  }
  return value;
}

/** The analyzer, with verbatim prefixes stripped from what its methods return or yield. */
export function withoutVerbatimPaths<T extends object>(analyzer: T): T {
  return new Proxy(analyzer, {
    get(target, key, receiver) {
      const member = Reflect.get(target, key, receiver);
      if (typeof member !== 'function') return member;
      return (...args: unknown[]) => strip(member.apply(target, args));
    },
  });
}

function strip(result: unknown): unknown {
  if (result instanceof Promise) return result.then(strip);
  if (result !== null && typeof result === 'object' && Symbol.asyncIterator in result) {
    const iterable = result as AsyncIterable<unknown>;
    return (async function* () {
      for await (const item of iterable) yield stripVerbatimDeep(item);
    })();
  }
  return stripVerbatimDeep(result);
}
