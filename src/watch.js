/**
 * File watching on node:fs `watch` (replaces chokidar).
 *
 * - Directories are watched recursively (native on macOS/Windows, Node's own walker on Linux).
 * - Single files are watched through their parent directory, filtered by name, so editors that
 *   save by writing a temp file and renaming it over the original keep triggering events.
 * - Paths that do not exist yet are picked up once they appear in their parent directory.
 * - Bursts of events for the same path are coalesced (one callback per save).
 */
import { watch as fsWatch, statSync } from 'node:fs';
import path from 'node:path';

const DEBOUNCE_MS = 60;

function isDir(p) {
  try { return statSync(p).isDirectory(); } catch { return false; }
}

/**
 * watchPaths(paths, onChange) → { add(path), close() }
 * onChange(absPath) is called after a debounced change under a watched directory, or to a watched file.
 */
export function watchPaths(paths, onChange, { debounce = DEBOUNCE_MS, onError } = {}) {
  const trees = new Map(); // dir -> FSWatcher (recursive)
  const parents = new Map(); // dir -> { watcher, names: Set<basename>, pendingDirs: Set<basename> }
  const timers = new Map();
  let closed = false;

  const emit = (file) => {
    if (closed) return;
    clearTimeout(timers.get(file));
    timers.set(file, setTimeout(() => {
      timers.delete(file);
      if (closed) return;
      try {
        Promise.resolve(onChange(file)).catch(report);
      } catch (err) {
        report(err);
      }
    }, debounce));
  };
  const report = (err) => {
    if (onError) onError(err);
    else console.error(`  File watcher: ${err?.message || err}`);
  };

  function watchTree(dir) {
    if (trees.has(dir)) return;
    if (!isDir(dir)) { watchViaParent(dir, { dir: true }); return; }
    try {
      const w = fsWatch(dir, { recursive: true }, (_event, name) => {
        emit(name ? path.join(dir, name.toString()) : dir);
      });
      w.on('error', (err) => {
        // The directory itself went away: wait for it to come back.
        w.close();
        trees.delete(dir);
        if (!closed) watchViaParent(dir, { dir: true });
        report(err);
      });
      trees.set(dir, w);
    } catch (err) {
      if (err.code === 'ENOENT') watchViaParent(dir, { dir: true });
      else report(err);
    }
  }

  /** Watch `target` through its parent: as a file (name match) and/or as a directory to start watching once it exists. */
  function watchViaParent(target, { file = false, dir = false }) {
    const parent = path.dirname(target);
    const name = path.basename(target);
    let entry = parents.get(parent);
    if (!entry) {
      entry = { watcher: null, names: new Set(), pendingDirs: new Set() };
      try {
        entry.watcher = fsWatch(parent, (_event, changed) => {
          if (!changed) return;
          const base = changed.toString();
          const full = path.join(parent, base);
          if (entry.pendingDirs.has(base) && isDir(full)) {
            entry.pendingDirs.delete(base);
            entry.names.delete(base);
            watchTree(full);
            emit(full);
          } else if (entry.names.has(base)) {
            emit(full);
          }
        });
        entry.watcher.on('error', report);
      } catch (err) {
        report(err);
        return;
      }
      parents.set(parent, entry);
    }
    if (dir) entry.pendingDirs.add(name);
    if (file) entry.names.add(name);
  }

  function add(target) {
    const abs = path.resolve(target);
    let info = null;
    try { info = statSync(abs); } catch { /* does not exist yet */ }
    if (info?.isDirectory()) watchTree(abs);
    else if (info) watchViaParent(abs, { file: true });
    else watchViaParent(abs, { file: true, dir: true });
  }

  for (const p of paths) add(p);

  return {
    add,
    close() {
      closed = true;
      for (const t of timers.values()) clearTimeout(t);
      timers.clear();
      for (const w of trees.values()) w.close();
      for (const { watcher } of parents.values()) watcher?.close();
      trees.clear();
      parents.clear();
    },
  };
}
