// The plugin parses with the TypeScript Angular's compiler uses. While it depended on TypeScript 7
// as an alias, for the type-check's CLI, pnpm 11 and later linked that one under the name
// `typescript` inside the plugin, so a plain `import 'typescript'` got TypeScript 7 there.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {test} from 'node:test';
import {typescript} from '../dist/typescript.js';

test('parses with the TypeScript @angular/compiler-cli uses', () => {
  const require = createRequire(import.meta.url);
  const angularTs = createRequire(require.resolve('@angular/compiler-cli/package.json'))('typescript');
  const ts = typescript();
  assert.equal(ts, angularTs);
  assert.match(ts.version, /^6\./);
  assert.equal(typeof ts.createSourceFile, 'function');
  assert.equal(typeof ts.ScriptTarget.Latest, 'number');
});
