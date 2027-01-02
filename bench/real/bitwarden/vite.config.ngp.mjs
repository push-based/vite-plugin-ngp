import * as fs from 'node:fs';
import {createRequire} from 'node:module';
import * as path from 'node:path';
import {fileURLToPath} from 'node:url';
import {defineConfig} from 'vite';
import {ngp} from '@push-based/vite-plugin-ngp';

// vite-plugin-ngp on Bitwarden's web vault (apps/web, the OSS build), written the way the plugin's
// docs say to move an app off its build: what apps/web/webpack.base.js configures becomes plugin
// options or Vite config. Vite's root is the repository root, where real.mjs writes index.html
// from apps/web/src/index.html.
//
// - webpack's entries: app/main and app/polyfills become `entries` and `polyfills`; theme_head
//   (src/theme.ts, which HtmlWebpackInjector puts in <head> to set the theme class before the app
//   paints) is a module script in <head>, added below; `styles` (src/css/tailwind.css) is a
//   <link> in index.html. The connector pages (webauthn, sso, duo) aren't part of the app the
//   bench measures and aren't ported.
// - EnvironmentPlugin's process.env.* become `define`s, from the same apps/web/config.js and the
//   same ENV and NODE_ENV rules. ProvidePlugin's `process` and resolve.fallback's util and path
//   become aliases to the same browser packages.
// - CopyWebpackPlugin's patterns: the small plugin below serves them in dev and copies them into
//   the build, version.json with its version filled in.
// - css-loader, postcss-loader: Vite's own CSS, with apps/web/postcss.config.js (postcss-import,
//   Tailwind, autoprefixer).
// - babel-loader: Angular's linker is the plugin's job; preset-env's transpiling is Vite's target.
// - asyncWebAssembly: the SDK (@bitwarden/sdk-internal) is wasm-bindgen's "bundler" output, which
//   imports its .wasm as an ES module (the WebAssembly ESM integration webpack implements). Vite
//   doesn't, so wasmEsmIntegration() below does: it instantiates the file and exports its exports.
// - devServer.proxy: the same six prefixes to the same targets from the config, prefix stripped.
//   The dev server runs on HTTP, not webpack's HTTPS with dev-server.shared.pem; see bitwarden.json.
// - TerserPlugin's global_defs (ngDevMode, ngI18nClosureMode) are what the plugin sets in a build.
// - emitDecoratorMetadata is off for Vite's per-file transform; see the `oxc` option below.
// - `hmr: false` works around a plugin bug. With HMR on, ngp lists every component in a
//   component's NgModule scope in its `dependencies`, used or not, and imports each one's file.
//   Two components in one NgModule's scope then import each other, and the first to load reads
//   the other's class before it's defined: "Cannot access 'ProductSwitcherContentComponent'
//   before initialization", and the app doesn't start. With it off, ngp lists only what a
//   template uses, as ngc does. A template edit then reloads the page, as it does under webpack's
//   dev server, which runs with `hot: false`.
// - `typeChecker: 'tsgo'`, where the bench's other apps check with tsrs. tsrs
//   0.16.0-ts7.1.0-dev.20260929 reports TS7022 on `groupComponent` in
//   libs/components/src/toggle-group/toggle.component.ts, which failed the build, where tsgo
//   7.0.2 passed it. tsgo 7.1.2 reports it too, and the patch now declares the field's type.

// The repository root, whatever the working directory: Vite keeps import.meta.url pointing here.
const here = path.dirname(fileURLToPath(import.meta.url));
const web = path.join(here, 'apps/web');
const require = createRequire(import.meta.url);
const config = require(path.join(web, 'config.js'));
const pjson = require(path.join(web, 'package.json'));

/** CopyWebpackPlugin's patterns, as [source, path in the output]. */
const ASSETS = [
  ['apps/web/src/.nojekyll', '.nojekyll'],
  ['apps/web/src/manifest.json', 'manifest.json'],
  ['apps/web/src/favicon.ico', 'favicon.ico'],
  ['apps/web/src/browserconfig.xml', 'browserconfig.xml'],
  ['apps/web/src/app-id.json', 'app-id.json'],
  ['apps/web/src/apple-app-site-association', '.well-known/apple-app-site-association'],
  ['apps/web/src/images', 'images'],
  ['apps/web/src/images/icons', 'images'],
  ['libs/angular/src/billing/images/premium', 'images/premium'],
  ['apps/web/src/videos', 'videos'],
  ['apps/web/src/locales', 'locales'],
  ['node_modules/qrious/dist/qrious.min.js', 'scripts/qrious.min.js'],
  ['node_modules/braintree-web-drop-in/dist/browser/dropin.js', 'scripts/dropin.js'],
  ['apps/web/src/version.json', 'version.json', (s) => s.replace('process.env.APPLICATION_VERSION', pjson.version)],
].map(([from, to, transform]) => ({from: path.join(here, from), to, transform}));

