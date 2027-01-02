// Builds an Angular library with `vite build`, laid out the way ng-packagr lays one out:
//
//   <dest>/package.json                the library's own, with `exports` for each entry point
//   <dest>/fesm2022/<name>.mjs         one ES module per entry point, partially compiled
//   <dest>/types/<name>.d.ts           its declarations, flattened
//   <dest>/<secondary>/package.json    for each secondary entry point
//
// "Partially compiled" is what makes a library publishable: every component is a
// `ɵɵngDeclareComponent({...})` call that still holds its template as text, and the consumer's
// build links it into the code its own Angular version runs. ngp compiles that way with
// `compilationMode: 'partial'`, one module at a time like an app's, so the build is Vite's library
// mode with this plugin in it. See library-package.ts for the manifest and library-types.ts for
// the declarations.

import * as fs from 'node:fs';
import * as path from 'node:path';
import {readConfiguration} from '@angular/compiler-cli';
import {transform as esbuildTransform} from 'esbuild';
import {preprocessCSS, type Plugin, type ResolvedConfig, type Rolldown} from 'vite';
import {NgpCompiler, type InlineStylePreprocessor, type StylesheetPreprocessor} from './compiler.js';
import {diagnosticLog, readEachOnce} from './diagnostic-log.js';
import {writeLibraryTsconfig} from './entry-tsconfig.js';
import type {NgpPluginOptions} from './index.js';
import {assetFiles, bundleFiles, packageFiles, readLibrary, type Library} from './library-package.js';
import {bundleDeclarations, declarationPath, emitDeclarations, loadDeclarationBundlers, type ParsedFiles} from './library-types.js';
import {resolveToolchain} from './ngp-api.js';
import {inlineStylePreprocessor, INLINE_STYLE_LANGUAGES} from './styles.js';
import {seeTroubleshooting} from './troubleshooting.js';
import {buildReport, TypeChecker, type TypeCheckResult} from './type-check.js';
import {vitePath} from './windows-paths.js';

export interface LibraryOptions {
  /**
   * The library's folder, or its `ng-package.json`, from Vite's root. The folder holds the
   * library's `package.json`. Default: Vite's root.
   */
  project?: string;
}

const TS_MODULE = /\.[cm]?ts$/;
/** The tsconfigs a library build looks for in Vite's root, the first that exists. */
const TSCONFIGS = ['tsconfig.lib.prod.json', 'tsconfig.lib.json', 'tsconfig.json'];
/**
 * The browsers component styles are minified for, unless `build.cssTarget` names others: the
 * oldest of each that ng-packagr 22.4.0-next.0 supports without a browserslist config. esbuild
 * adds the vendor prefixes they need, such as `-webkit-user-select` for Safari, and no step of a
 * consumer's build could add them later.
 */
const CSS_TARGET = ['chrome119', 'edge119', 'firefox119', 'safari17.0', 'ios17.0'];
type InlineStyleLanguage = (typeof INLINE_STYLE_LANGUAGES)[number];

/**
 * What stays an import in the bundle: every specifier that isn't a path. That's each dependency,
 * and the library's other entry points, which import each other by name. A library never carries a
 * copy of something its consumer installs. oxc's helpers are the exception: they aren't a
 * dependency the library declares, so they're bundled.
 */
function isExternal(id: string, _importer: string | undefined, isResolved: boolean): boolean {
  return !(isResolved || id.startsWith('.') || id.startsWith('\0') || id.startsWith('/') || path.isAbsolute(id) || id.startsWith('@oxc-project/runtime'));
}

