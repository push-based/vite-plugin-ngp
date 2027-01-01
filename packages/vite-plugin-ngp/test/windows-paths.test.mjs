// On Windows the native engine knows a file by its verbatim path (`\\?\D:\...`), and Vite by
// `D:/...`. The plugin wraps the analyzer so each side gets its own spelling: see
// src/windows-paths.ts. These run on every platform, on a stand-in for the engine; what the real
// engine does on Windows is in compiler-paths.test.mjs. Run `pnpm build` first; needs no ngp build.

import assert from 'node:assert/strict';
import * as path from 'node:path';
import {test} from 'node:test';
import {bundleStats} from '../dist/budgets.js';
import {fromEngine, vitePathOn, withWindowsPaths} from '../dist/windows-paths.js';

/** `D:/app/a.ts` or `D:\app\a.ts` to `\\?\D:\app\a.ts`, as Rust's canonicalize spells a file. */
const verbatim = (file) => '\\\\?\\' + file.replaceAll('/', '\\');

/** A stand-in for the engine: it records what each method was called with. */
function fakeEngine(overrides = {}) {
  const calls = [];
  const record = (name, result) => (...args) => {
    calls.push([name, ...args]);
    return result(...args);
  };
  return {
    calls,
    canonicalPaths: async (paths) => paths.map(verbatim),
    getMetadataForFile: record('getMetadataForFile', async (filePath) => ({filePath})),
    getTsFileForTemplate: record('getTsFileForTemplate', async (template) => [{tsFilePath: template.replace('.html', '.ts')}]),
    getFileContent: record('getFileContent', async () => 'see \\\\?\\D:\\x'),
    readResource: record('readResource', async (containingFile, url) => ({resolvedPath: containingFile.replace('a.ts', url)})),
    updateFileContent: record('updateFileContent', async (updates) => updates.map((u) => u.filePath)),
    invalidateFiles: record('invalidateFiles', async (updates) => updates.map((u) => u.filePath)),
    setEntryPoints: record('setEntryPoints', async (entryPoints) => [...entryPoints]),
    close: record('close', () => undefined),
    ...overrides,
  };
}

test('a verbatim drive path or UNC path becomes the path Vite uses, and nothing else changes', () => {
  assert.equal(fromEngine('\\\\?\\D:\\a\\app\\src\\app.css'), 'D:/a/app/src/app.css');
  assert.equal(fromEngine('\\\\?\\UNC\\server\\share\\app.ts'), '//server/share/app.ts');
  for (const value of ['D:\\a\\app.ts', 'D:/a/app.ts', '/home/app.ts', '\\\\server\\share\\x', 'see \\\\?\\D:\\x', './child']) {
    assert.equal(fromEngine(value), value);
  }
});

test('a path resolved on Windows becomes the id Vite gives the file', () => {
  // Vite's root has forward slashes, and path.resolve turns them into backslashes (#249).
  const entry = path.win32.resolve('D:/app', 'src/main.ts');
  assert.equal(entry, 'D:\\app\\src\\main.ts');
  assert.equal(vitePathOn(path.win32, entry), 'D:/app/src/main.ts');
  assert.equal(vitePathOn(path.win32, 'D:/app/src/main.ts'), 'D:/app/src/main.ts');
  assert.equal(vitePathOn(path.win32, '\\\\server\\share\\app\\src\\main.ts'), '//server/share/app/src/main.ts');
  // A backslash is a legal character in a file name everywhere else.
  assert.equal(vitePathOn(path.posix, '/app/src/a\\b.ts'), '/app/src/a\\b.ts');
});

test('a budget finds the chunk of a Windows entry by its name', () => {
  const entry = 'D:/app/src/main.ts';
  const chunk = {type: 'chunk', fileName: 'assets/index.js', name: 'index', code: '', isEntry: true, isDynamicEntry: false, imports: [], moduleIds: [entry]};
  const {files} = bundleStats({[chunk.fileName]: chunk}, [entry], []);
  assert.deepEqual(files[0].names, ['index', 'main']);
});

test('every path that goes in reaches the engine in the engine\'s own spelling', async () => {
  const engine = fakeEngine();
  const analyzer = withWindowsPaths(engine);

  await analyzer.getMetadataForFile('D:/app/a.ts');
  await analyzer.getTsFileForTemplate('D:/app/a.html');
  await analyzer.getFileContent('D:\\app\\a.ts');
  await analyzer.readResource('D:/app/a.ts', './a.css');
  await analyzer.updateFileContent([{filePath: 'D:/app/a.ts', content: 'x'}, {filePath: 'D:/app/b.ts', content: 'y'}]);
  await analyzer.invalidateFiles([{filePath: 'D:/app/a.ts', updateType: 1}]);
  await analyzer.setEntryPoints(['D:/app/main.ts']);

  assert.deepEqual(engine.calls, [
    ['getMetadataForFile', '\\\\?\\D:\\app\\a.ts'],
    ['getTsFileForTemplate', '\\\\?\\D:\\app\\a.html'],
    ['getFileContent', '\\\\?\\D:\\app\\a.ts'],
    ['readResource', '\\\\?\\D:\\app\\a.ts', './a.css'],
    ['updateFileContent', [{filePath: '\\\\?\\D:\\app\\a.ts', content: 'x'}, {filePath: '\\\\?\\D:\\app\\b.ts', content: 'y'}]],
    ['invalidateFiles', [{filePath: '\\\\?\\D:\\app\\a.ts', updateType: 1}]],
    ['setEntryPoints', ['\\\\?\\D:\\app\\main.ts']],
  ]);
});

