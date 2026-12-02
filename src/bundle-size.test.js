// Gzip size budgets for the assets every built site ships. Budgets sit about 10% above the
// baseline below, rounded up to the next KB. If a change trips one, shrink it or raise the
// budget on purpose and update the baseline.
//
// Baseline (minified, gzip bytes):
//   docslit.css                  16636   budget 19 KB
//   docslit-core.js               5269   budget  6 KB
//   largest docslit-c-*.js       10481   budget 12 KB  (docslit-c-data.js)
//   docslit-app.js (static)      19265   budget 21 KB
//   vendored Lit (lit* files)     7701   budget  9 KB  (sum of LIT_VENDOR_FILES)
import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { fileURLToPath } from 'url';
import { buildStylesFile, buildComponentFiles, buildAppFile, LIT_VENDOR_FILES } from './template.js';

const KB = 1024;
const gz = (s) => zlib.gzipSync(s).length;
const VENDOR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'vendor');

describe('gzip bundle budgets', () => {
  it('docslit.css', async () => {
    expect(gz(await buildStylesFile({ minify: true }))).toBeLessThanOrEqual(19 * KB);
  });

  it('docslit-core.js and the largest component chunk', async () => {
    const files = await buildComponentFiles({ minify: true });
    expect(gz(files['docslit-core.js'])).toBeLessThanOrEqual(6 * KB);
    const chunks = Object.entries(files).filter(([n]) => /^docslit-c-.*\.js$/.test(n)).map(([, src]) => gz(src));
    expect(chunks.length).toBeGreaterThan(0);
    expect(Math.max(...chunks)).toBeLessThanOrEqual(12 * KB);
  });

  it('docslit-app.js', async () => {
    expect(gz(await buildAppFile('static', { minify: true }))).toBeLessThanOrEqual(21 * KB);
  });

  it('vendored Lit bundle', () => {
    const total = Object.values(LIT_VENDOR_FILES).reduce((n, f) => n + gz(fs.readFileSync(path.join(VENDOR, f))), 0);
    expect(total).toBeLessThanOrEqual(9 * KB);
  });
});
