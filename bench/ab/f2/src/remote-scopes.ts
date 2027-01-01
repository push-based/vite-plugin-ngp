import type {Reference, ScopeDeclaration} from './ngp-api.js';
import {seeTroubleshooting} from './troubleshooting.js';

/**
 * In the dev server with HMR, a component that an NgModule declares gets its scope from the
 * NgModule's file.
 *
 * For HMR ngp compiles a component as ngtsc does: `dependencies` lists every directive and pipe in
 * the component's compilation scope, used by its template or not, with an import of each one's
 * file. An update replaces the template only, and Angular keeps an NgModule component's directives
 * across updates (`mergeWithExistingDefinition`), so whatever an edit may come to use has to be
 * there from the first load. For a component an NgModule declares, the scope is the module's: its
 * other declarations, and everything the modules it imports export. So the components of one
 * module all import each other. ngtsc never emits that: an import that would close a cycle is left
 * out, and the NgModule's file sets the component's scope with `ɵɵsetComponentScope` instead
 * ("remote scoping"). ngp does the same, but only across a chunk of files compiled together, and
 * the plugin compiles one file at a time.
 *
 * The dev server runs native ES modules, where a cycle isn't harmless. With `a.ts` and `b.ts`
 * importing each other, whichever is asked for first runs second, and the other reads its class
 * before the class exists: "Cannot access 'AComponent' before initialization" (#198). Reading the
 * dependencies lazily isn't enough. The same imports close cycles through code that runs while a
 * module loads, such as `class Sub extends Base` where `base.ts` now imports `sub.ts` for being
 * in its scope.
 *
 * So with HMR every NgModule-declared component is remote-scoped: ngp compiles it without
 * `dependencies` and without the imports, and the code below goes at the end of the NgModule's
 * file. One list of directives and one of pipes serve every component of the module, since they
 * share one scope, where ngtsc repeats both for each component. A module of 300 components that
 * each see 300 declarations gets about 600 references in place of 90,000.
 *
 * The cost: a component rendered before anything has imported its NgModule's file has no scope
 * yet, and renders its own elements only. ngtsc's output has the same gap for every component it
 * remote-scopes, and Angular says nothing when it happens. So the component's own file first gives
 * it a scope that warns in the console when a render reads it, and the NgModule's file replaces it.
 */

/** `<file>#<Class>`: how ngp names a class in `remoteScopedClasses`. `file` is as the analyzer reports it. */
export function classKey(file: string, className: string): string {
  return `${file}#${className}`;
}

export interface ModuleScope {
  /** The NgModule's declarations, as its file names them. */
  declarations: Reference[];
  /** The compilation scope of the components it declares: any one's `resolvedDeclarations`. */
  scope: ScopeDeclaration[];
}

/**
 * A class that has a compiled component definition of its own. One Angular compiles in the browser
 * (`jit: true`) has a getter in `ɵcmp` instead, which works out its own scope, and reading it here
 * would compile the class early. A directive or a pipe has no `ɵcmp` at all.
 */
const IS_COMPILED_COMPONENT = "Object.getOwnPropertyDescriptor(ɵngpType, 'ɵcmp')?.value";

/** What the console says when a component renders before its NgModule's file has run. */
const NO_SCOPE =
  " rendered before the file of the NgModule that declares it was loaded, so its template can't use the module's components, directives and pipes." +
  seeTroubleshooting('ngmodule-not-loaded');

/**
 * The code to append to a file's compiled output for remote scoping, or an empty string.
 * `components` are the file's own components that an NgModule declares, by class name: each gets
 * a scope that is empty and warns when a render reads it. `modules` are the file's NgModules that
 * declare a component: each gives its components the module's scope, which replaces the warning,
 * also when the NgModule and the component share a file.
 *
 * The code runs after everything else in the file, and its imports are hoisted like any others,
 * so they can stand at the end, where they move no line of ngp's source map. Its own names start
 * with `ɵngp`, so none can hide a class the lists name.
 *
 * The lists are functions, which Angular calls when a component first renders: a class in a
 * module that hasn't finished loading is fine by then. Which declarations are components is
 * decided as the code runs, so the module's file doesn't have to compile again when a declaration
 * becomes a component or stops being one.
 */
export function setScopesCode(components: string[], modules: ModuleScope[]): string {
  if (components.length === 0 && modules.length === 0) {
    return '';
  }
  /** A namespace import for each module specifier a reference needs. */
  const namespaces = new Map<string, string>();
  // As ngp's `refToExpression`: the file's own binding if it has one, else an import.
  const expression = (ref: Reference): string | undefined => {
    if (ref.localAlias) {
      return ref.localAlias;
    }
    if (!ref.consumerImport) {
      return ref.typecheckImport?.symbol;
    }
    const {specifier, symbol} = ref.consumerImport;
    let namespace = namespaces.get(specifier);
    if (!namespace) {
      namespace = `ɵngpScope${namespaces.size}`;
      namespaces.set(specifier, namespace);
    }
    return `${namespace}.${symbol}`;
  };
  const list = (refs: (Reference | undefined)[]) =>
    refs
      .map((ref) => ref && expression(ref))
      .filter((e) => e !== undefined)
      .join(', ');

  const blocks = modules.map(({declarations, scope}) => {
    const directives = scope.filter((d) => d.declarationType === 'component' || d.declarationType === 'directive');
    // Templates find a pipe by name, and the last declaration of a name wins, as in ngp.
    const pipes = new Map<string, ScopeDeclaration>();
    for (const declaration of scope) {
      if (declaration.declarationType === 'pipe' && declaration.pipeName) {
        pipes.set(declaration.pipeName, declaration);
      }
    }
    return [
      '{',
      `  const ɵngpDirectives = () => [${list(directives.map((d) => d.refInDeclaringModule))}];`,
      `  const ɵngpPipes = () => [${list([...pipes.values()].map((d) => d.refInDeclaringModule))}];`,
      `  for (const ɵngpType of [${list(declarations)}]) {`,
      `    if (${IS_COMPILED_COMPONENT}) ɵngpSetComponentScope(ɵngpType, ɵngpDirectives, ɵngpPipes);`,
      '  }',
      '}',
    ].join('\n');
  });
  if (components.length > 0) {
    blocks.unshift(
      [
        `for (const ɵngpType of [${components.join(', ')}]) {`,
        `  if (${IS_COMPILED_COMPONENT}) ɵngpSetComponentScope(ɵngpType, () => (console.warn('[vite-plugin-ngp] ' + ɵngpType.name + ${JSON.stringify(NO_SCOPE)}), []), []);`,
        '}',
      ].join('\n'),
    );
  }
  const imports = [
    `import {ɵɵsetComponentScope as ɵngpSetComponentScope} from '@angular/core';`,
    ...Array.from(namespaces, ([specifier, namespace]) => `import * as ${namespace} from ${JSON.stringify(specifier)};`),
  ];
  return `\n${imports.join('\n')}\n${blocks.join('\n')}\n`;
}
