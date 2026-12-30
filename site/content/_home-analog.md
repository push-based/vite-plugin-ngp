```ts title="vite.config.ts, the lines that change"
import analog from '@analogjs/platform';
import nitro from '@analogjs/vite-plugin-nitro';
import {ngp} from '@push-based/vite-plugin-ngp';

export default defineConfig({
  // analog() turns this off; ngp() needs it on.
  oxc: {},
  plugins: [analog(), ngp(), nitro()],
  test: {
    // For the specs.
    server: {
      deps: {inline: ['@analogjs/vitest-angular']},
    },
  },
});
```
