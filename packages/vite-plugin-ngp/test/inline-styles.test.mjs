// `inlineStyleLanguage` and `processInlineCss`: inline `styles` compiled by Vite's CSS pipeline
// before ngp scopes them (decision 96 in docs/decisions.md). The `inline-styles` fixture's card
// has SCSS in its `styles` that uses a partial, and its banner has SCSS that uses none. The
// `inline-css` fixture's chip has plain CSS with an `@import`, which goes through Vite by default.
// Run `pnpm build` first; needs an ngp toolchain build, and `sass`.

import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import * as fs from 'node:fs/promises';
import {createRequire} from 'node:module';
import * as path from './paths.mjs';
import {test} from 'node:test';
import {createServer, normalizePath, resolveConfig} from 'vite';
import {ngp} from '../dist/index.js';
import {inlineStylePreprocessor} from '../dist/styles.js';
import {build, copyFixture, readOutput, recordingLogger, toolchain} from './fixture.mjs';

/**
 * The card's first inline style in compiled code, as `<color> <padding>`: compiled and scoped,
 * with the partial's color and `$gap * 2`. Undefined when it isn't there.
 */
function cardStyle(code) {
  const match = /\[_nghost-%COMP%\]\s+\.title\[_ngcontent-%COMP%\]\s*\{\s*color: (#[0-9a-f]{6});\s*padding: (\d+px);/.exec(code);
  return match ? `${match[1]} ${match[2]}` : undefined;
}
const vitestBin = path.join(path.dirname(createRequire(import.meta.url).resolve('vitest/package.json')), 'vitest.mjs');

/** Compiled code with the line breaks of its string literals as line breaks, as in the CSS. */
const unescaped = (code) => code.replaceAll('\\r', '').replaceAll('\\n', '\n');
/** Longer than the plugin's 50 ms batch window, with room for Sass. */
const SETTLE_MS = 400;

async function until(condition) {
  const deadline = Date.now() + 10_000;
  while (!(await condition()) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/**
 * The chip's inline style in compiled code, as `<the host's display> | <the chip's declarations>`:
 * the imported file's rule inlined, and both rules scoped. Undefined when it isn't there.
 */
function chipStyle(code) {
  const match = /\[_nghost-%COMP%\]\s*\{\s*display: ([\w-]+);\s*\}\s*\.chip\[_ngcontent-%COMP%\]\s*\{\s*([^}]*?)\s*\}/.exec(code);
  return match ? `${match[1]} | ${match[2].replace(/\s+/g, ' ')}` : undefined;
}

/** A PostCSS plugin that writes `size: x` out as `width: x; height: x`, as Vite's `css.postcss`. */
const postcss = {
  plugins: [
    {
      postcssPlugin: 'test-size',
      Once(root) {
        root.walkDecls('size', (decl) => {
          decl.cloneBefore({prop: 'width'});
          decl.prop = 'height';
        });
      },
    },
  ],
};

/**
 * A dev server on a copy of a fixture, with what it sent over the client's HMR channel. `watched`
 * is a file in `src` the watcher has to have seen before a test edits anything.
 */
async function serve(label, options, {fixture = 'inline-styles', watched = '_theme.scss', config = {}} = {}) {
  const root = await copyFixture(fixture, label);
  const server = await createServer({
    ...config,
    root,
    cacheDir: path.join(root, '.vite'),
    configFile: false,
    logLevel: 'silent',
    plugins: [ngp({toolchain, typeCheck: false, ...options})],
    // Or Vite reloads the page once it has bundled the packages it found.
    optimizeDeps: {noDiscovery: true},
    server: {middlewareMode: true, ws: false},
  });
  // Edits made before the watcher has seen the files would go unreported. And the watcher can
  // still report the copy itself for a moment, which would count as an edit to the partial.
  await until(() => server.watcher.getWatched()[path.join(root, 'src')]?.includes(watched));
  await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
  const sent = [];
  const hot = server.environments.client.hot;
  const send = hot.send.bind(hot);
  hot.send = (payload, ...rest) => {
    sent.push(payload);
    return send(payload, ...rest);
  };
  return {
    root,
    server,
    sent,
    updates: () => sent.filter((p) => p.type === 'custom' && p.event === 'angular:component-update').map((p) => decodeURIComponent(p.data.id)),
    reloads: () => sent.filter((p) => p.type === 'full-reload'),
    card: async (environment = 'client') => unescaped((await server.environments[environment].transformRequest('/src/card.ts')).code),
    chip: async (environment = 'client') => unescaped((await server.environments[environment].transformRequest('/src/chip.ts')).code),
    /** The update module the plugin serves for a component, as the browser would fetch it. */
    update: (id) =>
      new Promise((resolve, reject) => {
        const res = {getHeader: () => undefined, setHeader: () => {}, once: () => {}, end: (body) => resolve(unescaped(body))};
        const req = {url: `/src/@ng/component?c=${encodeURIComponent(id)}`, method: 'GET', headers: {}};
        server.middlewares.handle(req, res, (error) => reject(error ?? new Error(`${req.url} wasn't served`)));
      }),
  };
}

test('rejects a language Vite has no preprocessor for', () => {
  assert.throws(() => ngp({inlineStyleLanguage: 'stylus'}), /inlineStyleLanguage must be 'css', 'scss', 'sass' or 'less', not "stylus"/);
});

test('compiles an inline style once, until the style or a file it read changes', async () => {
  const root = await copyFixture('inline-styles', 'preprocessor');
  const preprocess = inlineStylePreprocessor(await resolveConfig({root, configFile: false, logLevel: 'silent'}, 'serve'), 'scss');
  const style = {css: `@use './theme';\n.a { color: theme.$accent; }`, file: path.join(root, 'src/card.ts'), className: 'Card', index: 0};
  const first = await preprocess(style);
  assert.match(first.css, /\.a \{\s*color: #0ea5e9;\s*\}/);
  // The partial, resolved from the component's folder, with the path as Vite writes paths.
  assert.deepEqual(first.dependencies, [normalizePath(path.join(root, 'src/_theme.scss'))]);
  assert.equal(await preprocess(style), first, 'the same style, with its partial untouched, is compiled once');

  await fs.writeFile(path.join(root, 'src/_theme.scss'), '$accent: #dc2626;\n');
  assert.match((await preprocess(style)).css, /color: #dc2626/);
  assert.match((await preprocess({...style, css: '$c: blue; .a { color: $c; }'})).css, /color: blue/);

  // A Sass error says which component's style it's in, and isn't kept: the fix compiles.
  await assert.rejects(preprocess({...style, css: '.a { color: $missing; }'}), /src\/card\.ts \(Card inline style 1\): \[sass\] Undefined variable/);
  assert.match((await preprocess({...style, css: '.a { color: red; }'})).css, /color: red/);
});

test('without inlineStyleLanguage, inline styles are CSS: Sass in one reaches the page as written', async () => {
  const {server, card} = await serve('plain', {});
  try {
    const code = await card();
    assert.ok(code.includes('$gap: 4px'), 'the SCSS is in the output, uncompiled');
    assert.equal(cardStyle(code), undefined);
  } finally {
    await server.close();
  }
});

test('dev server: compiles inline styles before ngp scopes them, and updates them in place', async () => {
  const {root, server, sent, updates, reloads, card, update} = await serve('dev', {inlineStyleLanguage: 'scss'});
  try {
    const code = await card();
    assert.equal(cardStyle(code), '#0ea5e9 8px');
    assert.match(code, /\.footer\[_ngcontent-%COMP%\]\s*\{\s*margin: 0;/);
    // ViewEncapsulation.None: compiled, and not scoped.
    assert.match(code, /\.banner \{\s*color: #111827;\s*\}/);
    assert.ok(!code.includes('$gap') && !code.includes('$ink') && !code.includes('@use'), 'no SCSS left in the output');
    // A <style> element in a template isn't one of `styles`: ngp finds it when it parses the template.
    assert.match(code, /\.plain\[_ngcontent-%COMP%\]\s*\{\s*color: black;/);
    // The server's compiler, which renders the page, compiles them the same.
    assert.equal(cardStyle(await card('ssr')), '#0ea5e9 8px');

    // An edit to the style itself: the update module carries the compiled CSS.
    const file = path.join(root, 'src/card.ts');
    const source = await fs.readFile(file, 'utf8');
    await fs.writeFile(file, source.replace('$gap: 4px', '$gap: 6px'));
    await until(() => updates().length > 0);
    await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
    assert.deepEqual(updates(), ['src/card.ts@Card']);
    assert.equal(reloads().length, 0);
    assert.equal(cardStyle(await update('src/card.ts@Card')), '#0ea5e9 12px');
    // The server has the edit too, and keeps this module until something invalidates it.
    assert.equal(cardStyle(await card('ssr')), '#0ea5e9 12px');

    // An edit to the partial it uses: only the component that read it is updated, in place.
    sent.length = 0;
    // On a busy machine the watcher can report the write twice: when it empties the file, and after it.
    await fs.writeFile(path.join(root, 'src/_theme.scss'), '$accent: #dc2626;\n');
    await until(() => updates().length > 0);
    await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
    assert.deepEqual([...new Set(updates())], ['src/card.ts@Card']);
    assert.equal(reloads().length, 0);
    assert.equal(cardStyle(await update('src/card.ts@Card')), '#dc2626 12px');
    // And a page that loads now compiles with the partial as it is, on the server too.
    assert.equal(cardStyle(await card()), '#dc2626 12px');
    assert.equal(cardStyle(await card('ssr')), '#dc2626 12px');

    // A save empties the file before it writes it, and the watcher may report it in between.
    sent.length = 0;
    const partial = await fs.open(path.join(root, 'src/_theme.scss'), 'w');
    await new Promise((resolve) => setTimeout(resolve, 70));
    await partial.write('$accent: #16a34a;\n');
    await partial.close();
    await until(() => updates().length > 0);
    await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
    assert.deepEqual([...new Set(updates())], ['src/card.ts@Card']);
    assert.equal(reloads().length, 0);
    assert.equal(cardStyle(await update('src/card.ts@Card')), '#16a34a 12px');
  } finally {
    await server.close();
  }
});

test('dev server: a Sass error fails the module, naming the component, and the fix reloads the page', async () => {
  const {root, server, sent, reloads, card} = await serve('error', {inlineStyleLanguage: 'scss'});
  try {
    assert.equal(cardStyle(await card()), '#0ea5e9 8px');
    // The error is in the partial: the update can't be made, so the page reloads and shows it.
    const partial = path.join(root, 'src/_theme.scss');
    await fs.writeFile(partial, '$other: #dc2626;\n');
    await until(() => reloads().length > 0);
    await assert.rejects(card(), /src\/card\.ts \(Card inline style 1\): \[sass\] Undefined variable/);

    // The component isn't running, so there's nothing to update in place: the fix reloads too.
    await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
    sent.length = 0;
    await fs.writeFile(partial, '$accent: #dc2626;\n');
    await until(() => reloads().length > 0);
    assert.equal(reloads().length, 1);
    assert.equal(cardStyle(await card()), '#dc2626 8px');
  } finally {
    await server.close();
  }
});

test('dev server without HMR: a partial is a watched file of the component, so its edit reloads', async () => {
  const {root, server, reloads, card} = await serve('no-hmr', {inlineStyleLanguage: 'scss', hmr: false});
  try {
    assert.equal(cardStyle(await card()), '#0ea5e9 8px');
    await fs.writeFile(path.join(root, 'src/_theme.scss'), '$accent: #dc2626;\n');
    await until(() => reloads().length > 0);
    assert.equal(reloads().length, 1);
    assert.equal(cardStyle(await card()), '#dc2626 8px');
  } finally {
    await server.close();
  }
});

test('build: compiled inline styles reach the bundle, and an edited partial misses the output cache', async () => {
  const root = await copyFixture('inline-styles', 'build');
  const bundle = async () => unescaped((await readOutput(path.join(root, 'dist'))).filter((f) => f.name.endsWith('.js')).map((f) => f.content).join('\n'));
  const {logger, messages} = recordingLogger();
  const options = {inlineStyleLanguage: 'scss', typeCheck: false, budgets: [{type: 'anyComponentStyle', maximumWarning: '10b'}]};

  await build(root, options, {logger});
  let code = await bundle();
  assert.equal(cardStyle(code), '#0ea5e9 8px');
  assert.match(code, /\.banner \{\s*color: #111827;\s*\}/);
  assert.ok(!code.includes('$gap') && !code.includes('$ink'), 'no SCSS left in the bundle');
  // `anyComponentStyle` measures an inline style as it's shipped: the 78 bytes of CSS that Sass
  // wrote, not the SCSS in the file, which is twice that.
  const measured = messages.warnings.find((w) => w.includes('src/card.ts (Card inline style 1) exceeded maximum budget'));
  assert.match(measured ?? messages.warnings.join('\n'), /with a total of 78 bytes/);

  // The second build finds the first one's output in the cache, keyed by the compiled styles.
  await fs.writeFile(path.join(root, 'src/_theme.scss'), '$accent: #dc2626;\n');
  await build(root, options, {logger});
  code = await bundle();
  assert.equal(cardStyle(code), '#dc2626 8px');
});

test('vitest: specs get compiled inline styles, and watch mode reruns them when a partial is edited', async () => {
  const root = await copyFixture('inline-styles', 'vitest');
  const vitest = spawn(process.execPath, [vitestBin, '--watch'], {cwd: root, env: {...process.env, NO_COLOR: '1', CI: '', NGP_TOOLCHAIN: toolchain}});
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
    await fs.writeFile(path.join(root, 'src/_theme.scss'), '$accent: #dc2626;\n');
    // The rerun compiles the component again with the partial as it is, so the spec now fails on it.
    await waitFor(/Tests\s+1 failed/, before);
    assert.match(output.slice(before), /Expected: "#0ea5e9"\s+Received: "#dc2626"/);
  } finally {
    vitest.kill();
    await new Promise((resolve) => (vitest.exitCode === null ? vitest.once('exit', resolve) : resolve()));
  }
});

test('processInlineCss: false ships plain-CSS inline styles as written, whatever the PostCSS config', async () => {
  const {server, chip} = await serve('css-plain', {processInlineCss: false}, {fixture: 'inline-css', watched: 'base.css', config: {css: {postcss}}});
  try {
    const code = await chip();
    // The @import is left for the browser, and `size` for nobody.
    assert.match(code, /@import '\.\/base\.css';\s*\.chip\[_ngcontent-%COMP%\]\s*\{\s*color: #0ea5e9;\s*size: 2rem;/);
    assert.equal(chipStyle(code), undefined);
  } finally {
    await server.close();
  }
});

test('plain CSS, dev server: by default Vite inlines @imports and applies PostCSS, and edits update in place', async () => {
  const {root, server, updates, reloads, chip, update} = await serve('css-dev', {}, {fixture: 'inline-css', watched: 'base.css', config: {css: {postcss}}});
  try {
    // The imported file's rule is in the style, scoped with it, and `size` went through PostCSS.
    const compiled = 'inline-block | color: #0ea5e9; width: 2rem; height: 2rem;';
    const code = await chip();
    assert.equal(chipStyle(code), compiled);
    // No @import left for the browser. The decorator's own text, kept in dev, still has one.
    assert.doesNotMatch(code, /@import[^;]*;\s*\.chip\[_ngcontent/);
    assert.equal(chipStyle(await chip('ssr')), compiled);

    // An edit to the imported file updates the component that imported it, in place.
    await fs.writeFile(path.join(root, 'src/base.css'), ':host {\n  display: block;\n}\n');
    await until(() => updates().length > 0);
    await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
    assert.deepEqual([...new Set(updates())], ['src/chip.ts@Chip']);
    assert.equal(reloads().length, 0);
    const edited = compiled.replace('inline-block', 'block');
    assert.equal(chipStyle(await update('src/chip.ts@Chip')), edited);
    assert.equal(chipStyle(await chip()), edited);
    assert.equal(chipStyle(await chip('ssr')), edited);
  } finally {
    await server.close();
  }
});

test('plain CSS, build: the processed CSS reaches the bundle', async () => {
  const root = await copyFixture('inline-css', 'css-build');
  await build(root, {typeCheck: false}, {config: {css: {postcss}}});
  const code = unescaped((await readOutput(path.join(root, 'dist'))).filter((f) => f.name.endsWith('.js')).map((f) => f.content).join('\n'));
  assert.equal(chipStyle(code), 'inline-block | color: #0ea5e9; width: 2rem; height: 2rem;');
  assert.ok(!code.includes('base.css'), 'no @import left in the bundle');
});
