# ngp-app

An Angular monorepo built by [vite-plugin-ngp](https://push-based.github.io/vite-plugin-ngp/): an app in `apps/web`, a library in `libs/ui`, and one `package.json` for both. Vite serves the app, and ngp compiles each module, the library's too, when the browser asks for it.

| Command         | What it does                                                                                       |
| --------------- | -------------------------------------------------------------------------------------------------- |
| `npm run dev`   | Starts the dev server for `apps/web`. Template and style edits update the page in place, in `libs/` too |
| `npm run build` | Builds `apps/web` into `apps/web/dist/`, type-checking it and the library code it imports          |
| `npm test`      | Runs the specs of every app and library under Vitest. Each folder is a Vitest project              |

With Vite+, use `vp dev apps/web`, `vp build apps/web` and `vp test`.

The app imports the library by its path in `tsconfig.base.json`, `@ngp-app/ui`, and Vite resolves it from there (`resolve.tsconfigPaths` in `apps/web/vite.config.ts`). The library isn't built on its own: it compiles from source, as part of the app that imports it. To add another:

```bash
npx ngp-generate library cart
```

That writes `libs/cart` and maps `@ngp-app/cart` in `tsconfig.base.json`. Components and services go into a project with `--project`: `npx ngp-generate c product-card --project libs/cart`.

The [Creating an app](https://push-based.github.io/vite-plugin-ngp/creating-an-app/) page describes the layout file by file.
