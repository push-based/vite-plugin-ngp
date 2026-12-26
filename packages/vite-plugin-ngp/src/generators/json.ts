// JSON as workspaces write it: angular.json, project.json, nx.json and tsconfig files may carry
// comments and trailing commas, and a project.json is formatted by whatever the workspace uses.
// So the generators read through a parser that accepts both, and change a file by editing its
// text at the offsets of one property. Everything they don't touch stays byte for byte.

interface ObjectNode {
  type: 'object';
  start: number;
  end: number;
  properties: Property[];
}

interface ArrayNode {
  type: 'array';
  start: number;
  end: number;
  items: Node[];
}

interface ValueNode {
  type: 'value';
  start: number;
  end: number;
}

type Node = ObjectNode | ArrayNode | ValueNode;

interface Property {
  name: string;
  /** The key with its quotes. */
  start: number;
  end: number;
  value: Node;
}

/** Parses `text` into a tree of offsets. Throws on anything that isn't JSON with comments. */
function parseTree(text: string, file: string): Node {
  let at = 0;

  const fail = (what: string): never => {
    const before = text.slice(0, at);
    const line = before.split('\n').length;
    throw new Error(`${file}:${line}:${at - before.lastIndexOf('\n')}: ${what}`);
  };

  const skip = (): void => {
    for (;;) {
      const ch = text[at];
      if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\uFEFF') {
        at++;
      } else if (ch === '/' && text[at + 1] === '/') {
        const end = text.indexOf('\n', at);
        at = end === -1 ? text.length : end;
      } else if (ch === '/' && text[at + 1] === '*') {
        const end = text.indexOf('*/', at + 2);
        at = end === -1 ? fail('a comment is never closed') : end + 2;
      } else {
        return;
      }
    }
  };

  const string = (): void => {
    at++;
    while (at < text.length && text[at] !== '"') {
      at += text[at] === '\\' ? 2 : 1;
    }
    if (at >= text.length) {
      fail('a string is never closed');
    }
    at++;
  };

  const value = (): Node => {
    skip();
    const start = at;
    const ch = text[at];
    if (ch === '{') {
      at++;
      const properties: Property[] = [];
      for (;;) {
        skip();
        if (text[at] === '}') {
          at++;
          return {type: 'object', start, end: at, properties};
        }
        if (text[at] !== '"') {
          fail('expected a property name');
        }
        const keyStart = at;
        string();
        const keyEnd = at;
        skip();
        if (text[at] !== ':') {
          fail('expected ":"');
        }
        at++;
        properties.push({name: JSON.parse(text.slice(keyStart, keyEnd)) as string, start: keyStart, end: keyEnd, value: value()});
        skip();
        if (text[at] === ',') {
          at++;
        } else if (text[at] !== '}') {
          fail('expected "," or "}"');
        }
      }
    }
    if (ch === '[') {
      at++;
      const items: Node[] = [];
      for (;;) {
        skip();
        if (text[at] === ']') {
          at++;
          return {type: 'array', start, end: at, items};
        }
        items.push(value());
        skip();
        if (text[at] === ',') {
          at++;
        } else if (text[at] !== ']') {
          fail('expected "," or "]"');
        }
      }
    }
    if (ch === '"') {
      string();
      return {type: 'value', start, end: at};
    }
    while (at < text.length && /[-+.\w]/.test(text[at])) {
      at++;
    }
    if (at === start) {
      fail(at >= text.length ? 'the file ends early' : `unexpected "${ch}"`);
    }
    return {type: 'value', start, end: at};
  };

  const root = value();
  skip();
  if (at < text.length) {
    fail('text after the end of the document');
  }
  return root;
}

function toValue(text: string, node: Node): unknown {
  if (node.type === 'object') {
    return Object.fromEntries(node.properties.map((p) => [p.name, toValue(text, p.value)]));
  }
  if (node.type === 'array') {
    return node.items.map((item) => toValue(text, item));
  }
  return JSON.parse(text.slice(node.start, node.end));
}

/** Parses JSON that may have comments and trailing commas. `file` names it in an error. */
export function parseJson<T = unknown>(text: string, file: string): T {
  return toValue(text, parseTree(text, file)) as T;
}

