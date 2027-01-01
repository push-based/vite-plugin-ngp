// What a build target says, and the dev-server target that serves it, as the settings a Vite config
// with the plugin needs: an app's, or those of a library that ng-packagr builds. Nothing here
// writes: it reads the targets, the tsconfig and the files they name, and says what it found, what
// it can't carry over and why.

import * as path from 'node:path/posix';
import {parseJson} from '../json.js';
import {type Ref, compilerOption, strings, toRef} from './unit-test.js';
import {type Host, type Options, type Project, type Target, type Workspace, readJson, resolveTarget, targetOptions} from './workspace.js';

const APPLICATION = new Set(['@angular/build:application', '@angular-devkit/build-angular:application', '@nx/angular:application']);
const BROWSER_ESBUILD = new Set(['@angular-devkit/build-angular:browser-esbuild', '@nx/angular:browser-esbuild']);
const WEBPACK = new Set(['@angular-devkit/build-angular:browser', '@nx/angular:webpack-browser']);
const DEV_SERVER = new Set(['@angular/build:dev-server', '@angular-devkit/build-angular:dev-server', '@nx/angular:dev-server']);
const PACKAGR = new Set(['@angular/build:ng-packagr', '@angular-devkit/build-angular:ng-packagr', '@nx/angular:package', '@nx/angular:ng-packagr-lite']);
const LIBRARY = new Set(['@angular/build:library', '@nx/angular:library']);
/** What a builder that builds an app or a library is called, whoever publishes it. */
const BUILDS = new Set(['application', 'browser', 'browser-esbuild', 'webpack-browser', 'ng-packagr', 'package', 'library']);

/** Whether a target builds an app or a library with a builder the generator reads. */
export function buildKind(target: Target | undefined): 'app' | 'library' | undefined {
  const executor = target?.executor ?? '';
  return APPLICATION.has(executor) || BROWSER_ESBUILD.has(executor) ? 'app' : PACKAGR.has(executor) ? 'library' : undefined;
}

export function isDevServer(target: Target | undefined): boolean {
  return DEV_SERVER.has(target?.executor ?? '');
}

/** Why a target that builds isn't one the generator converts. Nothing for a target that builds nothing, or that it does convert. */
export function otherBuild(target: Target | undefined): string | undefined {
  const executor = target?.executor ?? '';
  if (buildKind(target) || !executor.includes(':')) {
    return undefined;
  }
  if (WEBPACK.has(executor)) {
    return `it builds with webpack (\`${executor}\`): move it to the application builder first, with \`ng update @angular/cli --name use-application-builder\``;
  }
  if (LIBRARY.has(executor)) {
    return `it builds with \`${executor}\`, which finds the entry points in package.json's \`exports\`: the plugin's library build reads an ng-package.json`;
  }
  return BUILDS.has(executor.slice(executor.indexOf(':') + 1)) ? `it builds with \`${executor}\`, a builder the generator doesn't read` : undefined;
}

/** One entry of the plugin's `assets`: angular.json's, with `input` as a ref. */
export interface Asset {
  glob: string;
  input: Ref;
  output?: string;
  ignore?: string[];
}

export interface I18n {
  sourceLocale: string | {code: string; subPath?: string} | null;
  locales: Record<string, {translation: Ref[]; subPath?: string}>;
  missingTranslation: string | null;
}

/** What one configuration of a build target sets. */
export interface BuildSettings {
  tsconfig: Ref;
  polyfills: Ref[];
  inlineStyleLanguage: string;
  fileReplacements: {replace: Ref; with: Ref}[];
  budgets: unknown[];
  assets: Asset[];
  /** `ngsw-config.json`, where the target builds a service worker. */
  serviceWorker: Ref | null;
  /** Vite's public folder. `false` where the project has a `public` folder the target doesn't copy. */
  publicDir: Ref | false;
  i18n: I18n | null;
  /** `baseHref`. `null` where the target leaves the page's own `<base>` as it is. */
  base: string | null;
  define: Record<string, string>;
  /** `deployUrl`: what goes in front of the URL of every built file. */
  deployUrl: string | null;
  /** Where the browser's files go. */
  outDir: Ref;
  /** Where the server's go, for an app that renders on one. */
  serverOutDir: Ref | null;
  emptyOutDir: boolean;
  sourcemap: boolean | 'hidden';
  minify: boolean;
  cssMinify: boolean;
  license: boolean;
  loadPaths: Ref[];
  /** `stylePreprocessorOptions.sass`: which deprecations Sass reports. */
  sass: Options | null;
  preserveSymlinks: boolean;
  conditions: string[];
  external: string[];
}

/** What every configuration has to agree on, because it's in index.html or in how the app is laid out, and not in a setting. */
export interface Shape {
  /** The browser's entry module. */
  entry: Ref;
  /** The page the old target built from. */
  index: Ref;
  /** The global stylesheets the page loads, in order. */
  styles: Ref[];
  /** `scripts`: classic scripts, copied as they are. The page loads the ones with `inject`, in order. */
  scripts: {file: Ref; name: string; inject: boolean}[];
  ssr: {entry: Ref; server: Ref | null; allowedHosts: string[] | null} | null;
}

/** The folder of the output the page's classic scripts are copied to. */
export const SCRIPTS_FOLDER = 'scripts';

