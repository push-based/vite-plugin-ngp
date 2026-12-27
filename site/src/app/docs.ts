export interface DocHeading {
  id: string;
  text: string;
  depth: number;
}

/** A page from content/, as the markdown plugin in scripts/markdown.ts compiles it. */
export interface Doc {
  title: string;
  description: string;
  html: string;
  headings: DocHeading[];
  /** The date of the last commit that changed the page, as YYYY-MM-DD; '' if unknown. */
  updated: string;
}

/**
 * Sidebar sections, in order. Guide: setup and the core model. Features: one page per capability
 * (styles, type-checking, Vitest, i18n, ...). Benchmarks: the results, how they're taken, and one
 * page per real app. Project: status, compatibility, changelog.
 */
export const SECTIONS = ['Guide', 'Features', 'Benchmarks', 'Project'] as const;

export interface DocEntry {
  path: string;
  label: string;
  section: (typeof SECTIONS)[number];
  /**
   * Indented in the sidebar, under the entry before it that isn't: the pages behind "Real apps".
   * They show while that entry or one of them is open.
   */
  sub?: true;
  load: () => Promise<Doc>;
}

/**
 * Every docs page, in sidebar order within its section. Routes, the sidebar and the prerender list
 * come from here: adding a page is a content/<path>.md file plus one entry below.
 */
export const DOCS: DocEntry[] = [
  {path: 'getting-started', label: 'Getting started', section: 'Guide', load: () => import('../../content/getting-started.md').then((m) => m.default)},
  {path: 'creating-an-app', label: 'Creating an app', section: 'Guide', load: () => import('../../content/creating-an-app.md').then((m) => m.default)},
  {path: 'tutorial', label: 'Tutorial', section: 'Guide', load: () => import('../../content/tutorial.md').then((m) => m.default)},
  {path: 'vite-plus', label: 'Using Vite+', section: 'Guide', load: () => import('../../content/vite-plus.md').then((m) => m.default)},
  {path: 'how-it-works', label: 'How it works', section: 'Guide', load: () => import('../../content/how-it-works.md').then((m) => m.default)},
  {path: 'comparison', label: 'Compared with alternatives', section: 'Guide', load: () => import('../../content/comparison.md').then((m) => m.default)},
  {path: 'analog', label: 'Coming from Analog', section: 'Guide', load: () => import('../../content/analog.md').then((m) => m.default)},
  {path: 'configuration', label: 'Configuration', section: 'Guide', load: () => import('../../content/configuration.md').then((m) => m.default)},
  {path: 'migrating-from-ng-build', label: 'Migrating from ng build', section: 'Guide', load: () => import('../../content/migrating-from-ng-build.md').then((m) => m.default)},
  {path: 'migrating-from-analog', label: 'Migrating from Analog', section: 'Guide', load: () => import('../../content/migrating-from-analog.md').then((m) => m.default)},
  {path: 'nx', label: 'Migrating inside Nx', section: 'Guide', load: () => import('../../content/nx.md').then((m) => m.default)},
  {path: 'converting-a-workspace', label: 'Converting a workspace', section: 'Guide', load: () => import('../../content/converting-a-workspace.md').then((m) => m.default)},
  {path: 'server-rendering', label: 'Server rendering', section: 'Guide', load: () => import('../../content/server-rendering.md').then((m) => m.default)},
  {path: 'troubleshooting', label: 'Troubleshooting', section: 'Guide', load: () => import('../../content/troubleshooting.md').then((m) => m.default)},
  {path: 'generating-code', label: 'Generating code', section: 'Features', load: () => import('../../content/generating-code.md').then((m) => m.default)},
  {path: 'testing', label: 'Testing with Vitest', section: 'Features', load: () => import('../../content/testing.md').then((m) => m.default)},
  {path: 'type-checking', label: 'Type-checking', section: 'Features', load: () => import('../../content/type-checking.md').then((m) => m.default)},
  {path: 'styles', label: 'Component styles', section: 'Features', load: () => import('../../content/styles.md').then((m) => m.default)},
  {path: 'i18n', label: 'Internationalization', section: 'Features', load: () => import('../../content/i18n.md').then((m) => m.default)},
  {path: 'libraries', label: 'Building a library', section: 'Features', load: () => import('../../content/libraries.md').then((m) => m.default)},
  {path: 'performance', label: 'Generated apps', section: 'Benchmarks', load: () => import('../../content/performance.md').then((m) => m.default)},
  {path: 'benchmarks', label: 'Real apps', section: 'Benchmarks', load: () => import('../../content/benchmarks.md').then((m) => m.default)},
  {path: 'benchmarks-method', label: "How they're run", section: 'Benchmarks', sub: true, load: () => import('../../content/benchmarks-method.md').then((m) => m.default)},
  {path: 'benchmarks-super-productivity', label: 'Super Productivity', section: 'Benchmarks', sub: true, load: () => import('../../content/benchmarks-super-productivity.md').then((m) => m.default)},
  {path: 'benchmarks-ghostfolio', label: 'Ghostfolio', section: 'Benchmarks', sub: true, load: () => import('../../content/benchmarks-ghostfolio.md').then((m) => m.default)},
  {path: 'benchmarks-kavita', label: 'Kavita', section: 'Benchmarks', sub: true, load: () => import('../../content/benchmarks-kavita.md').then((m) => m.default)},
  {path: 'benchmarks-paperless-ngx', label: 'paperless-ngx', section: 'Benchmarks', sub: true, load: () => import('../../content/benchmarks-paperless-ngx.md').then((m) => m.default)},
  {path: 'benchmarks-squidex', label: 'Squidex', section: 'Benchmarks', sub: true, load: () => import('../../content/benchmarks-squidex.md').then((m) => m.default)},
  {path: 'benchmarks-openproject', label: 'OpenProject', section: 'Benchmarks', sub: true, load: () => import('../../content/benchmarks-openproject.md').then((m) => m.default)},
  {path: 'benchmarks-dspace', label: 'DSpace', section: 'Benchmarks', sub: true, load: () => import('../../content/benchmarks-dspace.md').then((m) => m.default)},
  {path: 'benchmarks-ever-gauzy', label: 'Ever Gauzy', section: 'Benchmarks', sub: true, load: () => import('../../content/benchmarks-ever-gauzy.md').then((m) => m.default)},
  {path: 'benchmarks-bitwarden', label: 'Bitwarden', section: 'Benchmarks', sub: true, load: () => import('../../content/benchmarks-bitwarden.md').then((m) => m.default)},
  {path: 'status', label: 'Status and limits', section: 'Project', load: () => import('../../content/status.md').then((m) => m.default)},
  {path: 'versions', label: 'Versions and releases', section: 'Project', load: () => import('../../content/versions.md').then((m) => m.default)},
  {path: 'compatibility', label: 'Compatibility', section: 'Project', load: () => import('../../content/compatibility.md').then((m) => m.default)},
  {path: 'changelog', label: 'Changelog', section: 'Project', load: () => import('../../content/changelog.md').then((m) => m.default)},
];

