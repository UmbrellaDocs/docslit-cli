/**
 * git lastmod helpers for sitemap.
 */
import fs from 'node:fs/promises';
import path from 'path';
import { lastCommitTimes } from './git.js';

const isoDate = (d) => d.toISOString().split('T')[0];

/**
 * Last-modified date (YYYY-MM-DD) of `filePath`: its last commit, else its mtime, else today.
 * Pass the same `cache` object across calls to read git history only once per `cwd`.
 */
export async function getFileLastmod(cwd, filePath, cache = {}) {
  cache.times ??= lastCommitTimes(cwd);
  const times = await cache.times;
  const rel = (path.isAbsolute(filePath) ? path.relative(cwd, filePath) : filePath).split(path.sep).join('/');
  const ts = times?.get(path.posix.normalize(rel));
  if (ts) return isoDate(new Date(ts * 1000));

  try {
    const abs = path.isAbsolute(filePath) ? filePath : path.join(cwd, filePath);
    const st = await fs.stat(abs);
    return isoDate(st.mtime);
  } catch {
    return isoDate(new Date());
  }
}

export async function getPageLastmods(cwd, pagesData) {
  const map = {};
  const cache = {};
  await Promise.all(Object.entries(pagesData).map(async ([id, page]) => {
    const rel = page.sourcePath
      ? (path.isAbsolute(page.sourcePath) ? path.relative(cwd, page.sourcePath) : page.sourcePath)
      : path.join('docs', `${id}.md`);
    map[id] = await getFileLastmod(cwd, rel, cache);
  }));
  return map;
}
