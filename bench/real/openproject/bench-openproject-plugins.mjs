// The Vite side of OpenProject's esbuild/plugins.ts, and of the way Rails links its frontend in
// development. Nothing here is bench-specific; vite.config.ngp.mjs uses all three.

import * as fs from 'node:fs';
import * as path from 'node:path';

/**
 * Rails pages link the frontend by fixed names in development (FrontendAssetHelper):
 * `polyfills.js` and `main.js` as module scripts, `styles.css` and `spot.css` as stylesheets,
 * all under the dev server's `/assets/frontend/`. `ng serve` answers those names because its
 * bundles are called that. This answers them from Vite's dev server:
 *
 * - main.js imports Vite's client, for HMR, and the entry module.
 * - polyfills.js is empty: vite-plugin-ngp's `polyfills` option already imports them at the top
 *   of the entry, so they still run first.
 * - each stylesheet is a list of `@import`s of the files angular.json bundles under that name.
 *   The browser asks for each with `Accept: text/css`, so Vite answers compiled CSS, Sass included.
 *
 * `bundles` maps each name to its files, relative to Vite's root; `main` is the entry module.
 */
export function railsDevAssets({main, ...stylesheets}) {
  let base = '/';
  return {
    name: 'openproject:rails-dev-assets',
    apply: 'serve',
    configResolved(config) {
      base = config.base;
    },
    configureServer(server) {
      const answers = {
        'main.js': ['text/javascript', `import '${base}@vite/client';\nimport '${base}${main}';\n`],
        'polyfills.js': ['text/javascript', '// vite-plugin-ngp imports the polyfills at the top of main.js.\nexport {};\n'],
      };
      for (const [name, files] of Object.entries(stylesheets)) {
        answers[`${name}.css`] = ['text/css', files.map((f) => `@import url("${base}${f}");\n`).join('')];
      }
      server.middlewares.use((req, res, next) => {
        const url = new URL(req.url, 'http://localhost').pathname;
        const answer = url.startsWith(base) && answers[url.slice(base.length)];
        if (!answer) return next();
        res.setHeader('content-type', answer[0]);
        res.setHeader('cache-control', 'no-cache');
        res.end(answer[1]);
      });
    },
  };
}

/**
 * esbuild/plugins.ts's jquery-injection plugin, for Vite and Rolldown: `core-vendor/enjoyhint` and
 * `tablesorter` are legacy jQuery plugins that expect a global jQuery while they load. Each import
 * gets the plugin's code wrapped in a module that puts the app's ESM jQuery on `window` first and
 * takes it off afterwards, the same wrapper the esbuild plugin writes.
 */
export function jqueryLegacyPlugins({root}) {
  const FILES = {
    tablesorter: path.join(root, 'node_modules/tablesorter/dist/js/jquery.tablesorter.combined.js'),
    'core-vendor/enjoyhint': path.join(root, 'src/vendor/enjoyhint.js'),
  };
  const PREFIX = '\0jquery-wrapper:';
  return {
    name: 'openproject:jquery-injection',
    enforce: 'pre',
    resolveId(id) {
      // The tsconfig alias turns core-vendor/enjoyhint into a path before this hook sees it.
      if (id === FILES['core-vendor/enjoyhint'] || id === FILES['core-vendor/enjoyhint'].replace(/\.js$/, '')) return PREFIX + 'core-vendor/enjoyhint';
      if (id in FILES) return PREFIX + id;
      return null;
    },
    load(id) {
      if (!id.startsWith(PREFIX)) return null;
      const file = FILES[id.slice(PREFIX.length)];
      this.addWatchFile(file);
      const contents = fs.readFileSync(file, 'utf8');
      return `
import jQuery from 'jquery';
import 'jquery-migrate';

const previousJQuery = window.jQuery;
const previousDollar = window.$;
const hadPreviousJQuery = 'jQuery' in window;
const hadPreviousDollar = '$' in window;

// Legacy jQuery plugins expect global jQuery while they load.
window.jQuery = jQuery;
window.$ = jQuery;

const define = undefined;
const module = undefined;
const exports = undefined;

${contents}

if (hadPreviousJQuery) {
  window.jQuery = previousJQuery;
} else {
  delete window.jQuery;
}

if (hadPreviousDollar) {
  window.$ = previousDollar;
} else {
  delete window.$;
}
`;
    },
  };
}

