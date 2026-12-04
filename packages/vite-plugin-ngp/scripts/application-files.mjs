// Writes src/application-files.ts, the files `ngp-generate application` writes, from create-ngp's
// own monorepo: the `app` template as it lands in `apps/web`, with the single app's home page,
// which doesn't import `libs/ui`. create-ngp's templates stay the one source; this copies them.
//
//   node packages/vite-plugin-ngp/scripts/application-files.mjs           rewrite the file
//   node packages/vite-plugin-ngp/scripts/application-files.mjs --check   fail if it's out of date
//
// --check runs in the plugin's tests, so a template edit that isn't copied here fails CI.
import {mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, relative} from 'node:path';

const pkg = join(import.meta.dirname, '..');
const createNgp = join(pkg, '..', 'create-ngp');
const out = join(pkg, 'src', 'application-files.ts');

/** The title the template's index.html gets, replaced by the app's name when generating. */
export const TITLE = '%TITLE%';

/** Every file under `dir`, relative, sorted. */
function files(dir, prefix = '') {
  return readdirSync(join(dir, prefix), {withFileTypes: true})
    .flatMap((e) => (e.isDirectory() ? files(dir, join(prefix, e.name)) : [join(prefix, e.name)]))
    .sort();
}

export async function render() {
  const {scaffold} = await import(join(createNgp, 'src', 'scaffold.js'));
  const work = mkdtempSync(join(tmpdir(), 'ngp-application-files-'));
  try {
    scaffold({targetDir: work, template: 'app', packageName: TITLE, pluginVersion: '0.0.0', monorepo: true});
    const app = join(work, 'apps', 'web');
    const entries = files(app).map((file) => {
      const content =
        file === join('src', 'app', 'home.ts')
          ? readFileSync(join(createNgp, 'templates', 'app', 'src', 'app', 'home.ts'), 'utf8')
          : readFileSync(join(app, file), 'utf8');
      return `  ${JSON.stringify(relative(app, join(app, file)).split('\\').join('/'))}: ${JSON.stringify(content)},`;
    });
    return `// Written by scripts/application-files.mjs from create-ngp's templates: don't edit by hand.
// The files of an app in a create-ngp monorepo, as \`ngp-generate application\` writes them.
// ${TITLE} in index.html is the app's name.
export const APPLICATION_FILES: Record<string, string> = {
${entries.join('\n')}
};
`;
  } finally {
    rmSync(work, {recursive: true, force: true});
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const next = await render();
  if (process.argv.includes('--check')) {
    if (readFileSync(out, 'utf8') !== next) {
      console.error(`${relative(process.cwd(), out)} is out of date with create-ngp's templates. Run node packages/vite-plugin-ngp/scripts/application-files.mjs.`);
      process.exit(1);
    }
  } else {
    writeFileSync(out, next);
    console.log(`Wrote ${relative(process.cwd(), out)}.`);
  }
}
