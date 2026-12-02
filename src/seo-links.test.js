/**
 * Search-engine correctness of the static build: every generated link resolves from
 * every page depth, the site root agrees with the sitemap and robots.txt lists only
 * real sitemaps. The crawl tests resolve each <a href> against its page URL the way a
 * crawler does (scripts/crawl-dist.js) and require zero broken links.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'fs-extra';
import os from 'os';
import path from 'path';
import { spawn } from 'child_process';
import { createHash } from 'crypto';
import { fileURLToPath } from 'url';
import git from 'isomorphic-git';
import * as yaml from 'js-yaml';
import * as nodeFs from 'node:fs';
import { buildNavState, buildSidebarHtml } from './nav-chrome.js';
import { buildOfflineAppFile } from './template.js';
import { crawlDist } from '../scripts/crawl-dist.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BIN = path.join(__dirname, '..', 'bin', 'docslit.js');

function run(args, cwd, timeout = 120000) {
  return new Promise((resolve, reject) => {
    const proc = spawn('node', [BIN, ...args], { cwd });
    let stdout = ''; let stderr = '';
    proc.stdout.on('data', (d) => (stdout += d));
    proc.stderr.on('data', (d) => (stderr += d));
    const timer = setTimeout(() => { proc.kill(); reject(new Error(`timeout: ${args.join(' ')}`)); }, timeout);
    proc.on('close', (code) => { clearTimeout(timer); resolve({ code: code ?? 0, stdout, stderr }); });
  });
}

async function build(dir, args = []) {
  const res = await run(['build', ...args], dir);
  if (res.code !== 0) throw new Error(`build failed:\n${res.stdout}\n${res.stderr}`);
  return res;
}

const SIDEBAR = [
  { group: 'Overview', pages: ['overview/introduction', 'overview/who-its-for'] },
  { group: 'Get started', pages: ['get-started/sign-in', { id: 'get-started/setup' }] },
  { group: 'Reference', pages: ['reference/limits', 'faq'] },
];

const SPEC = `openapi: 3.0.0
info: { title: Pets, version: "1.0" }
paths:
  /pets:
    get: { operationId: listPets, summary: List pets, tags: [pets], responses: { "200": { description: ok } } }
    post: { operationId: createPet, summary: Create pet, tags: [pets], responses: { "201": { description: ok } } }
`;

/** Nested sections with sibling, parent-relative and .md links, as authors write them. */
async function writeDocs(dir, { api = false } = {}) {
  const page = (title, body = '') => `---\ntitle: ${title}\n---\n\n# ${title}\n\n${body}\n`;
  await fs.outputFile(path.join(dir, 'docs/overview/introduction.md'),
    page('Introduction', 'See [who it is for](who-its-for), [limits](../reference/limits), [the FAQ](../faq) and [setup](../get-started/setup.md).'));
  await fs.outputFile(path.join(dir, 'docs/overview/who-its-for.md'), page('Who it is for', 'Back to the [introduction](introduction).'));
  await fs.outputFile(path.join(dir, 'docs/get-started/sign-in.md'), page('Sign in', 'Next: [setup](setup).'));
  await fs.outputFile(path.join(dir, 'docs/get-started/setup.md'), page('Setup', 'Read [limits](../reference/limits).'));
  await fs.outputFile(path.join(dir, 'docs/reference/limits.md'), page('Limits', 'Start at [the introduction](../overview/introduction).'));
  await fs.outputFile(path.join(dir, 'docs/faq.md'), page('FAQ', 'See [overview/introduction](overview/introduction).'));
  if (api) {
    await fs.outputFile(path.join(dir, 'openapi.yaml'), SPEC);
    for (const [slug, op, title] of [['list-pets', 'listPets', 'List pets'], ['create-pet', 'createPet', 'Create pet']]) {
      await fs.outputFile(path.join(dir, `docs/api/${slug}.md`), `---\ntitle: ${title}\nlayout: api\n---\n\n# ${title}\n\n<wc-endpoint ref="${op}">\n\n</wc-endpoint>\n`);
    }
  }
}

function expectNoBrokenLinks(result) {
  const sample = result.broken.slice(0, 10).map((b) => `${b.page} -> ${b.href} (${b.target})`).join('\n');
  expect(result.checked).toBeGreaterThan(0);
  expect(result.broken, sample).toEqual([]);
}

