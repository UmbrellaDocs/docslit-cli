/**
 * Test helper: builds fixture repositories with the `git` executable, using the same
 * call shapes the tests used with isomorphic-git (`git.init({ dir })`, `git.commit({ ... })`).
 * Global/system git config is ignored so commit signing or hooks on the machine don't interfere.
 */
import { execFileSync } from 'node:child_process';

function run(dir, args, extraEnv = {}) {
  return execFileSync('git', args, {
    cwd: dir,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
      GIT_TERMINAL_PROMPT: '0',
      ...extraEnv,
    },
  }).trim();
}

function authorEnv(author = {}) {
  const env = {
    GIT_AUTHOR_NAME: author.name || 'Test',
    GIT_AUTHOR_EMAIL: author.email || 'test@example.com',
    GIT_COMMITTER_NAME: author.name || 'Test',
    GIT_COMMITTER_EMAIL: author.email || 'test@example.com',
  };
  if (author.timestamp != null) {
    env.GIT_AUTHOR_DATE = `@${author.timestamp} +0000`;
    env.GIT_COMMITTER_DATE = `@${author.timestamp} +0000`;
  }
  return env;
}

const git = {
  init({ dir, defaultBranch = 'main' }) {
    run(dir, ['init', '--quiet', `--initial-branch=${defaultBranch}`]);
    run(dir, ['config', 'commit.gpgsign', 'false']);
  },
  add({ dir, filepath }) {
    run(dir, ['add', '--', ...[].concat(filepath)]);
  },
  /** Commits the index; returns the new commit id. */
  commit({ dir, message, author, ref }) {
    if (ref) {
      const current = run(dir, ['symbolic-ref', '--quiet', '--short', 'HEAD']);
      if (current !== ref) throw new Error(`test git.commit: ref ${ref} is not the checked-out branch (${current})`);
    }
    run(dir, ['commit', '--quiet', '--allow-empty', '--no-verify', '-m', message], authorEnv(author));
    return run(dir, ['rev-parse', 'HEAD']);
  },
  branch({ dir, ref, checkout = false }) {
    run(dir, checkout ? ['checkout', '--quiet', '-b', ref] : ['branch', ref]);
  },
  checkout({ dir, ref, force = false }) {
    run(dir, ['checkout', '--quiet', ...(force ? ['--force'] : []), ref]);
  },
  writeRef({ dir, ref, value }) {
    run(dir, ['update-ref', ref, value]);
  },
  addRemote({ dir, remote, url }) {
    run(dir, ['remote', 'add', remote, url]);
  },
  merge({ dir, theirs, author, message = 'Merge' }) {
    run(dir, ['merge', '--quiet', '--no-ff', '--no-edit', '-m', message, theirs], authorEnv(author));
  },
};

export default git;
