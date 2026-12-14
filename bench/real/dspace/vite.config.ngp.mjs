import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import * as fs from 'node:fs';
import {createRequire} from 'node:module';
import * as path from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import * as zlib from 'node:zlib';
import {defineConfig} from 'vite';
import {ngp} from '@push-based/vite-plugin-ngp';

// vite-plugin-ngp on DSpace's Angular UI, written the way the plugin's docs say to move an app off
// ng build: angular.json's build options become plugin options or Vite config, and what DSpace's
// own webpack config adds (webpack/webpack.common.ts and webpack.browser.ts, merged into the
// build by @angular-builders/custom-webpack) becomes the small Vite plugins below. Nothing in the
// app changes beyond ../dspace.patch, which both tools build.
//
// From angular.json's browser build:
// - main (src/main.browser.ts), polyfills (src/polyfills.ts), production's fileReplacements and
//   budgets carry over as plugin options. Both entry and polyfills import zone.js, as they do
//   under the CLI.
// - styles: startup.scss and Leaflet's three stylesheets are injected, so they're <link>s in
//   index.html. The three theme bundles (inject: false, bundleName base-theme, custom-theme,
//   dspace-theme) are stylesheets the ThemeService adds at runtime as /<name>-theme.css: the dev
//   server compiles them on request, and the build emits them under those names.
// - assets (src/assets, src/robots.txt) are part of webpack.common.ts's copy patterns, below.
// - tsconfig paths (@dspace/core, @dspace/config, @dspace/shared/utils, @ng-dynamic-forms/*, and
//   src/*, which baseUrl resolved until the patch) become aliases.
//
// From webpack.common.ts and webpack.browser.ts:
// - GenerateDecoratorRegistriesPlugin runs scripts/generate-decorator-registries.ts before the
//   first compilation and again before every rebuild. Here it runs before the dev server or the
//   build starts, and again after a .ts file under src/ changes, in the background: the script
//   reads only .ts files, and writes a registry only when its content changes, which Vite then
//   picks up as an edit of its own. The CLI waits for it before each rebuild, template edits
//   included; this setup doesn't.
// - devServer.setupMiddlewares writes src/assets/config.json from config/*.yml and DSPACE_*
//   variables when the dev server starts (buildAppConfig); here it's the same call, in the same
//   process as the registries.
// - EnvironmentPlugin defines process.env.languageHashes (an MD5 per src/assets/i18n/*.json5) and
//   process.env.themeLanguages (which theme has i18n overrides for which language).
// - CopyWebpackPlugin copies Font Awesome's webfonts to assets/fonts, every src/assets/**/*.json5
//   to a .json beside it (content-hashed in production), src/assets, each theme's assets to
//   assets/<theme>, and robots.txt.ejs. The dev server serves the same paths.
// - Every .scss outside node_modules gets src/styles/_variables.scss and _mixins.scss prepended
//   (sass-resources-loader), except the variables files and the themes' styles/ folders, with
//   the project root as an include path; then PostCSS with the app's postcss.config.js.
// - CompressionPlugin writes .gz and .br next to every .js, .css, .html, .svg and .json over 10 KiB
//   that compresses to under 80%.
//
// Two conventions the CLI has and Vite doesn't: `~node_modules/...` in Sass imports (webpack's
// module prefix), and `url(^assets/...)`, which the CLI leaves as written (Font Awesome's font
// path). The alias and the PostCSS plugin below do the same.

// The app's root, whatever the working directory: Vite keeps import.meta.url pointing at this file.
const here = path.dirname(fileURLToPath(import.meta.url));
const src = path.join(here, 'src');
const require = createRequire(import.meta.url);

/**
 * Runs the app's own TypeScript scripts with its ts-node, as its npm scripts do: the decorator
 * registries, and with `config`, src/assets/config.json for NODE_ENV `config`.
 */
function runAppScripts(config) {
  const code = [
    "require('./scripts/generate-decorator-registries.ts')",
    ...(config ? ["require('./src/config/config.server').buildAppConfig('src/assets/config.json')"] : []),
  ].join(';');
  const tsNode = path.join(here, 'node_modules/ts-node/dist/bin.js');
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [tsNode, '-r', 'tsconfig-paths/register', '--project', 'tsconfig.ts-node.json', '-e', code], {
      cwd: here,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {...process.env, NODE_ENV: config ?? process.env.NODE_ENV ?? 'production'},
    });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`DSpace's scripts failed:\n${out}`))));
  });
}