test('with the engine\'s own translation a call reaches the analyzer at once', async () => {
  const engine = fakeEngine({canonicalPaths: () => assert.fail('answers later')});
  const analyzer = withWindowsPaths(engine, (paths) => paths.map(verbatim));
  const stale = analyzer.updateFileContent([{filePath: 'D:/app/a.ts', content: 'x'}]);
  analyzer.getMetadataForFile('D:/app/b.ts');
  assert.deepEqual(engine.calls, [
    ['updateFileContent', [{filePath: '\\\\?\\D:\\app\\a.ts', content: 'x'}]],
    ['getMetadataForFile', '\\\\?\\D:\\app\\b.ts'],
  ]);
  assert.deepEqual(await stale, ['D:/app/a.ts']);
});

test('every path that comes out is spelled the way Vite spells it, and file content is left alone', async () => {
  const content = '<p>\\\\?\\D:\\x stays in a template</p>';
  const analyzer = withWindowsPaths(
    fakeEngine({
      async getMetadataForFile(filePath) {
        return {filePath, classes: [{component: {templateUrl: {resolvedPath: '\\\\?\\D:\\app\\a.html'}, styleUrls: [{resolvedPath: '\\\\?\\D:\\app\\a.css'}], template: content}}]};
      },
      syncPaths: () => ['\\\\?\\UNC\\srv\\share\\c.ts'],
      async *analyze() {
        yield {files: [{filePath: '\\\\?\\D:\\app\\a.ts'}]};
      },
    }),
  );

  const metadata = await analyzer.getMetadataForFile('D:/app/a.ts');
  assert.equal(metadata.filePath, 'D:/app/a.ts');
  assert.equal(metadata.classes[0].component.templateUrl.resolvedPath, 'D:/app/a.html');
  assert.equal(metadata.classes[0].component.styleUrls[0].resolvedPath, 'D:/app/a.css');
  assert.equal(metadata.classes[0].component.template, content);
  assert.deepEqual(await analyzer.getTsFileForTemplate('D:/app/a.html'), [{tsFilePath: 'D:/app/a.ts'}]);
  assert.deepEqual(await analyzer.readResource('D:/app/a.ts', 'a.css'), {resolvedPath: 'D:/app/a.css'});
  assert.deepEqual(await analyzer.updateFileContent([{filePath: 'D:/app/a.ts', content: ''}]), ['D:/app/a.ts']);
  assert.deepEqual(await analyzer.canonicalPaths(['D:\\app\\a.ts']), ['D:/app/a.ts']);
  assert.equal(await analyzer.getFileContent('D:/app/a.ts'), 'see \\\\?\\D:\\x');
  assert.deepEqual(analyzer.syncPaths(), ['//srv/share/c.ts']);
  const chunks = [];
  for await (const chunk of analyzer.analyze()) chunks.push(chunk);
  assert.deepEqual(chunks, [{files: [{filePath: 'D:/app/a.ts'}]}]);
  assert.equal(analyzer.close(), undefined);
});

test('a method every object has is not taken for one that takes paths', () => {
  const analyzer = withWindowsPaths(fakeEngine());
  // Looked up in the table of path methods by name, `toString` found Object.prototype's and came
  // back as a promise.
  assert.equal(analyzer.toString(), '[object Object]');
  assert.equal(`${analyzer}`, '[object Object]');
  assert.equal(analyzer.hasOwnProperty('close'), true);
});

test('a file whose folder is gone keeps the path the engine last knew it by', async () => {
  // The engine resolves a missing file through its folder. With the folder gone too it returns
  // the path as it was asked, which is not the path it filed the file under.
  const gone = new Set();
  const engine = fakeEngine({canonicalPaths: async (paths) => paths.map((p) => (gone.has(p) ? p : verbatim(p)))});
  const analyzer = withWindowsPaths(engine);

  await analyzer.getMetadataForFile('D:/app/feature/a.ts');
  gone.add('D:/app/feature/a.ts').add('D:/app/feature/never-seen.ts');
  await analyzer.invalidateFiles([
    {filePath: 'D:/app/feature/a.ts', updateType: 1},
    {filePath: 'D:/app/feature/never-seen.ts', updateType: 1},
  ]);

  assert.deepEqual(engine.calls.at(-1), [
    'invalidateFiles',
    [
      {filePath: '\\\\?\\D:\\app\\feature\\a.ts', updateType: 1},
      {filePath: 'D:/app/feature/never-seen.ts', updateType: 1},
    ],
  ]);
});

test('an engine that cannot translate paths gets them as given, and its results are still rewritten', async () => {
  const engine = fakeEngine({
    canonicalPaths: undefined,
    getMetadataForFile: async (filePath) => ({asked: filePath, filePath: '\\\\?\\D:\\app\\a.ts'}),
  });
  assert.deepEqual(await withWindowsPaths(engine).getMetadataForFile('D:/app/a.ts'), {asked: 'D:/app/a.ts', filePath: 'D:/app/a.ts'});
});
