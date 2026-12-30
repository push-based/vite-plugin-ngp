// The app both sides build. The workflow checks out its source repository, which is half its size,
// so this moves a checkout to the demo's commit.
import {execFileSync} from 'node:child_process';

const REPOSITORY = 'https://github.com/push-based/large-angular-vite-demo.git';
const COMMIT = '164e0588a80b59fe3a84c90c2f31b922306b553b';

export function useDemo(app) {
  const git = (...args) => execFileSync('git', args, {cwd: app, stdio: ['ignore', 'ignore', 'inherit']});
  git('fetch', '--depth', '1', REPOSITORY, COMMIT);
  git('checkout', '--force', '--detach', 'FETCH_HEAD');
}
