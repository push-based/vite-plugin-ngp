// `ng test` for the bench's spec runs (the pin's test.cli.run), in the same process: it points the
// Angular CLI at the installed Google Chrome, the browser the plugin's side runs in too, and then
// runs ng.js with the arguments it was given.
//
// @angular/build's unit-test builder launches Playwright's own Chromium unless CHROME_BIN names
// another binary. The bench doesn't install Playwright's browsers; CI has Chrome at CHROME_PATH
// (/usr/bin/google-chrome), and a Mac has it in /Applications.
import {createRequire} from 'node:module';

const chrome =
  process.env.CHROME_PATH ??
  (process.platform === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : '/usr/bin/google-chrome');

process.env.CHROME_BIN ??= chrome;
createRequire(import.meta.url)('./node_modules/@angular/cli/bin/ng.js');
