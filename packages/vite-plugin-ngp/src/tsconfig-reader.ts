// Reads one tsconfig in a process of its own, for the dev server, and sends back what it found. See
// tsconfig.ts.
import {readTsconfig} from './tsconfig.js';

process.on('message', (file: string) => {
  void readTsconfig(file).then((contents) => process.send!(contents, () => process.disconnect!()));
});
