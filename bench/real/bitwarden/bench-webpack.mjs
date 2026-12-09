// Runs the web vault's own build the way its package.json scripts do: webpack-cli, from
// apps/web, with apps/web/webpack.config.js. The harness starts every tool from the repository
// root, and the config only finds its tsconfig (tsconfig.build.json) from apps/web, so this
// changes directory first and then runs webpack-cli in this same process.
//
//   node bench-webpack.mjs serve --host <host> --port <port>
//     `npm run build:oss:watch` (webpack serve), ENV and NODE_ENV unset, so both default to
//     development, plus --server-type http: the config's devServer serves HTTPS with
//     dev-server.shared.pem, and the harness (and the plugin's dev server) speak HTTP.
//   node bench-webpack.mjs build
//     `npm run dist:oss:selfhost`, what Bitwarden's Docker image for self-hosted OSS runs:
//     ENV=selfhosted NODE_ENV=production webpack, into apps/web/build.

import {createRequire} from 'node:module';
import * as path from 'node:path';
import {fileURLToPath} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const [command, ...rest] = process.argv.slice(2);
const cli = createRequire(import.meta.url).resolve('webpack-cli/bin/cli.js');

process.chdir(path.join(here, 'apps/web'));
if (command === 'build') {
  process.env.ENV = 'selfhosted';
  process.env.NODE_ENV = 'production';
  process.argv = [process.argv[0], cli];
} else if (command === 'serve') {
  process.argv = [process.argv[0], cli, 'serve', '--server-type', 'http', ...rest];
} else {
  throw new Error('Usage: node bench-webpack.mjs serve --host <host> --port <port> | build');
}
await import(cli);
