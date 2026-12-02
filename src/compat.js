import path from 'path';
import fs from 'fs-extra';
import crypto from 'crypto';
import { detectFormat, runImport } from './import.js';

export const COMPAT_SUBDIR = path.join('node_modules', '.cache', 'docslit', 'mintlify');

/**
 * The cache folder is deleted and rewritten, so refuse to use it when any part of the path
 * below the project is a symlink (a cloned repo could commit `node_modules` as a link to
 * somewhere else) or when it resolves outside the project.
 */
export async function assertSafeCacheDir(cwd, dir) {
  const rel = path.relative(cwd, dir);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) throw new Error(`Cache folder ${dir} is outside the project.`);
  let cur = cwd;
  for (const part of rel.split(path.sep)) {
    cur = path.join(cur, part);
    let st;
    try { st = await fs.lstat(cur); } catch { break; } // the rest does not exist yet
    if (st.isSymbolicLink()) throw new Error(`Refusing to use ${path.relative(cwd, cur)}: it is a symbolic link.`);
    if (!st.isDirectory()) throw new Error(`Refusing to use ${path.relative(cwd, cur)}: it is not a folder.`);
  }
  const realCwd = await fs.realpath(cwd);
  let existing = dir;
  while (!(await fs.pathExists(existing))) existing = path.dirname(existing);
  const realRel = path.relative(realCwd, await fs.realpath(existing));
  if (realRel.startsWith('..') || path.isAbsolute(realRel)) throw new Error(`Cache folder ${dir} resolves outside the project.`);
}

/**
 * Mintlify compatibility mode: when cwd is an unmodified Mintlify repo (no docslit.json),
 * convert it with the importer into a cache dir and return that project.
 * Returns null when compatibility mode does not apply.
 */
export async function prepareCompatProject(cwd, { log = console.log } = {}) {
  if (await fs.pathExists(path.join(cwd, 'docslit.json'))) return null;
  const det = await detectFormat(cwd);
  if (det.format !== 'mintlify') return null;
  const dir = path.join(cwd, COMPAT_SUBDIR);
  try {
    await assertSafeCacheDir(cwd, dir);
    await fs.remove(dir);
    const report = await convertInto(cwd, dir);
    const s = report.summary || {};
    log(`  Converted ${s.pages ?? 0} Mintlify page(s) for compatibility mode.`);
    return { dir, source: cwd, report: { counts: report.counts || {}, summary: s, why: det.why } };
  } catch (err) {
    console.error(`  Error converting Mintlify project: ${err.message}`);
    console.error('  Run docslit import . --out <dir> to convert permanently and see the full report');
    process.exit(1);
  }
}

async function convertInto(cwd, outDir) {
  return runImport({ sourceDir: cwd, outDir, force: true, fetchText: null, validateOutput: false, log: () => {} });
}

async function listFiles(root, base = root, out = []) {
  let entries = [];
  try { entries = await fs.readdir(root, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    const full = path.join(root, e.name);
    if (e.isDirectory()) await listFiles(full, base, out);
    else out.push(path.relative(base, full));
  }
  return out;
}

/**
 * Make destDir match srcDir by copying new and changed files and deleting removed ones,
 * so watchers on destDir see ordinary per-file events. Returns the relative paths touched.
 */
export async function syncDir(srcDir, destDir) {
  const src = new Set(await listFiles(srcDir));
  const dest = await listFiles(destDir);
  const result = { added: [], changed: [], removed: [] };
  const same = async (a, b) => {
    const [sa, sb] = await Promise.all([fs.stat(a), fs.stat(b)]);
    if (sa.size !== sb.size) return false;
    const h = async (f) => crypto.createHash('sha1').update(await fs.readFile(f)).digest('hex');
    return (await h(a)) === (await h(b));
  };
  const destSet = new Set(dest);
  for (const rel of [...src].sort()) {
    const to = path.join(destDir, rel);
    if (!destSet.has(rel)) { await fs.ensureDir(path.dirname(to)); await fs.copy(path.join(srcDir, rel), to); result.added.push(rel); }
    else if (!(await same(path.join(srcDir, rel), to))) { await fs.copy(path.join(srcDir, rel), to); result.changed.push(rel); }
  }
  for (const rel of dest) {
    if (!src.has(rel)) { await fs.remove(path.join(destDir, rel)); result.removed.push(rel); }
  }
  return result;
}

const WATCH_EXT = /\.(mdx?|png|jpe?g|gif|svg|webp|avif|ico)$/i;

function isRelevantSource(cwd, file) {
  const rel = path.relative(cwd, file).split(path.sep).join('/');
  if (rel.startsWith('..')) return false;
  if (/^(docs|mint)\.json$/.test(rel)) return true;
  if (/(^|\/)snippets\//.test(rel)) return true;
  return WATCH_EXT.test(rel);
}

/**
 * Watch the original Mintlify repo and re-convert on change (debounced). Conversion happens in a
 * temp folder that is then synced into compat.dir. Errors keep the last good version.
 */
export async function watchCompatProject(compat, { log = console.log, debounceMs = 300 } = {}) {
  const { default: chokidar } = await import('chokidar');
  const cwd = compat.source;
  const tmp = path.join(path.dirname(compat.dir), `mintlify.tmp-${process.pid}`);
  let timer = null;
  let running = false;
  let again = false;
  async function reconvert() {
    if (running) { again = true; return; }
    running = true;
    try {
      await assertSafeCacheDir(cwd, tmp);
      await assertSafeCacheDir(cwd, compat.dir);
      await fs.remove(tmp);
      await convertInto(cwd, tmp);
      const r = await syncDir(tmp, compat.dir);
      const n = r.added.length + r.changed.length + r.removed.length;
      if (n) log(`  Mintlify source changed: ${r.added.length} added, ${r.changed.length} updated, ${r.removed.length} removed`);
    } catch (err) {
      console.error(`  Mintlify conversion failed (serving the last good version): ${err.message}`);
    } finally {
      await fs.remove(tmp).catch(() => {});
      running = false;
      if (again) { again = false; schedule(); }
    }
  }
  function schedule() { clearTimeout(timer); timer = setTimeout(reconvert, debounceMs); }
  const watcher = chokidar.watch(cwd, {
    ignoreInitial: true,
    ignored: (p) => /(^|[\\/])(node_modules|\.git)([\\/]|$)/.test(path.relative(cwd, p)),
  });
  watcher.on('all', (_ev, file) => { if (isRelevantSource(cwd, file)) schedule(); });
  return { close: async () => { clearTimeout(timer); await watcher.close(); } };
}
