/**
 * An error that can go to another thread. What the app's own plugins throw can hold anything, such as
 * a function in its `cause`, and `postMessage` throws on that.
 */
export function sendable(error: unknown): unknown {
  try {
    return error instanceof Error ? structuredClone(error) : String(error);
  } catch {
    const {name, message, stack} = error as Error;
    return Object.assign(new Error(message), {name, stack});
  }
}
