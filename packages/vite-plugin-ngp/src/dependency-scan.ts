import {readFile} from 'node:fs/promises';
import * as path from 'node:path';
import type {Rolldown} from 'vite';
import type {ScannedImport} from './ngp-api.js';
import {vitePath} from './windows-paths.js';

const PREFIX = 'ngp-scan:';

export interface DependencyScan {
  /**
   * Starts a scan: says which imports it goes on with from a file, or null for a file that has to be
   * read. Resolves to null when the engine can't tell, and Vite then crawls the app itself.
   */
  open(): Promise<((file: string) => ScannedImport[] | null) | null>;
  /** The file an import leads to, when it names an Angular library other than Angular's own. */
  mainFile(library: ScannedImport): string | null;
  /** What the plugin imports at the top of `file` when it's served (polyfills.ts). */
  polyfills(file: string): string[];
}

/**
 * Answers Vite's scan for the packages to bundle ahead, from what the native engine knows.
 *
 * Without a cache of its own, Vite crawls the whole app when the dev server starts, and asks
 * JavaScript where every import of every file leads. In a large app that's most of a cold start. The
 * engine reads the same files on its own threads, for the NgModules in them (program-files.ts). So
 * this plugin, among the scan's, has each file of the program load as a list of the imports the
 * engine can't follow: packages, aliases, and whatever isn't TypeScript. Vite's own scan then
 * resolves those from the file they're in, and decides what to bundle, as always.
 */
export function dependencyScanPlugin({open, mainFile, polyfills}: DependencyScan): Rolldown.Plugin {
  let isScan = false;
  let scan: ReturnType<typeof open> | null = null;
  let imports: ScannedImport[] = [];
  return {
    name: 'vite-plugin-ngp:dependency-scan',
    buildStart({plugins}) {
      // The same plugins run when Vite bundles what it found.
      isScan = !process.env['AB_NO_SCAN'] && plugins.some((plugin) => 'name' in plugin && plugin.name.startsWith('vite:dep-scan'));
      scan = isScan ? open().catch(() => null) : null;
      imports = [];
    },
    resolveId: {
      filter: {id: /^ngp-scan:\d+$/},
      async handler(id) {
        const {specifier, importer} = imports[Number(id.slice(PREFIX.length))]!;
        return (await this.resolve(specifier, importer, {skipSelf: true})) ?? {id: specifier, external: true};
      },
    },
    load: {
      filter: {id: /\.m?ts$/},
      async handler(id) {
        const found = (await scan)?.(id);
        // Without a scan, or for a file the engine leaves to Vite.
        if (!found) {
          return null;
        }
        const parts = await Promise.all(found.map((library) => partsOf(library, mainFile(library))));
        const first = imports.length;
        const all = [...found, ...parts.flat()];
        imports.push(...all);
        return {code: all.map((_, i) => `import '${PREFIX}${first + i}';\n`).join(''), moduleType: 'js'};
      },
    },
    // Whoever read the file: no source names these, and Vite would find them once the page asks, and
    // bundle everything again.
    transform: {
      filter: {id: /\.[cm]?[jt]s$/},
      handler(code, id) {
        const imports = isScan ? polyfills(vitePath(id)) : [];
        // The scan takes a path that's absolute already for one it can't follow.
        const named = imports.map((name) => (path.isAbsolute(name) ? `./${path.relative(path.dirname(id), name).split(path.sep).join('/')}` : name));
        return named.length > 0 ? {code: named.map((name) => `import ${JSON.stringify(name)};\n`).join('') + code} : null;
      },
    },
  };
}

/**
 * The entry points a library's main one is made of, as in `export * from '@ng-bootstrap/ng-bootstrap/nav'`.
 * An app that names only the main one still loads them: Angular's compiler imports what a template
 * uses from where it's declared. Vite would find them once the page asks, bundle everything again,
 * and may have to reload the page.
 */
async function partsOf({specifier, importer}: ScannedImport, file: string | null): Promise<ScannedImport[]> {
  const code = file === null ? '' : await readFile(file, 'utf8').catch(() => '');
  const parts = [...code.matchAll(/^export\s[^'";]*?from\s*(['"])([^'"\n]+)\1/gm)].map(([, , part]) => part!);
  return [...new Set(parts)].filter((part) => part.startsWith(`${specifier}/`)).map((part) => ({specifier: part, importer}));
}
