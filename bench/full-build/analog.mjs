// Puts a checkout of the marketplace app on Analog's Angular plugin, to compare with.
import {execFileSync} from 'node:child_process';
import * as fs from 'node:fs';
import {createRequire} from 'node:module';
import * as path from 'node:path';
import {useDemo} from './app.mjs';

const ANALOG = '3.2.1';
/** Analog loads it, and the app has none. The latest for the app's Angular, 22.3. */
const ANGULAR_BUILD = '~22.3.0';

// fastCompile fails on an object spread in a template, which Angular supports since 21.1. These say
// the same without one, so the app builds.
const media = (kind, field) => [`libs/fields/${kind}/src/lib/${kind}-form-input/${kind}-form-input.html`, `{ ...chosen, ${field}: $event }`, `{ url: chosen.url, ${field}: $event }`];
const TEMPLATES = [
  ['libs/design-system/rule-builder/src/lib/rule-builder/rule-builder.html', '{ ...line.rule, value: $event }', '{ field: line.rule.field, comparison: line.rule.comparison, value: $event }'],
  media('audio', 'title'),
  media('image', 'alt'),
  media('video', 'title'),
];

/** The Vite and Rolldown that build an app. */
function bundler(app) {
  const vite = fs.realpathSync(path.join(app, 'node_modules/vite'));
  const version = (file) => JSON.parse(fs.readFileSync(file, 'utf8')).version;
  const rolldown = createRequire(path.join(vite, 'package.json')).resolve('rolldown/package.json');
  return `vite ${version(path.join(vite, 'package.json'))}, rolldown ${version(rolldown)}`;
}

/** `next` is the checkout it's compared with. */
export function prepareAnalog(app, next) {
  useDemo(app);
  execFileSync('npm', ['install', '--no-save', '--force', '--no-audit', '--no-fund', `@analogjs/vite-plugin-angular@${ANALOG}`, `@angular/build@${ANGULAR_BUILD}`], {cwd: app, stdio: 'inherit'});
  for (const [template, from, to] of TEMPLATES) {
    const file = path.join(app, template);
    const html = fs.readFileSync(file, 'utf8');
    if (!html.includes(from) && !html.includes(to)) throw new Error(`${template} has no ${from}`);
    fs.writeFileSync(file, html.replaceAll(from, to));
  }
  fs.copyFileSync(path.join(import.meta.dirname, 'vite.config.analog.mts'), path.join(app, 'apps/marketplace/vite.config.analog.mts'));
  if (bundler(app) !== bundler(next)) throw new Error(`Analog builds with ${bundler(app)}, and the plugin with ${bundler(next)}`);
  console.log(`Both build with ${bundler(app)}`);
}
