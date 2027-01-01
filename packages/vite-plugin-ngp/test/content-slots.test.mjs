// What a module's entry in the output cache holds of the templates of the components it uses.
// Run `pnpm build` first.

import assert from 'node:assert/strict';
import {test} from 'node:test';
import {contentSlots} from '../dist/content-slots.js';

const SLOT = '<ng-content select="a > b" />';

test('a template without tags has no slots, whatever else is in it', () => {
  assert.deepEqual(contentSlots('<!-- a --><p>{{ b }}</p>'), []);
});

test('a template has its tags, and an edit beside them changes nothing', () => {
  assert.deepEqual(contentSlots(`<p title="a">1</p>${SLOT}<ng-content>{{ a < b }}</ng-content>`), [SLOT, '<ng-content>']);
  assert.deepEqual(contentSlots(`@if (a) {<i>don't</i>${SLOT}}<ng-content>2</ng-content>`), [SLOT, '<ng-content>']);
});

test('where a tag may not be a slot, it is the whole template', () => {
  for (const template of [
    `<!--${SLOT}--><ng-content />`,
    `<p ngNonBindable>${SLOT}</p>`,
    `<textarea>${SLOT}</textarea>`,
    `<p title='${SLOT}'></p>`,
    `{{ '${SLOT}' }}`,
    `{n, plural , =1 {${SLOT}}}`,
  ]) {
    assert.deepEqual(contentSlots(template), [template]);
  }
});
