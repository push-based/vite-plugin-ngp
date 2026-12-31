// The `assets` option: files copied into the build and served by the dev server, the way
// angular.json's `assets` are. The patterns have the object form's fields, and what a pattern
// matches follows @angular/build's src/utils/resolve-assets.ts, read at 22.3.2: dot files match,
// `.gitkeep`, `.DS_Store` and `Thumbs.db` never do, symlinks are neither followed nor copied, an
// `ignore` entry leaves out the folder it names with everything below, and an `input` that isn't
// there copies nothing.
//
// The CLI matches with tinyglobby, which is Vite's dependency and not this package's, and Node's
// own `path.matchesGlob` doesn't match dot files. So the globs are matched here, a path segment at
// a time: `**`, `*`, `?`, `[abc]`, `[^abc]` and `{a,b}`, which picomatch reads the same way.

import * as fs from 'node:fs';
import * as path from 'node:path';
import type {Connect, Plugin} from 'vite';
import {EXTRACT_ENV} from './i18n.js';
import {seeTroubleshooting} from './troubleshooting.js';

/** One entry of angular.json's `assets`, in its object form, with the same fields. */
export interface AssetPattern {
  /** The files to copy, as a glob relative to `input`. */
  glob: string;
  /** The folder the glob starts in, relative to Vite's root, or absolute. */
  input: string;
  /** Where the files go, relative to the build's output folder and to the server's base. Default: its root. */
  output?: string;
  /** Globs, relative to `input`, of files to leave out. */
  ignore?: string[];
}

/** What the assets plugin shares with the other plugins. */
export interface AssetsApi {
  /** Whether the build copied this file, by its name in the bundle. */
  copied(fileName: string): boolean;
}

/** The names the CLI never copies, in any folder. */
const NEVER_COPIED = new Set(['.gitkeep', '.DS_Store', 'Thumbs.db']);

/** One path segment of a glob: a pattern for a name, or `**` for any number of folders. */
type Segment = RegExp | '**';

/** One alternative of a glob, after its braces are expanded. */
interface Alternative {
  segments: Segment[];
  /** `a/**` also matches `a` itself, as it does for picomatch, unless the segment before ends in `*`. */
  optionalTail: boolean;
}

export class Glob {
  private readonly alternatives: Alternative[];

  constructor(pattern: string) {
    this.alternatives = expandBraces(pattern).map(alternative);
  }

  /** Whether the glob matches this path, given as its segments. */
  matches(segments: string[]): boolean {
    return this.alternatives.some((a) => matchFrom(a.segments, 0, segments, 0, a.optionalTail));
  }

  /** Whether the glob can match a file below this folder. False lets a walk skip the folder. */
  reaches(folder: string[]): boolean {
    return this.alternatives.some(({segments}) => {
      for (let i = 0; i < folder.length; i++) {
        const segment = segments[i];
        if (segment === '**') {
          return true;
        }
        if (!segment?.test(folder[i]!)) {
          return false;
        }
      }
      return segments.length > folder.length;
    });
  }

  /** Whether the glob matches every file below this folder: it ends in `/**` and the rest names the folder. */
  holds(folder: string[]): boolean {
    return this.alternatives.some(({segments}) => segments.length > 1 && segments.at(-1) === '**' && matchFrom(segments.slice(0, -1), 0, folder, 0, false));
  }
}

function matchFrom(pattern: Segment[], p: number, segments: string[], s: number, optionalTail: boolean): boolean {
  for (; p < pattern.length; p++, s++) {
    const segment = pattern[p]!;
    if (segment === '**') {
      if (p === pattern.length - 1) {
        return s < segments.length || optionalTail;
      }
      for (let skip = s; skip <= segments.length; skip++) {
        if (matchFrom(pattern, p + 1, segments, skip, optionalTail)) {
          return true;
        }
      }
      return false;
    }
    if (s >= segments.length || !segment.test(segments[s]!)) {
      return false;
    }
  }
  return s === segments.length;
}

function alternative(pattern: string): Alternative {
  const names = splitOutside(pattern, '/').filter((name) => name !== '' && name !== '.');
  const segments: Segment[] = [];
  for (const name of names) {
    if (name === '**') {
      // `**/**` is `**`.
      if (segments.at(-1) !== '**') {
        segments.push('**');
      }
    } else {
      segments.push(new RegExp(`^${nameSource(name)}$`));
    }
  }
  // The name before the `**` the glob ends in, however many times it's written.
  const beforeTail = names.findLast((name) => name !== '**');
  const endsBelowName = segments.at(-1) === '**' && segments.length > 1 && segments.at(-2) !== '**';
  return {segments, optionalTail: endsBelowName && beforeTail !== undefined && !beforeTail.endsWith('*')};
}