const sitemapLocs = (xml) => [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
const canonicalOf = (html) => /<link rel="canonical" href="([^"]+)"/.exec(html)?.[1] ?? null;
const sidebarHrefs = (html) => [...html.matchAll(/<a class="sidebar-item[^"]*"[^>]*?\shref="([^"]*)"/g)].map((m) => m[1]);

// ── Unit: sidebar hrefs ────────────────────────────────────────────────────

describe('sidebar hrefs', () => {
  const config = { name: 'T', sidebar: SIDEBAR };

  it('are absolute for plain and { id } items', () => {
    const nav = buildNavState({ config, hrefPrefix: '' });
    const html = buildSidebarHtml(config, [], null, null, false, null, nav);
    expect(sidebarHrefs(html)).toEqual([
      '/overview/introduction', '/overview/who-its-for', '/get-started/sign-in', '/get-started/setup', '/reference/limits', '/faq',
    ]);
  });

  it('carry basePath, locale and version', () => {
    const nav = buildNavState({ config, basePath: '/docs', hrefPrefix: '/docs/fr/1.0' });
    const hrefs = sidebarHrefs(buildSidebarHtml(config, [], null, null, false, null, nav));
    expect(hrefs).toContain('/docs/fr/1.0/get-started/sign-in');
    expect(hrefs).toContain('/docs/fr/1.0/get-started/setup');
    expect(hrefs.every((h) => h.startsWith('/docs/fr/1.0/'))).toBe(true);
  });

  it('use #id in the offline shell, never a bare id', () => {
    const nav = buildNavState({ config, offline: true });
    const hrefs = sidebarHrefs(buildSidebarHtml(config, [], null, null, true, null, nav));
    expect(hrefs).toContain('#get-started/sign-in');
    expect(hrefs.every((h) => h.startsWith('#'))).toBe(true);
    // Without nav state the fallback is still never a bare (folder-relative) id.
    const bare = sidebarHrefs(buildSidebarHtml(config, [], null, null, false, null, null));
    expect(bare.every((h) => h.startsWith('/'))).toBe(true);
  });
});

// ── Build + crawl ──────────────────────────────────────────────────────────

describe('static build: nested sections with OpenAPI (hybrid sidebar)', () => {
  let dir; let dist;
  beforeAll(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'docslit-seo-'));
    dist = path.join(dir, 'dist');
    await writeDocs(dir, { api: true });
    await fs.outputJson(path.join(dir, 'docslit.json'), {
      name: 'SEO', url: 'https://example.com', openapi: 'openapi.yaml',
      sidebar: [...SIDEBAR, { group: 'API Reference', pages: [{ id: 'api/list-pets', method: 'GET' }, { id: 'api/create-pet', method: 'POST' }] }],
    });
    await build(dir);
  }, 180000);
  afterAll(() => fs.remove(dir));

  it('has no broken links when crawled', () => {
    expectNoBrokenLinks(crawlDist(dist));
  });

  it('gives API items and the Docs/API mode links absolute hrefs', async () => {
    const html = await fs.readFile(path.join(dist, 'reference/limits.html'), 'utf8');
    expect(html).toMatch(/class="sidebar-item api-nav-item[^"]*" data-page="api\/list-pets" href="\/api\/list-pets"/);
    expect(html).toMatch(/id="nav-api-link"[^>]*href="\/api\/list-pets"/);
    expect(html).toMatch(/class="sidebar-item sidebar-mode-item" data-page="api\/list-pets" href="\/api\/list-pets"/);
  });

  it('robots.txt lists sitemap.xml and not llms.txt as a sitemap', async () => {
    const robots = await fs.readFile(path.join(dist, 'robots.txt'), 'utf8');
    expect(robots).toContain('Sitemap: https://example.com/sitemap.xml');
    expect(robots).not.toMatch(/Sitemap:.*llms\.txt/);
    for (const agent of ['GPTBot', 'ChatGPT-User', 'OAI-SearchBot', 'ClaudeBot', 'Claude-User', 'Claude-SearchBot', 'PerplexityBot', 'Google-Extended', 'Applebot-Extended', 'CCBot']) {
      expect(robots).toContain(`User-agent: ${agent}\nAllow: /`);
    }
    expect(robots).not.toContain('Claude-Web');
    expect(robots).not.toContain('Content-Signal');
  });

  it('makes the root a redirect to the first page whose canonical is in the sitemap', async () => {
    const index = await fs.readFile(path.join(dist, 'index.html'), 'utf8');
    const locs = sitemapLocs(await fs.readFile(path.join(dist, 'sitemap.xml'), 'utf8'));
    expect(index).toContain('http-equiv="refresh" content="0;url=/overview/introduction"');
    expect(canonicalOf(index)).toBe('https://example.com/overview/introduction');
    expect(locs).toContain(canonicalOf(index));
    expect(locs).not.toContain('https://example.com/');
    // Every sitemap URL is the canonical of the page it names.
    for (const loc of locs) {
      const rel = loc.replace('https://example.com/', '');
      expect(canonicalOf(await fs.readFile(path.join(dist, `${rel}.html`), 'utf8'))).toBe(loc);
    }
  });
});

