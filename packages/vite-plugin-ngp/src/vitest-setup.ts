import {createHash} from 'node:crypto';
import * as fs from 'node:fs';
import {createRequire} from 'node:module';
import * as path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import type {Plugin, ResolvedConfig, UserConfig} from 'vite';
import {polyfillImports, usesZone} from './polyfills.js';
import {seeTroubleshooting} from './troubleshooting.js';
import {vitePath} from './windows-paths.js';

/** The slice of Vitest's `configureVitest` hook this file uses, typed by hand. */
interface VitestProject {
  project: {config: {setupFiles: string[]; browser?: {enabled?: boolean}}};
}

/** The package's testing entries, `dist/testing/`, in Vite's form. */
const TESTING_DIR = vitePath(fileURLToPath(new URL('./testing/', import.meta.url))) + '/';
/** Where each project's setup file is written, under Vite's cache directory. */
const SETUP_DIR = 'vite-plugin-ngp';
const SETUP_NAME = /[\\/]vite-plugin-ngp[\\/]vitest-setup-[0-9a-f]+\.mjs$/;
/** The module a zone.js app's specs get for `vitest`: Vitest's exports, with the patched test functions. */
const ZONE_VITEST = '\0vite-plugin-ngp:zone-vitest:';
/** The test functions zone.js patches, and that it patches only as globals. */
const PATCHED_NAMES = ['describe', 'suite', 'it', 'test', 'beforeEach', 'afterEach', 'beforeAll', 'afterAll'];
/** The first zone.js release with `zone.js/plugins/vitest-patch`. */
const FIRST_ZONE_WITH_PATCH = [0, 16, 2];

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
 * - for a zone.js app, loads `zone.js/testing` and zone.js's patch for Vitest, so `fakeAsync` and
 *   `waitForAsync` find their ProxyZone.
 *
 * And for a zone.js app it resolves `vitest` to a module that exports the patched `describe`,
 * `it` and hooks: zone.js patches the globals only, and a spec that imports `it` from `vitest`
 * would otherwise never run in the ProxyZone.
 */
