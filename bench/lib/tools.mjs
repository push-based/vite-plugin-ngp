// The toolchains, each as its documented default setup. Every one runs from bench/node_modules
// with the same Angular (22.3.2, and 22.3.0 for the CLI's own packages, its newest 22.3 release)
// and, for the Vite-based ones, the same Vite (8.3.4).
// A real app (lib/apps.mjs, kind 'real') brings its own CLI in its own node_modules, as a tool
// its pin describes, and gets vite-plugin-ngp through a link into its node_modules.

import * as fs from 'node:fs';
import * as path from 'node:path';
import {pathToFileURL} from 'node:url';
import {BENCH} from './apps.mjs';

const NM = path.join(BENCH, 'node_modules');
const NG = path.join(NM, '@angular/cli/bin/ng.js');
const VITE = path.join(NM, 'vite/bin/vite.js');

/**
 * Vite configs, written into each generated app as vite.config.<tool>.mjs. Each one is the
 * plugin's README setup and nothing else, plus a per-tool cache and output directory so the tools
 * never share a dependency cache or overwrite each other's builds. A real app has a hand-written
 * vite.config.ngp.mjs in bench/real/<name>/ instead, because it needs its CLI's build options
 * carried over.
 */
export const VITE_CONFIGS = {
  ngp: `import {defineConfig} from 'vite';
import {ngp} from '@push-based/vite-plugin-ngp';

// vite-plugin-ngp's documented setup, type-checking with tsrs, which the bench installs next to
// it. The toolchain comes from NGP_TOOLCHAIN.
export default defineConfig({
  cacheDir: 'node_modules/.vite-ngp',
  build: {outDir: 'dist-ngp'},
  plugins: [ngp({typeChecker: 'tsrs'})],
});
`,
  // Not a default: ngp with its type-check off, to compare with tools that don't type-check.
  'ngp-notc': `import {defineConfig} from 'vite';
import {ngp} from '@push-based/vite-plugin-ngp';

// vite-plugin-ngp's documented setup with typeCheck: false.
export default defineConfig({
  cacheDir: 'node_modules/.vite-ngp-notc',
  build: {outDir: 'dist-ngp-notc'},
  plugins: [ngp({typeCheck: false})],
});
`,
  // Not a default: ngp without its type-check and without its output cache, to see what writing
  // the cache costs a cold build. Compare it with ngp-notc.
  'ngp-nocache': `import {defineConfig} from 'vite';
import {ngp} from '@push-based/vite-plugin-ngp';

// vite-plugin-ngp's documented setup with typeCheck: false and cache: false.
export default defineConfig({
  cacheDir: 'node_modules/.vite-ngp-nocache',
  build: {outDir: 'dist-ngp-nocache'},
  plugins: [ngp({typeCheck: false, cache: false})],
});
`,
  // Not a default: ngp type-checking with tsrs, as `ngp` does, but without its output cache, so a
  // cold build compiles, type-checks and bundles without writing a cache for the next one.
  'ngp-tsrs-nocache': `import {defineConfig} from 'vite';
import {ngp} from '@push-based/vite-plugin-ngp';

// vite-plugin-ngp's documented setup, type-checking with tsrs, with cache: false.
export default defineConfig({
  cacheDir: 'node_modules/.vite-ngp-tsrs-nocache',
  build: {outDir: 'dist-ngp-tsrs-nocache'},
  plugins: [ngp({typeChecker: 'tsrs', cache: false})],
});
`,
  // Not a default: ngp checking with tsgo, the plugin's default checker, instead of tsrs, to
  // compare the two checkers.
  'ngp-tsgo': `import {defineConfig} from 'vite';
import {ngp} from '@push-based/vite-plugin-ngp';

// vite-plugin-ngp's documented setup, type-checking with tsgo, the plugin's default.
export default defineConfig({
  cacheDir: 'node_modules/.vite-ngp-tsgo',
  build: {outDir: 'dist-ngp-tsgo'},
  plugins: [ngp()],
});
`,
  // bench/full-send only: the plugin compiling with full-send, the pure-Rust compiler from
  // alxhub/angular's full-send branch, through the native binding in toolchain/fullsend-napi.
  // Compare ngp-fullsend with ngp, and ngp-fullsend-notc with ngp-notc.
  'ngp-fullsend': `import {defineConfig} from 'vite';
import {ngp} from '@push-based/vite-plugin-ngp';

// vite-plugin-ngp as the ngp tool sets it up, compiling with full-send.
export default defineConfig({
  cacheDir: 'node_modules/.vite-ngp-fullsend',
  build: {outDir: 'dist-ngp-fullsend'},
  plugins: [ngp({typeChecker: 'tsrs', compiler: 'full-send'})],
});
`,
  'ngp-fullsend-notc': `import {defineConfig} from 'vite';
import {ngp} from '@push-based/vite-plugin-ngp';

// vite-plugin-ngp as the ngp-notc tool sets it up, compiling with full-send.
export default defineConfig({
  cacheDir: 'node_modules/.vite-ngp-fullsend-notc',
  build: {outDir: 'dist-ngp-fullsend-notc'},
  plugins: [ngp({typeCheck: false, compiler: 'full-send'})],
});
`,
  analog: `import {defineConfig} from 'vite';
import angular from '@analogjs/vite-plugin-angular';

// @analogjs/vite-plugin-angular's README setup: the default (full ngtsc) path, not fastCompile.
export default defineConfig({
  cacheDir: 'node_modules/.vite-analog',
  build: {outDir: 'dist-analog'},
  resolve: {mainFields: ['module']},
  plugins: [angular()],
});
`,
  // Not a default: Analog with its type-check on, to compare type-checked builds. Analog's
  // disableTypeChecking defaults to true.
  'analog-tc': `import {defineConfig} from 'vite';
import angular from '@analogjs/vite-plugin-angular';

// Analog's README setup plus disableTypeChecking: false.
export default defineConfig({
  cacheDir: 'node_modules/.vite-analog-tc',
  build: {outDir: 'dist-analog-tc'},
  resolve: {mainFields: ['module']},
  plugins: [angular({disableTypeChecking: false})],
});
`,
  // Not a default: Analog's component HMR is opt-in. Measured only to show what turning it on buys.
  'analog-hmr': `import {defineConfig} from 'vite';
import angular from '@analogjs/vite-plugin-angular';

// Analog's README setup plus liveReload: true, its opt-in component HMR.
export default defineConfig({
  cacheDir: 'node_modules/.vite-analog-hmr',
  build: {outDir: 'dist-analog-hmr'},
  resolve: {mainFields: ['module']},
  plugins: [angular({liveReload: true})],
});
`,
  oxc: `import {defineConfig} from 'vite';
import {angular} from '@oxc-angular/vite';

// @oxc-angular/vite's README setup.
export default defineConfig({
  cacheDir: 'node_modules/.vite-oxc',
  build: {outDir: 'dist-oxc'},
  plugins: [angular()],
});
`,
};

