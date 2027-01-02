// The files the conversion of a build writes: the project's `vite.config.mts`, and for an app the
// `index.html` Vite builds from. A configuration of the old target becomes a mode of the config:
// what a configuration set differently is an expression in `mode`.

import * as path from 'node:path/posix';
import type {AppPlan, Asset, BuildPlan, BuildSettings, I18n, LibraryPlan, ProxyEntry} from './build.js';
import {Code, literal, quote} from './render.js';
import type {Ref} from './unit-test.js';

export interface ViteConfigInput {
  /** `nx` or `ng`: whose generator wrote the file. */
  tool: string;
  name: string;
  /** The project's folder, `''` for the workspace root. */
  root: string;
  /** The targets it was written from, such as `build` and `serve`, and the file they are in. */
  targets: string[];
  file: string;
  /** Whether the old targets are still there. */
  kept: boolean;
  plan: BuildPlan;
  /** The `href` of the page's own `<base>`: Vite's `base` where a configuration sets no `baseHref`. */
  pageBase: string;
}

/** What says a config is the generator's, for the project `name`. */
function headOf(what: string, name: string, tool: string): string {
  return `// The ${what} of ${name}. Written by \`${tool} g @push-based/vite-plugin-ngp:convert\``;
}

/** Whether `config` is the one the generator wrote for the build of the project `name`. */
export function isViteConfigOf(config: string | undefined, name: string): boolean {
  return ['build and dev server', 'build', 'package build'].some((what) => ['nx', 'ng'].some((tool) => config?.includes(`${headOf(what, name, tool)} from what`)));
}

/** Files as a config in the project's folder names them. */
class Paths {
  usesJoin = false;
  usesWorkspace = false;

  constructor(readonly root: string) {}

  /** A file as the plugin and Vite take it: from the project's folder. `absolute` for what Sass and Node take. */
  ref(ref: Ref, absolute = false): Code | string {
    const at = ref.indexOf(':');
    const [from, file] = [ref.slice(0, at), ref.slice(at + 1)];
    if (from === 'package') {
      return file;
    }
    if (from === 'workspace' && this.root !== '') {
      return this.workspace(file);
    }
    if (!absolute) {
      return file;
    }
    this.usesJoin = true;
    return new Code(`join(import.meta.dirname, ${quote(file)})`);
  }

  /** A file from the workspace root. */
  workspace(...parts: string[]): Code {
    this.usesJoin = true;
    this.usesWorkspace = true;
    return new Code(`join(workspace, ${parts.map(quote).join(', ')})`);
  }
}

/** What a setting is in each mode, as one expression. */
class Modes<T> {
  used = false;

  constructor(
    readonly usual: T,
    readonly byMode: Map<string, T>,
  ) {}

  /** The expression for what `pick` reads of each mode's settings: a literal where every mode agrees. */
  code(pick: (settings: T) => unknown): string {
    const usual = literal(pick(this.usual));
    const others = new Map<string, string[]>();
    for (const [mode, settings] of this.byMode) {
      const code = literal(pick(settings));
      if (code !== usual) {
        others.set(code, [...(others.get(code) ?? []), mode]);
      }
    }
    if (others.size === 0) {
      return usual;
    }
    this.used = true;
    const is = (modes: string[]): string => (modes.length === 1 ? `mode === ${quote(modes[0])}` : `[${modes.map(quote).join(', ')}].includes(mode)`);
    const [[code, modes]] = others;
    // A switch reads as the test itself.
    if (others.size === 1 && code === 'false' && usual === 'true') {
      return modes.length === 1 ? `mode !== ${quote(modes[0])}` : `!${is(modes)}`;
    }
    if (others.size === 1 && code === 'true' && usual === 'false') {
      return is(modes);
    }
    return `${[...others].map(([value, names]) => `${is(names)} ? ${value} : `).join('')}${usual}`;
  }

  /** Whether any mode has `pick` other than `unset`. */
  any(pick: (settings: T) => unknown, unset: unknown): boolean {
    return [this.usual, ...this.byMode.values()].some((settings) => JSON.stringify(pick(settings)) !== JSON.stringify(unset));
  }
}

