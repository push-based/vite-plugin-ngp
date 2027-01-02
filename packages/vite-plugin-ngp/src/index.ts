import {createHash} from 'node:crypto';
import {EventEmitter, once} from 'node:events';
import * as fs from 'node:fs';
import {createRequire, isBuiltin} from 'node:module';
import {availableParallelism} from 'node:os';
import * as path from 'node:path';
import {
  isCSSRequest,
  transformWithOxc,
  type DepOptimizationOptions,
  type DevEnvironment,
  type EnvironmentModuleGraph,
  type EnvironmentModuleNode,
  type Plugin,
  type ResolvedConfig,
  type Rolldown,
  type UserConfig,
  type ViteDevServer,
} from 'vite';
import {dependencyClosure, findAngularLibraries, mainFileOf, packagePathPattern, packagePattern} from './angular-libraries.js';
import {
  angularSsrDevMiddleware,
  angularSsrPlugin,
  MAIN_SERVER_ID,
  SERVER_ID,
  usesAngularSsr,
  type AngularSsrFiles,
} from './angular-ssr.js';
import {assetsPlugin, validateAssets, type AssetPattern} from './assets.js';
import {budgetsPlugin, type Budget} from './budgets.js';
import {bundledDevPlugin, importLinked, isBundledDev, type EngineUpdate, type LinkedStylesheets} from './bundled-dev.js';
import {dependencyScanPlugin} from './dependency-scan.js';
import {diagnosticLog, readEachOnce} from './diagnostic-log.js';
import {AheadProgram, ANGULAR_CODE, BuildCompiler, type ProgramCompiler, type SharedProgram} from './build-ahead.js';
import {CompilePool} from './compile-pool.js';
import {isResource, NgpCompiler, withoutLocation, type CompilerOptions, type ComponentStyle, type HmrUpdate, type InlineStylePreprocessor, type TransformResult} from './compiler.js';
import {
  loadPendingUpdates,
  PENDING_EVENT,
  RESOLVED_UPDATES_CLIENT,
  UPDATE_EVENT,
  UPDATES_CLIENT,
  UPDATES_CLIENT_CODE,
} from './component-updates.js';
import {writeEntryTsconfig, writeFullTsconfig} from './entry-tsconfig.js';
import {addEventDispatchContract, serverTemplatePlugin} from './event-dispatch.js';
import {i18nPlugin, type I18nApi, type I18nOptions} from './i18n.js';
import {serviceWorkerPlugin, validateServiceWorker} from './service-worker.js';
import type {LibraryOptions} from './library.js';
import {EXTENDED_DIAGNOSTIC_CODES} from './extended-diagnostics.js';
import {LINKER_MARKER, linkerKey, withoutSourceMapComment} from './linker-filter.js';
import type {LinkHookOptions} from './link-hook.js';
import {keptPageStyles} from './kept-page-styles.js';
import {COMPILED_MODULE_CANDIDATE, isSideEffectFree, optimize, OPTIMIZER_CANDIDATE} from './optimizer.js';
import {nativeBindingPath, resolveToolchain, type Engine} from './ngp-api.js';
import {fetchInvalidated, importForPage, invalidate, serverEditsPlugin} from './server-edits.js';
import {canShareAnalyzer} from './shared-analyzer.js';
import {setupOf} from './setup.js';
import {StartThreads} from './start-threads.js';
import {KeptProgram} from './kept-program.js';
import {PluginEdits} from './plugin-edits.js';
import {fileReader, readProgram, type ReadingProgram} from './program-files.js';
import {cacheScope, OutputCache, stableJson, toolchainId} from './output-cache.js';
import {polyfillImports, polyfillsPlugin, usesZone, zoneAsyncPlugin} from './polyfills.js';
import {EditChecks} from './type-check-edits.js';
import {vitestSetupPlugin} from './vitest-setup.js';
import {Tsconfig} from './tsconfig.js';
import {
  buildReport,
  FIRST_CHECK_QUIET_MS,
  OVERLAY_CLIENT,
  OVERLAY_CLIENT_ID,
  OVERLAY_CLIENT_URL,
  ServerActivity,
  startDevTypeCheck,
  TypeChecker,
  type TypeCheckResult,
} from './type-check.js';
import {
  devStylesheetUrl,
  inlineStylePreprocessor,
  inlineStylesheets,
  isComponentStylesheet,
  INLINE_STYLE_LANGUAGES,
  rewriteToUrls,
  stylesheetsIn,
  stylesheetImportsPlugin,
  stylesPlugin,
  type StylesPluginContext,
} from './styles.js';
import {readWritten} from './read-written.js';
import {seeTroubleshooting} from './troubleshooting.js';
import {vitePath} from './windows-paths.js';

export type {AssetPattern} from './assets.js';
export type {Budget} from './budgets.js';

export interface NgpPluginOptions {
  /**
   * Directory holding an ngp build: `preprocessor/api.js` and `engines/`. Defaults to the
   * NGP_TOOLCHAIN environment variable, then to the build bundled in the published package.
   */
  toolchain?: string;
  /** Analyzer engine. Defaults to `native`, with no fallback to wasm. */
  engine?: Engine;
  /**
   * The app's tsconfig, relative to Vite's root. Defaults to tsconfig.app.json, else tsconfig.json.
   * Under Vitest, tsconfig.spec.json comes first.
   */
  tsconfig?: string;
  /**
   * Entry modules, relative to Vite's root. Defaults to `src/main.ts`, `src/main.server.ts` and
   * the `ssr` entry when one is named, each only when it exists. Setting it replaces that default,
   * so list `src/main.ts` too. Under Vitest it defaults to none: the analyzer reads each spec, and
   * what it imports, when Vitest asks for it.
   */
  entries?: string[];
  /**
   * Give the analyzer a generated tsconfig that lists only `entries`, which keeps edits from
   * costing time proportional to project size. Defaults to true.
   */
  entryOnlyTsconfig?: boolean;
  /**
   * Component HMR in the dev server: edits to an external template, and `.ts` edits that only
   * change a component's inline `template` or `styles`, update the running component in place.
   * Defaults to true. Ignored in builds.
   */
  hmr?: boolean;
  /**
   * Server-side rendering. Ignored under Vitest. `true` means the entry is `src/main.server.ts`.
   * Off by default. `vite build` builds the client into `<build.outDir>/client` and the server
   * into `<build.outDir>/server` (`build.outDir` defaults to `dist`).
   *
   * When the app depends on `@angular/ssr`, it's rendered the Angular CLI's way: the entry
   * default-exports the bootstrap function, `src/server.ts` (`server`) is the Node server built on
   * `AngularNodeAppEngine`, server routes set each route's render mode, and `vite build`
   * prerenders the routes that ask for it. Without `@angular/ssr`, the entry default-exports
   * `render(url: string, document: string): Promise<string>`, which turns index.html into the
   * rendered page, and the app serves the build itself, passing `render` the build's
   * `server/index.server.html`: index.html plus the script `withEventReplay()` needs. Either way
   * the dev server renders every page request.
   */
  ssr?: boolean | SsrOptions;
  /**
   * Type-check templates and TypeScript: TypeScript 7 (`tsgo`) checks the app's sources together
   * with ngp's type-check blocks, in a child process, and errors in a block are reported at their
   * template location. In dev, errors show in the terminal and Vite's error overlay after each
   * edit, without holding up transforms or HMR. `vite build` fails on any error. Defaults to true,
   * except under Vitest.
   */
  typeCheck?: boolean;
  /**
   * Which TypeScript 7 runs the check: `tsgo`, Microsoft's Go port, which the plugin installs, or
   * `tsrs`, Oxc's Rust port, which your app installs (`npm install -D tsrs`). Defaults to `tsgo`.
   */
  typeChecker?: 'tsgo' | 'tsrs';
  /**
   * Swap source files, like angular.json's `fileReplacements`: every import of `replace` gets the
   * content of `with`, in Vite and in ngp's analyzer. Paths are relative to Vite's root. Applies in
   * dev and in builds, so pick the list by `mode` in your Vite config.
   */
  fileReplacements?: {replace: string; with: string}[];
  /**
   * Size budgets checked after `vite build`, in angular.json's format. A `maximumError` breach
   * fails the build, a `maximumWarning` breach logs a warning.
   */
  budgets?: Budget[];
  /**
   * Files copied into the build and served by the dev server, like angular.json's `assets`, in
   * its object form: every file `glob` matches below `input` goes to `output`, at the same path
   * below it. `input` is relative to Vite's root. Ignored under Vitest. The string form isn't
   * taken: write `"src/favicon.ico"` as `{glob: 'favicon.ico', input: 'src'}`.
   */
  assets?: AssetPattern[];
  /**
   * The path to `ngsw-config.json`, relative to Vite's root, like angular.json's `serviceWorker`.
   * `vite build` then writes `ngsw.json`, the manifest `@angular/service-worker` loads, and copies
   * `ngsw-worker.js` and `safety-worker.js` into the browser build, after everything else is
   * written. Needs `@angular/service-worker` installed. Does nothing in the dev server or under
   * Vitest.
   */
  serviceWorker?: string | false;
  /**
   * Modules imported before the app, like angular.json's `polyfills`: package names or files
   * relative to Vite's root. `zone.js` also loads `zone.js/node` on the server, and makes the
   * plugin rewrite `async`/`await` so zone.js can track it.
   */
  polyfills?: string[];
  /**
   * The language of components' inline `styles`, like angular.json's `inlineStyleLanguage`:
   * `'css'`, `'scss'`, `'sass'` or `'less'`. With a preprocessor's, each inline style is compiled
   * by Vite's CSS pipeline, under Vite's `css` options, before ngp scopes it: the preprocessor,
   * then your PostCSS config. Defaults to `'css'`. `<style>` elements in templates are plain CSS
   * either way.
   */
  inlineStyleLanguage?: 'css' | 'scss' | 'sass' | 'less';
  /**
   * Give plain-CSS inline `styles` to Vite's CSS pipeline before ngp scopes them, as `ng serve`
   * and `ng build` give them to theirs: `@import` inlining and your PostCSS config, under Vite's
   * `css` options. Defaults to true. `false` ships them as written. Does nothing with a
   * preprocessor's `inlineStyleLanguage`, whose styles always go through it.
   */
  processInlineCss?: boolean;
  /**
   * Angular i18n: `i18n` attributes and `$localize`. `vite build` writes one folder per locale,
   * translated at build time. The dev server serves `devLocale`, translated at runtime. Off by
   * default: without it, `$localize` messages need `@angular/localize/init` loaded by the app.
   */
  i18n?: I18nOptions;
  /**
   * Keep compiled output between runs, so `vite build` and Vitest skip ngp's code generation, the
   * linker and the build optimizer for every module whose inputs are unchanged. The dev server
   * never uses it. Defaults to true, which keeps it in `vite-plugin-ngp/cache` under Vite's
   * `cacheDir`, a different directory for every Vitest project.
   *
   * `{dir}` names the directory instead, absolute or relative to Vite's `root`. Give every
   * project of a workspace the same one and each Angular library is linked once for all of them,
   * not once per project. Only the directory changes: every entry keeps its key, so it's still
   * read only where everything its output depends on is the same.
   */
  cache?: boolean | {dir?: string};
  /**
   * The root of the workspace this project is one of, absolute or relative to Vite's `root`. ngp
   * then writes paths in compiled code relative to it, not to the folder that holds the tsconfig:
   * the file in a class's debug info and in a component's HMR id. A module then compiles to the
   * same code whichever project asks for it, and projects that also share `cache.dir` and have
   * the same compiler options compile it once between them. Default: the tsconfig's folder.
   */
  workspaceRoot?: string;
  /**
   * Build an Angular library: `vite build` compiles it partially, for its consumer's build to
   * link, and writes the package ng-packagr would, from the same `ng-package.json`. The dev server
   * and Vitest aren't affected. Needs `rolldown-plugin-dts` installed. Default: false.
   */
  library?: boolean | LibraryOptions;
  /**
   * Test-only behaviour, for specs written for TestBed under JIT. Applies under Vitest only, and
   * is ignored in the dev server and in builds, so it can sit in a Vite config both share. Off by
   * default: without it, specs compile exactly like the app.
   */
  test?: TestOptions;
}

export interface SsrOptions {
  /** The server entry, relative to Vite's root. Defaults to `src/main.server.ts`. */
  entry?: string;
  /**
   * With `@angular/ssr`: the Node server, relative to Vite's root, built into
   * `<build.outDir>/server/server.js`. In dev, the plugin hands requests to its `reqHandler`
   * export. Defaults to `src/server.ts` when that file exists.
   */
  server?: string;
  /**
   * With `@angular/ssr`: the hosts the server renders pages for, written into the build's
   * manifest like angular.json's `security.allowedHosts`. `AngularNodeAppEngine` answers any other
   * Host with 400. Defaults to `['localhost']`. The dev server leaves the check to Vite's
   * `server.allowedHosts`.
   */
  allowedHosts?: string[];
}

export interface TestOptions {
  /**
   * Keep what `TestBed.overrideComponent`, `overrideModule` and `overrideTemplate` need to
   * recompile a class with JIT: libraries are linked with `linkerJitMode`, and `ngJitMode` is
   * `true`, so NgModules keep their scopes (`ɵɵsetNgModuleScope`). And `@defer` dependencies stay
   * static imports, so class metadata is set synchronously, as under JIT: specs that never call
   * `compileComponents()`, and ng-mocks' `MockComponent()`, work with such components. Without it,
   * an overridden component sees nothing from the NgModules it imports.
   */
  jitCompat?: boolean;
  /**
   * Leave Angular libraries to Node, and link each one as Node loads it, from the output cache.
   * By default the plugin has Vitest inline them, and Vitest then transforms every library once
   * per project, which no cache of the plugin's can serve. For a workspace with many Vitest
   * projects. `vi.mock` then reaches a library only where your own code imports it, as for any
   * external module. Needs pool `forks` or `threads`. Browser mode ignores it.
   */
  externalLibraries?: boolean;
  /**
   * Report Angular's extended diagnostics (NG81xx, NG8011 and NG8021) as warnings in specs, whatever
   * category `angularCompilerOptions.extendedDiagnostics` gives them. A check the tsconfig
   * suppresses stays suppressed. Builds and the dev server still report them as configured.
   */
  extendedDiagnostics?: 'warning';
  /**
   * Drop the template scope errors TestBed resolves at runtime: NG8001 to NG8004 (unknown
   * element, property, reference and pipe) in non-standalone components, which get their scope
   * from `TestBed.configureTestingModule({declarations})`, and in components declared in a spec
   * file; and NG8008 (missing required input) in components declared in a spec file. These are
   * real errors elsewhere, so leave it off unless specs need it.
   */
  runtimeScopes?: boolean;
  /**
   * Whether specs get the `polyfills`: imported ahead of the setup files, and with `zone.js`
   * among them every test run in zone.js's ProxyZone. Defaults to `true`. `false` is for a suite
   * whose own setup file loads zone.js, in an order it depends on. `polyfills` then only tells
   * the plugin the app runs on zone.js, so it rewrites `async` functions for it.
   */
  polyfills?: boolean;
}

/** What the compiler plugin shares with the other plugins. */
interface CompilerApi extends StylesPluginContext {
  /** The entry modules, as absolute paths. */
  entries(): string[];
  /** The output cache, in builds and under Vitest with the `cache` option on. Null otherwise. */
  cache(): OutputCache | null;
  /** A dev server's requests and compiles. */
  activity: ServerActivity;
  /** A dev server's: see start-threads.ts. */
  startThreads: StartThreads;
  /** Has this environment's build take its modules from the program others use too. */
  shareProgram(shared: SharedProgram): void;
  /** Whether a build's type-check runs while Rolldown renders the chunks. One compiled ahead is done by then. */
  checksWhileRendering(): boolean;
  /** Waits for a build's type-check. Type errors fail the build. */
  reportTypeCheck(context: {error(message: string): never}): Promise<void>;
  /** Each component stylesheet in an app module, from the browser compiler's analyzer. */
  componentStyles(file: string): Promise<ComponentStyle[]>;
  /** The `@angular/ssr` files, once Vite's root is known. Null without `@angular/ssr`. */
  angularSsr(): AngularSsrFiles | null;
  /** The component stylesheets Vite has compiled, in its bundled dev mode. */
  linked: LinkedStylesheets;
}

