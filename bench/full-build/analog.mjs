// Puts a checkout of the marketplace app on Analog's Angular plugin, to compare with.
import {execFileSync} from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';

const ANALOG = '3.2.1';

// fastCompile fails on an object spread in a template, which Angular supports since 21.1. These say
// the same without one, so the app builds.
const media = (kind, field) => [`libs/fields/${kind}/src/lib/${kind}-form-input/${kind}-form-input.html`, `{ ...chosen, ${field}: $event }`, `{ url: chosen.url, ${field}: $event }`];
const TEMPLATES = [
  ['libs/design-system/rule-builder/src/lib/rule-builder/rule-builder.html', '{ ...line.rule, value: $event }', '{ field: line.rule.field, comparison: line.rule.comparison, value: $event }'],
  media('audio', 'title'),
  media('image', 'alt'),
  media('video', 'title'),
];

/** `next` is the checkout it's compared with. Both build with the same Rolldown. */
export function prepareAnalog(app, next) {
  const {version} = JSON.parse(fs.readFileSync(path.join(next, 'node_modules/rolldown/package.json'), 'utf8'));
  execFileSync('npm', ['install', '--no-save', '--force', '--no-audit', '--no-fund', `@analogjs/vite-plugin-angular@${ANALOG}`, `rolldown@${version}`], {cwd: app, stdio: 'inherit'});
  for (const [template, from, to] of TEMPLATES) {
    const file = path.join(app, template);
    const html = fs.readFileSync(file, 'utf8');
    if (!html.includes(from) && !html.includes(to)) throw new Error(`${template} has no ${from}`);
    fs.writeFileSync(file, html.replaceAll(from, to));
  }
  fs.copyFileSync(path.join(import.meta.dirname, 'vite.config.analog.mts'), path.join(app, 'apps/marketplace/vite.config.analog.mts'));
  const versions = ['@analogjs/vite-plugin-angular', 'rolldown', 'vite', '@angular/core'].map((name) => `${name} ${JSON.parse(fs.readFileSync(path.join(app, 'node_modules', name, 'package.json'), 'utf8')).version}`);
  console.log(versions.join(', '));
}