type Line = string | undefined | false | null;

function object(entries: Line[], indent: string): string {
  const lines = entries.filter((e): e is string => typeof e === 'string');
  return lines.length === 0 ? '{}' : `{\n${lines.map((l) => `${indent}  ${l},\n`).join('')}${indent}}`;
}

function i18nCode(paths: Paths, i18n: I18n | null): unknown {
  if (!i18n) {
    return undefined;
  }
  const locales = Object.fromEntries(
    Object.entries(i18n.locales).map(([code, {translation, subPath}]) => {
      const files = translation.map((file) => paths.ref(file));
      const said = files.length === 1 ? files[0] : files;
      return [code, subPath === undefined ? said : {translation: said, subPath}];
    }),
  );
  return {sourceLocale: i18n.sourceLocale ?? undefined, locales, missingTranslation: i18n.missingTranslation ?? undefined};
}

function assetsCode(paths: Paths, assets: Asset[]): unknown {
  return assets.map((asset) => ({...asset, input: paths.ref(asset.input)}));
}

function proxyCode(entries: ProxyEntry[]): string {
  const rewrite = (pairs: [string, string][]): Code =>
    pairs.length === 1
      ? new Code(`(path: string) => path.replace(new RegExp(${quote(pairs[0][0])}), ${quote(pairs[0][1])})`)
      : // The first pattern that changes the path, as the old dev server applied them.
        new Code(`(path: string) => ${literal(pairs)}.map(([from, to]) => path.replace(new RegExp(from), to)).find((to) => to !== path) ?? path`);
  return object(
    entries.map(({key, options, rewrite: pairs}) => `${quote(key)}: ${literal({...options, ...(pairs.length > 0 ? {rewrite: rewrite(pairs)} : {})})}`),
    '',
  );
}

/** What both kinds of config say about Sass, Less and the tsconfig. */
function shared(plan: BuildPlan, loadPaths: string | undefined, sass: string | undefined): Line[] {
  // What every mode says goes in as it is. What differs by mode is spread in.
  const scss = [loadPaths && `loadPaths: ${loadPaths}`, sass && (sass.startsWith('{') ? sass.slice(1, -1) : `...(${sass})`)].filter(Boolean).join(', ');
  return [
    plan.tsconfigPaths && 'resolve: {tsconfigPaths: true}',
    // Compiled one module at a time, the metadata of a parameter typed with an interface is an import of nothing.
    plan.decoratorMetadata && 'oxc: {decorator: {legacy: true, emitDecoratorMetadata: false}}',
    scss !== '' && `css: {preprocessorOptions: {scss: {${scss}}, sass: {${scss}}${plan.less && loadPaths ? `, less: {paths: ${loadPaths}}` : ''}}}`,
  ];
}

/** A ref's file, from the workspace root. */
function fileOf(root: string, ref: Ref): string {
  const file = ref.slice(ref.indexOf(':') + 1);
  return ref.startsWith('project:') ? path.join(root, file) : file;
}

