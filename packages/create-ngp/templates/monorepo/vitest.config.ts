import { defineConfig } from 'vitest/config';

// Every app and library is a Vitest project with its own vitest.config.ts. `npm test` runs them
// all; `npx vitest run --project ui` runs one.
export default defineConfig({
  test: {
    projects: ['apps/*', 'libs/*'],
  },
});