/**
 * src/stimulus/controllers/op-application.controller.ts loads Stimulus controllers on demand with
 * `import(\`./dynamic/${path}.controller.ts\`)`, where `path` has a slash for a controller in a
 * subfolder (`menus--main-toggle` is dynamic/menus/main-toggle.controller.ts). esbuild's glob
 * matches across folders; Vite's dynamic-import-vars matches one level, so every controller in a
 * subfolder would fail to load. This rewrites that one import to a lookup in
 * `import.meta.glob('./dynamic/**\/*.controller.ts')`, which Vite turns into one lazy chunk per
 * controller, as esbuild does.
 */
export function stimulusDynamicControllers() {
  const FILE = /\/src\/stimulus\/controllers\/op-application\.controller\.ts$/;
  const IMPORT = 'import(`./dynamic/${path}.controller.ts`)';
  return {
    name: 'openproject:stimulus-dynamic-controllers',
    enforce: 'pre',
    transform(code, id) {
      if (!FILE.test(id.split('?')[0])) return null;
      if (!code.includes(IMPORT)) this.error(`${id} no longer contains ${IMPORT}`);
      const lookup =
        '((import.meta.glob("./dynamic/**/*.controller.ts"))[`./dynamic/${path}.controller.ts`]' +
        ' ?? (() => Promise.reject(new Error(`No dynamic controller ./dynamic/${path}.controller.ts`))))()';
      return {code: code.replace(IMPORT, lookup), map: null};
    },
  };
}

/**
 * A workaround for vite-plugin-ngp's dev server, not part of esbuild/plugins.ts. For a component
 * declared in an NgModule, ngp writes the module's whole compilation scope into the component's
 * definition as `dependencies: [i1.A, i2.B, ...]`, with an `import * as iN` of each, where ngc
 * lists only what the template uses and moves the scope into the NgModule file when it would
 * close a cycle. The extra imports close cycles between the components of one NgModule: a base
 * component imports every subclass its NgModule declares (OpAutocompleterComponent imports 15),
 * and each subclass imports its base to extend it. A bundle orders that, but the dev server runs
 * native ES modules: whichever runs first reads a class the other hasn't defined, and the page
 * stops with "Cannot access 'X' before initialization".
 *
 * In the dev server only, this
 * - wraps each `dependencies` array in a function, which Angular reads when the component first
 *   renders (ngc writes that form itself for forward references);
 * - replaces each `import * as iN` of an app file that only those arrays (and ngp's HMR hook) use
 *   with an object that looks the name up when it's read, so the import, and the cycle, go away;
 * - has every app module record its exports, which is where those lookups find them.
 * The NgModule files still import every declaration, so by the time a component renders, every
 * module its scope names has run and recorded its exports.
 */
