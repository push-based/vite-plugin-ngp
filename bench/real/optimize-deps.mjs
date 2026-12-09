// Writes real/<name>/bench-optimize-deps.txt: the dependencies Vite pre-bundled for a real app's
// specs in Vitest's browser mode, read from the optimizer's metadata after a complete run of every
// spec file. The app's vitest.config.ngp.mjs puts them in optimizeDeps.include, so a cold run
// pre-bundles them at startup. Without it, a dependency only compiled code imports (one Vite's
// scan of the spec sources can't see) is found mid-run, Vite re-optimizes and reloads the
// browser, and Vitest's run doesn't survive that.
//
// Run every spec file under Vitest with the cache kept until a run logs no "optimized
// dependencies changed", then: node real/optimize-deps.mjs <name>

import * as fs from 'node:fs';
import * as path from 'node:path';
import {BENCH, REAL_DIR} from '../lib/apps.mjs';

const name = process.argv[2];
const pin = JSON.parse(fs.readFileSync(path.join(BENCH, 'real', `${name}.json`), 'utf8'));
const dir = path.join(REAL_DIR, name, pin.root ?? '.');
const cache = path.join(dir, pin.test.ngp.caches[0], 'vitest');
const [hash] = fs.readdirSync(cache).filter((d) => fs.existsSync(path.join(cache, d, 'deps/_metadata.json')));
const {optimized} = JSON.parse(fs.readFileSync(path.join(cache, hash, 'deps/_metadata.json'), 'utf8'));
// Vitest pre-bundles its own browser runtime ('vitest', 'vitest > chai' and the like) itself.
const OWN = /^(vitest|chai|expect-type|magic-string|tinybench|vite\/module-runner|pathe|tinyrainbow|@vitest\/)(\/|$)/;
const deps = Object.keys(optimized)
  .filter((d) => !d.includes(' > ') && !OWN.test(d))
  .sort();
const file = path.join(BENCH, 'real', name, 'bench-optimize-deps.txt');
fs.writeFileSync(
  file,
  [
    `# What Vite pre-bundled for ${pin.label}'s specs in Vitest's browser mode, after a complete run of every`,
    `# spec file; vitest.config.ngp.mjs puts them in optimizeDeps.include. Written by bench/real/optimize-deps.mjs.`,
    ...deps,
  ].join('\n') + '\n',
);
console.log(`${file}: ${deps.length} dependencies`);
