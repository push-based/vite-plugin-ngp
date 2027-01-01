// Which `<ng-content>` slots a component's template has, as far as its text tells.
//
// ngp compiles a component again when the slots of one it uses change, because it warns about content
// that misses its slot (NG8011). Parsing the template for them would take longer than the compile it
// saves, so this finds the tags in the text. It goes by the rules of Angular's own lexer, and gives up
// on anything that isn't plain. The native engine has the same in toolchain/engine/src/slots.rs.

/** With one of these, a tag may be no slot: a comment, text that isn't bound, an ICU message. Or a space that this doesn't know. */
const HIDES_TAGS = /<[!?]|\u00a0|ngNonBindable|\b(?:plural|select|selectordinal)\s*,/i;
/** Elements with text that isn't parsed. */
const HAS_TEXT_ONLY = /^(?:.*:)?(?:script|style|textarea|title)$/i;
const IS_SLOT = /^(?:.*:)?ng-content$/i;
const SPACE = /[\t-\r ]/;
/** Ends the name of an element or an attribute, or a value without quotes. */
const ENDS_NAME = /[\t-\r ></'"=]/;
const BLOCK = /@(?:if|else|for|switch|case|default|empty|defer|placeholder|loading|boundary|error|content)[\w\t-\r ]*/y;
const LET = /@let[\t-\r ]+[\w$]*[\t-\r ]*=/y;
/** Another block, perhaps, of an Angular that's newer than this. */
const MAY_BE_BLOCK = /@[a-z]\w*[\t-\r ]*[({]/iy;
const PLAIN_TEXT = /[^<@{]+/y;

/**
 * Text that changes whenever the template's slots do: its `<ng-content>` tags, or the whole template
 * where one of them may not be a slot. Empty for a template without any.
 */
export function contentSlots(template: string): string[] {
  if (!/ng-content/i.test(template)) {
    return [];
  }
  return (HIDES_TAGS.test(template) ? null : new Lexer(template).slots()) ?? [template];
}

class Lexer {
  private at = 0;

  constructor(private readonly text: string) {}

  /** Null when it can't tell. */
  slots(): string[] | null {
    const {text} = this;
    const slots: string[] = [];
    while (this.at < text.length) {
      const start = this.at;
      if (text[start] === '<' && /[a-z/]/i.test(text[start + 1] ?? '')) {
        const name = this.tag();
        if (name === null || HAS_TEXT_ONLY.test(name)) {
          return null;
        }
        if (IS_SLOT.test(name)) {
          slots.push(text.slice(start, this.at));
        }
      } else if (this.skip('{{')) {
        if (!this.skipExpression('}}')) {
          return null;
        }
      } else if (this.skipAll(LET)) {
        if (!this.skipExpression(';')) {
          return null;
        }
      } else if (this.skipAll(BLOCK)) {
        if (this.skip('(') && !this.skipExpression(')')) {
          return null;
        }
        this.skipWhile(SPACE);
        this.skip('{');
      } else if (this.skipAll(MAY_BE_BLOCK)) {
        return null;
      } else if (!this.skipAll(PLAIN_TEXT)) {
        this.at++;
      }
    }
    return slots;
  }

  /** The name of the element it opens, empty for a closing tag. Null for one that isn't whole, or has a comment in it. */
  private tag(): string | null {
    const {text} = this;
    if (this.skip('</')) {
      this.skipWhile(SPACE);
      this.skipName();
      this.skipWhile(SPACE);
      return this.skip('>') ? '' : null;
    }
    this.skip('<');
    const name = this.skipName();
    for (;;) {
      this.skipWhile(SPACE);
      if (this.skip('>') || this.skip('/>')) {
        return name;
      }
      if (!this.skipName()) {
        return null;
      }
      this.skipWhile(SPACE);
      if (!this.skip('=')) {
        continue;
      }
      this.skipWhile(SPACE);
      const quote = text[this.at];
      if (quote !== '"' && quote !== "'") {
        if (!this.skipName()) {
          return null;
        }
        continue;
      }
      const end = text.indexOf(quote, this.at + 1);
      const value = text.slice(this.at, end);
      // In an interpolation, a quote after a backslash ends nothing.
      if (end < 0 || (value.includes('{{') && value.includes('\\'))) {
        return null;
      }
      this.at = end + 1;
    }
  }

  /** Goes on after the `end` that's in no quotes, and in no parentheses of the expression's own. */
  private skipExpression(end: '}}' | ';' | ')'): boolean {
    const {text} = this;
    let quote = '';
    let depth = 0;
    let isComment = false;
    for (; this.at < text.length; this.at++) {
      const char = text[this.at]!;
      if (end === '}}' && char === '<' && /[a-z/]/i.test(text[this.at + 1] ?? '')) {
        // A tag ends an interpolation, even in quotes.
        return false;
      }
      if (char === '\\') {
        if (!quote) {
          return false;
        }
        this.at++;
      } else if (quote) {
        quote = char === quote ? '' : quote;
      } else if (depth === 0 && this.skip(end)) {
        return true;
      } else if (end === '}}' && text.startsWith('//', this.at)) {
        isComment = true;
      } else if (!isComment && (char === '"' || char === "'" || char === '`')) {
        quote = char;
      } else if (end === ')') {
        depth = char === ';' ? 0 : depth + (char === '(' ? 1 : char === ')' ? -1 : 0);
      }
    }
    return false;
  }

  /** In the brackets of a binding, everything up to the end of the line is part of its name. */
  private skipName(): string {
    const {text} = this;
    const start = this.at;
    let depth = 0;
    for (; this.at < text.length; this.at++) {
      const char = text[this.at]!;
      if (text[start] === '[') {
        depth += char === '[' ? 1 : char === ']' ? -1 : 0;
      }
      if (depth > 0 ? char === '\n' || char === '\r' : ENDS_NAME.test(char)) {
        break;
      }
    }
    return text.slice(start, this.at);
  }

  private skip(part: string): boolean {
    const isThere = this.text.startsWith(part, this.at);
    this.at += isThere ? part.length : 0;
    return isThere;
  }

  private skipWhile(pattern: RegExp): void {
    while (this.at < this.text.length && pattern.test(this.text[this.at]!)) {
      this.at++;
    }
  }

  private skipAll(pattern: RegExp): boolean {
    pattern.lastIndex = this.at;
    const isThere = pattern.test(this.text);
    this.at = isThere ? pattern.lastIndex : this.at;
    return isThere;
  }
}