function appConfig(input: ViteConfigInput, plan: AppPlan, paths: Paths): {config: string; before: string; imports: string[]; modes: boolean} {
  const modes = new Modes<BuildSettings>(plan.usual, plan.byMode);
  const entry = (name: string, code: Line): string | undefined => (code ? `${name}: ${code}` : undefined);
  /** A setting, left out where every mode has what Vite or the plugin does anyway. */
  const value = (pick: (settings: BuildSettings) => unknown, unset: unknown): string | undefined => (modes.any(pick, unset) ? modes.code(pick) : undefined);
  const refs = (list: Ref[], absolute = false): unknown[] => list.map((ref) => paths.ref(ref, absolute));

  const {shape, serve} = plan;
  const ssr = shape.ssr;
  const loadPaths = value((s) => refs(s.loadPaths, true), []);
  const sass = value((s) => s.sass ?? {}, {});
  const preserveSymlinks = value((s) => s.preserveSymlinks, false);
  const conditions = value((s) => s.conditions, []);
  const resolve = [plan.tsconfigPaths && 'tsconfigPaths: true', preserveSymlinks && `preserveSymlinks: ${preserveSymlinks}`, conditions && `conditions: ${conditions}`].filter(Boolean).join(', ');
  const external = value((s) => s.external, []);
  // With a server, the plugin puts the two bundles below one folder. The old target named each.
  const outDir = (s: BuildSettings): unknown => paths.ref(ssr ? (`${s.outDir.slice(0, s.outDir.indexOf(':') + 1)}${path.dirname(s.outDir.slice(s.outDir.indexOf(':') + 1))}` as Ref) : s.outDir);

  const build = object(
    [
      entry('outDir', modes.code(outDir)),
      // Vite empties a folder outside its root only when told to.
      entry('emptyOutDir', input.root !== '' || modes.any((s) => s.emptyOutDir, true) ? modes.code((s) => s.emptyOutDir) : undefined),
      entry('sourcemap', value((s) => s.sourcemap, false)),
      entry('minify', value((s) => s.minify, true)),
      entry('cssMinify', modes.any((s) => s.cssMinify === s.minify, true) ? modes.code((s) => s.cssMinify) : undefined),
      // The old target's 3rdpartylicenses.txt, as Vite writes it: .vite/license.md.
      entry('license', value((s) => s.license, false)),
      entry('rolldownOptions', external && `{external: ${external}}`),
    ],
    '  ',
  );

  const proxy = serve?.settings.proxy;
  const settings = serve?.settings;
  const server = settings
    ? object(
        [
          `port: ${settings.port}`,
          entry('host', settings.host !== null && literal(settings.host)),
          entry('open', settings.open && 'true'),
          entry('https', settings.https && `{key: readFileSync(${literal(paths.ref(settings.https.key, true))}), cert: readFileSync(${literal(paths.ref(settings.https.cert, true))})}`),
          entry('headers', settings.headers && literal(settings.headers)),
          entry('allowedHosts', settings.allowedHosts !== null && literal(settings.allowedHosts)),
          proxy && 'proxy',
          entry('watch', settings.watch === 'off' ? 'null' : settings.watch !== null && `{usePolling: true, interval: ${settings.watch}}`),
        ],
        '  ',
      )
    : undefined;

  // The modules the analyzer starts from. Named only when the app's aren't where the plugin looks.
  const entries = shape.entry === 'project:src/main.ts' ? undefined : [shape.entry, ...(ssr ? [ssr.entry, ...(ssr.server ? [ssr.server] : [])] : [])];
  const ssrSaid = ssr && {
    entry: ssr.entry === 'project:src/main.server.ts' ? undefined : paths.ref(ssr.entry),
    server: ssr.server === null || ssr.server === 'project:src/server.ts' ? undefined : paths.ref(ssr.server),
    allowedHosts: ssr.allowedHosts ?? undefined,
  };
  const ngp = object(
    [
      entry('tsconfig', value((s) => paths.ref(s.tsconfig), 'tsconfig.app.json')),
      entry('entries', entries && literal(refs(entries))),
      entry('polyfills', value((s) => refs(s.polyfills), [])),
      entry('inlineStyleLanguage', value((s) => s.inlineStyleLanguage, 'css')),
      entry('assets', value((s) => assetsCode(paths, s.assets), [])),
      entry('serviceWorker', modes.any((s) => s.serviceWorker, null) ? modes.code((s) => (s.serviceWorker ? paths.ref(s.serviceWorker) : false)) : undefined),
      entry('fileReplacements', value((s) => s.fileReplacements.map((r) => ({replace: paths.ref(r.replace), with: paths.ref(r.with)})), [])),
      entry('budgets', value((s) => s.budgets, [])),
      entry('ssr', ssrSaid && (Object.values(ssrSaid).every((said) => said === undefined) ? 'true' : literal(ssrSaid))),
      entry('i18n', modes.any((s) => s.i18n, null) ? modes.code((s) => i18nCode(paths, s.i18n) ?? new Code('undefined')) : undefined),
      entry('hmr', settings && !settings.hmr && 'false'),
    ],
    '    ',
  );

  const config = object(
    [
      input.root !== '' && 'root: import.meta.dirname',
      input.root !== '' && `cacheDir: ${literal(paths.workspace('node_modules/.vite', input.name))}`,
      entry('base', modes.any((s) => s.base, null) ? modes.code((s) => s.base ?? input.pageBase) : undefined),
      entry('publicDir', value((s) => (s.publicDir === false ? false : paths.ref(s.publicDir)), 'public')),
      resolve !== '' && `resolve: {${resolve}}`,
      ...shared(plan, loadPaths, sass).slice(1),
      entry('define', value((s) => s.define, {})),
      // What `deployUrl` did: its URL in front of every file the build names.
      entry('experimental', value((s) => (s.deployUrl === null ? {} : {renderBuiltUrl: new Code(`(file: string) => ${quote(s.deployUrl)} + file`)}), {})),
      `build: ${build}`,
      // Where the old target wrote each bundle. The plugin's own folders are client/ and server/.
      ssr && `environments: {client: {build: {outDir: ${modes.code((s) => paths.ref(s.outDir))}}}, ssr: {build: {outDir: ${modes.code((s) => paths.ref(s.serverOutDir!))}}}}`,
      entry('server', server),
      proxy && 'preview: {proxy}',
      entry('optimizeDeps', settings && settings.exclude.length > 0 && `{exclude: ${literal(settings.exclude)}}`),
      `plugins: [${ngp === '{}' ? 'ngp()' : `\n    ngp(${ngp}),\n  `}]`,
    ],
    '',
  );

  // A proxy file that is a script is imported from where it is.
  const proxyFile = proxy ? path.relative(input.root || '.', fileOf(input.root, proxy.file)) : '';
  return {
    config,
    before: proxy?.entries ? `// What ${path.basename(proxyFile)} said, as Vite takes it.\nconst proxy = ${proxyCode(proxy.entries)};\n\n` : '',
    imports: [settings?.https ? "import {readFileSync} from 'node:fs';" : '', proxy && !proxy.entries ? `import proxy from ${quote(proxyFile.startsWith('.') ? proxyFile : `./${proxyFile}`)};` : ''].filter(Boolean),
    modes: modes.used,
  };
}

