// The marketplace app on Analog's Angular plugin with `fastCompile`, its fastest mode: the browser
// bundle and the server bundle that `vite.config.mts` builds. fastCompile checks no types, and this
// leaves out what the app's own build adds: the budgets, `server.ts` and prerendering.
import { join, resolve } from 'node:path';
import angular from '@analogjs/vite-plugin-angular';
import { defineConfig } from 'vite';

const app = import.meta.dirname;
const workspace = resolve(app, '../..');
const out = join(workspace, 'dist/apps/marketplace');

export default defineConfig({
  root: app,
  cacheDir: join(workspace, 'node_modules/.vite/marketplace'),
  define: { ngDevMode: 'false', ngJitMode: 'false', ngHmrMode: 'false', ngI18nClosureMode: 'false' },
  build: { outDir: out, emptyOutDir: true },
  builder: {},
  environments: {
    client: { define: { ngServerMode: 'false' }, build: { outDir: join(out, 'browser') } },
    ssr: {
      define: { ngServerMode: 'true' },
      resolve: { noExternal: [/^@angular\//] },
      build: { outDir: join(out, 'server'), copyPublicDir: false, rolldownOptions: { input: { 'main.server': 'src/main.server.ts' } } },
    },
  },
  resolve: { tsconfigPaths: true, mainFields: ['module'] },
  plugins: [angular({ fastCompile: true, tsconfig: join(app, 'tsconfig.app.json'), workspaceRoot: workspace, inlineStylesExtension: 'scss' })],
});
