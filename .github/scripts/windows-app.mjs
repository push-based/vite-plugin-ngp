// The Windows job's helpers (ci.yml), in Node so they behave the same in every shell.
//
//   node windows-app.mjs prepare <app> <plugin.tgz>
//     Points a scaffolded app at the packed plugin and sets `engine: 'wasm'` everywhere it calls
//     ngp(): the package carries no native engine for Windows.
//   node windows-app.mjs serve <app> <port> <url path> <regexp> [-- <command...>]
//     Starts the app's dev server (or the command given), waits for <url path> to answer, checks
//     the body matches <regexp>, and stops the server.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {copyFileSync, readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';

const [command, ...args] = process.argv.slice(2);

if (command === 'prepare') {
  const [app, tarball] = args;
  const pkgPath = join(app, 'package.json');
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
  // Copied in and named relatively, so the specifier has no backslash or drive letter in it.
  copyFileSync(tarball, join(app, 'vite-plugin-ngp.tgz'));
  pkg.devDependencies['@push-based/vite-plugin-ngp'] = 'file:./vite-plugin-ngp.tgz';
  writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n');
  for (const name of ['vite.config.ts', 'vitest.config.ts']) {
    const file = join(app, name);
    const before = readFileSync(file, 'utf8');
    const after = before.replace('ngp({', "ngp({\n      engine: 'wasm',").replace('ngp()', "ngp({ engine: 'wasm' })");
    assert.notEqual(after, before, `${file} has no ngp() call to set the engine on`);
    writeFileSync(file, after);
    console.log(`${name}:\n${after}`);
  }
} else if (command === 'serve') {
  const [app, port, urlPath, pattern, separator, ...rest] = args;
  const cmd = separator === '--' ? rest : [join(app, 'node_modules/vite/bin/vite.js'), '--port', port, '--strictPort'];
  // Node itself, never a .cmd shim, so stopping the child stops the server.
  const child = spawn(process.execPath, cmd, {cwd: app, env: {...process.env, PORT: port}, stdio: ['ignore', 'pipe', 'pipe']});
  let output = '';
  child.stdout.on('data', (d) => (output += d));
  child.stderr.on('data', (d) => (output += d));
  try {
    let body;
    for (let i = 0; i < 240 && body === undefined && child.exitCode === null; i++) {
      try {
        const response = await fetch(`http://localhost:${port}${urlPath}`, {headers: {Accept: 'text/html,*/*'}});
        if (response.ok) body = await response.text();
      } catch {
        // Not listening yet.
      }
      if (body === undefined) await delay(250);
    }
    assert.ok(body !== undefined, `${cmd.join(' ')} never answered ${urlPath}:\n${output}`);
    assert.match(body, new RegExp(pattern), `${urlPath} answered, but not with ${pattern}:\n${body.slice(0, 2000)}\n${output}`);
    console.log(`${urlPath} on port ${port} matches ${pattern}`);
  } finally {
    child.kill();
  }
} else {
  console.error(`unknown command ${command}`);
  process.exit(1);
}
