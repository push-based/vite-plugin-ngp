import type {ESTree} from 'vite';
import {parseSync} from './parse-sync.js';

/**
 * Decorator fields whose edits a component update module can apply in place. The CLI also accepts
 * `templateUrl`, `styleUrl` and `styleUrls` here. This plugin doesn't yet, because pointing a
 * component at a different file hasn't been tested with ngp's analyzer.
 */
const HMR_FIELDS = new Set(['template', 'styles']);

/**
 * Compares a `.ts` file before and after an edit, and decides whether the components it declares
 * can be updated in place. Resolves to the names of the component classes whose inline `template`
 * or `styles` changed, or to null when anything else changed, which needs a page reload.
 *
 * `analyzeFileUpdates` in @angular/build (`hmr-candidates.ts`) with the same rules: the files must
 * have the same top-level statements, and every statement must be textually identical, leading
 * comments included, except inside the single decorator of a component class. There, only the
 * values of `template` and `styles` may differ, and adding or removing either counts as a change.
 * An empty list means nothing a component depends on changed: only trailing trivia did. Unlike the
 * CLI's, it lets a class with several decorators be when the edit didn't touch it, and it parses
 * with Vite's parser: loading TypeScript for this took 70 ms of the first edit, and 50 MB.
 *
 * It goes by the decorator's shape alone, so a class it names may not be a component: the caller
 * checks that with the analyzer, and reloads the page if one isn't.
 */
export function hmrCandidates(
  fileName: string,
  stale: string,
  updated: string,
): string[] | null {
  const staleStatements = statementsOf(fileName, stale);
  const updatedStatements = statementsOf(fileName, updated);
  if (!staleStatements || !updatedStatements || staleStatements.length !== updatedStatements.length) {
    return null;
  }
  const candidates: string[] = [];
  for (let i = 0; i < updatedStatements.length; i++) {
    const [before, after] = [staleStatements[i]!, updatedStatements[i]!];
    if (before.text === after.text) {
      continue;
    }
    const name = after.class?.name;
    // The class itself: name, heritage, modifiers and members.
    if (!name || before.class?.name !== name || before.class.shape !== after.class!.shape) {
      return null;
    }
    const [fieldsBefore, fieldsAfter] = [before.class.fields, after.class!.fields];
    const change = fieldsBefore && fieldsAfter ? compareFields(fieldsBefore, fieldsAfter) : 'unsupported';
    if (change === 'unsupported') {
      return null;
    }
    if (change === 'changed') {
      candidates.push(name);
    }
  }
  return candidates;
}

/** A property of the decorator's object literal, and the source text of its value. */
type Field = {name: string; value: string};

interface Statement {
  /** With the comments before it. */
  text: string;
  class: {
    name: string;
    /** Everything that has to stay the same, as text: modifiers, heritage, members, and what the decorator calls. */
    shape: string;
    /** Null unless the class has exactly one decorator, called with one object literal of plain properties. */
    fields: Field[] | null;
  } | null;
}

/** Null for a file that doesn't parse. */
function statementsOf(fileName: string, text: string): Statement[] | null {
  const {program, errors} = parseSync(fileName, text, {lang: 'ts', sourceType: 'module', preserveParens: true});
  if (errors.length > 0) {
    return null;
  }
  let end = 0;
  return program.body.map((node) => {
    const start = end;
    end = node.end;
    const declaration = node.type === 'ExportNamedDeclaration' || node.type === 'ExportDefaultDeclaration' ? node.declaration : node;
    const cls = declaration?.type === 'ClassDeclaration' && declaration.id ? declaration : null;
    return {text: text.slice(start, end), class: cls && describeClass(node.type, cls, text)};
  });
}

function describeClass(exported: string, cls: ESTree.Class, text: string): Statement['class'] {
  const members = cls.body.body;
  const call = cls.decorators.length === 1 ? cls.decorators[0]!.expression : undefined;
  const literal = call?.type === 'CallExpression' && call.arguments.length === 1 ? call.arguments[0]! : undefined;
  const name = cls.id!.name;
  return {
    name,
    shape: JSON.stringify([
      exported,
      cls.abstract,
      cls.declare,
      text.slice((cls.typeParameters ?? cls.id!).end, cls.body.start).trimEnd(),
      text.slice(cls.body.start, members.at(-1)?.end ?? cls.body.start),
      call?.type === 'CallExpression' ? text.slice(cls.decorators[0]!.start, call.callee.end) : null,
    ]),
    fields: literal?.type === 'ObjectExpression' ? fieldsOf(literal, text) : null,
  };
}

function fieldsOf(literal: ESTree.ObjectExpression, text: string): Field[] | null {
  const fields: Field[] = [];
  for (const property of literal.properties) {
    // Shorthand, spread, methods and computed names hide what the value is.
    if (property.type !== 'Property' || property.kind !== 'init' || property.method || property.shorthand || property.computed) {
      return null;
    }
    const {key} = property;
    const name = key.type === 'Identifier' ? key.name : key.type === 'Literal' ? String(key.value) : null;
    if (name === null) {
      return null;
    }
    fields.push({name, value: text.slice(key.end, property.value.end)});
  }
  return fields;
}

/**
 * 'changed' when a `template` or `styles` value was edited, added or removed, 'unchanged' when
 * nothing was, and 'unsupported' when any other field changed, moved, or was added or removed.
 */
function compareFields(before: Field[], after: Field[]): 'changed' | 'unchanged' | 'unsupported' {
  const others = (fields: Field[]) => JSON.stringify(fields.filter((field) => !HMR_FIELDS.has(field.name)));
  if (others(before) !== others(after)) {
    return 'unsupported';
  }
  const inPlace = (fields: Field[]) => JSON.stringify([...HMR_FIELDS].map((name) => fields.findLast((field) => field.name === name)?.value ?? null));
  return inPlace(before) === inPlace(after) ? 'unchanged' : 'changed';
}
