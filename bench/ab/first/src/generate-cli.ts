// ngp-generate: writes a component, service, directive, pipe, guard, interceptor or resolver into
// an Angular app built with vite-plugin-ngp. See generate.ts.
import {relative} from 'node:path';
import {parseArgs} from 'node:util';
import {ALIASES, GUARD_TYPES, SCHEMATICS, STYLES, plan, resolveSchematic, write, type GuardType, type Style} from './generate.js';

const aliasOf = (s: string) => Object.entries(ALIASES).find(([, to]) => to === s)?.[0];

const USAGE = `Usage: ngp-generate <schematic> <name> [options]

Writes Angular code into an app built with vite-plugin-ngp, as ng generate does.

Schematics:
${SCHEMATICS.map((s) => `  ${s.padEnd(12)}${aliasOf(s) ?? ''}`.trimEnd()).join('\n')}

  <name> can carry folders: admin/user-card writes under src/app/admin/.
  A library goes in libs/<name> of a monorepo made with create-ngp --monorepo, and its import
  path into tsconfig.base.json. An application goes in apps/<name>, and its scripts into the
  top package.json.

Options:
  --project <dir>       The project's folder (default: current directory). Files go under its
                        src/app, else src/lib, else src
  --flat                No folder of its own (the default for all but component)
  --no-flat             A folder of its own
  --skip-tests          No .spec.ts
  -t, --inline-template Template in the .ts (component)
  -s, --inline-style    Styles in the .ts (component)
  --style <ext>         ${STYLES.join(', ')} (component; default: that of src/styles.*, else css)
  -p, --prefix <prefix> Selector prefix (default: lib in a library, else app)
  --implements <type>   ${GUARD_TYPES.join(', ')} (guard; default CanActivate)
  --import-path <path>  What apps import a library by (default: @<root package name>/<name>)
  --route <path>        Add a lazy route to the component in src/app/app.routes.ts
  --no-export           In a library, leave src/index.ts alone (default: export the new file)
  --dry-run             Print what would be written, write nothing
  -h, --help            Show this help`;

let parsed;
try {
  parsed = parseArgs({
    allowPositionals: true,
    allowNegative: true,
    options: {
      project: {type: 'string'},
      flat: {type: 'boolean'},
      'skip-tests': {type: 'boolean'},
      'inline-template': {type: 'boolean', short: 't'},
      'inline-style': {type: 'boolean', short: 's'},
      style: {type: 'string'},
      prefix: {type: 'string', short: 'p'},
      implements: {type: 'string'},
      'import-path': {type: 'string'},
      route: {type: 'string'},
      export: {type: 'boolean'},
      'dry-run': {type: 'boolean'},
      help: {type: 'boolean', short: 'h'},
    },
  });
} catch (error) {
  console.error(`${error instanceof Error ? error.message : error}\n\n${USAGE}`);
  process.exit(1);
}
const {values, positionals} = parsed;

if (values.help || positionals.length === 0) {
  console.log(USAGE);
  process.exit(values.help ? 0 : 1);
}

function fail(message: string): never {
  console.error(`ngp-generate: ${message}`);
  process.exit(1);
}

const [schematicName, name, ...rest] = positionals;
const schematic = resolveSchematic(schematicName);
if (!schematic) {
  fail(`unknown schematic '${schematicName}'. Use one of ${SCHEMATICS.join(', ')}.`);
}
if (!name) {
  fail(`a ${schematic} needs a name: ngp-generate ${schematic} <name>.`);
}
if (rest.length > 0) {
  fail(`one name at a time; got ${positionals.slice(1).join(' ')}.`);
}
if (values.style !== undefined && !STYLES.includes(values.style as Style)) {
  fail(`unknown --style '${values.style}'. Use one of ${STYLES.join(', ')}.`);
}
if (values.implements !== undefined && !GUARD_TYPES.includes(values.implements as GuardType)) {
  fail(`unknown --implements '${values.implements}'. Use one of ${GUARD_TYPES.join(', ')}.`);
}

try {
  const files = plan({
    schematic,
    name,
    project: values.project,
    flat: values.flat,
    skipTests: values['skip-tests'],
    inlineTemplate: values['inline-template'],
    inlineStyle: values['inline-style'],
    style: values.style as Style | undefined,
    prefix: values.prefix,
    implements: values.implements as GuardType | undefined,
    importPath: values['import-path'],
    route: values.route,
    export: values.export,
  });
  if (!values['dry-run']) {
    write(files);
  }
  for (const file of files) {
    console.log(`${file.update ? 'UPDATE' : 'CREATE'} ${relative(process.cwd(), file.path)} (${Buffer.byteLength(file.content)} bytes)`);
  }
  if (values['dry-run']) {
    console.log('\nNothing written: --dry-run.');
  }
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
}