// The tools that run a real app's own vite.config.ngp.mjs, so its outDir and caches.
const REAL_NGP = new Set(['ngp', 'ngp-fullsend']);

function viteTool(id, label, pkg) {
  return {
    id,
    label,
    pkg,
    dev: (app, port) => ({
      cmd: process.execPath,
      args: [VITE, '--config', `vite.config.${id}.mjs`, '--host', '127.0.0.1', '--port', String(port), '--strictPort'],
    }),
    build: () => ({cmd: process.execPath, args: [VITE, 'build', '--config', `vite.config.${id}.mjs`]}),
    outDir: (app) => path.join(app.dir, app.kind === 'real' && REAL_NGP.has(id) ? app.ngp.outDir : `dist-${id}`),
    caches: (app) => (app.kind === 'real' && REAL_NGP.has(id) ? app.ngp.caches : [`node_modules/.vite-${id}`]).map((c) => path.join(app.dir, c)),
  };
}

export const TOOLS = {
  ngp: viteTool('ngp', 'vite-plugin-ngp', '@push-based/vite-plugin-ngp'),
  cli: {
    id: 'cli',
    label: 'Angular CLI',
    pkg: '@angular/build',
    // `ng serve` and `ng build` as `ng new` configures them: development for serve, production
    // for build, the CLI's persistent cache on. A real app's pin says how it runs its own CLI.
    dev: (app, port) =>
      app.kind === 'real' ? ownCommand(app, app.ownTool.dev, port) : {cmd: process.execPath, args: [NG, 'serve', '--host', '127.0.0.1', '--port', String(port)]},
    build: (app) => (app.kind === 'real' ? ownCommand(app, app.ownTool.build) : {cmd: process.execPath, args: [NG, 'build']}),
    outDir: (app) => path.join(app.dir, app.kind === 'real' ? app.ownTool.outDir : path.join('dist', projectName(app), 'browser')),
    caches: (app) => (app.kind === 'real' ? app.ownTool.caches : ['.angular']).map((c) => path.join(app.dir, c)),
  },
  // Nx, for a real app built with it. Nothing generated runs under Nx.
  nx: {
    id: 'nx',
    label: 'Nx',
    pkg: 'nx',
    dev: (app, port) => ownCommand(app, app.ownTool.dev, port),
    build: (app) => ownCommand(app, app.ownTool.build),
    outDir: (app) => path.join(app.dir, app.ownTool.outDir),
    caches: (app) => app.ownTool.caches.map((c) => path.join(app.dir, c)),
  },
  analog: viteTool('analog', 'Analog', '@analogjs/vite-plugin-angular'),
  oxc: viteTool('oxc', '@oxc-angular/vite', '@oxc-angular/vite'),
  'ngp-notc': viteTool('ngp-notc', 'vite-plugin-ngp, typeCheck off', '@push-based/vite-plugin-ngp'),
  'ngp-nocache': viteTool('ngp-nocache', 'vite-plugin-ngp, typeCheck and cache off', '@push-based/vite-plugin-ngp'),
  'ngp-tsrs-nocache': viteTool('ngp-tsrs-nocache', 'vite-plugin-ngp, cache off', '@push-based/vite-plugin-ngp'),
  'ngp-tsgo': viteTool('ngp-tsgo', 'vite-plugin-ngp, typeChecker tsgo', '@push-based/vite-plugin-ngp'),
  'ngp-fullsend': viteTool('ngp-fullsend', 'vite-plugin-ngp, full-send compiler', '@push-based/vite-plugin-ngp'),
  'ngp-fullsend-notc': viteTool('ngp-fullsend-notc', 'vite-plugin-ngp, full-send compiler, typeCheck off', '@push-based/vite-plugin-ngp'),
  'analog-tc': viteTool('analog-tc', 'Analog, type-check on', '@analogjs/vite-plugin-angular'),
  'analog-hmr': viteTool('analog-hmr', 'Analog, liveReload on', '@analogjs/vite-plugin-angular'),
};

