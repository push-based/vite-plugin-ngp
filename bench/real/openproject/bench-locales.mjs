// Writes src/locales/en.json, the English translations OpenProject's frontend imports before it
// bootstraps (src/app/core/setup/init-locale.ts). Rails writes that file in a real checkout
// (`rake assets:export_locales`, with i18n-js and config/i18n.yml), and the folder is gitignored,
// so a fresh clone has none. Without it the build fails to resolve the import, or, with the empty
// `{}` OpenProject's own CI writes, every label renders as `[missing "en.js..." translation]`.
//
// This does what config/i18n.yml asks of i18n-js for one locale: every key under `js`, `number`,
// `time` and `date` from config/locales/*en.yml and modules/*/config/locales/*en.yml, merged in
// that order. It reads YAML with js-yaml, already in the app's node_modules; the stricter `yaml`
// package rejects a multi-line string in config/locales/en.yml that Ruby's parser accepts. The
// date, time and number formats the rails-i18n gem adds aren't in the repo, so they're missing.
//
// Usage: node bench-locales.mjs   (from the frontend folder)

import {createRequire} from 'node:module';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {fileURLToPath} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const rails = path.resolve(here, '..');
const yaml = createRequire(path.join(here, 'package.json'))('js-yaml');
const KEYS = ['js', 'number', 'time', 'date'];

const files = [path.join(rails, 'config/locales')];
for (const m of fs.readdirSync(path.join(rails, 'modules'))) files.push(path.join(rails, 'modules', m, 'config/locales'));

const merge = (into, from) => {
  for (const [k, v] of Object.entries(from)) {
    if (v && typeof v === 'object' && !Array.isArray(v) && into[k] && typeof into[k] === 'object') merge(into[k], v);
    else into[k] = v;
  }
  return into;
};

const en = {};
let read = 0;
for (const dir of files) {
  if (!fs.existsSync(dir)) continue;
  for (const f of fs.readdirSync(dir).sort()) {
    if (!/^(js-)?en\.yml$/.test(f)) continue;
    const doc = yaml.load(fs.readFileSync(path.join(dir, f), 'utf8'))?.en ?? {};
    for (const k of KEYS) if (doc[k]) merge((en[k] ??= {}), doc[k]);
    read++;
  }
}
fs.mkdirSync(path.join(here, 'src/locales'), {recursive: true});
fs.writeFileSync(path.join(here, 'src/locales/en.json'), JSON.stringify({en}));
console.log(`bench-locales: src/locales/en.json from ${read} files, ${Object.keys(en.js ?? {}).length} js groups`);