function libraryConfig(input: ViteConfigInput, plan: LibraryPlan, paths: Paths): {config: string; modes: boolean} {
  const modes = new Modes<Ref | null>(plan.usual, plan.byMode);
  const tsconfig = modes.any((ref) => ref, null) ? modes.code((ref) => (ref ? paths.ref(ref) : new Code('undefined'))) : undefined;
  const loadPaths = plan.loadPaths.length > 0 ? literal(plan.loadPaths.map((ref) => paths.ref(ref, true))) : undefined;
  const ngp = object([`library: ${plan.packageDir ? literal({project: paths.ref(plan.packageDir)}) : 'true'}`, tsconfig && `tsconfig: ${tsconfig}`], '    ');
  const config = object(
    [
      input.root !== '' && 'root: import.meta.dirname',
      input.root !== '' && `cacheDir: ${literal(paths.workspace('node_modules/.vite', input.name))}`,
      ...shared(plan, loadPaths, undefined),
      `plugins: [\n    ngp(${ngp}),\n  ]`,
    ],
    '',
  );
  return {config, modes: modes.used};
}

/** The `vite.config.mts` of one project: an app's build and dev server, or a library's package build. */
export function renderViteConfig(input: ViteConfigInput): string {
  const {plan} = input;
  const paths = new Paths(input.root);
  const {config, before = '', imports = [], modes} = plan.kind === 'app' ? appConfig(input, plan, paths) : {...libraryConfig(input, plan, paths), before: undefined, imports: undefined};
  const what = plan.kind === 'library' ? 'package build' : plan.serve ? 'build and dev server' : 'build';
  const targets = input.targets.map((target) => `\`${target}\``).join(' and ');
  const said = input.kept ? (input.targets.length === 1 ? 'says' : 'say') : 'said';
  const head =
    `${headOf(what, input.name, input.tool)} from what\n` +
    `// the ${targets} target${input.targets.length === 1 ? '' : 's'} in ${input.file} ${said}.` +
    (modes ? ` A configuration there is a mode here:\n// \`vite build --mode <configuration>\`.\n` : '\n');
  const lines = [
    ...imports.filter((line) => line.includes("'node:")),
    paths.usesJoin && "import {join} from 'node:path';",
    "import {ngp} from '@push-based/vite-plugin-ngp';",
    "import {defineConfig} from 'vite';",
    ...imports.filter((line) => !line.includes("'node:")),
  ].filter(Boolean);
  const up = path.relative(input.root || '.', '.');
  return (
    `${lines.join('\n')}\n\n` +
    (paths.usesWorkspace ? `const workspace = join(import.meta.dirname, ${quote(up)});\n\n` : '') +
    `${before}${head}` +
    `export default defineConfig(${modes ? `({mode}) => (${config})` : config});\n`
  );
}

