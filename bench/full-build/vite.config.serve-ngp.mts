// The marketplace app's dev server on the plugin, without server rendering, as Analog's has it.
import { ngp } from '@push-based/vite-plugin-ngp';
import { defineConfig } from 'vite';

export default defineConfig({
  root: import.meta.dirname,
  cacheDir: process.env.CACHE_DIR,
  resolve: { tsconfigPaths: true },
  plugins: [ngp({ tsconfig: 'tsconfig.app.json', inlineStyleLanguage: 'scss', ssr: false })],
});
