import {createHash} from 'node:crypto';
import * as fs from 'node:fs/promises';
import {createRequire} from 'node:module';
import * as path from 'node:path';
import MagicString from 'magic-string';
import {normalizePath, preprocessCSS, type EnvironmentModuleNode, type Plugin, type ResolvedConfig} from 'vite';
import type {InlineStyle, InlineStylePreprocessor, NgpCompiler} from './compiler.js';

// Component stylesheets (`styleUrl`, `styleUrls`, `<link rel="stylesheet">` in a template) go
// through Vite's CSS pipeline, so preprocessors, PostCSS and `url()` rewriting all apply.
//
// ngp compiles with `externalRuntimeStyles`, which leaves stylesheets out of the component and
// emits `ɵɵExternalStylesFeature(['/absolute/path.scss'])` instead. What happens next depends on
// the command:
//
// - Dev server: the paths become flat names Vite serves (`card.ngp-1a2b3c4d.css`). Angular's
//   runtime adds a <link> per stylesheet and appends `?ngcomp=<encapsulation id>&e=<encapsulation>`,
//   the Angular CLI's protocol. This plugin scopes the compiled CSS to that id, and a style edit
//   reloads the <link> in place.
// - Build, and Vitest: each stylesheet is imported as a CSS string (`?inline`), scoped with a
//   placeholder for emulated encapsulation, and prepended to the component's `styles`. The bundle
//   has no extra requests, like ngp's own output without externalRuntimeStyles.
//
// Inline `styles` never leave the component: ngp scopes them and prints them into its code.
// `inlineStylePreprocessor` compiles each one first, with the same Vite pipeline called as a
// function, in the language `inlineStyleLanguage` names. Only plain CSS with
// `processInlineCss: false` skips it, and ships as written.