/** GenerateDecoratorRegistriesPlugin and devServer.setupMiddlewares' buildAppConfig. */
function dspaceScripts() {
  let rerun = null;
  let again = false;
  const regenerate = () => {
    if (rerun) return void (again = true);
    rerun = runAppScripts()
      .catch((e) => console.error(e.message))
      .finally(() => {
        rerun = null;
        if (again) (again = false), regenerate();
      });
  };
  return {
    name: 'dspace:scripts',
    // The `config` hook runs before any plugin starts, so the analyzer finds the registries.
    async config(_, {command}) {
      await runAppScripts(command === 'serve' ? 'development' : undefined);
    },
    configureServer(server) {
      const registries = path.join(src, 'decorator-registries');
      const onChange = (file) => {
        if (file.endsWith('.ts') && !file.endsWith('.spec.ts') && file.startsWith(src + path.sep) && !file.startsWith(registries)) regenerate();
      };
      for (const event of ['add', 'change', 'unlink']) server.watcher.on(event, onChange);
    },
  };
}

const md5 = (file) => createHash('md5').update(fs.readFileSync(file)).digest('hex');
const filesIn = (dir) =>
  fs.existsSync(dir) ? fs.readdirSync(dir, {recursive: true, withFileTypes: true}).filter((e) => e.isFile()).map((e) => path.join(e.parentPath, e.name)) : [];
const THEMES = fs.readdirSync(path.join(src, 'themes'), {withFileTypes: true}).filter((e) => e.isDirectory()).map((e) => e.name);

/** webpack.common.ts's EnvironmentPlugin: getFileHashes and getThemeLanguages from webpack/helpers.ts. */
function environmentDefines() {
  const i18n = path.join(src, 'assets/i18n');
  const languageHashes = Object.fromEntries(fs.readdirSync(i18n).filter((f) => f.endsWith('.json5')).map((f) => [f, md5(path.join(i18n, f))]));
  const themeLanguages = {};
  for (const theme of THEMES) {
    const langs = filesIn(path.join(src, 'themes', theme, 'assets/i18n')).filter((f) => f.endsWith('.json5')).map((f) => path.basename(f, '.json5'));
    if (langs.length) themeLanguages[theme] = langs;
  }
  return {'process.env.languageHashes': JSON.stringify(languageHashes), 'process.env.themeLanguages': JSON.stringify(themeLanguages)};
}

/**
 * webpack.common.ts's copy patterns, as [published path, source file, transform] for every file,
 * in the order CopyWebpackPlugin applies them: a later pattern's file wins.
 */
function copiedFiles(production) {
  const JSON5 = require('json5');
  const files = new Map();
  const add = (to, from, transform) => files.set(to, {from, transform});
  const fonts = path.join(here, 'node_modules/@fortawesome/fontawesome-free/webfonts');
  for (const f of filesIn(fonts)) add(`assets/fonts/${path.relative(fonts, f)}`, f);
  const assets = path.join(src, 'assets');
  for (const f of filesIn(assets).filter((f) => f.endsWith('.json5'))) {
    const rel = path.relative(assets, f).slice(0, -'.json5'.length);
    add(`assets/${rel}${production ? `.${md5(f)}` : ''}.json`, f, (buf) => JSON.stringify(JSON5.parse(buf.toString())));
  }
  for (const f of filesIn(assets)) add(`assets/${path.relative(assets, f)}`, f);
  for (const theme of THEMES) {
    const dir = path.join(src, 'themes', theme, 'assets');
    for (const f of filesIn(dir)) add(`assets/${theme}/${path.relative(dir, f)}`, f);
  }
  add('assets/robots.txt.ejs', path.join(src, 'robots.txt.ejs'));
  return new Map([...files].map(([to, v]) => [to.split(path.sep).join('/'), v]));
}

