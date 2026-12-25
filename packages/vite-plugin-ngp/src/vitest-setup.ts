import {createHash} from 'node:crypto';
import * as fs from 'node:fs';
import {createRequire} from 'node:module';
import * as path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import type {Plugin, ResolvedConfig, UserConfig} from 'vite';
import {polyfillImports, usesZone} from './polyfills.js';
import {vitePath} from './windows-paths.js';

/** The slice of Vitest's `configureVitest` hook this file uses, typed by hand. */
interface VitestProject {
  /** The running Vitest. `distPath` is its own `dist` folder. */
  vitest?: {distPath?: string};
  project: {config: {setupFiles: string[]; browser?: {enabled?: boolean}}; vite?: {config: ResolvedConfig}};
}

/** The package's testing entries, `dist/testing/`, in Vite's form. */
const TESTING_DIR = vitePath(fileURLToPath(new URL('./testing/', import.meta.url))) + '/';
/** Where each project's setup file is written, under Vite's cache directory. */
const SETUP_DIR = 'vite-plugin-ngp';
const SETUP_NAME = /[\\/]vite-plugin-ngp[\\/]vitest-setup-[0-9a-f]+\.mjs$/;
/** The module a zone.js app's specs get for `vitest`: Vitest's exports, with the wrapped test functions. */
const ZONE_VITEST = '\0vite-plugin-ngp:zone-vitest:';
/** What specs import Vitest's API from. */
const VITEST_IDS = ['vitest', 'vite-plus/test'];
/** Vitest's functions that take a test's or a hook's body, which a zone.js app runs in the ProxyZone. */
const PATCHED_NAMES = ['it', 'test', 'beforeEach', 'afterEach', 'beforeAll', 'afterAll'];

/** Globals the setup file leaves for other modules, as `Symbol.for` keys. */
const HOOKS_KEY = 'vite-plugin-ngp:vitest';
const ZONE_KEY = 'vite-plugin-ngp:zone-vitest';

/**
 * Under Vitest: what an app needs loaded before its setup files and specs, which the dev server
 * and the build get from the entry modules instead. One setup file per project, ahead of the
 * user's, that
 *
 * - leaves Vitest's `beforeEach` and `afterEach` where `setupTestBed()` finds them;
 * - imports the `polyfills`, as the CLI's `unit-test` builder does, and `@angular/localize/init`
 *   with the `i18n` option;
 * - for a zone.js app, loads `zone.js/testing` and wraps Vitest's `it`, `test` and hooks so every
 *   body runs in zone.js's ProxyZone, where `fakeAsync` and `waitForAsync` look for it.
 *
 * And for a zone.js app it resolves `vitest` to a module that exports the wrapped functions: the
 * setup file can replace Vitest's globals, but not what a spec gets from `import {it} from 'vitest'`.
 *
 * zone.js has a patch of its own, `zone.js/plugins/vitest-patch`, which the plugin doesn't load.
 * It replaces the globals with functions that have ten of Vitest's modifiers and nothing else, so
 * `test.extend`, `test.fails` and `it.skip.each` are gone, it leaves the body of
 * `it(name, options, body)` outside the zone, and zone.js before 0.16.2 doesn't have it.
 */
