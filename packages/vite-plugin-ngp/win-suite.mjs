import {spawn, spawnSync} from 'node:child_process';
import fs from 'node:fs';
if (process.platform === 'win32') {
  const only = "i18n,type-check-edits,many-edits,entry-tsconfig,content-slots,service-worker".split(',').filter((f) => f && !f.startsWith('@'));
  fs.mkdirSync('D:/t', {recursive: true});
  spawnSync(process.execPath, ['clock.mjs', 'dist', '../../toolchain/out'], {stdio: 'inherit', env: {...process.env, TEMP: 'D:\\t', TMP: 'D:\\t'}});
  const files = (only.length ? only.map((f) => f + '.test.mjs') : fs.readdirSync('test').filter((f) => f.endsWith('.test.mjs'))).map((f) => 'test/' + f);
  fs.mkdirSync('D:/t', {recursive: true});
  const t = Date.now();
  const child = spawn(process.execPath, ['--test', '--test-timeout=180000', '--test-force-exit', '--test-reporter=spec', ...files], {stdio: ['ignore', 'pipe', 'inherit'], env: {...process.env, TEMP: 'D:\\t', TMP: 'D:\\t'}});
  let out = '';
  child.stdout.on('data', (d) => (out += d));
  const stop = setTimeout(() => child.kill(), 15 * 60_000);
  await new Promise((r) => child.on('close', r));
  clearTimeout(stop);
  const at = out.indexOf('failing tests:');
  const lines = (at < 0 ? out : out.slice(at)).split('\n').filter((l) => !/^\s+at /.test(l));
  console.log(out.split('\n').filter((l) => /^(ℹ|✖|﹣)/.test(l)).join('\n'));
  console.log('=====DETAILS');
  let blank = 0, n = 0;
  for (const l of lines) { if (/^(✖|test at)/.test(l)) n = 0; if (n++ < 22) console.log(l.slice(0, 300)); }
  console.log('took', Date.now() - t);
}
