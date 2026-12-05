// On Windows the native engine returns verbatim paths (`\\?\D:\...`), which Vite can't resolve
// (#148). The plugin wraps the analyzer so they lose the prefix. These run on every platform: they
// call the wrapper directly. Run `pnpm build` first; needs no ngp build.

import assert from 'node:assert/strict';
import {test} from 'node:test';
import {stripVerbatim, withoutVerbatimPaths} from '../dist/windows-paths.js';

test('a verbatim drive path or UNC path loses its prefix, and nothing else changes', () => {
  assert.equal(stripVerbatim('\\\\?\\D:\\a\\app\\src\\app.css'), 'D:\\a\\app\\src\\app.css');
  assert.equal(stripVerbatim('\\\\?\\UNC\\server\\share\\app.ts'), '\\\\server\\share\\app.ts');
  for (const value of ['D:\\a\\app.ts', 'D:/a/app.ts', '/home/app.ts', '\\\\server\\share\\x', 'see \\\\?\\D:\\x']) {
    assert.equal(stripVerbatim(value), value);
  }
});

test('results are stripped in promises, async streams, sync returns and nested objects', async () => {
  const content = '<p>\\\\?\\D:\\x stays in a template</p>';
  const engine = {
    calls: 0,
    async getMetadataForFile(file) {
      this.calls++;
      return {classes: [{component: {templateUrl: {resolvedPath: '\\\\?\\D:\\app\\a.html'}, styleUrls: [{resolvedPath: '\\\\?\\D:\\app\\a.css'}], template: content}}], file};
    },
    async invalidateFiles() {
      return ['\\\\?\\D:\\app\\a.ts', 'D:\\app\\b.ts'];
    },
    canonicalPaths() {
      return ['\\\\?\\UNC\\srv\\share\\c.ts'];
    },
    async *analyze() {
      yield {files: [{filePath: '\\\\?\\D:\\app\\a.ts'}]};
    },
    close() {
      return undefined;
    },
  };
  const analyzer = withoutVerbatimPaths(engine);

  const metadata = await analyzer.getMetadataForFile('D:/app/a.ts');
  assert.equal(engine.calls, 1, 'the method runs on the engine itself');
  assert.equal(metadata.file, 'D:/app/a.ts');
  assert.equal(metadata.classes[0].component.templateUrl.resolvedPath, 'D:\\app\\a.html');
  assert.equal(metadata.classes[0].component.styleUrls[0].resolvedPath, 'D:\\app\\a.css');
  assert.equal(metadata.classes[0].component.template, content);
  assert.deepEqual(await analyzer.invalidateFiles([]), ['D:\\app\\a.ts', 'D:\\app\\b.ts']);
  assert.deepEqual(analyzer.canonicalPaths(), ['\\\\srv\\share\\c.ts']);
  const chunks = [];
  for await (const chunk of analyzer.analyze()) chunks.push(chunk);
  assert.deepEqual(chunks, [{files: [{filePath: 'D:\\app\\a.ts'}]}]);
  assert.equal(analyzer.close(), undefined);
});
