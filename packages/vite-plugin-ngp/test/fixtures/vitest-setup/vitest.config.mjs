// Run by test/vitest-setup.test.mjs, from a copy in test/.tmp. NGP_SETUP_CASE is JSON: `plugin` is
// the plugin's options, `test` is Vitest's, and `browser` runs the specs in Chromium.
import {defineConfig} from 'vitest/config';
import {ngp} from '../../../dist/index.js';

// Its own cache by default: without one Vite falls back to a node_modules/.vite that parallel test
// files share.
const {plugin = {}, test = {}, cacheDir = '.vite', browser = false} = JSON.parse(process.env.NGP_SETUP_CASE ?? '{}');
const chromium = browser && {enabled: true, headless: true, provider: (await import('@vitest/browser-playwright')).playwright(), instances: [{browser: 'chromium'}]};

export default defineConfig({
  cacheDir,
  plugins: [ngp({toolchain: process.env.NGP_TOOLCHAIN, ...plugin})],
  test: {...(chromium ? {browser: chromium} : {environment: 'jsdom'}), setupFiles: ['src/setup.ts'], ...test},
});
