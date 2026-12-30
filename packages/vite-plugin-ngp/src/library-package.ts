// What a library build reads and writes besides code: `ng-package.json`, the entry points it
// names, and the package's manifest and assets. The names, the layout and the rules for
// `package.json` are ng-packagr's (22.4.0-next.0), so a package built here installs and resolves
// like one built there. See library.ts for the build.

import * as fs from 'node:fs';
import * as path from 'node:path';
import {seeTroubleshooting} from './troubleshooting.js';
import {typescript} from './typescript.js';

/** One asset entry of `ng-package.json`, in its long form. */
export interface LibraryAsset {
  glob: string;
  /** The folder the glob runs in, from the library's folder. */
  input: string;
  /** The folder its matches go to, from the package's folder. */
  output: string;
  ignore?: string[];
}

/** One importable path of the package: the package itself, or a subpath such as `my-lib/testing`. */
export interface LibraryEntryPoint {
  /** What a consumer imports: `@acme/widgets`, `@acme/widgets/testing`. */
  moduleId: string;
  /** The folder its `ng-package.json` is in. */
  basePath: string;
  /** Its `lib.entryFile`, as an absolute path. */
  entryFile: string;
  /** The name of its bundles: `fesm2022/<flatModuleFile>.mjs`, `types/<flatModuleFile>.d.ts`. */
  flatModuleFile: string;
  /** Its folder from the primary entry point's, with forward slashes. Empty for the primary. */
  directory: string;
}

export interface Library {
  /** The primary entry point's folder: where `ng-package.json` and `package.json` are. */
  basePath: string;
  /** `dest`, as an absolute path. */
  dest: string;
  deleteDestPath: boolean;
  keepLifecycleScripts: boolean;
  allowedNonPeerDependencies: string[];
  assets: (string | LibraryAsset)[];
  /** `inlineStyleLanguage` from `ng-package.json`, if it names one. */
  inlineStyleLanguage?: string;
  packageJson: Record<string, unknown>;
  /** The primary entry point first, then the secondary ones by folder. */
  entryPoints: LibraryEntryPoint[];
  /** Options in `ng-package.json` that the plugin doesn't read, as `lib.sass`. */
  ignored: string[];
}

/** The options ng-packagr reads that a library build here doesn't. */
const UNREAD_OPTIONS = ['lib.cssUrl', 'lib.styleIncludePaths', 'lib.sass'];

/**
 * Reads the library at `project`: a folder, or its `ng-package.json`. The folder needs a
 * `package.json`; `ng-package.json` may be missing, and then ng-packagr's defaults apply. Every
 * `ng-package.json` in a folder below it is a secondary entry point, as for ng-packagr.
 */
export function readLibrary(project: string): Library {
  const stat = fs.statSync(project, {throwIfNoEntry: false});
  if (!stat) {
    throw new Error(`[vite-plugin-ngp] library: ${project} doesn't exist` + seeTroubleshooting('library-project'));
  }
  const basePath = stat.isDirectory() ? project : path.dirname(project);
  const configFile = stat.isDirectory() ? path.join(project, 'ng-package.json') : project;
  if (!/\.json$/.test(configFile)) {
    throw new Error(`[vite-plugin-ngp] library: ${configFile} isn't a JSON file. An ng-package.js config isn't supported` + seeTroubleshooting('library-project'));
  }
  const ngPackage = readJson(configFile) ?? {};
  const packageJson = readJson(path.join(basePath, 'package.json'));
  if (!packageJson || typeof packageJson['name'] !== 'string') {
    throw new Error(`[vite-plugin-ngp] library: ${path.join(basePath, 'package.json')} has to exist and name the package` + seeTroubleshooting('library-project'));
  }
  const dest = path.resolve(basePath, stringOption(ngPackage, 'dest') ?? 'dist');
  const primary = entryPoint(packageJson['name'], basePath, ngPackage, '');
  const secondary = secondaryFolders(basePath, dest).map((folder) => {
    const directory = path.relative(basePath, folder).split(path.sep).join('/');
    return entryPoint(`${primary.moduleId}/${directory}`, folder, readJson(path.join(folder, 'ng-package.json')) ?? {}, directory);
  });
  const assets = ngPackage['assets'];
  const allowed = ngPackage['allowedNonPeerDependencies'];
  return {
    basePath,
    dest,
    deleteDestPath: ngPackage['deleteDestPath'] !== false,
    keepLifecycleScripts: ngPackage['keepLifecycleScripts'] === true,
    allowedNonPeerDependencies: Array.isArray(allowed) ? allowed.filter((value) => typeof value === 'string') : [],
    assets: Array.isArray(assets) ? (assets as (string | LibraryAsset)[]) : [],
    inlineStyleLanguage: stringOption(ngPackage, 'inlineStyleLanguage'),
    packageJson,
    entryPoints: [primary, ...secondary],
    ignored: UNREAD_OPTIONS.filter((option) => optionAt(ngPackage, option) !== undefined),
  };
}

