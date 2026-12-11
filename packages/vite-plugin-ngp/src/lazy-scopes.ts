import MagicString from 'magic-string';
import {parseSync, type Plugin} from 'vite';
import {walk, type Node} from './ast-walk.js';

/** The call's name, as written or with `ɵ` escaped: oxc hands the decoded name either way. */
const SCOPE_CALL = 'ɵɵsetNgModuleScope';
const MENTIONS_SCOPE_CALL = /(?:ɵ|\\u0275)(?:ɵ|\\u0275)setNgModuleScope/;

/**
 * Under `test.jitCompat`, an NgModule's file calls `ɵɵsetNgModuleScope(M, {declarations: [...],
 * imports: [...], exports: [...]})` as it loads, and each array is read right then. An NgModule in
 * an import cycle names a class whose module hasn't run yet, and the spec fails with
 * `Cannot access 'X' before initialization`. JIT read the decorator only when TestBed compiled,
 * and a production build drops the call, so neither saw the cycle. Angular's runtime also takes
 * each list as a function (`() => [...]`), which it calls only when TestBed asks for the scope.
 * This wraps every array literal in the call's second argument that way (decision 107).
 */
export function lazyNgModuleScopes(code: string, file: string): {code: string; map: ReturnType<MagicString['generateMap']>} | null {
  if (!MENTIONS_SCOPE_CALL.test(code)) {
    return null;
  }
  const {program, errors} = parseSync(file, code, {lang: /\.[cm]?ts$/.test(file) ? 'ts' : 'js', sourceType: 'module'});
  if (errors.length > 0) {
    return null;
  }
  const s = new MagicString(code);
  walk(program, (node) => {
    if (node.type !== 'CallExpression' || calleeName(node['callee']) !== SCOPE_CALL) {
      return;
    }
    const scope = unwrap(node['arguments'][1] ?? {type: ''});
    if (scope.type !== 'ObjectExpression') {
      return;
    }
    for (const property of scope['properties'] as Node[]) {
      const value = property.type === 'Property' ? unwrap(property['value']) : null;
      if (value?.type === 'ArrayExpression') {
        s.prependLeft(value.start, '() => ');
      }
    }
  });
  if (!s.hasChanged()) {
    return null;
  }
  return {code: s.toString(), map: s.generateMap({hires: 'boundary', source: file, includeContent: true})};
}

/** The Vite side of `lazyNgModuleScopes`, for the app's own modules, after ngp compiled them. */
export function lazyScopesPlugin(): Plugin {
  return {
    name: 'vite-plugin-ngp:lazy-scopes',
    // Placed right after the compiler plugin, so it sees ngp's output before Vite strips types.
    enforce: 'pre',
    transform: {
      filter: {id: {include: /\.[cm]?ts(?:$|\?)/, exclude: [/\.d\.[cm]?ts/, /\/node_modules\//]}, code: MENTIONS_SCOPE_CALL},
      handler(code, id) {
        return lazyNgModuleScopes(code, id.replace(/[?#].*$/, ''));
      },
    },
  };
}

function calleeName(callee: Node): string | undefined {
  const node = unwrap(callee);
  if (node.type === 'Identifier') {
    return node['name'];
  }
  if (node.type === 'MemberExpression' && !node['computed']) {
    return node['property']?.name;
  }
  return undefined;
}

function unwrap(node: Node): Node {
  while (node.type === 'ParenthesizedExpression' || node.type === 'TSAsExpression' || node.type === 'TSNonNullExpression') {
    node = node['expression'];
  }
  return node;
}
