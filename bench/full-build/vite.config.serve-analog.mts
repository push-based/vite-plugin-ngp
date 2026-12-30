// The marketplace app's dev server on Analog's `fastCompile`, with its hot updates on.
import { join, resolve } from 'node:path';
import angular from '@analogjs/vite-plugin-angular';
import { defineConfig } from 'vite';

const app = import.meta.dirname;
const workspace = resolve(app, '../..');

export default defineConfig({
  root: app,
  cacheDir: process.env.CACHE_DIR,
  resolve: { tsconfigPaths: true, mainFields: ['module'] },
  plugins: [angular({ fastCompile: true, liveReload: true, tsconfig: join(app, 'tsconfig.app.json'), workspaceRoot: workspace, inlineStylesExtension: 'scss' })],
});
