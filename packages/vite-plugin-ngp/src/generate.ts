// What `ngp-generate` writes: Angular's building blocks, as the Angular CLI's own schematics write
// them (@schematics/angular, Angular 21), with specs for Vitest. It needs no angular.json: the
// project is a folder, and the files go under its `src/app`, `src/lib` or `src`. A library goes
// under `libs/` in a monorepo from create-ngp, which `tsconfig.base.json` marks.
import {existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {dirname, join, relative, resolve, sep} from 'node:path';

export const SCHEMATICS = ['component', 'service', 'directive', 'pipe', 'guard', 'interceptor', 'resolver', 'library'] as const;
export type Schematic = (typeof SCHEMATICS)[number];

/** The Angular CLI's short names, so `ngp-generate c user-card` works as `ng g c user-card` does. */
export const ALIASES: Record<string, Schematic> = {c: 'component', s: 'service', d: 'directive', p: 'pipe', g: 'guard', r: 'resolver', lib: 'library'};

export const STYLES = ['css', 'scss', 'sass', 'less', 'none'] as const;
export type Style = (typeof STYLES)[number];

export const GUARD_TYPES = ['CanActivate', 'CanActivateChild', 'CanDeactivate', 'CanMatch'] as const;
export type GuardType = (typeof GUARD_TYPES)[number];

export interface GenerateOptions {
  schematic: Schematic;
  /** `user-card`, or with folders: `admin/user-card`. Any case; files are dasherized. */
  name: string;
  /** The project's folder. Default: the current directory. */
  project?: string;
  /** No folder of its own. Default: false for a component, true for everything else. */
  flat?: boolean;
  skipTests?: boolean;
  inlineTemplate?: boolean;
  inlineStyle?: boolean;
  /** Default: the extension of `src/styles.*` in the project, else `css`. */
  style?: Style;
  /** Selector prefix. Default: `lib` in a project with `src/lib`, else `app`. */
  prefix?: string;
  /** For a guard. Default `CanActivate`. */
  implements?: GuardType;
  /** For a library: the name apps import it by. Default `@<scope>/<name>`, the scope from the root package's name. */
  importPath?: string;
}

export interface GeneratedFile {
  /** Absolute. */
  path: string;
  content: string;
  /** An existing file this changes, rather than a new one. */
  update?: boolean;
}

export function resolveSchematic(name: string): Schematic | undefined {
  return ALIASES[name] ?? SCHEMATICS.find((s) => s === name);
}

/** `UserCard`, `userCard` and `user_card` all give `user-card`. */
export function dasherize(text: string): string {
  return text
    .replace(/([a-z\d])([A-Z])/g, '$1-$2')
    .replace(/[\s_.]+/g, '-')
    .toLowerCase();
}

/** `user-card` gives `userCard`. */
export function camelize(text: string): string {
  return dasherize(text).replace(/-([a-z\d])/g, (_, c: string) => c.toUpperCase());
}

/** `user-card` gives `UserCard`. */
export function classify(text: string): string {
  const camel = camelize(text);
  return camel.charAt(0).toUpperCase() + camel.slice(1);
}

/** The folder new files go under: `src/app` for an app, `src/lib` for a library, else `src`. */
export function sourceRoot(project: string): string {
  for (const candidate of ['src/app', 'src/lib', 'src']) {
    if (existsSync(join(project, candidate))) {
      return join(project, candidate);
    }
  }
  throw new Error(`${project} has no src folder. Run ngp-generate in a project's folder, or pass --project <dir>.`);
}

function defaultStyle(project: string): Style {
  for (const ext of ['scss', 'sass', 'less'] as const) {
    if (existsSync(join(project, 'src', `styles.${ext}`))) {
      return ext;
    }
  }
  return 'css';
}

const SEGMENT = /^[a-zA-Z][\w-]*$/;

/**
 * The files a schematic writes, without writing them. Throws on a bad name or option, and on a
 * file that already exists: nothing is ever overwritten.
 */
export function plan(options: GenerateOptions): GeneratedFile[] {
  const segments = options.name.split(/[/\\]+/).filter(Boolean);
  const bad = segments.find((s) => !SEGMENT.test(s));
  if (segments.length === 0 || bad !== undefined) {
    throw new Error(`"${options.name}" isn't a name: use letters, digits and dashes, starting with a letter, with / between folders.`);
  }
  if (options.schematic === 'library') {
    if (segments.length > 1) {
      throw new Error(`A library goes straight under libs/: "${options.name}" has folders in it.`);
    }
    return refuseTaken(planLibrary(segments[0], options));
  }
  const project = resolve(options.project ?? '.');
  const root = sourceRoot(project);
  const name = segments.pop() as string;
  const flat = options.flat ?? options.schematic !== 'component';
  const dir = join(root, ...segments.map(dasherize), ...(flat ? [] : [dasherize(name)]));
  const prefix = options.prefix ?? (root.endsWith(`${sep}lib`) ? 'lib' : 'app');
  const files = render(options.schematic as Exclude<Schematic, 'library'>, name, {
    prefix,
    style: options.style ?? defaultStyle(project),
    inlineTemplate: options.inlineTemplate ?? false,
    inlineStyle: options.inlineStyle ?? false,
    guardType: options.implements ?? 'CanActivate',
  });
  return refuseTaken(
    Object.entries(files)
      .filter(([file]) => !(options.skipTests && file.endsWith('.spec.ts')))
      .map(([file, content]) => ({path: join(dir, file), content})),
  );
}

function refuseTaken(files: GeneratedFile[]): GeneratedFile[] {
  const taken = files.filter((f) => !f.update && existsSync(f.path));
  if (taken.length > 0) {
    throw new Error(`Not overwriting ${taken.map((f) => relative(process.cwd(), f.path)).join(', ')}.`);
  }
  return files;
}

/** The folder above `from`, or `from` itself, that holds `tsconfig.base.json`. */
export function findWorkspace(from: string): string | undefined {
  for (let dir = resolve(from); ; dir = dirname(dir)) {
    if (existsSync(join(dir, 'tsconfig.base.json'))) {
      return dir;
    }
    if (dirname(dir) === dir) {
      return undefined;
    }
  }
}

/** `@shop` for a root package named `shop` or `@shop/anything`. */
export function workspaceScope(workspace: string): string {
  let name = 'workspace';
  try {
    name = JSON.parse(readFileSync(join(workspace, 'package.json'), 'utf8')).name || name;
  } catch {
    // No package.json, or not JSON: the fallback name.
  }
  return name.startsWith('@') ? name.split('/')[0] : `@${name}`;
}

/**
 * A library under `libs/<name>`, compiled from source with the apps that import it: a component,
 * an index, a Vitest project, and a path alias in `tsconfig.base.json`, which apps resolve with
 * Vite's `resolve.tsconfigPaths`.
 */
function planLibrary(rawName: string, options: GenerateOptions): GeneratedFile[] {
  const workspace = findWorkspace(options.project ?? '.');
  if (!workspace) {
    throw new Error(
      'A library needs a monorepo: no tsconfig.base.json here or above. Start one with `npm create @push-based/ngp -- --monorepo`.',
    );
  }
  const name = dasherize(rawName);
  const dir = join(workspace, 'libs', name);
  const importPath = options.importPath ?? `${workspaceScope(workspace)}/${name}`;
  const basePath = join(workspace, 'tsconfig.base.json');
  let base;
  try {
    base = JSON.parse(readFileSync(basePath, 'utf8'));
  } catch {
    throw new Error(`Can't read ${relative(process.cwd(), basePath)} as JSON, so can't add ${importPath} to its paths. Is there a comment in it?`);
  }
  base.compilerOptions ??= {};
  base.compilerOptions.paths ??= {};
  if (base.compilerOptions.paths[importPath]) {
    throw new Error(`tsconfig.base.json already maps ${importPath}. Pick another name, or pass --import-path.`);
  }
  base.compilerOptions.paths[importPath] = [`./libs/${name}/src/index.ts`];
  const component = render('component', name, {
    prefix: options.prefix ?? 'lib',
    style: options.style ?? 'css',
    inlineTemplate: options.inlineTemplate ?? false,
    inlineStyle: options.inlineStyle ?? false,
    guardType: 'CanActivate',
  });
  const files: Record<string, string> = {
    'tsconfig.json': `{
  "extends": "../../tsconfig.base.json",
  "compilerOptions": {
    "types": []
  },
  "include": ["src/**/*.ts"]
}
`,
    'vitest.config.ts': VITEST_CONFIG,
    'src/index.ts': `export * from './lib/${name}/${name}';\n`,
    'src/test-setup.ts': TEST_SETUP,
    ...Object.fromEntries(Object.entries(component).map(([file, content]) => [`src/lib/${name}/${file}`, content])),
  };
  return [
    ...Object.entries(files)
      .filter(([file]) => !(options.skipTests && file.endsWith('.spec.ts')))
      .map(([file, content]) => ({path: join(dir, file), content})),
    {path: basePath, content: JSON.stringify(base, null, 2) + '\n', update: true},
  ];
}

/** The same as an app's in create-ngp's monorepo, so a library's specs run as the app's do. */
const VITEST_CONFIG = `import { defineConfig } from 'vitest/config';
import { ngp } from '@push-based/vite-plugin-ngp';

// Specs run in Node on Domino, the DOM Angular renders with on the server. The Testing page on
// https://push-based.github.io/vite-plugin-ngp/testing/ has the jsdom and browser-mode setups.
export default defineConfig({
  plugins: [ngp()],
  // Imports of other libraries go through the paths in tsconfig.base.json.
  resolve: { tsconfigPaths: true },
  test: {
    environment: 'node',
    setupFiles: ['src/test-setup.ts'],
  },
});
`;

const TEST_SETUP = `// Domino's DOM as globals (\`Element\`, \`Node\`, \`Event\`, ...), the same DOM the server renders with.
// It has to be the first import.
import '@angular/platform-server/init';
import { getTestBed } from '@angular/core/testing';
import { platformServerTesting, ServerTestingModule } from '@angular/platform-server/testing';
import { afterEach } from 'vitest';

getTestBed().initTestEnvironment(ServerTestingModule, platformServerTesting());

// Angular registers this hook itself only when \`afterEach\` is a global, and Vitest's globals are
// off by default. Without it, every test in a file shares one TestBed.
afterEach(() => getTestBed().resetTestingModule());
`;

/** Writes what `plan` returns. */
export function write(files: GeneratedFile[]): void {
  for (const file of files) {
    mkdirSync(dirname(file.path), {recursive: true});
    writeFileSync(file.path, file.content);
  }
}

interface RenderOptions {
  prefix: string;
  style: Style;
  inlineTemplate: boolean;
  inlineStyle: boolean;
  guardType: GuardType;
}

/** File name (in the target folder) to content. */
function render(schematic: Exclude<Schematic, 'library'>, rawName: string, o: RenderOptions): Record<string, string> {
  const file = dasherize(rawName);
  const cls = classify(rawName);
  const fn = camelize(rawName);
  switch (schematic) {
    case 'component': {
      const props = [`  selector: '${dasherize(o.prefix)}-${file}',`, '  imports: [],'];
      props.push(o.inlineTemplate ? `  template: \`<p>${file} works!</p>\`,` : `  templateUrl: './${file}.html',`);
      if (o.inlineStyle) {
        props.push('  styles: ``,');
      } else if (o.style !== 'none') {
        props.push(`  styleUrl: './${file}.${o.style}',`);
      }
      return {
        [`${file}.ts`]: `import { Component } from '@angular/core';

@Component({
${props.join('\n')}
})
export class ${cls} {}
`,
        ...(o.inlineTemplate ? {} : {[`${file}.html`]: `<p>${file} works!</p>\n`}),
        ...(o.inlineStyle || o.style === 'none' ? {} : {[`${file}.${o.style}`]: ''}),
        [`${file}.spec.ts`]: `import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';
import { ${cls} } from './${file}';

describe('${cls}', () => {
  it('should create', async () => {
    TestBed.configureTestingModule({ imports: [${cls}] });
    const fixture = TestBed.createComponent(${cls});
    await fixture.whenStable();

    expect(fixture.componentInstance).toBeTruthy();
  });
});
`,
      };
    }
    case 'service':
      return {
        [`${file}.ts`]: `import { Injectable } from '@angular/core';

@Injectable({
  providedIn: 'root',
})
export class ${cls} {}
`,
        [`${file}.spec.ts`]: `import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';
import { ${cls} } from './${file}';

describe('${cls}', () => {
  it('should be created', () => {
    TestBed.configureTestingModule({});
    const service = TestBed.inject(${cls});

    expect(service).toBeTruthy();
  });
});
`,
      };
    case 'directive':
      return {
        [`${file}.ts`]: `import { Directive } from '@angular/core';

@Directive({
  selector: '[${camelize(`${o.prefix}-${file}`)}]',
})
export class ${cls} {}
`,
        [`${file}.spec.ts`]: `import { describe, expect, it } from 'vitest';
import { ${cls} } from './${file}';

describe('${cls}', () => {
  it('should create an instance', () => {
    const directive = new ${cls}();

    expect(directive).toBeTruthy();
  });
});
`,
      };
    case 'pipe':
      return {
        [`${file}-pipe.ts`]: `import { Pipe, PipeTransform } from '@angular/core';

@Pipe({
  name: '${fn}',
})
export class ${cls}Pipe implements PipeTransform {
  transform(value: unknown, ...args: unknown[]): unknown {
    return null;
  }
}
`,
        [`${file}-pipe.spec.ts`]: `import { describe, expect, it } from 'vitest';
import { ${cls}Pipe } from './${file}-pipe';

describe('${cls}Pipe', () => {
  it('should create an instance', () => {
    const pipe = new ${cls}Pipe();

    expect(pipe).toBeTruthy();
  });
});
`,
      };
    case 'guard': {
      const type = `${o.guardType}Fn${o.guardType === 'CanDeactivate' ? '<unknown>' : ''}`;
      const params = {
        CanActivate: '(route, state)',
        CanActivateChild: '(childRoute, state)',
        CanDeactivate: '(component, currentRoute, currentState, nextState)',
        CanMatch: '(route, segments)',
      }[o.guardType];
      return {
        [`${file}-guard.ts`]: `import { ${o.guardType}Fn } from '@angular/router';

export const ${fn}Guard: ${type} = ${params} => {
  return true;
};
`,
        [`${file}-guard.spec.ts`]: `import { TestBed } from '@angular/core/testing';
import { ${o.guardType}Fn } from '@angular/router';
import { describe, expect, it } from 'vitest';
import { ${fn}Guard } from './${file}-guard';

describe('${fn}Guard', () => {
  const executeGuard: ${type} = (...guardParameters) =>
    TestBed.runInInjectionContext(() => ${fn}Guard(...guardParameters));

  it('should be created', () => {
    TestBed.configureTestingModule({});

    expect(executeGuard).toBeTruthy();
  });
});
`,
      };
    }
    case 'interceptor':
      return {
        [`${file}-interceptor.ts`]: `import { HttpInterceptorFn } from '@angular/common/http';

export const ${fn}Interceptor: HttpInterceptorFn = (req, next) => {
  return next(req);
};
`,
        [`${file}-interceptor.spec.ts`]: `import { HttpInterceptorFn } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';
import { ${fn}Interceptor } from './${file}-interceptor';

describe('${fn}Interceptor', () => {
  const interceptor: HttpInterceptorFn = (req, next) =>
    TestBed.runInInjectionContext(() => ${fn}Interceptor(req, next));

  it('should be created', () => {
    TestBed.configureTestingModule({});

    expect(interceptor).toBeTruthy();
  });
});
`,
      };
    case 'resolver':
      return {
        [`${file}-resolver.ts`]: `import { ResolveFn } from '@angular/router';

export const ${fn}Resolver: ResolveFn<boolean> = (route, state) => {
  return true;
};
`,
        [`${file}-resolver.spec.ts`]: `import { TestBed } from '@angular/core/testing';
import { ResolveFn } from '@angular/router';
import { describe, expect, it } from 'vitest';
import { ${fn}Resolver } from './${file}-resolver';

describe('${fn}Resolver', () => {
  const executeResolver: ResolveFn<boolean> = (...resolverParameters) =>
    TestBed.runInInjectionContext(() => ${fn}Resolver(...resolverParameters));

  it('should be created', () => {
    TestBed.configureTestingModule({});

    expect(executeResolver).toBeTruthy();
  });
});
`,
      };
  }
}
