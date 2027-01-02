// A library's type declarations: one flattened `.d.ts` for each entry point.
//
// ngp returns TypeScript, and in partial mode every Angular class in it carries its public shape
// as a typed static field: `static ɵcmp: i0.ɵɵComponentDeclaration<Card, 'lib-card', ...>`. A
// consumer's compiler reads a component's selector, inputs and outputs from that type, so the
// declarations have to come from ngp's output, not from the source. TypeScript emits them, from a
// program that reads each compiled file in place of its source, and Rolldown flattens each entry
// point's tree into one file, with the plugin ng-packagr uses for the same job.

import {createRequire} from 'node:module';
import * as path from 'node:path';
import {pathToFileURL} from 'node:url';
import type * as TS from 'typescript';
import type {Rolldown} from 'vite';
import {seeTroubleshooting} from './troubleshooting.js';
import {typescript} from './typescript.js';

export interface DeclarationOptions {
  tsconfig: string;
  /** Each entry point's entry file. */
  entries: string[];
  /** The library's folder. */
  basePath: string;
  /** The library's own entry points by the name they're imported under, as `paths` entries. */
  paths: Record<string, string[]>;
  /**
   * What ngp made of each file the bundle loaded, as TypeScript, or null where it changed nothing.
   * Files the declarations reach that aren't in it yet are added.
   */
  compiled: Map<string, string | null>;
  /**
   * Compiles a file the bundle never loaded, which is one that's only imported for its types.
   * Resolves like an entry of `compiled`.
   */
  compile(file: string, code: string): Promise<string | null>;
  /** Hears of every file outside `node_modules` that the declarations can follow from. */
  follows(file: string): void;
  /** Called once every file that the entry points lead to is compiled. */
  onCompiled(): void;
  /** The files parsed for the last declarations, which the next ones start from. */
  parsed?: ParsedFiles;
}

/** Parsed files by name, with the text each was parsed from. */
export type ParsedFiles = Map<string, TS.SourceFile>;

/** Compiler options that would send the declarations somewhere, or make TypeScript refuse to emit. */
const UNSET_OPTIONS = ['outDir', 'outFile', 'declarationDir', 'rootDir', 'tsBuildInfoFile', 'composite', 'incremental', 'noEmitOnError'];

/**
 * Emits the declarations that go in the package, and resolves to them by path, each next to its
 * source: `src/card.ts` gives `src/card.d.ts`. They're the entry points' own and every one those
 * reach by a relative import, which is what `bundleDeclarations` flattens. The program has more
 * files where a workspace maps another library's name to its source: an import by name stays one,
 * so nothing of those is compiled or written. Nothing is written to disk and nothing is
 * type-checked: the type-check is its own step, over the type-check blocks.
 */