function entryPoint(moduleId: string, basePath: string, ngPackage: Record<string, unknown>, directory: string): LibraryEntryPoint {
  const entryFile = path.resolve(basePath, stringOption(ngPackage, 'lib.entryFile') ?? 'src/public_api.ts');
  if (!fs.existsSync(entryFile)) {
    throw new Error(`[vite-plugin-ngp] library: the entry file of ${moduleId}, ${entryFile}, doesn't exist. Set lib.entryFile in its ng-package.json` + seeTroubleshooting('library-project'));
  }
  return {
    moduleId,
    basePath,
    entryFile,
    // `@acme/widgets/testing` -> `acme-widgets-testing`.
    flatModuleFile: stringOption(ngPackage, 'lib.flatModuleFile') ?? moduleId.replace(/^@/, '').split('/').join('-'),
    directory,
  };
}

/** Every folder below `basePath` with an `ng-package.json`, outside node_modules, .git and `dest`. */
function secondaryFolders(basePath: string, dest: string): string[] {
  const found: string[] = [];
  const walk = (folder: string) => {
    for (const entry of fs.readdirSync(folder, {withFileTypes: true})) {
      const child = path.join(folder, entry.name);
      if (!entry.isDirectory() || entry.name === 'node_modules' || entry.name === '.git' || child === dest) {
        continue;
      }
      if (fs.existsSync(path.join(child, 'ng-package.json'))) {
        found.push(child);
      }
      walk(child);
    }
  };
  walk(basePath);
  return found.sort();
}

/** A JSON file as an object, comments and trailing commas allowed, or null if it doesn't exist. */
function readJson(file: string): Record<string, unknown> | null {
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
  const ts = typescript();
  const {config, error} = ts.parseConfigFileTextToJson(file, text);
  if (error || !config || typeof config !== 'object' || Array.isArray(config)) {
    const reason = error ? ts.flattenDiagnosticMessageText(error.messageText, '\n') : 'it has to hold an object';
    throw new Error(`[vite-plugin-ngp] library: can't read ${file}: ${reason}` + seeTroubleshooting('library-project'));
  }
  return config as Record<string, unknown>;
}

function optionAt(config: Record<string, unknown>, key: string): unknown {
  let value: unknown = config;
  for (const part of key.split('.')) {
    value = value && typeof value === 'object' ? (value as Record<string, unknown>)[part] : undefined;
  }
  return value;
}

function stringOption(config: Record<string, unknown>, key: string): string | undefined {
  const value = optionAt(config, key);
  return typeof value === 'string' && value !== '' ? value : undefined;
}

/** Where an entry point's two bundles go, from the package's folder. */
export function bundleFiles(entry: LibraryEntryPoint): {fesm: string; types: string} {
  return {fesm: `fesm2022/${entry.flatModuleFile}.mjs`, types: `types/${entry.flatModuleFile}.d.ts`};
}

/** The fields ng-packagr drops from a published manifest: tool configuration, and what only a checkout needs. */
const DROPPED_FIELDS = ['stylelint', 'prettier', 'browserslist', 'devDependencies', 'jest', 'workspaces', 'husky', 'ngPackage'];

