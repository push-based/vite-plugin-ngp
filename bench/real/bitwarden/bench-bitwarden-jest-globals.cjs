// What `require('@jest/globals')` returns under Vitest, for packages Node loads itself.
// jest-mock-extended, which Bitwarden's specs use for mock<T>(), is CommonJS in node_modules and
// requires @jest/globals for `jest.fn()`. Vitest leaves it to Node, so jestCompat()'s virtual
// module (which only reaches files Vite transforms) never sees that require, and the real package
// throws "Do not import `@jest/globals` outside of the Jest test environment".
// bench-bitwarden-jest-setup.mjs points the require here. Each name is a getter, so a package that
// keeps this object between test files reads the current file's globals.
for (const name of ['jest', 'expect', 'describe', 'it', 'test', 'beforeAll', 'beforeEach', 'afterAll', 'afterEach']) {
  Object.defineProperty(exports, name, {enumerable: true, get: () => globalThis[name]});
}
