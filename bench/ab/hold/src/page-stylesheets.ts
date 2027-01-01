import * as fs from 'node:fs';
import * as path from 'node:path';
import {performance} from 'node:perf_hooks';
import type {DevEnvironment, Plugin} from 'vite';

// A browser paints nothing until it has the stylesheets its page links to, however much of the page
// is there. Vite starts on the page's scripts as it sends the page, and soon holds hundreds of
// modules, each waiting for the one thread that the stylesheets need too. Tailwind in Bitwarden's
// web vault, or whatever a plugin does with the first module, then comes between the browser and a
// page that only needed its CSS to show a spinner.
//
// So the modules wait for the stylesheets. That thread has them to make either way, and the app isn't
// there any later for it.
//
// Only in a server that found its packages bundled by an earlier one. A first start bundles them while
// the modules load, and Vite loads the page again when a module then turns out to need one more. The
// later the modules, the more likely that is: in Super Productivity it happened in every cold start
// that made them wait, and in none that didn't.

/**
 * How long the server's thread may have nothing to do, all in all, while the modules wait. Sass works
 * in a process of its own, and a plugin may hold a stylesheet until it has seen the page's modules, as
 * Tailwind's did in 4.0.0.
 */
const IDLE_MS = 1000;
const LOOK_MS = 50;

export class PageStylesheets {
  private making: Promise<void> | null = null;
  private isRestart: boolean | undefined;

  /** Has Vite make the stylesheets that the page at `url` links to, before the browser asks for them. */
  make(html: string, url: string, environment: DevEnvironment): void {
    if (!(this.isRestart ??= hasPackages(environment))) {
      return;
    }
    const {root, base} = environment.config;
    const links = stylesheetsOf(html)
      .map((href) => pathOf(href, url, base))
      // Those that Vite makes. One from `public`, or from another server, takes none of our time.
      .filter((link) => link !== null && fs.existsSync(path.join(root, link.pathname)));
    if (links.length === 0) {
      return;
    }
    // The browser's own request reports what's wrong with one.
    const made = Promise.all(links.map((link) => environment.transformRequest(directRequest(link!)).catch(() => null)));
    const making = whileBusy(made).then(() => {
      if (this.making === making) {
        this.making = null;
      }
    });
    this.making = making;
  }

  /** Resolves once they're made. Null when none are being made. */
  made(): Promise<void> | null {
    return this.making;
  }
}

export function pageStylesheetsPlugin(stylesheets: PageStylesheets): Plugin {
  return {
    name: 'vite-plugin-ngp:page-stylesheets',
    apply: 'serve',
    transformIndexHtml: {
      // Before Vite's own, which starts on the scripts.
      order: 'pre',
      handler(html, {server, path: url}) {
        if (server) {
          stylesheets.make(html, url, server.environments.client);
        }
      },
    },
  };
}

/** Whether Vite has the packages bundled that the page needs. One that looks for none has. */
function hasPackages({depsOptimizer}: DevEnvironment): boolean {
  return !depsOptimizer || Object.keys(depsOptimizer.metadata.optimized).length > 0;
}

/** The `href` of each `<link rel="stylesheet">`. */
export function stylesheetsOf(html: string): string[] {
  const links = html.replace(/<!--[^]*?-->/g, '').match(/<link\b[^>]*>/gi) ?? [];
  return links.flatMap((link) => {
    const attribute = (name: string) => {
      const [, double, single, bare] = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, 'i').exec(link) ?? [];
      return double ?? single ?? bare;
    };
    const href = attribute('href');
    return href && attribute('rel')?.toLowerCase() === 'stylesheet' ? [href] : [];
  });
}

type Link = Pick<URL, 'pathname' | 'search'>;

/** Where `href` is under Vite's root, decoded. Null for another server's. */
function pathOf(href: string, page: string, base: string): Link | null {
  const here = 'http://localhost';
  const url = URL.parse(href, here + page);
  if (url?.origin !== here) {
    return null;
  }
  if (base !== '/' && url.pathname.startsWith(base)) {
    url.pathname = url.pathname.slice(base.length - 1);
  }
  try {
    return {pathname: decodeURI(url.pathname), search: url.search};
  } catch {
    // A `%` of something else, such as the `%BASE_URL%` that Vite has yet to replace.
    return null;
  }
}

/** What Vite makes of a `<link>`'s request, so that the browser's finds this one's answer. */
function directRequest({pathname, search}: Link): string {
  return `${pathname}?direct${search.replace('?', '&')}`;
}

/** Resolves once `work` is done, or once this thread has had nothing to do for too long. */
async function whileBusy(work: Promise<unknown>): Promise<void> {
  const start = performance.eventLoopUtilization();
  let look: NodeJS.Timeout;
  const idled = new Promise<void>((resolve) => {
    look = setInterval(() => {
      // In all, and not at a stretch: another plugin's timer would start a stretch over for good.
      if (performance.eventLoopUtilization(start).idle >= IDLE_MS) {
        resolve();
      }
    }, LOOK_MS);
  });
  await Promise.race([work, idled]);
  clearInterval(look!);
}
