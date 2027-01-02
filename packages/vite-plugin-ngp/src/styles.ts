import {createHash} from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import {encapsulateStyle} from '@angular/compiler';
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
/** `i0.ɵɵExternalStylesFeature(['/a.scss', '/[b].css'])`, with ngp's or oxc's quoting. */
const FEATURE_CALL = /(?:[\w$]+\.)?ɵɵExternalStylesFeature\(\s*\[((?:[\s,]|'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*")*)\]\s*\)/g;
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
const CLIENT_ID = '/@ng/styles-hmr';
const RESOLVED_CLIENT_ID = '\0ngp:styles-hmr';
const STYLE_UPDATE_EVENT = 'angular:stylesheet-update';
const VIEW_ENCAPSULATION_EMULATED = 0;

export interface StylesPluginContext {
  getCompiler(consumer: 'client' | 'server'): Promise<NgpCompiler>;
  /** Whether component HMR is on, which also turns on style HMR. */
  hmr(): boolean;
  /**
   * Whether stylesheets are served as <link>s: in the dev server, but not under Vitest, where
   * nothing would load them. Otherwise they're inlined, as in builds.
   */
  linkStyles(): boolean;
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
        const match = STYLESHEET_NAME.exec(id);
        const file = match && stylesheetFiles.get(match[1]!);
        return file ? file + (match[2] ?? '') : undefined;
      },
    },

    load(id) {
      return id === RESOLVED_CLIENT_ID ? CLIENT_CODE : undefined;
    },

    // A normal-order plugin, so this runs after Vite's oxc transform for components and after
    // `vite:css` for stylesheets, which has compiled SCSS and run PostCSS by then. `vite:css-post`
    // hasn't wrapped the CSS in JavaScript yet, so this sees plain CSS.
    transform: {
      filter: {id: {include: [TS_MODULE, CSS_LANGS], exclude: /\/node_modules\//}},
      async handler(code, id) {
        const [file, query = ''] = id.split('?', 2) as [string, string?];
        if (CSS_LANGS.test(file)) {
          const css = scopeStylesheet(code, new URLSearchParams(query));
          return css === null ? null : {code: css, map: null};
        }
        if (!code.includes('ɵɵExternalStylesFeature')) {
          return null;
        }
        if (context.linkStyles()) {
          const consumer = this.environment.config.consumer;
          return rewriteToUrls(code, devStylesheetUrl(config, consumer), context.hmr() && consumer === 'client' ? CLIENT_ID : undefined);
        }
        const ngp = await context.getCompiler(this.environment.config.consumer);
        return inlineStylesheets(code, await ngp.encapsulations(file));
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

/**
 * Scopes a compiled stylesheet for its component, or returns null to leave it alone. Dev
 * requests carry the runtime's `ngcomp` id, which is empty for `None` and `ShadowDom`. Build
 * imports of emulated stylesheets carry `ngp-scoped`, and get a placeholder id.
 */
export function scopeStylesheet(css: string, params: URLSearchParams): string | null {
  if (params.has(SCOPED_QUERY)) {
    return withoutEmptySelectors(encapsulateStyle(css, ID_PLACEHOLDER));
  }
  const componentId = params.get('ngcomp');
  if (!componentId) {
    return null;
  }
  if (!COMPONENT_ID.test(componentId)) {
    throw new Error(`vite-plugin-ngp: invalid component stylesheet id ${JSON.stringify(componentId)}`);
  }
  return withoutEmptySelectors(encapsulateStyle(css, componentId));
}

/**
 * Drops each rule Angular's scoping left without a selector. A `::ng-deep { ... }` block in Sass
 * compiles to a rule of its own when it holds a comment, `::ng-deep { /* note *\/ }`, and scoping
 * removes `::ng-deep`, leaving `{ ... }`. A browser ignores such a rule, but a CSS minifier
 * rejects it: Lightning CSS fails `vite build` with "Invalid empty selector". The Angular CLI
 * never minifies after scoping, so it never sees one.
 */
export function withoutEmptySelectors(css: string): string {
  let out = '';
  /** Where the current rule's prelude starts: after the last `{`, `}` or `;`. */
  let prelude = 0;
  let i = 0;
  while (i < css.length) {
    const c = css[i];
    if (c === '/' && css[i + 1] === '*') {
      const end = css.indexOf('*/', i + 2);
      i = end < 0 ? css.length : end + 2;
      continue;
    }
    if (c === '"' || c === "'") {
      for (i++; i < css.length && css[i] !== c; i++) {
        if (css[i] === '\\') i++;
      }
      i++;
      continue;
    }
    if (c === '{' && css.slice(prelude, i).replace(/\/\*[\s\S]*?\*\//g, '').trim() === '') {
      // Skip the block, nested blocks included.
      let depth = 0;
      let j = i;
      for (; j < css.length; j++) {
        if (css[j] === '{') depth++;
        else if (css[j] === '}' && --depth === 0) break;
      }
      out += css.slice(prelude, i);
      i = j + 1;
      prelude = i;
      continue;
    }
    if (c === '{' || c === '}' || c === ';') {
      out += css.slice(prelude, i + 1);
      prelude = i + 1;
    }
    i++;
  }
  return out + css.slice(prelude);
}

/**
 * Dev: replaces the absolute paths in every ɵɵExternalStylesFeature call with the URLs they're
 * served at, each the expression `urlFor` returns, and imports `client` if given.
 */
export function rewriteToUrls(code: string, urlFor: (file: string) => string, client?: string) {
  const s = new MagicString(code);
  if (client) {
    s.prepend(`import ${JSON.stringify(client)};\n`);
  }
  for (const call of findFeatureCalls(code)) {
    for (const literal of call.paths) {
      s.overwrite(literal.start, literal.end, urlFor(literal.value));
    }
  }
  return {code: s.toString(), map: s.generateMap({hires: 'boundary'})};
}

/**
 * Build: replaces every ɵɵExternalStylesFeature call with a feature that prepends the imported
 * stylesheets to the component's styles, with `%COMP%` back in place of the placeholder. Angular's
 * renderer then fills in the component id, as it does for ngp's inline styles. Features run inside
 * ɵɵdefineComponent, before anything reads `styles`, and `styles` isn't part of the component id,
 * so server and browser ids match.
 */
export function inlineStylesheets(code: string, encapsulations: Map<string, number>) {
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
  return {code: s.toString(), map: s.generateMap({hires: 'boundary'})};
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
  for (const match of code.matchAll(FEATURE_CALL)) {
    const listStart = match.index + match[0].indexOf('[') + 1;
    const paths = [...match[1]!.matchAll(STRING_LITERAL)].map((literal) => ({
      start: listStart + literal.index,
      end: listStart + literal.index + literal[0].length,
      value: unescape(literal[2]!),
    }));
    const owner = components.findLast((c) => c.index < match.index);
    calls.push({start: match.index, end: match.index + match[0].length, className: owner?.name ?? null, paths});
  }
  return calls;
}

/** What the text between a string literal's quotes stands for. */
function unescape(text: string): string {
  return text.replace(ESCAPE, (_, point?: string, unit?: string, byte?: string, character?: string) =>
    character === undefined ? String.fromCodePoint(parseInt((point ?? unit ?? byte)!, 16)) : (ESCAPED_CONTROL[character] ?? character),
  );
}

function isComponentStylesheet(mod: EnvironmentModuleNode): boolean {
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
if (import.meta.hot) {
  import.meta.hot.on(${JSON.stringify(STYLE_UPDATE_EVENT)}, ({names, timestamp}) => {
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
  });
}
`;
