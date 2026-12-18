// The docs versions: one build of the site per release line, each from its own branch, combined
// into one GitHub Pages site. site/versions.json on main lists them; site/README.md says how to
// add one. The pages workflow runs this in two steps:
//
//   node site/scripts/versions.mjs matrix
//     Prints `matrix=<JSON>` for $GITHUB_OUTPUT: one entry per version, with the base its build
//     is served from.
//   node site/scripts/versions.mjs assemble <parts> <out>
//     Copies each version's build, downloaded to <parts>/site-<id>, into <out>: the root version at
//     its top, every other one under its path. Then writes <out>/versions.json, which every
//     version's picker reads at runtime, so an old build's picker lists the versions that came
//     after it.
//
// `pnpm docs:check` runs readVersions() too, so a broken versions.json fails before it's deployed.

import {cp, mkdir, readFile, stat, writeFile} from 'node:fs/promises';
import * as path from 'node:path';
import {fileURLToPath} from 'node:url';

const site = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
/** Where GitHub Pages serves the site, and the root version. */
const root = process.env.SITE_ROOT ?? '/vite-plugin-ngp/';

/**
 * site/versions.json, checked. Each entry has an `id` (`next`, or a minor such as `22.3`), the
 * `label` the picker shows, the `branch` its docs build from, and the `path` it's served at under
 * the site's root: '' for the one stable, indexed version, else one folder such as `next/`.
 * Throws on the first problem.
 */
export async function readVersions(file = path.join(site, 'versions.json')) {
  const versions = JSON.parse(await readFile(file, 'utf8'));
  const where = path.relative(process.cwd(), file);
  if (!Array.isArray(versions) || versions.length === 0) throw new Error(`${where}: expected a non-empty array`);
  for (const [i, v] of versions.entries()) {
    const at = `${where}[${i}]`;
    for (const key of ['id', 'label', 'branch', 'path']) {
      if (typeof v?.[key] !== 'string') throw new Error(`${at}: "${key}" must be a string`);
    }
    if (!/^[\w.-]+$/.test(v.id)) throw new Error(`${at}: id "${v.id}" may only have letters, digits, ".", "-" and "_"`);
    if (!v.label || !v.branch) throw new Error(`${at}: "label" and "branch" can't be empty`);
    if (v.path !== '' && !/^[\w.-]+\/$/.test(v.path)) throw new Error(`${at}: path "${v.path}" must be '' or one folder ending in "/", such as "next/"`);
  }
  for (const key of ['id', 'path']) {
    const seen = versions.map((v) => v[key]);
    const twice = seen.find((value, i) => seen.indexOf(value) !== i);
    if (twice !== undefined) throw new Error(`${where}: two versions have the ${key} "${twice}"`);
  }
  if (!versions.some((v) => v.path === '')) throw new Error(`${where}: one version needs the path '', the stable docs at the root`);
  return versions;
}

/** What each build's picker reads: no branches, which only the workflow needs. */
export function runtimeVersions(versions) {
  return versions.map(({id, label, path}) => ({id, label, path}));
}

// Run as a script, not when check-docs.ts imports readVersions().
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [command, ...args] = process.argv.slice(2);
  if (command === 'matrix') {
    const versions = await readVersions();
    console.log(`matrix=${JSON.stringify(versions.map((v) => ({...v, base: root + v.path})))}`);
  } else if (command === 'assemble' && args.length === 2) {
    await assemble(...args);
  } else {
    console.error('usage: versions.mjs matrix | assemble <parts> <out>');
    process.exit(2);
  }
}

async function assemble(parts, out) {
  const versions = await readVersions();
  // The root version first: the others go into folders inside it, and must not land on its files.
  for (const v of versions.toSorted((a, b) => a.path.length - b.path.length)) {
    const to = path.join(out, v.path);
    if (v.path && (await exists(to))) throw new Error(`assemble: the root version already has ${v.path}, so ${v.id} can't go there`);
    await mkdir(to, {recursive: true});
    await cp(path.join(parts, `site-${v.id}`), to, {recursive: true});
    console.log(`assemble: ${v.id} (${v.branch}) → ${root}${v.path}`);
  }
  await writeFile(path.join(out, 'versions.json'), JSON.stringify(runtimeVersions(versions), null, 2) + '\n');
  console.log(`assemble: wrote versions.json (${versions.length} versions)`);
}

async function exists(file) {
  return stat(file).then(
    () => true,
    () => false,
  );
}
