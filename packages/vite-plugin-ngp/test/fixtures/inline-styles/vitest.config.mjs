// Run by test/inline-styles.test.mjs, from a copy in test/.tmp.
import {defineConfig} from 'vitest/config';
import {ngp} from '../../../dist/index.js';

export default defineConfig({
  // Its own cache: without it Vite falls back to a node_modules/.vite that parallel test files share.
  cacheDir: '.vite',
  plugins: [ngp({toolchain: process.env.NGP_TOOLCHAIN, inlineStyleLanguage: 'scss'})],
  test: {environment: 'node'},
});