export function vitestSetupPlugin(polyfills: string[]): Plugin & {configureVitest(context: VitestProject): void} {
  let config: ResolvedConfig;
  const zone = usesZone(polyfills);
  /** For a zone.js app: the zone.js it has installed, and whether that one can patch Vitest. */
  let zoneJs: {version: string | null; patch: boolean} | null = null;
  let warned = false;
  /** The setup files this plugin wrote, in Vite's form. */
  const written = new Set<string>();
  /** A module of the plugin's own, which resolves its imports as the app would and keeps Vitest's own `vitest`. */
  const isOwn = (file: string) => file.startsWith(TESTING_DIR) || written.has(file);

  return {
    name: 'vite-plugin-ngp:vitest-setup',
    enforce: 'pre',

    config(userConfig) {
      const root = path.resolve(userConfig.root ?? '.');
      zoneJs = zone ? zoneJsVersion(root) : null;
      return {
        // Browser mode pre-bundles what a scan of the specs and setup files finds. The plugin's
        // setup file isn't one of them, and a dependency found once the specs run reloads the page
        // under them, so what that file imports is listed here.
        optimizeDeps: {
          include: [
            ...polyfillImports(polyfills, root, 'client').filter((p) => !path.isAbsolute(p)),
            ...(zoneJs?.patch ? ['zone.js/testing', 'zone.js/plugins/vitest-patch'] : []),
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
      filter: {id: /^[^./\0]/},
      async handler(id, importer, options) {
        const redirect = zone && (id === 'vitest' || id === 'vite-plus/test');
        // Every bare import of the run comes through here, so the path work waits for a cheap test.
        if (!importer || importer.startsWith('\0') || !(redirect || importer.includes('vite-plugin-ngp'))) {
          return null;
        }
        const from = vitePath(importer.replace(/[?#].*$/, ''));
        // The plugin's own modules belong to a package that doesn't depend on Angular or zone.js,
        // or sit in the cache directory. What they import is the app's.
        if (isOwn(from)) {
          return this.resolve(id, path.join(config.root, 'index.html'), {...options, skipSelf: true});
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
          // Without the patch, zone.js older than 0.16.2, these are Vitest's own.
          `const patched = globalThis[Symbol.for(${JSON.stringify(ZONE_KEY)})] ?? vitest;`,
          ...PATCHED_NAMES.map((name) => `export const ${name} = patched.${name};`),
        ].join('\n');
      },
    },

    configureVitest({project}) {
      if (zoneJs && !zoneJs.patch && !warned) {
        warned = true;
        config.logger.warn(
          `[vite-plugin-ngp] zone.js ${zoneJs.version} has no patch for Vitest, so fakeAsync() and waitForAsync() fail with "Expected to be running in 'ProxyZone'": install zone.js ${FIRST_ZONE_WITH_PATCH.join('.')} or newer` +
            seeTroubleshooting('zone-js-without-vitest-patch'),
        );
      }
      const browser = project.config.browser?.enabled === true;
      const code = setupCode({
        vitest: vitestSpecifier(config.root),
        client: polyfillImports(polyfills, config.root, 'client'),
        server: polyfillImports(polyfills, config.root, 'server'),
        browser,
        patch: zoneJs?.patch === true,
      });
      const file = path.join(config.cacheDir, SETUP_DIR, `vitest-setup-${createHash('sha256').update(code).digest('hex').slice(0, 12)}.mjs`);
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

/** What specs import Vitest's API from: `vite-plus/test` in a Vite+ app, `vitest` otherwise. */
function vitestSpecifier(root: string): string {
  return packageJson(root, 'vite-plus') ? 'vite-plus/test' : 'vitest';
}

/** A package's `package.json` as the app at `root` resolves it, or null when it isn't installed. */
function packageJson(root: string, name: string): {version: string} | null {
  try {
    const main = createRequire(path.join(root, 'package.json')).resolve(name);
    for (let dir = path.dirname(main); dir !== path.dirname(dir); dir = path.dirname(dir)) {
      const file = path.join(dir, 'package.json');
      if (fs.existsSync(file)) {
        const manifest = JSON.parse(fs.readFileSync(file, 'utf8')) as {name?: string; version: string};
        if (manifest.name === name) {
          return manifest;
        }
      }
    }
  } catch {
    // Not installed.
  }
  return null;
}

/**
 * The zone.js the app at `root` has, and whether it has a patch for Vitest. Releases before
 * 0.16.2 have none.
 */
function zoneJsVersion(root: string): {version: string | null; patch: boolean} {
  const version = packageJson(root, 'zone.js')?.version ?? null;
  if (!version) {
    // Not installed: the setup file's import of zone.js fails, and names it.
    return {version, patch: true};
  }
  const parts = version.split('.').map((part) => Number.parseInt(part, 10));
  const index = parts.findIndex((part, i) => part !== FIRST_ZONE_WITH_PATCH[i]);
  return {version, patch: index === -1 || parts[index]! > FIRST_ZONE_WITH_PATCH[index]!};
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
  /** Whether to load zone.js's Vitest patch when zone.js is there. False for a zoneless app. */
  patch: boolean;
}

/** The setup file. Vitest runs it again for every test file, in whatever context that file gets. */
function setupCode({vitest, client, server, browser, patch}: SetupCode): string {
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
  if (patch) {
    lines.push(`
// A zone.js app: fakeAsync() and waitForAsync() need every test to run in zone.js's ProxyZone.
if (typeof Zone !== 'undefined') {
  await import('zone.js/testing');
  const key = Symbol.for(${JSON.stringify(ZONE_KEY)});
  const names = ${JSON.stringify(PATCHED_NAMES)};
  // Once per context: with \`isolate: false\` every test file of a worker runs this file again.
  if (!globalThis[key]) {
    // zone.js patches the globals, and only next to a global \`vitest\`. With \`globals: false\`
    // there are none, so they're lent for the patch and taken back. Specs that import from
    // 'vitest' get the patched functions through the plugin.
    const lent = [...names, 'vitest'].filter((name) => !(name in globalThis));
    for (const name of lent) {
      globalThis[name] = name === 'vitest' ? vitest.vi : vitest[name];
    }
    await import('zone.js/plugins/vitest-patch');
    globalThis[key] = Object.fromEntries(names.map((name) => [name, globalThis[name]]));
    for (const name of lent) {
      delete globalThis[name];
    }
  }
}
`);
  }
  return lines.join('');
}
