import {mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync} from 'node:fs';
import {hostname} from 'node:os';
import * as path from 'node:path';
import {threadId} from 'node:worker_threads';

const HELD = Symbol.for('vite-plugin-ngp:claimed-folders');

/** How long it can take to write a lock file that's been created, in milliseconds. */
const WRITING = 10_000;

/** The lock files of this thread, for every copy of the plugin in it. */
const held = ((globalThis as {[HELD]?: Set<string>})[HELD] ??= new Set<string>());
let isListening = false;

/** A folder that no one else writes in until it's released. */
export interface ClaimedFolder {
  path: string;
  release(): void;
}

/**
 * Claims `folder`, or the first of `<folder>-2`, `<folder>-3` and so on that's free. Two runs of Vite
 * can share a cache directory: a dev server and a build, or builds of two configurations. Each then
 * has a folder of its own, and the next run finds what the last one left there.
 *
 * A lock file says who has it. One that a process left behind when it was killed counts for nothing,
 * and neither does one from another machine, as a cache that a CI job restored has. That of a worker
 * thread that was terminated counts until its process ends: nothing tells a thread that it's gone.
 */
export function claimFolder(folder: string): ClaimedFolder {
  for (let i = 1; ; i++) {
    const candidate = i === 1 ? folder : `${folder}-${i}`;
    let lock: string;
    try {
      mkdirSync(candidate, {recursive: true});
      // Two paths can lead to one folder.
      lock = path.join(realpathSync.native(candidate), '.lock');
      if (!take(lock)) {
        continue;
      }
    } catch {
      // Nothing can be written here, which is for whoever writes the first file to say.
      return {path: candidate, release() {}};
    }
    held.add(lock);
    if (!isListening) {
      isListening = true;
      process.once('exit', () => held.forEach(release));
    }
    let isOurs = true;
    return {
      path: candidate,
      release() {
        if (isOurs) {
          isOurs = false;
          release(lock);
        }
      },
    };
  }
}

const own = () => `${process.pid} ${threadId} ${hostname()}`;

function take(lock: string): boolean {
  if (create(lock)) {
    return true;
  }
  if (isHeld(lock)) {
    return false;
  }
  // Two can find the same lock left behind. The one that gets this file looks once more, and the
  // lock is there all along, so nobody can create it meanwhile.
  const taking = `${lock}.taking`;
  if (!create(taking)) {
    if (!isHeld(taking)) {
      rmSync(taking, {force: true});
    }
    return false;
  }
  try {
    if (isHeld(lock)) {
      return false;
    }
    renameSync(taking, lock);
    return true;
  } catch {
    rmSync(taking, {force: true});
    return false;
  }
}

/** Creates the file, unless there is one. */
function create(lock: string): boolean {
  try {
    writeFileSync(lock, own(), {flag: 'wx'});
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      return false;
    }
    // The disk can be full, with the file there and nothing in it.
    rmSync(lock, {force: true});
    throw error;
  }
}

function isHeld(lock: string): boolean {
  let owner: string;
  let age: number;
  try {
    owner = readFileSync(lock, 'utf8');
    age = Date.now() - statSync(lock).mtimeMs;
  } catch (error) {
    // Released just now. Otherwise, whoever holds it is there.
    return (error as NodeJS.ErrnoException).code !== 'ENOENT';
  }
  if (owner === own()) {
    return held.has(lock);
  }
  const [, pid, host] = /^(\d+) \d+ (.*)$/.exec(owner) ?? [];
  if (pid === undefined) {
    return age < WRITING;
  }
  if (host !== hostname()) {
    return false;
  }
  try {
    process.kill(Number(pid), 0);
    return true;
  } catch (error) {
    // Another user's process.
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function release(lock: string): void {
  if (held.delete(lock)) {
    try {
      rmSync(lock, {force: true});
    } catch {
      // The next one finds that its process is gone.
    }
  }
}
