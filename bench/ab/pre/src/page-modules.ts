import type {EnvironmentModuleNode, HtmlTagDescriptor, Plugin, ResolvedConfig, ViteDevServer} from 'vite';
import {ServerActivity} from './type-check.js';

/** How long the server has nothing to do before a page counts as loaded. */
const LOADED_MS = 1000;
const MAX_LOAD_MS = 60_000;
/** Pages whose modules are remembered, the last ones loaded. */
const MAX_PAGES = 20;
/** An entry in the HTML: Vite has put the URLs that the browser asks for in by now. */
const MODULE_SCRIPT = /<script\b(?=[^>]*\stype=["']?module\b)[^>]*\ssrc=["']?([^"'\s>]+)/gi;

/**
 * Tells the browser which modules a page is made of when it loads that page again, as `vite build`
 * does for a chunk's imports. Without it the browser finds them one import after the other, and
 * asks again for every one, because Vite has it check each module on every load.
 *
 * The list is what the browser asked for the last time it loaded the same URL, as far as the entry
 * still leads there. Modules that a click loaded aren't in it, and a page's first load has none.
 */
export function pageModulesPlugin(isActive: () => boolean): Plugin {
  let config: ResolvedConfig;
  const pages = new Map<string, Set<string>>();
  const activity = new ServerActivity(LOADED_MS);
  let loading: Set<string> | null = null;

  const open = (page: string) => {
    const asked = pages.get(page) ?? new Set();
    pages.delete(page);
    pages.set(page, asked);
    if (pages.size > MAX_PAGES) {
      pages.delete(pages.keys().next().value!);
    }
    loading = asked;
    void activity.whenIdle(MAX_LOAD_MS).then(() => {
      if (loading === asked) {
        loading = null;
      }
    });
    return asked;
  };

  return {
    name: 'vite-plugin-ngp:page-modules',
    apply: 'serve',
    configResolved(resolved) {
      config = resolved;
    },
    configureServer(server) {
      if (!isActive()) {
        return;
      }
      server.middlewares.use((req, res, next) => {
        activity.middleware(req, res, next);
        // What imports it, or a preload, asks for a module. A `fetch` or an image doesn't.
        if (loading && req.headers['sec-fetch-dest'] === 'script') {
          loading.add(withoutTimestamp(req.originalUrl ?? req.url ?? ''));
        }
      });
    },
    transformIndexHtml: {
      order: 'post',
      handler(html, {server, originalUrl}) {
        if (!server || !originalUrl || !isActive()) {
          return;
        }
        const asked = open(originalUrl.split('?', 1)[0]!);
        return asked.size > 0 ? preloads(html, asked, server, config.base) : undefined;
      },
    },
  };
}

function preloads(html: string, asked: Set<string>, server: ViteDevServer, base: string): HtmlTagDescriptor[] {
  const graph = server.environments.client.moduleGraph;
  const urls = new Map<EnvironmentModuleNode, string>();
  for (const url of asked) {
    const mod = graph.urlToModuleMap.get(graphUrl(url, base));
    if (mod) {
      urls.set(mod, url);
    }
  }
  const entries = [...html.matchAll(MODULE_SCRIPT)].map((match) => graph.urlToModuleMap.get(graphUrl(withoutTimestamp(match[1]!), base)));
  const reached = new Set(entries.filter((mod) => mod !== undefined));
  const tags: HtmlTagDescriptor[] = [];
  for (const mod of reached) {
    const url = urls.get(mod);
    // Vite's pre-bundled packages come from the browser's cache, and get another URL when they change.
    if (url && !entries.includes(mod) && !/[?&]v=/.test(url)) {
      tags.push({tag: 'link', attrs: {rel: 'modulepreload', href: withTimestamp(url, mod.lastHMRTimestamp)}, injectTo: 'head'});
    }
    for (const imported of mod.importedModules) {
      if (urls.has(imported)) {
        reached.add(imported);
      }
    }
  }
  return tags;
}

/** A module's URL as Vite's module graph has it. */
function graphUrl(url: string, base: string): string {
  const path = base !== '/' && url.startsWith(base) ? url.slice(base.length - 1) : url;
  return path.replace(/([?&])import(?:&|$)/, '$1').replace(/[?&]$/, '');
}

/** Vite's `injectQuery`: the edit a module is asked for after, in front of what the URL has. */
function withTimestamp(url: string, timestamp: number): string {
  if (timestamp === 0) {
    return url;
  }
  const [path, query] = url.split('?', 2);
  return `${path}?t=${timestamp}${query ? `&${query}` : ''}`;
}

function withoutTimestamp(url: string): string {
  return url.replace(/([?&])t=\d+(?:&|$)/, '$1').replace(/[?&]$/, '');
}
