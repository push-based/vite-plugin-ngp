import {mkdirSync, rmSync, statSync, writeFileSync} from 'node:fs';
import * as path from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';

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
    rmSync(file, {force: true});
  }
}

/**
 * `diskNow`, but later than the stamp of every file that's already written. Most disks count in steps
 * of a few milliseconds, so by `diskNow` a file that was just written can count as written after it.
 */
export async function diskNext(folder: string): Promise<number> {
  const now = diskNow(folder);
  for (let tries = 0; tries < 50; tries++) {
    await sleep(1);
    const next = diskNow(folder);
    if (next > now + 0.01) {
      return next;
    }
  }
  // Steps of a second or two, as on a USB stick. Files can then be checked once more than they have to.
  return now;
}
