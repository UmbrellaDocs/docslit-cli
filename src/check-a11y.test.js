import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'fs-extra';
import os from 'os';
import path from 'path';
import { stripVTControlCharacters } from 'util';
import {
  startStaticServer, discoverPages, tagsForLevel, shouldFail, summarize,
  formatText, formatJson, formatGithub, runA11yCheck, normalizeViolations,
} from './check-a11y.js';

let root;
const STUB = '<html><head><meta http-equiv="refresh" content="0; url=/intro"></head></html>';
const PAGE = (t) => `<!doctype html><title>${t}</title><p>${t}</p>`;

beforeAll(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'a11y-'));
  await fs.outputFile(path.join(root, 'index.html'), STUB);
  await fs.outputFile(path.join(root, 'intro.html'), PAGE('intro'));
  await fs.outputFile(path.join(root, 'guide/setup.html'), PAGE('setup'));
  await fs.outputFile(path.join(root, 'guide/index.html'), PAGE('guide-index'));
  await fs.outputFile(path.join(root, 'old.html'), STUB);
  await fs.outputFile(path.join(root, '404.html'), PAGE('nf'));
  await fs.outputFile(path.join(root, 'docslit-vendor/x.html'), PAGE('v'));
  await fs.outputFile(path.join(root, 'vendor/x.html'), PAGE('real vendor page'));
  await fs.outputFile(path.join(root, 'docslit.css'), 'body{}');
  await fs.outputFile(path.join(root, 'secret.txt'), 'outside');
  await fs.outputFile(path.join(root, 'sub/inner.txt'), 'inner');
});
afterAll(() => fs.remove(root));

describe('startStaticServer', () => {
  it('maps /x to x.html, /x/ to x/index.html and serves files with content types', async () => {
    const s = await startStaticServer({ root });
    try {
      const a = await fetch(`${s.url}/intro`);
      expect(a.status).toBe(200);
      expect(a.headers.get('content-type')).toContain('text/html');
      expect(await a.text()).toContain('intro');
      expect(await (await fetch(`${s.url}/guide/`)).text()).toContain('guide-index');
      expect(await (await fetch(`${s.url}/guide/setup`)).text()).toContain('setup');
      const css = await fetch(`${s.url}/docslit.css`);
      expect(css.headers.get('content-type')).toContain('text/css');
      expect((await fetch(`${s.url}/missing`)).status).toBe(404);
    } finally { await s.close(); }
  });

  it('serves under basePath and 404s outside it', async () => {
    const s = await startStaticServer({ root, basePath: '/docs' });
    try {
      expect(s.url).toMatch(/\/docs$/);
      expect((await fetch(`${s.url}/intro`)).status).toBe(200);
      const origin = new URL(s.url).origin;
      expect((await fetch(`${origin}/intro`)).status).toBe(404);
    } finally { await s.close(); }
  });

  it('rejects path traversal', async () => {
    const s = await startStaticServer({ root: path.join(root, 'sub') });
    try {
      const origin = new URL(s.url).origin;
      expect((await fetch(`${origin}/inner.txt`)).status).toBe(200);
      // fetch normalises "..", so send the raw request.
      const net = await import('node:net');
      const status = await new Promise((resolve) => {
        const sock = net.connect(new URL(s.url).port, '127.0.0.1', () => sock.write('GET /../secret.txt HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n'));
        let d = ''; sock.on('data', (c) => { d += c; }); sock.on('end', () => resolve(d.split(' ')[1]));
      });
      expect(status).toBe('404');
      expect((await fetch(`${origin}/%2e%2e/secret.txt`)).status).toBe(404);
    } finally { await s.close(); }
  });
});

describe('discoverPages', () => {
  it('excludes stubs, vendor and 404', async () => {
    const ids = (await discoverPages(root)).map((p) => p.id);
    expect(ids).toEqual(['guide/index', 'guide/setup', 'intro', 'vendor/x']);
  });
  it('maps ids to URL paths', async () => {
    const m = Object.fromEntries((await discoverPages(root)).map((p) => [p.id, p.urlPath]));
    expect(m['guide/index']).toBe('/guide/');
    expect(m.intro).toBe('/intro');
  });
  it('honours --pages and --max', async () => {
    expect((await discoverPages(root, { pages: ['intro'] })).map((p) => p.id)).toEqual(['intro']);
    expect(await discoverPages(root, { max: 2 })).toHaveLength(2);
  });
  it('returns [] for a missing folder', async () => {
    expect(await discoverPages(path.join(root, 'nope'))).toEqual([]);
  });
});

