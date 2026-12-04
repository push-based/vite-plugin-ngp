```bash
npm install -D @push-based/vite-plugin-ngp vite@8.3.4
```

```ts
// vite.config.ts
import {defineConfig} from 'vite';
import {ngp} from '@push-based/vite-plugin-ngp';

export default defineConfig({
  plugins: [ngp()],
});
```