/** The file extensions Vite's CSS pipeline handles. Matches Vite's own CSS_LANGS_RE. */
const CSS_LANGS = /\.(?:css|less|sass|scss|styl|stylus|pcss|postcss|sss)(?:$|\?)/;
const TS_MODULE = /\.[cm]?ts$/;
const FEATURE = 'ɵɵExternalStylesFeature';
/** `ɵɵExternalStylesFeature(['/a.scss', '/[b].css'])`, with ngp's or oxc's quoting. */
const FEATURE_CALL = /ɵɵExternalStylesFeature\(\s*\[((?:[\s,]|'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*")*)\]\s*\)/y;
/** The `i0.` in front of one. */
const NAMESPACE = /[\w$]+\.$/;
const STRING_LITERAL = /(['"])((?:\\.|(?!\1)[^\\])*)\1/g;
/** ngp writes every character that isn't ASCII as one of these. */
const ESCAPE = /\\(?:u\{([\da-fA-F]+)\}|u([\da-fA-F]{4})|x([\da-fA-F]{2})|([^]))/g;
const ESCAPED_CONTROL: Record<string, string> = {b: '\b', f: '\f', n: '\n', r: '\r', t: '\t', v: '\v', 0: '\0'};
const DEFINE_COMPONENT = /ɵɵdefineComponent\(\s*\{\s*type:\s*([\w$]+)/g;
/** The ids Angular's runtime puts in `ngcomp`: `<app id>-c<hash>`. Same check as the CLI's. */
const COMPONENT_ID = /^[_.\-\p{Letter}\d]+-c\d+$/u;
/** Set on build imports of emulated-encapsulation stylesheets. */
const SCOPED_QUERY = 'ngp-scoped';
/**
 * Stands in for the component id in build output. Angular's own placeholder, `%COMP%`, isn't valid
 * CSS, and Vite's minifier rejects it, so the feature swaps this one for it at runtime.
 */
const ID_PLACEHOLDER = '__ngpcomp__';
/** A dev stylesheet name, `<basename>.ngp-<hash>.<ext>`, as the last segment of a request path. */
const STYLESHEET_NAME = /\/([^/?]+\.ngp-[0-9a-f]{8}\.\w+)(\?.*)?$/;
/**
 * Imported by every component module with external stylesheets in the dev server's browser
 * environment. Reloads component <link>s on a style edit.
 */
export const CLIENT_ID = '/@ng/styles-hmr';
const RESOLVED_CLIENT_ID = '\0ngp:styles-hmr';
const STYLE_UPDATE_EVENT = 'angular:stylesheet-update';
const VIEW_ENCAPSULATION_EMULATED = 0;

export interface StylesPluginContext {
  getCompiler(consumer: 'client' | 'server'): Promise<Pick<NgpCompiler, 'encapsulations'>>;
  /** Whether component HMR is on, which also turns on style HMR. */
  hmr(): boolean;
  /**
   * Whether stylesheets are served as <link>s: in the dev server, but not under Vitest, where
   * nothing would load them. Otherwise they're inlined, as in builds.
   */
  linkStyles(): boolean;
  /** Whether anything reads this build's source maps. */
  sourceMaps(): boolean;
  /** Scopes CSS to a component id. Default: Angular's own. */
  encapsulateStyle?: EncapsulateStyle;
  /**
   * `make()`, or what it returned for the same key in this build, for work the browser and server
   * bundles both need done.
   */
  once<T>(consumer: 'client' | 'server', key: string, make: () => T): T;
}

export function stylesPlugin(context: StylesPluginContext): Plugin {
  let config: ResolvedConfig;

  return {
    name: 'vite-plugin-ngp:styles',

    configResolved(resolved) {
      config = resolved;
    },

    resolveId: {
      // Before Vite's resolver, which would look for the name in the root directory.
      order: 'pre',
      handler(id) {
        if (id === CLIENT_ID) {
          return RESOLVED_CLIENT_ID;
        }
        const file = stylesheetFile(id);
        return file ? file + (STYLESHEET_NAME.exec(id)![2] ?? '') : undefined;
      },
    },

    load(id) {
      return id === RESOLVED_CLIENT_ID ? CLIENT_CODE : undefined;
    },

    // A normal-order plugin, so this runs after `vite:css`, which has compiled SCSS and run PostCSS
    // by then. `vite:css-post` hasn't wrapped the CSS in JavaScript yet, so this sees plain CSS.
    transform: {
      filter: {id: {include: CSS_LANGS, exclude: /\/node_modules\//}},
      handler(code, id) {
        const query = id.split('?', 2)[1] ?? '';
        const css = context.once(this.environment.config.consumer, `scoped\0${query}\0${code}`, () => scopeStylesheet(code, new URLSearchParams(query), context.encapsulateStyle));
        return css === null ? null : {code: css, map: null};
      },
    },

    // An edit to a component stylesheet, or to a partial it imports, reloads its <link>s instead of
    // the page. Vite's own `css-update` can't do this: its client drops the query, `ngcomp`
    // included, and updates only the first matching <link>.
    hotUpdate({type, modules, timestamp}) {
      // A deleted stylesheet is left to Vite, which reloads, so the page shows what's missing.
      if (!context.hmr() || type === 'delete' || this.environment.name !== 'client' || modules.length === 0) {
        return;
      }
      const stylesheets = new Set<EnvironmentModuleNode>();
      const seen = new Set<EnvironmentModuleNode>();
      const visit = (mod: EnvironmentModuleNode) => {
        if (seen.has(mod)) {
          return;
        }
        seen.add(mod);
        if (isComponentStylesheet(mod)) {
          stylesheets.add(mod);
        }
        mod.importers.forEach(visit);
      };
      modules.forEach(visit);
      if (stylesheets.size === 0) {
        return;
      }
      const names = new Set<string>();
      for (const mod of stylesheets) {
        this.environment.moduleGraph.invalidateModule(mod, new Set(), timestamp, true);
        names.add(mod.url.split('?')[0]!.split('/').pop()!);
      }
      this.environment.hot.send({type: 'custom', event: STYLE_UPDATE_EVENT, data: {names: [...names], timestamp}});
      config.logger.info(`hmr update ${[...names].join(', ')}`, {timestamp: true});
      // Everything else, a global stylesheet importing the same partial for one, Vite handles.
      return modules.filter((mod) => !onlyReachesComponentStylesheets(mod));
    },
  };
}

/**
 * Points each component at its stylesheets in a build, and under Vitest: at an import of each one's
 * CSS. A build that compiles its program ahead has done it by then, unless it has source maps.
 */
export function stylesheetImportsPlugin(context: StylesPluginContext): Plugin {
  return {
    name: 'vite-plugin-ngp:stylesheet-imports',
    // In the dev server the compiler's own transform has put the URLs in.
    applyToEnvironment: () => !context.linkStyles(),
    // A normal-order plugin, so this runs after Vite's oxc transform.
    transform: {
      filter: {id: {include: TS_MODULE, exclude: /\/node_modules\//}, code: FEATURE},
      async handler(code, id) {
        const ngp = await context.getCompiler(this.environment.config.consumer);
        return inlineStylesheets(code, await ngp.encapsulations(id.split('?', 1)[0]!), context.sourceMaps());
      },
    },
  };
}

/** What `inlineStyleLanguage` takes: the Angular CLI's list. */
export const INLINE_STYLE_LANGUAGES = ['css', 'scss', 'sass', 'less'] as const;
export type InlineStyleLanguage = (typeof INLINE_STYLE_LANGUAGES)[number];

interface CompiledInlineStyle {
  css: string;
  /** The files the style read, as Vite writes paths: the form `hotUpdate` reports a change in. */
  dependencies: string[];
  /** Each dependency's size and when it was last written, to tell a later edit by. */
  written: {at: number; size: number}[];
  /** When the compile started. A dependency written since may have been read before the write. */
  started: number;
}

/**
 * Compiles inline styles in `language` with Vite's `preprocessCSS`: the preprocessor, unless the
 * language is `'css'`, then `@import` inlining and the app's PostCSS config, under Vite's `css`
 * options, as for a `styleUrl` file. It isn't a module, so no plugin's `transform` sees it, and
 * `url()`s stay as written, as they do in a plain inline style.
 *
 * The style is compiled as a file next to the component, so a relative `@use` resolves from the
 * component's folder, as under `ng build`.
 *
 * Each style's last result is kept, and reused while the style's text and every file it read
 * are unchanged: the browser's compiler and the server's ask for the same style, and so does every
 * HMR update of its component.
 */
export function inlineStylePreprocessor(config: ResolvedConfig, language: InlineStyleLanguage): InlineStylePreprocessor {
  const last = new Map<string, {css: string; result: Promise<CompiledInlineStyle>}>();

  const written = (files: string[]) =>
    Promise.all(files.map((file) => fs.stat(file).then((stat) => ({at: stat.mtimeMs, size: stat.size}), () => ({at: -1, size: -1}))));

  async function compile(style: InlineStyle): Promise<CompiledInlineStyle> {
    const started = Date.now();
    try {
      const result = await preprocessCSS(style.css, `${style.file}.inline-${style.index + 1}.${language}`, config);
      const dependencies = [...(result.deps ?? [])].map(normalizePath);
      return {css: result.code, dependencies, written: await written(dependencies), started};
    } catch (error) {
      const where = `${path.relative(config.root, style.file).split(path.sep).join('/')} (${style.className} inline style ${style.index + 1})`;
      throw new Error(`[vite-plugin-ngp] ${where}: ${error instanceof Error ? error.message : String(error)}`, {cause: error});
    }
  }

  return async (style) => {
    const key = `${style.file}\0${style.className}\0${style.index}`;
    const kept = last.get(key);
    if (kept?.css === style.css) {
      const result = await kept.result.catch(() => null);
      const now = result && (await written(result.dependencies));
      if (result && now!.every(({at, size}, i) => at === result.written[i]!.at && size === result.written[i]!.size && at < result.started)) {
        return result;
      }
    }
    const result = compile(style);
    last.set(key, {css: style.css, result});
    return result;
  };
}

/** Every dev stylesheet name handed out, and the file it stands for. */
const stylesheetFiles = new Map<string, string>();

/**
 * The name a stylesheet is served under in dev: `<basename>.ngp-<hash of its path>.<ext>`, with no
 * directory. Angular adopts server-rendered <link>s by the part of their URL after the last slash,
 * so a URL with directories in it is never matched, and every link is added a second time. The
 * Angular CLI uses flat names for the same reason. The browser resolves the name against the page,
 * so a request can arrive under any directory, and `resolveId` maps it back by name alone.
 */
export function stylesheetName(file: string): string {
  const ext = path.extname(file);
  const hash = createHash('sha256').update(file).digest('hex').slice(0, 8);
  const name = `${path.basename(file, ext)}.ngp-${hash}${ext}`;
  stylesheetFiles.set(name, file);
  return name;
}

/** The file a request for a dev stylesheet is for, whatever directory the browser resolved its name in. */
export function stylesheetFile(url: string): string | undefined {
  const match = STYLESHEET_NAME.exec(url);
  return match ? stylesheetFiles.get(match[1]!) : undefined;
}

/**
 * The URL a component asks for a dev stylesheet at, as a JavaScript expression. It's the flat name,
 * which the browser resolves against the page, in every setup but one: Vite's `server.origin` is
 * set, and the page in the browser is on another origin, as a browser extension's pages are. There
 * the name would resolve to a host that doesn't serve it, so the URL is `server.origin` + `base` +
 * name, what Vite gives its own asset URLs. Only the browser knows the page's origin, so the
 * choice is made there. A page on the dev server's origin has to keep the bare name, because
 * Angular only adopts server-rendered <link>s under that, and for the same reason the server
 * always renders the bare name.
 */
export function devStylesheetUrl(
  config: {base: string; server: {origin?: string}},
  consumer: 'client' | 'server',
): (file: string) => string {
  const origin = config.server.origin?.replace(/\/$/, '');
  if (!origin || consumer === 'server') {
    return (file) => JSON.stringify(stylesheetName(file));
  }
  const prefix = origin + config.base.replace(/\/?$/, '/');
  return (file) => {
    const name = stylesheetName(file);
    return `(globalThis.location?.origin === ${JSON.stringify(origin)} ? ${JSON.stringify(name)} : ${JSON.stringify(prefix + name)})`;
  };
}

type EncapsulateStyle = (css: string, componentId: string) => string;

/** Loaded by the first stylesheet: `@angular/compiler` is 50 MB that full-send does without. */
export const angularEncapsulateStyle: EncapsulateStyle = (css, componentId) =>
  (createRequire(import.meta.url)('@angular/compiler') as typeof import('@angular/compiler')).encapsulateStyle(css, componentId);

/**
 * Scopes a compiled stylesheet for its component, or returns null to leave it alone. Dev
 * requests carry the runtime's `ngcomp` id, which is empty for `None` and `ShadowDom`. Build
 * imports of emulated stylesheets carry `ngp-scoped`, and get a placeholder id.
 */
export function scopeStylesheet(css: string, params: URLSearchParams, encapsulateStyle: EncapsulateStyle = angularEncapsulateStyle): string | null {
  if (params.has(SCOPED_QUERY)) {
    return encapsulateStyle(css, ID_PLACEHOLDER);
  }
  const componentId = params.get('ngcomp');
  if (!componentId) {
    return null;
  }
  if (!COMPONENT_ID.test(componentId)) {
    throw new Error(`vite-plugin-ngp: invalid component stylesheet id ${JSON.stringify(componentId)}`);
  }
  return encapsulateStyle(css, componentId);
}

/**
 * Dev: replaces the absolute paths in every ɵɵExternalStylesFeature call with the URLs they're
 * served at, each the expression `urlFor` returns, and imports the client that reloads them if
 * `hasClient`. `files` are the paths it found. `map` is the code's source map as JSON, which only has to move a few columns: with a
 * map of this step's own, Vite would have one more to combine for every component of a page.
 */
export function rewriteToUrls(code: string, map: string, urlFor: (file: string) => string, hasClient = false): {code: string; map: string; files: string[]} {
  const paths = findFeatureCalls(code).flatMap((call) => call.paths);
  if (paths.length === 0) {
    return {code, map, files: []};
  }
  const moves: Move[] = [];
  let output = hasClient ? `import ${JSON.stringify(CLIENT_ID)};\n` : '';
  let [copied, line, lineStart] = [0, 0, 0];
  for (const {start, end, value} of paths) {
    const url = urlFor(value);
    output += code.slice(copied, start) + url;
    copied = end;
    for (let next = code.indexOf('\n', lineStart); next !== -1 && next < start; next = code.indexOf('\n', lineStart)) {
      line++;
      lineStart = next + 1;
    }
    moves.push({line, start: start - lineStart, end: end - lineStart, by: url.length - (end - start)});
  }
  // No quote in a JSON string is without its backslash, so this is the property and nothing in a source.
  const mappings = map.lastIndexOf(MAPPINGS) + MAPPINGS.length;
  const mappingsEnd = map.indexOf('"', mappings);
  return {
    code: output + code.slice(copied),
    map: map && map.slice(0, mappings) + (hasClient ? ';' : '') + moveColumns(map.slice(mappings, mappingsEnd), moves) + map.slice(mappingsEnd),
    files: paths.map(({value}) => value),
  };
}

/** The stylesheet files the components in `code` name. */
export function stylesheetsIn(code: string): string[] {
  return findFeatureCalls(code).flatMap(({paths}) => paths.map(({value}) => value));
}

const MAPPINGS = '"mappings":"';

/** A text on one line that was replaced by one that's `by` longer. */
interface Move {
  line: number;
  start: number;
  end: number;
  by: number;
}

/** `mappings` of a source map after `moves`, which are in order. */
function moveColumns(mappings: string, moves: Move[]): string {
  let output = '';
  let [copied, line] = [0, 0];
  for (let i = 0; i < moves.length; ) {
    const from = i;
    while (i < moves.length && moves[i]!.line === moves[from]!.line) {
      i++;
    }
    let start = copied;
    for (; line < moves[from]!.line; line++) {
      const next = mappings.indexOf(';', start);
      // Nothing is mapped from here on.
      if (next === -1) {
        return output + mappings.slice(copied);
      }
      start = next + 1;
    }
    const end = mappings.indexOf(';', start);
    const lineEnd = end === -1 ? mappings.length : end;
    output += mappings.slice(copied, start) + moveLine(mappings.slice(start, lineEnd), moves.slice(from, i));
    copied = lineEnd;
  }
  return output + mappings.slice(copied);
}

/** A segment starts with its column, as the distance from the one before. The rest doesn't change. */
function moveLine(segments: string, moves: Move[]): string {
  if (segments === '') {
    return segments;
  }
  let [column, moved] = [0, 0];
  return segments
    .split(',')
    .map((segment) => {
      const {value, length} = decodeVlq(segment);
      column += value;
      let to = column;
      for (const {start, end, by} of moves) {
        to += column >= end ? by : column > start ? start - column : 0;
      }
      const distance = to - moved;
      moved = to;
      return encodeVlq(distance) + segment.slice(length);
    })
    .join(',');
}

const BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/** The number a segment starts with, and how many characters it takes: five bits in each, the lowest first, and the sign at the very end. */
function decodeVlq(segment: string): {value: number; length: number} {
  let [bits, length] = [0, 0];
  for (let digit = 32; digit & 32; length++) {
    digit = BASE64.indexOf(segment[length]!);
    bits |= (digit & 31) << (length * 5);
  }
  return {value: bits & 1 ? -(bits >>> 1) : bits >>> 1, length};
}

function encodeVlq(value: number): string {
  let bits = value < 0 ? (-value << 1) | 1 : value << 1;
  let encoded = '';
  do {
    const digit = bits & 31;
    bits >>>= 5;
    encoded += BASE64[bits > 0 ? digit | 32 : digit];
  } while (bits > 0);
  return encoded;
}

/**
 * Build: replaces every ɵɵExternalStylesFeature call with a feature that prepends the imported
 * stylesheets to the component's styles, with `%COMP%` back in place of the placeholder. Angular's
 * renderer then fills in the component id, as it does for ngp's inline styles. Features run inside
 * ɵɵdefineComponent, before anything reads `styles`, and `styles` isn't part of the component id,
 * so server and browser ids match.
 */
export function inlineStylesheets(code: string, encapsulations: Map<string, number>, sourceMap = true) {
  const s = new MagicString(code);
  const imports: string[] = [];
  for (const call of findFeatureCalls(code)) {
    const encapsulation = (call.className ? encapsulations.get(call.className) : undefined) ?? VIEW_ENCAPSULATION_EMULATED;
    const query = encapsulation === VIEW_ENCAPSULATION_EMULATED ? `?${SCOPED_QUERY}&inline` : '?inline';
    const scoped = encapsulation === VIEW_ENCAPSULATION_EMULATED;
    const names = call.paths.map((literal) => {
      const name = `__ngp_style_${imports.length}`;
      imports.push(`import ${name} from ${JSON.stringify(literal.value + query)};\n`);
      return scoped ? `${name}.replaceAll(${JSON.stringify(ID_PLACEHOLDER)}, '%COMP%')` : name;
    });
    s.overwrite(call.start, call.end, `((d) => { d.styles = [${names.join(', ')}, ...d.styles]; })`);
  }
  s.prepend(imports.join(''));
  // `{mappings: ''}` is Rollup's "no map, and none is missing".
  return {code: s.toString(), map: sourceMap ? s.generateMap({hires: 'boundary'}) : {mappings: '' as const}};
}

interface FeatureCall {
  start: number;
  end: number;
  /** The class whose ɵɵdefineComponent call this is in. */
  className: string | null;
  paths: {start: number; end: number; value: string}[];
}

function findFeatureCalls(code: string): FeatureCall[] {
  const components: {index: number; name: string}[] = [];
  for (const match of code.matchAll(DEFINE_COMPONENT)) {
    components.push({index: match.index, name: match[1]!});
  }
  const calls: FeatureCall[] = [];
  // Found by name first: the whole call as one pattern tries every identifier in the module.
  for (let at = code.indexOf(FEATURE); at !== -1; at = code.indexOf(FEATURE, at + FEATURE.length)) {
    FEATURE_CALL.lastIndex = at;
    const match = FEATURE_CALL.exec(code);
    if (!match) {
      continue;
    }
    const listStart = at + match[0].indexOf('[') + 1;
    const paths = [...match[1]!.matchAll(STRING_LITERAL)].map((literal) => ({
      start: listStart + literal.index,
      end: listStart + literal.index + literal[0].length,
      value: unescape(literal[2]!),
    }));
    const owner = components.findLast((c) => c.index < at);
    const namespace = NAMESPACE.exec(code.slice(Math.max(0, at - 64), at))?.[0].length ?? 0;
    calls.push({start: at - namespace, end: at + match[0].length, className: owner?.name ?? null, paths});
  }
  return calls;
}

/** What the text between a string literal's quotes stands for. */
function unescape(text: string): string {
  return text.replace(ESCAPE, (_, point?: string, unit?: string, byte?: string, character?: string) =>
    character === undefined ? String.fromCodePoint(parseInt((point ?? unit ?? byte)!, 16)) : (ESCAPED_CONTROL[character] ?? character),
  );
}

export function isComponentStylesheet(mod: EnvironmentModuleNode): boolean {
  const query = mod.url.split('?')[1];
  return query !== undefined && new URLSearchParams(query).has('ngcomp');
}

/** True for a component stylesheet, and for a module that only component stylesheets import. */
function onlyReachesComponentStylesheets(mod: EnvironmentModuleNode, seen = new Set<EnvironmentModuleNode>()): boolean {
  if (isComponentStylesheet(mod)) {
    return true;
  }
  if (seen.has(mod) || mod.importers.size === 0) {
    return false;
  }
  seen.add(mod);
  return [...mod.importers].every((importer) => onlyReachesComponentStylesheets(importer, seen));
}

/**
 * Updates every <link> to an edited stylesheet in place, shadow roots included, keeping its query
 * and so its `ngcomp` id. Changing `href` on the same element, rather than swapping in a new one,
 * keeps Angular's SharedStylesHost pointing at the element it will remove later.
 */
const CLIENT_CODE = `
export function reloadLinks(names, timestamp) {
  const roots = [document];
  for (const el of document.querySelectorAll('*')) {
    if (el.shadowRoot) roots.push(el.shadowRoot);
  }
  for (const root of roots) {
    for (const link of root.querySelectorAll('link[rel="stylesheet"]')) {
      const url = new URL(link.href);
      if (names.includes(url.pathname.split('/').pop())) {
        url.searchParams.set('t', String(timestamp));
        link.href = url.href;
      }
    }
  }
}
if (import.meta.hot) {
  import.meta.hot.on(${JSON.stringify(STYLE_UPDATE_EVENT)}, ({names, timestamp}) => reloadLinks(names, timestamp));
}
`;
