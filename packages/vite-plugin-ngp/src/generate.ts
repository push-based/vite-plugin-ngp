// What `ngp-generate` writes: Angular's building blocks, as the Angular CLI's own schematics write
// them (@schematics/angular, Angular 21), with specs for Vitest. It needs no angular.json: the
// project is a folder, and the files go under its `src/app`, `src/lib` or `src`.
import {existsSync, mkdirSync, writeFileSync} from 'node:fs';
import {dirname, join, relative, resolve, sep} from 'node:path';

export const SCHEMATICS = ['component', 'service', 'directive', 'pipe', 'guard', 'interceptor', 'resolver'] as const;
export type Schematic = (typeof SCHEMATICS)[number];

/** The Angular CLI's short names, so `ngp-generate c user-card` works as `ng g c user-card` does. */
export const ALIASES: Record<string, Schematic> = {c: 'component', s: 'service', d: 'directive', p: 'pipe', g: 'guard', r: 'resolver'};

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
}

export interface GeneratedFile {
  /** Absolute. */
  path: string;
  content: string;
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
  const project = resolve(options.project ?? '.');
  const root = sourceRoot(project);
  const segments = options.name.split(/[/\\]+/).filter(Boolean);
  const bad = segments.find((s) => !SEGMENT.test(s));
  if (segments.length === 0 || bad !== undefined) {
    throw new Error(`"${options.name}" isn't a name: use letters, digits and dashes, starting with a letter, with / between folders.`);
  }
  const name = segments.pop() as string;
  const flat = options.flat ?? options.schematic !== 'component';
  const dir = join(root, ...segments.map(dasherize), ...(flat ? [] : [dasherize(name)]));
  const prefix = options.prefix ?? (root.endsWith(`${sep}lib`) ? 'lib' : 'app');
  const files = render(options.schematic, name, {
    prefix,
    style: options.style ?? defaultStyle(project),
    inlineTemplate: options.inlineTemplate ?? false,
    inlineStyle: options.inlineStyle ?? false,
    guardType: options.implements ?? 'CanActivate',
  });
  const out = Object.entries(files)
    .filter(([file]) => !(options.skipTests && file.endsWith('.spec.ts')))
    .map(([file, content]) => ({path: join(dir, file), content}));
  const taken = out.filter((f) => existsSync(f.path));
  if (taken.length > 0) {
    throw new Error(`Not overwriting ${taken.map((f) => relative(process.cwd(), f.path)).join(', ')}.`);
  }
  return out;
}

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
function render(schematic: Schematic, rawName: string, o: RenderOptions): Record<string, string> {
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
