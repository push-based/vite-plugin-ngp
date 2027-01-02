// The `serviceWorker` option: `ngsw.json` and the worker scripts in the browser build, as
// `ng build` writes them for an app with `@angular/service-worker`. The manifest comes from the
// generator the package ships, so its format stays Angular's.

import {createHash} from 'node:crypto';
import * as fs from 'node:fs';
import {createRequire} from 'node:module';
import * as path from 'node:path';
import {pathToFileURL} from 'node:url';
import type {Plugin} from 'vite';
import {EXTRACT_ENV} from './i18n.js';
import {seeTroubleshooting} from './troubleshooting.js';

/** The files this step writes into a folder. A copy of an earlier build's isn't listed in the manifest. */
const WRITTEN = ['ngsw.json', 'ngsw-worker.js', 'safety-worker.js', 'worker-basic.min.js'];

/** The part of `@angular/service-worker/config` used here, typed by hand: it's an optional peer. */
interface ManifestGenerator {
  process(config: unknown): Promise<object>;
}
type GeneratorClass = new (fs: GeneratorFilesystem, baseHref: string) => ManifestGenerator;
interface GeneratorFilesystem {
  list(dir: string): Promise<string[]>;
  read(file: string): Promise<string>;
  hash(file: string): Promise<string>;
  write(file: string, contents: string): Promise<void>;
}

/**
 * Validates the option: a path to `ngsw-config.json`, or `false`, as in angular.json.
 */
export function validateServiceWorker(value: unknown): asserts value is string | false | undefined {
  if (value === undefined || value === false || (typeof value === 'string' && value.trim() !== '')) {
    return;
  }
  throw new Error(
    `[vite-plugin-ngp] serviceWorker has to be the path to ngsw-config.json, or false. Got ${JSON.stringify(value)}.` +
      seeTroubleshooting('service-worker-config'),
  );
}

/**
 * Writes `ngsw.json`, `ngsw-worker.js` and `safety-worker.js` into the browser build, as the
 * CLI's application builder does with its `serviceWorker` option.
 *
 * The manifest lists every file in the browser folder with its hash, so it's written once the
 * folder is: after the browser build's other `writeBundle` hooks (`order: 'post'`, and this plugin
 * comes last), and with `ssr` again after the server build's, which prerender pages into the
 * folder. The i18n and assets plugins emit their files in `generateBundle`, so they're on disk by
 * then. With `i18n` each locale's folder gets its own, with the locale's base href, as
 * `ng build --localize` writes them. Each rebuild of `vite build --watch` writes it again.
 *
 * As in the CLI, the manifest's `index`, the page the worker answers navigations with, is
 * `index.html`, or with `ssr` `index.csr.html`: a copy of the browser build's page, taken before
 * prerendering can write the `/` route over `index.html`.
 *
 * @param configFile `ngsw-config.json`, relative to Vite's root.
 * @param ssr Whether the `ssr` option is on.
 * @param i18n The locale folders below the outDir and the base the app is deployed under, when the
 *   i18n option is on.
 */
