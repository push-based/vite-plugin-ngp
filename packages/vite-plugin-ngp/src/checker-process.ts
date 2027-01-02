import {spawn, type ChildProcess} from 'node:child_process';
import type {Socket} from 'node:net';
import * as os from 'node:os';

/** Runs a checker, one process at a time, that can make room for what's more urgent. */
export class CheckerProcess {
  child: ChildProcess | null = null;
  /** The child that ends with this process even while it's paused. */
  private guarded: ChildProcess | null = null;
  private isPaused = false;

  /** Resolves to all it printed. `env` is added to this process's own. */
  run(command: string, args: string[], cwd: string, env: NodeJS.ProcessEnv = {}): Promise<{code: number | null; text: string}> {
    return new Promise((resolve, reject) => {
      const child = spawn(command, args, {cwd, env: {...process.env, ...env}});
      this.child = child;
      if (this.isPaused) {
        this.hold();
      }
      let text = '';
      child.stdout.on('data', (chunk) => (text += chunk));
      child.stderr.on('data', (chunk) => (text += chunk));
      child.on('error', reject);
      child.on('close', (code) => {
        this.child = null;
        resolve({code, text});
      });
    });
  }

  /** Stops it. `run` then resolves with whatever it printed. */
  abort(): void {
    this.child?.kill();
    // A paused process ends only once it goes on.
    this.resume();
  }

  /** Has it use no processor until `resume`, and one that starts meanwhile wait. */
  pause(): void {
    this.isPaused = true;
    this.hold();
  }

  resume(): void {
    if (this.isPaused) {
      this.isPaused = false;
      this.hold();
    }
  }

  private stop(child: ChildProcess): void {
    child.kill('SIGSTOP');
    if (this.guarded === child || child.pid === undefined) {
      return;
    }
    this.guarded = child;
    // If this process is killed, nothing would ever have the paused one go on, or end it. `read`
    // returns once the pipe closes, which it does however this process ends. Ctrl+C isn't for it.
    const guard = spawn('/bin/sh', ['-c', 'read _; kill -9 "$1"', 'sh', String(child.pid)], {stdio: ['pipe', 'ignore', 'ignore'], detached: true});
    guard.on('error', () => {});
    guard.unref();
    (guard.stdin as Socket).unref();
    child.once('close', () => guard.kill());
  }

  /**
   * Windows can't stop a process. At the lowest priority it gets what no other wants, and that's
   * nothing while an edit keeps the processor busy.
   */
  private hold(): void {
    if (process.platform !== 'win32') {
      if (!this.isPaused) {
        this.child?.kill('SIGCONT');
      } else if (this.child) {
        this.stop(this.child);
      }
    } else if (this.child?.pid !== undefined) {
      const {PRIORITY_LOW, PRIORITY_NORMAL} = os.constants.priority;
      try {
        os.setPriority(this.child.pid, this.isPaused ? PRIORITY_LOW : PRIORITY_NORMAL);
      } catch {
        // It's done.
      }
    }
  }
}
