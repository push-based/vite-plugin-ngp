// Parses a build's translation files while the app compiles and bundles (`parseOnThread` in i18n.ts).
// Sends one message for each file, in the order it got them.

import {parentPort, workerData} from 'node:worker_threads';
import {readTranslationFile} from './i18n.js';
import {OutputCache} from './output-cache.js';

export interface TranslationWorkerData {
  files: string[];
  cache: {dir: string; scope: string} | null;
}

const {files, cache} = workerData as TranslationWorkerData;
const output = cache && new OutputCache(cache.dir, cache.scope);

for (const file of files) {
  parentPort!.postMessage(await readTranslationFile(file, output).catch((error: Error) => ({error})));
}
