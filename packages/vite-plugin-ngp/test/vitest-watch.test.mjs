// Watch mode under Vitest, for a component outside Vitest's root, as a library in a monorepo is
// (an app next to libs/ui). Vitest's watcher, like Vite's, watches only the root, so a template
// out there is watched only because the plugin adds it. Editing it has to rerun the spec with the
// new template. Run `pnpm build` first; needs an ngp toolchain build.

import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createRequire} from 'node:module';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import {test} from 'node:test';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {toolchain} from './fixture.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const fixture = path.join(here, 'fixtures', 'vitest-specs');
const vitestBin = path.join(path.dirname(createRequire(import.meta.url).resolve('vitest/package.json')), 'vitest.mjs');

/** `.tmp/vitest-watch/app`, the fixture's setup and tsconfig, and a spec of `libs/ui/badge.ts`. */
async function workspace(more) {
  // Inside the repo, so Angular and Vitest resolve from its node_modules.
  const dir = path.join(here, '.tmp', 'vitest-watch');
  await fs.rm(dir, {recursive: true, force: true});
  const app = path.join(dir, 'app');
  const lib = path.join(dir, 'libs', 'ui');
  await fs.mkdir(path.join(app, 'src'), {recursive: true});
  await fs.mkdir(lib, {recursive: true});
  await fs.cp(path.join(fixture, 'tsconfig.json'), path.join(app, 'tsconfig.json'));
  await fs.cp(path.join(fixture, 'src', 'setup.ts'), path.join(app, 'src', 'setup.ts'));
  await fs.writeFile(
    path.join(app, 'vitest.config.mjs'),
    `import {defineConfig} from 'vitest/config';
import {ngp} from ${JSON.stringify(pathToFileURL(path.join(here, '..', 'dist', 'index.js')).href)};

export default defineConfig({
  cacheDir: '.vite',
  plugins: [ngp({toolchain: process.env.NGP_TOOLCHAIN})],
  test: {environment: 'node', setupFiles: ['src/setup.ts']},
});
`,
  );
  await fs.writeFile(
    path.join(app, 'src', 'badge.spec.ts'),
    `import {TestBed} from '@angular/core/testing';
import {expect, test} from 'vitest';
import {Badge} from '../../libs/ui/badge';

test('the badge renders its template', async () => {
  const fixture = TestBed.createComponent(Badge);
  await fixture.whenStable();
  expect(fixture.nativeElement.textContent.trim()).toBe('before');
});
`,
  );
  await fs.writeFile(
    path.join(lib, 'badge.ts'),
    "import {Component} from '@angular/core';\n\n@Component({selector: 'ui-badge', templateUrl: './badge.html'})\nexport class Badge {}\n",
  );
  await fs.writeFile(path.join(lib, 'badge.html'), '<span>before</span>\n');
  await more?.(lib);
  return {dir, app, template: path.join(lib, 'badge.html')};
}

/**
 * Runs `vitest --watch`, waits for the first run, calls `edit(template, printed)`, then waits for the
 * rerun. `printed` is what Vitest says from then on, and `more` writes more files before the start.
 */
async function rerunAfter(edit, more) {
  const {dir, app, template} = await workspace(more);
  const vitest = spawn(process.execPath, [vitestBin, '--watch'], {
    cwd: app,
    env: {...process.env, NO_COLOR: '1', CI: '', NGP_TOOLCHAIN: toolchain},
  });
  let output = '';
  vitest.stdout.on('data', (chunk) => (output += chunk));
  vitest.stderr.on('data', (chunk) => (output += chunk));
  /** Resolves once `pattern` matches the output after `from`, or fails after 30 seconds. */
  async function waitFor(pattern, from = 0) {
    const deadline = Date.now() + 30_000;
    while (!pattern.test(output.slice(from))) {
      assert.ok(Date.now() < deadline, `no ${pattern} in Vitest's output:\n${output}`);
      assert.equal(vitest.exitCode, null, `Vitest exited:\n${output}`);
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
  try {
    await waitFor(/Tests\s+1 passed/);
    await waitFor(/Waiting for file changes/);
    const before = output.length;
    await edit(template, () => output.slice(before));
    // The rerun compiles the component again with the new template, so the spec now fails on it.
    await waitFor(/Tests\s+1 failed/, before);
    assert.match(output.slice(before), /Expected: "before"\s+Received: "after"/);
  } finally {
    vitest.kill();
    await new Promise((resolve) => (vitest.exitCode === null ? vitest.once('exit', resolve) : resolve()));
    await fs.rm(dir, {recursive: true, force: true, maxRetries: 3, retryDelay: 50});
  }
}

test('vitest watch reruns a spec when a template outside its root is edited', () =>
  rerunAfter((template) => fs.writeFile(template, '<span>after</span>\n')));

test('a template read halfway through a save reruns the spec with what the save wrote', () =>
  // A save empties the file, then writes it. Here the two steps are far enough apart for the
  // watcher to report the empty file, and close enough that it drops the second report.
  rerunAfter(async (template) => {
    await fs.truncate(template);
    await new Promise((resolve) => setTimeout(resolve, 20));
    await fs.writeFile(template, '<span>after</span>\n');
  }));

test('vitest watch reruns a spec that waited for a file which is there now', () =>
  rerunAfter(async (template) => {
    const lib = path.dirname(template);
    const badge = await fs.readFile(path.join(lib, 'badge.ts'), 'utf8');
    // The component has no words until the file it imports is there, in the root, which is watched.
    await fs.writeFile(path.join(lib, 'badge.ts'), badge.replace('\n\n', "\nimport {WORDS} from '../../app/src/words';\n\n").replace("templateUrl: './badge.html'", 'template: WORDS'));
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    await fs.writeFile(path.join(lib, '../../app/src/words.ts'), "export const WORDS = '<span>after</span>';\n");
  }));

test('files that no spec has anything to do with rerun none, with a warning in a module', () =>
  rerunAfter(
    async (template, printed) => {
      // As a coverage report does it: its folder is emptied, and has new files after every run.
      const coverage = path.join(path.dirname(template), '../../app/coverage');
      for (let i = 0; i < 4; i++) {
        await fs.rm(coverage, {recursive: true, force: true});
        await fs.mkdir(coverage);
        await Promise.all(['index', 'badge.ts', 'other'].map((name) => fs.writeFile(path.join(coverage, `${name}.html`), `<html>${i}</html>`)));
        await new Promise((resolve) => setTimeout(resolve, 600));
      }
      assert.doesNotMatch(printed(), /RERUN/);
      await fs.writeFile(template, '<span>after</span>\n');
    },
    async (lib) => {
      await fs.writeFile(path.join(lib, 'other.ts'), "import {Component} from '@angular/core';\n\n@Component({selector: 'ui-other', template: ''})\nexport class Other {}\n");
      // An import that the template doesn't use.
      await fs.writeFile(path.join(lib, 'badge.ts'), "import {Component} from '@angular/core';\nimport {Other} from './other';\n\n@Component({selector: 'ui-badge', imports: [Other], templateUrl: './badge.html'})\nexport class Badge {}\n");
    },
  ));
