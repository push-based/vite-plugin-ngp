// Lowered for zone.js, an async function calls esbuild's `__async` helper. Vitest hoists vi.mock
// above the module's imports and runs the factory while they load, before the rest of the module.
import {expect, test, vi} from 'vitest';
import {greet} from './greeting';

vi.mock('./greeting', async () => ({greet: () => 'mocked'}));

test('a vi.mock factory written as an async function runs', () => {
  expect(greet()).toBe('mocked');
});

test('async functions are lowered to generators', () => {
  const run = async () => 1;
  expect(run.constructor.name).toBe('Function');
});
