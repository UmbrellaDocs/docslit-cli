/**
 * Writes npm-shrinkwrap.json for the published package: package-lock.json with every
 * dev-only entry removed. npm installs exactly this tree for anyone who installs docslit,
 * so they get the dependency versions we tested instead of whatever matches a semver range
 * that day.
 *
 * Dev entries must be stripped: npm installs every package listed in a dependency's
 * shrinkwrap, dev ones included (vitest, vite, lit, …), if they are left in.
 *
 * Runs in prepack (so `npm pack` and `npm publish` include it); postpack deletes it again,
 * because a shrinkwrap in the working tree would take over from package-lock.json.
 *
 *   node scripts/shrinkwrap.js           write npm-shrinkwrap.json
 *   node scripts/shrinkwrap.js --clean   delete it
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LOCK = path.join(ROOT, 'package-lock.json');
const OUT = path.join(ROOT, 'npm-shrinkwrap.json');

export function productionShrinkwrap(lock) {
  if (lock.lockfileVersion < 2 || !lock.packages) {
    throw new Error('package-lock.json must be lockfileVersion 2 or later');
  }
  const packages = {};
  for (const [key, entry] of Object.entries(lock.packages)) {
    if (key === '') {
      const { devDependencies, ...root } = entry;
      packages[key] = root;
    } else if (!entry.dev) {
      packages[key] = entry;
    }
  }
  const { dependencies, ...rest } = lock; // lockfile v1 section, not needed by npm >= 7
  return { ...rest, packages };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv.includes('--clean')) {
    fs.rmSync(OUT, { force: true });
  } else {
    const lock = JSON.parse(fs.readFileSync(LOCK, 'utf8'));
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    if (lock.packages?.['']?.version !== pkg.version) {
      throw new Error('package-lock.json is out of date with package.json: run npm install');
    }
    const wrap = productionShrinkwrap(lock);
    fs.writeFileSync(OUT, JSON.stringify(wrap, null, 2) + '\n');
    console.log(`  npm-shrinkwrap.json: ${Object.keys(wrap.packages).length - 1} packages (dev entries removed)`);
  }
}
