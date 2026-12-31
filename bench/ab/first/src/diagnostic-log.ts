import * as fs from 'node:fs';
import * as path from 'node:path';
import type {NgpDiagnostic} from './ngp-api.js';
import {lineAndColumn} from './type-check-diagnostics.js';

/**
 * A compile diagnostic as a Vite log. `pos` is an offset into the module being transformed, so only
 * a diagnostic in that module may carry one. Vite's dev server, which Vitest runs, reads `pos`
 * against the module's code: for a diagnostic in an external template it pointed at the wrong
 * line, and one past the module's end threw, so even a warning failed the module. A diagnostic in
 * another file names its own location in the message instead, which `vite build` prints as well
 * (Rolldown replaces the log's `id` with the module's). Line and column come from `read`, the same
 * way the type-check maps its errors into a template.
 */
export async function diagnosticLog(
  d: NgpDiagnostic,
  file: string,
  root: string,
  read: (file: string) => Promise<string | undefined>,
): Promise<{message: string; id: string; pos?: number}> {
  // ngp leaves the code out of every message. Built from Angular 22.3.0-rc.0 or older, its
  // extended diagnostics (NG81xx) started with it, and `toolchain` can still load such a build.
  const message = d.messageText.startsWith(`NG${d.code}:`) ? d.messageText : `NG${d.code}: ${d.messageText}`;
  if (!d.filePath || d.filePath === file) {
    return {message, id: file, pos: d.span?.start};
  }
  let location = path.relative(root, d.filePath).split(path.sep).join('/');
  const start = d.span?.start;
  const text = start === undefined ? undefined : await read(d.filePath);
  if (start !== undefined && text !== undefined && start <= text.length) {
    const {line, column} = lineAndColumn(text, start);
    location += `:${line}:${column}`;
  }
  return {message: `${location}: ${message}`, id: d.filePath};
}

/**
 * Reads files for one module's diagnostics: each file once, however many diagnostics point into
 * it. Resolves to undefined for a file that can't be read.
 */
export function readEachOnce(): (file: string) => Promise<string | undefined> {
  const texts = new Map<string, Promise<string | undefined>>();
  return (file) => {
    let text = texts.get(file);
    if (!text) {
      text = fs.promises.readFile(file, 'utf8').catch(() => undefined);
      texts.set(file, text);
    }
    return text;
  };
}
