import {spawnSync} from 'node:child_process';
if (process.platform === 'win32') process.exit(spawnSync('bash', ['toolchain/build.sh', ...process.argv.slice(2)], {stdio: 'inherit'}).status ?? 1);