/** One path segment of a glob as the source of a RegExp. */
function nameSource(name: string): string {
  let source = '';
  for (let i = 0; i < name.length; i++) {
    const char = name[i]!;
    if (char === '\\' && i + 1 < name.length) {
      source += escape(name[++i]!);
    } else if (char === '*') {
      // `**` inside a name is `*`.
      while (name[i + 1] === '*') {
        i++;
      }
      source += '[^/]*';
    } else if (char === '?') {
      source += '[^/]';
    } else if (char === '[') {
      const end = classEnd(name, i);
      if (end === -1) {
        source += '\\[';
      } else {
        const negated = name[i + 1] === '^';
        const members = name.slice(i + (negated ? 2 : 1), end).replace(/[\\\]^]/g, '\\$&');
        source += `[${negated ? '^' : ''}${members}]`;
        i = end;
      }
    } else {
      source += escape(char);
    }
  }
  return source;
}

/** The index of the `]` that closes the class opened at `start`, or -1. A `]` right after the opening is a member. */
function classEnd(text: string, start: number): number {
  let first = start + 1;
  if (text[first] === '^') {
    first++;
  }
  return text.indexOf(']', text[first] === ']' ? first + 1 : first);
}

function escape(char: string): string {
  return /[\\^$.*+?()[\]{}|/-]/.test(char) ? `\\${char}` : char;
}

/** `a{b,c}` to `ab` and `ac`, nested braces too. Braces with no comma are kept as written. */
function expandBraces(pattern: string): string[] {
  for (let open = 0; open < pattern.length; open++) {
    if (pattern[open] === '\\') {
      open++;
      continue;
    }
    if (pattern[open] === '[') {
      const end = classEnd(pattern, open);
      open = end === -1 ? open : end;
      continue;
    }
    if (pattern[open] !== '{') {
      continue;
    }
    const close = braceEnd(pattern, open);
    if (close === -1) {
      continue;
    }
    const choices = splitOutside(pattern.slice(open + 1, close), ',');
    if (choices.length < 2) {
      continue;
    }
    return choices.flatMap((choice) => expandBraces(pattern.slice(0, open) + choice + pattern.slice(close + 1)));
  }
  return [pattern];
}

function braceEnd(text: string, open: number): number {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === '\\') {
      i++;
    } else if (text[i] === '{') {
      depth++;
    } else if (text[i] === '}' && --depth === 0) {
      return i;
    }
  }
  return -1;
}

/** Splits at each `separator` that isn't escaped, in braces or in a character class. */
function splitOutside(text: string, separator: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === '\\') {
      i++;
    } else if (char === '[') {
      const end = classEnd(text, i);
      i = end === -1 ? i : end;
    } else if (char === '{') {
      depth++;
    } else if (char === '}') {
      depth = Math.max(0, depth - 1);
    } else if (char === separator && depth === 0) {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(text.slice(start));
  return parts;
}

/**
 * An `ignore` entry as the globs the CLI turns it into (`normalizeIgnorePattern`): `drafts` leaves
 * out a file of that name and a folder of that name with everything below.
 */
function ignoreGlobs(pattern: string): Glob[] {
  if (!pattern) {
    return [];
  }
  const posix = path.posix.normalize(pattern.replaceAll('\\', '/'));
  const normalized = posix.length > 1 && posix.endsWith('/') ? posix.slice(0, -1) : posix;
  if (!normalized.endsWith('*')) {
    return [new Glob(`${normalized}/**`)];
  }
  if (normalized === '**' || normalized.endsWith('/**')) {
    return [new Glob(normalized)];
  }
  return [new Glob(normalized), new Glob(`${normalized}/**`)];
}

/** `/assets/` and `assets` to `assets`, and the output's root to the empty string. */
function outputFolder(output: string): string {
  const normalized = path.posix.normalize(output.replaceAll('\\', '/')).replace(/^\/+|\/+$/g, '');
  return normalized === '.' ? '' : normalized;
}

/**
 * Checks the `assets` option when `ngp()` is called. The message says how to write an entry,
 * because the commonest wrong one is angular.json's string form pasted in as it is.
 */
