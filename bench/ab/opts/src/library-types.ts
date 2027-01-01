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
  /** The library's own entry points by the name they're imported under, as `paths` entries. */
  paths: Record<string, string[]>;
  /**
   * What ngp made of each file the bundle loaded, as TypeScript, or null where it changed nothing.
   * Files the program reaches that aren't in it yet are added.
   */
  compiled: Map<string, string | null>;
  /**
   * Compiles a file the bundle never loaded, which is one that's only imported for its types.
   * Resolves like an entry of `compiled`.
   */
  compile(file: string, code: string): Promise<string | null>;
}

/** Compiler options that would send the declarations somewhere, or make TypeScript refuse to emit. */
const UNSET_OPTIONS = ['outDir', 'outFile', 'declarationDir', 'rootDir', 'tsBuildInfoFile', 'composite', 'incremental', 'noEmitOnError'];

/**
 * Emits the declarations of every file the entry points reach, and resolves to them by path, each
 * next to its source: `src/card.ts` gives `src/card.d.ts`. Nothing is written to disk and nothing
 * is type-checked: the type-check is its own step, over the type-check blocks.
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
  const readFile = host.readFile.bind(host);
  // TypeScript names files with forward slashes on every platform, as Vite does.
  host.readFile = (file) => options.compiled.get(file) ?? readFile(file);
  host.writeFile = () => {};
  // Ambient declarations the tsconfig lists, such as a `typings.d.ts`, stay in the program.
  const rootNames = [...options.entries, ...parsed.fileNames.filter((file) => /\.d\.[cm]?ts$/.test(file))];

  let program = ts.createProgram(rootNames, compilerOptions, host);
  // A file imported only for its types never went through the bundler, so ngp never compiled it.
  // An Angular class in one still needs its typed fields.
  const missed = program
    .getSourceFiles()
    .filter((file) => !file.isDeclarationFile && !options.compiled.has(file.fileName) && !/[\\/]node_modules[\\/]/.test(file.fileName));
  for (const file of missed) {
    options.compiled.set(file.fileName, await options.compile(file.fileName, file.text));
  }
  if (missed.some((file) => options.compiled.get(file.fileName) != null)) {
    program = ts.createProgram(rootNames, compilerOptions, host, program);
  }

  const declarations = new Map<string, string>();
  const result = program.emit(undefined, (file, text) => declarations.set(file, text), undefined, true);
  const errors = result.diagnostics.filter((diagnostic) => diagnostic.category === ts.DiagnosticCategory.Error);
  if (errors.length > 0) {
    throw new Error(
      `[vite-plugin-ngp] library: TypeScript can't write the declarations.\n\n${ts.formatDiagnostics(errors, formatHost)}` + seeTroubleshooting('library-declarations'),
    );
  }
  return declarations;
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
  /** `./card`, `./card.js` and `./lib` each name a declaration file TypeScript wrote. */
  const resolve = (id: string, importer: string | undefined): string | undefined => {
    if (!importer) {
      return declarations.has(id) ? id : undefined;
    }
    if (!id.startsWith('.')) {
      return undefined;
    }
    const resolved = path.resolve(path.dirname(importer), id).split(path.sep).join('/');
    const base = resolved.replace(/\.[cm]?[jt]s$/, '');
    const extension = /\.([cm])[jt]s$/.exec(resolved)?.[1] ?? '';
    return [resolved, `${base}.d.${extension}ts`, `${resolved}.d.ts`, `${resolved}/index.d.ts`].find((candidate) => declarations.has(candidate));
  };
  const loader: Rolldown.Plugin = {
    name: 'vite-plugin-ngp:library-declarations',
    resolveId: (id, importer) => resolve(id, importer),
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