/** CopyWebpackPlugin's patterns: serve each in dev, copy each into the build. */
function webAssets(assets) {
  const lookup = (url) => {
    for (const a of assets) {
      const rel = url === '/' + a.to ? '' : url.startsWith('/' + a.to + '/') ? decodeURIComponent(url.slice(a.to.length + 2)) : null;
      if (rel === null) continue;
      const file = path.join(a.from, rel);
      if (file.startsWith(a.from) && fs.existsSync(file) && fs.statSync(file).isFile()) return {file, transform: a.transform};
    }
    return null;
  };
  return {
    name: 'bitwarden:assets',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const hit = lookup(new URL(req.url, 'http://localhost').pathname);
        if (!hit) return next();
        res.setHeader('content-type', TYPES[path.extname(hit.file)] ?? 'application/octet-stream');
        if (hit.transform) return res.end(hit.transform(fs.readFileSync(hit.file, 'utf8')));
        fs.createReadStream(hit.file).pipe(res);
      });
    },
    writeBundle(options) {
      for (const a of assets) {
        const to = path.join(options.dir, a.to);
        if (a.transform) {
          fs.mkdirSync(path.dirname(to), {recursive: true});
          fs.writeFileSync(to, a.transform(fs.readFileSync(a.from, 'utf8')));
        } else fs.cpSync(a.from, to, {recursive: true});
      }
    },
  };
}
const TYPES = {'.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.mp4': 'video/mp4', '.webm': 'video/webm', '.json': 'application/json', '.js': 'text/javascript', '.xml': 'application/xml'};

/**
 * webpack's `experiments.asyncWebAssembly`, for the SDK. `import("…/bitwarden_wasm_internal_bg.wasm")`
 * becomes a module that fetches the file, instantiates it with the modules it imports (the SDK's
 * own bitwarden_wasm_internal_bg.js), and exports its exports, as webpack's runtime does,
 * fallback for a server without the application/wasm type included.
 */
function wasmEsmIntegration() {
  let serve = false;
  return {
    name: 'bitwarden:wasm-esm-integration',
    enforce: 'pre',
    configResolved(c) {
      serve = c.command === 'serve';
    },
    async load(id) {
      if (!id.endsWith('.wasm')) return null;
      const bytes = fs.readFileSync(id);
      const mod = await WebAssembly.compile(bytes);
      const modules = [...new Set(WebAssembly.Module.imports(mod).map((i) => i.module))];
      const url = serve
        ? JSON.stringify('/@fs' + id)
        : `import.meta.ROLLUP_FILE_URL_${this.emitFile({type: 'asset', name: path.basename(id), source: bytes})}`;
      return [
        ...modules.map((m, i) => `import * as __import${i} from ${JSON.stringify(m)};`),
        `const imports = {${modules.map((m, i) => `${JSON.stringify(m)}: __import${i}`).join(', ')}};`,
        // webpack's runtime: stream it, and fall back to the bytes when a server sends the
        // file without the application/wasm type instantiateStreaming insists on. No `async`
        // functions: in a zone.js app the plugin lowers them in any chunk that has one, and
        // esbuild can't lower the top-level await next to them (the CLI refuses top-level await
        // in zone.js apps for the same reason; webpack compiles it to its own async modules).
        `const response = fetch(${url});`,
        `const {instance} = await WebAssembly.instantiateStreaming(response.then((r) => r.clone()), imports).catch((e) =>`,
        `  response.then((r) => {`,
        `    if (r.headers.get('content-type') === 'application/wasm') throw e;`,
        `    console.warn('WebAssembly.instantiateStreaming failed: the server sends wasm without the application/wasm type. Falling back to WebAssembly.instantiate.');`,
        `    return r.arrayBuffer().then((bytes) => WebAssembly.instantiate(bytes, imports));`,
        `  }),`,
        `);`,
        ...WebAssembly.Module.exports(mod).map((e) => `export const ${e.name} = instance.exports[${JSON.stringify(e.name)}];`),
      ].join('\n');
    },
  };
}

