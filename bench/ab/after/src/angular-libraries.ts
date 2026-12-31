import * as fs from 'node:fs';
import * as path from 'node:path';

interface PackageJson {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  module?: string;
  exports?: Record<string, {default?: unknown} | undefined>;
}

/**
 * The Angular libraries an app depends on, directly or through another Angular library: every
 * package that lists `@angular/core` as a dependency or peer dependency.
 *
 * They ship partially compiled, like Angular's own packages. On the server, and under Vitest,
 * `node_modules` is left to Node, which would load them unlinked, so the plugin bundles these
 * instead. `peerDependencies` count, because a project in a monorepo may list nothing else.
 * `devDependencies` count only when asked for: tests use them, the app doesn't.
 */
export function findAngularLibraries(root: string, options: {devDependencies?: boolean} = {}): string[] {
  const manifest = appPackageJson(root);
  const app = manifest ? readPackageJson(manifest) : null;
  const direct = {...app?.dependencies, ...app?.peerDependencies, ...(options.devDependencies ? app?.devDependencies : {})};
  const queue: {name: string; from: string}[] = Object.keys(direct).map((name) => ({name, from: root}));
  const seen = new Set<string>();
  const libraries: string[] = [];
  while (queue.length > 0) {
    const {name, from} = queue.shift()!;
    if (seen.has(name)) {
      continue;
    }
    seen.add(name);
    const dir = findPackageDir(name, from);
    const pkg = dir && readPackageJson(path.join(dir, 'package.json'));
    if (!pkg || !dependsOnAngular(pkg)) {
      continue;
    }
    libraries.push(name);
    for (const dependency of Object.keys({...pkg.dependencies})) {
      queue.push({name: dependency, from: dir});
    }
  }
  return libraries.sort();
}

/**
 * A package's dependencies, transitively, with the package itself, as Node would find them from
 * `from`. Each package's own dependencies are looked up from its real path, which is where pnpm
 * puts them. `@angular/ssr` imports beasties, and with a strict package manager neither beasties
 * nor its dependencies are reachable from the app's server bundle, so the plugin bundles them all.
 */
export function dependencyClosure(name: string, from: string): string[] {
  const queue = [{name, from}];
  const seen = new Set<string>();
  while (queue.length > 0) {
    const next = queue.shift()!;
    if (seen.has(next.name)) {
      continue;
    }
    const found = findPackageDir(next.name, next.from);
    const dir = found && fs.realpathSync(found);
    const pkg = dir && readPackageJson(path.join(dir, 'package.json'));
    if (!dir || !pkg) {
      continue;
    }
    seen.add(next.name);
    for (const dependency of Object.keys({...pkg.dependencies})) {
      queue.push({name: dependency, from: dir});
    }
  }
  return [...seen].sort();
}

/** A `resolve.noExternal` pattern for a package and its subpaths. */
export function packagePattern(name: string): RegExp {
  return new RegExp(`^${escapeRegExp(name)}(?:/|$)`);
}

/**
 * A pattern for files inside a package, at any depth of `node_modules`. Vitest's
 * `server.deps.inline` matches against file paths, not import specifiers.
 */
export function packagePathPattern(name: string): RegExp {
  const separator = String.raw`[\\/]`;
  const segments = ['node_modules', ...name.split('/')].map(escapeRegExp);
  return new RegExp(separator + segments.join(separator) + separator);
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
}

function dependsOnAngular(pkg: PackageJson): boolean {
  return '@angular/core' in {...pkg.dependencies, ...pkg.peerDependencies};
}

/**
 * The app's `package.json`: the one in Vite's root, or the nearest above it, as Node finds a
 * package's own. In a monorepo with one `package.json` at the top, the app in `apps/web` has
 * none of its own, and its dependencies are the top one's.
 */
export function appPackageJson(root: string): string | null {
  for (let dir = path.resolve(root); ; dir = path.dirname(dir)) {
    const candidate = path.join(dir, 'package.json');
    if (fs.existsSync(candidate)) {
      return candidate;
    }
    if (path.dirname(dir) === dir) {
      return null;
    }
  }
}

/** Node's lookup: `node_modules/<name>` in `from` and each directory above it. */
function findPackageDir(name: string, from: string): string | null {
  for (let dir = from; ; dir = path.dirname(dir)) {
    const candidate = path.join(dir, 'node_modules', name);
    if (fs.existsSync(path.join(candidate, 'package.json'))) {
      return candidate;
    }
    if (path.dirname(dir) === dir) {
      return null;
    }
  }
}

function readPackageJson(file: string): PackageJson | null {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as PackageJson;
  } catch {
    return null;
  }
}

/** What a library built in the Angular Package Format runs from when it's imported from `importer`, by name alone. */
export function mainFileOf(name: string, importer: string): string | null {
  const dir = findPackageDir(name, path.dirname(importer));
  const pkg = dir && readPackageJson(path.join(dir, 'package.json'));
  const main = pkg && (pkg.exports?.['.']?.default ?? pkg.module);
  return typeof main === 'string' ? path.join(dir!, main) : null;
}