export interface ProxyEntry {
  /** The path Vite matches: a prefix, or a regular expression when it starts with `^`. */
  key: string;
  options: Options;
  /** `pathRewrite`, as pairs of a pattern and what replaces it. */
  rewrite: [string, string][];
}

export interface ServeSettings {
  port: number;
  host: string | null;
  open: boolean;
  https: {key: Ref; cert: Ref} | null;
  headers: Record<string, string> | null;
  allowedHosts: string[] | true | null;
  /** The proxy file's entries, or the file itself when it's a script the generator can't read. */
  proxy: {file: Ref; entries?: ProxyEntry[]} | null;
  hmr: boolean;
  /** `off` for `watch: false`, a number for `poll`. */
  watch: 'off' | number | null;
  /** `prebundle.exclude`. */
  exclude: string[];
}

export interface ServePlan {
  /** The dev-server target's name. */
  name: string;
  target: Target;
  settings: ServeSettings;
  /** By configuration of the dev-server target, the configuration of the build target it serves. */
  modes: Map<string, string>;
  /** The build configuration it serves without a flag. */
  usual: string;
}

export interface AppPlan {
  kind: 'app';
  shape: Shape;
  /** What `build` builds without a flag: its default configuration, or its options alone. */
  usual: BuildSettings;
  /** The configuration that is, `''` for none. */
  usualMode: string;
  /** By configuration of the build target. */
  byMode: Map<string, BuildSettings>;
  tsconfigPaths: boolean;
  decoratorMetadata: boolean;
  less: boolean;
  serve: ServePlan | null;
  /** Why the target can't be converted. Empty when it can. */
  problems: string[];
  /** What the reader should know about a target that was converted. */
  notes: string[];
}

export interface LibraryPlan {
  kind: 'library';
  /** The folder of ng-package.json, where that isn't the project's. */
  packageDir: Ref | null;
  /** The tsconfig `build` reads without a flag. `null` leaves it to the plugin, which looks for the library's. */
  usual: Ref | null;
  usualMode: string;
  /** By configuration of the build target, its `tsConfig`. */
  byMode: Map<string, Ref | null>;
  /** What ng-package.json says, for the compiler it takes. The plugin reads it there itself. */
  inlineStyleLanguage: string;
  loadPaths: Ref[];
  tsconfigPaths: boolean;
  decoratorMetadata: boolean;
  less: boolean;
  problems: string[];
  notes: string[];
}

export type BuildPlan = AppPlan | LibraryPlan;

/** Options that say how one run behaves, or that Vite does without being asked. */
const UNUSED = new Set(['watch', 'poll', 'verbose', 'progress', 'clearScreen', 'statsJson', 'namedChunks', 'allowedCommonJsDependencies', 'i18nDuplicateTranslation', 'vendorChunk', 'commonChunk', 'buildOptimizer', 'resourcesOutputPath']);

/** Every option the conversion reads of an app's build target: the application builder's as of Angular 22.3, and browser-esbuild's. */
const BUILD_OPTIONS = new Set([
  'browser',
  'main',
  'server',
  'index',
  'tsConfig',
  'polyfills',
  'assets',
  'styles',
  'scripts',
  'inlineStyleLanguage',
  'stylePreprocessorOptions',
  'externalDependencies',
  'optimization',
  'loader',
  'define',
  'conditions',
  'fileReplacements',
  'outputPath',
  'aot',
  'sourceMap',
  'baseHref',
  'deployUrl',
  'localize',
  'i18nMissingTranslation',
  'outputHashing',
  'deleteOutputPath',
  'preserveSymlinks',
  'extractLicenses',
  'subresourceIntegrity',
  'serviceWorker',
  'ngswConfigPath',
  'budgets',
  'webWorkerTsConfig',
  'crossOrigin',
  'prerender',
  'ssr',
  'appShell',
  'outputMode',
  'security',
  'buildLibsFromSource',
  'plugins',
  'indexHtmlTransformer',
]);

const SERVE_OPTIONS = new Set(['buildTarget', 'browserTarget', 'port', 'host', 'proxyConfig', 'ssl', 'sslKey', 'sslCert', 'allowedHosts', 'disableHostCheck', 'define', 'headers', 'open', 'liveReload', 'servePath', 'hmr', 'watch', 'poll', 'prebundle', 'esbuildMiddleware']);
const SERVE_UNUSED = new Set(['verbose', 'inspect', 'forceEsbuild', 'buildLibsFromSource', 'watchDependencies', 'publicHost']);

