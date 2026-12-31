// Libraries are linked and optimized on threads (src/library-threads.ts). These check that a
// module comes back as linking and optimizing it here gives it, and that what goes wrong reaches
// whoever asked. Run `pnpm build` first.

import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import {createRequire} from 'node:module';
import * as path from 'node:path';
import {test} from 'node:test';
import {onLibraryThread} from '../dist/library-threads.js';
import {link} from '../dist/linker.js';
import {optimize} from '../dist/optimizer.js';

const require = createRequire(import.meta.url);
const plain = (result) => result && {code: result.code, map: JSON.parse(JSON.stringify(result.map))};

test('a library is linked and optimized as it is without a thread, with and without source maps', async () => {
  const dir = path.join(path.dirname(require.resolve('@angular/common/package.json')), 'fesm2022');
  const files = (await fs.readdir(dir)).filter((name) => name.endsWith('.mjs')).map((name) => path.join(dir, name));
  let linked = 0;
  await Promise.all(
    files.flatMap((file) =>
      [true, false].map(async (sourceMaps) => {
        const args = [await fs.readFile(file, 'utf8'), file, false, sourceMaps];
        const result = await onLibraryThread({type: 'link', args});
        assert.deepEqual(plain(result), plain(link(...args)), file);
        assert.equal(result ? result.map.mappings === '' : false, Boolean(result) && !sourceMaps, file);
        linked += result ? 1 : 0;
        const next = [result?.code ?? args[0], file, {sideEffectFree: true, sourceMaps}];
        assert.deepEqual(plain(await onLibraryThread({type: 'optimize', args: next})), plain(optimize(...next)), file);
      }),
    ),
  );
  assert.ok(linked > 0);
});

test('a module that cannot be linked rejects with the linker’s message, and the thread goes on', async () => {
  const declaration = (metadata) => `import * as i0 from '@angular/core';\nexport class A {}\nA.ɵprov = i0.ɵɵngDeclareInjectable({minVersion: '12.0.0', version: '22.0.0', ngImport: i0, type: A${metadata}});\n`;
  const ask = (code) => onLibraryThread({type: 'link', args: [code, '/app/node_modules/a/a.mjs']});
  const [broken, fine] = await Promise.allSettled([ask(declaration(', ...extra')), ask(declaration(''))]);
  assert.match(broken.reason.message, /Failed to link ɵɵngDeclareInjectable in .*a\.mjs/);
  assert.match(fine.value.code, /ɵɵdefineInjectable/);
});
