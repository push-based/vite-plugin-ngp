// The `subresourceIntegrity` option: `integrity` hashes on the built page's scripts, stylesheets
// and preloads, and an import map with the hashes of the chunks no tag loads, as `ng build` writes
// them with angular.json's `subresourceIntegrity`.

import {createHash} from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type {Plugin} from 'vite';
import {EXTRACT_ENV} from './i18n.js';
import {seeTroubleshooting} from './troubleshooting.js';

/** Validates the option: a boolean, as in angular.json. */
export function validateSubresourceIntegrity(value: unknown): asserts value is boolean | undefined {
  if (value === undefined || typeof value === 'boolean') {
    return;
  }
  throw new Error(`[vite-plugin-ngp] subresourceIntegrity must be true or false, not ${JSON.stringify(value)}` + seeTroubleshooting('invalid-option'));
}

/**
 * Adds `integrity` to the tags of each page the browser build writes, as the CLI's application
 * builder does with `subresourceIntegrity`:
 *
 * - a SHA-384 hash on every `<script src>`, `<link rel="stylesheet">`, `modulepreload`, `preload`
 *   and `prefetch` that loads a file of the build, and `crossorigin` where the tag has none, except
 *   on a module preload, which is fetched with CORS anyway;
 * - an import map, `<script type="importmap">{"integrity": {...}}</script>`, right after
 *   `<base>`, with the hash of every other chunk, so the browser checks the chunks that `import()`
 *   loads too.
 *
 * It runs in `generateBundle`, after every other plugin's (`order: 'post'`, and it comes after the
 * i18n plugin), so the hashes are of the bytes that get written: minified, and translated for each
 * locale. The server build, the prerendered pages and the service worker manifest are made from the
 * page after that. A file the `assets` option copies gets a hash where a tag loads it, as
 * angular.json's `scripts` do, which the `convert` generator turns into copied files. A file from
 * `public/` doesn't, as the CLI adds none to a tag of yours that loads one, and a copied page is left
 * as it is: it isn't the app's.
 *
 * @param folders Each locale's folder below the outDir with `i18n`, else `['']`.
 * @param isCopiedAsset Whether the `assets` option copied a file, by its name below a locale's folder.
 */
export function subresourceIntegrityPlugin(folders: () => string[], isCopiedAsset: (fileName: string) => boolean): Plugin {
  return {
    name: 'vite-plugin-ngp:subresource-integrity',
    // Not while extracting i18n messages: that build writes nothing.
    apply: (_config, env) => env.command === 'build' && process.env[EXTRACT_ENV] !== '1',

    generateBundle: {
      order: 'post',
      handler(_output, bundle) {
        const config = this.environment.config;
        if (config.consumer !== 'client') {
          return;
        }
        const publicDir = config.publicDir;
        const isPublic = (name: string) => publicDir !== '' && fs.existsSync(path.join(publicDir, name)) && fs.statSync(path.join(publicDir, name)).isFile();
        const all = folders();
        for (const folder of all) {
          const prefix = folder ? `${folder}/` : '';
          // A locale at the root of the output leaves out the other locales' folders.
          const others = all.filter((other) => other !== folder && other.startsWith(prefix)).map((other) => `${other}/`);
          // The files of this folder, by their name below it, with what gets written.
          const files = new Map<string, {contents: string | Uint8Array; module: boolean; copied: boolean}>();
          for (const file of Object.values(bundle)) {
            if (!file.fileName.startsWith(prefix)) {
              continue;
            }
            const name = file.fileName.slice(prefix.length);
            if (others.some((other) => name.startsWith(other)) || isPublic(name)) {
              continue;
            }
            // With i18n every chunk is an asset by now, written once per locale. A .js file that
            // isn't copied is a chunk; a copied one is a classic script, as angular.json's `scripts`.
            const copied = isCopiedAsset(name);
            files.set(name, {contents: file.type === 'chunk' ? file.code : file.source, module: name.endsWith('.js') && !copied, copied});
          }
          for (const file of Object.values(bundle)) {
            const name = file.fileName.slice(prefix.length);
            if (file.type !== 'asset' || !file.fileName.startsWith(prefix) || !name.endsWith('.html') || !files.has(name) || files.get(name)!.copied) {
              continue;
            }
            file.source = addIntegrity(String(file.source), name, files);
          }
        }
      },
    },
  };
}

/** The `integrity` value for some bytes, as the CLI writes it. */
export function integrityOf(contents: string | Uint8Array): string {
  return `sha384-${createHash('sha384').update(contents).digest('base64')}`;
}

