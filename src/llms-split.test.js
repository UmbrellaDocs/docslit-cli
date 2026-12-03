import { describe, it, expect, afterAll } from 'vitest';
import fs from './fsx.js';
import os from 'os';
import path from 'path';
import { spawn } from 'child_process';
import { fileURLToPath } from 'url';
import { buildLlmsFiles, renderLlms, uniqueSlug, getLlmsLimits, FULL_TRUNCATED_MARKER } from './llms-index.js';

const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'docslit.js');
function run(args, cwd) {
  return new Promise((resolve) => {
    const proc = spawn('node', [BIN, ...args], { cwd });
    let out = '';
    proc.stdout.on('data', (d) => (out += d));
    proc.stderr.on('data', (d) => (out += d));
    proc.on('close', (code) => resolve({ code: code ?? 0, out }));
  });
}

const header = ['# Site', '', '> desc', ''];
const sections = [
  { title: 'Guides', lines: ['- [A](https://x/a.md)', '- [B](https://x/b.md)'] },
  { title: 'API Ref!', lines: Array.from({ length: 6 }, (_, i) => `- [P${i}](https://x/p${i}.md): description number ${i}`) },
  { title: 'api ref', lines: ['- [Z](https://x/z.md)'] },
];
const optional = ['- [Site map](https://x/sitemap.md)'];

describe('llms index helpers', () => {
  it('reads limits with defaults and 0 as unlimited', () => {
    expect(getLlmsLimits({})).toEqual({ fullMaxChars: 4000000, indexMaxChars: 100000 });
    expect(getLlmsLimits({ agents: { llms: { fullMaxChars: 0, indexMaxChars: 50 } } })).toEqual({ fullMaxChars: 0, indexMaxChars: 50 });
  });

  it('slugs are lowercase, dash-separated and de-duplicated', () => {
    const used = new Set();
    expect([uniqueSlug('API Ref!', used), uniqueSlug('api ref', used), uniqueSlug('Tab — Group', used)]).toEqual(['api-ref', 'api-ref-2', 'tab-group']);
  });

  it('leaves a small index as a single file', () => {
    const f = buildLlmsFiles({ siteTitle: 'Site', headerLines: header, sections, optionalLines: optional, maxChars: 100000, baseUrl: 'https://x/' });
    expect(Object.keys(f)).toEqual(['llms.txt']);
    expect(f['llms.txt']).toBe(renderLlms(header, sections, optional));
    expect(buildLlmsFiles({ siteTitle: 'Site', headerLines: header, sections, optionalLines: optional, maxChars: 0, baseUrl: 'https://x/' })['llms.txt']).toBe(f['llms.txt']);
  });

  it('splits into a root with a Sections list and one sub-index per section', () => {
    const f = buildLlmsFiles({ siteTitle: 'Site', headerLines: header, sections, optionalLines: optional, maxChars: 300, baseUrl: 'https://x/docs/' });
    expect(f['llms.txt']).toBe([
      '# Site', '', '> desc', '', '## Sections', '',
      '- [Guides](https://x/docs/llms/guides.txt): 2 pages',
      '- [API Ref!](https://x/docs/llms/api-ref.txt): 6 pages',
      '- [api ref](https://x/docs/llms/api-ref-2.txt): 1 page',
      '', '## Optional', '', '- [Site map](https://x/sitemap.md)', '',
    ].join('\n'));
    expect(f['llms/guides.txt']).toBe('# Site: Guides\n\n- [A](https://x/a.md)\n- [B](https://x/b.md)\n');
    expect(f['llms/api-ref-2.txt']).toBe('# Site: api ref\n\n- [Z](https://x/z.md)\n');
  });

  it('splits an oversized section into numbered parts at line boundaries', () => {
    const f = buildLlmsFiles({ siteTitle: 'Site', headerLines: header, sections: [sections[1]], optionalLines: optional, maxChars: 120, baseUrl: 'https://x/' });
    const parts = Object.keys(f).filter((k) => k.startsWith('llms/'));
    expect(parts.length).toBeGreaterThan(1);
    expect(parts[0]).toBe('llms/api-ref-1.txt');
    for (const k of parts) {
      expect(f[k].length).toBeLessThanOrEqual(120);
      expect(f[k].startsWith('# Site: API Ref!\n\n- [P')).toBe(true);
      expect(f['llms.txt']).toContain(`(https://x/${k})`);
    }
    expect(parts.map((k) => f[k]).join('')).toContain('description number 5');
    expect(f['llms.txt']).toContain('[API Ref! (part 1)](https://x/llms/api-ref-1.txt)');
  });
});

