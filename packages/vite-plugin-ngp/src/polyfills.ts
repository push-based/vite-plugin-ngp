import * as fs from 'node:fs';
import * as path from 'node:path';
import remapping from '@jridgewell/remapping';
import MagicString from 'magic-string';
import {parseSync, type Plugin, type ResolvedConfig} from 'vite';
import {walk, type Node} from './ast-walk.js';

type SourceMapInput = {mappings: string};

/**
 * Whether the app runs on zone.js, decided the way @angular/build's `isZonelessApp` decides it:
 * `zone.js` in the polyfills, or any polyfill that's a file, since a file might import zone.js.
 */
export function usesZone(polyfills: string[]): boolean {
  return polyfills.some((p) => p === 'zone.js' || /\.[mc]?[jt]s$/.test(p));
}

/**
 * The imports to put in front of each entry module, for one kind of environment. Browsers get every
 * polyfill. Servers get only what the CLI gives its server bundle: `zone.js/node` in place of
 * `zone.js`, and `@angular/localize/init`.
 */
export function polyfillImports(polyfills: string[], root: string, consumer: 'client' | 'server'): string[] {
  const specifiers =
    consumer === 'client'
      ? polyfills
      : polyfills.flatMap((p) => (p === 'zone.js' ? ['zone.js/node'] : p.startsWith('@angular/localize') ? ['@angular/localize/init'] : []));
  return specifiers.map((p) => {
    // A path to a file in the project, like the CLI's `src/polyfills.ts`.
    const file = path.resolve(root, p);
    return path.extname(p) && fs.existsSync(file) ? file.split(path.sep).join('/') : p;
  });
}

/**
 * Imports the polyfills at the top of each entry module, so they run before anything the entry
 * imports, @angular/core included. The CLI builds them into a separate bundle that index.html loads
 * first. Here they're the entry's first imports, which runs them first in dev, in the build and on
 * the server alike.
 */
