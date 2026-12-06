import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parsePages, parseWorkerCount, PARSE_POOL_MIN_PAGES } from './parse-pool.js';

describe('parseWorkerCount', () => {
  it('stays on the main thread for small sites and machines with few cores', () => {
    expect(parseWorkerCount(PARSE_POOL_MIN_PAGES - 1, { env: {}, cores: 8 })).toBe(0);
    expect(parseWorkerCount(500, { env: {}, cores: 2 })).toBe(0);
    expect(parseWorkerCount(500, { env: {}, cores: 4 })).toBe(3);
    expect(parseWorkerCount(500, { env: {}, cores: 32 })).toBe(4);
  });

  it('follows DOCSLIT_PARSE_WORKERS', () => {
    expect(parseWorkerCount(1, { env: { DOCSLIT_PARSE_WORKERS: '2' }, cores: 1 })).toBe(2);
    expect(parseWorkerCount(500, { env: { DOCSLIT_PARSE_WORKERS: '0' }, cores: 32 })).toBe(0);
  });
});

describe('parsePages', () => {
  let dir;
  const saved = process.env.DOCSLIT_PARSE_WORKERS;
  afterEach(async () => {
    if (saved === undefined) delete process.env.DOCSLIT_PARSE_WORKERS;
    else process.env.DOCSLIT_PARSE_WORKERS = saved;
    if (dir) await fs.rm(dir, { recursive: true, force: true });
  });

  async function jobsFor(pages) {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'docslit-parse-pool-'));
    const docsRoot = path.join(dir, 'docs');
    await fs.mkdir(docsRoot, { recursive: true });
    return Promise.all(Object.entries(pages).map(async ([id, raw]) => {
      const mdPath = path.join(docsRoot, `${id}.md`);
      await fs.writeFile(mdPath, raw);
      return { id, mdPath, raw, parseOpts: { docsRoot, pagePath: mdPath, globalAttributes: {} } };
    }));
  }

  const pages = {
    one: '---\ntitle: One\n---\n# One\n\nSome **bold** text.\n\n```js\nconst a = 1;\n```\n',
    two: '---\ntitle: Two\n---\n# Two\n\n- item\n\n  ```py\n  x = 1\n  ```\n\n<wc-callout type="info">\n\nA *callout*.\n\n</wc-callout>\n',
    three: '---\ntitle: Three\n---\n# Three\n\n$$\n\\badmacro{\n$$\n',
  };

  it('gives the same pages and warnings in workers as on the main thread', async () => {
    const jobs = await jobsFor(pages);
    const run = async (workers) => {
      process.env.DOCSLIT_PARSE_WORKERS = String(workers);
      const warnings = [];
      const results = await parsePages(jobs, { config: {}, cwd: dir, onWarning: (w) => warnings.push(w) });
      return { results: results.map(({ id, meta, html, preprocessedMarkdown }) => ({ id, meta, html, preprocessedMarkdown })), warnings };
    };
    const main = await run(0);
    const pooled = await run(2);
    expect(pooled).toEqual(main);
    expect(main.results.map((r) => r.id)).toEqual(['one', 'two', 'three']);
    expect(main.results[1].html).toContain('<span style=');
    expect(main.warnings.map((w) => w.code)).toContain('math-invalid');
  }, 30000);

  it('raises a page error from the main thread, as without workers', async () => {
    const jobs = await jobsFor({ ...pages, broken: '---\ntitle: [unclosed\n---\n# Broken\n' });
    process.env.DOCSLIT_PARSE_WORKERS = '0';
    const mainError = await parsePages(jobs, { config: {}, cwd: dir }).catch((e) => e);
    process.env.DOCSLIT_PARSE_WORKERS = '2';
    const pooledError = await parsePages(jobs, { config: {}, cwd: dir }).catch((e) => e);
    expect(mainError).toBeInstanceOf(Error);
    expect(pooledError.constructor).toBe(mainError.constructor);
    expect(pooledError.message).toBe(mainError.message);
  }, 30000);
});