// A published release of the plugin, as a tool: `ngp@0.4.0`, or `ngp-notc@0.4.0` with its
// type-check off. It answers which release changed a number. plugins.mjs installs each release
// into .work/plugins/<version>, without its peers, so it runs on the bench's Angular and Vite like
// every other tool. A release runs on the ngp build it carries, so NGP_TOOLCHAIN is taken out of
// its environment.
export const PLUGINS_DIR = path.join(BENCH, '.work/plugins');
export const RELEASE_TOOL = /^(ngp|ngp-notc)@(\d+\.\d+\.\d+(?:-[\w.]+)?)$/;

/** The tool `id` names: one of TOOLS, or a published release of the plugin. Null when it's neither. */
export function resolveTool(id) {
  if (TOOLS[id]) return TOOLS[id];
  const m = RELEASE_TOOL.exec(id);
  if (!m) return null;
  const [, base, version] = m;
  const entry = path.join(PLUGINS_DIR, version, 'node_modules/@push-based/vite-plugin-ngp/dist/index.js');
  if (!fs.existsSync(entry)) throw new Error(`${id} isn't installed: run \`node plugins.mjs ${version}\` first`);
  const tool = viteTool(id, `vite-plugin-ngp ${version}${base === 'ngp-notc' ? ', typeCheck off' : ''}`, '@push-based/vite-plugin-ngp');
  const ownNgp = (command) => ({...command, env: {NGP_TOOLCHAIN: undefined}});
  return {
    ...tool,
    release: version,
    // Imported through a variable, so Vite's config loader leaves the release in its own files
    // instead of bundling it into the config.
    config: `import {defineConfig} from 'vite';

// vite-plugin-ngp ${version} from npm, with its documented setup${base === 'ngp-notc' ? ' and typeCheck: false' : ''}.
const release = ${JSON.stringify(pathToFileURL(entry).href)};
const {ngp} = await import(release);

export default defineConfig({
  cacheDir: 'node_modules/.vite-${id}',
  build: {outDir: 'dist-${id}'},
  plugins: [ngp(${base === 'ngp-notc' ? '{typeCheck: false}' : ''})],
});
`,
    dev: (app, port) => ownNgp(tool.dev(app, port)),
    build: (app) => ownNgp(tool.build(app)),
  };
}

/** A real app's own CLI command from its pin: a script path relative to the app, run with this Node. */
function ownCommand(app, argv, port) {
  const [script, ...rest] = argv.map((a) => a.replace('{port}', String(port)));
  return {cmd: process.execPath, args: [path.join(app.dir, script), ...rest], env: app.ownTool.env ?? {}};
}

function projectName(app) {
  const ng = JSON.parse(fs.readFileSync(path.join(app.dir, 'angular.json'), 'utf8'));
  return Object.keys(ng.projects)[0];
}