export function serviceWorkerPlugin(configFile: string, ssr: boolean, i18n: () => {folders: string[]; base: string} | null): Plugin {
  const index = ssr ? CSR_INDEX : 'index.html';
  let serviceWorker: Promise<{Generator: GeneratorClass; workerDir: string}> | undefined;
  return {
    name: 'vite-plugin-ngp:service-worker',
    // Not while extracting i18n messages: that build writes nothing.
    apply: (_config, env) => env.command === 'build' && process.env[EXTRACT_ENV] !== '1',

    // No module imports the config, so `vite build --watch` wouldn't build again on an edit to it.
    buildStart() {
      if (this.environment.name === 'client') {
        this.addWatchFile(path.resolve(this.environment.config.root, configFile));
      }
    },

    writeBundle: {
      order: 'post',
      async handler(output, bundle) {
        const environment = this.environment;
        const browser = environment.name === 'client';
        if (!(browser || (ssr && environment.name === 'ssr')) || !output.dir) {
          return;
        }
        const {root, base} = environment.config;
        const clientBuild = environment.getTopLevelConfig().environments['client']?.build;
        const outDir = browser ? output.dir : path.resolve(root, clientBuild?.outDir ?? 'dist/client');
        const ngswConfig = readConfig(path.resolve(root, configFile), root);
        serviceWorker ??= loadServiceWorker(root);
        const {Generator, workerDir} = await serviceWorker;
        const locales = i18n();
        const targets = locales
          ? locales.folders.map((folder) => ({folder, dir: path.join(outDir, folder), baseHref: joinBaseHref(locales.base, folder)}))
          : [{folder: '', dir: outDir, baseHref: joinBaseHref(base, '')}];
        const assetsDir = (browser ? environment.config.build : clientBuild)?.assetsDir ?? 'assets';
        for (const {folder, dir, baseHref} of targets) {
          // The page this build wrote: in a folder the build doesn't empty, one on disk can be an
          // earlier build's. The server build has no page of its own, so there the disk is asked.
          const page = bundle[path.posix.join(folder, 'index.html')];
          if (browser ? !page : !fs.existsSync(path.join(dir, 'index.html'))) {
            // After the server build there's nothing to add to a folder the browser build didn't
            // write this time. After the browser build the page has to be there: the worker
            // answers navigations with it.
            if (!browser) {
              continue;
            }
            throw new Error(
              `[vite-plugin-ngp] serviceWorker: the build wrote no index.html into ${path.relative(root, dir) || '.'}. ` +
                `The worker answers navigations with that page, so the build's page has to be index.html.` +
                seeTroubleshooting('service-worker-index'),
            );
          }
          // Not the one on disk: in watch mode the server's bundle can be there first, and `/` is prerendered
          // over the page by now.
          if (ssr && browser && page?.type === 'asset') {
            await fs.promises.writeFile(path.join(dir, CSR_INDEX), page.source);
          }
          // A locale at the root of the outDir (`subPath: ''`) has the other locales' folders
          // inside its own. They aren't its files: the CLI lists each locale's own output.
          const others = targets.filter((target) => target.dir !== dir).map((target) => target.dir);
          // Left out whole, such a folder mustn't hold this locale's files too, and the one that
          // does is where its scripts and styles go.
          const shared = others.map((other) => path.relative(dir, other).split(path.sep).join('/')).find((inside) => inside !== '' && overlaps(inside, assetsDir));
          if (shared !== undefined) {
            throw new Error(
              `[vite-plugin-ngp] serviceWorker: the locale folder ${shared} is also where the build puts the scripts and styles ` +
                `of the locale in ${path.relative(root, dir) || 'the root of the output'} (build.assetsDir is ${assetsDir}). ` +
                `Two locales' files would share a folder, and a manifest can't tell them apart. Give that locale another subPath.` +
                seeTroubleshooting('service-worker-locale-folder'),
            );
          }
          const manifest = await new Generator(diskFilesystem(dir, others), baseHref).process({...ngswConfig, index});
          await fs.promises.writeFile(path.join(dir, 'ngsw.json'), JSON.stringify(manifest, null, 2));
          // The CLI copies the safety worker under both names: `worker-basic.min.js` is the one
          // older versions registered.
          const copies: [string, string][] = [['ngsw-worker.js', 'ngsw-worker.js']];
          if (fs.existsSync(path.join(workerDir, 'safety-worker.js'))) {
            copies.push(['safety-worker.js', 'worker-basic.min.js'], ['safety-worker.js', 'safety-worker.js']);
          }
          for (const [from, to] of copies) {
            await fs.promises.copyFile(path.join(workerDir, from), path.join(dir, to));
          }
        }
      },
    },
  };
}

/**
 * Whether one of two folders, as paths with `/`, is the other or lies inside it. However they're
 * spelled: `./static`, `static/` and `static//js` are read as Vite reads them. The outDir itself
 * (`''`, an `assetsDir` that puts the scripts at the root) overlaps nothing.
 */
