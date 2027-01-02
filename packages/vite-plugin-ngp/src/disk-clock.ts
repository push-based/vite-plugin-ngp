import {mkdirSync, rmSync, statSync, writeFileSync} from 'node:fs';
import * as path from 'node:path';

let count = 0;

/**
 * The time by the clock that files in `folder` are stamped with, in milliseconds since 1970. A
 * network share has a clock of its own, a container's can have drifted from its host's, and some
 * disks count in steps of a second or two. By `Date.now()`, a file that's saved after this could
 * then count as saved before.
 */
export function diskNow(folder: string): number {
  const file = path.join(folder, `.now-${process.pid}-${count++}`);
  try {
    mkdirSync(folder, {recursive: true});
    writeFileSync(file, '');
    return statSync(file).ctimeMs;
  } catch {
    return Date.now();
  } finally {
    try {
      rmSync(file, {force: true});
    } catch {
      // There's no folder to write to, and so no file.
    }
  }
}
