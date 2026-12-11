import MagicString from 'magic-string';
import {mergeConfig, parseSync, type Plugin, type UserConfig} from 'vite';
import {walk, type Node} from './ast-walk.js';
import {ts} from './typescript.js';

/**
 * Vite's `oxc` option. Its type leaves out `tsconfig`, which Vite hands to oxc as it is: `false`
 * keeps oxc from reading a tsconfig of its own.
 */
type OxcOptions = Exclude<UserConfig['oxc'], false | undefined> & {tsconfig?: false};

/**
 * Vite's TypeScript transform, under Vitest, set from the tsconfig the plugin compiles specs with
 * (decision 108). Vite's oxc transform otherwise reads each file's nearest `tsconfig.json`, which
 * isn't `tsconfig.spec.json`, so a spec could compile with one tsconfig and run with another's
 * class semantics:
 *
 * - `useDefineForClassFields` as TypeScript works it out: the tsconfig's own value, else true from
 *   target ES2022 on, else false. Code written for `false` reads constructor parameter properties
 *   in field initializers, which define semantics run before the constructor body, so `false`
 *   becomes oxc's `setPublicClassFields` assumption.
 * - A field without an initializer is dropped, as TypeScript does with `false`: otherwise
 *   `override value: T;` becomes a field set to undefined that hides the getter it overrides.
 * - `emitDecoratorMetadata` off, which Angular never needs and which breaks a per-file transform
 *   (Troubleshooting: decorator metadata).
 *
 * What the app's own config sets under `oxc` wins over each of these, and `oxc: false` turns the
 * lot off.
 */
export function specOxcOptions(tsconfig: string, userOxc: UserConfig['oxc']): OxcOptions | null {
  if (userOxc === false) {
    return null;
  }
  const options = ts.getParsedCommandLineOfConfigFile(tsconfig, {}, {...ts.sys, onUnRecoverableConfigFileDiagnostic: () => {}})?.options ?? {};
  const target = options.target ?? ts.ScriptTarget.ES5;
  const defineFields = options.useDefineForClassFields ?? target >= ts.ScriptTarget.ES2022;
  const ours: OxcOptions = {
    tsconfig: false,
    typescript: {removeClassFieldsWithoutInitializer: true, onlyRemoveTypeImports: options.verbatimModuleSyntax === true},
    decorator: {legacy: options.experimentalDecorators !== false, emitDecoratorMetadata: false},
    ...(defineFields ? {} : {assumptions: {setPublicClassFields: true}}),
  };
  return mergeConfig(ours, userOxc ?? {}) as OxcOptions;
}

/**
 * With assignment semantics oxc writes `static ɵfac = …` as `static { this.ɵfac = …; }`. When a
 * spec overrides the parent class, `TestBed.overrideComponent` gives the parent an `ɵfac` getter
 * with no setter, and the child's assignment throws. This turns each static block whose only
 * statement assigns one of Angular's `ɵ` statics back into a static field, which defines its own
 * property, as ngp wrote it.
 */
export function angularStaticsAsFields(code: string, file: string): {code: string; map: ReturnType<MagicString['generateMap']>} | null {
  if (!/static\s*\{\s*this\.(?:ɵ|\\u0275)/.test(code)) {
    return null;
  }
  const {program, errors} = parseSync(file, code, {lang: 'js', sourceType: 'module'});
  if (errors.length > 0) {
    return null;
  }
  const s = new MagicString(code);
  walk(program, (node) => {
    if (node.type !== 'StaticBlock' || node['body'].length !== 1) {
      return;
    }
    const statement = node['body'][0];
    const assignment = statement.type === 'ExpressionStatement' ? statement['expression'] : null;
    const target = assignment?.type === 'AssignmentExpression' && assignment['operator'] === '=' ? assignment['left'] : null;
    if (target?.type !== 'MemberExpression' || target['computed'] || target['object'].type !== 'ThisExpression' || !/^ɵ/.test(target['property'].name)) {
      return;
    }
    // `static { this.ɵfac = <expr>; }` → `static ɵfac = <expr>;`, the expression kept in place.
    s.overwrite(node.start, assignment['right'].start, `static ${target['property'].name} = `);
    s.overwrite(assignment['right'].end, node.end, ';');
  });
  if (!s.hasChanged()) {
    return null;
  }
  return {code: s.toString(), map: s.generateMap({hires: 'boundary', source: file, includeContent: true})};
}

/** `angularStaticsAsFields` after Vite's oxc transform, for the app's own modules under Vitest. */
export function angularStaticsPlugin(): Plugin {
  return {
    name: 'vite-plugin-ngp:angular-statics',
    enforce: 'post',
    transform: {
      filter: {id: {include: /\.[cm]?ts(?:$|\?)/, exclude: [/\.d\.[cm]?ts/, /\/node_modules\//]}, code: /static\s*\{/},
      handler(code, id) {
        return angularStaticsAsFields(code, id.replace(/[?#].*$/, ''));
      },
    },
  };
}
