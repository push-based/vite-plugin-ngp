import {describe, expect, it} from 'vitest';

describe('the polyfills option under Vitest', () => {
  it('runs a polyfills file ahead of the specs', () => {
    expect((globalThis as {appPolyfilled?: boolean}).appPolyfilled).toBe(true);
  });
});
