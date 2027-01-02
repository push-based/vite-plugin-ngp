// What a module's entry in the output cache holds of the templates of the components it uses.
// Run `pnpm build` first.

import assert from 'node:assert/strict';
import {test} from 'node:test';
import {parseTemplate, TmplAstRecursiveVisitor, tmplAstVisitAll} from '@angular/compiler';
import {contentSlots} from '../dist/content-slots.js';

const SLOT = '<ng-content select="a > b" />';

test('a template without tags has no slots, whatever else is in it', () => {
  assert.deepEqual(contentSlots('<!-- a --><p>{{ b }}</p>'), []);
});

test('a template has its tags, and an edit beside them changes nothing', () => {
  assert.deepEqual(contentSlots(`<p title="a">1</p>${SLOT}<ng-content>{{ a < b }}</ng-content>`), [SLOT, '<ng-content>']);
  assert.deepEqual(contentSlots(`<p title="a > b" (click)='go()'>1</p>${SLOT}`), [SLOT]);
  assert.deepEqual(contentSlots(`@if (a) {<i>don't</i>${SLOT}}<ng-content>2</ng-content>`), [SLOT, '<ng-content>']);
});

test('a tag in quotes is no slot', () => {
  for (const before of [`<p title='${SLOT}'></p>`, `<p title='a > b ${SLOT}'></p>`, `<p title = "it's > <ng-content />"></p>`, `@if (a('> ${SLOT}')) {}`, `don't @if (a('> ${SLOT}')) {}`, `don't @let a = '> ${SLOT}';`]) {
    assert.deepEqual(contentSlots(before), []);
    assert.deepEqual(contentSlots(`${before}<ng-content />`), ['<ng-content />']);
  }
});

test('where a tag may not be a slot, it is the whole template', () => {
  for (const template of [
    `<!--${SLOT}--><ng-content />`,
    `<p ngNonBindable>${SLOT}</p>`,
    `<textarea>${SLOT}</textarea>`,
    `<svg:style>${SLOT}</svg:style>`,
    `<p title="{{ '\\" > ${SLOT}' }}"></p>`,
    `<p /* " > */>${SLOT}</p>`,
    `{{ '${SLOT}' }}`,
    `{n, plural , =1 {${SLOT}}}`,
    `@unheard (a) {${SLOT}}`,
  ]) {
    assert.deepEqual(contentSlots(template), [template]);
  }
});

/** Pieces of templates. Some only make sense, or hide a tag, next to others. */
const PIECES = [
  ...Array(3).fill([SLOT, '<ng-content />', '<ng-content>', '</ng-content>']).flat(),
  ..."don't |\"|'|`|\\|>|< |{{|}}|{|}|(|)|;|//|=|[|]|@|é|</p>|<br/>|<p a=b>|<p [class.[&>p]:x]=\"y\">|{{ a < b }}|{{ a <b }}|@let |@if|me@example.com|me@home (|@foo {|<textarea>".split('|'),
  ...['<p title="#">', "<p title='#'>", "<p (click)=\"a('#')\">", "{{ '#' }}", '{{ `#` }}', '{{ a // # }}', "{{ a('it\\'s #') }}", "@if (a('#')) {#}", '@for (x of f(")#"); track x) {#}', "@switch (a) { @case ('#') {#} }", "@let x = '#';"],
];

test("what it finds is what Angular's parser does", () => {
  let seed = 7;
  const upTo = (count) => (seed = (seed * 48271) % 2147483647) % count;
  const any = (most) => Array.from({length: upTo(most + 1)}, () => PIECES[upTo(PIECES.length)].replaceAll('#', () => any(2))).join('');
  let found = 0;
  for (let i = 0; i < 20_000; i++) {
    const template = any(6);
    const slots = contentSlots(template);
    const {errors, nodes} = parseTemplate(template, 'a.html', {preserveWhitespaces: true});
    if (errors?.length || slots[0] === template) {
      continue;
    }
    const starts = [];
    class Slots extends TmplAstRecursiveVisitor {
      visitContent(content) {
        starts.push(content.startSourceSpan.start.offset);
        super.visitContent(content);
      }
    }
    tmplAstVisitAll(new Slots(), nodes);
    assert.deepEqual(slots, starts.sort((a, b) => a - b).map((start, j) => template.slice(start, start + slots[j]?.length)), template);
    found += slots.length;
  }
  assert.ok(found > 1000, `${found}`);
});
