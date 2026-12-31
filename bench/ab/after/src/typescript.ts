// The TypeScript the plugin parses with: TypeScript 6, the copy Angular's compiler uses.
//
// The package used to depend on TypeScript 7 as `typescript7: npm:typescript@7.0.2`, for the
// type-check's CLI. pnpm 11 and later linked that copy under the name `typescript` too, so inside
// the plugin `import 'typescript'` resolved to TypeScript 7 there, whose JavaScript API has no
// `ScriptTarget`: a `.ts` edit in the dev server and every template type error threw. The plugin
// now installs only TypeScript 7's platform binaries, but asking @angular/compiler-cli for its
// `typescript` still gets the app's TypeScript 6 with npm, yarn and every pnpm, because
// compiler-cli has no TypeScript of its own to confuse it with.
//
// Loaded by the first call: it adds 50 MB to the process, and a dev server rarely needs it.
import {createRequire} from 'node:module';
import type * as TS from 'typescript';

const require = createRequire(import.meta.url);

let loaded: typeof TS | undefined;

export function typescript(): typeof TS {
  return (loaded ??= createRequire(require.resolve('@angular/compiler-cli/package.json'))('typescript') as typeof TS);
}