export function polyfillsPlugin(polyfills: string[], entries: () => string[]): Plugin {
  let root = process.cwd();
  return {
    name: 'vite-plugin-ngp:polyfills',
    enforce: 'pre',
    configResolved(config) {
      root = config.root;
    },
    transform: {
      filter: {id: /\.[cm]?[jt]s(?:$|\?)/},
      handler(code, id) {
        if (!entries().includes(id.replace(/[?#].*$/, ''))) {
          return null;
        }
        const imports = polyfillImports(polyfills, root, this.environment.config.consumer);
        if (imports.length === 0) {
          return null;
        }
        const s = new MagicString(code);
        s.prepend(imports.map((i) => `import ${JSON.stringify(i)};\n`).join(''));
        return {code: s.toString(), map: s.generateMap({hires: 'boundary', source: id, includeContent: true})};
      },
    },
  };
}

/**
 * Rewrites async functions into generators for zone.js apps. zone.js patches `Promise`, but
 * `await` on a native async function bypasses it, so Angular never learns that the code after an
 * `await` ran: no change detection in the browser, and a server render that finishes before the
 * data arrives. The CLI turns off esbuild's `async-await` support for zone apps. This does the
 * same with esbuild, and only that: Rolldown's own lowering can only target a whole ES version,
 * which would also rewrite optional chaining, spread and class fields.
 *
 * Builds lower each output chunk once. The dev server and Vitest lower each module as it's served,
 * the pre-bundled dependencies included. `active` decides, once Vite's config is resolved, whether
 * to lower at all: under Vitest the plugin also lowers when the spec tsconfig targets below ES2017,
 * as the specs' own TypeScript did under Jest or Karma.
 */
export function zoneAsyncPlugin(active: (config: ResolvedConfig) => boolean = () => true): Plugin {
  const lower = async (code: string, file: string, sourcemap: boolean, hoistable: boolean) => {
    const esbuild = await import('esbuild');
    const result = await esbuild.transform(code, {
      loader: 'js',
      sourcefile: file,
      sourcemap: sourcemap ? 'external' : false,
      // Same as @angular/build's getFeatureSupport(false). The second line works around an esbuild
      // minifier bug with downleveled for-await at es2019+ targets.
      supported: {'async-await': false, 'optional-catch-binding': false},
    });
    const map = sourcemap ? (JSON.parse(result.map) as SourceMapInput) : null;
    const hoisted = hoistable ? hoistHelpers(result.code, file) : null;
    if (!hoisted) {
      return {code: result.code, map};
    }
    return {code: hoisted.toString(), map: map && (JSON.parse(remapping([hoisted.generateMap({hires: 'boundary', source: file}) as never, map as never], () => null).toString()) as SourceMapInput)};
  };
  let build = false;
  let enabled = true;
  return {
    name: 'vite-plugin-ngp:zone-async',
    enforce: 'post',
    configResolved(config) {
      build = config.command === 'build';
      enabled = active(config);
    },
    transform: {
      filter: {id: {exclude: [/^\0/, /^\/@vite\//, /\.(css|html|json|wasm)(?:$|\?)/]}, code: /\basync\b/},
      handler(code, id) {
        return build || !enabled ? null : lower(code, id, true, true);
      },
    },
    renderChunk: {
      filter: {code: /\basync\b/},
      handler(code, chunk) {
        return enabled ? lower(code, chunk.fileName, !!this.environment.config.build.sourcemap, false) : null;
      },
    },
  };
}

/**
 * esbuild declares its helpers, `__async` and the rest, as `var __async = (...) => {...}` at the
 * top of the module. Vitest hoists `vi.mock(path, factory)` above the module's imports and runs the
 * factory while they load, before the helpers' `var` statements have run, so a factory that was an
 * `async` function threw `__async is not a function`. A function declaration is defined before any
 * statement runs, wherever Vitest moves the call, so each helper becomes one. Null when there's
 * nothing to rewrite.
 */
export function hoistHelpers(code: string, file: string): MagicString | null {
  if (!code.startsWith('var __')) {
    return null;
  }
  const {program, errors} = parseSync(file, code, {lang: 'js', sourceType: 'module'});
  if (errors.length > 0) {
    return null;
  }
  const s = new MagicString(code);
  // Only the helpers esbuild put first: they stop at the module's own first statement.
  for (const statement of program.body as Node[]) {
    const declarator = statement.type === 'VariableDeclaration' && statement['kind'] === 'var' && statement['declarations'].length === 1 ? statement['declarations'][0] : null;
    const name: string | undefined = declarator?.id.type === 'Identifier' ? declarator.id.name : undefined;
    if (!name?.startsWith('__')) {
      break;
    }
    const init: Node | null = declarator.init;
    if (init?.type === 'FunctionExpression' && !init['id'] && !init['async'] && !init['generator']) {
      s.overwrite(statement.start, init.start + 'function'.length, `function ${name}`);
      s.remove(init.end, statement.end);
    } else if (init?.type === 'ArrowFunctionExpression' && !init['async'] && !usesOwnThis(init['body'])) {
      const params = code.slice(init.start, init['body'].start).replace(/\s*=>\s*$/, '');
      const body: Node = init['body'];
      s.overwrite(statement.start, body.start, `function ${name}${params.startsWith('(') ? params : `(${params})`} `);
      if (body.type === 'BlockStatement') {
        s.remove(body.end, statement.end);
      } else {
        s.appendLeft(body.start, '{ return ');
        s.overwrite(body.end, statement.end, '; }');
      }
    }
  }
  return s.hasChanged() ? s : null;
}

/** Whether an arrow's body reads `this` or `arguments`, which a function declaration would rebind. */
function usesOwnThis(body: Node): boolean {
  let uses = false;
  walk(body, (node) => {
    uses ||= node.type === 'ThisExpression' || (node.type === 'Identifier' && node['name'] === 'arguments');
  });
  return uses;
}
