import {DOCUMENT} from '@angular/common';
import {inject, Injectable} from '@angular/core';
import {Meta, Title} from '@angular/platform-browser';

export interface PageMeta {
  title: string;
  description: string;
  /** The route, relative to the site's base: '' for the home page, 'configuration' for a page. */
  path: string;
  /** A docs page's own title, without the site's name: the article's headline and its breadcrumb. */
  heading?: string;
  /** Keep the page out of search results, such as the 404 page. */
  noindex?: boolean;
  /** The date of the page's last change, as YYYY-MM-DD, for `article:modified_time`. */
  modified?: string;
}

/** The size scripts/cards.mjs draws every social card at. */
const CARD = {width: 1200, height: 630};
const REPOSITORY = 'https://github.com/push-based/vite-plugin-ngp';
const PUSHBASED = {'@type': 'Organization', '@id': 'https://push-based.io/#organization', name: 'PushBased', url: 'https://push-based.io/'};
const WEBSITE_ID = `${SITE_URL}#website`;

/**
 * Sets a page's title, description, canonical URL, link to its markdown, social-card tags with the
 * card image, and its structured data. Runs on the server too, so the prerendered HTML carries them: link previews in
 * Slack or on X never run JS.
 */
@Injectable({providedIn: 'root'})
export class Seo {
  private readonly title = inject(Title);
  private readonly meta = inject(Meta);
  private readonly document = inject(DOCUMENT);

  set(page: PageMeta): void {
    // GitHub Pages serves each page from a folder, so its address ends in a slash.
    const url = SITE_URL + (page.path ? `${page.path}/` : '');
    // The card scripts/cards.mjs drew for this page; the 404 page shows the home page's.
    const image = `${SITE_URL}og/${page.path && !page.noindex ? page.path : 'index'}.png`;
    this.title.setTitle(page.title);
    this.meta.updateTag({name: 'description', content: page.description});
    this.meta.updateTag({property: 'og:type', content: page.path ? 'article' : 'website'});
    this.meta.updateTag({property: 'og:site_name', content: 'vite-plugin-ngp'});
    this.meta.updateTag({property: 'og:title', content: page.title});
    this.meta.updateTag({property: 'og:description', content: page.description});
    this.meta.updateTag({property: 'og:url', content: url});
    this.meta.updateTag({property: 'og:image', content: image});
    this.meta.updateTag({property: 'og:image:width', content: String(CARD.width)});
    this.meta.updateTag({property: 'og:image:height', content: String(CARD.height)});
    this.meta.updateTag({property: 'og:image:alt', content: page.title});
    this.meta.updateTag({name: 'twitter:card', content: 'summary_large_image'});
    if (page.modified) {
      this.meta.updateTag({property: 'article:modified_time', content: page.modified});
    } else {
      this.meta.removeTag('property="article:modified_time"');
    }
    // Only the stable docs at the root are indexed. Every page of `next` and of an older release
    // line stays out of search, and names the same page of the stable docs as the one to prefer.
    if (page.noindex || !SITE_VERSION.indexed) {
      this.meta.updateTag({name: 'robots', content: 'noindex'});
    } else {
      this.meta.removeTag('name="robots"');
    }
    // A page kept out of search for its own sake has no address to prefer: the 404 page's would be
    // /404/, which doesn't exist.
    this.setLink('canonical', page.noindex ? null : SITE_VERSION.rootUrl + (page.path ? `${page.path}/` : ''));
    // Each docs page's markdown copy, which prerender.mjs writes next to it, for AI crawlers and tools.
    this.setLink('alternate', page.path && !page.noindex ? `${SITE_URL}${page.path}.md` : null, 'text/markdown');
    this.setStructuredData(page.noindex || !SITE_VERSION.indexed ? null : structuredData(page, url, image));
  }

  /** The head's `<link rel="...">` (of one type, if given), pointed at `href`, or removed for null. */
  private setLink(rel: string, href: string | null, type?: string): void {
    const selector = `link[rel="${rel}"]${type ? `[type="${type}"]` : ''}`;
    let link = this.document.head.querySelector<HTMLLinkElement>(selector);
    if (!href) {
      link?.remove();
      return;
    }
    if (!link) {
      link = this.document.createElement('link');
      link.rel = rel;
      if (type) link.type = type;
      this.document.head.appendChild(link);
    }
    link.href = href;
  }

  /** One `<script type="application/ld+json">` in the head, replaced on every navigation. */
  private setStructuredData(data: object | null): void {
    let script = this.document.head.querySelector<HTMLScriptElement>('script#structured-data');
    if (!data) {
      script?.remove();
      return;
    }
    if (!script) {
      script = this.document.createElement('script');
      script.type = 'application/ld+json';
      script.id = 'structured-data';
      this.document.head.appendChild(script);
    }
    // A "</script>" inside a string would end the element early.
    script.textContent = JSON.stringify(data).replace(/</g, '\\u003c');
  }
}

/**
 * schema.org data: the site and the plugin on the home page; an article and its breadcrumb trail on
 * a docs page. Google shows the breadcrumbs in place of the URL in its results.
 */
function structuredData(page: PageMeta, url: string, image: string): object {
  const website = {'@type': 'WebSite', '@id': WEBSITE_ID, url: SITE_URL, name: 'vite-plugin-ngp', publisher: {'@id': PUSHBASED['@id']}};
  if (!page.path) {
    return {
      '@context': 'https://schema.org',
      '@graph': [
        PUSHBASED,
        {...website, description: page.description},
        {
          '@type': 'SoftwareSourceCode',
          name: 'vite-plugin-ngp',
          description: page.description,
          url: SITE_URL,
          codeRepository: REPOSITORY,
          programmingLanguage: 'TypeScript',
          runtimePlatform: 'Node.js',
          license: 'https://opensource.org/licenses/MIT',
          image,
          publisher: {'@id': PUSHBASED['@id']},
        },
      ],
    };
  }
  const heading = page.heading ?? page.title;
  return {
    '@context': 'https://schema.org',
    '@graph': [
      PUSHBASED,
      website,
      {
        '@type': 'TechArticle',
        headline: heading,
        description: page.description,
        url,
        image,
        inLanguage: 'en',
        ...(page.modified ? {dateModified: page.modified} : {}),
        isPartOf: {'@id': WEBSITE_ID},
        publisher: {'@id': PUSHBASED['@id']},
      },
      {
        '@type': 'BreadcrumbList',
        itemListElement: [
          {'@type': 'ListItem', position: 1, name: 'vite-plugin-ngp', item: SITE_URL},
          {'@type': 'ListItem', position: 2, name: heading, item: url},
        ],
      },
    ],
  };
}