export default defineConfig(({command, mode}) => {
  // webpack.base.js's getEnv: ENV picks apps/web/config/<ENV>.json. The bench builds what the
  // Nx baseline's oss-selfhost configuration builds, ENV=selfhosted; the dev server what oss-dev
  // serves, ENV=development.
  const ENV = process.env.ENV ?? (command === 'build' ? 'selfhosted' : 'development');
  const NODE_ENV = mode === 'production' ? 'production' : 'development';
  const envConfig = config.load(ENV);
  const env = {
    ENV,
    NODE_ENV,
    APPLICATION_VERSION: pjson.version,
    CACHE_TAG: Math.random().toString(36).substring(7),
    URLS: envConfig.urls ?? {},
    STRIPE_KEY: envConfig.stripeKey ?? '',
    BRAINTREE_KEY: envConfig.braintreeKey ?? '',
    PAYPAL_CONFIG: envConfig.paypal ?? {},
    FLAGS: envConfig.flags ?? {},
    DEV_FLAGS: NODE_ENV === 'development' ? envConfig.devFlags : {},
    ADDITIONAL_REGIONS: envConfig.additionalRegions ?? [],
  };
  // devServer.proxy: each prefix to its target, the prefix stripped.
  const proxy = {};
  for (const [prefix, key, ws] of [
    ['/api', 'proxyApi'],
    ['/identity', 'proxyIdentity'],
    ['/events', 'proxyEvents'],
    ['/notifications', 'proxyNotifications', true],
    ['/icons', 'proxyIcons'],
    ['/key-connector', 'proxyKeyConnector'],
  ]) {
    const target = envConfig.dev?.[key];
    if (target) proxy[prefix] = {target, changeOrigin: true, secure: false, ws, rewrite: (p) => p.replace(new RegExp(`^${prefix}`), '')};
  }

  return {
    cacheDir: 'node_modules/.vite-ngp',
    // webpack.base.js minifies JavaScript only (TerserPlugin is its one minimizer), and its CSS
    // ships as written. So does this build's. Vite's default, Lightning CSS, would also stop at a
    // rule Tailwind writes from libs/components' theme (`::before --tw-ring-offset-color`).
    build: {outDir: 'dist-ngp', sourcemap: true, cssMinify: false},
    define: Object.fromEntries(Object.entries(env).map(([k, v]) => [`process.env.${k}`, JSON.stringify(v)])),
    resolve: {
      // tsconfig.base.json's `paths` (@bitwarden/*), which webpack's AngularWebpackPlugin reads.
      tsconfigPaths: true,
      alias: [
        // ProvidePlugin({process: 'process/browser.js'}) and resolve.fallback.
        {find: /^process$/, replacement: require.resolve('process/browser.js')},
        {find: /^util$/, replacement: require.resolve('util/')},
        {find: /^path$/, replacement: require.resolve('path-browserify')},
        // css-loader's `~` before a package name, in the icon font and Inter's url()s.
        {find: /^~(?=[@\w])/, replacement: ''},
      ],
    },
    // The SDK's .wasm and its JavaScript have to be one module graph: pre-bundled, its
    // bitwarden_wasm_internal_bg.js would be a second copy the .wasm doesn't import.
    optimizeDeps: {exclude: ['@bitwarden/sdk-internal']},
    // tsconfig.base.json has emitDecoratorMetadata: true. Vite's per-file transform would emit
    // `design:paramtypes` naming each constructor parameter's type at runtime, and a type that's
    // an interface then survives as an import of nothing. The webpack build compiles the whole
    // program and writes `Object` for those. Nothing in the web vault reads the metadata.
    oxc: {decorator: {legacy: true, emitDecoratorMetadata: false}},
    css: {postcss: web},
    server: {proxy},
    plugins: [
      webAssets(ASSETS),
      wasmEsmIntegration(),
      {
        name: 'bitwarden:theme-head',
        // `pre`, so the build bundles the script like one written in index.html.
        transformIndexHtml: {
          order: 'pre',
          handler: () => [{tag: 'script', attrs: {type: 'module', src: '/apps/web/src/theme.ts'}, injectTo: 'head'}],
        },
      },
      ngp({
        // Not tsrs, as in the other apps' configs; see the header.
        typeChecker: 'tsgo',
        tsconfig: 'apps/web/tsconfig.build.json',
        entries: ['apps/web/src/main.ts'],
        polyfills: ['apps/web/src/polyfills.ts'],
        // Works around a plugin bug; see the header.
        hmr: false,
      }),
    ],
  };
});