export function validateAssets(assets: unknown): asserts assets is AssetPattern[] | undefined {
  if (assets === undefined) {
    return;
  }
  const fail = (what: string, value: unknown, hint = ''): never => {
    throw new Error(`[vite-plugin-ngp] ${what}, not ${JSON.stringify(value)}${hint}` + seeTroubleshooting('invalid-option'));
  };
  if (!Array.isArray(assets)) {
    fail('assets must be an array of {glob, input, output} objects', assets);
  }
  for (const [i, entry] of (assets as unknown[]).entries()) {
    const name = `assets[${i}]`;
    if (typeof entry === 'string') {
      fail(
        `${name} must be an object`,
        entry,
        `. Write a folder as {glob: '**/*', input: 'src/assets', output: 'assets'} and a file as {glob: 'favicon.ico', input: 'src'}`,
      );
    }
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      fail(`${name} must be an object with glob and input`, entry);
    }
    const pattern = entry as Record<string, unknown>;
    for (const field of ['glob', 'input'] as const) {
      if (typeof pattern[field] !== 'string' || pattern[field] === '') {
        fail(`${name}.${field} must be a string`, pattern[field], `. An entry is {glob: '**/*', input: 'src/assets', output: 'assets'}`);
      }
    }
    const glob = pattern['glob'] as string;
    if (glob.startsWith('!') || /[?*+@!]\(/.test(glob)) {
      fail(`${name}.glob must be made of **, *, ?, [abc] and {a,b}`, glob, '. Leave files out with ignore');
    }
    if (glob.split(/[\\/]/).includes('..')) {
      fail(`${name}.glob must stay inside input`, glob, '. Point input at the folder the files are in');
    }
    if (pattern['output'] !== undefined && typeof pattern['output'] !== 'string') {
      fail(`${name}.output must be a string`, pattern['output']);
    }
    if (typeof pattern['output'] === 'string' && outputFolder(pattern['output']).split('/').includes('..')) {
      fail(`${name}.output must be a folder inside the build's output`, pattern['output']);
    }
    if (pattern['ignore'] !== undefined && !(Array.isArray(pattern['ignore']) && pattern['ignore'].every((g) => typeof g === 'string'))) {
      fail(`${name}.ignore must be an array of globs`, pattern['ignore']);
    }
    if (pattern['followSymlinks']) {
      fail(`${name}.followSymlinks must be left out: the plugin never follows a symlink below input`, pattern['followSymlinks']);
    }
  }
}

/** A pattern once Vite's root is known. */
interface ResolvedPattern {
  /** As written, for messages. */
  written: string;
  /** Absolute. */
  input: string;
  /** With `/` between folders and none at either end. Empty for the output's root. */
  output: string;
  glob: Glob;
  ignore: Glob[];
}

function resolvePatterns(patterns: AssetPattern[], root: string): ResolvedPattern[] {
  return patterns.map((pattern) => ({
    written: pattern.input,
    input: path.resolve(root, pattern.input),
    output: outputFolder(pattern.output ?? ''),
    glob: new Glob(pattern.glob),
    ignore: (pattern.ignore ?? []).flatMap(ignoreGlobs),
  }));
}

/** Whether a pattern takes this file, given as its path below `input`. */
function takes(pattern: ResolvedPattern, segments: string[]): boolean {
  return !NEVER_COPIED.has(segments.at(-1)!) && pattern.glob.matches(segments) && !pattern.ignore.some((glob) => glob.matches(segments));
}

/**
 * Every file the patterns copy, as output path to source file. A later pattern's file replaces an
 * earlier one's at the same output path. `missing` gets each pattern whose `input` isn't a folder.
 */
export function listAssets(patterns: ResolvedPattern[], missing: ResolvedPattern[] = []): Map<string, string> {
  const files = new Map<string, string>();
  for (const pattern of patterns) {
    if (!fs.statSync(pattern.input, {throwIfNoEntry: false})?.isDirectory()) {
      missing.push(pattern);
      continue;
    }
    const walk = (folder: string[]) => {
      const directory = path.join(pattern.input, ...folder);
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(directory, {withFileTypes: true});
      } catch {
        return;
      }
      // By name, so the order doesn't depend on the disk.
      for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
        const segments = [...folder, entry.name];
        // A symlink is neither: the CLI doesn't follow one unless `followSymlinks` is set.
        if (entry.isDirectory()) {
          if (pattern.glob.reaches(segments) && !pattern.ignore.some((glob) => glob.holds(segments))) {
            walk(segments);
          }
        } else if (entry.isFile() && takes(pattern, segments)) {
          files.set(path.posix.join(pattern.output, ...segments), path.join(directory, entry.name));
        }
      }
    };
    walk([]);
  }
  return files;
}