function overlaps(a: string, b: string): boolean {
  const [x, y] = [a, b].map((folder) => path.posix.normalize(folder).replace(/\/+$/, '').replace(/^\.$/, ''));
  return x !== '' && y !== '' && (x === y || x.startsWith(`${y}/`) || y.startsWith(`${x}/`));
}

/** The page the worker answers navigations with when the app renders on the server, as the CLI names it. */
const CSR_INDEX = 'index.csr.html';

function readConfig(file: string, root: string): Record<string, unknown> {
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (error) {
    const missing = (error as NodeJS.ErrnoException).code === 'ENOENT';
    throw new Error(
      `[vite-plugin-ngp] serviceWorker: ${path.relative(root, file) || file} ` +
        (missing ? `doesn't exist. The path is relative to Vite's root.` : `can't be read: ${(error as Error).message}`) +
        seeTroubleshooting('service-worker-config'),
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new Error(`[vite-plugin-ngp] serviceWorker: ${path.relative(root, file)} isn't valid JSON: ${(error as Error).message}` + seeTroubleshooting('service-worker-config'));
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error(`[vite-plugin-ngp] serviceWorker: ${path.relative(root, file)} has to hold a JSON object.` + seeTroubleshooting('service-worker-config'));
  }
  return parsed as Record<string, unknown>;
}

/** The manifest generator and the folder of the worker scripts, from the app's own install. */
async function loadServiceWorker(root: string): Promise<{Generator: GeneratorClass; workerDir: string}> {
  const require = createRequire(path.join(root, 'package.json'));
  let worker: string;
  let generator: string;
  try {
    worker = require.resolve('@angular/service-worker/ngsw-worker.js');
    generator = require.resolve('@angular/service-worker/config');
  } catch {
    throw new Error(
      '[vite-plugin-ngp] serviceWorker needs @angular/service-worker installed, at the same version as @angular/core.' +
        seeTroubleshooting('service-worker-package'),
    );
  }
  const {Generator} = (await import(pathToFileURL(generator).href)) as {Generator: GeneratorClass};
  return {Generator, workerDir: path.dirname(worker)};
}

/**
 * The browser folder as the generator reads it: URLs from `/`, and each file's SHA-1, as the CLI
 * hashes it. `skip` names folders inside it that belong to another manifest.
 */
function diskFilesystem(base: string, skip: string[]): GeneratorFilesystem {
  const list = async (dir: string): Promise<string[]> => {
    const files: string[] = [];
    // The generator lists `/`, which arrives here as `base` with a separator at its end, so the
    // two are compared as paths, not as strings.
    const top = path.relative(base, dir) === '';
    for (const entry of await fs.promises.readdir(dir, {withFileTypes: true})) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!skip.some((other) => path.relative(other, file) === '')) {
          files.push(...(await list(file)));
        }
      } else if (entry.isFile() && !(top && WRITTEN.includes(entry.name))) {
        files.push('/' + path.relative(base, file).split(path.sep).join('/'));
      }
    }
    return files;
  };
  const resolve = (url: string) => path.join(base, url);
  return {
    list: (dir) => list(resolve(dir)),
    read: (file) => fs.promises.readFile(resolve(file), 'utf8'),
    hash: async (file) => createHash('sha1').update(await fs.promises.readFile(resolve(file))).digest('hex'),
    write: () => Promise.reject(new Error('the service worker manifest generator should not write')),
  };
}

/**
 * `base` and a locale folder as an absolute base href with a trailing slash: `/`, `/app/fr/`.
 * The worker's URLs are paths on the origin it's served from, so a full URL counts for its path
 * (`https://example.org/app/` is `/app/`), and a relative base for `/`.
 */
function joinBaseHref(base: string, folder: string): string {
  const pathname = /^(?:[a-z][a-z\d+.-]*:)?\/\//i.test(base) ? new URL(base, 'http://localhost').pathname : base;
  const absolute = pathname.startsWith('/') ? (pathname.endsWith('/') ? pathname : `${pathname}/`) : '/';
  return folder ? `${absolute}${folder}/` : absolute;
}