export async function emitDeclarations(options: DeclarationOptions): Promise<Map<string, string>> {
  const ts = typescript();
  const formatHost: TS.FormatDiagnosticsHost = {
    getCanonicalFileName: (file) => file,
    getCurrentDirectory: ts.sys.getCurrentDirectory,
    getNewLine: () => '\n',
  };
  const parsed = ts.getParsedCommandLineOfConfigFile(options.tsconfig, {}, {
    ...ts.sys,
    onUnRecoverableConfigFileDiagnostic: (diagnostic) => {
      throw new Error(ts.formatDiagnostics([diagnostic], formatHost));
    },
  });
  if (!parsed) {
    throw new Error(`[vite-plugin-ngp] library: could not read ${options.tsconfig}`);
  }
  const compilerOptions: TS.CompilerOptions = {
    ...parsed.options,
    declaration: true,
    emitDeclarationOnly: true,
    noEmit: false,
    declarationMap: false,
    sourceMap: false,
    inlineSourceMap: false,
    // Declarations only need the types an export's own signature names.
    noCheck: true,
    skipLibCheck: true,
    paths: {...parsed.options.paths, ...options.paths},
  };
  for (const option of UNSET_OPTIONS) {
    delete compilerOptions[option];
  }
  const host = ts.createCompilerHost(compilerOptions);
  const parsedFiles = options.parsed ?? new Map();
  const getSourceFile = host.getSourceFile.bind(host);
  const readFile = host.readFile.bind(host);
  // TypeScript names files with forward slashes on every platform, as Vite does.
  host.readFile = (file) => options.compiled.get(file) ?? readFile(file);
  // A program parses a file again unless it's handed the one from before.
  host.getSourceFile = (file, ...rest) => {
    const before = parsedFiles.get(file);
    if (before && before.text === host.readFile(file)) {
      return before;
    }
    const now = getSourceFile(file, ...rest);
    if (now) {
      parsedFiles.set(file, now);
    }
    return now;
  };
  host.writeFile = () => {};
  // Ambient declarations the tsconfig lists, such as a `typings.d.ts`, stay in the program.
  const rootNames = [...options.entries, ...parsed.fileNames.filter((file) => /\.d\.[cm]?ts$/.test(file))];

  // It has a JSON file that's imported too.
  const isSource = (file: TS.SourceFile) => !file.isDeclarationFile && /\.[cm]?ts$/.test(file.fileName);
  const createProgram = (before?: TS.Program) => {
    const program = ts.createProgram(rootNames, compilerOptions, host, before);
    const files = program.getSourceFiles();
    for (const {fileName} of files) {
      if (!fileName.includes('/node_modules/')) {
        options.follows(fileName);
      }
    }
    return {program, sources: new Map(files.flatMap((file) => (isSource(file) ? [[declarationPath(file.fileName), file] as const] : [])))};
  };
  let {program, sources} = createProgram();
  /** A file imported only for its types never went through the bundler, so ngp never compiled it. */
  const compile = async (source: TS.SourceFile) => {
    if (options.compiled.has(source.fileName)) {
      return false;
    }
    const code = await options.compile(source.fileName, source.text);
    options.compiled.set(source.fileName, code);
    return code !== null;
  };

  const resolutions = ts.createModuleResolutionCache(ts.sys.getCurrentDirectory(), host.getCanonicalFileName, compilerOptions);
  /** A file of the library's that `importer` has by a name, of its tsconfig's `paths` say. Another library's stays out. */
  const resolveOwn = (id: string, importer: TS.SourceFile) => {
    const file = id.startsWith('.') ? undefined : ts.resolveModuleName(id, importer.fileName, compilerOptions, host, resolutions).resolvedModule?.resolvedFileName;
    return file?.startsWith(`${options.basePath}/`) && sources.has(declarationPath(file)) ? declarationPath(file) : undefined;
  };
  // The declarations may have nothing of such a file, and what's wrong in its template still counts.
  const own = new Set(options.entries.map(declarationPath));
  let isStale = false;
  for (const declaration of own) {
    const source = sources.get(declaration);
    if (source) {
      isStale = (await compile(source)) || isStale;
      for (const id of importedIn(source)) {
        const imported = resolveDeclaration(id, declaration, sources) ?? resolveOwn(id, source);
        if (imported) {
          own.add(imported);
        }
      }
    }
  }
  options.onCompiled();

  for (;;) {
    if (isStale) {
      ({program, sources} = createProgram(program));
      isStale = false;
    }
    const reached = new Set(options.entries.map(declarationPath));
    const declarations = new Map<string, string>();
    const errors: TS.Diagnostic[] = [];
    for (const declaration of reached) {
      const source = sources.get(declaration);
      if (!source) {
        continue;
      }
      // One that the library imports by a name of its `paths`. An Angular class in it needs its
      // typed fields.
      isStale = (await compile(source)) || isStale;
      const result = program.emit(source, (file, text) => declarations.set(file, text), undefined, true);
      errors.push(...result.diagnostics.filter((diagnostic) => diagnostic.category === ts.DiagnosticCategory.Error));
      for (const id of importedIn(ts.createSourceFile(declaration, declarations.get(declaration) ?? '', ts.ScriptTarget.Latest))) {
        const imported = resolveDeclaration(id, declaration, sources);
        if (imported) {
          reached.add(imported);
        }
      }
    }
    if (isStale) {
      continue;
    }
    if (errors.length > 0) {
      throw new Error(
        `[vite-plugin-ngp] library: TypeScript can't write the declarations.\n\n${ts.formatDiagnostics(errors, formatHost)}` + seeTroubleshooting('library-declarations'),
      );
    }
    return declarations;
  }
}

