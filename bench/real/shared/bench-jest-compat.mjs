// Runs a Jest suite's specs under Vitest without editing them, for the real apps' test-* metrics.
// Each app's vitest.config.ngp.mjs adds jestCompat() to its plugins and JEST_SETUP to its
// setupFiles, ahead of the app's own setup. What it covers:
//
// - `jest` as a global (bench-jest-setup.mjs): Vitest's `vi`, plus what `vi` names differently or
//   lacks: jest.replaceProperty, Jest's set of faked timers (queueMicrotask included), and arrow
//   functions as implementations a spec calls with `new` (Jest allows it, Vitest throws).
// - Jest's test globals: fit, xit, xtest, fdescribe, xdescribe, and the `done` callback, which
//   Vitest 5 dropped. `each` works when zone.js/testing wraps the globals.
// - `import {jest, expect, ...} from '@jest/globals'`: a virtual module with Vitest's globals.
// - `jest.mock(...)` and `jest.unmock(...)` become `vi.mock(...)` and `vi.unmock(...)` before
//   Vitest's own hoisting plugin sees the file, so they're hoisted above the imports as
//   babel-jest and ts-jest hoist them. Vitest only hoists calls on `vi`.
// - `jest.requireActual(x)` is synchronous; Vitest's `vi.importActual(x)` returns a promise. In a
//   file that calls it, each mock factory becomes `async` and each call awaits vi.importActual(x),
//   which Vitest's factories allow. For a CommonJS module Jest returns module.exports, which Node's
//   namespace for it exports as 'module.exports'; that's what the call gives back too. A call
//   outside a mock factory would be a syntax error, and the file would fail on the plugin side.
//
// Nothing here changes what a spec checks: each mapping is to the Vitest call with the same
// meaning.

import * as path from 'node:path';
import {fileURLToPath} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const JEST_SETUP = path.join(here, 'bench-jest-setup.mjs');

const GLOBALS_ID = '\0bench:jest-globals';
const MOCK_CALL = /\bjest(\s*\.\s*)(mock|unmock|doMock|doUnmock)(\s*\()/g;
const FACTORY = /\b(vi\s*\.\s*(?:mock|doMock)\(\s*(['"`])[^'"`]+\2\s*,\s*)(\(\s*\)\s*=>|function\s*\()/g;
const REQUIRE_ACTUAL = /\bjest\s*\.\s*requireActual\s*\(/g;

/** `jest.requireActual(args)` -> `(await vi.importActual(args))`, finding each call's closing parenthesis. */
function awaitRequireActual(code) {
  let out = '';
  let last = 0;
  for (const m of code.matchAll(new RegExp(REQUIRE_ACTUAL.source, 'g'))) {
    if (m.index < last) continue;
    let depth = 1;
    let i = m.index + m[0].length;
    for (; i < code.length && depth > 0; i++) {
      if (code[i] === '(') depth++;
      else if (code[i] === ')') depth--;
    }
    out += code.slice(last, m.index) + '((ns) => ns["module.exports"] ?? ns)(await vi.importActual(' + code.slice(m.index + m[0].length, i) + ')';
    last = i;
  }
  return out + code.slice(last);
}

export function jestCompat() {
  return {
    name: 'bench:jest-compat',
    enforce: 'post',
    resolveId(id) {
      if (id === '@jest/globals') return GLOBALS_ID;
    },
    load(id) {
      if (id !== GLOBALS_ID) return;
      return [
        'export const jest = globalThis.jest;',
        'export const {expect, describe, it, test, beforeAll, beforeEach, afterAll, afterEach} = globalThis;',
        'export const fit = it.only, fdescribe = describe.only, xit = it.skip, xdescribe = describe.skip, xtest = test.skip;',
      ].join('\n');
    },
    transform(code, id) {
      if (id.includes('/node_modules/') || !/\.[cm]?[tj]sx?$/.test(id.replace(/\?.*$/, ''))) return;
      if (!/\bjest\s*\.\s*(mock|unmock|doMock|doUnmock|requireActual)\b/.test(code)) return;
      let out = code.replace(MOCK_CALL, 'vi$1$2$3');
      if (REQUIRE_ACTUAL.test(out)) out = awaitRequireActual(out.replace(FACTORY, '$1async $3'));
      REQUIRE_ACTUAL.lastIndex = 0;
      return {code: out, map: null};
    },
  };
}