export function vitestSetupPlugin(polyfills: string[]): Plugin & {configureVitest(context: VitestProject): void} {
  let config: ResolvedConfig;
  const zone = usesZone(polyfills);
  /** The setup files this plugin wrote, in Vite's form. */
  const written = new Set<string>();

  /** A module of the plugin's own, which resolves its imports as the app would and keeps Vitest's own `vitest`. */
  const isOwn = (file: string) => file.startsWith(TESTING_DIR) || written.has(file);

  return {
    name: 'vite-plugin-ngp:vitest-setup',
    enforce: 'pre',

    config(userConfig) {
      const root = path.resolve(userConfig.root ?? '.');
      return {
        // Browser mode pre-bundles what a scan of the specs and setup files finds. The plugin's
        // setup file isn't one of them, and a dependency found once the specs run reloads the page
        // under them, so what that file imports is listed here.
        optimizeDeps: {
          include: [
            ...polyfillImports(polyfills, root, 'client').filter((p) => !path.isAbsolute(p)),
            // An app with a polyfills file counts as a zone.js app, and may not have zone.js.
            ...(zone && packageDir(root, 'zone.js') ? ['zone.js/testing'] : []),
          ],
        },
        // In Node, Vitest would leave the testing entries to Node as part of a package, and Node
        // would then load its own copy of Angular for them, unlinked, beside the one the specs use.
        test: {server: {deps: {inline: [/[\\/]vite-plugin-ngp[\\/]dist[\\/]testing[\\/]/, SETUP_NAME]}}},
      } as UserConfig;
    },

    configResolved(resolved) {
      config = resolved;
    },

    resolveId: {
      // Ahead of every other plugin's, aliases included. Vite+ resolves `vite-plus/test` again
      // from its own folder, and a resolver behind it would take the spec's import for Vite+'s.
      order: 'pre',
      filter: {id: /^[^./\0]/},
      async handler(id, importer, options) {
        const redirect = zone && VITEST_IDS.includes(id);
        // Every bare import of the run comes through here, so the path work waits for a cheap test.
        if (!importer || importer.startsWith('\0') || !(redirect || importer.includes('vite-plugin-ngp'))) {
          return null;
        }
        const from = vitePath(importer.replace(/[?#].*$/, ''));
        // The plugin's own modules belong to a package that doesn't depend on Angular or zone.js,
        // or sit in the cache directory. What they import is the app's.
        if (isOwn(from)) {
          return this.resolve(id, path.join(this.environment.config.root, 'index.html'), {...options, skipSelf: true});
        }
        return redirect && !/\/node_modules\//.test(from) ? ZONE_VITEST + id : null;
      },
    },

    load: {
      filter: {id: /^\0vite-plugin-ngp:zone-vitest:/},
      handler(id) {
        const source = JSON.stringify(id.slice(ZONE_VITEST.length));
        return [
          `import * as vitest from ${source};`,
          `export * from ${source};`,
          // Vitest's own where the setup file found no zone.js to wrap them for.
          `const patched = globalThis[Symbol.for(${JSON.stringify(ZONE_KEY)})] ?? vitest;`,
          ...PATCHED_NAMES.map((name) => `export const ${name} = patched.${name};`),
        ].join('\n');
      },
    },

    configureVitest({project, vitest}) {
      // The project's own config: projects that extend the root config share this plugin, and
      // each has its root and its cache directory.
      const {root, cacheDir} = project.vite?.config ?? config;
      const browser = project.config.browser?.enabled === true;
      const code = setupCode({
        vitest: vitestSpecifier(root, vitest?.distPath),
        client: polyfillImports(polyfills, root, 'client'),
        server: polyfillImports(polyfills, root, 'server'),
        browser,
        zone,
      });
      const file = path.join(cacheDir, SETUP_DIR, `vitest-setup-${createHash('sha256').update(code).digest('hex').slice(0, 12)}.mjs`);
      // Named by its content, so projects and processes that share a cache directory never write
      // over a file another one is reading.
      if (!fs.existsSync(file)) {
        fs.mkdirSync(path.dirname(file), {recursive: true});
        fs.writeFileSync(file, code);
      }
      written.add(vitePath(file));
      // Ahead of the user's setup files, and behind the file that registers the hook
      // `test.externalLibraries` links with, which has to be in place before anything loads Angular.
      const files = project.config.setupFiles;
      if (!files.includes(file)) {
        files.splice(files.findIndex((f) => /[\\/]vite-plugin-ngp[\\/]link-libraries\.mjs$/.test(f)) + 1, 0, file);
      }
    },
  };
}

/**
 * What the setup file imports Vitest's API from, so it gets the copy that runs the specs:
 * `vite-plus/test` when the running Vitest is the one Vite+ brings, `vitest` otherwise. A project
 * can have Vite+ installed and still be run by a Vitest of its own.
 */
function vitestSpecifier(root: string, distPath: string | undefined): string {
  const vitePlus = packageDir(root, 'vite-plus');
  if (!vitePlus || !distPath) {
    return vitePlus ? 'vite-plus/test' : 'vitest';
  }
  const bundled = packageDir(vitePlus, 'vitest');
  return bundled && fs.realpathSync(bundled) === fs.realpathSync(path.dirname(distPath)) ? 'vite-plus/test' : 'vitest';
}

/**
 * The folder of a package as code in the folder `from` finds it, or null when it isn't installed.
 * By folder, not through the package's `exports`, which need not list its `package.json`.
 */
function packageDir(from: string, name: string): string | null {
  const real = fs.existsSync(from) ? fs.realpathSync(from) : from;
  for (const modules of createRequire(path.join(real, 'package.json')).resolve.paths(name) ?? []) {
    if (fs.existsSync(path.join(modules, name, 'package.json'))) {
      return path.join(modules, name);
    }
  }
  return null;
}

interface SetupCode {
  /** The specifier Vitest's API comes from. */
  vitest: string;
  /** The polyfills for a context with a DOM: jsdom, happy-dom or a browser. */
  client: string[];
  /** The polyfills for Node without a DOM, where specs run on the server platform. */
  server: string[];
  /** Vitest's browser mode: the file is served to a browser, which only ever needs `client`. */
  browser: boolean;
  /** Whether the app is on zone.js, so tests run in its ProxyZone. */
  zone: boolean;
}

/** The setup file. Vitest runs it again for every test file, in whatever context that file gets. */
function setupCode({vitest, client, server, browser, zone}: SetupCode): string {
  // Node imports a path as a URL. A browser gets it from Vite, as a path.
  const specifier = (p: string) => JSON.stringify(path.isAbsolute(p) && !browser ? pathToFileURL(p).href : p);
  const imports = (list: string[], indent: string) => list.map((p) => `${indent}await import(${specifier(p)});\n`).join('');
  const lines = [
    `// Written by vite-plugin-ngp. Vitest runs it ahead of the setup files, for every test file.\n`,
    `import * as vitest from ${JSON.stringify(vitest)};\n\n`,
    `// For setupTestBed(), which registers Angular's cleanup hooks without importing Vitest.\n`,
    `globalThis[Symbol.for(${JSON.stringify(HOOKS_KEY)})] = {beforeEach: vitest.beforeEach, afterEach: vitest.afterEach};\n`,
  ];
  if (browser) {
    if (client.length > 0) {
      lines.push(`\n// The \`polyfills\` option.\n`, imports(client, ''));
    }
  } else if (client.length > 0 || server.length > 0) {
    lines.push(
      `\n// The \`polyfills\` option. Without a DOM the specs run on the server platform, which gets\n`,
      `// what a server entry gets.\n`,
      `if (typeof document === 'undefined') {\n${imports(server, '  ')}} else {\n${imports(client, '  ')}}\n`,
    );
  }
  if (zone) {
    lines.push(`
// A zone.js app: fakeAsync() and waitForAsync() need every test to run in zone.js's ProxyZone.
if (typeof Zone !== 'undefined') {
  await import('zone.js/testing');
  const key = Symbol.for(${JSON.stringify(ZONE_KEY)});
  const names = ${JSON.stringify(PATCHED_NAMES)};
  // Once per context: with \`isolate: false\` every test file of a worker runs this file again.
  if (!globalThis[key]) {
    const zone = Zone.root.fork(new Zone.ProxyZoneSpec());
    const inZone = (body) => {
      const wrapped = function (...args) {
        return zone.run(body, this, args);
      };
      // Vitest reads the fixtures a body uses from its source, and a test's name from a function
      // given as one.
      return Object.defineProperties(wrapped, {name: {value: body.name}, toString: {value: () => body.toString()}});
    };
    // All of a function's API stays: its modifiers, chained ones, and what they return, such as
    // the test function of test.extend(). The body is the last function among the arguments,
    // unless the first is a list: each() and for() take cases, which can be functions too.
    const patch = (api) =>
      new Proxy(api, {
        apply(target, self, args) {
          const body = Array.isArray(args[0]) ? -1 : args.findLastIndex((arg) => typeof arg === 'function');
          const result = Reflect.apply(target, self, args.map((arg, i) => (i === body ? inZone(arg) : arg)));
          return typeof result === 'function' ? patch(result) : result;
        },
        get(target, name) {
          const value = Reflect.get(target, name);
          // Vitest's own properties. What a function inherits, apply() and call(), comes back
          // to the trap above by itself, and a proxy has to return a property that can't change,
          // such as \`fn\`, as it is.
          const own = Object.getOwnPropertyDescriptor(target, name);
          return typeof value === 'function' && own && (own.configurable || own.writable || own.get) ? patch(value) : value;
        },
      });
    globalThis[key] = Object.fromEntries(names.map((name) => [name, patch(vitest[name])]));
  }
  // Angular's cleanup resets the ProxyZone it finds itself in, as under Jasmine and Jest.
  globalThis[Symbol.for(${JSON.stringify(HOOKS_KEY)})] = {beforeEach: globalThis[key].beforeEach, afterEach: globalThis[key].afterEach};
  // With \`globals: true\` specs call the globals. Specs that import from 'vitest' get the same
  // functions through the plugin.
  for (const name of names) {
    if (globalThis[name] === vitest[name]) {
      globalThis[name] = globalThis[key][name];
    }
  }
}
`);
  }
  return lines.join('');
}