/** What a file imports, `import('./card').Card` in a type too, as written in it. */
function importedIn(file: TS.SourceFile): string[] {
  const ts = typescript();
  const ids: string[] = [];
  const visit = (node: TS.Node): void => {
    const from =
      ts.isImportDeclaration(node) || ts.isExportDeclaration(node) ? node.moduleSpecifier
      : ts.isExternalModuleReference(node) ? node.expression
      : ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) ? node.argument.literal
      : undefined;
    if (from && ts.isStringLiteral(from)) {
      ids.push(from.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return ids;
}

/** `./card`, `./card.js` and `./lib`, imported in a file, each name another one, by the path of its declarations. */
function resolveDeclaration(id: string, importer: string, declarations: ReadonlyMap<string, unknown>): string | undefined {
  if (!id.startsWith('.')) {
    return undefined;
  }
  const resolved = path.resolve(path.dirname(importer), id).split(path.sep).join('/');
  const base = resolved.replace(/\.[cm]?[jt]s$/, '');
  const extension = /\.([cm])[jt]s$/.exec(resolved)?.[1] ?? '';
  return [resolved, `${base}.d.${extension}ts`, `${resolved}.d.ts`, `${resolved}/index.d.ts`].find((candidate) => declarations.has(candidate));
}

/** The declaration file TypeScript emits for a source file. */
export function declarationPath(file: string): string {
  return file.replace(/\.([cm]?)ts$/, '.d.$1ts');
}

interface Bundlers {
  rolldown: (options: Rolldown.InputOptions) => Promise<Rolldown.RolldownBuild>;
  createFakeJsPlugin: (options: {sourcemap: boolean; cjsDefault: boolean; sideEffects: boolean}) => Rolldown.Plugin;
}

let bundlers: Promise<Bundlers> | undefined;

/**
 * Rolldown, from Vite's own dependencies so it's the copy the build runs on, and
 * rolldown-plugin-dts, which the library's project installs: an app never needs it.
 */
export function loadDeclarationBundlers(): Promise<Bundlers> {
  bundlers ??= (async () => {
    const require = createRequire(import.meta.url);
    const fromVite = createRequire(require.resolve('vite/package.json'));
    const {rolldown} = (await import(pathToFileURL(fromVite.resolve('rolldown')).href)) as {rolldown: Bundlers['rolldown']};
    let dts: {createFakeJsPlugin?: Bundlers['createFakeJsPlugin']};
    try {
      dts = (await import('rolldown-plugin-dts')) as typeof dts;
    } catch (error) {
      throw new Error(
        `[vite-plugin-ngp] library: a library build needs rolldown-plugin-dts to write the type declarations, and it isn't installed. ` +
          `Add it to the library's devDependencies, in a version the plugin's peerDependencies accept` + seeTroubleshooting('library-rolldown-plugin-dts'),
        {cause: error},
      );
    }
    if (typeof dts.createFakeJsPlugin !== 'function') {
      throw new Error(
        `[vite-plugin-ngp] library: the installed rolldown-plugin-dts has no createFakeJsPlugin. Install a version the plugin's peerDependencies accept` +
          seeTroubleshooting('library-rolldown-plugin-dts'),
      );
    }
    return {rolldown, createFakeJsPlugin: dts.createFakeJsPlugin};
  })();
  return bundlers;
}

/**
 * Flattens the declarations `entry` reaches into one file, and resolves to it and any chunk it
 * shares, by file name. Everything that isn't a relative import stays an import: another package,
 * and the library's other entry points, which are imported by name.
 */
export async function bundleDeclarations(options: {
  /** The entry point's declaration file, a key of `declarations`. */
  entry: string;
  /** The bundle's name: `<name>.d.ts`. */
  name: string;
  declarations: Map<string, string>;
  warn: (message: string) => void;
}): Promise<Map<string, string>> {
  const {rolldown, createFakeJsPlugin} = await loadDeclarationBundlers();
  const {declarations} = options;
  const loader: Rolldown.Plugin = {
    name: 'vite-plugin-ngp:library-declarations',
    resolveId: (id, importer) => (importer ? resolveDeclaration(id, importer, declarations) : declarations.has(id) ? id : undefined),
    load: (id) => declarations.get(id),
  };
  const bundle = await rolldown({
    input: options.entry,
    external: (id) => !id.startsWith('.') && !path.isAbsolute(id),
    plugins: [loader, createFakeJsPlugin({sourcemap: false, cjsDefault: false, sideEffects: false})],
    tsconfig: false,
    checks: {circularDependency: false, pluginTimings: false},
    onwarn: (warning) => {
      if (!['CIRCULAR_DEPENDENCY', 'UNUSED_EXTERNAL_IMPORT', 'THIS_IS_UNDEFINED', 'EMPTY_BUNDLE'].includes(warning.code ?? '')) {
        options.warn(warning.message);
      }
    },
    experimental: {attachDebugInfo: 'none'},
    resolve: {symlinks: false},
    treeshake: true,
  });
  try {
    const {output} = await bundle.generate({
      format: 'es',
      entryFileNames: `${options.name}.d.ts`,
      chunkFileNames: `${options.name}-[name]-[hash].d.ts`,
      hoistTransitiveImports: false,
      comments: {legal: true, annotation: false, jsdoc: true},
    });
    return new Map(output.flatMap((file) => (file.type === 'chunk' ? [[file.fileName, file.code] as const] : [])));
  } finally {
    await bundle.close();
  }
}
