// `nx g @push-based/vite-plugin-ngp:convert`. Nx hands a generator its tree and the options, and
// runs what the generator returns once the files are written. No @nx/devkit: the tree's own
// methods are all this needs, so the package has no dependency on Nx.

import {spawnSync} from 'node:child_process';
import {existsSync} from 'node:fs';
import * as path from 'node:path';
import {type ConvertOptions, convert} from './convert.js';
import {versions} from './versions.js';

interface NxTree {
  root: string;
  read(file: string, encoding: 'utf-8'): string | null;
  write(file: string, content: string): void;
  exists(file: string): boolean;
  children(dir: string): string[];
  isFile(file: string): boolean;
}

interface Schema extends ConvertOptions {
  skipInstall?: boolean;
}

const LOCKFILES: [string, string][] = [
  ['pnpm-lock.yaml', 'pnpm'],
  ['yarn.lock', 'yarn'],
  ['bun.lock', 'bun'],
  ['bun.lockb', 'bun'],
];

export default function convertGenerator(tree: NxTree, schema: Schema): (() => void) | void {
  const report = convert(
    {
      read: (file) => tree.read(file, 'utf-8') ?? undefined,
      write: (file, content) => tree.write(file, content),
      exists: (file) => tree.exists(file),
      children: (dir) => tree.children(dir),
      isFile: (file) => tree.isFile(file),
    },
    'nx',
    schema,
    versions(),
  );
  console.log(`\n${report.lines.join('\n')}\n`);
  if (!report.install || schema.skipInstall) {
    return;
  }
  // Nx calls this after it wrote the files, and not at all in a dry run.
  return () => {
    const manager = LOCKFILES.find(([file]) => existsSync(path.join(tree.root, file)))?.[1] ?? 'npm';
    const {status} = spawnSync(manager, ['install'], {cwd: tree.root, stdio: 'inherit', shell: process.platform === 'win32'});
    if (status !== 0) {
      console.error(`\n${manager} install failed. package.json has the new dependencies: install them before the first run.`);
    }
  };
}
