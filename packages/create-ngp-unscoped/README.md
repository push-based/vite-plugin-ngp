# create-ngp

Scaffolds an Angular app built by [vite-plugin-ngp](https://push-based.github.io/vite-plugin-ngp/), which lets Vite compile Angular one module at a time with ngp.

```bash
npm create ngp@latest
```

With [Vite+](https://viteplus.dev):

```bash
vp create ngp
```

This package is a short name for [`@push-based/create-ngp`](https://www.npmjs.com/package/@push-based/create-ngp). It runs that scaffolder, at exactly its own version, with the arguments you give it, so `npm create ngp` and `npm create @push-based/ngp` ask the same questions and write the same app. Both names are released together.

It asks for a directory and a template, writes the app, and prints what to run next. It doesn't install anything or run `git init`; under Vite+, `vp create` does both afterwards. You need Node 26 or later.

```text
create-ngp [directory] [--template app|app-ssr] [--overwrite] [--no-interactive]
```

Under Vite+, put the scaffolder's options after `--`: `vp create ngp -- my-app --template app-ssr`.

[Creating an app](https://push-based.github.io/vite-plugin-ngp/creating-an-app/) has every option, each file the templates write, and how to upgrade afterwards. [Using Vite+](https://push-based.github.io/vite-plugin-ngp/vite-plus/) covers `vp create`.

## License

MIT
