import path from 'path';
import { createRequire } from 'module';
import { pathToFileURL } from 'url';

/**
 * Import an optional peer dependency (playwright, axe-core) from the user's project first,
 * then from the CLI's own location. `npx docslit` and a global install run from outside the
 * project, where a plain import() can't see the project's node_modules.
 */
export async function importFromProject(name, cwd = process.cwd()) {
  try {
    const req = createRequire(path.join(cwd, 'noop.js'));
    return await import(pathToFileURL(req.resolve(name)).href);
  } catch { /* fall through */ }
  return import(name);
}