function objectAt(text: string, file: string, path: readonly string[]): ObjectNode | undefined {
  let node = parseTree(text, file);
  for (const name of path) {
    const next = node.type === 'object' ? node.properties.find((p) => p.name === name) : undefined;
    if (!next) {
      return undefined;
    }
    node = next.value;
  }
  return node.type === 'object' ? node : undefined;
}

/** The whitespace `offset`'s line starts with. */
function indentOf(text: string, offset: number): string {
  const line = text.slice(text.lastIndexOf('\n', offset - 1) + 1, offset);
  return /^[ \t]*/.exec(line)![0];
}

/** One level of the file's indentation: what its first indented property starts with. */
function indentUnit(text: string): string {
  return /\n([ \t]+)"/.exec(text)?.[1] ?? '  ';
}

/** The file's line ending. */
function eolOf(text: string): string {
  return text.includes('\r\n') ? '\r\n' : '\n';
}

function render(value: unknown, text: string, indent: string): string {
  return JSON.stringify(value, null, indentUnit(text)).replaceAll('\n', `${eolOf(text)}${indent}`);
}

/**
 * Renames the property `from` of the object at `path` to `to`. Returns the text unchanged when
 * the object has no such property.
 */
export function renameProperty(text: string, file: string, path: readonly string[], from: string, to: string): string {
  const property = objectAt(text, file, path)?.properties.find((p) => p.name === from);
  return property ? text.slice(0, property.start) + JSON.stringify(to) + text.slice(property.end) : text;
}

/**
 * Adds the property `name` to the object at `path`, ahead of the property `before` when the
 * object has it and at the end otherwise. An object the path names but the file doesn't have is
 * created, in its parent. The new text is indented as the file is.
 */
export function insertProperty(text: string, file: string, path: readonly string[], name: string, value: unknown, before?: string): string {
  const object = objectAt(text, file, path);
  if (!object) {
    if (path.length === 0) {
      throw new Error(`${file}: expected an object`);
    }
    return insertProperty(text, file, path.slice(0, -1), path.at(-1)!, {[name]: value});
  }
  const unit = indentUnit(text);
  const eol = eolOf(text);
  const first = object.properties[0];
  // An object written on one line stays on one line.
  const inline = first ? !text.slice(object.start, first.start).includes('\n') : false;
  const indent = first && !inline ? indentOf(text, first.start) : indentOf(text, object.start) + unit;
  const entry = `${JSON.stringify(name)}: ${render(value, text, inline ? indentOf(text, object.start) : indent)}`;

  const next = before === undefined ? undefined : object.properties.find((p) => p.name === before);
  if (next) {
    return text.slice(0, next.start) + entry + (inline ? ', ' : `,${eol}${indent}`) + text.slice(next.start);
  }
  const last = object.properties.at(-1);
  if (last) {
    return text.slice(0, last.value.end) + (inline ? ', ' : `,${eol}${indent}`) + entry + text.slice(last.value.end);
  }
  // An empty object may still hold a comment, which stays ahead of the new property.
  const inside = text.slice(object.start + 1, object.end - 1).replace(/[ \t]+$/, '');
  const kept = inside.trim() === '' ? eol : inside.endsWith('\n') ? inside : inside + eol;
  return `${text.slice(0, object.start)}{${kept}${indent}${entry}${eol}${indentOf(text, object.start)}}${text.slice(object.end)}`;
}

/**
 * Copies the property `from` of the object at `path`, as it's written, to a property `to` right
 * after it. Returns the text unchanged when the object has no such property.
 */
export function copyProperty(text: string, file: string, path: readonly string[], from: string, to: string): string {
  const object = objectAt(text, file, path);
  const property = object?.properties.find((p) => p.name === from);
  if (!object || !property) {
    return text;
  }
  const inline = !text.slice(object.start, object.properties[0].start).includes('\n');
  const copy = JSON.stringify(to) + text.slice(property.end, property.value.end);
  return text.slice(0, property.value.end) + (inline ? ', ' : `,${eolOf(text)}${indentOf(text, property.start)}`) + copy + text.slice(property.value.end);
}