const TYPES = {'.json': 'application/json', '.json5': 'application/json5', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.eot': 'application/vnd.ms-fontobject', '.ejs': 'text/plain', '.webmanifest': 'application/manifest+json', '.xml': 'application/xml', '.txt': 'text/plain'};

/** The theme stylesheets angular.json builds with inject: false, by the name the ThemeService loads. */
const THEME_CSS = {
  'base-theme': 'src/styles/base-theme.scss',
  'custom-theme': 'src/themes/custom/styles/theme.scss',
  'dspace-theme': 'src/themes/dspace/styles/theme.scss',
};

/** CopyWebpackPlugin's files and the theme stylesheets, in the dev server and in the build. */
function dspaceAssets() {
  let production = false;
  return {
    name: 'dspace:assets',
    configResolved(config) {
      production = config.isProduction;
    },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
        // /dspace-theme.css: Vite compiles the theme's .scss when a stylesheet asks for it.
        const theme = url.match(/^\/([\w-]+-theme)\.css$/)?.[1];
        if (THEME_CSS[theme]) {
          req.url = `/${THEME_CSS[theme]}?direct`;
          return next();
        }
        // Read per request, so a new or renamed asset shows without a restart.
        const hit = url.startsWith('/assets/') && copiedFiles(false).get(url.slice(1));
        if (!hit || !fs.existsSync(hit.from)) return next();
        res.setHeader('content-type', TYPES[path.extname(url)] ?? 'application/octet-stream');
        res.end(hit.transform ? hit.transform(fs.readFileSync(hit.from)) : fs.readFileSync(hit.from));
      });
    },
    writeBundle({dir}) {
      for (const [to, {from, transform}] of copiedFiles(production)) {
        const dest = path.join(dir, to);
        fs.mkdirSync(path.dirname(dest), {recursive: true});
        fs.writeFileSync(dest, transform ? transform(fs.readFileSync(from)) : fs.readFileSync(from));
      }
    },
  };
}

/** webpack.browser.ts's two CompressionPlugins: gzip, and brotli at quality 11. */
function compression() {
  const gzip = promisify(zlib.gzip);
  const brotli = promisify(zlib.brotliCompress);
  let outDir;
  return {
    name: 'dspace:compression',
    apply: 'build',
    configResolved(config) {
      outDir = path.resolve(config.root, config.build.outDir);
    },
    // After every writeBundle, so the copied assets are compressed too.
    async closeBundle() {
      const files = filesIn(outDir).filter((f) => /\.(js|css|html|svg|json)$/.test(f));
      await Promise.all(
        files.map(async (f) => {
          const buf = fs.readFileSync(f);
          if (buf.length < 10240) return;
          const [gz, br] = await Promise.all([gzip(buf, {level: 9}), brotli(buf, {params: {[zlib.constants.BROTLI_PARAM_QUALITY]: 11}})]);
          if (gz.length / buf.length < 0.8) fs.writeFileSync(`${f}.gz`, gz);
          if (br.length / buf.length < 0.8) fs.writeFileSync(`${f}.br`, br);
        }),
      );
    },
  };
}

/**
 * Themed components load their theme's version with import(`../../themes/${themeName}/app/...`),
 * about 110 of them. Webpack turns each into a context module over every theme folder. Vite's
 * dynamic-import-vars globs the path as written, with no extension, matches no file, and every
 * themed component falls back to the base theme. This makes each one a lookup over the themes that
 * have the file, and rejects for any other name, as the context module does; ThemedComponent then
 * tries the theme it extends, then the base component.
 */