describe('static build: basePath "/docs" with i18n and OpenAPI', () => {
  let dir; let dist;
  beforeAll(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'docslit-seo-bp-'));
    dist = path.join(dir, 'dist');
    await writeDocs(dir, { api: true });
    // Only one page is translated; the rest fall back to the default locale.
    await fs.outputFile(path.join(dir, 'docs.fr/overview/introduction.md'), '---\ntitle: Introduction FR\n---\n\n# Introduction\n\nVoir [pour qui](who-its-for).\n');
    await fs.outputJson(path.join(dir, 'docslit.json'), {
      name: 'SEO', url: 'https://example.com', basePath: '/docs', openapi: 'openapi.yaml',
      agents: { contentSignals: { search: true, aiTrain: false } },
      i18n: { defaultLocale: 'en', locales: ['en', 'fr'] },
      sidebar: [...SIDEBAR, { group: 'API Reference', pages: [{ id: 'api/list-pets', method: 'GET' }, { id: 'api/create-pet', method: 'POST' }] }],
    });
    await build(dir);
  }, 180000);
  afterAll(() => fs.remove(dir));

  it('has no broken links when crawled under /docs', () => {
    expectNoBrokenLinks(crawlDist(dist, { base: '/docs' }));
  });

  it('prefixes sidebar hrefs with basePath and locale', async () => {
    const en = sidebarHrefs(await fs.readFile(path.join(dist, 'reference/limits.html'), 'utf8'));
    const fr = sidebarHrefs(await fs.readFile(path.join(dist, 'fr/overview/introduction.html'), 'utf8'));
    expect(en).toContain('/docs/get-started/sign-in');
    expect(en).toContain('/docs/api/list-pets');
    expect(fr).toContain('/docs/fr/get-started/sign-in');
    expect([...en, ...fr].every((h) => h.startsWith('/docs/'))).toBe(true);
  });

  it('links the Markdown copy as an alternate with basePath and locale prefix', async () => {
    const fr = await fs.readFile(path.join(dist, 'fr/overview/introduction.html'), 'utf8');
    expect(fr).toContain('<link rel="alternate" type="text/markdown" href="/docs/fr/overview/introduction.md">');
    const en = await fs.readFile(path.join(dist, 'faq.html'), 'utf8');
    expect(en).toContain('<link rel="alternate" type="text/markdown" href="/docs/faq.md">');
  });

  it('builds untranslated locale pages with a canonical to the default locale', async () => {
    expect(canonicalOf(await fs.readFile(path.join(dist, 'fr/faq.html'), 'utf8'))).toBe('https://example.com/docs/faq');
    expect(canonicalOf(await fs.readFile(path.join(dist, 'fr/overview/introduction.html'), 'utf8'))).toBe('https://example.com/docs/fr/overview/introduction');
  });

  it('keeps sitemap, robots and root canonical under basePath', async () => {
    const robots = await fs.readFile(path.join(dist, 'robots.txt'), 'utf8');
    expect(robots).toContain('Sitemap: https://example.com/docs/sitemap.xml');
    expect(robots).not.toContain('llms.txt');
    const groups = robots.match(/^User-agent:/gm).length;
    expect(robots.match(/^Allow: \/\nContent-Signal: search=yes, ai-train=no$/gm)).toHaveLength(groups);
    const locs = sitemapLocs(await fs.readFile(path.join(dist, 'sitemap.xml'), 'utf8'));
    expect(locs.every((l) => l.startsWith('https://example.com/docs/'))).toBe(true);
    const index = await fs.readFile(path.join(dist, 'index.html'), 'utf8');
    expect(canonicalOf(index)).toBe('https://example.com/docs/overview/introduction');
    expect(locs).toContain(canonicalOf(index));
    const frIndex = await fs.readFile(path.join(dist, 'fr/index.html'), 'utf8');
    expect(frIndex).toContain('content="0;url=/docs/fr/overview/introduction"');
  });
});

