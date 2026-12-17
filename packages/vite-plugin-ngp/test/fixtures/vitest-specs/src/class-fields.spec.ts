// Class semantics for code written for `useDefineForClassFields: false`, which the test's
// tsconfig.spec.json sets and tsconfig.json, the file Vite's transform would read, doesn't.
import {expect, test} from 'vitest';

class Greeter {
  // Reads a parameter property: with define semantics this runs before the constructor body.
  readonly greeting = `hello ${this.name}`;
  constructor(private readonly name: string) {}
}

class Base {
  get value(): string {
    return 'from the getter';
  }
}

class Derived extends Base {
  // No initializer: TypeScript drops it, and a field set to undefined would hide the getter.
  // @ts-expect-error TS2610, as in code that compiled with useDefineForClassFields: false
  override value: string;
}

test('a field initializer sees the parameter properties', () => {
  expect(new Greeter('world').greeting).toBe('hello world');
});

test('a field without an initializer leaves the inherited getter alone', () => {
  expect(new Derived().value).toBe('from the getter');
});
