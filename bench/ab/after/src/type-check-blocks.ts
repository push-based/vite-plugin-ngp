// Where type-check blocks go: all of them in one folder, whatever folders the app has.
//
// ngp writes a block as if it stood next to its component, so it imports the component from
// './app'. Blocks used to be laid out like the app, with their folder in `rootDirs`, for those
// imports to lead anywhere. An app of 9,300 components then had 22,900 folders of blocks to make and
// for the checker to look through. With absolute paths in the imports a block can be anywhere.

import {createHash} from 'node:crypto';
import {mkdirSync, writeFileSync} from 'node:fs';
import * as path from 'node:path';
import {parseSync} from 'vite';

/** The block's file for a component file. Only this and its text tell where it came from. */
export function blockPathIn(dir: string, file: string): string {
  const hash = createHash('sha256').update(path.resolve(file)).digest('hex').slice(0, 16);
  return path.join(dir, `${path.basename(file).replace(/\.[cm]?ts$/, '')}.${hash}.ngtypecheck.ts`);
}

/** An import that ngp adds, on a line of its own. */
const ADDED = /^(import \* as \w+ from )'(\.\.?\/[^'\\\n]*)';$/gm;
/** A string that may be another relative import. Most are links in a template, and the parser tells. */
const MAYBE = /['"`]\.\.?(?:\/|['"`])/;

/**
 * `block`, with each relative import as an absolute one, as seen from its component `file`. A block
 * that has to repeat the component's own source has that source's imports too, in any form.
 */
export function withAbsoluteImports(block: string, file: string): string {
  const folder = path.dirname(file);
  const added = block.replace(ADDED, (_, start: string, specifier: string) => `${start}${absolute(folder, specifier)};`);
  if (!MAYBE.test(added)) {
    return added;
  }
  const found: {start: number; end: number; value: string}[] = [];
  collect(parseSync('block.ts', added, {lang: 'ts', sourceType: 'module'}).program, found);
  let text = added;
  for (const {start, end, value} of found.sort((a, b) => b.start - a.start)) {
    text = text.slice(0, start) + absolute(folder, value) + text.slice(end);
  }
  return text;
}

/** Writes a file. */
export type Write = (file: string, text: string) => void;

/** Writes a block, and its folder if that's not there yet. */
export function writeBlock(blockPath: string, block: string): void {
  try {
    writeFileSync(blockPath, block);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw error;
    }
    mkdirSync(path.dirname(blockPath), {recursive: true});
    writeFileSync(blockPath, block);
  }
}

/** The specifier as a string literal. A folder ends in `/`, or a file of its name would win. */
function absolute(folder: string, specifier: string): string {
  const target = path.join(folder, specifier).split(path.sep).join('/');
  return JSON.stringify(/(?:^|\/)\.\.?$/.test(specifier) ? `${target}/` : target);
}

/** The key of the module specifier in each kind of node that has one. */
const SPECIFIER: Record<string, string> = {
  ImportDeclaration: 'source',
  ExportNamedDeclaration: 'source',
  ExportAllDeclaration: 'source',
  ImportExpression: 'source',
  TSImportType: 'source',
  TSExternalModuleReference: 'expression',
  TSModuleDeclaration: 'id',
};

function collect(node: unknown, found: {start: number; end: number; value: string}[]): void {
  if (Array.isArray(node)) {
    node.forEach((child) => collect(child, found));
    return;
  }
  if (typeof node !== 'object' || node === null) {
    return;
  }
  const {type} = node as {type?: string};
  const specifier = type && SPECIFIER[type] && (node as Record<string, {type?: string; start: number; end: number; value?: unknown} | null>)[SPECIFIER[type]];
  if (specifier && specifier.type === 'Literal' && typeof specifier.value === 'string' && /^\.\.?(?:\/|$)/.test(specifier.value)) {
    found.push({start: specifier.start, end: specifier.end, value: specifier.value});
  }
  Object.values(node).forEach((child) => collect(child, found));
}
