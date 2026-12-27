import {ChangeDetectionStrategy, Component, inject} from '@angular/core';
import {DomSanitizer} from '@angular/platform-browser';
import {RouterLink} from '@angular/router';
import {copyCodeOnClick} from '../layout/copy-code';
import {CreateCommand} from '../layout/create-command';
import {Logo} from '../layout/logo';
import {Seo} from '../layout/seo';
import snippet from '../../../content/_home-snippet.md';
import restartChart from '../../../content/charts/dev-warm.svg?raw';

/** The home page's title and description, for its meta tags and, in scripts/cards.mjs, its social card. */
export const HOME_PAGE = {
  title: 'Angular on Vite, one module at a time',
  description:
    "A Vite plugin whose dev server compiles only the Angular files a page asks for, with Angular's own compiler and type-checking, through ngp.",
};

@Component({
  selector: 'app-home',
  imports: [CreateCommand, Logo, RouterLink],
  templateUrl: './home.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class Home {
  protected readonly snippet = inject(DomSanitizer).bypassSecurityTrustHtml(snippet.html);
  protected readonly copyCode = copyCodeOnClick;

  constructor() {
    inject(Seo).set({...HOME_PAGE, title: `vite-plugin-ngp: ${HOME_PAGE.title}`, path: ''});
  }

  /**
   * The Performance page's restart chart, drawn by bench/charts.mjs. Inlined like the docs pages'
   * figures, so its `var(--color-...)` fills follow the theme. The cards beside it are written out
   * in home.html, so `pnpm docs:check` checks every source link.
   */
  protected readonly restartChart = inject(DomSanitizer).bypassSecurityTrustHtml(restartChart);

  /** What works beyond the dev server, each claim from status.md and the page it links. */
  protected readonly features: {path: string; fragment?: string; title: string; body: string}[] = [
    {
      path: 'type-checking',
      title: 'Type-checking',
      body: "Templates and TypeScript, checked with TypeScript 7 in a separate process. Errors show in the terminal and Vite's overlay, and fail vite build.",
    },
    {
      path: 'styles',
      title: 'Component styles',
      body: "styleUrl files go through Vite's CSS pipeline, so Sass, Less and PostCSS work, with Angular's view encapsulation. Edits update in place.",
    },
    {
      path: 'testing',
      title: 'Vitest with TestBed',
      body: "Specs compiled ahead of time, run in Node on the server platform's DOM, on jsdom, or in Chromium through browser mode. A run compiles only the specs it runs.",
    },
    {
      path: 'server-rendering',
      title: 'Server rendering',
      body: '@angular/ssr as ng new --ssr lays it out, with render modes, status codes and prerendering in vite build. Or a render function of your own.',
    },
    {
      path: 'i18n',
      title: 'Internationalization',
      body: 'i18n attributes and $localize, extraction with ngp-extract-i18n, and one translated folder per locale from a single build.',
    },
    {
      path: 'generating-code',
      title: 'Generating code',
      body: "ngp-generate writes components, services, pipes, guards and the rest as ng generate names them, with Vitest specs. A test builds and runs one of each.",
    },
    {
      path: 'creating-an-app',
      fragment: 'the-monorepo-layout',
      title: 'A monorepo',
      body: 'create-ngp --monorepo puts the app in apps/web next to a library in libs/ui, compiled from source through tsconfig paths. Built, prerendered and tested in CI.',
    },
    {
      path: 'nx',
      title: 'Nx workspaces',
      body: 'One app at a time, its libraries compiled from source through tsconfig paths. Checked on Ghostfolio, an Nx 23 workspace.',
    },
    {
      path: 'vite-plus',
      title: 'Vite+',
      body: 'vp create, vp dev, vp build and vp test on an app made or moved with Vite+, server rendering and per-locale builds included.',
    },
    {
      path: 'migrating-from-ng-build',
      title: 'Migrating from ng build',
      body: 'fileReplacements, budgets, polyfills and assets keep their angular.json names and shapes. The page says where every other build option goes.',
    },
  ];

  protected readonly steps = [
    {title: 'Vite asks for a module', body: 'The browser requests a .ts file, and Vite hands its code to the plugin.'},
    {title: 'ngp compiles that one file', body: "ngp's Rust analyzer answers for that file alone, and Angular's own template compiler generates its code."},
    {title: 'Vite does the rest', body: "The plugin returns TypeScript and a source map. Vite strips the types, and other plugins see ordinary modules."},
  ];

  /** The "When to use which" cards. Every claim is from content/comparison.md: its "At a glance" table and "Which one to pick". */
  protected readonly alternatives = [
    {
      name: 'ng serve',
      compiles: 'The whole program, before serving',
      compiler: 'ngc',
      typeChecks: 'Yes',
      pick: 'You ship an Angular app today and need it to keep working. Nothing here replaces it yet.',
    },
    {
      name: 'Analog',
      compiles: 'The whole program, before serving',
      compiler: 'ngc',
      typeChecks: 'Off by default; on with disableTypeChecking: false',
      pick: "You need Vite's plugins, file-based routing or a meta-framework in production. Set disableTypeChecking: false, so it type-checks.",
      note: 'Its opt-in fastCompile compiles per file with its own compiler and doesn’t type-check. Its experimental ngp mode runs ngp, as this plugin does, but analyzes every file at startup.',
    },
    {
      name: '@oxc-angular/vite',
      compiles: 'Per file, on request',
      compiler: 'VoidZero’s, in Rust',
      typeChecks: 'No',
      pick: 'You want the fastest builds and can do without template type-checking and Angular’s own compiler. Its maintainers call it experimental.',
    },
    {
      name: 'vite-plugin-ngp',
      compiles: 'Per file, on request',
      compiler: 'ngp: Angular’s analyzer and template compiler',
      typeChecks: 'Yes, in a separate process',
      pick: 'You want per-module compilation with Angular’s own compiler and type-checking, and can keep Angular on a minor the plugin has a release for. ngp itself is still a prototype.',
      ours: true,
    },
  ];
}