/** Replaces the value of the property `name` of the object at `path`, or adds the property. */
export function setProperty(text: string, file: string, path: readonly string[], name: string, value: unknown): string {
  const property = objectAt(text, file, path)?.properties.find((p) => p.name === name);
  if (!property) {
    return insertProperty(text, file, path, name, value);
  }
  return text.slice(0, property.value.start) + render(value, text, indentOf(text, property.start)) + text.slice(property.value.end);
}

/** The offset of what follows `at`, past blanks and comments. */
function skipBlank(text: string, at: number): number {
  for (;;) {
    const ch = text[at];
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
      at++;
    } else if (ch === '/' && text[at + 1] === '/') {
      const end = text.indexOf('\n', at);
      at = end === -1 ? text.length : end;
    } else if (ch === '/' && text[at + 1] === '*') {
      at = text.indexOf('*/', at + 2) + 2;
    } else {
      return at;
    }
  }
}

/** The offset behind a comma that follows `at`, or `at` itself. */
function skipComma(text: string, at: number): number {
  const comma = skipBlank(text, at);
  return text[comma] === ',' ? comma + 1 : at;
}

/** The comments from `from` to `to`, where the text between two tokens has nothing else in it. */
function commentsBetween(text: string, from: number, to: number): {start: number; end: number}[] {
  const found: {start: number; end: number}[] = [];
  for (let at = from; at < to; ) {
    if (text[at] === '/' && (text[at + 1] === '/' || text[at + 1] === '*')) {
      const close = text[at + 1] === '/' ? text.indexOf('\n', at) : text.indexOf('*/', at + 2) + 2;
      const end = close < at + 2 ? to : Math.min(close, to);
      // A line comment ends ahead of its line's end, which may be a carriage return.
      found.push({start: at, end: text[at + 1] === '/' && text[end - 1] === '\r' ? end - 1 : end});
      at = end;
    } else {
      at++;
    }
  }
  return found;
}

/**
 * Removes the property `name` of the object at `path`, with its comma, and with its lines and the
 * comment above them where it has them to itself. Returns the text unchanged when the object has
 * no such property.
 */
export function removeProperty(text: string, file: string, path: readonly string[], name: string): string {
  const object = objectAt(text, file, path);
  const index = object ? object.properties.findIndex((p) => p.name === name) : -1;
  if (!object || index === -1) {
    return text;
  }
  const property = object.properties[index];
  const previous = object.properties[index - 1];
  const comma = skipBlank(text, property.value.end);
  const end = text[comma] === ',' ? comma + 1 : property.value.end;
  // The last property of an object written without a trailing comma takes the comma ahead of it along.
  const lead = text[comma] !== ',' && previous ? skipBlank(text, previous.value.end) : -1;

  const lineStart = text.lastIndexOf('\n', property.start - 1) + 1;
  const newline = text.indexOf('\n', end);
  // After it on its last line: nothing, or one comment.
  const ownLines = newline !== -1 && text.slice(lineStart, property.start).trim() === '' && /^[ \t]*(\/\/.*|\/\*(?:(?!\*\/).)*\*\/[ \t]*)?\r?$/.test(text.slice(end, newline));
  let from = ownLines ? lineStart : property.start;
  let to = ownLines ? newline + 1 : end;
  // A comment on the lines right above is about the property, and goes with it: each comment between
  // the property before and this one that has its lines to itself and ends on the line above what goes.
  const comments = ownLines ? commentsBetween(text, previous ? skipComma(text, previous.value.end) : object.start + 1, property.start) : [];
  for (const comment of comments.reverse()) {
    const start = text.lastIndexOf('\n', comment.start - 1) + 1;
    if (text.slice(start, comment.start).trim() !== '' || !/^[ \t]*\r?\n$/.test(text.slice(comment.end, from))) {
      break;
    }
    from = start;
  }
  if (!ownLines && lead !== -1) {
    from = lead;
  } else if (!ownLines) {
    while (text[to] === ' ' || text[to] === '\t') {
      to++;
    }
  }
  // An object left with nothing in it closes where it opens. A comment in it stays.
  if (object.properties.length === 1 && (text.slice(object.start + 1, from) + text.slice(to, object.end - 1)).trim() === '') {
    return `${text.slice(0, object.start)}{}${text.slice(object.end)}`;
  }
  const head = ownLines && lead !== -1 ? text.slice(0, lead) + text.slice(lead + 1, from) : text.slice(0, from);
  return head + text.slice(to);
}