export interface PackageFiles {
  /** Files to write, by path from the package's folder. */
  files: Map<string, string>;
  warnings: string[];
}

/**
 * The package's `package.json`, the `package.json` of each secondary entry point, and the
 * `.npmignore` that keeps those out of the published package. Follows ng-packagr's
 * `writePackageJson` and `generatePackageExports`, with one difference: it adds no `tslib`
 * dependency, because the bundles here don't import it.
 */
export function packageFiles(library: Library): PackageFiles {
  const [primary, ...secondary] = library.entryPoints as [LibraryEntryPoint, ...LibraryEntryPoint[]];
  const warnings: string[] = [];
  const manifest: Record<string, unknown> = {
    ...library.packageJson,
    module: bundleFiles(primary).fesm,
    typings: bundleFiles(primary).types,
    exports: packageExports(library, warnings),
    // Bundlers drop what's unused from a package that says importing it does nothing else.
    sideEffects: library.packageJson['sideEffects'] ?? false,
  };
  manifest['type'] ??= 'module';
  const dependencies = manifest['dependencies'];
  if (dependencies && typeof dependencies === 'object') {
    const allowed = library.allowedNonPeerDependencies.map((pattern) => new RegExp(pattern));
    for (const name of Object.keys(dependencies)) {
      if (!allowed.some((pattern) => pattern.test(name))) {
        throw new Error(
          `[vite-plugin-ngp] library: ${name} is in "dependencies". A dependency installs a second copy next to the app's own, so move it to ` +
            `"peerDependencies", or name it in "allowedNonPeerDependencies" in ng-package.json` + seeTroubleshooting('library-dependencies'),
        );
      }
    }
  }
  if (manifest['scripts'] && !library.keepLifecycleScripts) {
    // npm runs a package's install scripts on the machine that installs it.
    delete manifest['scripts'];
  }
  for (const field of DROPPED_FIELDS) {
    delete manifest[field];
  }
  manifest['name'] = primary.moduleId;

  const files = new Map<string, string>([['package.json', JSON.stringify(manifest, undefined, 2)]]);
  for (const entry of secondary) {
    const up = entry.directory.split('/').map(() => '..').join('/');
    const {fesm, types} = bundleFiles(entry);
    // Not for Node, which reads the root manifest's `exports`: for a bundler resolving the
    // subpath from a folder on disk, as esbuild does for a package linked into a workspace.
    files.set(`${entry.directory}/package.json`, JSON.stringify({module: `${up}/${fesm}`, typings: `${up}/${types}`}, undefined, 2));
  }
  if (secondary.length > 0) {
    files.set('.npmignore', `# Nested package.json's are only needed for development.\n${secondary.map((entry) => `${entry.directory}/package.json`).join('\n')}`);
  }
  return {files, warnings};
}

/**
 * The manifest's `exports`: the library's own, with `./package.json` and one subpath for each entry
 * point added. A `types` or `default` condition the library set for one of those is replaced.
 */
function packageExports(library: Library, warnings: string[]): Record<string, unknown> {
  const own = library.packageJson['exports'];
  const exports: Record<string, unknown> = own && typeof own === 'object' ? (JSON.parse(JSON.stringify(own)) as Record<string, unknown>) : {};
  const insert = (subpath: string, mapping: Record<string, string>) => {
    if (typeof exports[subpath] === 'string') {
      warnings.push(`package.json exports "${subpath}" as a string, and the build replaces it. Unset it`);
      exports[subpath] = {};
    }
    const conditions = (exports[subpath] ??= {}) as Record<string, unknown>;
    for (const [condition, target] of Object.entries(mapping)) {
      if (conditions[condition] !== undefined) {
        warnings.push(`package.json sets the "${condition}" condition of the "${subpath}" export, and the build replaces it. Unset it`);
        // Deleted first, so the generated conditions keep their order, after the library's own.
        delete conditions[condition];
      }
      conditions[condition] = target;
    }
  };
  insert('./package.json', {default: './package.json'});
  for (const entry of [...library.entryPoints].sort((a, b) => a.entryFile.localeCompare(b.entryFile))) {
    const {fesm, types} = bundleFiles(entry);
    insert(entry.directory ? `./${entry.directory}` : '.', {types: `./${types}`, default: `./${fesm}`});
  }
  return exports;
}