/**
 * The file a dev-server request is for, or null. Looked up on every request, so a file added
 * while the server runs is served. The later pattern wins, as in a build.
 *
 * @param url The request's URL: path and query.
 * @param base Vite's `base`, which ends in `/`.
 */
export function assetForRequest(url: string, base: string, patterns: ResolvedPattern[]): {file: string; size: number} | null {
  const end = url.search(/[?#]/);
  // `?import` marks a module import, which is Vite's to transform.
  if (end !== -1 && /[?&]import(?:[&=]|$)/.test(url.slice(end))) {
    return null;
  }
  let pathname: string;
  try {
    pathname = decodeURIComponent(end === -1 ? url : url.slice(0, end));
  } catch {
    return null;
  }
  if (!pathname.startsWith(base) || pathname.includes('\0')) {
    return null;
  }
  const requested = pathname.slice(base.length);
  for (const pattern of patterns.toReversed()) {
    const prefix = pattern.output === '' ? '' : `${pattern.output}/`;
    if (!requested.startsWith(prefix)) {
      continue;
    }
    const segments = requested.slice(prefix.length).split('/');
    // After decoding, so `%2e%2e` is refused too. A backslash is a separator on Windows.
    if (segments.some((s) => s === '' || s === '.' || s === '..' || (path.sep === '\\' && s.includes('\\'))) || !takes(pattern, segments)) {
      continue;
    }
    try {
      // The real path is the one asked for only when nothing below `input` is a symlink, which a
      // build doesn't copy, and when the name is spelled as on disk, which matters on a disk that
      // ignores case: the built file answers to one spelling.
      const real = fs.realpathSync.native(path.join(pattern.input, ...segments));
      if (real.normalize('NFC') !== path.join(fs.realpathSync.native(pattern.input), ...segments).normalize('NFC')) {
        continue;
      }
      const stat = fs.statSync(real);
      if (stat.isFile()) {
        return {file: real, size: stat.size};
      }
    } catch {
      // Not there.
    }
  }
  return null;
}

/** The types a web app usually copies. Anything else is `application/octet-stream`. */
const CONTENT_TYPES: Record<string, string> = {
  html: 'text/html; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  mjs: 'text/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8',
  json: 'application/json; charset=utf-8',
  map: 'application/json; charset=utf-8',
  webmanifest: 'application/manifest+json; charset=utf-8',
  txt: 'text/plain; charset=utf-8',
  xml: 'text/xml; charset=utf-8',
  csv: 'text/csv; charset=utf-8',
  svg: 'image/svg+xml',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  ico: 'image/x-icon',
  woff: 'font/woff',
  woff2: 'font/woff2',
  ttf: 'font/ttf',
  otf: 'font/otf',
  eot: 'application/vnd.ms-fontobject',
  pdf: 'application/pdf',
  wasm: 'application/wasm',
  mp4: 'video/mp4',
  webm: 'video/webm',
  mp3: 'audio/mpeg',
  ogg: 'audio/ogg',
  wav: 'audio/wav',
};

export function contentType(file: string): string {
  return CONTENT_TYPES[path.extname(file).slice(1).toLowerCase()] ?? 'application/octet-stream';
}

/**
 * The part of a file a `Range` header asks for: one range of bytes, which is what a `<video>`
 * asks for and Safari won't play without. Null for a header that isn't one, which gets the whole
 * file, and `'unsatisfiable'` for one past the file's end.
 */
function byteRange(header: string | undefined, size: number): {start: number; end: number} | 'unsatisfiable' | null {
  const match = header === undefined ? null : /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match || (match[1] === '' && match[2] === '')) {
    return null;
  }
  // `-500` is the last 500 bytes.
  const start = match[1] === '' ? Math.max(0, size - Number(match[2])) : Number(match[1]);
  const end = match[1] === '' || match[2] === '' ? size - 1 : Math.min(Number(match[2]), size - 1);
  return start > end || start >= size ? 'unsatisfiable' : {start, end};
}

function assetsMiddleware(base: string, patterns: ResolvedPattern[], headers: Record<string, unknown> | undefined): Connect.NextHandleFunction {
  return function ngpAssetsMiddleware(req, res, next) {
    if ((req.method !== 'GET' && req.method !== 'HEAD') || !req.url) {
      return next();
    }
    const asset = assetForRequest(req.url, base, patterns);
    if (!asset) {
      return next();
    }
    // `server.headers`, as Vite's own static middlewares send them.
    for (const [name, value] of Object.entries(headers ?? {})) {
      if (value !== undefined) {
        res.setHeader(name, value as string | number | string[]);
      }
    }
    res.setHeader('Content-Type', contentType(asset.file));
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Accept-Ranges', 'bytes');
    const range = byteRange(req.headers.range, asset.size);
    if (range === 'unsatisfiable') {
      res.statusCode = 416;
      res.setHeader('Content-Range', `bytes */${asset.size}`);
      res.end();
      return;
    }
    if (range) {
      res.statusCode = 206;
      res.setHeader('Content-Range', `bytes ${range.start}-${range.end}/${asset.size}`);
    }
    res.setHeader('Content-Length', range ? range.end - range.start + 1 : asset.size);
    if (req.method === 'HEAD' || asset.size === 0) {
      res.end();
      return;
    }
    // The file can go between the lookup and the read: end the response rather than hang it.
    fs.createReadStream(asset.file, range ?? {})
      .on('error', () => res.destroy())
      .pipe(res);
  };
}

/**
 * Copies the files `assets` names into the browser build, and serves them in the dev server from
 * where they are.
 *
 * In a build they're emitted into the bundle, in `generateBundle`, after every other plugin's
 * (`order: 'post'`). That is after the budgets plugin has measured the bundle, so a copied `.js`
 * or `.css` counts toward no budget, as it doesn't for the CLI, whose budgets are checked before
 * it resolves the assets. It's also after Vite has emitted index.html, so the hook sees every
 * file the build writes and never replaces one. And this plugin comes before the i18n plugin,
 * whose own `post` hook then writes each copied file into every locale's folder, as
 * `ng build --localize` does.
 */
export function assetsPlugin(assets: AssetPattern[]): Plugin<AssetsApi> & {api: AssetsApi} {
  let patterns: ResolvedPattern[] = [];
  let copied = new Set<string>();
  const warnMissing = (missing: ResolvedPattern[], warn: (message: string) => void) => {
    for (const pattern of missing) {
      warn(
        `[vite-plugin-ngp] assets: input ${JSON.stringify(pattern.written)} is not a folder (${pattern.input}), so nothing is copied from it. A relative input starts at Vite's root.` +
          seeTroubleshooting('assets-input-missing'),
      );
    }
  };
  return {
    name: 'vite-plugin-ngp:assets',
    // Not while extracting i18n messages: that build writes nothing.
    apply: () => process.env[EXTRACT_ENV] !== '1',
    applyToEnvironment: (environment) => environment.config.consumer === 'client',
    api: {copied: (fileName) => copied.has(fileName)},

    configResolved(config) {
      patterns = resolvePatterns(assets, config.root);
    },

    configureServer(server) {
      warnMissing(
        patterns.filter((p) => !fs.statSync(p.input, {throwIfNoEntry: false})?.isDirectory()),
        (message) => server.config.logger.warn(message),
      );
      // Ahead of Vite's own middlewares, so a copied `.js` or `.css` is served as it is on disk
      // and not transformed as a module of the app.
      server.middlewares.use(assetsMiddleware(server.config.base, patterns, server.config.server.headers));
    },

    generateBundle: {
      order: 'post',
      async handler(_options, bundle) {
        const logger = this.environment.logger;
        const missing: ResolvedPattern[] = [];
        const files = listAssets(patterns, missing);
        warnMissing(missing, (message) => logger.warn(message));
        copied = new Set();
        for (const [fileName, file] of files) {
          if (bundle[fileName]) {
            logger.warn(
              `[vite-plugin-ngp] assets: ${path.relative(this.environment.config.root, file)} is not copied to ${fileName}, which the build writes itself.` +
                seeTroubleshooting('assets-not-copied'),
            );
            continue;
          }
          this.emitFile({type: 'asset', fileName, source: await fs.promises.readFile(file)});
          copied.add(fileName);
        }
      },
    },
  };
}