function isObject(value: unknown): value is Options {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isSet(value: unknown): boolean {
  return value !== undefined && value !== null && value !== false && JSON.stringify(value) !== '{}' && JSON.stringify(value) !== '[]';
}

/** Whether `file` is `dir` or in it. Both from the workspace root. */
function inside(dir: string, file: string): boolean {
  return dir === '' ? !file.startsWith('..') : file === dir || file.startsWith(`${dir}/`);
}

/** The configurations a comma-separated list names. */
function layers(configuration: string | undefined): string[] {
  return (configuration ?? '').split(',').map((name) => name.trim()).filter(Boolean);
}

/**
 * `serviceWorker` as the builder reads it, relative to the workspace root. The application builder
 * takes the path, and `true` as `src/ngsw-config.json`. browser-esbuild hands the application
 * builder `ngswConfigPath` when `serviceWorker` is on, so without a path it builds no worker.
 */
function serviceWorkerOf(host: Host, project: Project, options: Options, application: boolean, problems: Set<string>, notes: Set<string>): Ref | null {
  const said = options['serviceWorker'];
  if (!said) {
    return null;
  }
  const named = application ? (typeof said === 'string' ? said : 'src/ngsw-config.json') : options['ngswConfigPath'];
  if (typeof named !== 'string') {
    notes.add('`serviceWorker` is on without `ngswConfigPath`, and browser-esbuild builds no service worker then, so the Vite config has none. Set the plugin\'s `serviceWorker` to your ngsw-config.json if the app should have one');
    return null;
  }
  const file = path.normalize(named);
  if (!host.isFile(file)) {
    problems.add(`it builds a service worker from ${file}, which isn't a file of the workspace`);
    return null;
  }
  let config: unknown;
  try {
    config = JSON.parse(host.read(file) ?? '');
  } catch {
    problems.add(`it builds a service worker from ${file}, which isn't JSON`);
    return null;
  }
  const groups = isObject(config) && Array.isArray(config['assetGroups']) ? config['assetGroups'] : [];
  const globs = groups.flatMap((group) => (isObject(group) && isObject(group['resources']) ? strings(group['resources']['files']) : []));
  const root = globs.filter((glob) => glob === '/*.js' || glob === '/*.css');
  if (root.length > 0) {
    notes.add(
      `${file} lists ${root.map((glob) => `\`${glob}\``).join(' and ')}, which match nothing Vite builds: Vite puts scripts and styles in assets/. Make ${root.length === 1 ? 'it' : 'them'} ${root.map((glob) => `\`/assets${glob}\``).join(' and ')}`,
    );
  }
  return toRef(project, file);
}

/** `assets` as the builder normalizes them: a file or a folder becomes a glob in a folder, with where it lands. */
function assetsOf(host: Host, project: Project, list: unknown, problems: Set<string>): Asset[] {
  return (Array.isArray(list) ? list : []).flatMap((entry): Asset[] => {
    if (typeof entry === 'string') {
      const file = path.normalize(entry).replace(/\/$/, '');
      // Where the output path starts: the source root, then the project, then the workspace.
      const root = inside(project.sourceRoot, file) ? project.sourceRoot : inside(project.root, file) ? project.root : '';
      const input = host.isFile(file) ? path.dirname(file) : file;
      const output = path.relative(root || '.', input);
      return [{glob: host.isFile(file) ? path.basename(file) : '**/*', input: toRef(project, input), ...(output ? {output} : {})}];
    }
    if (!isObject(entry) || typeof entry['glob'] !== 'string' || typeof entry['input'] !== 'string') {
      problems.add('`assets` has an entry that is neither a path nor a glob with its `input`');
      return [];
    }
    if (entry['followSymlinks'] === true) {
      problems.add("`assets` has an entry with `followSymlinks`, which the plugin's `assets` doesn't do");
    }
    const output = path.join('.', String(entry['output'] ?? '')).replace(/^\/+|\/+$/g, '');
    const ignore = strings(entry['ignore']);
    return [{glob: entry['glob'], input: toRef(project, path.normalize(entry['input']).replace(/\/$/, '')), ...(output && output !== '.' ? {output} : {}), ...(ignore.length > 0 ? {ignore} : {})}];
  });
}

function i18nOf(project: Project, options: Options, notes: Set<string>): I18n | null {
  const localize = options['localize'];
  const block = project.i18n;
  if (!isSet(localize) || !isObject(block)) {
    return null;
  }
  const only = Array.isArray(localize) ? new Set(localize.map(String)) : undefined;
  const source = block['sourceLocale'];
  const locales: I18n['locales'] = {};
  for (const [code, value] of Object.entries(isObject(block['locales']) ? block['locales'] : {})) {
    if (only && !only.has(code)) {
      continue;
    }
    const said = isObject(value) ? value : {translation: value};
    if (said['baseHref'] !== undefined) {
      notes.add("a locale's `baseHref` isn't carried over: `subPath` names a locale's folder for the plugin");
    }
    locales[code] = {translation: strings(said['translation']).map((file) => toRef(project, file)), ...(typeof said['subPath'] === 'string' ? {subPath: said['subPath']} : {})};
  }
  return {
    sourceLocale: isObject(source) ? {code: String(source['code'] ?? 'en-US'), ...(typeof source['subPath'] === 'string' ? {subPath: source['subPath']} : {})} : typeof source === 'string' ? source : null,
    locales,
    missingTranslation: typeof options['i18nMissingTranslation'] === 'string' && options['i18nMissingTranslation'] !== 'warning' ? options['i18nMissingTranslation'] : null,
  };
}

/** One configuration of an app's build target, as settings and as the shape of the app. */
function appSettings(host: Host, project: Project, executor: string, options: Options, installed: ReadonlySet<string>, problems: Set<string>, notes: Set<string>): {settings: BuildSettings; shape: Shape} {
  const application = APPLICATION.has(executor);
  for (const option of Object.keys(options)) {
    if (!BUILD_OPTIONS.has(option) && !UNUSED.has(option)) {
      problems.add(`\`${option}\` is an option the generator doesn't know`);
    }
  }
  for (const option of ['plugins', 'indexHtmlTransformer']) {
    if (isSet(options[option])) {
      problems.add(`\`${option}\` names ${option === 'plugins' ? 'esbuild plugins' : 'a transformer'} of @nx/angular, which Vite doesn't run`);
    }
  }
  if (isSet(options['loader'])) {
    problems.add('`loader` says how files of an extension load, which a Vite config says with `?raw`, `?url` and `assetsInclude`');
  }
  if (options['subresourceIntegrity'] === true) {
    problems.add("`subresourceIntegrity` is on, which the plugin doesn't write");
  }
  const security = isObject(options['security']) ? options['security'] : {};
  if (isSet(security['autoCsp'])) {
    problems.add("`security.autoCsp` is on, which the plugin doesn't write");
  }
  if (options['aot'] === false) {
    notes.add("`aot: false` isn't carried over: the plugin always compiles ahead of time");
  }
  if (isSet(options['webWorkerTsConfig'])) {
    notes.add("`webWorkerTsConfig` isn't carried over: Vite bundles a `new Worker(new URL(…, import.meta.url))` itself, which wasn't tried with the plugin");
  }
  if (typeof options['crossOrigin'] === 'string' && options['crossOrigin'] !== 'none') {
    notes.add("`crossOrigin` isn't carried over: Vite writes `crossorigin` on the module scripts it adds");
  }
  if (options['buildLibsFromSource'] === false) {
    notes.add("`buildLibsFromSource: false` isn't carried over: the app compiles the libraries it imports from their source");
  }

  const entryFile = String(options[application ? 'browser' : 'main'] ?? options['browser'] ?? options['main'] ?? path.join(project.sourceRoot, 'main.ts'));
  if (!host.isFile(entryFile)) {
    problems.add(`its entry, ${entryFile}, isn't a file of the workspace`);
  } else if (!inside(project.root, path.normalize(entryFile))) {
    problems.add(`its entry, ${entryFile}, is outside the project's folder, where index.html can't load it from`);
  }
  const tsconfigFile = String(options['tsConfig'] ?? path.join(project.root, 'tsconfig.app.json'));
  if (!host.isFile(tsconfigFile)) {
    problems.add(`its tsconfig, ${tsconfigFile}, doesn't exist`);
  }
  const index = options['index'];
  const indexFile = String((isObject(index) ? index['input'] : typeof index === 'string' ? index : undefined) ?? path.join(project.sourceRoot, 'index.html'));
  if (index === false) {
    problems.add('`index` is off, and Vite builds an app from its index.html');
  } else if (isObject(index) && index['output'] !== undefined && index['output'] !== 'index.html') {
    problems.add(`\`index.output\` is ${String(index['output'])}, and Vite writes the page as index.html`);
  } else if (!host.isFile(indexFile)) {
    problems.add(`its page, ${indexFile}, isn't a file of the workspace`);
  }

  const styles: Ref[] = [];
  for (const style of Array.isArray(options['styles']) ? (options['styles'] as unknown[]) : []) {
    if (isObject(style) && style['inject'] === false) {
      problems.add("`styles` has an entry with `inject: false`, a stylesheet index.html doesn't load, which a Vite config has no place for");
    } else {
      styles.push(toRef(project, path.normalize(String(isObject(style) ? style['input'] : style))));
    }
  }

  // Classic scripts. Vite bundles none, so each is copied as it is: to a folder of their own for
  // the page to load, or to the output's root under its own name for what loads it later.
  const scripts: Shape['scripts'] = [];
  const scriptAssets: Asset[] = [];
  for (const entry of Array.isArray(options['scripts']) ? (options['scripts'] as unknown[]) : []) {
    const said = isObject(entry) ? entry : {input: entry};
    const input = path.normalize(String(said['input']));
    // A path from the workspace root, or one into a package.
    const file = [input, path.join('node_modules', input)].find((candidate) => host.isFile(candidate));
    const inject = said['inject'] !== false;
    const name = path.basename(input);
    if (file === undefined) {
      problems.add(`its script ${input} isn't a file of the workspace`);
    } else if (!inject && typeof said['bundleName'] === 'string' && `${said['bundleName']}.js` !== name) {
      problems.add(`\`scripts\` has an entry with \`inject: false\` and the \`bundleName\` ${said['bundleName']}: the file is copied under its own name, ${name}, and what loads it asks for ${said['bundleName']}.js`);
    } else if (scripts.some((other) => other.inject === inject && other.name === name)) {
      problems.add(`\`scripts\` names two files called ${name}, and they are copied to one folder`);
    } else {
      scripts.push({file: toRef(project, file), name, inject});
      scriptAssets.push({glob: name, input: toRef(project, path.dirname(file)), ...(inject ? {output: SCRIPTS_FOLDER} : {})});
    }
  }
  if (scripts.length > 0) {
    const lazy = scripts.filter((script) => !script.inject).map((script) => script.name);
    notes.add(
      `\`scripts\` are copied as they are, ${scripts.some((script) => script.inject) ? `to ${SCRIPTS_FOLDER}/ in the output, and the page loads each with a tag of its own` : 'and the page loads none'}: they aren't joined into one file, minified or given a hash${lazy.length > 0 ? `. ${lazy.join(', ')} ${lazy.length === 1 ? 'is' : 'are'} at the output's root under ${lazy.length === 1 ? 'its' : 'their'} own name, for what loads ${lazy.length === 1 ? 'it' : 'them'}` : ''}`,
    );
  }
  const deployUrl = typeof options['deployUrl'] === 'string' && options['deployUrl'] !== '' ? options['deployUrl'] : null;
  if (deployUrl !== null) {
    notes.add(
      `\`deployUrl\` is \`experimental.renderBuiltUrl\` in the config, which puts it in front of every file the build names${scripts.some((script) => script.inject) ? `, and not in front of the page's own scripts in ${SCRIPTS_FOLDER}/` : ''}. Vite calls the option experimental, and the dev server doesn't read it`,
    );
  }

  // Rendering on a server: the entry the server renders with, and the server itself.
  const localized = i18nOf(project, options, notes);
  let ssr: Shape['ssr'] = null;
  if (isSet(options['ssr']) || isSet(options['prerender']) || isSet(options['appShell']) || isSet(options['outputMode']) || typeof options['server'] === 'string') {
    const said = isObject(options['ssr']) ? options['ssr'] : {};
    if (typeof options['server'] !== 'string') {
      problems.add('it renders on a server (`ssr`, `prerender` or `outputMode`) and names no `server` entry');
    } else if (options['outputMode'] === 'static' || (!isSet(options['ssr']) && options['outputMode'] !== 'server')) {
      problems.add('it prerenders without a server (`outputMode: static`, or `prerender` without `ssr`), and the plugin builds the server with the pages');
    } else if (isSet(options['appShell'])) {
      problems.add("`appShell` is on, which the plugin doesn't render");
    } else if (isObject(options['prerender']) && isSet(options['prerender']['routesFile'])) {
      problems.add("`prerender.routesFile` lists routes in a file, which the plugin doesn't read: it prerenders what the server routes ask for");
    } else if (said['platform'] === 'neutral' || isSet(said['experimentalPlatform'])) {
      problems.add('`ssr.platform` is `neutral`, and the plugin builds the server for Node');
    } else if (!installed.has('@angular/ssr')) {
      problems.add("it renders on a server and @angular/ssr isn't installed, which the plugin renders an Angular CLI app with");
    } else if (localized) {
      problems.add("it renders on a server and builds locales (`localize`), which the plugin doesn't do together yet");
    } else {
      ssr = {
        entry: toRef(project, path.normalize(options['server'])),
        server: typeof said['entry'] === 'string' ? toRef(project, path.normalize(said['entry'])) : null,
        allowedHosts: Array.isArray(security['allowedHosts']) ? security['allowedHosts'].map(String) : null,
      };
    }
  }

  // `dist/<project>` is the builder's own. The application builder writes the browser's files a folder below.
  const outputPath = options['outputPath'];
  const base = String((isObject(outputPath) ? outputPath['base'] : outputPath) ?? path.join('dist', project.name));
  const folder = (key: string): string => path.join(base, String(isObject(outputPath) && typeof outputPath[key] === 'string' ? outputPath[key] : key));

  const all = assetsOf(host, project, options['assets'], problems);
  // A whole folder copied to the output's root is what Vite's public folder is.
  const whole = all.filter((asset) => asset.glob === '**/*' && !asset.output && !asset.ignore);
  const publicAsset = whole.find((asset) => asset.input === 'project:public') ?? whole[0];
  const ownPublic = path.join(project.root, 'public');

  const optimization = options['optimization'] ?? true;
  const optimized = (key: string): boolean => optimization !== false && !(isObject(optimization) && (optimization[key] === false || (isObject(optimization[key]) && optimization[key]['minify'] === false)));
  const sourceMap = options['sourceMap'] ?? false;
  const preprocessor = isObject(options['stylePreprocessorOptions']) ? options['stylePreprocessorOptions'] : {};
  const replacements = (Array.isArray(options['fileReplacements']) ? options['fileReplacements'] : []) as Record<string, string>[];

  const settings: BuildSettings = {
    tsconfig: toRef(project, tsconfigFile),
    polyfills: strings(options['polyfills']).map((p): Ref => (path.extname(p) && host.exists(p) ? toRef(project, p) : `package:${p}`)),
    inlineStyleLanguage: String(options['inlineStyleLanguage'] ?? 'css'),
    fileReplacements: replacements.map((r) => ({replace: toRef(project, r['replace'] ?? r['src']), with: toRef(project, r['with'] ?? r['replaceWith'])})),
    budgets: Array.isArray(options['budgets']) ? options['budgets'] : [],
    assets: [...all.filter((asset) => asset !== publicAsset), ...scriptAssets],
    serviceWorker: serviceWorkerOf(host, project, options, application, problems, notes),
    publicDir: publicAsset?.input ?? (host.exists(ownPublic) && !host.isFile(ownPublic) ? false : 'project:public'),
    i18n: localized,
    base: typeof options['baseHref'] === 'string' ? options['baseHref'] : null,
    define: isObject(options['define']) ? (options['define'] as Record<string, string>) : {},
    deployUrl,
    outDir: toRef(project, application ? folder('browser') : base),
    serverOutDir: ssr ? toRef(project, folder('server')) : null,
    emptyOutDir: options['deleteOutputPath'] !== false,
    sourcemap: sourceMap === true ? true : isObject(sourceMap) && sourceMap['scripts'] !== false ? (sourceMap['hidden'] === true ? 'hidden' : true) : false,
    minify: optimized('scripts'),
    cssMinify: optimized('styles'),
    license: options['extractLicenses'] !== false,
    loadPaths: strings(preprocessor['includePaths']).map((p) => toRef(project, p)),
    sass: isObject(preprocessor['sass']) && Object.keys(preprocessor['sass']).length > 0 ? preprocessor['sass'] : null,
    preserveSymlinks: options['preserveSymlinks'] === true,
    conditions: strings(options['conditions']),
    external: strings(options['externalDependencies']),
  };
  return {settings, shape: {entry: toRef(project, path.normalize(entryFile)), index: toRef(project, path.normalize(indexFile)), styles, scripts, ssr}};
}

/** A proxy file's entries as Vite takes them. The builder converts the same three things before it hands the file to Vite. */
function proxyOf(host: Host, project: Project, file: string, problems: Set<string>, notes: Set<string>): ServeSettings['proxy'] {
  if (!host.isFile(file)) {
    problems.add(`its proxy file, ${file}, doesn't exist`);
    return null;
  }
  if (path.extname(file) !== '.json') {
    notes.add(`${file} is a script, and the config imports it as it is: a key with a glob, the array form and \`pathRewrite\` are for you to change, as Migrating from ng build says under The proxy`);
    return {file: toRef(project, file)};
  }
  let json: unknown;
  try {
    json = parseJson(host.read(file)!, file);
  } catch (error) {
    problems.add(`its proxy file can't be read: ${(error as Error).message}`);
    return null;
  }
  // The array form names its paths in `context`.
  const pairs: [string, unknown][] = Array.isArray(json)
    ? json.flatMap((entry): [string, unknown][] => (isObject(entry) ? strings(entry['context']).map((context) => [context, entry]) : []))
    : isObject(json)
      ? Object.entries(json)
      : [];
  const entries = pairs.map(([written, value]): ProxyEntry => {
    // Vite matches a key as a prefix. `/api/**` and `/api/*` are what that prefix matches.
    const key = written.replace(/\/\*{1,2}$/, '');
    if (!key.startsWith('^') && /[*?{}[\]!]|[@+]\(/.test(key)) {
      problems.add(`its proxy file has the path ${written}, a glob the generator can't write as a prefix or a regular expression for Vite`);
    }
    // A string is the target alone.
    const {context: _context, pathRewrite, logLevel: _logLevel, ...options} = isObject(value) ? value : {target: value};
    return {key, options, rewrite: isObject(pathRewrite) ? Object.entries(pathRewrite).map(([from, to]) => [from, String(to)]) : []};
  });
  return {file: toRef(project, file), entries};
}

function serveSettings(host: Host, project: Project, options: Options, problems: Set<string>, notes: Set<string>): ServeSettings {
  for (const option of Object.keys(options)) {
    if (!SERVE_OPTIONS.has(option) && !SERVE_UNUSED.has(option)) {
      problems.add(`\`${option}\` of the dev-server target is an option the generator doesn't know`);
    }
  }
  if (isSet(options['esbuildMiddleware'])) {
    problems.add("`esbuildMiddleware` names middleware for @nx/angular's dev server, which Vite doesn't load");
  }
  if (isSet(options['define'])) {
    notes.add("the dev-server target's `define` isn't carried over: Vite's `define` applies to the build too, so it's for you to pick by `command`");
  }
  if (options['liveReload'] === false) {
    notes.add("`liveReload: false` isn't carried over: `server.hmr: false` stops Vite from sending anything when a file changes");
  }
  if (isSet(options['servePath'])) {
    notes.add("`servePath` isn't carried over: Vite's `base` is where the dev server serves the app");
  }
  if (options['prebundle'] === false) {
    notes.add("`prebundle: false` isn't carried over: `optimizeDeps` says what Vite bundles ahead");
  }
  let https: ServeSettings['https'] = null;
  if (options['ssl'] === true) {
    if (typeof options['sslKey'] === 'string' && typeof options['sslCert'] === 'string') {
      https = {key: toRef(project, options['sslKey']), cert: toRef(project, options['sslCert'])};
    } else {
      notes.add("`ssl` without a key and a certificate isn't carried over: @vitejs/plugin-basic-ssl makes a certificate, as the old dev server did");
    }
  }
  const allowedHosts = options['allowedHosts'];
  const prebundle = options['prebundle'];
  return {
    // The old dev server's own, where the target names none. Vite's is 5173.
    port: typeof options['port'] === 'number' ? options['port'] : 4200,
    host: typeof options['host'] === 'string' && options['host'] !== 'localhost' ? options['host'] : null,
    open: options['open'] === true,
    https,
    headers: isObject(options['headers']) && Object.keys(options['headers']).length > 0 ? (options['headers'] as Record<string, string>) : null,
    allowedHosts: allowedHosts === true || options['disableHostCheck'] === true ? true : Array.isArray(allowedHosts) && allowedHosts.length > 0 ? allowedHosts.map(String) : null,
    proxy: typeof options['proxyConfig'] === 'string' ? proxyOf(host, project, path.normalize(options['proxyConfig']), problems, notes) : null,
    hmr: options['hmr'] !== false,
    watch: options['watch'] === false ? 'off' : typeof options['poll'] === 'number' ? options['poll'] : null,
    exclude: isObject(prebundle) ? strings(prebundle['exclude']) : [],
  };
}

/** The target a `project:target:configuration` string names, when it's `name` of `project`: its configuration, `''` for none. */
export function namesTarget(value: unknown, project: Project, name: string, sameProject: boolean): string | undefined {
  if (typeof value !== 'string' || !/^[^:\s]*:[^:\s]+(:[^:\s]*)?$/.test(value)) {
    return undefined;
  }
  const [projectName, targetName, configuration = ''] = value.split(':');
  return targetName === name && (projectName === project.name || (projectName === '' && sameProject)) ? configuration : undefined;
}

/** The dev-server targets of `project` that serve its target `name`, `serve` first. */
export function serveTargets(workspace: Workspace, project: Project, name: string): string[] {
  return Object.keys(project.targets)
    .filter((serve) => {
      const target = resolveTarget(workspace, project, serve);
      const said = [target?.options, ...Object.values(target?.configurations ?? {})].map((options) => options?.['buildTarget'] ?? options?.['browserTarget']);
      return isDevServer(target) && said.some((value) => namesTarget(value, project, name, true) !== undefined);
    })
    .sort((a, b) => Number(b === 'serve') - Number(a === 'serve') || (a < b ? -1 : 1));
}

/**
 * Reads an app's build target, already merged with nx.json's default, and the dev-server target
 * that serves it. `installed` is every package the workspace's package.json lists.
 */
export function planApp(host: Host, workspace: Workspace, project: Project, name: string, target: Target, installed: ReadonlySet<string>): AppPlan {
  const problems = new Set<string>();
  const notes = new Set<string>();
  const executor = target.executor ?? '';
  const defaults = layers(target.defaultConfiguration);
  if (defaults.length > 1) {
    problems.add(`its default configuration is several (${defaults.join(', ')}), and a mode of Vite is one name`);
  }
  const usualMode = defaults[0] ?? '';
  const read = (configuration: string) => appSettings(host, project, executor, targetOptions(target, project, configuration), installed, problems, notes);
  const usual = read(usualMode);
  const byMode = new Map<string, BuildSettings>();
  for (const configuration of Object.keys(target.configurations ?? {})) {
    const {settings, shape} = configuration === usualMode ? usual : read(configuration);
    byMode.set(configuration, settings);
    const differs = (['entry', 'index', 'styles', 'scripts', 'ssr'] as const).filter((key) => JSON.stringify(shape[key]) !== JSON.stringify(usual.shape[key]));
    const said = {entry: 'browser', index: 'index', styles: 'styles', scripts: 'scripts', ssr: 'ssr'};
    if (differs.length > 0) {
      problems.add(`its configuration ${configuration} sets ${differs.map((key) => `\`${said[key]}\``).join(' and ')} differently, and an app has one index.html and one layout`);
    }
  }
  const hashing = targetOptions(target, project, usualMode)['outputHashing'] ?? 'none';
  if (hashing !== 'all') {
    notes.add(`\`outputHashing\` is ${String(hashing)}, and Vite puts a hash in every file name: \`build.rolldownOptions.output\` sets the names`);
  }

  // The dev server: what its default configuration sets, and which build configuration each of its own serves.
  let serve: ServePlan | null = null;
  const [serveName, ...others] = serveTargets(workspace, project, name);
  if (serveName !== undefined) {
    const serveTarget = resolveTarget(workspace, project, serveName)!;
    const built = (configuration: string): string => {
      const said = targetOptions(serveTarget, project, configuration);
      // Without a configuration the build target's default is built, as Architect resolves it.
      return namesTarget(said['buildTarget'] ?? said['browserTarget'], project, name, true) || usualMode;
    };
    const serveDefaults = layers(serveTarget.defaultConfiguration);
    const modes = new Map(Object.keys(serveTarget.configurations ?? {}).map((configuration) => [configuration, built(configuration)]));
    const extra = Object.entries(serveTarget.configurations ?? {})
      .filter(([configuration, values]) => !serveDefaults.includes(configuration) && Object.keys(values ?? {}).some((option) => option !== 'buildTarget' && option !== 'browserTarget'))
      .map(([configuration]) => configuration);
    if (extra.length > 0) {
      notes.add(`the dev-server target's ${extra.length === 1 ? 'configuration' : 'configurations'} ${extra.join(', ')} set${extra.length === 1 ? 's' : ''} more than the build to serve, which isn't carried over: the config has what its default sets`);
    }
    serve = {name: serveName, target: serveTarget, settings: serveSettings(host, project, targetOptions(serveTarget, project), problems, notes), modes, usual: built(serveTarget.defaultConfiguration ?? '')};
    for (const other of others) {
      notes.add(`its target \`${other}\` serves the same build and stays as it is: a project has one dev server in its config`);
    }
  }

  const tsconfig = usual.settings.tsconfig;
  const tsconfigFile = tsconfig.startsWith('project:') ? path.join(project.root, tsconfig.slice('project:'.length)) : tsconfig.slice(tsconfig.indexOf(':') + 1);
  return {
    kind: 'app',
    shape: usual.shape,
    usual: usual.settings,
    usualMode,
    byMode,
    tsconfigPaths: compilerOption(host, tsconfigFile, 'paths') !== undefined,
    decoratorMetadata: compilerOption(host, tsconfigFile, 'emitDecoratorMetadata') === true,
    less: installed.has('less'),
    serve,
    problems: [...problems],
    notes: [...notes],
  };
}