describe('static build: versions with basePath "/docs"', () => {
  let dir; let dist;
  const commitAll = async (message) => {
    const walk = async (d) => {
      const out = [];
      for (const e of await fs.readdir(path.join(dir, d), { withFileTypes: true })) {
        if (e.name === '.git' || e.name === 'dist') continue;
        const rel = path.posix.join(d, e.name);
        if (e.isDirectory()) out.push(...await walk(rel)); else out.push(rel);
      }
      return out;
    };
    for (const f of await walk('.')) await git.add({ fs: nodeFs, dir, filepath: f.replace(/^\.\//, '') });
    await git.commit({ fs: nodeFs, dir, message, author: { name: 't', email: 't@example.com' } });
  };
  beforeAll(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'docslit-seo-ver-'));
    dist = path.join(dir, 'dist');
    await writeDocs(dir);
    await fs.outputJson(path.join(dir, 'docslit.json'), {
      name: 'SEO', url: 'https://example.com', basePath: '/docs', sidebar: SIDEBAR,
      versions: { default: '2.0', list: [{ version: '2.0', branch: 'main' }, { version: '1.0', branch: 'v1' }] },
    });
    await git.init({ fs: nodeFs, dir, defaultBranch: 'main' });
    await commitAll('v2');
    await git.branch({ fs: nodeFs, dir, ref: 'v1', checkout: true });
    await fs.appendFile(path.join(dir, 'docs/faq.md'), '\nVersion one only.\n');
    await commitAll('v1');
    await git.checkout({ fs: nodeFs, dir, ref: 'main' });
    await build(dir);
  }, 180000);
  afterAll(() => fs.remove(dir));

  it('has no broken links when crawled under /docs', () => {
    expectNoBrokenLinks(crawlDist(dist, { base: '/docs' }));
  });

  it('writes basePath + version into sidebar and content links', async () => {
    const html = await fs.readFile(path.join(dist, '2.0/reference/limits.html'), 'utf8');
    expect(sidebarHrefs(html)).toContain('/docs/2.0/get-started/sign-in');
    const intro = await fs.readFile(path.join(dist, '2.0/overview/introduction.html'), 'utf8');
    // The content link (not the sidebar item) is rewritten with basePath + version.
    expect(intro).toMatch(/<a href="\/docs\/2\.0\/overview\/who-its-for">who it is for</);
  });

  it('redirects the roots and lists only canonical page URLs per version', async () => {
    const root = await fs.readFile(path.join(dist, 'index.html'), 'utf8');
    expect(root).toContain('content="0;url=/docs/2.0/overview/introduction"');
    const robots = await fs.readFile(path.join(dist, 'robots.txt'), 'utf8');
    expect(robots).toContain('Sitemap: https://example.com/docs/2.0/sitemap.xml');
    expect(robots).not.toContain('llms.txt');
    for (const v of ['2.0', '1.0']) {
      const index = await fs.readFile(path.join(dist, v, 'index.html'), 'utf8');
      const locs = sitemapLocs(await fs.readFile(path.join(dist, v, 'sitemap.xml'), 'utf8'));
      expect(canonicalOf(index)).toBe(`https://example.com/docs/${v}/overview/introduction`);
      expect(locs).toContain(canonicalOf(index));
      expect(locs).not.toContain(`https://example.com/docs/${v}/`);
    }
  });
});