/**
 * File replacements, both ways, as absolute paths in Vite's form (`vitePath`). Filled in once Vite's
 * root is known.
 */
interface Replacements {
  /** Replaced file to replacement. */
  byFile: Map<string, string>;
  /** Replacement to the files with its text: those it replaces, and itself, unless that's replaced too. */
  byReplacement: Map<string, string[]>;
}

export type {I18nOptions} from './i18n.js';
export type {LibraryOptions} from './library.js';
export {extractMessages, type ExtractOptions} from './extract.js';

type Consumer = 'client' | 'server';
type RolldownPlugin = Rolldown.Plugin;

/**
 * The slice of Vitest's `configureVitest` hook this plugin uses, typed by hand so the plugin
 * doesn't depend on Vitest.
 */
interface VitestPluginContext {
  vitest: {watcher: {onFileChange(file: string): void}};
  project: {config: {setupFiles: string[]; pool?: string; browser?: {enabled?: boolean}}};
  /** Called only when Vitest's fsModuleCache is on. `false` keeps a module out of the cache. */
  defineCacheKeyGenerator(generator: (context: {id: string}) => string | false | undefined): void;
}

/** What a component was sent for an edit. */
interface ComponentUpdate {
  code: string;
  /** When it was asked for, by `clock`. */
  made: number;
  /** As the page was told. It asks for the update by it. */
  timestamp: number;
  /** The component has been compiled since, for a page that then has the edit. */
  isCompiled: boolean;
}

/** The code of a `.ts` file's modules, as the page has them. */
type CodeOf = (tsFile: string) => string[];

/** What an edit did to the analysis, in Vite's bundled dev mode. */
interface AnalyzedEdit {
  /** Null once the file is gone. */
  content: string | null;
  /** The content before, if the analyzer knew the file. */
  previous: string | undefined;
  stale: string[];
  /** Whether the page got a `.ts` edit in place, once that's asked. */
  inPlace?: Promise<boolean>;
}

/**
 * A build of the whole bundle, in Vite's bundled dev mode, from its first compile until it's over.
 * Rolldown's engine watches a file only from the end of the build that first loads it, so a save in
 * between gets no `hotUpdate`.
 */
interface BundleBuild {
  /** When it began to read the files, by `Date.now()`. */
  since: number;
  /** Whether an edit came that one of its modules may have been compiled before. */
  isBehind: boolean;
  /** Set once the plugin has asked that: an edit that's taken in later asks for a build itself. */
  isOver: boolean;
  /** The text of each file that was found changed after the build, with no report of it. */
  found: Map<string, string | null>;
}

/** What the plugin asks of Rolldown's dev engine, which Vite keeps to itself. */
interface BundleEngine {
  triggerFullBuild(): void;
  ensureCurrentBuildFinish(): Promise<void>;
  ensureLatestBuildOutput(): Promise<void>;
}

/** In front of a component's id, which a page names, and could be `error`. */
const FETCHED = 'fetched:';

/** A change to a `.ts` file, as the watcher reported it. */
interface TsEdit {
  at: number;
  content: string | undefined;
  /** Whether the browser's hotUpdate applied the change in place. */
  inPlace: Promise<boolean>;
  settle: (inPlace: boolean) => void;
}

const TS_MODULE = /\.[cm]?ts$/;
const TYPE_CHECK_CLIENT = /^\0vite-plugin-ngp:type-check-client$/;
const UPDATES_CLIENT_FILTER = /^\0ngp:pending-updates$/;
/** `DEBUG=vite-plugin-ngp` logs every module ngp compiles, with its time. */
const debug = /(?:^|,)vite-plugin-ngp(?:,|$)/.test(process.env['DEBUG'] ?? '');

/**
 * Times the steps of one template update, for `DEBUG=vite-plugin-ngp`. The first step is the
 * watcher's: from the file's write to its report.
 */
class Spans {
  private last = performance.now();
  private readonly parts: string[];
  constructor(file: string) {
    const written = fs.statSync(file, {throwIfNoEntry: false})?.mtimeMs ?? Date.now();
    this.parts = [`watcher ${(Date.now() - written).toFixed(1)}`];
  }
  lap(name: string) {
    const now = performance.now();
    this.parts.push(`${name} ${(now - this.last).toFixed(1)}`);
    this.last = now;
  }
  toString() {
    return this.parts.join(', ') + ' ms';
  }
}

/**
 * How long after its write a template update waits for the rest of its save, when its template may
 * need it. An editor saving all files, a git checkout or a rename across files writes them within a
 * few milliseconds.
 */
const EDIT_BATCH_MS = 50;

/** How long the stylesheets made from a template wait for the page to fetch it. There may be no page. */
const FETCH_MS = 100;

