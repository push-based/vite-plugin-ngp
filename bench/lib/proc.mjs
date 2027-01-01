// Starting and stopping dev servers and builds, as whole process groups.

import {spawn} from 'node:child_process';
import {setTimeout as sleep} from 'node:timers/promises';

// Every timed command runs as it would on a developer's machine. GitHub's runners set CI=true,
// and the Angular CLI turns its persistent build cache off when it sees that, so a CLI restart
// there would be a second cold start. Custom webpack configs that set a filesystem cache also
// fail schema validation once Angular has chosen a memory cache.
//
// BENCH_NODE_OPTIONS reaches every timed command as NODE_OPTIONS, and not the harness itself. It's
// for questions about Node rather than about a tool, such as how much of a build's peak memory a
// smaller heap limit gives back (`--max-old-space-size=2048`). The result file records it.
const {CI: _ci, ...inherited} = process.env;
export const NODE_OPTIONS = process.env['BENCH_NODE_OPTIONS'] || null;
const ENV = {
  ...inherited,
  NG_CLI_ANALYTICS: 'false',
  NO_COLOR: '1',
  FORCE_COLOR: '0',
  BROWSER: 'none',
  ...(NODE_OPTIONS ? {NODE_OPTIONS} : {}),
};

/** Starts a long-running process in its own group, keeping the tail of its output. */
export function start({cmd, args, env = {}}, cwd) {
  const child = spawn(cmd, args, {cwd, env: {...ENV, ...env}, detached: true, stdio: ['ignore', 'pipe', 'pipe']});
  const lines = [];
  const stamped = []; // {at, text}, for waitForLine
  const waiters = new Set();
  const keep = (chunk) => {
    const at = Date.now();
    for (const line of chunk.toString().split('\n')) {
      if (!line.trim()) continue;
      lines.push(line);
      stamped.push({at, text: line});
      for (const w of waiters) w({at, text: line});
    }
    if (lines.length > 400) lines.splice(0, lines.length - 400);
    if (stamped.length > 5000) stamped.splice(0, stamped.length - 5000);
  };
  child.stdout.on('data', keep);
  child.stderr.on('data', keep);
  const exited = new Promise((resolve) => child.on('exit', (code, signal) => resolve({code, signal})));
  // 'exit' can come before the last of the output. 'close' comes after it.
  const closed = new Promise((resolve) => child.on('close', resolve));
  /** Resolves with the epoch time of the first output line matching `re` written at or after `since`. */
  const waitForLine = (re, since, timeoutMs) => {
    const hit = stamped.find((l) => l.at >= since && re.test(l.text));
    if (hit) return Promise.resolve(hit.at);
    return new Promise((resolve, reject) => {
      const w = (l) => {
        if (l.at >= since && re.test(l.text)) {
          waiters.delete(w);
          clearTimeout(timer);
          resolve(l.at);
        }
      };
      const timer = setTimeout(() => {
        waiters.delete(w);
        reject(new Error(`no output matching ${re} in ${timeoutMs} ms`));
      }, timeoutMs);
      waiters.add(w);
    });
  };
  return {child, lines, exited, closed, waitForLine, output: () => lines.join('\n')};
}

/** Stops a process started with start(), and everything it spawned. */
export async function stop(proc) {
  if (proc.child.exitCode !== null || proc.child.signalCode !== null) return;
  try {
    process.kill(-proc.child.pid, 'SIGTERM');
  } catch {}
  const done = await Promise.race([proc.exited.then(() => true), sleep(5000).then(() => false)]);
  if (!done) {
    try {
      process.kill(-proc.child.pid, 'SIGKILL');
    } catch {}
    await proc.exited;
  }
  // Workers can outlive the parent for a moment; give the port and the CPU back.
  await sleep(300);
}

/** Runs a process to completion. Returns wall time in ms, the exit code and output. */
export async function run(command, cwd, onStart = null) {
  const t0 = performance.now();
  const proc = start(command, cwd);
  onStart?.(proc);
  const {code} = await proc.exited;
  const ms = performance.now() - t0;
  // Not for long: a process it left behind may hold the pipe open.
  const waited = new AbortController();
  await Promise.race([proc.closed, sleep(5000, undefined, {signal: waited.signal}).catch(() => {})]);
  waited.abort();
  return {ms, code, output: proc.output()};
}

/** Polls a URL until it answers 200 with HTML. Resolves with the epoch time it did. */
export async function waitForHttp(url, proc, timeoutMs, rootTag = '<app-root') {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (proc.child.exitCode !== null) throw new Error(`server exited (${proc.child.exitCode}):\n${proc.output()}`);
    try {
      const res = await fetch(url, {signal: AbortSignal.timeout(timeoutMs)});
      const body = await res.text();
      if (res.ok && body.includes(rootTag)) return Date.now();
    } catch {}
    await sleep(20);
  }
  throw new Error(`no answer from ${url} in ${timeoutMs} ms:\n${proc.output()}`);
}
