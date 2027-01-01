// node:path for the tests that compare paths with what Vite, the plugin and the engine report. On
// Windows those have forward slashes, and node:path's have backslashes.

import * as native from 'node:path';

const forward = (file) => file.replaceAll(native.sep, '/');
const taking = (name) => (...args) => forward(native[name](...args));

export const sep = '/';
export const [join, resolve, dirname, relative, normalize] = ['join', 'resolve', 'dirname', 'relative', 'normalize'].map(taking);
export const {basename, extname, isAbsolute, parse} = native;
