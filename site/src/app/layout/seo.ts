import {DOCUMENT} from '@angular/common';
import {inject, Injectable} from '@angular/core';
import {Meta, Title} from '@angular/platform-browser';

export interface PageMeta {
  title: string;
  description: string;
  /** The route, relative to the site's base: '' for the home page, 'configuration' for a page. */
  path: string;
  /** Keep the page out of search results, such as the 404 page. */
  noindex?: boolean;
  /** The date of the page's last change, as YYYY-MM-DD, for `article:modified_time`. */
  modified?: string;
}

/** The size scripts/cards.mjs draws every social card at. */
const CARD = {width: 1200, height: 630};

/**
 * Sets a page's title, description, canonical URL and social-card tags, with the card image. Runs on the server
 * too, so the prerendered HTML carries them: link previews in Slack or on X never run JS.
 */
@Injectable({providedIn: 'root'})
export class Seo {
  private readonly title = inject(Title);
  private readonly meta = inject(Meta);
  private readonly document = inject(DOCUMENT);

  set(page: PageMeta): void {
    // GitHub Pages serves each page from a folder, so its address ends in a slash.
    const url = SITE_URL + (page.path ? `${page.path}/` : '');
    this.title.setTitle(page.title);
    this.meta.updateTag({name: 'description', content: page.description});
    this.meta.updateTag({property: 'og:type', content: page.path ? 'article' : 'website'});
    this.meta.updateTag({property: 'og:site_name', content: 'vite-plugin-ngp'});
    this.meta.updateTag({property: 'og:title', content: page.title});
    this.meta.updateTag({property: 'og:description', content: page.description});
    this.meta.updateTag({property: 'og:url', content: url});
    // The card scripts/cards.mjs drew for this page; the 404 page shows the home page's.
    this.meta.updateTag({property: 'og:image', content: `${SITE_URL}og/${page.path && !page.noindex ? page.path : 'index'}.png`});
    this.meta.updateTag({property: 'og:image:width', content: String(CARD.width)});
    this.meta.updateTag({property: 'og:image:height', content: String(CARD.height)});
    this.meta.updateTag({property: 'og:image:alt', content: page.title});
    this.meta.updateTag({name: 'twitter:card', content: 'summary_large_image'});
    if (page.modified) {
      this.meta.updateTag({property: 'article:modified_time', content: page.modified});
    } else {
      this.meta.removeTag('property="article:modified_time"');
    }
    if (page.noindex) {
      this.meta.updateTag({name: 'robots', content: 'noindex'});
    } else {
      this.meta.removeTag('name="robots"');
    }
    let canonical = this.document.head.querySelector<HTMLLinkElement>('link[rel="canonical"]');
    if (!canonical) {
      canonical = this.document.createElement('link');
      canonical.rel = 'canonical';
      this.document.head.appendChild(canonical);
    }
    canonical.href = url;
  }
}
