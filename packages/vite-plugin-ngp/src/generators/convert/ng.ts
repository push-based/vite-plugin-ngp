// `ng g @push-based/vite-plugin-ngp:convert`. The Angular CLI calls a schematic's factory with
// the options and runs the rule it returns on its tree. No @angular-devkit: the tree's own
// methods are all this needs, and the install task is a plain object the CLI knows by name.

import {type ConvertOptions, convert} from './convert.js';
import {versions} from './versions.js';

interface NgTree {
  read(file: string): {toString(): string} | null;
  exists(file: string): boolean;
  create(file: string, content: string): void;
  overwrite(file: string, content: string): void;
  getDir(dir: string): {subdirs: string[]; subfiles: string[]};
}

interface NgContext {
  logger: {info(message: string): void};
  addTask(task: {toConfiguration(): {name: string; options: Record<string, unknown>}}): unknown;
}

interface Schema extends ConvertOptions {
  skipInstall?: boolean;
}

export default function convertSchematic(schema: Schema): (tree: NgTree, context: NgContext) => NgTree {
  return (tree, context) => {
    const entries = (dir: string): string[] => {
      const {subdirs, subfiles} = tree.getDir(dir || '/');
      return [...subdirs, ...subfiles].map(String);
    };
    const report = convert(
      {
        read: (file) => tree.read(file)?.toString(),
        write: (file, content) => (tree.exists(file) ? tree.overwrite(file, content) : tree.create(file, content)),
        // The CLI's tree only says whether a file exists.
        exists: (file) => tree.exists(file) || entries(file).length > 0,
        children: entries,
        isFile: (file) => tree.exists(file),
      },
      'angular',
      schema,
      versions(),
    );
    context.logger.info(`\n${report.lines.join('\n')}\n`);
    if (report.install && !schema.skipInstall) {
      // What @angular-devkit/schematics' NodePackageInstallTask says of itself.
      context.addTask({toConfiguration: () => ({name: 'node-package', options: {command: 'install', quiet: true, hideOutput: true}})});
    }
    return tree;
  };
}
