```bash title="With the generator"
npm install -D @push-based/vite-plugin-ngp
ng g @push-based/vite-plugin-ngp:convert --dry-run
```

```ts title="By hand: vite.config.ts"
import {defineConfig} from 'vite';
import {ngp} from '@push-based/vite-plugin-ngp';

export default defineConfig({
  plugins: [ngp()],
});
```
