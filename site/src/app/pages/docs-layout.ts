import {DOCUMENT} from '@angular/common';
import {afterRenderEffect, ChangeDetectionStrategy, Component, computed, DestroyRef, type ElementRef, inject, signal, viewChild} from '@angular/core';
import {takeUntilDestroyed} from '@angular/core/rxjs-interop';
import {NavigationCancel, NavigationEnd, NavigationError, NavigationStart, Router, RouterLink, RouterLinkActive, RouterOutlet} from '@angular/router';
import {DOCS, SECTIONS, type DocEntry} from '../docs';

interface NavPage extends DocEntry {
  /** The entry a sub page sits under; its own path for a top-level entry. */
  parent: string;
  /** How many sub pages sit under this entry. */
  children: number;
}

const PAGES: NavPage[] = DOCS.map((entry, i) => {
  let parent = i;
  while (DOCS[parent].sub && parent > 0) {
    parent--;
  }
  let children = 0;
  while (!entry.sub && DOCS[i + children + 1]?.sub) {
    children++;
  }
  return {...entry, parent: DOCS[parent].path, children};
});

/**
 * The frame around every docs page: the sidebar, which collapses behind a menu button on narrow
 * screens, and the outlet the page renders into. It stays in place while pages change, so the
 * sidebar keeps its scroll position and the menu stays open until the next page has loaded.
 */
@Component({
  selector: 'app-docs-layout',
  imports: [RouterLink, RouterLinkActive, RouterOutlet],
  templateUrl: './docs-layout.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {'(document:keydown.escape)': 'closeMenu()'},
})
export class DocsLayout {
  private readonly router = inject(Router);
  private readonly document = inject(DOCUMENT);
  private readonly sidebar = viewChild.required<ElementRef<HTMLElement>>('sidebar');
  private readonly nav = viewChild.required<ElementRef<HTMLElement>>('nav');

  /** The page's route, without the leading slash, as of the last navigation that finished. */
  private readonly path = signal(this.pathOf(this.router.url));
  protected readonly current = computed(() => PAGES.find((page) => page.path === this.path()));

  /**
   * The sidebar's sections. A page's sub pages show while that page or one of them is open, as
   * other docs sites fold a group away until you're in it.
   */
  protected readonly sections = computed(() => {
    const group = this.current()?.parent;
    return SECTIONS.map((name) => ({
      name,
      pages: PAGES.filter((page) => page.section === name && (!page.sub || page.parent === group)).map((page) => ({
        ...page,
        expanded: page.children > 0 && page.path === group,
      })),
    })).filter((section) => section.pages.length > 0);
  });

  /** The docs menu on narrow screens. It closes when the page it opened has loaded. */
  protected readonly menuOpen = signal(false);
  /** Where the open menu starts: just under its button, wherever the page is scrolled to. */
  protected readonly menuTop = signal(0);
  /**
   * The route a navigation is loading, such as '/benchmarks'. A page's content is a chunk of its
   * own, so on a slow connection the link shows that it's on its way.
   */
  protected readonly pending = signal<string | null>(null);

  constructor() {
    // Leaving the docs for the home page takes the menu, and its scroll lock, with it.
    inject(DestroyRef).onDestroy(() => this.closeMenu());

    this.router.events.pipe(takeUntilDestroyed()).subscribe((event) => {
      if (event instanceof NavigationStart) {
        this.pending.set(event.url.split(/[?#]/)[0]);
      } else if (event instanceof NavigationEnd) {
        this.pending.set(null);
        this.path.set(this.pathOf(event.urlAfterRedirects));
        this.closeMenu();
      } else if (event instanceof NavigationCancel || event instanceof NavigationError) {
        this.pending.set(null);
      }
    });

    // Keep the current page in view in the sidebar: after a navigation from the pager or a link in
    // the page, on a first visit deep in the list, and when the menu opens.
    afterRenderEffect(() => {
      this.path();
      this.menuOpen();
      const nav = this.nav().nativeElement;
      const active = nav.querySelector<HTMLElement>(`a[data-path="${this.path()}"]`);
      if (!active || nav.scrollHeight <= nav.clientHeight) {
        return;
      }
      const box = nav.getBoundingClientRect();
      const link = active.getBoundingClientRect();
      if (link.top < box.top || link.bottom > box.bottom) {
        nav.scrollTop += link.top - box.top - (box.height - link.height) / 2;
      }
    });
  }

  protected toggleMenu(): void {
    if (this.menuOpen()) {
      this.closeMenu();
      return;
    }
    this.menuTop.set(this.sidebar().nativeElement.getBoundingClientRect().bottom);
    this.menuOpen.set(true);
    this.document.documentElement.classList.add('docs-menu-open');
  }

  protected closeMenu(): void {
    this.menuOpen.set(false);
    this.document.documentElement.classList.remove('docs-menu-open');
  }

  private pathOf(url: string): string {
    return url.split(/[?#]/)[0].replace(/^\//, '');
  }
}
