/**
 * Read-only git access through the `git` executable (replaces isomorphic-git).
 * Every helper resolves to null / [] when git is missing, `dir` is not a repository,
 * or the ref or path does not exist, so callers can fall back without try/catch.
 */
import { execFile } from 'node:child_process';
import path from 'node:path';

const MAX_BUFFER = 256 * 1024 * 1024;

function run(args, cwd, { encoding = 'utf8' } = {}) {
  return new Promise((resolve) => {
    execFile('git', ['-c', 'core.quotePath=false', ...args], {
      cwd,
      encoding,
      maxBuffer: MAX_BUFFER,
      windowsHide: true,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' },
    }, (err, stdout) => resolve(err ? null : stdout));
  });
}

// A ref or path must never be parsed as an option.
const safeRef = (ref) => typeof ref === 'string' && ref.length > 0 && !ref.startsWith('-') && !/[\0\n]/.test(ref);
const toGitPath = (p) => path.posix.normalize(String(p).replace(/\\/g, '/')).replace(/^\.\//, '');

/** Contents of `filePath` (relative to `dir`) at `ref` as UTF-8 text, or null. */
export async function readFileAtRef(dir, ref, filePath) {
  if (!safeRef(ref)) return null;
  const gitPath = toGitPath(filePath);
  if (!gitPath || gitPath.startsWith('../') || /[\0\n]/.test(gitPath)) return null;
  const out = await run(['cat-file', 'blob', `${ref}:./${gitPath}`], dir, { encoding: 'buffer' });
  return out ? new TextDecoder().decode(out) : null;
}

/** Every file path tracked at `ref` under `dir`, relative to `dir`. */
export async function listFilesAtRef(dir, ref) {
  if (!safeRef(ref)) return [];
  const out = await run(['ls-tree', '-r', '-z', '--name-only', ref], dir);
  return out ? out.split('\0').filter(Boolean) : [];
}

/** Paths (relative to `dir`) whose content differs between two refs. Null on error. */
export async function changedFiles(dir, refA, refB, pathspec = []) {
  if (!safeRef(refA) || !safeRef(refB)) return null;
  const out = await run(['diff', '--name-only', '-z', '--no-renames', '--relative', refA, refB, '--', ...pathspec], dir);
  return out == null ? null : out.split('\0').filter(Boolean);
}

/**
 * Last commit time (Unix seconds) of every file in HEAD's history, keyed by path relative to `dir`.
 * One `git log` pass instead of one process per file. Null when `dir` is not in a repository.
 */
export async function lastCommitTimes(dir) {
  const out = await run(['log', '--format=%x01%at', '--name-only', '--no-renames', '--relative', 'HEAD', '--', '.'], dir);
  if (out == null) return null;
  const times = new Map();
  let current = null;
  for (const line of out.split('\n')) {
    if (line.startsWith('\x01')) {
      current = Number(line.slice(1));
    } else if (line && current != null && !times.has(line)) {
      times.set(line, current);
    }
  }
  return times;
}
