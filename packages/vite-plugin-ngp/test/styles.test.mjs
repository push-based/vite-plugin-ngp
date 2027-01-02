// Component stylesheets go through Vite's CSS pipeline (styles.ts, decisions 32 to 34
// in docs/decisions.md). The first tests check the rewrites on their own. The last ones run
// components through a real dev server and a real build. Run `pnpm build` first; those need an ngp
// toolchain build.

import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {build, createBuilder, createServer, normalizePath} from 'vite';
import {ngp} from '../dist/index.js';
import {devStylesheetUrl, inlineStylesheets, rewriteToUrls, scopeStylesheet, stylesheetName} from '../dist/styles.js';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const playground = path.join(repo, 'playground');
// Not the playground's own node_modules/.vite: every test file that builds or serves the
// playground would share it, and two writing the type-check tsconfig at once corrupt it.
const cacheDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '.tmp/styles-cache');
process.env.NGP_TOOLCHAIN ??= path.join(repo, 'toolchain/out');

// ngp's output for two components, cut down to the parts the rewrites look at.
const COMPILED = `
export class A { static ɵcmp = i0.ɵɵdefineComponent({type: A, selectors: [['a']], features: [i0.ɵɵExternalStylesFeature(['/app/a.scss', '/app/shared.css'])], decls: 0, vars: 0, template: function A_Template() {}}); }
export class B { static ɵcmp = i0.ɵɵdefineComponent({type: B, selectors: [['b']], features: [i0.ɵɵExternalStylesFeature(["/app/b.css"])], decls: 0, vars: 0, template: function B_Template() {}, encapsulation: 2}); }
`;

test('scopes a stylesheet to the id the runtime asks for', () => {
  const css = '.x { color: red; } :host { display: block; }';
  assert.equal(
    scopeStylesheet(css, new URLSearchParams('ngcomp=ng-c42&e=0&direct')),
    '.x[_ngcontent-ng-c42] { color: red; } [_nghost-ng-c42] { display: block; }',
  );
  // None and ShadowDom: the runtime sends an empty id.
  assert.equal(scopeStylesheet(css, new URLSearchParams('ngcomp&e=2')), null);
  // Not a component stylesheet.
  assert.equal(scopeStylesheet(css, new URLSearchParams('direct')), null);
  assert.throws(() => scopeStylesheet(css, new URLSearchParams('ngcomp=../evil')), /invalid component stylesheet id/);
});

test('drops a rule that scoping leaves without a selector, which a minifier rejects', async () => {
  // What Sass writes for a `::ng-deep { ... }` block that holds a comment, as on ThingsBoard.
  const css = '::ng-deep {\n  /* note */\n}\n::ng-deep .a { color: red; }\n@media (min-width: 1px) { ::ng-deep { color: blue; } .b { color: green; } }\n.c { content: "{"; }\n';
  const scoped = scopeStylesheet(css, new URLSearchParams('ngp-scoped'));
  assert.doesNotMatch(scoped, /note|blue/);
  assert.match(scoped, /\.a \{ color: red; \}/);
  assert.match(scoped, /@media \(min-width: 1px\) \{\s*\.b\[_ngcontent-__ngpcomp__\] \{ color: green; \} \}/);
  assert.match(scoped, /\.c\[_ngcontent-__ngpcomp__\] \{ content: "\{"; \}/);
  // Lightning CSS, which minifies CSS in `vite build`, failed with "Invalid empty selector".
  const {transform} = await import('lightningcss');
  assert.doesNotThrow(() => transform({filename: 'x.css', code: Buffer.from(scoped.replaceAll("__ngpcomp__", "c1")), minify: true}));
});

