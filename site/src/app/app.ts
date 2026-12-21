import {afterNextRender, ChangeDetectionStrategy, Component, type ComponentRef, inject, signal, viewChild, ViewContainerRef} from '@angular/core';
import {DOCUMENT, ViewportScroller} from '@angular/common';
import {takeUntilDestroyed} from '@angular/core/rxjs-interop';
import {NavigationCancel, NavigationEnd, NavigationError, NavigationStart, Router, RouterLink, RouterLinkActive, RouterOutlet} from '@angular/router';
import {Logo} from './layout/logo';
import {PushbasedLogo} from './layout/pushbased-logo';
import {VersionBanner, VersionPicker} from './layout/versions';
import type {SearchDialog} from './search/search-dialog';

type Theme = 'light' | 'dark';

interface FooterLink {
  label: string;
  /** A page of this site. */
  route?: string;
  /** A file this site serves, or another site's page when `external` is set. */
  href?: string;
  external?: boolean;
}

const REPO = 'https://github.com/push-based/vite-plugin-ngp';

const FOOTER_COLUMNS: {title: string; links: FooterLink[]}[] = [
  {
    title: 'Docs',
    links: [
      {label: 'Getting started', route: '/getting-started'},
      {label: 'How it works', route: '/how-it-works'},
      {label: 'Configuration', route: '/configuration'},
      {label: 'Compatibility', route: '/compatibility'},
      {label: 'Status and limits', route: '/status'},
    ],
  },
  {
    title: 'Project',
    links: [
      {label: 'Changelog', route: '/changelog'},
      {label: 'RSS feed', href: 'changelog.xml'},
      {label: 'GitHub', href: REPO, external: true},
      {label: 'Releases', href: `${REPO}/releases`, external: true},
      {label: 'Report an issue', href: `${REPO}/issues/new`, external: true},
    ],
  },
  {
    title: 'Resources',
    links: [
      {label: 'vite-plugin-ngp on npm', href: 'https://www.npmjs.com/package/@push-based/vite-plugin-ngp', external: true},
      {label: 'create-ngp on npm', href: 'https://www.npmjs.com/package/@push-based/create-ngp', external: true},
      {label: 'llms.txt', href: 'llms.txt'},
      {label: 'PushBased', href: 'https://push-based.io/', external: true},
    ],
  },
];

@Component({
  selector: 'app-root',
  imports: [Logo, PushbasedLogo, RouterLink, RouterLinkActive, RouterOutlet, VersionBanner, VersionPicker],
  templateUrl: './app.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {'(document:keydown)': 'onKeydown($event)'},
})
export class App {
  private readonly document = inject(DOCUMENT);
  /**
   * The theme in effect. Unknown on the server, so the prerendered button carries no state and
   * both icons, and CSS shows the right one. The browser fills it in after hydration.
   */
  protected readonly theme = signal<Theme | null>(null);
  protected readonly build = SITE_BUILD;
  protected readonly footerColumns = FOOTER_COLUMNS;
  /** A navigation is loading its page. The header shows a bar, so a slow tap doesn't look ignored. */
  protected readonly navigating = signal(false);
  /** The search shortcut as the visitor's keyboard labels it. The server can't know, so it says Ctrl K. */
  protected readonly shortcut = signal('Ctrl K');

  private readonly searchHost = viewChild.required('searchHost', {read: ViewContainerRef});
  private search?: Promise<ComponentRef<SearchDialog>>;

  constructor() {
    // The router scrolls to a #fragment with window.scrollTo, which ignores the scroll-padding-top
    // that keeps headings clear of the sticky header. Give it the same offset.
    inject(ViewportScroller).setOffset(() => [0, parseFloat(getComputedStyle(this.document.documentElement).scrollPaddingTop) || 0]);

    inject(Router)
      .events.pipe(takeUntilDestroyed())
      .subscribe((event) => {
        if (event instanceof NavigationStart) {
          this.navigating.set(true);
        } else if (event instanceof NavigationEnd || event instanceof NavigationCancel || event instanceof NavigationError) {
          this.navigating.set(false);
        }
      });

    afterNextRender(() => {
      this.theme.set(this.currentTheme());
      if (/Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent)) {
        this.shortcut.set('⌘K');
      }
    });
  }

  /** ⌘K on a Mac, Ctrl+K elsewhere, opens search from anywhere. */
  protected onKeydown(event: KeyboardEvent): void {
    if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'k') {
      event.preventDefault();
      this.openSearch();
    }
  }

  protected openSearch(): void {
    this.loadSearch().then(
      (ref) => ref.instance.open(),
      (error: unknown) => console.error(error),
    );
  }

  protected prefetchSearch(): void {
    this.loadSearch().catch(() => {});
  }

  /**
   * The dialog isn't in the main bundle: its code loads on the first open, or a moment earlier when
   * the pointer or focus reaches the button. Pagefind's script and index load when it opens.
   */
  private loadSearch(): Promise<ComponentRef<SearchDialog>> {
    this.search ??= import('./search/search-dialog').then(
      ({SearchDialog}) => {
        const ref = this.searchHost().createComponent(SearchDialog);
        ref.changeDetectorRef.detectChanges();
        return ref;
      },
      (error: unknown) => {
        this.search = undefined;
        throw error;
      },
    );
    return this.search;
  }

  protected toggleTheme(): void {
    const next: Theme = this.currentTheme() === 'dark' ? 'light' : 'dark';
    this.document.documentElement.dataset['theme'] = next;
    try {
      localStorage.setItem('theme', next);
    } catch {
      // Private mode or blocked storage: the choice lasts until the page closes.
    }
    this.theme.set(next);
  }

  /** An explicit choice (set by index.html's inline script, or a toggle), else the system's. */
  private currentTheme(): Theme {
    const chosen = this.document.documentElement.dataset['theme'];
    if (chosen === 'light' || chosen === 'dark') {
      return chosen;
    }
    return this.document.defaultView?.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
}