export interface IndexInput {
  /** The entry module, from the project's folder: `src/main.ts`. */
  entry: string;
  /** Stylesheets the page links, from the project's folder. */
  links: string[];
  /** Stylesheets outside the project's folder, which a module script imports: relative to the page. */
  imports: string[];
  /** Classic scripts the page loads, as the URLs they're copied to: relative, as the old target wrote its own. */
  scripts: string[];
  /** Whether Vite's `base` is the page's `<base>`. */
  base: boolean;
}

/** What the page's `<base>` says, `/` without one. */
export function pageBase(html: string): string {
  return /<base\s[^>]*href=(["'])(.*?)\1/i.exec(html)?.[2] ?? '/';
}

/** Puts `lines` ahead of a closing tag, indented as what the element holds. */
function before(html: string, tag: string, lines: string[], eol: string): string {
  if (lines.length === 0) {
    return html;
  }
  const at = html.toLowerCase().lastIndexOf(tag);
  if (at === -1) {
    return `${html}${html.endsWith('\n') || html === '' ? '' : eol}${lines.join(eol)}${eol}`;
  }
  const start = html.lastIndexOf('\n', at - 1) + 1;
  const indent = html.slice(start, at);
  if (indent.trim() !== '') {
    return `${html.slice(0, at)}${lines.join('')}${html.slice(at)}`;
  }
  const unit = /\n([ \t]+)\S/.exec(html)?.[1] ?? '  ';
  return `${html.slice(0, start)}${lines.map((line) => `${indent}${unit}${line.split('\n').join(`${eol}${indent}${unit}`)}${eol}`).join('')}${html.slice(start)}`;
}

/**
 * The page as Vite builds from it: the old target's page with what `ng build` added on its own, the
 * global stylesheets and the entry module.
 */
export function renderIndexHtml(html: string, input: IndexInput): string {
  const eol = html.includes('\r\n') ? '\r\n' : '\n';
  let page = html;
  if (input.base) {
    const tag = /<base\s[^>]*href=(["'])(.*?)\1/i.exec(page);
    page = tag
      ? `${page.slice(0, tag.index)}${tag[0].slice(0, tag[0].length - tag[2].length - 1)}%BASE_URL%${tag[1]}${page.slice(tag.index + tag[0].length)}`
      : page.replace(/<head(\s[^>]*)?>/i, (head) => `${head}${eol}  <base href="%BASE_URL%">`);
  }
  const head = [
    ...input.links.map((file) => `<link rel="stylesheet" href="/${encodeURI(file)}">`),
    ...(input.imports.length > 0 ? [`<script type="module">\n  ${input.imports.map((file) => `import ${quote(file)};`).join('\n  ')}\n</script>`] : []),
  ];
  page = before(page, '</head>', head, eol);
  // `vite-ignore` tells Vite the file isn't one it builds: it's copied, and served from where it is.
  // No `defer`: Vite moves the entry's tag to the head, and deferred scripts run in the order of
  // their tags, so a deferred script down here would run after the app, which it ran ahead of.
  const scripts = input.scripts.map((url) => `<script src="${encodeURI(url)}" vite-ignore></script>`);
  return before(page, '</body>', [...scripts, `<script type="module" src="/${encodeURI(input.entry)}"></script>`], eol);
}
