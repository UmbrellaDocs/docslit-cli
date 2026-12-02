import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'fs-extra';
import os from 'os';
import path from 'path';
import { execFile } from 'child_process';
import { fileURLToPath } from 'url';

const BIN = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../bin/docslit.js');
const run = (args, cwd) => new Promise((resolve) => execFile('node', [BIN, ...args], { cwd, timeout: 120000 }, (err, stdout, stderr) => resolve({ code: err ? err.code : 0, stdout, stderr })));

describe('locale sites get their own agent files and search index', () => {
  let dir;
  beforeAll(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'docslit-i18n-agent-'));
    await fs.outputJson(path.join(dir, 'docslit.json'), {
      name: 'Acme', url: 'https://docs.example.com', basePath: '/docs',
      sidebar: [{ group: 'G', pages: ['a', 'b'] }],
      i18n: { defaultLocale: 'en', locales: ['en', 'fr'] },
    });
    await fs.outputFile(path.join(dir, 'docs/a.md'), '---\ntitle: Alpha\n---\n# Alpha\n\nHello.\n');
    await fs.outputFile(path.join(dir, 'docs/b.md'), '---\ntitle: Beta\n---\n# Beta\n\nWorld.\n');
    await fs.outputFile(path.join(dir, 'docs.fr/a.md'), '---\ntitle: Alpha FR\n---\n# Alpha FR\n\nBonjour.\n');
    const r = await run(['build'], dir);
    if (r.code !== 0) throw new Error(r.stdout + r.stderr);
  }, 180000);
  afterAll(() => fs.remove(dir));

  it('writes llms.txt, sitemap.md, llms-full.txt and search-index.json under /fr/', async () => {
    for (const f of ['llms.txt', 'llms-full.txt', 'sitemap.md', 'search-index.json']) {
      expect(await fs.pathExists(path.join(dir, 'dist/fr', f))).toBe(true);
    }
    const llms = await fs.readFile(path.join(dir, 'dist/fr/llms.txt'), 'utf8');
    expect(llms).toContain('[Alpha FR](https://docs.example.com/docs/fr/a.md)');
    expect(llms).toContain('(https://docs.example.com/docs/fr/b.md)');
    const index = await fs.readJson(path.join(dir, 'dist/fr/search-index.json'));
    expect(index.map((e) => e.title)).toContain('Alpha FR');
  });

  it('points the agent notes of locale pages at the locale llms.txt', async () => {
    const md = await fs.readFile(path.join(dir, 'dist/fr/a.md'), 'utf8');
    expect(md).toContain('https://docs.example.com/docs/fr/llms.txt');
    const html = await fs.readFile(path.join(dir, 'dist/fr/a.html'), 'utf8');
    expect(html).toContain('href="https://docs.example.com/docs/fr/llms.txt"');
    const root = await fs.readFile(path.join(dir, 'dist/a.html'), 'utf8');
    expect(root).toContain('href="https://docs.example.com/docs/llms.txt"');
  });
});