describe('offline build', () => {
  let dir; let out;
  beforeAll(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'docslit-seo-off-'));
    out = path.join(dir, 'offline');
    await writeDocs(dir);
    await fs.outputJson(path.join(dir, 'docslit.json'), { name: 'SEO', sidebar: SIDEBAR });
    await build(dir, ['--offline', '--out', 'offline']);
  }, 180000);
  afterAll(() => fs.remove(dir));

  it('uses #id hrefs that work from file:// and has no broken links', async () => {
    const html = await fs.readFile(path.join(out, 'index.html'), 'utf8');
    const hrefs = sidebarHrefs(html);
    expect(hrefs).toContain('#get-started/sign-in');
    expect(hrefs.every((h) => h.startsWith('#'))).toBe(true);
    expect(html).toMatch(/class="nav-logo" href="index\.html"/);
    expectNoBrokenLinks(crawlDist(out, { file: true }));
  });

  it('offline click handlers read data-page, not the #id href', async () => {
    const app = await buildOfflineAppFile({ minify: false });
    expect(app).toContain('loadPage(navBtn.dataset.page)');
    expect(app).toContain('loadPage(this.dataset.page)');
    expect(app).not.toMatch(/loadPage\((navBtn|this)\.getAttribute\('href'\)\)/);
    // Prev/next links carry the id for that handler and a working #id href.
    expect(app).toContain(`'<a class="page-nav-btn" data-page="' + pid + '" href="' + phref + '"'`);
    expect(app).toContain("_OFFLINE ? '#' + prev.dataset.page");
  });
});

describe('agents.markdownFrontmatter and basePath in agent URLs', () => {
  let dir; let dist;
  const cfg = (extra = {}) => fs.outputJson(path.join(dir, 'docslit.json'), {
    name: 'FM', url: 'https://example.com', basePath: '/docs',
    sidebar: [{ group: 'G', pages: ['faq', 'plain'] }], ...extra,
  });
  beforeAll(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'docslit-mdfm-'));
    dist = path.join(dir, 'dist');
    await fs.outputFile(path.join(dir, 'docs/faq.md'), '---\ntitle: FAQ\ndescription: Questions\ntokens: 1\n---\n\n# FAQ\n\nHello there.\n');
    await fs.outputFile(path.join(dir, 'docs/plain.md'), '# Plain\n\nNo frontmatter here.\n');
    await git.init({ fs: nodeFs, dir, defaultBranch: 'main' });
    await cfg();
    for (const f of ['docslit.json', 'docs/faq.md', 'docs/plain.md']) await git.add({ fs: nodeFs, dir, filepath: f });
    await git.commit({ fs: nodeFs, dir, message: 'init', author: { name: 't', email: 't@example.com' } });
  }, 60000);
  afterAll(() => fs.remove(dir));

  it('is off by default: source frontmatter plus the directive, with basePath in its URLs', async () => {
    await build(dir);
    const md = await fs.readFile(path.join(dist, 'faq.md'), 'utf8');
    expect(md).toBe('---\ntitle: FAQ\ndescription: Questions\ntokens: 1\n---\n'
      + '> For AI agents: the complete documentation index is at [llms.txt](https://example.com/docs/llms.txt). This page as Markdown: [faq.md](https://example.com/docs/faq.md).\n\n'
      + '\n# FAQ\n\nHello there.\n');
    expect(await fs.readFile(path.join(dist, 'plain.md'), 'utf8')).toMatch(/^> For AI agents:/);
    const llms = await fs.readFile(path.join(dist, 'llms.txt'), 'utf8');
    expect(llms).toContain('(https://example.com/docs/faq.md)');
  }, 180000);

  it('adds title, url, updated and tokens when enabled', async () => {
    await cfg({ agents: { markdownFrontmatter: true } });
    await build(dir);
    const md = await fs.readFile(path.join(dist, 'faq.md'), 'utf8');
    const fm = yaml.load(/^---\n([\s\S]*?)\n---\n/.exec(md)[1]);
    expect(fm.title).toBe('FAQ');
    expect(fm.description).toBe('Questions');
    expect(fm.url).toBe('https://example.com/docs/faq');
    expect(fm.updated).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(typeof fm.tokens).toBe('number');
    expect(fm.tokens).not.toBe(1);
    expect(md).toMatch(/\n---\n> For AI agents:/);
    const index = await fs.readJson(path.join(dist, 'search-index.json'));
    expect(JSON.stringify(index)).not.toContain('tokens:');
  }, 180000);

  it('creates a frontmatter block for a page without one', async () => {
    const md = await fs.readFile(path.join(dist, 'plain.md'), 'utf8');
    expect(md.startsWith('---\n')).toBe(true);
    const fm = yaml.load(/^---\n([\s\S]*?)\n---\n/.exec(md)[1]);
    expect(fm.title).toBe('Plain');
    expect(fm.url).toBe('https://example.com/docs/plain');
    expect(fm.description).toBeUndefined();
  });
});