/**
 * Reads the build target of a library that ng-packagr builds. The plugin's library build reads
 * ng-package.json itself, so the config only says which library, and which tsconfig.
 */
export function planLibrary(host: Host, project: Project, target: Target, installed: ReadonlySet<string>): LibraryPlan {
  const problems = new Set<string>();
  const notes = new Set<string>();
  const known = new Set(['project', 'tsConfig', 'watch', 'poll']);
  const defaults = layers(target.defaultConfiguration);
  if (defaults.length > 1) {
    problems.add(`its default configuration is several (${defaults.join(', ')}), and a mode of Vite is one name`);
  }
  const usualMode = defaults[0] ?? '';
  const said = targetOptions(target, project, usualMode)['project'];
  const file = typeof said === 'string' ? path.normalize(said) : path.join(project.root, 'ng-package.json');
  let ngPackage: {inlineStyleLanguage?: string; lib?: {styleIncludePaths?: string[]; cssUrl?: string; sass?: unknown}} | undefined;
  if (path.extname(file) !== '.json') {
    problems.add(`its package file, ${file}, is a script, and the plugin's library build reads an ng-package.json`);
  } else if (typeof said === 'string' && !host.isFile(file)) {
    problems.add(`its package file, ${file}, doesn't exist`);
  } else {
    try {
      ngPackage = readJson(host, file);
    } catch (error) {
      problems.add(`its package file can't be read: ${(error as Error).message}`);
    }
  }
  // The tsconfig the library build finds when the target names none: one in Vite's root, which is
  // the project's folder. One beside an ng-package.json somewhere else has to be named.
  const names = ['tsconfig.lib.prod.json', 'tsconfig.lib.json', 'tsconfig.json'];
  const inRoot = names.map((name) => path.join(project.root, name)).find((candidate) => host.isFile(candidate));
  const beside = inRoot ? undefined : names.map((name) => path.join(path.dirname(file), name)).find((candidate) => host.isFile(candidate));
  const tsconfigOf = (configuration: string): Ref | null => {
    const options = targetOptions(target, project, configuration);
    for (const option of Object.keys(options)) {
      if (!known.has(option)) {
        problems.add(`\`${option}\` is an option the generator doesn't know`);
      }
    }
    const named = options['tsConfig'];
    if (typeof named === 'string' && !host.isFile(named)) {
      problems.add(`its tsconfig, ${named}, doesn't exist`);
    }
    return typeof named === 'string' ? toRef(project, path.normalize(named)) : beside ? toRef(project, beside) : null;
  };
  const usual = tsconfigOf(usualMode);
  const byMode = new Map(Object.keys(target.configurations ?? {}).map((configuration) => [configuration, tsconfigOf(configuration)]));
  if (!host.isFile(path.join(path.dirname(file), 'package.json'))) {
    problems.add(`${path.dirname(file) || 'the workspace root'} has no package.json beside its ng-package.json, which names the package`);
  }
  if (target.executor === '@nx/angular:ng-packagr-lite') {
    notes.add("it built incrementally (`@nx/angular:ng-packagr-lite`), for an app that reads the library from `dist/`. The new target writes the whole package, and an app on the plugin compiles the library from its source: Buildable and publishable libraries, on the Nx page, says when a library still needs a build");
  }
  if (strings(ngPackage?.lib?.styleIncludePaths).length > 0) {
    notes.add("`lib.styleIncludePaths` in ng-package.json is in the config as Sass's `loadPaths`: the library build reads no include paths from the file, and warns that it has them");
  }
  if (isSet(ngPackage?.lib?.sass)) {
    notes.add("`lib.sass` in ng-package.json isn't carried over: Sass's options go in the config's `css.preprocessorOptions`");
  }

  const tsconfigFile = usual ? (usual.startsWith('project:') ? path.join(project.root, usual.slice('project:'.length)) : usual.slice(usual.indexOf(':') + 1)) : inRoot;
  if (!tsconfigFile) {
    problems.add("it has no tsconfig: no `tsConfig`, and no tsconfig.lib.prod.json, tsconfig.lib.json or tsconfig.json in the project's folder or beside its ng-package.json");
  }
  return {
    kind: 'library',
    packageDir: path.dirname(file) === (project.root || '.') ? null : toRef(project, path.dirname(file)),
    usual,
    usualMode,
    byMode,
    inlineStyleLanguage: ngPackage?.inlineStyleLanguage ?? 'css',
    // The plugin reads `inlineStyleLanguage` from the file and not the include paths, which go to Vite.
    loadPaths: strings(ngPackage?.lib?.styleIncludePaths).map((dir) => toRef(project, path.join(path.dirname(file), dir))),
    tsconfigPaths: tsconfigFile !== undefined && compilerOption(host, tsconfigFile, 'paths') !== undefined,
    decoratorMetadata: tsconfigFile !== undefined && compilerOption(host, tsconfigFile, 'emitDecoratorMetadata') === true,
    less: installed.has('less'),
    problems: [...problems],
    notes: [...notes],
  };
}