test('dev: points every external stylesheet at a flat name', () => {
  const flatNames = devStylesheetUrl({base: '/', server: {}}, 'client');
  const {code} = rewriteToUrls(COMPILED, flatNames);
  assert.match(code, /ɵɵExternalStylesFeature\(\["a\.ngp-[0-9a-f]{8}\.scss", "shared\.ngp-[0-9a-f]{8}\.css"\]\)/);
  assert.match(code, /ɵɵExternalStylesFeature\(\["b\.ngp-[0-9a-f]{8}\.css"\]\)/);
  assert.doesNotMatch(code, /\/app\//);
  assert.equal(stylesheetName('/app/a.scss'), stylesheetName('/app/a.scss'));
  assert.match(rewriteToUrls(COMPILED, flatNames, '/@ng/styles-hmr').code, /^import "\/@ng\/styles-hmr";\n/);
  assert.notEqual(stylesheetName('/app/a.scss'), stylesheetName('/other/a.scss'));
});

test('dev: with server.origin, only a page on another origin asks the dev server', () => {
  const name = stylesheetName('/app/a.scss');
  // What the expression in the compiled component gives in a browser on a page at `origin`.
  const urlOn = (config, origin) => new Function('globalThis', `return ${devStylesheetUrl(config, 'client')('/app/a.scss')}`)({location: {origin}});
  const config = {base: '/', server: {origin: 'http://localhost:5173'}};
  assert.equal(urlOn(config, 'chrome-extension://abcdef'), `http://localhost:5173/${name}`);
  // Angular adopts server-rendered <link>s under the bare name, so the dev server's own pages keep it.
  assert.equal(urlOn(config, 'http://localhost:5173'), name);
  // Vite strips `base` from every request, so the URL carries it, as Vite's own asset URLs do.
  assert.equal(urlOn({base: '/app/', server: {origin: 'http://localhost:5173'}}, 'http://localhost:8080'), `http://localhost:5173/app/${name}`);
  assert.equal(urlOn({base: '/', server: {}}, 'http://localhost:8080'), name);
  // The server renders the bare name whatever the setting, the same HTML as without it.
  assert.equal(devStylesheetUrl(config, 'server')('/app/a.scss'), JSON.stringify(name));

  const {code} = rewriteToUrls(COMPILED, devStylesheetUrl(config, 'client'));
  assert.equal(code.match(/"http:\/\/localhost:5173\/\w+\.ngp-[0-9a-f]{8}\.s?css"/g)?.length, 3);
  assert.doesNotMatch(code, /\/app\//);
  assert.doesNotMatch(rewriteToUrls(COMPILED, devStylesheetUrl(config, 'server')).code, /localhost/);
});

test('build: imports each stylesheet and scopes only the emulated ones', () => {
  const {code} = inlineStylesheets(COMPILED, new Map([['A', 0], ['B', 2]]));
  assert.match(code, /^import __ngp_style_0 from "\/app\/a\.scss\?ngp-scoped&inline";$/m);
  assert.match(code, /^import __ngp_style_1 from "\/app\/shared\.css\?ngp-scoped&inline";$/m);
  assert.match(code, /^import __ngp_style_2 from "\/app\/b\.css\?inline";$/m);
  assert.ok(code.includes(`features: [((d) => { d.styles = [__ngp_style_0.replaceAll("__ngpcomp__", '%COMP%'), __ngp_style_1.replaceAll("__ngpcomp__", '%COMP%'), ...d.styles]; })]`));
  assert.ok(code.includes(`features: [((d) => { d.styles = [__ngp_style_2, ...d.styles]; })]`));
  assert.doesNotMatch(code, /ɵɵExternalStylesFeature/);
});

test('finds a stylesheet whatever characters its path has, as ngp or oxc prints them', () => {
  const call = (...literals) => `class A { static ɵcmp = i0.ɵɵdefineComponent({type: A, features: [i0.ɵɵExternalStylesFeature([${literals.join(', ')}])]}); }`;
  for (const [literal, file] of [
    [String.raw`"/jos\u00E9/a.css"`, '/josé/a.css'],
    ['"/josé/a.css"', '/josé/a.css'],
    [String.raw`"/\uD83D\uDE00/a.css"`, '/😀/a.css'],
    [String.raw`'/\u{1F600}/\xE9.css'`, '/😀/é.css'],
    [String.raw`'/it\'s "x"/a.css'`, `/it's "x"/a.css`],
    ['"/app/[slug].css"', '/app/[slug].css'],
    ['"/app/[a](b)], c.css"', '/app/[a](b)], c.css'],
  ]) {
    const code = call(literal, '"/app/next.css"');
    assert.match(inlineStylesheets(code, new Map([['A', 2]])).code, /\[__ngp_style_0, __ngp_style_1, /, literal);
    assert.ok(inlineStylesheets(code, new Map([['A', 2]])).code.startsWith(`import __ngp_style_0 from ${JSON.stringify(`${file}?inline`)};\n`), literal);
    const {code: urls} = rewriteToUrls(code, devStylesheetUrl({base: '/', server: {}}, 'client'));
    assert.ok(urls.includes(`([${JSON.stringify(stylesheetName(file))}, ${JSON.stringify(stylesheetName('/app/next.css'))}])`), urls);
  }
});

test('dev server and build: a component in a folder with other letters, and a stylesheet with brackets', async (t) => {
  // In a folder of its own: next to other tests' apps, the name has their programs read again.
  const tmp = path.join(path.dirname(fileURLToPath(import.meta.url)), '.tmp/letters');
  await fs.mkdir(tmp, {recursive: true});
  const root = await fs.mkdtemp(path.join(tmp, 'josé-'));
  t.after(() => fs.rm(root, {recursive: true, force: true}));
  await fs.mkdir(path.join(root, 'src'));
  await fs.writeFile(path.join(root, 'index.html'), '<script type="module" src="/src/main.ts"></script>');
  await fs.writeFile(path.join(root, 'tsconfig.json'), JSON.stringify({compilerOptions: {strict: true, target: 'ES2022', module: 'preserve', skipLibCheck: true, types: []}, files: ['src/main.ts']}));
  await fs.writeFile(path.join(root, 'src/[slug].css'), 'p { color: rebeccapurple; }');
  await fs.writeFile(path.join(root, 'src/main.ts'), "import {Component} from '@angular/core';\n\n@Component({selector: 'x-a', template: '<p>a</p>', styleUrl: './[slug].css'})\nexport class A {}\n\nconsole.log(A);\n");
  const options = {root, configFile: false, logLevel: 'silent', cacheDir: path.join(root, '.vite'), plugins: [ngp({typeCheck: false})]};
  const server = await createServer({...options, optimizeDeps: {noDiscovery: true, include: []}, server: {middlewareMode: true, ws: false}});
  try {
    const {code} = await server.environments.client.transformRequest('/src/main.ts');
    const name = /ExternalStylesFeature\(\["([^"]+)"\]\)/.exec(code)[1];
    assert.equal(name, stylesheetName(normalizePath(path.join(root, 'src/[slug].css'))));
    const css = await server.environments.client.transformRequest(`/${name}?ngcomp=ng-c7&e=0&direct`);
    assert.match(css.code, /p\[_ngcontent-ng-c7\] \{ color: rebeccapurple; \}/);
  } finally {
    await server.close();
  }
  const {output} = await build({...options, build: {write: false, rollupOptions: {external: [/^@angular\//]}}});
  const code = output.map((file) => file.code ?? '').join('');
  assert.match(code, /color: ?(?:rebeccapurple|#639)/);
  assert.doesNotMatch(code, /\[slug\]\.css/);
});

test('dev server: compiles the playground SCSS and scopes it to the requested id', async () => {
  const server = await createServer({root: playground, cacheDir, logLevel: 'silent', server: {hmr: false, ws: false}});
  try {
    const client = server.environments.client;
    const component = await client.transformRequest('/src/app/pages/styles/scss-meter.ts');
    const name = component.code.match(/scss-meter\.ngp-[0-9a-f]{8}\.scss/)?.[0];
    assert.ok(name, 'expected the component to reference its stylesheet by a flat name');
    // The listener that reloads <link>s on a style edit comes in with the component.
    assert.match(component.code, /import "\/@id\/__x00__ngp:styles-hmr";/);
    // The browser resolves the name against the page, so it can arrive under any directory.
    const css = await client.transformRequest(`/router/${name}?ngcomp=ng-c7&e=0&direct`);
    assert.match(css.code, /\.meter\[_ngcontent-ng-c7\]\s+\.level-1\.on\[_ngcontent-ng-c7\] \{\s*background: #0ea5e9;/);
    assert.match(css.code, /\[_nghost-ng-c7\]/);
  } finally {
    await server.close();
  }
});

test('build: inlines the playground SCSS, scoped, into the client and server bundles', async () => {
  const builder = await createBuilder({
    root: playground,
    cacheDir,
    logLevel: 'silent',
    environments: {client: {build: {write: false}}, ssr: {build: {write: false}}},
  });
  for (const environment of [builder.environments.client, builder.environments.ssr]) {
    const output = await builder.build(environment);
    // The playground builds with i18n, which writes each locale's copy of a chunk as an asset.
    const js = [output].flat().flatMap((o) => o.output).filter((f) => f.fileName.endsWith('.js'));
    const code = js.map((f) => f.code ?? String(f.source)).join('\n');
    // assert.ok rather than assert.match, which would print the whole bundle on failure.
    const q = '["\'`]';
    assert.ok(/\.meter\[_ngcontent-__ngpcomp__\] \.level-1\.on\[_ngcontent-__ngpcomp__\]\{background:#0ea5e9\}/.test(code), `${environment.name}: scoped SCSS`);
    assert.ok(new RegExp(`\\.replaceAll\\(${q}__ngpcomp__${q},\\s*${q}%COMP%${q}\\)`).test(code), `${environment.name}: placeholder swap`);
    assert.ok(!/ɵɵExternalStylesFeature\(\[/.test(code), `${environment.name}: no external stylesheet URLs left`);
  }
});
