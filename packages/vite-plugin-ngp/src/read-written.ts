import * as fs from 'node:fs';

/**
 * Reads a file that may be in the middle of a write, the way Vite reads a changed file. Saving
 * truncates the file and then writes it, and a busy thread pool can leave a gap between the two.
 * An empty read waits up to 100 ms for the write to land. Resolves to undefined if the file is gone.
 */
export async function readWritten(file: string): Promise<string | undefined> {
  const content = await fs.promises.readFile(file, 'utf8').catch(() => undefined);
  if (content !== '') {
    return content;
  }
  let mtime = (await fs.promises.stat(file).catch(() => null))?.mtimeMs;
  for (let n = 0; n < 10; n++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
    const now = (await fs.promises.stat(file).catch(() => null))?.mtimeMs;
    if (now !== mtime) {
      mtime = now;
      const written = await fs.promises.readFile(file, 'utf8').catch(() => undefined);
      // Another save may have emptied it again.
      if (written !== '') {
        return written;
      }
    }
  }
  return fs.promises.readFile(file, 'utf8').catch(() => undefined);
}