function themedImports() {
  const THEMED = /import\(\s*`((?:\.\.\/)+themes\/)\$\{(\w+)\}(\/[^`$]+)`\s*\)/g;
  return {
    name: 'dspace:themed-imports',
    // A normal plugin: after ngp (enforce: 'pre') and Vite's TypeScript transform, before Vite's
    // dynamic-import-vars, which would otherwise turn each into a glob that matches nothing.
    transform(code, id) {
      if (!code.includes('themes/${')) return null;
      const dir = path.dirname(id.split('?')[0]);
      const out = code.replace(THEMED, (_, prefix, name, rest) => {
        const themes = THEMES.filter((t) => fs.existsSync(path.join(dir, prefix, t, `${rest}.ts`)));
        const map = themes.map((t) => `${JSON.stringify(t)}: () => import(${JSON.stringify(prefix + t + rest)})`).join(', ');
        const missing = `Promise.reject(new Error("Cannot find module '" + ${JSON.stringify(prefix)} + n + ${JSON.stringify(rest)} + "'"))`;
        return `((m, n) => (Object.hasOwn(m, n) ? m[n]() : ${missing}))({${map}}, ${name})`;
      });
      return out === code ? null : {code: out, map: null};
    },
  };
}

/** The Angular CLI leaves `url(^...)` as written, minus the caret. */
const caretUrls = {
  postcssPlugin: 'dspace:caret-urls',
  Declaration(decl) {
    if (decl.value.includes('^')) decl.value = decl.value.replace(/url\((['"]?)\^/g, 'url($1');
  },
};

// sass-resources-loader's exclusions, from webpack.common.ts.
const NO_PRELUDE = /(_exposed)?_variables.scss$|[\/|\\]src[\/|\\]themes[\/|\\].+?[\/|\\]styles[\/|\\].+\.scss$/;
const PRELUDE = ['_variables.scss', '_mixins.scss'].map((f) => `@import '${path.join(src, 'styles', f)}';\n`).join('');

export default defineConfig(({mode}) => ({
  cacheDir: 'node_modules/.vite-ngp',
  define: environmentDefines(),
  build: {
    outDir: 'dist-ngp',
    license: true,
    rolldownOptions: {
      input: {index: path.join(here, 'index.html'), ...Object.fromEntries(Object.entries(THEME_CSS).map(([name, file]) => [name, path.join(here, file)]))},
      output: {assetFileNames: (asset) => (asset.names.some((n) => Object.keys(THEME_CSS).includes(n.replace(/\.css$/, ''))) ? '[name][extname]' : 'assets/[name]-[hash][extname]')},
    },
  },
  css: {
    postcss: {plugins: [...require(path.join(here, 'postcss.config.js')).plugins, caretUrls]},
    preprocessorOptions: {
      scss: {
        loadPaths: [here],
        additionalData: (source, file) => (/node_modules/.test(file) || NO_PRELUDE.test(file) ? source : PRELUDE + source),
        silenceDeprecations: ['import', 'global-builtin', 'color-functions', 'if-function'],
        quietDeps: true,
      },
    },
  },
  resolve: {
    alias: [
      {find: /^@dspace\/core\//, replacement: path.join(src, 'app/core') + '/'},
      {find: /^@dspace\/config\//, replacement: path.join(src, 'config') + '/'},
      {find: /^@dspace\/shared\/utils\//, replacement: path.join(src, 'app/utils') + '/'},
      {find: /^@ng-dynamic-forms\/(core|ui-ng-bootstrap)$/, replacement: path.join(here, 'node_modules/@4science_ng-dynamic-forms/$1')},
      // A plugin bug: a directive a template gets through an NgModule imported from a path the
      // tsconfig maps into node_modules (DynamicFormsCoreModule from @ng-dynamic-forms/core) is
      // imported from the relative path of its .d.ts, such as
      // ../../../../node_modules/@4science_ng-dynamic-forms/core/lib/directive/dynamic-list.directive,
      // which has no JavaScript. ngc imports it from '@ng-dynamic-forms/core', the specifier the
      // NgModule came from. The package's entry exports every such class, so this sends those
      // paths there.
      {find: /^(?:\.\.\/)+node_modules\/@4science_ng-dynamic-forms\/(core|ui-ng-bootstrap)\/lib\/.+$/, replacement: path.join(here, 'node_modules/@4science_ng-dynamic-forms/$1')},
      {find: /^src\//, replacement: src + '/'},
      {find: /^~node_modules\//, replacement: path.join(here, 'node_modules') + '/'},
    ],
  },
  plugins: [
    dspaceScripts(),
    dspaceAssets(),
    themedImports(),
    compression(),
    ngp({
      typeChecker: 'tsrs',
      tsconfig: 'tsconfig.app.json',
      entries: ['src/main.browser.ts'],
      polyfills: ['src/polyfills.ts'],
      fileReplacements:
        mode === 'production'
          ? [
              {replace: 'src/environments/environment.ts', with: 'src/environments/environment.production.ts'},
              {replace: 'src/config/store/devtools.ts', with: 'src/config/store/devtools.prod.ts'},
            ]
          : [],
      budgets:
        mode === 'production'
          ? [
              {type: 'initial', maximumWarning: '3mb', maximumError: '5mb'},
              {type: 'anyComponentStyle', maximumWarning: '200kb', maximumError: '300kb'},
            ]
          : [],
    }),
  ],
}));
