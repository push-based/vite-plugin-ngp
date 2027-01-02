// The source map of a component's module after its stylesheets' paths became URLs (`rewriteToUrls`
// in styles.ts). It moves the map it's given, so it's compared with what a library makes of it.

import assert from 'node:assert/strict';
import {test} from 'node:test';
import remapping from '@jridgewell/remapping';
import MagicString from 'magic-string';
import {devStylesheetUrl, rewriteToUrls} from '../dist/styles.js';

const urlFor = devStylesheetUrl({base: '/', server: {}}, 'client');
const CLIENT = 'import "/@ng/styles-hmr";\n';

/** The same rewrite with a map of its own, combined with the first. */
function reference(code, map, hasClient) {
  const s = new MagicString(code);
  if (hasClient) s.prepend(CLIENT);
  for (const match of code.matchAll(/"(\/app\/[^"]+)"/g)) s.overwrite(match.index, match.index + match[0].length, urlFor(match[1]));
  const own = s.generateMap({hires: true}).toString();
  return {code: s.toString(), map: remapping([own, map], () => null)};
}

/** What each column that the map says something about leads to. */
function places(map) {
  return remapping(map, () => null, {decodedMappings: true}).mappings.map((line) => line.map((segment) => segment.join()));
}

/** A class with its definition put in, as ngp does, with more of the original behind it on the line. */
function compiled(paths, {behind = '', before = ''} = {}) {
  const source = `import {x} from './x';\nconst mappings = '"mappings":"AAAA"';\nclass A {\n  a = 1; b = 2;\n}\nconst after = A;\n`;
  const s = new MagicString(source);
  const at = source.indexOf('a = 1;');
  const list = paths.map((path) => JSON.stringify(path)).join(', ');
  s.appendLeft(at, `${before}static ɵcmp = i0.ɵɵdefineComponent({type: A, features: [i0.ɵɵExternalStylesFeature([${list}])]${behind}}); `);
  s.overwrite(source.indexOf('const after'), source.indexOf('const after') + 5, 'let');
  return {code: s.toString(), map: s.generateMap({hires: 'boundary', source: 'a.ts', includeContent: true}).toString()};
}

const CASES = {
  'one stylesheet, with a shorter URL than its path': compiled([`/app/${'deep/'.repeat(30)}a.css`]),
  'one with a longer URL': compiled(['/app/a.css']),
  'several on one line': compiled(['/app/a.css', `/app/${'deep/'.repeat(20)}b.scss`, '/app/c.less']),
  'the rest of the definition on other lines': compiled(['/app/a.css'], {behind: ',\n decls: 1,\n vars: 0'}),
  'on a line of its own': compiled(['/app/a.css'], {before: 'x = 1;\n\n'}),
};

for (const [what, {code, map}] of Object.entries(CASES)) {
  for (const hasClient of [false, true]) {
    test(`${what}${hasClient ? ', with the client' : ''}`, () => {
      const rewritten = rewriteToUrls(code, map, urlFor, hasClient);
      const expected = reference(code, map, hasClient);
      assert.equal(rewritten.code, expected.code);
      assert.deepEqual(places(rewritten.map), places(expected.map));
      assert.ok(places(rewritten.map).flat().length > 10);
      assert.equal(JSON.parse(rewritten.map).sourcesContent[0], JSON.parse(map).sourcesContent[0]);
    });
  }
}

test('leaves a module without stylesheets, and one without a map, as they are', () => {
  const {code, map} = compiled(['/app/a.css']);
  assert.deepEqual(rewriteToUrls('class A {}', map, urlFor, true), {code: 'class A {}', map, files: []});
  assert.equal(rewriteToUrls(code, '', urlFor).map, '');
});
