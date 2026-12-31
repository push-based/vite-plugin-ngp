// Parses a build's translation files while the app compiles and bundles (`parseOnThread` in i18n.ts).
// Sends one message for each file, in the order it got them.

import * as fs from 'node:fs';
import {parentPort, workerData} from 'node:worker_threads';
import {parseTranslationFile} from './i18n.js';

for (const file of workerData as string[]) {
  parentPort!.postMessage(await parseTranslationFile(file, fs.readFileSync(file, 'utf8')).catch((error: Error) => ({error})));
}