/** Never copied, whatever a glob matches. */
const NEVER_COPIED = /(?:^|\/)(?:\.gitkeep|\.DS_Store|Thumbs\.db)$/;

/**
 * The files `assets` selects, plus `LICENSE` and each entry point's `README.md`, as
 * `[path from the package's folder, file to copy]`. A string names a file, a folder, or a glob from
 * the library's folder; the long form runs `glob` in `input` and writes to `output`.
 */
export function assetFiles(library: Library): [string, string][] {
  const defaults: LibraryAsset[] = [
    {glob: 'LICENSE', input: '/', output: '/'},
    ...library.entryPoints.map((entry) => ({glob: 'README.md', input: entry.directory || '/', output: entry.directory || '/'})),
  ];
  const copied = new Map<string, string>();
  for (const configured of [...library.assets, ...defaults]) {
    const asset = typeof configured === 'object' ? {...configured} : assetOf(library.basePath, configured);
    const input = path.join(library.basePath, asset.input);
    const output = path.join(library.dest, asset.output);
    if (path.relative(library.basePath, input).startsWith('..')) {
      throw new Error(`[vite-plugin-ngp] library: the asset ${JSON.stringify(configured)} reads from outside the library's folder` + seeTroubleshooting('library-project'));
    }
    if (path.relative(library.dest, output).startsWith('..')) {
      throw new Error(`[vite-plugin-ngp] library: the asset ${JSON.stringify(configured)} writes outside the package's folder` + seeTroubleshooting('library-project'));
    }
    if (!fs.existsSync(input)) {
      continue;
    }
    for (const name of filesBelow(input, library.dest)) {
      if (!matchesGlob(name, asset.glob) || (asset.ignore ?? []).some((pattern) => matchesGlob(name, pattern)) || NEVER_COPIED.test(name)) {
        continue;
      }
      copied.set(path.relative(library.dest, path.join(output, name)).split(path.sep).join('/'), path.join(input, name));
    }
  }
  return [...copied];
}

/**
 * Every file below `folder`, by its path from it with forward slashes. Skips node_modules, and
 * `dest`: the package's own folder may sit inside the library's, as `dist` does by default.
 */
function filesBelow(folder: string, dest: string): string[] {
  const files: string[] = [];
  const walk = (current: string, prefix: string) => {
    for (const entry of fs.readdirSync(current, {withFileTypes: true})) {
      const child = path.join(current, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== 'node_modules' && child !== dest) {
          walk(child, `${prefix}${entry.name}/`);
        }
      } else if (entry.isFile()) {
        files.push(prefix + entry.name);
      }
    }
  };
  walk(folder, '');
  return files;
}

/**
 * Whether a glob matches a path, with `*` matching a leading dot as well, as ng-packagr's globs do.
 * Node's own matching never lets a wildcard start a name with a dot, so the path is also tried with
 * each such dot swapped for a character no pattern spells out.
 */
function matchesGlob(name: string, glob: string): boolean {
  return path.posix.matchesGlob(name, glob) || path.posix.matchesGlob(name.replace(/(^|\/)\./g, '$1\u00b7'), glob);
}

function assetOf(basePath: string, asset: string): LibraryAsset {
  const stat = fs.statSync(path.join(basePath, asset), {throwIfNoEntry: false});
  if (stat?.isDirectory()) {
    return {glob: '**/*', input: asset, output: asset};
  }
  if (stat?.isFile()) {
    // A file's name is its own glob.
    return {glob: path.basename(asset), input: path.dirname(asset), output: path.dirname(asset)};
  }
  return {glob: asset, input: '/', output: '/'};
}