describe('build: llms-full cap, split indexes, per-tab indexes', () => {
  const dirs = [];
  afterAll(() => Promise.all(dirs.map((d) => fs.remove(d))));
  async function project(config, pages) {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'docslit-llms-'));
    dirs.push(dir);
    await fs.outputJson(path.join(dir, 'docslit.json'), config);
    for (const [id, body] of Object.entries(pages)) await fs.outputFile(path.join(dir, 'docs', `${id}.md`), `---\ntitle: ${id}\ndescription: About ${id}\n---\n\n# ${id}\n\n${body}\n`);
    return dir;
  }

  it('truncates llms-full.txt at a page boundary, with the marker and a warning', async () => {
    const dir = await project({
      name: 'Cap', url: 'https://docs.example.com',
      agents: { llms: { fullMaxChars: 600 } },
      sidebar: [{ group: 'G', pages: ['one', 'two', 'three'] }],
    }, { one: 'a'.repeat(250), two: 'b'.repeat(250), three: 'c'.repeat(250) });
    const res = await run(['build'], dir);
    expect(res.code).toBe(0);
    expect(res.out).toMatch(/llms-full\.txt reached the agents\.llms\.fullMaxChars limit \(600\); included \d of 3 pages/);
    const full = await fs.readFile(path.join(dir, 'dist/llms-full.txt'), 'utf8');
    expect(full.endsWith(FULL_TRUNCATED_MARKER)).toBe(true);
    expect(FULL_TRUNCATED_MARKER).toBe('\n\n<!-- llms-full.txt truncated: size limit reached. Read individual pages through their .md URLs listed in llms.txt. -->\n');
    expect(full).toContain('# Source: one.md');
    expect(full).not.toContain('# Source: three.md');
    expect(full).not.toMatch(/c{50}/);
    const body = full.slice(0, -FULL_TRUNCATED_MARKER.length);
    expect(body.length).toBeLessThanOrEqual(600);
  }, 120000);

  it('includes the first page even when it alone exceeds the limit', async () => {
    const dir = await project({ name: 'Cap1', agents: { llms: { fullMaxChars: 50 } }, sidebar: [{ group: 'G', pages: ['one', 'two'] }] }, { one: 'a'.repeat(300), two: 'b' });
    expect((await run(['build'], dir)).code).toBe(0);
    const full = await fs.readFile(path.join(dir, 'dist/llms-full.txt'), 'utf8');
    expect(full).toContain('a'.repeat(300));
    expect(full).not.toContain('# Source: two.md');
    expect(full.endsWith(FULL_TRUNCATED_MARKER)).toBe(true);
  }, 120000);

  it('does not truncate a small site by default', async () => {
    const dir = await project({ name: 'Small', sidebar: [{ group: 'G', pages: ['one'] }] }, { one: 'hello' });
    const res = await run(['build'], dir);
    expect(res.out).not.toContain('fullMaxChars');
    const full = await fs.readFile(path.join(dir, 'dist/llms-full.txt'), 'utf8');
    expect(full).not.toContain('truncated');
    const llms = await fs.readFile(path.join(dir, 'dist/llms.txt'), 'utf8');
    expect(llms).not.toContain('## Sections');
    expect(await fs.pathExists(path.join(dir, 'dist/llms'))).toBe(false);
  }, 120000);

  it('splits a large index and writes per-tab indexes', async () => {
    const dir = await project({
      name: 'Big', url: 'https://docs.example.com', basePath: '/docs',
      agents: { llms: { indexMaxChars: 700 } },
      tabs: [
        { tab: 'Guides', sidebar: [{ group: 'Start', pages: ['a', 'b'] }] },
        { tab: 'API', sidebar: [{ group: 'Endpoints', pages: ['c', 'd', 'e', 'f'] }] },
      ],
    }, { a: 'x', b: 'x', c: 'x', d: 'x', e: 'x', f: 'x' });
    const res = await run(['build'], dir);
    expect(res.code, res.out).toBe(0);
    const root = await fs.readFile(path.join(dir, 'dist/llms.txt'), 'utf8');
    expect(root).toContain('## Sections');
    expect(root).toMatch(/- \[Guides — Start\]\(https:\/\/docs\.example\.com\/docs\/llms\/guides-start\.txt\): 2 pages/);
    expect(root).toContain('- [API index](https://docs.example.com/docs/api/llms.txt)');
    expect(root).toContain('- [Guides index](https://docs.example.com/docs/guides/llms.txt)');
    const sub = await fs.readFile(path.join(dir, 'dist/llms/guides-start.txt'), 'utf8');
    expect(sub).toContain('# Big: Guides — Start');
    expect(sub).toContain('- [a](https://docs.example.com/docs/a.md): About a');
    const tab = await fs.readFile(path.join(dir, 'dist/api/llms.txt'), 'utf8');
    expect(tab).toContain('- [c](https://docs.example.com/docs/c.md): About c');
    expect(tab).not.toContain('/a.md');
  }, 120000);
});
