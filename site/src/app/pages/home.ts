import {ChangeDetectionStrategy, Component, inject} from '@angular/core';
import {DomSanitizer} from '@angular/platform-browser';
import {RouterLink} from '@angular/router';
import {copyCodeOnClick} from '../layout/copy-code';
import {Logo} from '../layout/logo';
import {Seo} from '../layout/seo';
import snippet from '../../../content/_home-snippet.md';

/** The home page's title and description, for its meta tags and, in scripts/cards.mjs, its social card. */
export const HOME_PAGE = {
  title: 'Angular on Vite, one module at a time',
  description:
    "A Vite plugin that compiles Angular one module at a time with ngp, Angular's Rust-and-TypeScript preprocessor, so nothing compiles the whole program first.",
};

@Component({
  selector: 'app-home',
  imports: [Logo, RouterLink],
  templateUrl: './home.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class Home {
  protected readonly snippet = inject(DomSanitizer).bypassSecurityTrustHtml(snippet.html);
  protected readonly copyCode = copyCodeOnClick;

  constructor() {
    inject(Seo).set({...HOME_PAGE, title: `vite-plugin-ngp: ${HOME_PAGE.title}`, path: ''});
  }

  protected readonly facts = [
    {value: '1.6 s', label: 'from starting the dev server to the first page of a 5,000-component app, where ng serve takes 28.4 s'},
    {value: '~110 ms', label: 'from saving a template to the update in the page, at any app size, where ng serve takes 1.8 s at 5,000 components'},
    {value: 'Identical', label: 'output, byte for byte, to a full ngp build of the same app'},
    {value: 'In place', label: 'template edits swap into the running component, so its state survives'},
  ];

  /** What works beyond the dev server, each claim from status.md and the page it links. */
  protected readonly features = [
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
      body: 'fileReplacements, budgets and polyfills keep their angular.json names and shapes. The page says where every other build option goes.',
    },
  ];

  protected readonly steps = [
    {title: 'Vite asks for a module', body: 'The browser requests a .ts file, and Vite hands its code to the plugin.'},
    {title: 'ngp compiles that one file', body: "ngp's Rust analyzer answers for that file alone, and Angular's own template compiler generates its code."},
    {title: 'Vite does the rest', body: "The plugin returns TypeScript and a source map. Vite strips the types, and other plugins see ordinary modules."},
  ];
}