/** A tag that loads a file, and the attribute that names it. */
const TAG = /<(script|link)\b((?:[^>"']|"[^"]*"|'[^']*')*)>/gi;
const ATTRIBUTE = /([^\s=/]+)(?:\s*=\s*("[^"]*"|'[^']*'|[^\s"'>]+))?/g;

function attributesOf(source: string): Map<string, string> {
  const attributes = new Map<string, string>();
  for (const [, name, value] of source.matchAll(ATTRIBUTE)) {
    attributes.set(name!.toLowerCase(), value === undefined ? '' : value.replace(/^["']|["']$/g, ''));
  }
  return attributes;
}

/**
 * One page with its tags hashed and the import map added. `page` and the keys of `files` are names
 * below one folder of the output.
 */
function addIntegrity(html: string, page: string, files: Map<string, {contents: string | Uint8Array; module: boolean; copied: boolean}>): string {
  const pageDir = path.posix.dirname(page) === '.' ? '' : path.posix.dirname(page);
  /** The file a URL in the page loads, and the part of the URL before the file's name. */
  const fileOf = (url: string): {name: string; prefix: string} | null => {
    const bare = url.replace(/[?#].*$/, '');
    if (bare === '' || bare.startsWith('data:')) {
      return null;
    }
    // A relative URL, from the page's folder.
    if (!/^[a-z][a-z\d+.-]*:|^\//i.test(bare)) {
      const name = path.posix.normalize(path.posix.join(pageDir, bare));
      if (files.has(name)) {
        return {name, prefix: bare.slice(0, bare.length - path.posix.relative(pageDir, name).length)};
      }
    }
    // An absolute one ends in the file's name: after Vite's `base`, or after a URL `renderBuiltUrl` gave.
    let best: string | null = null;
    for (const name of files.keys()) {
      if (bare.endsWith(`/${name}`) && (best === null || name.length > best.length)) {
        best = name;
      }
    }
    return best === null ? null : {name: best, prefix: bare.slice(0, bare.length - best.length)};
  };

  const hinted = new Set<string>();
  let prefix: string | null = null;
  let out = html.replace(TAG, (tag: string, element: string, source: string) => {
    const attributes = attributesOf(source);
    const kind = element.toLowerCase();
    const rel = (attributes.get('rel') ?? '').toLowerCase();
    if (attributes.has('integrity') || (kind === 'link' && !['stylesheet', 'modulepreload', 'preload', 'prefetch'].includes(rel))) {
      return tag;
    }
    const url = attributes.get(kind === 'script' ? 'src' : 'href');
    const file = url === undefined ? null : fileOf(url);
    if (file === null) {
      return tag;
    }
    const {contents, module} = files.get(file.name)!;
    if (module) {
      hinted.add(file.name);
      prefix ??= file.prefix;
    }
    const added = [`integrity="${integrityOf(contents)}"`];
    if (!attributes.has('crossorigin') && rel !== 'modulepreload') {
      added.unshift('crossorigin="anonymous"');
    }
    const end = tag.endsWith('/>') ? '/>' : '>';
    return `${tag.slice(0, tag.length - end.length).trimEnd()} ${added.join(' ')}${end === '/>' ? ' />' : '>'}`;
  });

  // The chunks that `import()` and the chunks' own imports load, which no tag names.
  if (prefix !== null) {
    const integrity: Record<string, string> = {};
    for (const [name, {contents, module}] of [...files].sort(([a], [b]) => a.localeCompare(b))) {
      if (module && !hinted.has(name)) {
        const url = path.posix.relative(pageDir, name);
        integrity[prefix === '' ? `./${url}` : `${prefix}${url}`] = integrityOf(contents);
      }
    }
    if (Object.keys(integrity).length > 0) {
      const map = `<script type="importmap">${JSON.stringify({integrity}).replace(/</g, '\\u003c')}</script>`;
      // After <base>, which its URLs resolve against, and ahead of every module script. Without
      // one, ahead of the first script or link, which keeps <meta charset> in the first 1024 bytes.
      out = /<base\b[^>]*>/i.test(out)
        ? out.replace(/<base\b[^>]*>/i, (base) => `${base}\n    ${map}`)
        : /<(script|link)\b/i.test(out)
          ? out.replace(/<(script|link)\b/i, (tag) => `${map}\n    ${tag}`)
          : out.replace(/<head\b[^>]*>/i, (head) => `${head}\n    ${map}`);
    }
  }
  return out;
}