describe('sitemap.md and changes.md', () => {
  const dirs = [];
  const make = async (config, args = []) => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'docslit-smap-'));
    dirs.push(dir);
    for (const id of ['a', 'b', 'c', 'd']) await fs.outputFile(path.join(dir, `docs/${id}.md`), `---\ntitle: Page ${id.toUpperCase()}\n---\n\n# ${id}\n`);
    await fs.outputJson(path.join(dir, 'docslit.json'), {
      name: 'Map', basePath: '/docs',
      sidebar: [{ group: 'Start', pages: ['a', { group: 'Sub', pages: ['b'] }, 'c'] }, { group: 'Ref', pages: ['d'] }],
      ...config,
    });
    await build(dir, args);
    return dir;
  };
  afterAll(() => Promise.all(dirs.map((d) => fs.remove(d))));

  it('writes sitemap.md as a nested navigation tree, plus changes.md and the Optional links', async () => {
    const dir = await make({ url: 'https://example.com' });
    const dist = path.join(dir, 'dist');
    expect(await fs.readFile(path.join(dist, 'sitemap.md'), 'utf8')).toBe([
      '# Map site map', '', '## Start', '',
      '- [Page A](https://example.com/docs/a.md)',
      '- **Sub**',
      '  - [Page B](https://example.com/docs/b.md)',
      '- [Page C](https://example.com/docs/c.md)', '', '## Ref', '',
      '- [Page D](https://example.com/docs/d.md)', '',
    ].join('\n'));

    const changes = (await fs.readFile(path.join(dist, 'changes.md'), 'utf8')).split('\n');
    expect(changes[0]).toBe('# Recent changes: Map');
    const entries = changes.filter((l) => l.startsWith('- '));
    expect(entries).toHaveLength(4);
    for (const l of entries) expect(l).toMatch(/^- \d{4}-\d{2}-\d{2} \[Page [A-D]\]\(https:\/\/example\.com\/docs\/[a-d]\.md\)$/);
    const dates = entries.map((l) => l.slice(2, 12));
    expect(dates).toEqual([...dates].sort().reverse());

    const llms = await fs.readFile(path.join(dist, 'llms.txt'), 'utf8');
    expect(llms).toMatch(/## Optional\n\n- \[Site map\]\(https:\/\/example\.com\/docs\/sitemap\.md\)\n- \[Recent changes\]\(https:\/\/example\.com\/docs\/changes\.md\)\n- \[Full documentation\]\(https:\/\/example\.com\/docs\/llms-full\.txt\)/);
    const agent = await fs.readJson(path.join(dist, '.well-known/agent.json'));
    expect(agent.docs.sitemap_md).toBe('https://example.com/docs/sitemap.md');
    expect(agent.docs.changes_md).toBe('https://example.com/docs/changes.md');

    // An incremental rebuild reproduces the same files.
    const before = await fs.readFile(path.join(dist, 'sitemap.md'), 'utf8');
    await build(dir, ['--incremental']);
    expect(await fs.readFile(path.join(dist, 'sitemap.md'), 'utf8')).toBe(before);
    expect(await fs.readFile(path.join(dist, 'llms.txt'), 'utf8')).toBe(llms);
  }, 180000);

  it('omits changes.md and its links without a site url', async () => {
    const dir = await make({});
    const dist = path.join(dir, 'dist');
    expect(await fs.pathExists(path.join(dist, 'changes.md'))).toBe(false);
    expect(await fs.readFile(path.join(dist, 'sitemap.md'), 'utf8')).toContain('- [Page A](/docs/a.md)');
    const llms = await fs.readFile(path.join(dist, 'llms.txt'), 'utf8');
    expect(llms).toContain('- [Site map](/docs/sitemap.md)');
    expect(llms).not.toContain('changes.md');
    const agent = await fs.readJson(path.join(dist, '.well-known/agent.json'));
    expect(agent.docs.sitemap_md).toBe('/docs/sitemap.md');
    expect(agent.docs.changes_md).toBeUndefined();
  }, 180000);
});