export function libraryPlugin(options: NgpPluginOptions): Plugin {
  const libraryOptions = typeof options.library === 'object' ? options.library : {};
  let library: Library;
  let config: ResolvedConfig;
  let tsconfig: string;
  let compiler: Promise<NgpCompiler> | null = null;
  let checker: TypeChecker | null = null;
  let check: Promise<TypeCheckResult> | null = null;
  /** What `emitDeclarations` resolved to for the bundle being written. */
  let declarations: Map<string, string> | null = null;
  /** What `vite build --watch` keeps for the next declarations. */
  const parsed: ParsedFiles = new Map();
  /** ngp's output for each module of the bundle, as TypeScript, or null where it changed nothing. */
  const compiled = new Map<string, string | null>();
  /** The library's entry points by the name they're imported under, for `paths`. */
  let ownPaths: Record<string, string[]> = {};
  /** The templates and `styleUrl` files of the modules built so far, which ngp's analyzer reads. */
  const resources = new Set<string>();
  /** What their styles read when they were compiled, such as Sass partials. */
  const styleReads = new Set<string>();
  /** What the declarations followed from so far. Many of them never reach `transform`. */
  const declaredFrom = new Set<string>();

  /**
   * The tsconfig's `paths`, restated as absolute paths so a config in another folder can extend
   * them, with each of the library's own entry points mapped to its source. A workspace usually
   * maps a library's name to its built package, which may be missing or left from an older build.
   */
  function libraryPaths(): Record<string, string[]> {
    const {options: ngOptions} = readConfiguration(tsconfig);
    const base = (ngOptions.baseUrl ?? ngOptions['pathsBasePath'] ?? path.dirname(tsconfig)) as string;
    const paths = Object.fromEntries(Object.entries(ngOptions.paths ?? {}).map(([name, targets]) => [name, targets.map((target) => vitePath(path.resolve(base, target)))]));
    return {...paths, ...ownPaths};
  }

  function getCompiler(): Promise<NgpCompiler> {
    compiler ??= (async () => {
      const language = (options.inlineStyleLanguage ?? library.inlineStyleLanguage ?? 'css') as InlineStyleLanguage;
      if (!INLINE_STYLE_LANGUAGES.includes(language)) {
        throw new Error(`[vite-plugin-ngp] inlineStyleLanguage must be 'css', 'scss', 'sass' or 'less', not ${JSON.stringify(language)}` + seeTroubleshooting('invalid-option'));
      }
      // Minified with esbuild, as ng-packagr and the Angular CLI minify a component's styles: the
      // CSS ships inside the component's code, where no later step of a consumer's build sees it.
      const minify = async (css: string) => (await esbuildTransform(css, {loader: 'css', minify: true, target: config.build.cssTarget || undefined})).code;
      const stylesheet: StylesheetPreprocessor = async (code, file) => {
        const result = await preprocessCSS(code, file, config);
        return {css: await minify(result.code), dependencies: [...(result.deps ?? [])]};
      };
      const inline = language === 'css' && options.processInlineCss === false ? null : inlineStylePreprocessor(config, language);
      const preprocessInlineStyle: InlineStylePreprocessor | undefined = inline
        ? async (style) => {
            const result = await inline(style);
            return {css: await minify(result.css), dependencies: result.dependencies};
          }
        : undefined;
      const outDir = path.join(config.cacheDir, 'vite-plugin-ngp');
      return NgpCompiler.create({
        toolchainDir: resolveToolchain(options.toolchain),
        engine: options.engine ?? 'native',
        tsconfig,
        rootDir: options.workspaceRoot === undefined ? undefined : path.resolve(config.root, options.workspaceRoot),
        analyzerTsconfig: await writeLibraryTsconfig({tsconfig, paths: libraryPaths(), entries: library.entryPoints.map((entry) => vitePath(entry.entryFile)), outDir}),
        enableHmr: false,
        oneShot: !config.build.watch,
        preprocessInlineStyle,
        library: {stylesheet},
      });
    })();
    return compiler;
  }

  /** Compiles a module, says what's wrong with it, and has Rolldown watch what it was made from. */
  async function compile(context: Rolldown.PluginContext, file: string, code: string) {
    const result = await (await getCompiler()).transform(file, code);
    if (!result) {
      return null;
    }
    // ngp reads the first two itself and the style preprocessor reads the last, so Vite doesn't
    // know the module depends on them. Watched, `vite build --watch` builds again after an
    // edit to one, and transforms this module again.
    for (const resource of [...(result.templates ?? []), ...(result.stylesheets ?? [])]) {
      resources.add(resource);
      context.addWatchFile(resource);
    }
    for (const dependency of result.styleDependencies ?? []) {
      styleReads.add(dependency);
      context.addWatchFile(dependency);
    }
    const read = readEachOnce();
    for (const d of result.diagnostics) {
      const log = await diagnosticLog(d, file, config.root, read);
      // ts.DiagnosticCategory.Error
      if (d.category === 1) {
        context.error(log);
      } else {
        context.warn(log);
      }
    }
    return result;
  }

  /** One check over every file the tsconfig includes, plus any other the build compiled. */
  async function runTypeCheck(): Promise<TypeCheckResult> {
    const outDir = path.join(config.cacheDir, 'vite-plugin-ngp/type-check');
    checker ??= new TypeChecker({
      tsconfig: await writeLibraryTsconfig({tsconfig, paths: libraryPaths(), entries: null, outDir: path.join(config.cacheDir, 'vite-plugin-ngp')}),
      outDir,
      cwd: config.root,
      checker: options.typeChecker ?? 'tsgo',
    });
    const ngp = await getCompiler();
    const files = new Set([...(await checker.programFiles()), ...compiled.keys()]);
    return checker.check(await ngp.typeCheckBlocks(files));
  }

  return {
    name: 'vite-plugin-ngp:library',
    // Before Vite's own TypeScript transform: ngp returns TypeScript, and Vite strips the types.
    enforce: 'pre',
    apply: 'build',

    config(userConfig) {
      const root = path.resolve(userConfig.root ?? process.cwd());
      library = readLibrary(path.resolve(root, libraryOptions.project ?? '.'));
      ownPaths = Object.fromEntries(library.entryPoints.map((entry) => [entry.moduleId, [vitePath(entry.entryFile)]]));
      const candidates = options.tsconfig ? [options.tsconfig] : TSCONFIGS;
      const found = candidates.map((candidate) => path.resolve(root, candidate)).find((file) => fs.existsSync(file));
      if (!found) {
        throw new Error(`vite-plugin-ngp: no tsconfig found in ${root} (tried ${candidates.join(', ')})` + seeTroubleshooting('no-tsconfig'));
      }
      tsconfig = found;
      return {
        // Vite strips the types with the options of the nearest tsconfig.json, which may not be the
        // library's: a `useDefineForClassFields: false` in tsconfig.lib.json would be checked but
        // not compiled, and a field initializer that reads a constructor parameter would throw.
        tsconfig,
        build: {
          lib: {
            entry: Object.fromEntries(library.entryPoints.map((entry) => [entry.flatModuleFile, entry.entryFile])),
            formats: ['es'],
            fileName: (_format, entryName) => `fesm2022/${entryName}.mjs`,
          },
          // `vite build --outDir`, or `build.outDir` in the config, wins over ng-package.json's `dest`.
          outDir: userConfig.build?.outDir ?? library.dest,
          emptyOutDir: userConfig.build?.emptyOutDir ?? library.deleteDestPath,
          // The consumer's build minifies, and lowers syntax for its own browsers.
          minify: false,
          target: 'es2022',
          cssTarget: userConfig.build?.cssTarget ?? CSS_TARGET,
          sourcemap: true,
          copyPublicDir: false,
          rolldownOptions: {
            external: isExternal,
            // Nothing in a library is unused until an app says what it imports.
            treeshake: false,
            // No `//#region <path>` comment around each module: the paths are this machine's.
            experimental: {attachDebugInfo: 'none'},
            output: {chunkFileNames: 'fesm2022/[name]-[hash].mjs', hoistTransitiveImports: false},
          },
        },
      };
    },

    configResolved(resolved) {
      config = resolved;
    },

    async buildStart() {
      compiled.clear();
      // Both fail before anything is compiled: a dependency the manifest can't ship, and a
      // missing declaration bundler.
      packageFiles(library);
      await loadDeclarationBundlers();
      for (const option of library.ignored) {
        this.warn(`ng-package.json sets ${option}, which a library build with vite-plugin-ngp doesn't read` + seeTroubleshooting('library-unread-option'));
      }
    },

    transform: {
      filter: {id: {include: TS_MODULE, exclude: [/\.d\.[cm]?ts$/, /\/node_modules\//]}},
      async handler(code, id) {
        const file = id.replace(/[?#].*$/, '');
        const result = await compile(this, file, code);
        compiled.set(file, result?.code ?? null);
        return result && {code: result.code, map: result.map === '' ? {mappings: ''} : result.map};
      },
    },

    // `vite build --watch` transforms a component again after an edit to its template or to a
    // stylesheet, but with the same code as before, and ngp hands back the output it has for it.
    // So ngp hears of the edit here, as it does from the dev server's hotUpdate. Rolldown waits
    // for this hook before it builds again.
    async watchChange(id, {event}) {
      const file = vitePath(id);
      if (!compiler || !(resources.has(file) || styleReads.has(file) || declaredFrom.has(file))) {
        return;
      }
      const ngp = await getCompiler();
      // A Sass partial, say. The analyzer never reads one, so there's no content to send it.
      if (styleReads.has(file)) {
        await ngp.stylesheetReadChanged(file);
      }
      // The type check starts before a component that's only imported for its types is compiled again.
      if (resources.has(file) || declaredFrom.has(file)) {
        // Whether the file can be read decides, not the event: see hotUpdate in index.ts.
        const content = event === 'delete' ? null : await fs.promises.readFile(file, 'utf8').catch(() => null);
        await (content === null ? ngp.remove(file) : ngp.update(file, content, 'watcher'));
      }
    },

    async buildEnd(error) {
      if (error) {
        return;
      }
      // This compiles the components the bundle imports only for their types, styles included, so
      // it can't wait for generateBundle. Vite closes its Sass compiler in its own buildEnd, which
      // Rolldown runs after this one. A style compiled later starts another that nothing closes,
      // and with sass-embedded, which is a process, `vite build` would never exit.
      const outDir = vitePath(path.resolve(config.root, config.build.outDir));
      declarations = await emitDeclarations({
        tsconfig,
        entries: library.entryPoints.map((entry) => vitePath(entry.entryFile)),
        basePath: vitePath(library.basePath),
        paths: ownPaths,
        compiled,
        compile: async (file, code) => (await compile(this, file, code))?.code ?? null,
        // Rolldown watches what it loads, and it loads nothing for a type. An inferred type can
        // follow from any of them.
        follows: (file) => {
          if (!file.startsWith(`${outDir}/`)) {
            this.addWatchFile(file);
            declaredFrom.add(file);
          }
        },
        // Type errors fail the build. The check starts once every module is compiled, and runs
        // beside the declarations.
        onCompiled: () => {
          if (options.typeCheck ?? true) {
            check = runTypeCheck();
            check.catch(() => {});
          }
        },
        parsed: config.build.watch ? parsed : undefined,
      });
    },

    async generateBundle() {
      for (const entry of library.entryPoints) {
        const bundle = await bundleDeclarations({
          entry: declarationPath(vitePath(entry.entryFile)),
          name: entry.flatModuleFile,
          declarations: declarations!,
          warn: (message) => this.warn(message),
        });
        for (const [name, source] of bundle) {
          this.emitFile({type: 'asset', fileName: path.posix.join(path.posix.dirname(bundleFiles(entry).types), name), source});
        }
      }
      declarations = null;
      const {files, warnings} = packageFiles(library);
      for (const warning of warnings) {
        this.warn(warning);
      }
      for (const [fileName, source] of files) {
        this.emitFile({type: 'asset', fileName, source});
      }
      for (const [fileName, file] of assetFiles(library)) {
        this.emitFile({type: 'asset', fileName, source: await fs.promises.readFile(file)});
      }
      if (check) {
        const report = buildReport(await check, config.root);
        check = null;
        if (report.error) {
          this.error(report.error);
        }
        config.logger.info(report.info);
      }
    },

    async closeBundle() {
      const created = compiler;
      // `vite build --watch` builds again with the same compiler, and the same checker.
      if (config.build.watch) {
        return;
      }
      checker?.close();
      if (created) {
        compiler = null;
        (await created.catch(() => null))?.close();
      }
    },

    closeWatcher() {
      checker?.close();
    },
  };
}