describe('tagsForLevel', () => {
  it('maps levels to axe tags', () => {
    expect(tagsForLevel('wcag2a')).toEqual(['wcag2a']);
    expect(tagsForLevel()).toEqual(['wcag2a', 'wcag2aa']);
    expect(tagsForLevel('wcag21aa')).toEqual(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']);
    expect(tagsForLevel('wcag22aa')).toEqual(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']);
    expect(tagsForLevel('bogus')).toBeNull();
  });
});

const AXE = {
  violations: [
    { id: 'color-contrast', impact: 'serious', help: 'Contrast too low', helpUrl: 'https://x/cc',
      nodes: [{ target: [['wc-callout', 'p.a']], html: '<p class="a">' + 'x'.repeat(300) + '</p>' }, { target: ['#b'], html: '<b id="b"></b>' }] },
    { id: 'region', impact: 'moderate', help: 'Use landmarks', helpUrl: 'https://x/r', nodes: [{ target: ['div'], html: '<div></div>' }] },
  ],
};
const FAKE = {
  ok: false, level: 'wcag2aa',
  pages: [{ id: 'intro', file: 'intro.html', themes: [{ theme: 'dark', violations: normalizeViolations(AXE) }] }],
  summary: null,
};
FAKE.summary = summarize(FAKE.pages);

describe('normalizeViolations', () => {
  it('joins shadow targets with >>> and trims html', () => {
    const v = normalizeViolations(AXE)[0];
    expect(v.nodes[0].target).toBe('wc-callout >>> p.a');
    expect(v.nodes[0].html.length).toBeLessThanOrEqual(200);
  });
});

describe('formatters', () => {
  it('text groups by rule with a summary', () => {
    const t = stripVTControlCharacters(formatText(FAKE));
    expect(t).toContain('color-contrast');
    expect(t).toContain('wc-callout >>> p.a');
    expect(t).toContain('2 violations across 1 page');
  });
  it('json has the documented shape', () => {
    const j = JSON.parse(formatJson(FAKE));
    expect(Object.keys(j)).toEqual(['ok', 'level', 'pages', 'summary']);
    expect(j.summary).toEqual({ pages: 1, violations: 2, byImpact: { minor: 0, moderate: 1, serious: 1, critical: 0 } });
  });
  it('github uses error for serious and warning for moderate', () => {
    const lines = formatGithub(FAKE, () => 'docs/intro.md').split('\n');
    expect(lines[0]).toMatch(/^::error file=docs\/intro\.md,title=color-contrast::/);
    expect(lines[1]).toMatch(/^::warning file=docs\/intro\.md,title=region::/);
  });
});

describe('exit-code logic', () => {
  const pages = FAKE.pages;
  it('fails at or above --fail-on', () => {
    expect(shouldFail(pages)).toBe(true);
    expect(shouldFail(pages, 'critical')).toBe(false);
    expect(shouldFail(pages, 'minor')).toBe(true);
    expect(shouldFail([{ id: 'a', themes: [{ theme: 'light', violations: [] }] }], 'minor')).toBe(false);
  });
});

describe('runA11yCheck (fake playwright)', () => {
  it('visits every page in each theme and never needs a real browser', async () => {
    const visited = []; const themesSet = []; let closed = false; let scripts = 0; let settled = 0;
    const page = {
      goto: async (url) => { visited.push(url); },
      waitForFunction: async () => { throw new Error('timeout'); }, // must not be fatal
      addScriptTag: async () => { scripts++; },
      evaluate: async (fn, arg) => {
        if (Array.isArray(arg)) return AXE;
        if (arg === undefined) { settled++; return undefined; } // SETTLE: freeze animations, await fonts
        themesSet.push(arg); return undefined;
      },
    };
    const playwright = { chromium: { launch: async () => ({ newPage: async () => page, close: async () => { closed = true; } }) } };
    const res = await runA11yCheck({ outDir: root, config: { basePath: '/docs' }, options: {}, deps: { playwright, axeSource: '/*axe*/' } });
    expect(closed).toBe(true);
    expect(visited).toHaveLength(4);
    expect(visited[0]).toMatch(/\/docs\/guide\/$/);
    expect(scripts).toBe(4);
    expect(themesSet).toEqual(['light', 'dark', 'light', 'dark', 'light', 'dark', 'light', 'dark']);
    expect(settled).toBe(16); // before and after each theme switch
    expect(res.summary.violations).toBe(16);
    expect(res.ok).toBe(false);
    const ok = await runA11yCheck({ outDir: root, options: { failOn: 'critical', theme: 'dark', pages: ['intro'] }, deps: { playwright, axeSource: 'x' } });
    expect(ok.ok).toBe(true);
    expect(ok.pages).toHaveLength(1);
  });

  it('closes the browser when a page fails', async () => {
    let closed = false;
    const page = { goto: async () => { throw new Error('boom'); } };
    const playwright = { chromium: { launch: async () => ({ newPage: async () => page, close: async () => { closed = true; } }) } };
    await expect(runA11yCheck({ outDir: root, deps: { playwright, axeSource: 'x' } })).rejects.toThrow('boom');
    expect(closed).toBe(true);
  });
});