export function lazyComponentDependencies() {
  const DEFINE = /(?:ɵɵ|\\u0275\\u0275)defineComponent\(\{/g;
  const OPEN = 'dependencies: [';
  const isApp = (id) => /\.tsx?$/.test(id.split('?')[0]) && !id.includes('/node_modules/');
  const registry = (id) => `globalThis.__openprojectExports?.get(${JSON.stringify(id.split('?')[0])})`;
  const closing = (code, from, open, close) => {
    let depth = 0;
    for (let i = from; i < code.length; i++) {
      if (code[i] === open) depth++;
      else if (code[i] === close && --depth === 0) return i + 1;
    }
    return code.length;
  };
  return {
    name: 'openproject:lazy-component-dependencies',
    apply: 'serve',
    enforce: 'post',
    async transform(code, id) {
      if (!isApp(id)) return null;
      let out = code;
      // Every app module records its exports, read through getters so nothing is read early.
      const names = new Set();
      for (const m of code.matchAll(/^export (?:abstract )?(?:class|function\*?|let|const|var) (?!extends\b)([\w$]+)/gm)) names.add(m[1]);
      for (const m of code.matchAll(/^export \{([^}]*)\}(?!\s*from)/gm)) {
        for (const part of m[1].split(',')) {
          const [local, exported = local] = part.trim().split(/\s+as\s+/);
          if (local) names.add(`${exported}:${local}`);
        }
      }
      if (names.size > 0) {
        const getters = [...names].map((n) => {
          const [exported, local = exported] = n.split(':');
          return `get ${JSON.stringify(exported)}() { return ${local}; }`;
        });
        out += `\n(globalThis.__openprojectExports ??= new Map()).set(${JSON.stringify(id.split('?')[0])}, {${getters.join(', ')}});\n`;
      }

      const ranges = [];
      for (const m of code.matchAll(DEFINE)) {
        const at = code.indexOf(OPEN, m.index);
        if (at < 0 || (ranges.length && at < ranges.at(-1)[1])) continue;
        ranges.push([at, closing(code, at + OPEN.length - 1, '[', ']')]);
      }
      if (ranges.length === 0) return out === code ? null : {code: out, map: null};
      // The HMR hook ngp adds passes every namespace to ɵɵreplaceMetadata, in a callback that runs
      // after an import() settles; reading a name there is as late as reading it on render.
      const late = [...ranges];
      for (const m of code.matchAll(/ɵɵreplaceMetadata\(/g)) late.push([m.index, closing(code, m.index + m[0].length - 1, '(', ')')]);
      const inside = (i) => late.some(([a, b]) => i >= a && i < b);

      const replacements = [];
      for (const m of code.matchAll(/^import \* as (i\d+) from "([^"]+)";$/gm)) {
        const uses = [...code.matchAll(new RegExp(`\\b${m[1]}\\b`, 'g'))].filter((u) => u.index !== m.index + 'import * as '.length);
        if (uses.length === 0 || !uses.every((u) => inside(u.index))) continue;
        const resolved = await this.resolve(m[2], id);
        if (!resolved || !isApp(resolved.id)) continue;
        replacements.push([m[0], `const ${m[1]} = new Proxy({}, {get: (_, name) => ${registry(resolved.id)}?.[name]});`]);
      }
      let result = '';
      let from = 0;
      for (const [a] of ranges) {
        result += `${out.slice(from, a)}dependencies: () => [`;
        from = a + OPEN.length;
      }
      result += out.slice(from);
      for (const [stmt, replacement] of replacements) result = result.replace(stmt, replacement);
      return {code: result, map: null};
    },
  };
}

/**
 * A workaround for vite-plugin-ngp's dev server, not part of esbuild/plugins.ts. In dev the plugin
 * links each component stylesheet by a bare name (`card.ngp-1a2b3c4d.sass`), which the browser
 * resolves against the page's URL. That works when Vite serves the page. A Rails page lives at
 * /projects/... or /my/page, outside Vite's base, so the request goes to Rails, or here to the
 * stub, and every component renders unstyled with a 404 in the console. This puts Vite's origin
 * and base in front of each name; the plugin finds the stylesheet by its name under any
 * directory, so nothing else changes. The plugin serves a template edit's update module
 * (`/@ng/component?c=...`) from its own middleware, past every transform, so the names in it are
 * rewritten on the way out.
 */
export function absoluteComponentStylesheets() {
  const NAME = /(["'])([^"'/\\]+\.ngp-[0-9a-f]{8}\.\w+)\1/g;
  let prefix = '/';
  const absolute = (code) => code.replace(NAME, (_, q, name) => `${q}${prefix}${name}${q}`);
  return {
    name: 'openproject:absolute-component-stylesheets',
    apply: 'serve',
    enforce: 'post',
    configResolved(config) {
      prefix = (config.server.origin ?? '') + config.base;
    },
    // Before vite-plugin-ngp's own middleware, which answers these requests.
    configureServer: {
      order: 'pre',
      handler(server) {
        server.middlewares.use((req, res, next) => {
          if (req.url?.includes('/@ng/component')) {
            const end = res.end.bind(res);
            res.end = (chunk, ...rest) => end(typeof chunk === 'string' ? absolute(chunk) : chunk, ...rest);
          }
          next();
        });
      },
    },
    transform(code, id) {
      if (!/\.ts$/.test(id.split('?')[0]) || !code.includes('ExternalStylesFeature')) return null;
      return {code: absolute(code), map: null};
    },
  };
}

/**
 * The runtime half of ng-dynamic-component.ngp.d.ts (see there). With that file, ngp finds
 * DynamicModule's directives in the package's per-file declarations, and imports each one from
 * its declaration file, such as node_modules/ng-dynamic-component/lib/dynamic-io/dynamic-io.directive,
 * where ngc imports it from `ng-dynamic-component`. There is no JavaScript at those paths: the
 * package ships one bundle. This resolves them to the package, which exports every one of them.
 */
export function ngDynamicComponentDeclarations() {
  const LIB = /(?:^|\/)node_modules\/ng-dynamic-component\/lib\//;
  return {
    name: 'openproject:ng-dynamic-component-declarations',
    enforce: 'pre',
    resolveId(source, importer) {
      if (!LIB.test(source)) return null;
      return this.resolve('ng-dynamic-component', importer, {skipSelf: true});
    },
  };
}