describe('agent renditions (<id>.agent.md)', () => {
  const dirs = [];
  const make = async (agentBody, { locales = false } = {}) => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'docslit-agentmd-'));
    dirs.push(dir);
    await fs.outputFile(path.join(dir, 'docs/a.md'), '---\ntitle: Page A\n---\n\n# Page A\n\nHuman uniquehumantext here.\n');
    await fs.outputFile(path.join(dir, 'docs/a.agent.md'), agentBody);
    await fs.outputJson(path.join(dir, 'docslit.json'), {
      name: 'Agent', sidebar: [{ group: 'Start', pages: ['a'] }],
      ...(locales ? { i18n: { defaultLocale: 'en', locales: ['en', 'fr'] } } : {}),
    });
    if (locales) {
      await fs.outputFile(path.join(dir, 'docs.fr/a.md'), '---\ntitle: Page A fr\n---\n\n# Page A fr\n\nFrench uniquehumantext.\n');
      await fs.outputFile(path.join(dir, 'docs.fr/a.agent.md'), 'Locale agentonlytext {{VAR}}\n');
    }
    const res = await build(dir);
    return { dir, dist: path.join(dir, 'dist'), res };
  };
  afterAll(() => Promise.all(dirs.map((d) => fs.remove(d))));

  it('replaces the agent copy and llms-full.txt but keeps the HTML page and search index human', async () => {
    const { dist } = await make('---\ntitle: ignored\n---\nAgent agentonlytext {{VAR}} <wc-callout>raw</wc-callout>\n');
    const md = await fs.readFile(path.join(dist, 'a.md'), 'utf8');
    expect(md).toContain('Agent agentonlytext {{VAR}} <wc-callout>raw</wc-callout>');
    expect(md).not.toContain('uniquehumantext');
    expect(md).not.toContain('title: ignored');
    expect(md).toContain('title: Page A');
    expect(await fs.readFile(path.join(dist, 'a.html'), 'utf8')).not.toContain('agentonlytext');
    const index = await fs.readFile(path.join(dist, 'search-index.json'), 'utf8');
    expect(index).toContain('uniquehumantext');
    expect(index).not.toContain('agentonlytext');
    expect(index).not.toContain('For AI agents');
    expect(md).toContain('For AI agents');
    const full = await fs.readFile(path.join(dist, 'llms-full.txt'), 'utf8');
    expect(full).toContain('agentonlytext');
    expect(full).not.toContain('uniquehumantext');
    expect(await fs.pathExists(path.join(dist, 'a.agent.md'))).toBe(false);
    expect(await fs.pathExists(path.join(dist, 'a.agent.html'))).toBe(false);
  }, 180000);

  it('uses the locale rendition for translated pages', async () => {
    const { dist } = await make('Default agentonlytext\n', { locales: true });
    const fr = await fs.readFile(path.join(dist, 'fr/a.md'), 'utf8');
    expect(fr).toContain('Locale agentonlytext {{VAR}}');
    expect(fr).not.toContain('uniquehumantext');
  }, 180000);

  it('ignores a rendition over 1 MiB with a warning', async () => {
    const { dist, res } = await make('x'.repeat(1024 * 1024 + 1));
    expect(res.stdout).toContain('Agent rendition is over 1 MiB');
    const md = await fs.readFile(path.join(dist, 'a.md'), 'utf8');
    expect(md).toContain('uniquehumantext');
  }, 180000);
});

