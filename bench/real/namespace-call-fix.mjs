// Rewrites `import * as x from 'cjs'` to `import x from 'cjs'` wherever the code calls or
// constructs `x`, using TypeScript's own quick fix for the error TypeScript reports there under
// `esModuleInterop` (TS2349 "This expression is not callable", TS2351 "not constructable").
// Nothing else changes.
//
// Why: an app written for `esModuleInterop: false` (Ever Gauzy) calls namespace imports of
// CommonJS packages, `import * as moment from 'moment'; moment()`. TypeScript 6 allows that with
// the option off. TypeScript 7, which vite-plugin-ngp's type-check runs, has no off: it reports
// every such call. A default import type-checks under both (with `allowSyntheticDefaultImports`,
// which those apps set), and bundlers give it the package's `module.exports` either way.
//
// Usage: node namespace-call-fix.mjs <app dir> <tsconfig, relative to the app> [path prefix...]
// Only files under the prefixes (relative to the app) change; default: every file of the app.
// Then `git diff` in the app gives the patch.

import {createRequire} from 'node:module';
import * as fs from 'node:fs';
import * as path from 'node:path';

const [appDir, tsconfigRel, ...prefixes] = process.argv.slice(2);
if (!appDir || !tsconfigRel) throw new Error('Usage: node namespace-call-fix.mjs <app dir> <tsconfig> [path prefix...]');
const root = path.resolve(appDir);
const ts = createRequire(path.join(root, 'package.json'))('typescript');
const CODES = [2349, 2351];
const FIX = 'invalidImportSyntax';

const parsed = ts.getParsedCommandLineOfConfigFile(path.resolve(root, tsconfigRel), {esModuleInterop: true, noEmit: true}, {
  ...ts.sys,
  onUnRecoverableConfigFileDiagnostic: (d) => {
    throw new Error(ts.flattenDiagnosticMessageText(d.messageText, '\n'));
  },
});
const files = new Map(parsed.fileNames.map((f) => [f, {version: 0, text: fs.readFileSync(f, 'utf8')}]));
const host = {
  getScriptFileNames: () => [...files.keys()],
  getScriptVersion: (f) => String(files.get(f)?.version ?? 0),
  getScriptSnapshot: (f) => {
    const known = files.get(f);
    if (known) return ts.ScriptSnapshot.fromString(known.text);
    return fs.existsSync(f) ? ts.ScriptSnapshot.fromString(fs.readFileSync(f, 'utf8')) : undefined;
  },
  getCurrentDirectory: () => root,
  getCompilationSettings: () => parsed.options,
  getDefaultLibFileName: (o) => ts.getDefaultLibFilePath(o),
  fileExists: ts.sys.fileExists,
  readFile: ts.sys.readFile,
  readDirectory: ts.sys.readDirectory,
  directoryExists: ts.sys.directoryExists,
  getDirectories: ts.sys.getDirectories,
};
const service = ts.createLanguageService(host, ts.createDocumentRegistry());
const mine = (f) =>
  !f.includes('/node_modules/') && !f.endsWith('.d.ts') && f.startsWith(root + path.sep) && (prefixes.length === 0 || prefixes.some((p) => f.startsWith(path.join(root, p))));
for (const sf of service.getProgram().getSourceFiles()) if (mine(sf.fileName) && !files.has(sf.fileName)) files.set(sf.fileName, {version: 0, text: sf.text});

let changed = 0;
let fixed = 0;
// One fix per file per round: a fix rewrites the import, and every call in the file is then fine.
for (let round = 0; round < 50; round++) {
  let any = false;
  for (const [file, state] of files) {
    if (!mine(file)) continue;
    const errors = service.getSemanticDiagnostics(file).filter((d) => CODES.includes(d.code) && d.start != null);
    if (errors.length === 0) continue;
    const d = errors[0];
    const fix = service
      .getCodeFixesAtPosition(file, d.start, d.start + d.length, [d.code], {}, {})
      .find((f) => f.fixName === FIX && /^Replace import with 'import \w+ from/.test(f.description));
    if (!fix) {
      console.error(`no quick fix for TS${d.code} at ${path.relative(root, file)}:${d.start}`);
      continue;
    }
    for (const change of fix.changes) {
      const target = files.get(change.fileName);
      if (!target || !mine(change.fileName)) continue;
      let text = target.text;
      for (const tc of [...change.textChanges].sort((a, b) => b.span.start - a.span.start)) {
        text = text.slice(0, tc.span.start) + tc.newText + text.slice(tc.span.start + tc.span.length);
      }
      if (text !== target.text) {
        if (target.version === 0) changed++;
        target.text = text;
        target.version++;
        fixed++;
        any = true;
      }
    }
  }
  if (!any) break;
}
for (const [file, state] of files) if (state.version > 0) fs.writeFileSync(file, state.text);
const left = [...files.keys()].filter(mine).flatMap((f) => service.getSemanticDiagnostics(f).filter((d) => CODES.includes(d.code)));
console.log(`${fixed} fixes in ${changed} files; ${left.length} namespace calls left`);
