// The page the benchmark edits, and the edits: a mark in its template, and one its class holds.
import * as fs from 'node:fs';
import * as path from 'node:path';

const PAGE = 'libs/shell/start/src/lib/start-page/start-page';
/** Holds once the page has rendered. */
export const GATE = `() => document.querySelector('h1')?.textContent.includes('every marketplace')`;

const originals = new Map();

function replaceOnce(text, from, to) {
  if (text.split(from).length !== 2) throw new Error(`expected one ${JSON.stringify(from)} in the start page`);
  return text.replace(from, () => to);
}

/** Writes only the file whose mark changed, so a server sees one edit. */
export function edit(root, {template, code}) {
  const write = (extension, from, to) => {
    const file = path.join(root, PAGE + extension);
    if (!originals.has(file)) originals.set(file, fs.readFileSync(file, 'utf8'));
    const text = replaceOnce(originals.get(file), from, to);
    if (fs.readFileSync(file, 'utf8') !== text) fs.writeFileSync(file, text);
  };
  write('.html', '<main>', `<main><p>bench-mark-${template}</p><p>{{ mark }}</p>`);
  write('.ts', '  private readonly api', `  protected readonly mark = 'bench-mark-${code}';\n  private readonly api`);
}

export function restore() {
  for (const [file, text] of originals) fs.writeFileSync(file, text);
  originals.clear();
}
process.on('exit', restore);
