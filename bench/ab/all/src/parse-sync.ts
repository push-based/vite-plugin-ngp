import {createRequire} from 'node:module';
import type * as Vite from 'vite';

// Vite's `parseSync` is Rolldown's. A compile thread needs nothing else of Vite, and to load all of
// it is half of what such a thread does before its first module.
//
// Loaded with `require`, because a config that's CommonJS loads the plugin that way, which a
// top-level `await` rules out.
export const {parseSync} = load();

function load(): Pick<typeof Vite, 'parseSync'> {
  const require = createRequire(import.meta.url);
  try {
    return createRequire(require.resolve('vite'))('rolldown/utils');
  } catch {
    // A package in Vite's place, such as Vite+'s, may have Rolldown inside it.
    return require('vite');
  }
}