/** The members the templates in ngp's output read, `''` standing for one whose name isn't in the code. */
function membersRead(code: string): string[] {
  return Array.from(code.matchAll(/\bctx(?:_r\d+)?(?:\.([\w$\u0080-\uffff]+)|\[)/g), ([, name]) => name ?? '');
}

/**
 * Whether the updates' templates read only members that the page has: those its templates read
 * already, and those `source`, the class on the page, names. The first are what the class inherits,
 * and what a structural directive gives its view. A template that reads another is half of a save
 * that changes the class too.
 */
function readsOnly(updates: HmrUpdate[], onPage: ReadonlySet<string>, source: string): boolean {
  const named = new Set(source.match(/[\w$\u0080-\uffff]+/g));
  return updates.every(({code}) => membersRead(code).every((name) => name && (onPage.has(name) || named.has(name) || CONTEXT_NAMES.has(name))));
}

/** What an `@for` or an `ng-template` view's own context holds. */
const CONTEXT_NAMES = new Set(['$implicit', '$index', '$count']);

/**
 * How long a template update waits for the watcher to report a class change that's already on
 * disk. FSEvents on macOS can report one save's files about 100 ms apart.
 */
const PENDING_EDIT_MS = 1000;

/**
 * The most threads a build compiles on, whatever the machine, and then half its cores: the
 * analyzer, the type-check and Rolldown want the rest. On four cores a third and a fourth thread
 * took 3% off a build of 10,600 modules and added 4% to one of 5,000 (decision 143).
 */
const MOST_THREADS = 8;

export function ngp(options: NgpPluginOptions = {}): Plugin[] {
  const replacements: Replacements = {byFile: new Map(), byReplacement: new Map()};
  const compiler = compilerPlugin(options, replacements);
  const jitCompat = isVitest() && options.test?.jitCompat === true;
  const polyfills = polyfillsOf(options);
  validateAssets(options.assets);
  validateServiceWorker(options.serviceWorker);
  // Specs load no page, so there is nothing to serve the files to.
  const assets = options.assets?.length && !isVitest() ? assetsPlugin(options.assets) : null;
  const i18n = options.i18n
    ? i18nPlugin(options.i18n, () => compiler.api.entries(), !!options.ssr && !isVitest(), (fileName) => assets?.api.copied(fileName) ?? false, () => compiler.api.cache())
    : null;
  const plugins: Plugin[] = [
    compiler,
    typeCheckReportPlugin(compiler.api),
    ...(options.fileReplacements?.length ? [fileReplacementsPlugin(options.fileReplacements, replacements)] : []),
    // Measures component stylesheets before the styles plugin scopes them.
    ...(options.budgets?.length ? [budgetsPlugin(options.budgets, compiler.api)] : []),
    // Ahead of the i18n plugin: both write in `generateBundle` with `order: 'post'`, and i18n has
    // to find the copied files in the bundle to put them in every locale's folder.
    ...(assets ? [assets] : []),
    stylesPlugin(compiler.api),
    stylesheetImportsPlugin(compiler.api),
    ...(isVitest() ? [] : [keptPageStyles({cache: compiler.api.cache, activity: compiler.api.activity})]),
    bundledDevPlugin(compiler.api, compiler.api.linked),
    linkerPlugin(compiler.api, jitCompat),
    ...optimizerPlugin(compiler.api),
    ...(polyfills.length > 0 ? [polyfillsPlugin(polyfills, () => compiler.api.entries())] : []),
    ...(usesZone(polyfills) ? [zoneAsyncPlugin(() => compiler.api.cache())] : []),
    // Specs have no entry module to put the polyfills in front of, and no `$localize` from the
    // i18n option's dev server: a setup file loads them.
    ...(isVitest() ? [vitestSetupPlugin(options.test?.polyfills === false ? [] : options.i18n ? [...polyfills, '@angular/localize/init'] : polyfills)] : []),
    ...(i18n ? [i18n] : []),
    ...(options.ssr && !isVitest()
      ? [
          ...angularSsrPlugin(() => compiler.api.angularSsr(), ssrOptionsOf(options)?.allowedHosts ?? ['localhost'], () => polyfills),
          serverEditsPlugin(),
          serverTemplatePlugin(
            () => !compiler.api.angularSsr(),
            () => (i18n?.api as I18nApi | undefined)?.folders() ?? [''],
          ),
        ]
      : []),
    ...(options.serviceWorker && !isVitest()
      ? [
          serviceWorkerPlugin(options.serviceWorker, !!options.ssr, () => {
            const api = i18n?.api as I18nApi | undefined;
            return api ? {folders: api.folders(), base: api.base()} : null;
          }),
        ]
      : []),
  ];
  // A library is built by a plugin of its own: nothing an app's build adds belongs in a package
  // other apps compile again, the linker and the optimizer least of all. The dev server keeps the
  // app's plugins, and so does Vitest, which runs a library's specs like an app's.
  if (options.library && !isVitest()) {
    const {libraryPlugin} = createRequire(import.meta.url)('./library.js') as typeof import('./library.js');
    return [...plugins.map(onlyInDevServer), libraryPlugin(options)];
  }
  return plugins;
}

/**
 * With i18n, the plugin loads `$localize` itself in dev, and builds translate it away, so a
 * `@angular/localize` polyfill is dropped, as the CLI drops it when it inlines translations.
 */
function polyfillsOf({polyfills = [], i18n}: NgpPluginOptions): string[] {
  return polyfills.filter((p) => !(i18n && p.startsWith('@angular/localize')));
}

/**
 * Has a build wait for its type-check before it writes anything. It's a plugin of its own because
 * Rolldown copies every chunk into JavaScript for each plugin with a `generateBundle` hook, and
 * a build that compiles its program ahead needs none.
 */
function typeCheckReportPlugin(api: CompilerApi): Plugin {
  return {
    name: 'vite-plugin-ngp:type-check',
    apply: 'build',
    applyToEnvironment: (environment) => environment.config.consumer === 'client' && api.checksWhileRendering(),
    generateBundle() {
      return api.reportTypeCheck(this);
    },
  };
}

/** The same plugin, left out of `vite build`. */
function onlyInDevServer(plugin: Plugin): Plugin {
  const {apply} = plugin;
  return {
    ...plugin,
    apply: (config, env) => env.command === 'serve' && (apply === undefined || (typeof apply === 'function' ? apply(config, env) : apply === env.command)),
  };
}

function compilerPlugin(
  options: NgpPluginOptions,
  replacements: Replacements,
): Plugin<CompilerApi> & {api: CompilerApi; configureVitest(context: VitestPluginContext): void} {
  let config: ResolvedConfig;
  let cache: OutputCache | null = null;
  let vitest: VitestPluginContext['vitest'] | null = null;
  let entries: string[] = [];
  /**
   * One compiler per consumer. Server environments get their own, compiled without HMR: HMR code
   * imports update modules from URLs that only a browser can load.
   */
  const compilers = new Map<Consumer, Promise<NgpCompiler>>();
  /** In a build that compiles its program ahead, what takes the place of `compilers`. */
  const builds = new Map<Consumer, BuildCompiler>();
  /** The program of the build's environments, when `buildApp` runs them. */
  let shared: SharedProgram | null = null;
  /** The last build of each environment, giving back what it held. */
  const closing = new Map<Consumer, Promise<void>>();
  let serve = false;
  let hmr = false;
  let root = process.cwd();
  /** Under Vitest: specs are compiled like any other module, with no HMR and no SSR. */
  const testing = isVitest();
  /** `test.jitCompat`, which only applies under Vitest. */
  const jitCompat = testing && options.test?.jitCompat === true;
  /** `test.externalLibraries`: Node loads Angular libraries, and a hook links them on the way in. */
  const externalLibraries = testing && options.test?.externalLibraries === true;
  if (options.test?.extendedDiagnostics !== undefined && options.test.extendedDiagnostics !== 'warning') {
    throw new Error(`[vite-plugin-ngp] test.extendedDiagnostics must be 'warning', not ${JSON.stringify(options.test.extendedDiagnostics)}` + seeTroubleshooting('invalid-option'));
  }
  /** `test.extendedDiagnostics`: an extended diagnostic that would fail a spec warns instead. */
  const extendedAsWarnings = testing && options.test?.extendedDiagnostics === 'warning';
  const ssrOptions = testing ? null : ssrOptionsOf(options);
  const ssrEntry = ssrOptions ? (ssrOptions.entry ?? 'src/main.server.ts') : null;
  /** Set in `config`: whether the app uses `@angular/ssr`, and its files. */
  let angularSsr: AngularSsrFiles | null = null;
  /** With `@angular/ssr`: the packages it brings that the server bundle has to include. */
  let angularSsrDependencies: string[] = [];
  /**
   * Latest update module per component, served at `/@ng/component?c=<id>`. Keyed by the decoded
   * id (`src/app/home.ts@Home`), which is what the `c` query parameter decodes to.
   */
  const componentUpdates = new Map<string, ComponentUpdate>();
  /** Emits a component's decoded id, after `FETCHED`, when a page has fetched its update. */
  const fetches = new EventEmitter();
  // Each edit waits for its own, and a `git switch` makes hundreds at once.
  fetches.setMaxListeners(0);
  const typeCheck = options.typeCheck ?? !testing;
  const typeChecker = options.typeChecker ?? 'tsgo';
  if (typeChecker !== 'tsgo' && typeChecker !== 'tsrs') {
    throw new Error(`[vite-plugin-ngp] typeChecker must be 'tsgo' or 'tsrs', not ${JSON.stringify(typeChecker)}` + seeTroubleshooting('invalid-option'));
  }
  const engine = options.engine ?? 'native';
  if (engine !== 'native' && engine !== 'wasm') {
    throw new Error(`[vite-plugin-ngp] engine must be 'native' or 'wasm', not ${JSON.stringify(engine)}` + seeTroubleshooting('invalid-option'));
  }
  const inlineStyleLanguage = options.inlineStyleLanguage ?? 'css';
  if (!INLINE_STYLE_LANGUAGES.includes(inlineStyleLanguage)) {
    throw new Error(`[vite-plugin-ngp] inlineStyleLanguage must be 'css', 'scss', 'sass' or 'less', not ${JSON.stringify(inlineStyleLanguage)}` + seeTroubleshooting('invalid-option'));
  }
  /**
   * Compiles inline styles, for every compiler. Null when they ship as written: plain CSS with
   * `processInlineCss: false`.
   */
  let preprocessInlineStyle: InlineStylePreprocessor | null = null;
  const cacheDirOption = options.cache && typeof options.cache === 'object' ? options.cache.dir : undefined;
  // An empty string would resolve to Vite's root. configResolved rejects every other spelling of
  // that, once the root is known.
  if (cacheDirOption !== undefined && (typeof cacheDirOption !== 'string' || cacheDirOption.trim() === '')) {
    throw new Error(`[vite-plugin-ngp] cache.dir must be a path, not ${JSON.stringify(cacheDirOption)}` + seeTroubleshooting('invalid-option'));
  }
  if (options.workspaceRoot !== undefined && (typeof options.workspaceRoot !== 'string' || options.workspaceRoot.trim() === '')) {
    throw new Error(`[vite-plugin-ngp] workspaceRoot must be a path, not ${JSON.stringify(options.workspaceRoot)}` + seeTroubleshooting('invalid-option'));
  }
  let checker: TypeChecker | null = null;
  let editChecks: EditChecks | null = null;
  let tsconfigReader: Tsconfig | null = null;
  let devCheck: (ReturnType<typeof startDevTypeCheck> & {server: ViteDevServer}) | null = null;
  /**
   * The dev server's watcher, and the files outside Vite's root it has been told about: templates,
   * and what inline styles read.
   */
  let watcher: ViteDevServer['watcher'] | null = null;
  /** Null under Vitest, in a build, and before Vite has made one. */
  let devServer: ViteDevServer | null = null;
  /** Vitest's. */
  let testServer: ViteDevServer | null = null;
  const watchedResources = new Set<string>();
  /** How the dev server first spelled each file, by its path in lower case. */
  const spellings = new Map<string, string>();
  /** Vite's bundled dev mode: see bundled-dev.ts. */
  let bundled = false;
  const linked: LinkedStylesheets = new Map();
  /** In that mode, what each edit did to the analysis, until Rolldown's `hotUpdate` for it. */
  const analyzed = new Map<string, AnalyzedEdit>();
  /** In that mode, the external templates of the bundle's components. */
  const bundledTemplates = new Set<string>();
  /** In that mode, whether the last build of the whole bundle failed: Rolldown then calls no `hotUpdate`. */
  let buildFailed = false;
  /**
   * In that mode, from the start of a build of the whole bundle to its end: the edits nobody has
   * reported being taken into the analysis, once the build's first module is there.
   */
  let unreported: Promise<void> | null | undefined;
  /** In that mode, the build of the whole bundle that's compiling, or that nobody has looked at since. */
  let compiled: BundleBuild | null = null;
  /** In that mode, a build of the whole bundle that the plugin asked for, until it compiles its first module. */
  let rebuild: object | null = null;
  /** In that mode, what was found changed after the last build of the whole bundle: see `BundleBuild.found`. */
  let foundLate = new Map<string, string | null>();
  /** Requests and compiles in flight: the first type-check waits until there are none. */
  const activity = new ServerActivity(FIRST_CHECK_QUIET_MS);
  /** Started by the browser's compiler, and only if nothing is kept from an earlier server. */
  const startThreads = new StartThreads();
  let typeCheckOverlay = false;
  let buildCheck: Promise<TypeCheckResult | null> | null = null;
  /**
   * Files whose last compile for the browser failed. Their components aren't running, so an edit
   * can't update them in place: the page has to reload.
   */
  const failed = new Set<string>();
  /**
   * Orders the two events below: `++clock` is later than every number handed out before it.
   */
  let clock = 0;
  /** Each `.ts` file as the browser last loaded it: when, and its content on disk. */
  const loads = new Map<string, {at: number; content: string}>();
  /**
   * Each `.ts` file's latest change, as the watcher reported it. `inPlace` settles once the
   * browser's hotUpdate knows whether the change was applied in place, so a template edited in the
   * same save can wait for the answer.
   */
  const tsEdits = new Map<string, TsEdit>();
  /**
   * The browser's modules between Vite's read and the end of their compile, and what an edit in the
   * meantime made of them: its text, or whether something it depends on changed. Vite sends nothing
   * for a module it hasn't analyzed yet.
   */
  const unserved = new Map<string, {text?: string; isStale: boolean}>();
  /** When Vite read each module, by environment and id, from load until its transform. */
  const readAt = new Map<string, number>();
  /** What the templates of each `.ts` file read on the page, since the browser loaded it at `at`. */
  const readOnPage = new Map<string, {at: number; names: Set<string>}>();
  /** Template updates waiting for the watcher to report a `.ts` change. */
  const editWaiters = new Map<string, Set<() => void>>();
  /**
   * The latest report being recorded for each `.ts` file. Reports for one file are recorded one
   * after another, so each reads the file only once the one before has finished.
   */
  const recordings = new Map<string, Promise<void>>();

  /** Records a `.ts` change the watcher reported, unless it repeats the content already seen. */
  async function recordEdit(tsFile: string) {
    // Not a plain read: a read between the save's truncate and its write would record an empty
    // file, which then never matches disk.
    const content = await readWritten(tsFile);
    // FSEvents on macOS reports some writes twice, about 100 ms apart. A report with nothing new
    // in it isn't a change, and mustn't replace the outcome of the change it repeats.
    if (content !== undefined && content === lastSeen(tsFile)) {
      return;
    }
    tsEdits.get(tsFile)?.settle(false);
    let settle!: (inPlace: boolean) => void;
    const inPlace = new Promise<boolean>((resolve) => (settle = resolve));
    tsEdits.set(tsFile, {at: ++clock, content, inPlace, settle});
    for (const waiter of [...(editWaiters.get(tsFile) ?? [])]) {
      waiter();
    }
  }

  /** `recordEdit` for a change the watcher reported, after the one before it has been recorded. */
  function recordChange(id: string): Promise<void> | undefined {
    if (!hmr || !TS_MODULE.test(id)) {
      return;
    }
    const before = recordings.get(id)?.catch(() => {}) ?? Promise.resolve();
    const recording = before.then(() => recordEdit(id));
    recordings.set(id, recording);
    recording
      .finally(() => {
        if (recordings.get(id) === recording) {
          recordings.delete(id);
        }
      })
      .catch(() => {});
    return recording;
  }

  /** The latest content the plugin has seen for a `.ts` file, from a load or a change. */
  function lastSeen(tsFile: string): string | undefined {
    const edit = tsEdits.get(tsFile);
    const load = loads.get(tsFile);
    return edit && (!load || edit.at > load.at) ? edit.content : load?.content;
  }

  /**
   * The members the templates of `tsFile` read on the page: in the module the browser loaded, and in
   * the updates sent since, after which Vite no longer has the module's code. `codeOf` is how it's
   * read.
   */
  function membersOnPage(tsFile: string, codeOf: CodeOf): Set<string> {
    const at = loads.get(tsFile)?.at ?? 0;
    let read = readOnPage.get(tsFile);
    if (read?.at !== at) {
      read = {at, names: new Set(codeOf(tsFile).flatMap(membersRead))};
      readOnPage.set(tsFile, read);
    }
    return read.names;
  }

  /** Resolves when the watcher reports a change to `tsFile`, or after `ms`. */
  function nextTsEdit(tsFile: string, ms: number): Promise<void> {
    return new Promise((resolve) => {
      const waiters = editWaiters.get(tsFile) ?? new Set();
      editWaiters.set(tsFile, waiters);
      const done = () => {
        waiters.delete(done);
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(done, ms);
      waiters.add(done);
    });
  }

  /**
   * Whether the class on the page fits an edited template. `reloading` when the class changed
   * after the page last loaded it and the change wasn't applied in place: the template may use
   * members the page's class doesn't have yet, and the class's own change reloads the page. A
   * change already on disk that the watcher hasn't reported yet is waited for, and `unknown` when
   * it never comes.
   */
  async function pageClass(tsFile: string): Promise<'current' | 'reloading' | 'unknown'> {
    const disk = await readWritten(tsFile);
    const seen = lastSeen(tsFile);
    if (disk !== undefined && seen !== undefined && disk !== seen) {
      // Rolldown's engine reports the class once the hook that asks has returned.
      if (bundled) {
        return 'reloading';
      }
      await nextTsEdit(tsFile, PENDING_EDIT_MS);
      if (lastSeen(tsFile) !== disk) {
        return 'unknown';
      }
    }
    const edit = tsEdits.get(tsFile);
    if (!edit || edit.at < (loads.get(tsFile)?.at ?? 0)) {
      return 'current';
    }
    return (await isInPlace(edit)) ? 'current' : 'reloading';
  }

  /** Whether the browser got the edit without a reload. A hotUpdate that never ran, or threw, counts as one. */
  function isInPlace(edit: TsEdit): Promise<boolean> {
    const timeout = new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 2000).unref());
    return Promise.race([edit.inPlace, timeout]);
  }

  async function reportTypeCheck(context: {error(message: string): never}): Promise<void> {
    const checked = await buildCheck;
    buildCheck = null;
    if (!checked) {
      return;
    }
    const report = buildReport(checked, config.root);
    if (report.error) {
      context.error(report.error);
    }
    config.logger.info(report.info);
  }

  /** Whether an edit to it changes nothing. */
  const isReplaced = (file: string) => replacements.byFile.has(file) && !replacements.byReplacement.has(file);

  /** The compilers and the type-check read one. */
  function getTsconfig(): Tsconfig {
    return (tsconfigReader ??= new Tsconfig(resolveTsconfig(config.root, options.tsconfig, testing), config.command === 'serve' && !testing, config.command === 'serve' && !testing ? cache : null));
  }

  const openChecker = (folder: string) =>
    new TypeChecker({
      tsconfig: getTsconfig().file,
      config: getTsconfig(),
      outDir: path.join(config.cacheDir, 'vite-plugin-ngp', folder),
      cwd: config.root,
      checker: typeChecker,
    });

  function getChecker(): TypeChecker {
    return (checker ??= openChecker(config.command === 'serve' ? 'type-check-dev' : 'type-check'));
  }

  /** In watch mode it stays for the next build, which then writes only the blocks that changed. */
  function closeChecker(): void {
    if (!config.build.watch) {
      checker?.close();
    }
  }

  function getEditChecks(): EditChecks {
    return (editChecks ??= new EditChecks({
      checker: getChecker(),
      blocks: (unloaded) => typeCheckBlocks(getCompiler('client'), unloaded),
      files: async () => {
        const ngp = await getCompiler('client');
        return {inApp: [...(await getChecker().programFiles()), ...ngp.loadedFiles()], edited: ngp.unloadedFiles().filter((f) => TS_MODULE.test(f))};
      },
      reader: engine === 'native' ? fileReader(nativeBindingPath(resolveToolchain(options.toolchain))) : null,
    }));
  }

  /**
   * One check over every file the tsconfig includes, plus any other the compiler has compiled. By
   * default the browser's compiler: type-check blocks don't depend on HMR, and it always exists.
   */
  async function runTypeCheck(compiler: NgpCompiler | Promise<NgpCompiler> = getCompiler('client')): Promise<TypeCheckResult> {
    // Only what's in the bundle is watched, so an edited file is the app's.
    return getChecker().check(await typeCheckBlocks(compiler, (await compiler).unloadedFiles()));
  }

  async function typeCheckBlocks(compiler: NgpCompiler | Promise<NgpCompiler> = getCompiler('client'), files: string[] = []): Promise<Map<string, string>> {
    const ngp = await compiler;
    return ngp.typeCheckBlocks(new Set([...(await getChecker().programFiles()), ...[...ngp.loadedFiles(), ...files].filter((f) => TS_MODULE.test(f))]));
  }

  /**
   * The check of a program that was compiled ahead, with what other plugins made of it. In a folder of
   * its own: the next build goes on from the program's blocks, which are of the files on disk.
   */
  async function checkChanged(compiler: NgpCompiler, files: string[]): Promise<TypeCheckResult> {
    const changed = openChecker('type-check-changed');
    try {
      return await changed.check(await typeCheckBlocks(compiler, files));
    } finally {
      changed.close();
    }
  }

  /** Schedules the check of an edited file, or of the component an edited template is for. */
  function checkTypesOf(file: string): void {
    if (devCheck) {
      getEditChecks().edit(file);
      devCheck.schedule();
    }
  }

  /** A `vite build` compiles each module once and closes its compilers. In watch mode, each build does. */
  const isOneShot = () => config.command === 'build' && !testing;

  /**
   * Whether the compiler analyzes its program ahead. The program is then the files the entries
   * import, which the build asks about anyway. The wasm engine would run the pass on this thread, and
   * below four cores it hasn't been measured.
   */
  const analyzesAhead = () => isOneShot() && engine === 'native' && options.entryOnlyTsconfig !== false && availableParallelism() >= 4;

  /** Whether a build compiles its program ahead (build-ahead.ts), on threads that share one analyzer. */
  const compilesAhead = () =>
    (ahead ??= !options.library && analyzesAhead() && canShareAnalyzer(nativeBindingPath(resolveToolchain(options.toolchain))));
  let ahead: boolean | undefined;

  /**
   * In watch mode the bundles build at their own times, so after the first build each has a program of
   * its own. The browser's has its types checked, and is kept: two at once would write the same files.
   */
  function startProgram(users: number, consumer: Consumer): AheadProgram {
    const isChecked = !config.build.watch || !config.builder || users > 1 || consumer === 'client';
    return new AheadProgram({
      open: openProgram,
      // The program's hashes don't follow a replaced template or stylesheet.
      ...(cache && entries.length > 0 && ![...replacements.byFile.keys()].some(isResource) ? {kept: () => openKept(cache!), keeps: isChecked} : {}),
      openFew: async (kept) => NgpCompiler.create({...(await compilerOptions('server', {cache: cache ?? undefined})), program: kept.program ?? undefined}),
      read: (file) => fs.promises.readFile(replacements.byFile.get(file) ?? file, 'utf8'),
      // The styles plugin does this for every other build. Here both bundles get it done once, and
      // Rolldown never has to hand the module over again.
      finish: (module) =>
        module.result && !readsSourceMaps(config) && module.result.code.includes('ɵɵExternalStylesFeature')
          ? {...module, result: {...module.result, code: inlineStylesheets(module.result.code, module.encapsulations, false).code}}
          : module,
      check: typeCheck && isChecked
        ? {
            files: () => getChecker().programFiles(),
            blockPath: (file) => getChecker().blockPath(file),
            // `buildEnd` reports it for the browser's bundle only.
            ...(users > 1 || consumer === 'client' ? {run: (blocks: string[]) => getChecker().checkWritten(blocks)} : {}),
            abort: () => checker?.abort(),
            close: () => closeChecker(),
          }
        : null,
      ...(debug ? {log: (step: string) => void process.stderr.write(`vite-plugin-ngp ahead: ${step} at ${(performance.now() / 1000).toFixed(2)} s\n`)} : {}),
    }, users);
  }

  /** What the last build kept of this one's program: see kept-program.ts. */
  async function openKept(output: OutputCache): Promise<KeptProgram> {
    const {cache: _, activity: _a, config: _c, preprocessInlineStyle: preprocess, fileReplacements = new Map<string, string>(), setup: _s, onFoundStale: _g, ...rest} = await compilerOptions('server', {});
    const binding = nativeBindingPath(rest.toolchainDir);
    return new KeptProgram({
      binding,
      tsconfig: rest.analyzerTsconfig,
      record: programRecord(rest.analyzerTsconfig),
      cache: output,
      async identity() {
        const {options: ngOptions} = await getTsconfig().read();
        const engine = createHash('sha256').update(await fs.promises.readFile(binding)).digest('hex');
        // What a function here does can still change: `KeptProgram.read` compares the CSS as well.
        const css = JSON.stringify(config.css?.preprocessorOptions, (_key, value: unknown) => (typeof value === 'function' ? String(value) : value));
        return output.key([toolchainId(rest.toolchainDir), engine, rest, [...fileReplacements], stableJson(withoutLocation(ngOptions)), typeCheck, Boolean(preprocess), inlineStyleLanguage, css]);
      },
      replaced: replacedContents,
      blockPath: (file) => getChecker().blockPath(file),
      preprocessInlineStyle: preprocess ?? null,
    });
  }

  /** The program once more, for a build whose modules another plugin changed. */
  async function readEdited(): Promise<ReadingProgram | null> {
    const {toolchainDir, analyzerTsconfig} = await compilerOptions('server', {});
    return readProgram(nativeBindingPath(toolchainDir), analyzerTsconfig, programRecord(analyzerTsconfig));
  }

  const replacedContents = () =>
    Promise.all([...replacements.byFile].map(async ([filePath, replacement]) => ({filePath, content: await fs.promises.readFile(replacement, 'utf8')})));

  /** The file where the engine keeps what it read of a program. */
  const programRecord = (analyzerTsconfig: string) => path.join(config.cacheDir, 'vite-plugin-ngp', `${path.basename(analyzerTsconfig, '.json')}.program`);

  async function openProgram(): Promise<ProgramCompiler> {
    return CompilePool.open(await compilerOptions('server', {}), cache && {dir: cache.dir, scope: cache.scope}, Math.min(MOST_THREADS, Math.floor(availableParallelism() / 2)));
  }

  async function compilerOptions(consumer: Consumer, {analyzeAhead = false, cache}: {analyzeAhead?: boolean; cache?: OutputCache}): Promise<CompilerOptions> {
    const toolchainDir = resolveToolchain(options.toolchain);
    const tsconfig = getTsconfig().file;
    const analyzerTsconfig =
      options.entryOnlyTsconfig === false
        ? await writeFullTsconfig({tsconfig, engine, outDir: path.join(config.cacheDir, 'vite-plugin-ngp')})
        : await writeEntryTsconfig({tsconfig, config: getTsconfig(), entries, outDir: path.join(config.cacheDir, 'vite-plugin-ngp')});
    return {
      toolchainDir,
      engine,
      tsconfig,
      config: getTsconfig(),
      rootDir: options.workspaceRoot === undefined ? undefined : path.resolve(config.root, options.workspaceRoot),
      analyzerTsconfig,
      // A page or a spec asks for part of the program. A build asks for all of it, and without
      // entries there's no program: each file the analyzer is asked about is on its own.
      programRecord:
        (config.command === 'serve' || testing) && (entries.length > 0 || options.entryOnlyTsconfig === false)
          ? programRecord(analyzerTsconfig)
          : undefined,
      enableHmr: hmr && consumer === 'client',
      oneShot: isOneShot(),
      analyzeAhead,
      sourceMaps: readsSourceMaps(config),
      fileReplacements: replacements.byFile,
      cache,
      setup: setupOf(config),
      onFoundStale: (files, reason) => (bundled && reason === 'burst' ? restart('Modules on the page have to be compiled again') : refresh(consumer, files)),
      activity: config.command === 'serve' && !testing ? activity : undefined,
      // The browser's only. An app that renders on the server hasn't been measured.
      startThreads: config.command === 'serve' && !testing && consumer === 'client' ? startThreads : undefined,
      runtimeScopes: testing && options.test?.runtimeScopes === true,
      staticDefer: jitCompat,
      preprocessInlineStyle: preprocessInlineStyle ?? undefined,
    };
  }

  async function openCompiler(consumer: Consumer, {analyzeAhead = false, cache}: {analyzeAhead?: boolean; cache?: OutputCache}): Promise<NgpCompiler> {
    const created = await NgpCompiler.create(await compilerOptions(consumer, {analyzeAhead, cache}));
    if (debug && analyzeAhead) {
      void created.analyzedAhead.then((files) => process.stderr.write(`vite-plugin-ngp analyzed ${files} files ahead (${consumer})\n`));
    }
    return created;
  }

  function restart(reason: string): void {
    config.logger.info(`[vite-plugin-ngp] ${reason}. Restarting the dev server.`, {timestamp: true});
    devServer?.restart().catch((error) => config.logger.error(`[vite-plugin-ngp] ${String(error)}`));
  }

  /** Has the dev server compile `files` again, and the page load again if it has any of them. Or the specs run again. */
  function refresh(consumer: Consumer, files: string[]): void {
    for (const environment of Object.values((devServer ?? testServer)?.environments ?? {}).filter(({config}) => config.consumer === consumer)) {
      const modules = modulesOf(environment.moduleGraph, files);
      if (options.ssr && !testing && environment.name === 'ssr') {
        // The pages' runner: as after an edit, what imported one of them from a path it made goes too.
        invalidate(environment, modules);
      } else {
        modules.forEach((mod) => environment.moduleGraph.invalidateModule(mod));
      }
      if (modules.length > 0 && environment.name === 'client' && !testing) {
        environment.hot.send({type: 'full-reload'});
      }
    }
    files.forEach((file) => vitest?.watcher.onFileChange(file));
  }

  function getCompiler(consumer: Consumer): Promise<NgpCompiler> {
    let compiler = compilers.get(consumer);
    if (!compiler) {
      compiler = openCompiler(consumer, {analyzeAhead: analyzesAhead(), cache: cache ?? undefined});
      compilers.set(consumer, compiler);
    }
    return compiler;
  }

  function dependencyScan(consumer: Consumer): RolldownPlugin {
    let libraries: Set<string> | undefined;
    return dependencyScanPlugin({
      async open() {
        const {alias, tsconfigPaths} = config.resolve;
        // An alias of the app's comes first, and could lead elsewhere. Vite has two of its own.
        const followsPaths = tsconfigPaths === true && alias.every(({find}) => find instanceof RegExp && find.source.includes('@vite'));
        // Only a dev server has a use for the compiler this creates, and closes it.
        return devServer && (await getCompiler(consumer)).scanImports(followsPaths);
      },
      mainFile({specifier, importer}) {
        libraries ??= new Set(findAngularLibraries(root).filter((name) => !name.startsWith('@angular/')));
        return libraries.has(specifier) ? mainFileOf(specifier, importer) : null;
      },
      polyfills: (file) => (entries.includes(file) ? polyfillImports(polyfillsOf(options), config.root, consumer) : []),
    });
  }

  /**
   * Watch mode under Vitest. Vitest turns Vite's HMR off, so `hotUpdate` never runs, but the
   * analyzer still has to see each edit, and every module whose output it changes has to be
   * compiled again. Vitest reruns the specs that import an edited module. A template isn't a
   * module, so for a template edit the plugin tells Vitest its component changed.
   */
  async function onTestEdit(server: ViteDevServer, file: string, isNewOrGone: boolean) {
    if (!(TS_MODULE.test(file) || file.endsWith('.html')) || compilers.size === 0 || isReplaced(file)) {
      return;
    }
    // Read synchronously, so the update is queued before Vitest's debounced rerun transforms. An
    // empty read may be a save caught halfway: saving empties the file, then writes it, and the
    // watcher can report the first step and drop the second, as it does within 50 ms on Linux. So
    // the update waits for the write, the way Vite's `read()` does, from its place in the queue.
    const read = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
    const content = read === '' ? readWritten(file).then((text) => text ?? '') : read;
    let owners: string[] | null = null;
    for (const [consumer, compiler] of compilers) {
      const ngp = await compiler;
      const replacedFiles = replacements.byReplacement.get(file);
      if (replacedFiles && content === null) {
        return;
      }
      const stale = content === null ? await ngp.remove(file) : (await updateAll(ngp, replacedFiles ?? [file], content)).stale;
      if (replacedFiles) {
        stale.push(...replacedFiles);
      }
      owners ??= file.endsWith('.html') ? await ngp.componentsForTemplate(file) : [];
      // Vitest takes a new file for a new spec or for nothing, though a module may have waited for it.
      if (isNewOrGone) {
        owners.push(...(await ngp.affected(file, stale)).filter((f) => f !== file));
      }
      for (const environment of Object.values(server.environments)) {
        if (environment.config.consumer !== consumer) {
          continue;
        }
        for (const f of new Set([...stale, ...owners])) {
          for (const mod of environment.moduleGraph.getModulesByFile(f) ?? []) {
            environment.moduleGraph.invalidateModule(mod);
          }
        }
      }
    }
    for (const owner of owners ?? []) {
      vitest?.watcher.onFileChange(owner);
    }
  }

  /** Closes what a build of one environment opened, or everything. */
  async function closeCompilers(consumer?: Consumer) {
    const mine = <T>(opened: Map<Consumer, T>) => {
      const taken = [...opened].filter(([key]) => !consumer || key === consumer);
      for (const [key] of taken) {
        opened.delete(key);
      }
      return taken.map(([, value]) => value);
    };
    const current = mine(compilers);
    const built = mine(builds);
    await Promise.all(built.map((build) => build.close()));
    if (!shared?.program || shared.program.released) {
      closeChecker();
    }
    // In watch mode an environment's next build is its own, while another is still at its first.
    if (shared?.program?.released || (built.length > 0 && config.build.watch)) {
      shared = null;
    }
    for (const compiler of current) {
      (await compiler.catch(() => null))?.close();
    }
    await cache?.settled();
  }

  /**
   * Stores update modules, invalidates `tsFile` without a reload, and tells the page. Resolves to the
   * ones it sent. `made` is when they were asked for, by `clock`: one that took longer than a later
   * one for the same component has the older text, and the page already has the newer.
   */
  async function sendUpdates(environment: DevEnvironment, tsFile: string, updates: HmrUpdate[], made: number, timestamp: number, spans?: Spans): Promise<HmrUpdate[]> {
    // Update modules name external stylesheets by path too. The browser fetches them from a
    // middleware, past every plugin's transform, so they get their URLs here.
    const urlFor = devStylesheetUrl(config, 'client');
    const ready = await Promise.all(
      updates.map(async (update) => {
        const js = await transformWithOxc(rewriteToUrls(update.code, '', urlFor).code, `${tsFile}.hmr.ts`, {lang: 'ts'});
        return {update, id: decodeURIComponent(update.id), code: js.code};
      }),
    );
    const edit = tsEdits.get(tsFile);
    if (edit && edit.at > made && !(await isInPlace(edit))) {
      // The page reloads for that one, and these may not fit the class it then has.
      return [];
    }
    const sent = ready.filter(({id}) => (componentUpdates.get(id)?.made ?? 0) < made);
    for (const {id, code} of sent) {
      componentUpdates.set(id, {code, made, timestamp, isCompiled: false});
    }
    spans?.lap('transform');
    // Invalidate without reloading, so the next full load compiles the new code. Not as an HMR
    // update: that gives the module a timestamp Vite writes into every later import of it, as
    // `?t=`, and the page, which patched the copy it has, would run the file again under that URL
    // when a lazy route first imports it. Two classes, and later edits reach only one.
    const graph = environment.moduleGraph;
    for (const mod of graph.getModulesByFile(tsFile) ?? []) {
      graph.invalidateModule(mod);
    }
    for (const {update, id} of sent) {
      environment.hot.send({type: 'custom', event: UPDATE_EVENT, data: {id: update.id, timestamp}});
      config.logger.info(`hmr update ${id}`, {timestamp: true});
    }
    if (spans) {
      spans.lap('send');
      process.stderr.write(`vite-plugin-ngp hmr ${path.relative(config.root, tsFile)}: ${spans}\n`);
    }
    return sent.map(({update}) => update);
  }

  /** Resolves once a page has fetched the updates, or has had the time to. */
  async function fetched(updates: HmrUpdate[]): Promise<void> {
    const signal = AbortSignal.timeout(FETCH_MS);
    await Promise.all(updates.map(({id}) => once(fetches, FETCHED + decodeURIComponent(id), {signal}))).catch(() => {});
  }

  /**
   * Vite reloads the page for an edit to a module it has analyzed. It sends nothing for one that's
   * still on its way to the page for the first time, which then arrives as it was before the edit, or
   * for one that never compiled, which the edit may have repaired.
   */
  function reloadOnceServed(environment: DevEnvironment, modules: EnvironmentModuleNode[], file: string, content: string): void {
    if (modules.some((mod) => mod.isSelfAccepting !== undefined)) {
      return;
    }
    for (const mod of modules) {
      const state = mod.file && unserved.get(mod.file);
      if (state && mod.file === file) {
        state.text = content;
      } else if (state) {
        state.isStale = true;
      } else if (mod.file && loads.has(mod.file)) {
        // It failed, or Vite is about to analyze it.
        environment.hot.send({type: 'full-reload'});
        return;
      }
    }
  }

  /**
   * The files of the components that an edit to a template has to reach: every one that uses it, but
   * without those no page has loaded, such as another theme's. Those compile when one does.
   */
  async function loadedOwners(ngp: NgpCompiler, template: string): Promise<string[]> {
    const owners = await ngp.componentsForTemplate(template);
    const loaded = owners.filter((owner) => loads.has(owner));
    return loaded.length > 0 ? loaded : owners;
  }

  /**
   * Sends an edited template to every running component that uses it, or reloads the page when one
   * can't take it: a subclass can have its base class's template, and each compiles it on its own. An
   * update module runs against the class already on the page. If the class changed too, the new
   * template may use members the page's class doesn't have yet, so the class's own change reloads
   * the page instead. A `.ts` change that was itself applied in place left the class as it was,
   * so the template update still goes out.
   *
   * `file` can also be a file an inline style of the one in `owners` read when it was compiled, such as a
   * Sass partial. The update module carries the whole component, template and styles, so the same
   * rules hold.
   */
  async function updateTemplate(
    environment: DevEnvironment,
    ngp: NgpCompiler,
    file: string,
    owners: string[],
    stale: string[],
    timestamp: number,
    spans?: Spans,
  ) {
    const graph = environment.moduleGraph;
    const invalidate = () => {
      for (const f of new Set([...stale, ...owners])) {
        for (const mod of graph.getModulesByFile(f) ?? []) {
          graph.invalidateModule(mod);
        }
      }
    };
    const codeOf: CodeOf = (tsFile) => [...(graph.getModulesByFile(tsFile) ?? [])].map((mod) => mod.transformResult?.code ?? '');
    const outcomes = await Promise.all(owners.map((owner, i) => applyTemplate(environment, ngp, file, owner, timestamp, codeOf, i === 0 ? spans : undefined)));
    if (outcomes.every((outcome) => outcome === 'sent')) {
      return;
    }
    // Where the class changed too, the page reloads for that, and then loads this template with it.
    invalidate();
    if (!outcomes.includes('reloading')) {
      environment.hot.send({type: 'full-reload'});
    }
  }

  /** `updateTemplate` for one component, up to what becomes of the page when the template can't be sent. */
  async function applyTemplate(
    environment: DevEnvironment,
    ngp: NgpCompiler,
    file: string,
    owner: string,
    timestamp: number,
    codeOf: CodeOf,
    spans?: Spans,
  ): Promise<'sent' | 'reloading' | 'failed'> {
    const onPage = membersOnPage(owner, codeOf);
    // Counted from the write, not the watcher's report: on macOS the report alone often takes
    // longer than the window.
    const written = (await fs.promises.stat(file).catch(() => null))?.mtimeMs ?? Date.now();
    const saved = Math.min(written, Date.now()) + EDIT_BATCH_MS;
    // Timed apart from the wait: on a starved machine the stat alone has taken 26 ms.
    spans?.lap('stat');
    // ngp waits for a template that's read in the middle of its write. What an inline style reads is
    // read by its preprocessor, which takes an empty Sass partial for one without the variable.
    if (!file.endsWith('.html')) {
      await readWritten(file);
    }
    try {
      let updates: HmrUpdate[] | undefined;
      let made = 0;
      /** The class change the updates were made after. */
      let madeAfter: TsEdit | undefined;
      // Until nothing about the class has changed since the updates were made.
      for (;;) {
        const page = await pageClass(owner);
        if (page === 'reloading') {
          return 'reloading';
        }
        if (page === 'unknown') {
          throw new Error(`${path.basename(owner)} changed on disk, and the watcher never reported it`);
        }
        spans?.lap('class');
        const edit = tsEdits.get(owner);
        if (updates && madeAfter === edit) {
          break;
        }
        made = ++clock;
        updates = await ngp.hmrUpdates(owner, file);
        madeAfter = edit;
        spans?.lap('emit');
        const wait = readsOnly(updates, onPage, lastSeen(owner) ?? '') ? 0 : saved - Date.now();
        if (wait > 0) {
          await new Promise((resolve) => setTimeout(resolve, wait));
        }
        spans?.lap('wait');
      }
      // A stylesheet the template names for the first time isn't in the bundle yet.
      const isServed = !bundled || updates.every(({code}) => stylesheetsIn(code).every((stylesheet) => linked.has(stylesheet)));
      if (updates.length > 0 && isServed) {
        if (bundled && (await hasError(ngp, owner))) {
          return 'failed';
        }
        for (const name of updates.flatMap(({code}) => membersRead(code))) {
          onPage.add(name);
        }
        await fetched(await sendUpdates(environment, owner, updates, made, timestamp, spans));
        return 'sent';
      }
    } catch (error) {
      if (ngp.isClosed) {
        return 'failed';
      }
      config.logger.error(`[vite-plugin-ngp] HMR update for ${file} failed, reloading: ${String(error)}` + seeTroubleshooting('hmr-update-failed'));
    }
    return 'failed';
  }

  /**
   * Applies a `.ts` edit in place if it only changed components' inline `template` or `styles`.
   * Resolves to false when the edit needs a page reload, and otherwise once `stylesheets`, which
   * scan the file, may be made again.
   */
  async function updateInline(
    environment: DevEnvironment,
    ngp: NgpCompiler,
    file: string,
    previous: string,
    content: string,
    timestamp: number,
    stylesheets: EnvironmentModuleNode[],
  ): Promise<boolean> {
    try {
      const made = ++clock;
      const updates = await ngp.inlineHmrUpdates(file, previous, content);
      if (!updates || (bundled && updates.length > 0 && (await hasError(ngp, file)))) {
        return false;
      }
      // No updates: the edit changed only trivia that no component depends on.
      const sent = await sendUpdates(environment, file, updates, made, timestamp);
      if (stylesheets.length > 0) {
        await fetched(sent);
      }
      return true;
    } catch (error) {
      if (ngp.isClosed) {
        return false;
      }
      // Vite drops errors thrown from hotUpdate silently. Say so, and reload instead.
      config.logger.error(`[vite-plugin-ngp] HMR update for ${file} failed, reloading: ${String(error)}` + seeTroubleshooting('hmr-update-failed'));
      return false;
    }
  }

  /**
   * Whether ngp reports an error for a module whose component is about to get an edit in place, in
   * Vite's bundled dev mode, such as an element that nothing declares. No page asks for the module
   * again there, so nothing else would say so. With an error Rolldown compiles the module instead,
   * and its transform reports it. Warnings are logged here.
   */
  async function hasError(ngp: NgpCompiler, file: string): Promise<boolean> {
    const diagnostics = await ngp.diagnose(file);
    // ts.DiagnosticCategory.Error
    if (diagnostics.some((d) => d.category === 1)) {
      return true;
    }
    const read = readEachOnce();
    for (const d of diagnostics) {
      const {message, id} = await diagnosticLog(d, file, config.root, read);
      config.logger.warn(`[vite-plugin-ngp] ${id === file ? `${path.relative(config.root, file)}: ` : ''}${message}`, {timestamp: true});
    }
    return false;
  }

  /**
   * Takes an edit Rolldown's engine or Vite's watcher reports into the analysis, in Vite's bundled dev
   * mode. Or one that `analyzeUnreported` found: `scanned` is null before a build compiles anything,
   * and otherwise the build it looked at the files after.
   */
  async function analyzeEdit(file: string, scanned?: BundleBuild | null): Promise<void> {
    if (!(TS_MODULE.test(file) || file.endsWith('.html')) || isReplaced(file)) {
      return;
    }
    checkTypesOf(file);
    const ngp = await getCompiler('client');
    const content = (await readWritten(file)) ?? null;
    const replaced = replacements.byReplacement.get(file);
    const targets = replaced ?? [file];
    const during = compiled;
    const loaded = new Set(ngp.loadedFiles());
    // Rolldown watches the modules it has loaded, and what their compile named.
    const isWatched = bundledTemplates.has(file) || targets.some((target) => loaded.has(target));
    const {stale, previous} =
      content !== null ? await updateAll(ngp, targets, content) : {stale: replaced ? [] : await ngp.remove(file), previous: undefined};
    ngp.keep(stale.filter((f) => !targets.includes(f)));
    const build = scanned ?? during ?? compiled;
    // Rolldown answers an edit of a file it watches with its `hotUpdate`, but not during a build of
    // the whole bundle, whose modules may be compiled already. Nobody else answers any other edit.
    if (scanned !== null && (previous !== content || stale.length > 0) && (build || !isWatched)) {
      const owners = await Promise.all(targets.filter((target) => target.endsWith('.html')).map((target) => ngp.componentsForTemplate(target)));
      const reached = [...targets, ...owners.flat(), ...stale];
      ngp.loadedFiles().forEach((f) => loaded.add(f));
      const isNews = !scanned || foundLate.get(file) !== content;
      scanned?.found.set(file, content);
      if (isNews && reached.some((f) => loaded.has(f))) {
        // The build that follows this one may compile by now, and one more follows that then.
        const open = [build, compiled].find((b) => b && !b.isOver);
        if (open) {
          open.isBehind = true;
        } else {
          rebuildBundle();
        }
      }
    }
    // Both may report an edit, and the engine's hook can have two to answer for.
    const before = analyzed.get(file);
    if (previous === content && stale.length === 0 && before?.content === content) {
      return;
    }
    analyzed.set(file, {content, previous: before ? before.previous : previous, stale: [...new Set([...(before?.stale ?? []), ...stale])]});
  }

  /**
   * Takes the edits that nobody has reported yet into the analysis, in Vite's bundled dev mode, before
   * a build of the whole bundle compiles its first module. Rolldown starts one for a page that loads
   * after an error, and for the next edit after a build that failed, and calls no hook for the file
   * then. Vite's watcher reports it up to 0.1 s later, when a module that depends on it may have been
   * compiled already: it then failed with the error that the edit had just repaired.
   */
  async function analyzeUnreported(built?: BundleBuild): Promise<void> {
    const since = Date.now();
    // After a build the server may have closed, and its compiler with it.
    const ngp = await (built ? compilers.get('client') : getCompiler('client'));
    if (!ngp) {
      return;
    }
    const changed = await Promise.all(
      [...ngp.loadedFiles(), ...ngp.unloadedFiles()].map(async (file) => {
        // The analyzer has a replaced file as its replacement is. After a build, only a file that
        // was written since it began can be news.
        const isRead = !replacements.byFile.has(file) && (!built || (await writtenSince(file, built.since)));
        const text = isRead ? await readWritten(file) : undefined;
        // It has a module as other plugins left it, and the plugin as it was on disk.
        return text !== undefined && text !== (lastSeen(file) ?? ngp.textOf(file)) ? [file] : [];
      }),
    );
    // The analyzer read a template when it opened, and nobody has its text before the first report.
    const templates = [...bundledTemplates].filter((file) => ngp.mayBeOutdated(file));
    for (const file of [...changed.flat(), ...templates]) {
      if (built && !(bundleEngine() && compilers.has('client'))) {
        return;
      }
      await recordChange(file);
      await analyzeEdit(file, built ?? null);
    }
    if (built) {
      return;
    }
    // This build compiles every module as the analysis is now, and no `hotUpdate` comes for an edit.
    if (buildFailed || rebuild) {
      analyzed.clear();
    }
    rebuild = null;
    const engine = bundleEngine();
    const build = (compiled = engine ? {since, isBehind: false, isOver: false, found: new Map()} : null);
    if (engine && build) {
      engine
        .ensureCurrentBuildFinish()
        .then(() => followBuild(build))
        .catch(() => {});
    }
  }

  /**
   * Looks at a build of the whole bundle once it's over, in Vite's bundled dev mode: an edit that was
   * saved while it ran isn't in it if its module was compiled before, and Rolldown, which didn't
   * watch the file yet, has no `hotUpdate` for it. Files that nobody has reported are read once more,
   * since Vite's watcher can be later than the build, and misses a save right after it starts.
   */
  async function followBuild(build: BundleBuild): Promise<void> {
    if (bundleEngine()) {
      await analyzeUnreported(build);
    }
    foundLate = build.found;
    build.isOver = true;
    if (compiled === build) {
      compiled = null;
    }
    if (build.isBehind) {
      rebuildBundle();
    }
  }

  /**
   * Rolldown's dev engine, in Vite's bundled dev mode. Undefined until the server listens, once it
   * closes, and in a Vite that keeps the engine elsewhere. Rolldown 1.2 ends the process when it's
   * asked for a build after it has closed, so Vite's own note of that has to be there too.
   */
  function bundleEngine(): BundleEngine | undefined {
    try {
      const bundledDev = (devServer?.environments.client as {bundledDev?: {_closed?: boolean; devEngine?: Partial<BundleEngine>}} | undefined)?.bundledDev;
      if (bundledDev?._closed !== false) {
        return undefined;
      }
      const {devEngine} = bundledDev;
      const has = (name: keyof BundleEngine) => typeof devEngine?.[name] === 'function';
      return has('triggerFullBuild') && has('ensureCurrentBuildFinish') && has('ensureLatestBuildOutput') ? (devEngine as BundleEngine) : undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * Has Rolldown build the whole bundle again, in Vite's bundled dev mode, and the page load it: for an
   * edit that its `hotUpdate` doesn't come for. Once for all that's saved until that build compiles
   * its first module, since it reads every file before.
   */
  function rebuildBundle(): void {
    const engine = bundleEngine();
    const hot = devServer?.environments.client.hot;
    if (rebuild || !engine || !hot) {
      return;
    }
    const asked = (rebuild = {});
    const settle = () => {
      if (rebuild === asked) {
        rebuild = null;
      }
    };
    try {
      engine.triggerFullBuild();
      engine.ensureLatestBuildOutput().then(() => {
        settle();
        // Vite has told the page of a build that failed.
        if (!buildFailed && bundleEngine()) {
          hot.send({type: 'full-reload', path: '*'});
        }
      }, settle);
    } catch {
      settle();
    }
  }

  /**
   * An edit to a file of the bundle, in Vite's bundled dev mode. Returns the modules the engine has
   * to make again. The page reloads for them, unless one accepts the update, as stylesheets do, so a
   * component that gets its edit in place isn't among them.
   */
  async function updateBundle(context: Rolldown.PluginContext, {file: reported, modules}: EngineUpdate): Promise<string[] | undefined> {
    const file = vitePath(reported);
    const environment = devServer!.environments.client;
    const ngp = await getCompiler('client');
    const timestamp = Date.now();
    const without = (owners: string[]) => modules.filter((id) => !owners.includes(cleanId(id)));
    // The engine fails on a module it doesn't know.
    const including = (files: string[]) => {
      ngp.told(files);
      return [...new Set([...modules, ...files.filter((f) => context.getModuleInfo(f))])];
    };
    const codeOf: CodeOf = (tsFile) => [context.getModuleInfo(tsFile)?.code ?? ''];
    const edit = analyzed.get(file);
    if (!edit) {
      const owners = hmr && preprocessInlineStyle ? ngp.inlineStyleOwners(file).filter((owner) => context.getModuleInfo(owner) && !failed.has(owner)) : [];
      const sent = await Promise.all(owners.map(async (owner) => ((await applyTemplate(environment, ngp, file, owner, timestamp, codeOf)) === 'sent' ? [owner] : [])));
      return without(sent.flat());
    }
    try {
      const {content, stale} = edit;
      const replaced = replacements.byReplacement.get(file);
      if (replaced) {
        return including([...stale, ...replaced]);
      }
      if (content === null) {
        tsEdits.get(file)?.settle(false);
        forgetUpdates(ngp, file);
        return including([...stale, ...(context.getModuleInfo(file)?.importers ?? [])]);
      }
      if (TS_MODULE.test(file)) {
        if (await updateClass(environment, ngp, file, edit)) {
          return without([file]);
        }
        return including(await ngp.affected(file, stale));
      }
      const owners = await loadedOwners(ngp, file);
      if (owners.length === 0) {
        return including(stale);
      }
      ngp.told(owners);
      // The engine calls its hooks one after another, and the template has to know what comes of the class.
      for (const owner of owners) {
        const classEdit = analyzed.get(owner);
        if (classEdit) {
          await updateClass(environment, ngp, owner, classEdit);
        }
      }
      if (hmr && !owners.some((owner) => failed.has(owner))) {
        if (edit.previous === content) {
          return without(owners);
        }
        const spans = debug ? new Spans(file) : undefined;
        const outcomes = await Promise.all(owners.map((owner, i) => applyTemplate(environment, ngp, file, owner, timestamp, codeOf, i === 0 ? spans : undefined)));
        if (outcomes.every((outcome) => outcome === 'sent')) {
          return without(owners);
        }
      }
      return including([...stale, ...owners]);
    } finally {
      analyzed.delete(file);
    }
  }

  /** Whether a `.ts` edit was applied in place, decided once. */
  function updateClass(environment: DevEnvironment, ngp: NgpCompiler, file: string, edit: AnalyzedEdit): Promise<boolean> {
    return (edit.inPlace ??= (async () => {
      const {content, previous} = edit;
      const inPlace =
        hmr && content !== null && previous !== undefined && !failed.has(file) && (await updateInline(environment, ngp, file, previous, content, Date.now(), []));
      tsEdits.get(file)?.settle(inPlace);
      return inPlace;
    })());
  }

  /** Drops what the page was to get of the components of a deleted file. */
  function forgetUpdates(ngp: NgpCompiler, file: string): void {
    const prefix = decodeURIComponent(ngp.componentId(file, ''));
    for (const componentId of componentUpdates.keys()) {
      if (componentId.startsWith(prefix)) {
        componentUpdates.delete(componentId);
      }
    }
  }

  /** The modules this plugin transforms, and those it wants to know the read time of. */
  const transformed: {id: {include: RegExp; exclude: RegExp[]}; code?: RegExp} = {
    id: {include: TS_MODULE, exclude: [/\.d\.[cm]?ts$/, /\/node_modules\//]},
  };
  const linkStyles = () => config.command === 'serve' && !testing;
  const loaded = {id: {include: [TYPE_CHECK_CLIENT, UPDATES_CLIENT_FILTER, TS_MODULE], exclude: [/\.d\.[cm]?ts$/, /\/node_modules\//]}};

  return {
    name: 'vite-plugin-ngp',
    api: {
      getCompiler: async (consumer) => builds.get(consumer) ?? getCompiler(consumer),
      hmr: () => hmr,
      linkStyles,
      sourceMaps: () => readsSourceMaps(config),
      once(consumer, key, make) {
        const build = builds.get(consumer);
        return build ? build.program.once(key, make) : make();
      },
      shareProgram(program) {
        shared = program;
      },
      entries: () => entries,
      cache: () => cache,
      activity,
      startThreads,
      async componentStyles(file) {
        const build = builds.get('client') ?? builds.get('server');
        if (build) {
          return build.componentStyles(file);
        }
        const compiler = compilers.get('client');
        return compiler ? (await compiler).componentStyles(file) : [];
      },
      angularSsr: () => angularSsr,
      linked,
      checksWhileRendering: () => typeCheck && !compilesAhead(),
      reportTypeCheck,
    },
    // Before Vite's own TypeScript transform: ngp returns TypeScript, and Vite strips the types.
    enforce: 'pre',

    // The same compile-time globals the Angular CLI defines, so Angular can drop dev-only and JIT
    // code. The linker makes every library AOT, so JIT is never needed.
    config(userConfig, env) {
      serve = env.command === 'serve';
      hmr = serve && options.hmr !== false && !testing;
      root = path.resolve(userConfig.root ?? process.cwd());
      if (ssrEntry && usesAngularSsr(root)) {
        // In Vite's form: the dependency scan takes the server entry as a glob, and a glob with
        // Windows' backslashes matches nothing.
        angularSsr = {mainServer: vitePath(path.resolve(root, ssrEntry)), server: angularSsrServer(root, ssrOptions?.server)};
        // `@angular/ssr` imports beasties, which a strict package manager keeps out of the app's
        // reach, and so are its dependencies.
        angularSsrDependencies = dependencyClosure('@angular/ssr', root);
        if (options.i18n) {
          throw new Error('[vite-plugin-ngp] i18n with @angular/ssr is not supported yet: use the render(url, document) server entry' + seeTroubleshooting('i18n-with-angular-ssr'));
        }
      }
      if (testing) {
        // `test.jitCompat` keeps NgModule scopes, which TestBed's JIT overrides read.
        const define = {ngJitMode: String(jitCompat), ngHmrMode: 'false'};
        // With `test.externalLibraries` the libraries stay with Node, linked by a hook: see
        // link-hook.ts.
        if (externalLibraries) {
          return {define};
        }
        // Vitest leaves node_modules to Node, which would load Angular libraries unlinked, and
        // they'd need the JIT compiler. Inlining them sends them through the linker, and keeps
        // one copy of @angular/core. Tests use devDependencies too.
        const inline = [
          /[\\/]node_modules[\\/]@angular[\\/]/,
          ...findAngularLibraries(root, {devDependencies: true}).map(packagePathPattern),
        ];
        return {define, test: {...defaultPool(userConfig), server: {deps: {inline}}}} as UserConfig;
      }
      return {
        define: {
          ngJitMode: 'false',
          // `$localize`, never Closure's goog.getMsg, for i18n messages.
          ngI18nClosureMode: 'false',
          ngHmrMode: String(hmr),
          ...(env.command === 'build' ? {ngDevMode: 'false'} : {}),
        },
        ...(ssrEntry && {
          // `vite build` builds every environment: the browser bundle and the server entry.
          builder: {},
          environments: ssrEnvironments(
            userConfig,
            angularSsr ? {'main.server': MAIN_SERVER_ID, ...(angularSsr.server ? {server: SERVER_ID} : {})} : ssrEntry,
          ),
        }),
      };
    },

    configEnvironment(name, environment) {
      if ((environment.consumer ?? (name === 'client' ? 'client' : 'server')) === 'client') {
        return {
          define: {ngServerMode: 'false'},
          ...(serve && !testing && name === 'client' ? {optimizeDeps: {rolldownOptions: {plugins: [dependencyScan('client')]}}} : {}),
        };
      }
      // Server environments externalize node_modules by default, and Node would then load Angular
      // libraries unlinked, which needs the JIT compiler. Bundling them runs the linker, and keeps
      // a single copy of @angular/core.
      const noExternal = [/^@angular\//, ...findAngularLibraries(root).map(packagePattern), ...angularSsrDependencies.map(packagePattern)];
      return {
        define: {ngServerMode: 'true', ngHmrMode: 'false'},
        // Vite's module runner asks for one import at a time, and Vite transforms a module's imports
        // ahead for the browser only. So the first page waited for every module of the server in turn.
        ...(serve && !testing && ssrEntry && name === 'ssr' ? {dev: {preTransformRequests: environment.dev?.preTransformRequests ?? true}} : {}),
        // Vitest reads `noExternal` as a list to inline, which `test.externalLibraries` turns off.
        ...(externalLibraries ? {} : {resolve: {noExternal}}),
        // In the dev server, pre-bundle those libraries once, linked, into the cache directory,
        // instead of linking and transforming them again on every start. A server environment the
        // plugin doesn't own, like a Cloudflare Worker's, may still pre-bundle them with its own
        // optimizer, so it gets the linker there too.
        ...(serve && !testing
          ? {
              optimizeDeps:
                ssrEntry && name === 'ssr'
                  ? serverOptimizeDeps(noExternal, angularSsr, dependencyScan('server'), linkerRolldownPlugin(startThreads))
                  : {rolldownOptions: {plugins: [linkerRolldownPlugin(startThreads)]}},
            }
          : {}),
      };
    },

    configResolved(resolved) {
      config = resolved;
      bundled = isBundledDev(config) && !testing;
      if (bundled && ssrEntry) {
        throw new Error(`[vite-plugin-ngp] ssr doesn't work in Vite's bundled dev mode yet: remove experimental.bundledDev, or set it only where you don't render on the server` + seeTroubleshooting('ssr-in-bundled-dev'));
      }
      preprocessInlineStyle =
        inlineStyleLanguage === 'css' && options.processInlineCss === false ? null : inlineStylePreprocessor(config, inlineStyleLanguage);
      // Builds, test runs and dev servers reuse output from the last run (decisions 66 and 145).
      if (options.cache !== false) {
        // The `cache.dir` option, resolved from Vite's root like every other path the plugin
        // takes, or else a folder in Vite's `cacheDir`.
        const dir = cacheDirOption === undefined ? path.join(config.cacheDir, 'vite-plugin-ngp/cache') : path.resolve(config.root, cacheDirOption);
        // Entries are 256 folders of JSON files. In the root, or in a folder the root is inside,
        // such as the workspace root, they'd land among the sources.
        if (cacheDirOption !== undefined && !isOutside(dir, config.root)) {
          throw new Error(`[vite-plugin-ngp] cache.dir is ${dir}, which holds Vite's root. Name a folder for the cache alone, such as node_modules/.cache/vite-plugin-ngp` + seeTroubleshooting('cache-dir-holds-root'));
        }
        cache = new OutputCache(dir, cacheScope(config.root));
      }
      // The default names the server entry too, so a custom `ssr.entry` gets its polyfills and
      // i18n prelude without the app having to restate `src/main.ts` in `entries`.
      if (options.entries) {
        entries = options.entries.map((e) => vitePath(path.resolve(config.root, e)));
      } else {
        const defaults = testing
          ? []
          : ['src/main.ts', 'src/main.server.ts', ...(ssrEntry ? [ssrEntry] : []), ...(angularSsr?.server ? [angularSsr.server] : [])];
        entries = [...new Set(defaults.map((e) => vitePath(path.resolve(config.root, e))))].filter((e) => fs.existsSync(e));
      }
      for (const {replace, with: replacement} of options.fileReplacements ?? []) {
        const from = vitePath(path.resolve(config.root, replace));
        const to = vitePath(path.resolve(config.root, replacement));
        // The CLI's check and message.
        if (!fs.existsSync(to)) {
          throw new Error(`The ${to} path in file replacements does not exist.`);
        }
        replacements.byFile.set(from, to);
        // ngp's analyzer keeps the content it's given by a path that it doesn't look a template up by.
        if (process.platform === 'win32' && from.endsWith('.html')) {
          config.logger.warn(`[vite-plugin-ngp] fileReplacements: Angular's compiler reads ${replace} itself on Windows, so its component keeps that template. Replace a script that the component has its template from.`);
        }
      }
      for (const [from, to] of replacements.byFile) {
        const others = replacements.byReplacement.get(to) ?? (replacements.byFile.has(to) ? [] : [to]);
        replacements.byReplacement.set(to, [from, ...others]);
      }
      if (compilesAhead()) {
        // Rolldown applies a filter before it calls JavaScript. No edit can come in during the
        // build, and the analyzer reads the files itself, so it needs no other module. Unless a plugin
        // may have changed it: a component can have its template from any module.
        if (!isChangedBefore(config.plugins)) {
          transformed.code = ANGULAR_CODE;
        }
        loaded.id.include = [TYPE_CHECK_CLIENT];
      }
    },

    // Before anything is built: the environments, each with this plugin of its own, get one program.
    buildApp: {
      order: 'pre',
      async handler(builder) {
        const plugins = Object.values(builder.environments).flatMap((environment) => environment.plugins.filter((plugin) => plugin.name === 'vite-plugin-ngp'));
        const program: SharedProgram = {program: null, users: plugins.length};
        for (const plugin of plugins) {
          (plugin.api as CompilerApi).shareProgram(program);
        }
      },
    },

    configureVitest(context) {
      vitest = context.vitest;
      // Vitest caches transformed modules on disk, keyed by the module's own content. A compiled
      // component also depends on its template, its styles, and the components it imports, so
      // the app's modules stay out of that cache. The plugin's own cache, whose key covers all of
      // that, serves them instead (`OutputCache`). Linked libraries stay in Vitest's. Its key
      // covers the config file but not `define` or how a library was linked, so `test.jitCompat`
      // adds to it: a run with it never reads a module linked or defined without it.
      context.defineCacheKeyGenerator(({id}) => (isAppModule(id) ? false : jitCompat ? 'vite-plugin-ngp:jit-compat' : undefined));
      if (!externalLibraries) {
        return;
      }
      const project = context.project.config;
      // Browser mode pre-bundles the libraries, linked, as the dev server does.
      if (project.browser?.enabled) {
        return;
      }
      if (project.pool?.startsWith('vm')) {
        throw new Error(`[vite-plugin-ngp] test.externalLibraries needs pool 'forks' or 'threads', not '${project.pool}': a vm pool loads external modules itself, past the hook that links them` + seeTroubleshooting('external-libraries-pool'));
      }
      // A setup file ahead of every other, so the hook is in place before one of them imports
      // Angular. It carries what the hook needs: the worker has no other way to ask.
      const hook: LinkHookOptions = {dir: cache?.dir ?? null, scope: cacheScope(config.root), jit: jitCompat};
      const setup = path.join(config.cacheDir, 'vite-plugin-ngp/link-libraries.mjs');
      fs.mkdirSync(path.dirname(setup), {recursive: true});
      fs.writeFileSync(setup, `import {register} from ${JSON.stringify(new URL('./link-hook.js', import.meta.url).href)};\n\nregister(${JSON.stringify(hook)});\n`);
      if (!project.setupFiles.includes(setup)) {
        project.setupFiles.unshift(setup);
      }
    },

    configureServer(server) {
      watcher = server.watcher;
      if (testing) {
        testServer = server;
        for (const event of ['change', 'add', 'unlink'] as const) {
          server.watcher.on(event, (file) => {
            onTestEdit(server, vitePath(file), event !== 'change').catch((error) => {
              config.logger.error(`[vite-plugin-ngp] ${file}: ${String(error)}`);
            });
          });
        }
        return;
      }
      devServer = server;
      // macOS and Windows take `child.ts` and `Child.ts` for one file, and ngp's analyzer goes on with
      // the first name it had for it. Its HMR ids and the files it reports then name one that Vite
      // doesn't have, and edits don't get to the page. Nothing but a new analyzer learns the name.
      server.watcher.on('add', (reported) => {
        const file = vitePath(reported);
        const before = spellings.get(file.toLowerCase());
        if (before !== undefined && before !== file && isSameFile(before, file)) {
          spellings.clear();
          const named = (f: string) => path.relative(config.root, f);
          restart(`${named(before)} is ${named(file)} now`);
        }
      });
      // Reading the program back takes the engine's threads a moment, and the first module would
      // wait for it. Until a page asks for one there's time. That module also reports a failure.
      getCompiler('client').catch(() => {});
      if (typeCheck) {
        const viteHmr = server.config.server.hmr;
        typeCheckOverlay = viteHmr !== false && (typeof viteHmr !== 'object' || viteHmr.overlay !== false);
        // A server that a script started with these plugins restarts with them too. The next one is
        // set up before the last one closes.
        void devCheck?.close();
        const devTypeCheck = startDevTypeCheck({
          server,
          activity,
          checkAll: () => getEditChecks().checkAll(),
          checkEdits: () => getEditChecks().checkEdits(),
          filesChanged: () => checker?.filesChanged(),
          checker: () => checker,
          overlay: typeCheckOverlay,
        });
        devCheck = {...devTypeCheck, server};
      } else {
        // What waits for a quiet server has to know of the requests all the same.
        server.middlewares.use(activity.middleware);
      }
      // Runs after Vite's own middlewares, once its SPA fallback has rewritten a page request to
      // /index.html, and before Vite would serve that file as it is.
      const renderPages = () => {
        if (!ssrEntry) {
          return;
        }
        fetchInvalidated(server.environments.ssr);
        if (angularSsr) {
          server.middlewares.use(angularSsrDevMiddleware(server, angularSsr, cache, activity));
          return;
        }
        server.middlewares.use(async (req, res, next) => {
          const accept = req.headers.accept ?? '';
          if (req.method !== 'GET' || !cleanId(req.url ?? '').endsWith('.html') || !accept.includes('text/html')) {
            return next();
          }
          const url = req.originalUrl ?? req.url ?? '/';
          try {
            const environment = server.environments.ssr;
            const template = await fs.promises.readFile(path.join(config.root, cleanId(req.url!)), 'utf8');
            // After Vite's transform, so the contract reaches Angular as its own build wrote it.
            const document = addEventDispatchContract(await server.transformIndexHtml(url, template, req.originalUrl), config.root, config.html?.cspNonce);
            const entry = await importForPage<{default: (url: string, document: string) => Promise<string>}>(environment, ssrEntry);
            const html = await entry.default(url, document);
            res.setHeader('Content-Type', 'text/html');
            res.end(html);
          } catch (error) {
            server.ssrFixStacktrace(error as Error);
            next(error);
          }
        });
      };
      if (!hmr) {
        return renderPages;
      }
      // Compiled components import their update module from `<module dir>/@ng/component?c=<id>`,
      // after each angular:component-update. No update means an empty module.
      server.middlewares.use((req, res, next) => {
        if (!req.url?.includes('/@ng/component')) {
          return next();
        }
        const query = new URL(req.url, 'http://localhost').searchParams;
        const id = query.get('c');
        const update = id === null ? undefined : componentUpdates.get(id);
        // A page that loaded the component since has it. One that was told of it before may ask late.
        const isWanted = update && (!update.isCompiled || query.get('t') === String(update.timestamp));
        res.setHeader('Content-Type', 'text/javascript');
        res.setHeader('Cache-Control', 'no-cache');
        res.end(isWanted ? update.code : '', () => fetches.emit(FETCHED + id));
      });
      // A page that loads may have missed an update to a component it had fetched already.
      server.environments.client.hot.on(PENDING_EVENT, (_data, client) => {
        for (const [id, {isCompiled}] of componentUpdates) {
          if (!isCompiled) {
            client.send(UPDATE_EVENT, {id: encodeURIComponent(id), timestamp: Date.now()});
          }
        }
      });
      // Angular's runtime sends this when it can't apply an update.
      server.environments.client.hot.on('angular:invalidate', (data: {id?: string; message?: string}) => {
        config.logger.warn(`[vite-plugin-ngp] HMR failed for ${decodeURIComponent(data.id ?? '?')}: ${data.message ?? ''}. Reloading.` + seeTroubleshooting('hmr-failed'));
        server.environments.client.hot.send({type: 'full-reload'});
      });
      return renderPages;
    },

    async buildStart() {
      const {consumer} = this.environment.config;
      if (bundled && this.environment.name === 'client') {
        unreported = null;
      }
      if (config.build.watch) {
        // Vite doesn't wait for the last build to close, and doesn't close one that failed.
        await closing.get(consumer)?.catch(() => {});
        await closeCompilers(consumer);
        // The next may have files that the tsconfig's globs now find.
        checker?.filesChanged();
      }
      if (!compilesAhead()) {
        return;
      }
      const isStarting = !shared?.program;
      const program = shared?.program ?? startProgram(shared?.users ?? 1, consumer);
      if (shared) {
        shared.program = program;
      }
      builds.set(consumer, new BuildCompiler(program, () => openCompiler('server', {cache: cache ?? undefined}), isStarting, new PluginEdits(readEdited, replacedContents)));
    },

    // The type-check starts once every module is transformed, and runs while Rolldown renders and
    // minifies the chunks. That of a program compiled ahead is done, so its errors come before that.
    async buildEnd(error) {
      const {consumer} = this.environment.config;
      if (bundled && this.environment.name === 'client') {
        unreported = undefined;
        buildFailed = Boolean(error);
      }
      const build = builds.get(consumer);
      if (build?.startedProgram && !error) {
        await build.program.done;
      }
      if (typeCheck && !error && config.command === 'build' && consumer === 'client') {
        buildCheck = build ? build.checked(checkChanged) : runTypeCheck();
        buildCheck.catch(() => {});
        if (build) {
          await reportTypeCheck(this);
        }
      }
    },

    // Also runs for each environment when the dev server closes: a check still writing to the cache
    // would outlive it. A dev server's compilers close in closeServer, after every environment.
    async closeBundle() {
      // Not that of a server that took over: see configureServer.
      if (devCheck?.server.environments[this.environment.name] === this.environment) {
        await devCheck.close();
      }
      if (config.command === 'build') {
        if (debug && cache) {
          process.stderr.write(`vite-plugin-ngp cache: ${cache.hits} hits, ${cache.misses} misses (${cache.dir})\n`);
        }
        const {consumer} = this.environment.config;
        const closed = closeCompilers(consumer);
        closing.set(consumer, closed);
        return closed;
      }
    },

    closeWatcher() {
      checker?.close();
    },

    // Runs when a dev server closes or restarts, once every environment has finished its requests.
    // That covers `vite dev`, Vitest's server, and middleware mode, which has no HTTP server to close.
    // After a restart, the next request creates the compilers again.
    closeServer() {
      return closeCompilers();
    },

    // The dev server's clients: the overlay for type errors, and the updates a page may have missed.
    resolveId: {
      filter: {id: /^\/@ngp\/type-check-client\.js$|^\/@ng\/pending-updates$/},
      handler: (id) => (id === UPDATES_CLIENT ? RESOLVED_UPDATES_CLIENT : OVERLAY_CLIENT_ID),
    },
    load: {
      filter: loaded,
      handler(id) {
        if (id === OVERLAY_CLIENT_ID) {
          return OVERLAY_CLIENT;
        }
        if (id === RESOLVED_UPDATES_CLIENT) {
          return UPDATES_CLIENT_CODE;
        }
        // Vite reads the file after every load hook returns nothing. transform tells the compiler
        // when, so code read before a watcher edit can't undo it.
        readAt.set(`${this.environment.name}\0${id}`, performance.now());
        if (devServer) {
          const file = cleanId(id);
          const folded = file.toLowerCase();
          spellings.set(folded, spellings.get(folded) ?? file);
        }
        if (hmr && this.environment.name === 'client') {
          unserved.set(cleanId(id), {isStale: false});
        }
        return null;
      },
    },
    transformIndexHtml() {
      // A bundle has the overlay's client in it.
      if (typeCheckOverlay && !bundled) {
        // Vite adds `base` only to the URLs already in the page, not to a tag a plugin returns. And
        // a page on another origin than the dev server, which `server.origin` says there may be,
        // would resolve a root-relative URL against its own host.
        const src = (config.server.origin ?? '') + config.base + OVERLAY_CLIENT_URL.slice(1);
        return [{tag: 'script', attrs: {type: 'module', src}, injectTo: 'head'}];
      }
    },

    transform: {
      filter: transformed,
      async handler(code, id) {
        const file = cleanId(id);
        if (unreported !== undefined && this.environment.name === 'client') {
          await (unreported ??= analyzeUnreported());
        }
        if (hmr && this.environment.config.consumer === 'client') {
          // From disk, not `code`: the watcher's reports are compared with it, and another plugin
          // may have changed `code` already.
          const at = ++clock;
          const content = (await readWritten(file)) ?? code;
          loads.set(file, {at, content});
        }
        const ngp = builds.get(this.environment.config.consumer) ?? (await getCompiler(this.environment.config.consumer));
        if (this.environment.name === 'client') {
          failed.add(file);
        }
        const start = performance.now();
        const key = `${this.environment.name}\0${id}`;
        const at = readAt.get(key);
        readAt.delete(key);
        const compiling = activity.begin();
        let result: TransformResult | null;
        try {
          result = await ngp.transform(file, code, at, originalOf(this));
        } finally {
          compiling();
          if (this.environment.mode === 'dev' && this.environment.name === 'client') {
            const state = unserved.get(file);
            if (state?.isStale || (state?.text ?? code) !== code) {
              // The page gets it as it was before the edit, and has to ask again.
              this.environment.hot.send({type: 'full-reload'});
            }
            unserved.delete(file);
          }
        }
        if (debug) {
          const ms = (performance.now() - start).toFixed(1);
          // To stderr, like Vite's own DEBUG output: Vitest silences Vite's logger.
          const what = result?.cached ? 'reused' : result ? 'compiled' : 'unchanged';
          process.stderr.write(`vite-plugin-ngp ${what} ${path.relative(config.root, file)} (${ms} ms)\n`);
        }
        // Freshly compiled code already contains any pending template update. Only the browser's
        // does: a server compile has no HMR code, and the browser may not have fetched its update
        // yet (#258).
        if (this.environment.config.consumer === 'client' && ngp instanceof NgpCompiler) {
          const prefix = decodeURIComponent(ngp.componentId(file, ''));
          for (const [componentId, update] of componentUpdates) {
            if (componentId.startsWith(prefix)) {
              // Not deleted: another page may have been told of it and not have fetched it yet.
              update.isCompiled = true;
            }
          }
        }
        const inBundle = bundled && this.environment.name === 'client';
        // Vite serves no single module then, so the overlay for type errors comes with the entry.
        const overlay = inBundle && typeCheckOverlay && entries.includes(file) ? `\nimport ${JSON.stringify(OVERLAY_CLIENT_URL)};` : '';
        if (!result) {
          failed.delete(file);
          return overlay ? {code: code + overlay, map: null} : null;
        }
        // Vite watches its root, and a module outside it once it loads it. ngp reads templates
        // itself, so a library's template, next to the app rather than in it, would never reach
        // hotUpdate. Not `this.addWatchFile`: that makes the template an import of the component,
        // and an edit would then reload the page instead of updating it in place.
        // The same goes for what an inline style read, a Sass partial for one, when HMR is on:
        // hotUpdate sends the component its new styles.
        const dependencies = result.styleDependencies ?? [];
        if (inBundle) {
          // The file the analyzer reads for each: a replaced template's replacement, which Windows can't have.
          const templates = (result.templates ?? []).map((template) => (process.platform === 'win32' ? template : (replacements.byFile.get(template) ?? template)));
          // Rolldown's engine watches what's in the bundle. An edit to one comes to `updateBundle`.
          for (const resource of [...templates, ...dependencies]) {
            this.addWatchFile(resource);
          }
          templates.forEach((template) => bundledTemplates.add(template));
          analyzed.delete(file);
        }
        for (const resource of [...(result.templates ?? []), ...(hmr ? dependencies : [])]) {
          if (watcher && !watchedResources.has(resource) && isOutside(config.root, resource)) {
            watchedResources.add(resource);
            watcher.add(resource);
          }
        }
        // Without HMR, an edit to one has to compile the component again: for `vite build --watch`,
        // for Vitest's reruns, and for a page reload. In a build nothing else watches a template.
        if (!hmr) {
          for (const resource of [...(config.command === 'build' ? (result.templates ?? []) : []), ...dependencies]) {
            this.addWatchFile(resource);
          }
        }
        const read = readEachOnce();
        for (const d of result.diagnostics) {
          const log = await diagnosticLog(d, file, config.root, read);
          // ts.DiagnosticCategory.Error
          if (d.category === 1 && !(extendedAsWarnings && EXTENDED_DIAGNOSTIC_CODES.has(d.code))) {
            this.error(log);
          } else {
            this.warn(log);
          }
        }
        failed.delete(file);
        const {consumer} = this.environment.config;
        const isReloading = hmr && consumer === 'client';
        const {code: output, map, files} = linkStyles()
          ? rewriteToUrls(result.code, result.map, devStylesheetUrl(config, consumer), isReloading)
          : {code: result.code, map: result.map, files: []};
        const imports = inBundle ? importLinked(files, hmr) + overlay : '';
        // `{mappings: ''}` is Rollup's "no map, and none is missing".
        return {code: (isReloading ? loadPendingUpdates(output) : output) + imports, map: map === '' ? {mappings: ''} : map};
      },
    },

    // Vite calls this once per environment for every change, before any hotUpdate, so a template
    // update can see a class change from the same save.
    // Vite awaits this before any hotUpdate for the change, calling it once per environment, all
    // at once. Chained, not shared: the environments' calls for one save read the same content,
    // and every call after the first is a repeat. A second save of the file that's reported while
    // the first is still being read gets its own read, after it.
    async watchChange(reported) {
      const id = vitePath(reported);
      await recordChange(id);
      if (bundled && this.environment.name === 'client') {
        await analyzeEdit(id);
      }
    },

    // Template edits, and .ts edits that only change inline templates or styles, update the
    // component in place. Every other edit returns the affected modules, and since compiled
    // components don't accept updates, Vite reloads the page.
    async hotUpdate(options) {
      if (bundled) {
        // Vite may come to call this itself in the mode. The page then reloads for what `watchChange`
        // took into the analysis.
        return 'server' in options ? undefined : (updateBundle(this as unknown as Rolldown.PluginContext, options as EngineUpdate) as never);
      }
      const {file, type, read, timestamp, modules} = options;
      const spans = debug && file.endsWith('.html') && this.environment.name === 'client' ? new Spans(file) : undefined;
      // Each environment updates its own compiler, so the server renders the edit too.
      const compiler = compilers.get(this.environment.config.consumer);
      if (!compiler) {
        return;
      }
      if (!(TS_MODULE.test(file) || file.endsWith('.html'))) {
        // A file an inline style read when it was compiled, such as a Sass partial or an
        // `@import`ed stylesheet. Without HMR
        // it's a watched file of the component's module, and Vite reloads the page.
        if (!hmr || !preprocessInlineStyle) {
          return;
        }
        // With HMR Vite has no module for it, since nothing loaded it through Vite, and would do
        // nothing. Each component that used it gets its styles again, in place where it can.
        const ngp = await compiler;
        const owners = ngp.inlineStyleOwners(file);
        // The server compiles a component again for its next render. A component whose last
        // compile for the browser failed isn't running, so the page reloads to see if it compiles now.
        const reloading = owners.filter((owner) => this.environment.name !== 'client' || failed.has(owner));
        for (const owner of owners.filter((o) => !reloading.includes(o))) {
          void updateTemplate(this.environment, ngp, file, [owner], [], timestamp);
        }
        return invalidateAll(this.environment.moduleGraph, modulesOf(this.environment.moduleGraph, reloading), modules);
      }
      // The analyzer holds the replacement's content for a replaced file, so an edit to the
      // replaced file changes nothing.
      if (isReplaced(file)) {
        return;
      }
      const ngp = await compiler;
      const graph = this.environment.moduleGraph;
      if (this.environment.config.consumer === 'client') {
        checkTypesOf(file);
      }
      // The event type isn't reliable: macOS's watcher reports some new files as updates, and a
      // file can be gone by the time an update is handled. Whether it can be read decides.
      const content = type === 'delete' ? null : await Promise.resolve().then(read).catch(() => null);

      // An edit to a replacement is an edit to the file it replaces. The page reloads: the
      // analyzer only knows the replaced file's path, so there's no in-place update to make.
      const replacedFiles = replacements.byReplacement.get(file);
      if (replacedFiles) {
        if (content === null) {
          return;
        }
        const {stale} = await updateAll(ngp, replacedFiles, content);
        return invalidateAll(graph, modulesOf(graph, [...stale, ...replacedFiles]), modules);
      }

      if (content === null) {
        tsEdits.get(file)?.settle(false);
        const stale = await ngp.remove(file);
        ngp.told(stale);
        forgetUpdates(ngp, file);
        // Every importer has to resolve its imports again, and fail now if it still imports the
        // file, whether or not the analyzer knew about the import.
        const importers = modulesOf(graph, [file]).flatMap((mod) => [...mod.importers]);
        return invalidateAll(graph, [...modulesOf(graph, stale), ...importers], modules);
      }

      spans?.lap('read');
      const {stale, previous} = await ngp.update(file, content, 'watcher');
      ngp.keep(stale.filter((f) => f !== file));
      spans?.lap('analyze');
      const owners = file.endsWith('.html') ? await loadedOwners(ngp, file) : [];
      ngp.told(owners);
      spans?.lap('owner');
      // The watcher reported a write this compiler already has. The report that brought it
      // handled it.
      const repeat = previous === content;

      if (owners.length > 0 && hmr && this.environment.name === 'client' && !owners.some((owner) => failed.has(owner))) {
        // Decided in the background: Vite runs the other environments' hotUpdate only after this
        // one returns, and the server has to see the new template before the page reloads.
        const stylesheets = scanningStylesheets(graph, file);
        if (!repeat) {
          // The page gets the template first: Tailwind makes a stylesheet on the thread that has to
          // serve the template, and that can take ten times as long.
          void updateTemplate(this.environment, ngp, file, owners, stale, timestamp, spans).then(async () => {
            for (const mod of stylesheets.filter((sheet) => !isComponentStylesheet(sheet))) {
              await this.environment.reloadModule(mod);
            }
          }).catch((error) => config.logger.error(`[vite-plugin-ngp] Updating the stylesheets that scan ${file} failed: ${String(error)}`));
        }
        // Returning [] would make Vite reload: it treats every changed .html file with no modules
        // as a page. A node for the template that Vite has never transformed stops update
        // propagation without a reload, which is what "handled" means here.
        const url = '/' + path.relative(config.root, file).split(path.sep).join('/');
        const node = await graph.ensureEntryFromUrl(url, false);
        return repeat ? [node] : [node, ...stylesheets.filter(isComponentStylesheet)];
      }

      if (TS_MODULE.test(file) && hmr && this.environment.name === 'client') {
        if (repeat) {
          // For a .ts file, no modules means handled. Unless a transform brought the edit before this
          // report: the page has the file itself as it is now, and what depends on it as it was.
          const affected = stale.length > 0 ? await ngp.affected(file, stale) : [];
          const changed = invalidateAll(graph, modulesOf(graph, affected), []) ?? [];
          ngp.told(affected);
          reloadOnceServed(this.environment, changed, file, content);
          return changed;
        }
        const stylesheets = scanningStylesheets(graph, file);
        const inPlace =
          previous !== undefined &&
          !failed.has(file) &&
          (await updateInline(this.environment, ngp, file, previous, content, timestamp, stylesheets));
        const edit = tsEdits.get(file);
        if (edit?.content === content) {
          edit.settle(inPlace);
        }
        if (inPlace) {
          // For a .ts file, no modules means handled.
          return stylesheets;
        }
      }

      const affected = TS_MODULE.test(file) && !repeat ? await ngp.affected(file, stale) : stale;
      const changed = invalidateAll(graph, modulesOf(graph, [...affected, ...owners]), modules);
      ngp.told(affected);
      if (hmr && this.environment.name === 'client') {
        reloadOnceServed(this.environment, changed ?? modules, file, content);
      }
      return changed;
    },
  };
}

/**
 * Gives each replaced file its replacement's content, which is what the analyzer sees too. The
 * replaced file keeps its own id, so its imports resolve from where it is.
 */
function fileReplacementsPlugin(fileReplacements: NonNullable<NgpPluginOptions['fileReplacements']>, replacements: Replacements): Plugin {
  // Matches files named like a replaced file, so the hook runs for little else.
  const names = fileReplacements.map((r) => path.basename(r.replace).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return {
    name: 'vite-plugin-ngp:file-replacements',
    enforce: 'pre',
    load: {
      filter: {id: new RegExp(`[\\/](?:${names.join('|')})(?:$|\\?)`)},
      async handler(id) {
        const replacement = replacements.byFile.get(cleanId(id));
        if (!replacement) {
          return null;
        }
        this.addWatchFile(replacement);
        return fs.promises.readFile(replacement, 'utf8');
      },
    },
  };
}

const LINKER_FILTER = {
  // The dev server asks for dependencies it serves unbundled with a query, like `?v=6288c9a3`.
  id: {include: /\.[cm]?js(?:[?#]|$)/, exclude: /[\\/]node_modules[\\/]\.vite[\\/]/},
  code: LINKER_MARKER,
};

/**
 * Links with linker.ts, loaded by the first library that needs it: it brings in Angular's linker,
 * which a dev server with its dependencies pre-bundled has no use for.
 */
function link(code: string, id: string, jit: boolean, sourceMaps = true) {
  linker ??= createRequire(import.meta.url)('./linker.js') as typeof import('./linker.js');
  return linker.link(code, id, jit, sourceMaps);
}
let linker: typeof import('./linker.js') | undefined;

/** The linker as a Rolldown plugin, for Vite's dependency pre-bundling. */
function linkerRolldownPlugin(threads: StartThreads, jit = false): RolldownPlugin {
  return {
    name: 'vite-plugin-ngp:linker',
    transform: {
      filter: LINKER_FILTER,
      async handler(code: string, id: string) {
        const apart = await threads.link(code, id, jit);
        return (apart ? apart.linked : link(code, id, jit)) as never;
      },
    },
  };
}

/**
 * Runs Angular's linker on library code, both where Vite pre-bundles it and where it doesn't.
 * `jit` keeps what JIT needs (`test.jitCompat`).
 */
function linkerPlugin(api: CompilerApi, jit: boolean): Plugin {
  /** Where Vite writes its pre-bundles: `<cacheDir>/deps`, `deps_ssr`, and so on, one per environment. */
  let preBundles: string | undefined;
  let sourceMaps = true;
  return {
    name: 'vite-plugin-ngp:linker',
    config() {
      // In dev, Vite pre-bundles the client's dependencies with Rolldown, outside the plugin
      // pipeline. This reaches the client environment only; server environments get theirs from
      // `configEnvironment`. Vitest's browser mode pre-bundles the same way. Its hash leaves out
      // Rolldown plugins but not `transform`, so the `define` that matches JIT linking also
      // keeps a pre-bundle linked one way from being reused for the other.
      return {
        optimizeDeps: {
          rolldownOptions: {plugins: [linkerRolldownPlugin(api.startThreads, jit)], ...(jit ? {transform: {define: {ngJitMode: 'true'}}} : {})},
        },
      };
    },
    configResolved(config) {
      preBundles = `${config.cacheDir}/deps`;
      sourceMaps = readsSourceMaps(config);
    },
    // Production builds, and dependencies Vite serves without pre-bundling.
    transform: {
      filter: LINKER_FILTER,
      handler(code, id) {
        // A pre-bundle was linked when it was built. The filter leaves out the default `cacheDir`;
        // this covers any other. @angular/core's pre-bundle carries the marker, as the code that
        // defines `ɵɵngDeclare*`, so it would be parsed whole on every start to link nothing.
        if (preBundles && id.startsWith(preBundles)) {
          return null;
        }
        const cache = api.cache();
        // Linking is a function of the file, the installed Angular, which the cache's scope covers,
        // and JIT mode. The text and the key are the ones the hook that links libraries as Node
        // loads them uses (link-hook.ts), so a library linked one way is found the other.
        const input = withoutSourceMapComment(code);
        const run = () => link(input, id, jit, sourceMaps);
        const key = linkerKey(cleanId(id), input, jit);
        return (cache ? cache.reuse(sourceMaps ? key : [...key, 'no source map'], run) : run()) as never;
      },
    },
  };
}

function ssrOptionsOf(options: NgpPluginOptions): SsrOptions | null {
  return options.ssr === true ? {} : options.ssr || null;
}

/** The `@angular/ssr` Node server: the `server` option, or `src/server.ts` when it exists. */
function angularSsrServer(root: string, option: string | undefined): string | null {
  const file = vitePath(path.resolve(root, option ?? 'src/server.ts'));
  if (fs.existsSync(file)) {
    return file;
  }
  if (option) {
    throw new Error(`[vite-plugin-ngp] ssr.server is ${option}, and ${file} does not exist` + seeTroubleshooting('ssr-server-missing'));
  }
  return null;
}

/**
 * With `ssr`, the browser bundle goes to `<build.outDir>/client` and the server entry to
 * `<build.outDir>/server`. An environment's own `build.outDir` wins over the top-level one, so
 * these follow the app's `build.outDir`, and an outDir the app set on an environment is kept.
 *
 * Vite builds the environments in the order the config names them, and the server's build reads the
 * browser's. An app that sets something on `ssr` alone names that one first.
 *
 * Vite copies the public folder into both. Browsers get those files from the first, and `ng build`
 * writes them there only.
 */
function ssrEnvironments(userConfig: UserConfig, ssrEntry: string | Record<string, string>): UserConfig['environments'] {
  if (userConfig.environments) {
    const {client = {}, ...others} = userConfig.environments;
    userConfig.environments = {client, ...others};
  }
  const outDir = userConfig.build?.outDir ?? 'dist';
  const outDirOf = (name: 'client' | 'ssr', folder: string) =>
    userConfig.environments?.[name]?.build?.outDir ? {} : {outDir: path.join(outDir, folder)};
  return {
    client: {build: outDirOf('client', 'client')},
    ssr: {
      build: {
        ...outDirOf('ssr', 'server'),
        copyPublicDir: userConfig.environments?.['ssr']?.build?.copyPublicDir ?? false,
        rolldownOptions: {input: ssrEntry},
      },
    },
  };
}

/**
 * Dependency pre-bundling for the `ssr` environment in the dev server. Vite turns it off for
 * server environments: Node loads `node_modules` itself. Angular libraries can't be left to
 * Node (`resolve.noExternal`, above), and without pre-bundling Vite linked and transformed every
 * one of them on every start, which was most of the first page's time. Discovery scans the server
 * entry, Vite's input for this environment. The bundle holds only the libraries Vite wouldn't
 * externalize: everything else they import stays an import, so Node loads one copy of rxjs for
 * the bundle and for the app. The cache lives in `node_modules/.vite/deps_ssr`, keyed by the
 * lockfile and the config, like the client's.
 */
function serverOptimizeDeps(noExternal: RegExp[], angularSsr: AngularSsrFiles | null, scan: RolldownPlugin, linker: RolldownPlugin): DepOptimizationOptions {
  const bundled = (id: string) => noExternal.some((pattern) => pattern.test(id));
  const externalizer: RolldownPlugin = {
    name: 'vite-plugin-ngp:ssr-external',
    resolveId: {
      // Bare imports from inside a bundled library. Entries have no importer.
      filter: {id: /^[\w@][^:]/},
      async handler(id, importer, options) {
        if (!importer || bundled(id) || isBuiltin(id)) {
          return null;
        }
        // What Vite externalizes for the ssr environment: a bare import that resolves into
        // node_modules. A linked workspace package resolves outside and stays bundled.
        const resolved = await this.resolve(id, importer, {...options, skipSelf: true});
        return resolved && /[\\/]node_modules[\\/]/.test(resolved.id) ? {id, external: true} : null;
      },
    },
  };
  // Vite writes a hidden source map next to each chunk, and parses and combines it with every
  // transform's map on every start: about 170 ms of the playground's first page, for stack traces
  // that point into fesm2022 instead of the readable pre-bundle. Rolldown writes the maps after
  // `generateBundle`, so they're removed once written.
  const noSourcemaps: RolldownPlugin = {
    name: 'vite-plugin-ngp:ssr-no-sourcemaps',
    async writeBundle(options, bundle) {
      await Promise.all(
        Object.values(bundle).map((chunk) =>
          chunk.type === 'chunk' && chunk.sourcemapFileName && options.dir
            ? fs.promises.rm(path.join(options.dir, chunk.sourcemapFileName), {force: true})
            : undefined,
        ),
      );
    },
  };
  return {
    noDiscovery: false,
    // With `@angular/ssr`, the input is the plugin's generated entries, which the scan can't read.
    // It scans the app's server entry instead, and `@angular/ssr` is listed, since the generated
    // entries import it. server.ts isn't scanned: it imports Express and the like, which Node loads.
    ...(angularSsr && {entries: [angularSsr.mainServer], include: ['@angular/ssr', '@angular/ssr/node']}),
    rolldownOptions: {
      // The server environment's `define` (the `config` and `configEnvironment` hooks), baked in
      // so Vite's define transform finds nothing to replace in the pre-bundle on each start.
      transform: {define: {ngJitMode: 'false', ngI18nClosureMode: 'false', ngHmrMode: 'false', ngServerMode: 'true'}},
      plugins: [scan, externalizer, linker, noSourcemaps],
    },
  };
}

/**
 * Whether anything reads a module's source map. The dev server and Vitest always do. A build does
 * when one of its environments emits source maps, by `build.sourcemap` or by `sourcemap` on a
 * Rolldown output. Otherwise a map is generated, handed to Rolldown and written to the output
 * cache for nothing.
 */
function readsSourceMaps(config: ResolvedConfig): boolean {
  if (config.command !== 'build') {
    return true;
  }
  return [config, ...Object.values(config.environments)].some(({build}) => {
    const outputs = [build.rolldownOptions.output].flat();
    return Boolean(build.sourcemap) || outputs.some((output) => Boolean(output?.sourcemap));
  });
}

/**
 * Angular's build optimizer, in `vite build` only: marks Angular's definitions and top-level code
 * pure, so Rolldown can drop what the app doesn't use. Runs after the linker for libraries, and
 * after Vite has stripped TypeScript for the app's own modules.
 */
function optimizerPlugin(api: CompilerApi): Plugin[] {
  let sourceMaps = true;
  const optimizeModule = (code: string, id: string) => {
    const file = cleanId(id);
    const sideEffectFree = isSideEffectFree(file);
    const run = () => optimize(code, id, {sideEffectFree, sourceMaps});
    const cache = api.cache();
    // The pass reads the code, and the file's path for whether it's Angular's own package. An
    // entry holds the map, so one written without gets a key of its own.
    const parts = ['optimizer', file, sideEffectFree, code];
    return (cache ? cache.reuse(sourceMaps ? parts : [...parts, 'no source map'], run) : run()) as never;
  };
  // Two plugins, for a filter each. Rolldown runs a filter itself, where a hook that has to look
  // gets the code of every module copied to JavaScript, on the thread all plugins share.
  return [
    {
      name: 'vite-plugin-ngp:optimizer',
      apply: 'build',
      configResolved(config) {
        sourceMaps = readsSourceMaps(config);
      },
      config() {
        // What the CLI passes to esbuild as `pure`.
        return {build: {rolldownOptions: {treeshake: {manualPureFunctions: ['forwardRef']}}}};
      },
      transform: {
        filter: {id: [/\.[cm]?js$/, /[\\/]node_modules[\\/].*\.[cm]?ts$/], code: OPTIMIZER_CANDIDATE},
        handler: optimizeModule,
      },
    },
    {
      // Most of an app is a component, directive, pipe or NgModule that ngp compiled, with nothing
      // in it for the pass to mark.
      name: 'vite-plugin-ngp:optimizer-app',
      apply: 'build',
      transform: {
        filter: {id: {include: /\.[cm]?ts$/, exclude: [/\.d\.[cm]?ts$/, /[\\/]node_modules[\\/]/]}, code: COMPILED_MODULE_CANDIDATE},
        handler: optimizeModule,
      },
    },
  ];
}

/**
 * The stylesheets that list `file` as a dependency, as Tailwind does with every file it scans for
 * class names: Vite makes each such file an import of the stylesheet. An in-place update hands
 * Vite its own modules instead of the ones it was given, so these go with them, or a class used
 * for the first time gets no style until a reload. Vite updates a stylesheet without a reload.
 *
 * A component's own stylesheet can be among them. The styles plugin's `hotUpdate` runs after this
 * one, reloads that stylesheet's <link>s itself and takes it off the list, so Vite never sends its
 * own update for it, which would drop the stylesheet's `ngcomp` query and its scoping.
 */
function scanningStylesheets(graph: EnvironmentModuleGraph, file: string): EnvironmentModuleNode[] {
  const importers = [...(graph.getModulesByFile(file) ?? [])].flatMap((mod) => [...mod.importers]);
  return [...new Set(importers.filter((mod) => isCSSRequest(mod.url)))];
}

/** The text Vite read, before another plugin changed it. Vite's dev server has it in the context, which isn't public. */
function originalOf(context: object): string | undefined {
  const {originalCode} = context as {originalCode?: unknown};
  return typeof originalCode === 'string' ? originalCode : undefined;
}

/** Whether `file` was written at `time` or later, by `Date.now()`. A file system can keep the second alone. */
async function writtenSince(file: string, time: number): Promise<boolean> {
  const stat = await fs.promises.stat(file).catch(() => null);
  return stat !== null && Math.max(stat.mtimeMs, stat.ctimeMs) >= Math.floor(time / 1000) * 1000;
}

/** An edit of `files`, which is several for the replacement of several. Both answers are for all of them. */
async function updateAll(ngp: NgpCompiler, files: string[], content: string | Promise<string>): Promise<{stale: string[]; previous: string | undefined}> {
  const updates = await Promise.all(files.map((file) => ngp.update(file, content, 'watcher')));
  return {stale: [...new Set(updates.flatMap(({stale}) => stale))], previous: updates[0]!.previous};
}

/**
 * Invalidates the stale modules, and returns them for Vite to propagate along with the modules
 * Vite picked itself. Vite's include, for a new file, every module whose import of it failed to
 * resolve before. With nothing stale, returns undefined and leaves Vite's choice alone.
 */
function invalidateAll(
  graph: EnvironmentModuleGraph,
  stale: EnvironmentModuleNode[],
  modules: EnvironmentModuleNode[],
): EnvironmentModuleNode[] | undefined {
  if (stale.length === 0) {
    return;
  }
  for (const mod of new Set(stale)) {
    graph.invalidateModule(mod);
  }
  return [...new Set([...stale, ...modules])];
}

function modulesOf(graph: EnvironmentModuleGraph, files: string[]): EnvironmentModuleNode[] {
  return files.flatMap((f) => [...(graph.getModulesByFile(f) ?? [])]);
}

/**
 * Whether one of the app's plugins gets to change a module before the compiler has it. One further
 * back in the list does so too with a `load` hook, as this plugin has none for a build, and with a
 * `transform` that asks to go first.
 */
function isChangedBefore(plugins: readonly Plugin[]): boolean {
  const compiler = plugins.findIndex(({name}) => name === 'vite-plugin-ngp');
  return plugins.some(({name, load, transform}, i) => {
    if (/^vite(?::|-plugin-ngp(?::|$))/.test(name)) {
      return false;
    }
    return !!load || (!!transform && (i < compiler || (typeof transform === 'object' && transform.order === 'pre')));
  });
}

function resolveTsconfig(root: string, configured: string | undefined, testing: boolean): string {
  const candidates = configured
    ? [configured]
    : [...(testing ? ['tsconfig.spec.json'] : []), 'tsconfig.app.json', 'tsconfig.json'];
  for (const candidate of candidates) {
    const file = path.resolve(root, candidate);
    if (fs.existsSync(file)) {
      return file;
    }
  }
  throw new Error(`vite-plugin-ngp: no tsconfig found in ${root} (tried ${candidates.join(', ')})` + seeTroubleshooting('no-tsconfig'));
}

/** A module the compiler plugin transforms: the app's own TypeScript. */
function isAppModule(id: string): boolean {
  const file = cleanId(id);
  return TS_MODULE.test(file) && !/\.d\.[cm]?ts$/.test(file) && !/[\\/]node_modules[\\/]/.test(file);
}

/**
 * The pool specs run in when they run on jsdom and the config doesn't choose: Vitest's
 * `vmThreads`. Vitest's own default builds a jsdom window for every spec file, which on a large
 * suite is a third of the run and more. `vmThreads` builds one per worker and runs each file in a
 * new VM context on it.
 *
 * The config's own choice stands, and so does what amounts to one: `isolate: false` asks for one
 * context per worker, which a vm pool doesn't do, and browser mode has no pool. Any other
 * environment keeps Vitest's pool, because a zone.js app's specs fail in a vm pool there. In
 * `node`, zone.js/node patches `process.nextTick`, which the files of a worker share, and the
 * second file of a worker stops with "Zone is not defined". On happy-dom they stop the same way.
 */
function defaultPool(userConfig: UserConfig): {pool?: 'vmThreads'} {
  const test = (userConfig as {test?: {pool?: unknown; isolate?: boolean; environment?: unknown; browser?: {enabled?: boolean}}}).test;
  return test?.environment === 'jsdom' && test?.pool === undefined && test?.isolate !== false && !test?.browser?.enabled ? {pool: 'vmThreads'} : {};
}

/** Vitest sets VITEST in the process that runs Vite and in every worker. */
function isVitest(): boolean {
  return !!process.env['VITEST'];
}

function cleanId(id: string): string {
  return id.replace(/[?#].*$/, '');
}

/** From one drive of Windows to another there's no relative path. */
function isOutside(folder: string, file: string): boolean {
  const relative = path.relative(folder, file);
  return relative.startsWith('..') || path.isAbsolute(relative);
}

/** Whether two spellings of a path lead to one file, as on a disk that ignores case. */
function isSameFile(a: string, b: string): boolean {
  const [first, second] = [a, b].map((file) => fs.statSync(file, {throwIfNoEntry: false}));
  return first !== undefined && second !== undefined && first.ino === second.ino && first.dev === second.dev;
}
