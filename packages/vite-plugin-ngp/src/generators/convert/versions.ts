import {readFileSync} from 'node:fs';
import type {Versions} from './convert.js';

/**
 * The versions written into a workspace that doesn't have a package yet. The plugin's and Vite's
 * come from this package's own package.json. The others are the majors the repo's tests run on,
 * which `test/convert.test.mjs` holds them to.
 */
export function versions(): Versions {
  const pkg = JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url), 'utf8')) as {version: string; peerDependencies: Record<string, string>};
  return {
    // A prerelease runs on one Angular prerelease only, so it's named exactly.
    plugin: pkg.version.includes('-') ? pkg.version : `~${pkg.version}`,
    vite: pkg.peerDependencies['vite'],
    vitest: '^5.0.0',
    jsdom: '^30.0.0',
    playwright: '^1.0.0',
  };
}
