// Which `<ng-content>` slots a component's template has, as far as its text tells.
//
// ngp compiles a component again when the slots of one it uses change, because it warns about content
// that misses its slot (NG8011). Parsing the template for them would take longer than the compile it
// saves, so this reads the tags from the text.

/** An `<ng-content>` tag, whose attributes may have a `>` in quotes. */
const NG_CONTENT = /<ng-content\b(?:"[^"]*"|'[^']*'|[^'">])*>/g;

/** What can have a tag in it that's no slot: a comment, text that isn't parsed, an ICU message. */
const HIDES_TAGS = /<[!?]|<(?:script|style|textarea|title)\b|ngNonBindable|\b(?:plural|select|selectordinal)\s*,/i;

/**
 * Text that changes whenever the template's slots do: its `<ng-content>` tags, or the whole template
 * where one of them may not be a slot. Empty for a template without any.
 */
export function contentSlots(template: string): string[] {
  const tags = [...template.matchAll(NG_CONTENT)];
  const isHidden = ({index}: RegExpExecArray) => {
    const before = template.slice(0, index);
    // In the tag of another element, or in an interpolation.
    return before.lastIndexOf('<') > before.lastIndexOf('>') || before.lastIndexOf('{{') > before.lastIndexOf('}}');
  };
  return tags.length > 0 && (HIDES_TAGS.test(template) || tags.some(isHidden)) ? [template] : tags.map(([tag]) => tag);
}
