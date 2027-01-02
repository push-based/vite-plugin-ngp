import {statSync} from 'node:fs';
import type {ResolvedConfig} from 'vite';

/**
 * What the app's other plugins do to a file follows from this, and what Vite writes into one, as far
 * as it can be told: the plugins' names, when the config and the files it imports last changed, and
 * the settings that can come from the command line or the environment. `hasDefines` is false for what
 * no `define` gets into: many apps define the time of the start, which would make each one another.
 */
export function setupOf(config: ResolvedConfig, hasDefines = true): string {
  // Vite lists no files with the `native` config loader.
  const files = new Set([...(config.configFile ? [config.configFile] : []), ...config.configFileDependencies]);
  const {mode, root, base, env, define, server, environments} = config;
  return JSON.stringify(
    [
      config.plugins.map(({name}) => name),
      [...files].map((file) => statSync(file, {throwIfNoEntry: false})).map((stat) => stat && [stat.mtimeMs, stat.size]),
      [mode, root, base, env, server.origin],
      hasDefines && [define, Object.entries(environments).map(([name, {define}]) => [name, define])],
      config.css.preprocessorOptions,
    ],
    (_key, value: unknown) => (typeof value === 'function' || typeof value === 'bigint' ? String(value) : value),
  );
}
