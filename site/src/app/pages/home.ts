import {ChangeDetectionStrategy, Component, type ElementRef, inject, signal, viewChild, viewChildren} from '@angular/core';
import {DomSanitizer, type SafeResourceUrl} from '@angular/platform-browser';
import {RouterLink} from '@angular/router';
import {copyCodeOnClick} from '../layout/copy-code';
import {CreateCommand} from '../layout/create-command';
import {Logo} from '../layout/logo';
import {Seo} from '../layout/seo';
import analogSnippet from '../../../content/_home-analog.md';
import cliSnippet from '../../../content/_home-cli.md';
import nxSnippet from '../../../content/_home-nx.md';
import restartChart from '../../../content/charts/dev-warm.svg?raw';

/** The home page's title and description, for its meta tags and, in scripts/cards.mjs, its social card. */
export const HOME_PAGE = {
  title: 'The bridge between Angular and Vite',
  description:
    "A Vite plugin with one job: be the bridge between Angular and Vite. It compiles your app with ngp, the Angular team's new compiler, and type-checks it.",
};

/** The recording of the livestream of 18 December 2026, on PushBased's YouTube channel. */
const STREAM_ID = 'SP89CWmwwdQ';

@Component({
  selector: 'app-home',
  imports: [CreateCommand, Logo, RouterLink],
  templateUrl: './home.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class Home {
  private readonly sanitizer = inject(DomSanitizer);

  protected readonly copyCode = copyCodeOnClick;

  /**
   * The Angular release this branch builds ngp from (toolchain/versions.env), for the callout under
   * the hero. Read from the build, so the page names its own release line on every branch: a minor
   * for a released line, `22.3`, and the exact version for a prerelease, `22.4.0-next.2`. Which
   * docs version a reader is in is the version banner's to say, not this page's.
   */
  protected readonly angular = SITE_BUILD.angular;
  protected readonly runsOn = this.angular.includes('-') ? this.angular : this.angular.split('.').slice(0, 2).join('.');

  /**
   * Setup: one tab per place a reader starts from. Each panel is written out in home.html, so
   * `pnpm docs:check` checks its links; the code beside it is a Markdown file, highlighted at build.
   * The first tab is the one in the prerendered page.
   */
  protected readonly starts = [
    {id: 'cli', label: 'An Angular CLI app'},
    {id: 'nx', label: 'An Nx workspace'},
    {id: 'analog', label: 'An Analog app'},
    {id: 'new', label: 'No app yet'},
  ] as const;
  protected readonly start = signal(0);
  private readonly startTabs = viewChildren<ElementRef<HTMLButtonElement>>('startTab');
  protected readonly cliSnippet = this.sanitizer.bypassSecurityTrustHtml(cliSnippet.html);
  protected readonly nxSnippet = this.sanitizer.bypassSecurityTrustHtml(nxSnippet.html);
  protected readonly analogSnippet = this.sanitizer.bypassSecurityTrustHtml(analogSnippet.html);

  /** Arrow keys, Home and End move between the setup tabs and select the one they land on. */
  protected moveStart(event: KeyboardEvent, from: number): void {
    const last = this.starts.length - 1;
    const to = {
      ArrowRight: from === last ? 0 : from + 1,
      ArrowLeft: from === 0 ? last : from - 1,
      Home: 0,
      End: last,
    }[event.key];
    if (to === undefined) {
      return;
    }
    event.preventDefault();
    this.start.set(to);
    this.startTabs()[to]?.nativeElement.focus();
  }

  constructor() {
    inject(Seo).set({...HOME_PAGE, title: `vite-plugin-ngp: ${HOME_PAGE.title}`, path: ''});
  }

  /**
   * The Performance page's restart chart, drawn by bench/charts.mjs. Inlined like the docs pages'
   * figures, so its `var(--color-...)` fills follow the theme. The cards above it are written out
   * in home.html, so `pnpm docs:check` checks every source link.
   */
  protected readonly restartChart = this.sanitizer.bypassSecurityTrustHtml(restartChart);

  /**
   * What the plugin takes on and what it leaves alone. The left column is status.md's "What works";
   * the right is what an app brings itself, each with the page that shows the two together.
   */
  protected readonly does = [
    'Compiles components, directives, pipes and NgModules with ngp, for the dev server, builds, server rendering and specs',
    'Updates templates and styles in the page, in place',
    'Type-checks templates and TypeScript beside the build',
    'Links Angular libraries, in pre-bundling and in builds',
    "Takes angular.json's build options under their own names: fileReplacements, budgets, polyfills, assets",
  ];
  protected readonly leaves = [
    {what: 'Routing', to: "Angular's router, or Analog's file routes"},
    {what: 'Server rendering', to: '@angular/ssr, as ng new --ssr lays it out'},
    {what: 'The dev server and the bundle', to: 'Vite and Rolldown'},
    {what: 'Running specs', to: 'Vitest'},
    {what: 'API routes, content, deployment', to: 'a meta-framework, such as Analog'},
  ];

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
      path: 'converting-a-workspace',
      title: 'Converting a workspace',
      body: 'A generator for Nx and the Angular CLI reads your build, serve and unit-test targets and writes the Vite and Vitest setup that says the same.',
    },
    {
      path: 'migrating-from-ng-build',
      title: 'Migrating from ng build',
      body: 'fileReplacements, budgets, polyfills and assets keep their angular.json names and shapes. The page says where every other build option goes.',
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
      path: 'migrating-from-analog',
      title: 'Inside Analog',
      body: "Swap Analog's angular() for ngp() and keep its file routes, API routes, content and Nitro. The page has the four lines that change.",
    },
  ];

  protected readonly steps = [
    {title: 'Vite asks for a module', body: 'The browser requests a .ts file, and Vite hands its code to the plugin.'},
    {title: 'ngp compiles that file', body: "ngp's Rust analyzer answers for that file, and Angular's own template compiler generates its code."},
    {title: 'Vite does the rest', body: "The plugin returns TypeScript and a source map. Vite strips the types, and other plugins see ordinary modules."},
  ];

  /**
   * The livestream. The chapters and their times are the ones the recap article links, so each
   * can be checked against it: https://push-based.io/article/angular-meets-vite-livestream-recap
   */
  protected readonly stream = {
    url: `https://www.youtube.com/watch?v=${STREAM_ID}`,
    recap: 'https://push-based.io/article/angular-meets-vite-livestream-recap',
    chapters: [
      {at: '3:12', seconds: 192, title: 'Why so many frameworks build on Vite', who: 'Alexander Lichter'},
      {at: '21:14', seconds: 1274, title: "Angular's history, told through its build tools", who: 'Alex Rickabaugh'},
      {at: '41:08', seconds: 2468, title: 'What an open compiler makes possible', who: ''},
      {at: '57:57', seconds: 3477, title: 'Why vite-plugin-ngp exists, and how it is built', who: 'Christopher Holder'},
      {at: '1:13:23', seconds: 4403, title: 'Beyond the build: runtimes and agents', who: ''},
      {at: '1:30:58', seconds: 5458, title: 'Your questions: the compiler on npm, and what happens to the plugin', who: ''},
    ],
  };

  /** The player's address once someone presses play; until then the page asks YouTube for nothing. */
  protected readonly playing = signal<SafeResourceUrl | null>(null);
  private readonly player = viewChild<ElementRef<HTMLElement>>('player');

  /**
   * Plays the recording in the page, from `seconds`. The poster and the chapters are ordinary links
   * to YouTube, so they work before the page hydrates, and a click with a modifier key, which asks
   * for a new tab, still gets one.
   */
  protected play(event: MouseEvent, seconds = 0): void {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) {
      return;
    }
    event.preventDefault();
    // The id is a constant and `seconds` a number from the list above, so the address is ours.
    this.playing.set(
      this.sanitizer.bypassSecurityTrustResourceUrl(
        `https://www.youtube-nocookie.com/embed/${STREAM_ID}?autoplay=1&start=${Math.trunc(seconds)}`,
      ),
    );
    this.player()?.nativeElement.scrollIntoView({block: 'nearest', behavior: 'smooth'});
  }
}