describe('agent skills output', () => {
  const dirs = [];
  const SKILL = '---\nname: deploy-app\ndescription: Deploys the app.\n---\n\n# Deploy\r\nBytes stay exact.\n';
  const make = async (config, withSkill) => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'docslit-skills-build-'));
    dirs.push(dir);
    await fs.outputFile(path.join(dir, 'docs/a.md'), '---\ntitle: A\n---\n\n# A\n');
    if (withSkill) await fs.outputFile(path.join(dir, 'skills/deploy-app/SKILL.md'), SKILL);
    await fs.outputJson(path.join(dir, 'docslit.json'), { name: 'My Docs', url: 'https://example.com', basePath: '/docs', sidebar: [{ group: 'G', pages: ['a'] }], ...config });
    await build(dir);
    return path.join(dir, 'dist');
  };
  afterAll(() => Promise.all(dirs.map((d) => fs.remove(d))));

  it('publishes authored skills with both indexes, discovery links and .nojekyll', async () => {
    const dist = await make({}, true);
    const sha = createHash('sha256').update(SKILL).digest('hex');
    const idx = await fs.readJson(path.join(dist, '.well-known/agent-skills/index.json'));
    expect(idx).toEqual({
      $schema: 'https://schemas.agentskills.io/discovery/0.2.0/schema.json',
      skills: [{ name: 'deploy-app', type: 'skill-md', description: 'Deploys the app.', url: 'https://example.com/docs/.well-known/agent-skills/deploy-app/SKILL.md', digest: `sha256:${sha}` }],
    });
    expect(await fs.readJson(path.join(dist, '.well-known/skills/index.json'))).toEqual({
      skills: [{ name: 'deploy-app', description: 'Deploys the app.', files: ['SKILL.md'] }],
    });
    for (const p of ['.well-known/agent-skills/deploy-app/SKILL.md', '.well-known/skills/deploy-app/SKILL.md']) {
      expect((await fs.readFile(path.join(dist, p))).equals(Buffer.from(SKILL))).toBe(true);
    }
    const skillMd = await fs.readFile(path.join(dist, 'skill.md'), 'utf8');
    expect(skillMd).toContain('name: my-docs');
    expect(skillMd).toContain('Read and search the My Docs documentation.');
    expect(skillMd).toContain('https://example.com/docs/llms.txt');
    expect(skillMd).toContain('https://example.com/docs/changes.md');
    expect(skillMd).toContain('npx -y docslit mcp https://example.com/docs');
    expect(skillMd).toContain('deploy-app/SKILL.md');
    expect(skillMd).toContain('npx skills add https://example.com/docs');
    expect(await fs.pathExists(path.join(dist, '.well-known/agent-skills/my-docs'))).toBe(false);
    expect(await fs.pathExists(path.join(dist, '.nojekyll'))).toBe(true);
    const agent = await fs.readJson(path.join(dist, '.well-known/agent.json'));
    expect(agent.docs.skills_index).toBe('https://example.com/docs/.well-known/agent-skills/index.json');
    expect(agent.docs.skill_md).toBe('https://example.com/docs/skill.md');
    expect(await fs.readFile(path.join(dist, 'llms.txt'), 'utf8')).toContain('- [Agent skill](https://example.com/docs/skill.md)');
    expect(await fs.readFile(path.join(dist, '_headers'), 'utf8')).toContain(
      '  Link: </docs/llms.txt>; rel="describedby llms-txt"; type="text/plain", </docs/.well-known/agent-skills/index.json>; rel="agent-skills"; type="application/json"\n');
    const vj = await fs.readJson(path.join(dist, 'vercel.json'));
    expect(vj.headers.at(-1).headers[0].value).toContain('rel="agent-skills"');
  }, 180000);

  it('lists the generated site skill when the project has none', async () => {
    const dist = await make({}, false);
    const idx = await fs.readJson(path.join(dist, '.well-known/agent-skills/index.json'));
    expect(idx.skills.map((s) => s.name)).toEqual(['my-docs']);
    const served = await fs.readFile(path.join(dist, '.well-known/agent-skills/my-docs/SKILL.md'));
    expect(served.equals(await fs.readFile(path.join(dist, 'skill.md')))).toBe(true);
    expect(idx.skills[0].digest).toBe('sha256:' + createHash('sha256').update(served).digest('hex'));
    expect((await fs.readFile(path.join(dist, '.well-known/skills/my-docs/SKILL.md'))).equals(served)).toBe(true);
  }, 180000);

  it('writes nothing with agents.skills: false', async () => {
    const dist = await make({ agents: { skills: false } }, true);
    for (const p of ['skill.md', '.nojekyll', '.well-known/agent-skills', '.well-known/skills']) {
      expect(await fs.pathExists(path.join(dist, p))).toBe(false);
    }
    expect(await fs.readFile(path.join(dist, 'llms.txt'), 'utf8')).not.toContain('Agent skill');
    expect(await fs.readFile(path.join(dist, '_headers'), 'utf8')).not.toContain('agent-skills');
  }, 180000);
});
