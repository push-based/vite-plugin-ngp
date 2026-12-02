import { defineConfig } from 'vite';
import { ngp } from '@push-based/vite-plugin-ngp';

export default defineConfig({
  plugins: [
    ngp({
      // Renders every page with src/main.server.ts, in the dev server and in `vite build`.
      ssr: true,
      // ng new's budgets: `vite build` warns past the first size and fails past the second.
      budgets: [
        { type: 'initial', maximumWarning: '500kB', maximumError: '1MB' },
        { type: 'anyComponentStyle', maximumWarning: '4kB', maximumError: '8kB' },
      ],
    }),
  ],
});
