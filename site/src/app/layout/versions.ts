import {afterNextRender, ChangeDetectionStrategy, Component, computed, ElementRef, inject, signal, viewChild} from '@angular/core';
import {toSignal} from '@angular/core/rxjs-interop';
import {NavigationEnd, Router} from '@angular/router';
import {filter, map} from 'rxjs';

/** One docs version, as the pages workflow writes it to versions.json at the site's root. */
interface DocsVersion {
  id: string;
  label: string;
  /** Where it's served under the site's root: '' for the stable docs, else a folder such as `next/`. */
  path: string;
}

/** The current page's route, without slashes: '' for the home page, 'configuration' for a page. */
function currentRoute() {
  const router = inject(Router);
  const route = (url: string) => url.split(/[?#]/)[0].replace(/^\/|\/$/g, '');
  return toSignal(
    router.events.pipe(
      filter((event) => event instanceof NavigationEnd),
      map((event) => route(event.urlAfterRedirects)),
    ),
    {initialValue: route(router.url)},
  );
}

/** The path of `route` in the version served at `path`. */
function pageIn(path: string, route: string): string {
  return SITE_VERSION.root + path + (route ? `${route}/` : '');
}

/**
 * Follows a link to the same page in another version. A page added after that version's branch
 * was cut doesn't exist there, and GitHub Pages would show the root's 404 page, so ask first and
 * go to that version's home page instead. Lets the browser handle modified clicks: a new tab gets
 * the link as it is.
 */
async function openInVersion(event: MouseEvent, path: string, route: string): Promise<void> {
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
    return;
  }
  event.preventDefault();
  const page = pageIn(path, route);
  const found = await fetch(page, {method: 'HEAD'}).then(
    (response) => response.ok,
    () => true,
  );
  location.assign(found ? page : pageIn(path, ''));
}

/**
 * The header's version picker, like angular.dev's. It lists the versions in versions.json at the
 * site's root, read at runtime, so an old release line's build lists the versions that came after
 * it. Each entry links to the same page in that version. Hidden when there's no versions.json, as
 * in a local build, or only one version.
 */
@Component({
  selector: 'app-version-picker',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    '(document:click)': 'onDocumentClick($event)',
    '(keydown.escape)': 'close(true)',
    '(focusout)': 'onFocusOut($event)',
  },
  template: `
    @if (versions().length > 1) {
      <div class="version-picker">
        <button
          #button
          type="button"
          class="version-picker__button"
          aria-controls="version-menu"
          [attr.aria-expanded]="open()"
          (click)="open.set(!open())"
        >
          <span class="visually-hidden">Docs version: </span>{{ current()?.label ?? label }}
          <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" focusable="false">
            <path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="m6 9 6 6 6-6" />
          </svg>
        </button>
        <ul id="version-menu" class="version-picker__menu" [hidden]="!open()">
          @for (version of versions(); track version.id) {
            <li>
              <a
                [href]="href(version)"
                [attr.aria-current]="version === current() ? 'page' : null"
                (click)="go($event, version)"
              >
                <span>{{ version.label }}</span>
                @if (version.path === '') {
                  <span class="version-picker__note">stable</span>
                } @else if (version.id === 'next') {
                  <span class="version-picker__note">prerelease</span>
                }
              </a>
            </li>
          }
        </ul>
      </div>
    }
  `,
})
export class VersionPicker {
  private readonly host = inject(ElementRef<HTMLElement>);
  private readonly button = viewChild<ElementRef<HTMLButtonElement>>('button');
  private readonly route = currentRoute();

  protected readonly versions = signal<DocsVersion[]>([]);
  protected readonly open = signal(false);
  protected readonly label = SITE_VERSION.label;
  /** This build's entry: the one served from this build's base. */
  protected readonly current = computed(() => this.versions().find((v) => SITE_VERSION.root + v.path === SITE_BASE));

  constructor() {
    afterNextRender(() => {
      fetch(`${SITE_VERSION.root}versions.json`)
        .then((response) => (response.ok ? response.json() : []))
        .then(
          (versions: unknown) => this.versions.set(Array.isArray(versions) ? (versions as DocsVersion[]) : []),
          () => {},
        );
    });
  }

  protected href(version: DocsVersion): string {
    return pageIn(version.path, this.route());
  }

  protected go(event: MouseEvent, version: DocsVersion): void {
    if (version === this.current()) {
      event.preventDefault();
      this.close(true);
      return;
    }
    void openInVersion(event, version.path, this.route());
  }

  protected close(focusButton = false): void {
    if (!this.open()) {
      return;
    }
    this.open.set(false);
    if (focusButton) {
      this.button()?.nativeElement.focus();
    }
  }

  protected onDocumentClick(event: MouseEvent): void {
    if (!this.host.nativeElement.contains(event.target as Node)) {
      this.close();
    }
  }

  /** Tabbing out of the list closes it. */
  protected onFocusOut(event: FocusEvent): void {
    if (event.relatedTarget && !this.host.nativeElement.contains(event.relatedTarget as Node)) {
      this.close();
    }
  }
}

/**
 * The note above every page of `next` and of an older release line: which line the page
 * describes, and a link to the same page in the stable docs. Rendered on the server, so it's in the
 * prerendered HTML. The stable docs at the root don't show it.
 */
@Component({
  selector: 'app-version-banner',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (!indexed) {
      <div class="version-banner" role="note">
        <p class="container">
          @if (id === 'next') {
            These docs are for <strong>next</strong>, the prerelease line, built on Angular {{ angular }}.
          } @else {
            These docs are for <strong>{{ label }}</strong>, an older release line, built on Angular {{ angular }}.
          }
          <a [href]="stable()" (click)="go($event)">Read this page in the stable docs</a>.
        </p>
      </div>
    }
  `,
})
export class VersionBanner {
  private readonly route = currentRoute();

  protected readonly indexed = SITE_VERSION.indexed;
  protected readonly id = SITE_VERSION.id;
  protected readonly label = SITE_VERSION.label || SITE_VERSION.id;
  protected readonly angular = SITE_BUILD.angular;
  protected readonly stable = computed(() => pageIn('', this.route()));

  protected go(event: MouseEvent): void {
    void openInVersion(event, '', this.route());
  }
}
