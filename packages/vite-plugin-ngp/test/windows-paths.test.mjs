import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import {test} from 'node:test';
import {writeEntryTsconfig} from '../dist/entry-tsconfig.js';
test('many writers and readers', async () => {
  const outDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ngp-'));
  const errors = {};
  let old = 0;
  const count = (e) => { errors[e.code ?? e.message] = (errors[e.code ?? e.message] ?? 0) + 1; };
  for (let i = 0; i < 2000; i++) {
    await Promise.all(Array.from({length: 4}, async (_, n) => {
      const file = await writeEntryTsconfig({tsconfig: 'x.json', entries: [`/a/${i}.ts`], outDir});
      JSON.parse(await fs.readFile(file, 'utf8'));
    }).map((p) => p.catch(count)));
    // The old way, to show that this runner has the problem.
    const target = path.join(outDir, `old.${i}.json`);
    await Promise.all(Array.from({length: 4}, async (_, n) => { await fs.writeFile(`${target}.${n}`, '{}'); await fs.rename(`${target}.${n}`, target); await fs.readFile(target); }).map((p) => p.catch(() => old++)));
  }
  console.log('WINRACE', JSON.stringify(errors), 'old way failed', old);
  assert.deepEqual(errors, {});
});
