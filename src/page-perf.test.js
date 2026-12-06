// Regressions for visitor-facing page performance (Lighthouse TBT and CLS).
import { describe, it, expect } from 'vitest';
import { renderShell, buildAppFile, buildComponentsFile } from './template.js';
import { renderMarkdown } from './unified.js';

describe('search index is not built on page load', () => {
  it('only prefetches search on intent, never unconditionally', async () => {
    const app = await buildAppFile('static');
    expect(app).toContain("trigger.addEventListener('pointerenter', _prefetchSearch");
    expect(app).not.toMatch(/if \(trigger\) _prefetchSearch\(\);/);
  });

  it('indexes documents in slices that yield to the main thread', async () => {
    const app = await buildAppFile('static');
    expect(app).not.toContain('for (var doc of _searchIndex) _searchFlex.add(doc);');
    expect(app).toMatch(/_searchFlex\.add\(_searchIndex\[_i\]\);\s*if \(performance\.now\(\) - _sliceStart > 8\) \{ await _yield\(\);/);
  });
});

describe('code blocks do not force a layout per block', () => {
  it('batches overflow checks into one animation frame', async () => {
    const js = await buildComponentsFile('static');
    expect(js).toContain('requestAnimationFrame(_cbFlushScrollables)');
  });
});

describe('announcement banner', () => {
  it('sets --announcement-h right after the banner is parsed', async () => {
    const config = { name: 'T', sidebar: [{ group: 'G', pages: ['intro'] }], announcement: { message: 'Hello', type: 'info' } };
    const html = await renderShell({ config, mode: 'dev', port: 3000 });
    const banner = html.indexOf('id="announcement-banner"');
    const measure = html.indexOf("setProperty('--announcement-h'", banner);
    const nav = html.indexOf('<nav class="nav"');
    expect(banner).toBeGreaterThan(-1);
    expect(measure).toBeGreaterThan(banner);
    expect(measure).toBeLessThan(nav);
  });
});

describe('web fonts', () => {
  const site = { config: { name: 'T', sidebar: [{ group: 'G', pages: ['a'] }] }, id: 'a', meta: { title: 'A' }, html: '<p>x</p>' };

  it('static pages preload the self-hosted body font and load nothing from Google', async () => {
    const { renderPage, setAssetNames } = await import('./template.js');
    setAssetNames({ 'font:inter-latin-wght-normal.woff2': 'docslit-assets/inter-latin-wght-normal.abc.woff2' });
    try {
      const html = await renderPage(site);
      expect(html).toContain('<link rel="preload" href="docslit-assets/inter-latin-wght-normal.abc.woff2" as="font" type="font/woff2" crossorigin>');
      expect(html).not.toContain('fonts.googleapis.com');
    } finally { setAssetNames(null); }
  });

  it('falls back to the non-blocking Google Fonts stylesheet when the fonts were not written', async () => {
    const { renderPage } = await import('./template.js');
    const html = await renderPage(site);
    expect(html).toMatch(/<link href="https:\/\/fonts\.googleapis\.com\/css2\?[^"]*" rel="stylesheet" media="print" onload="this\.media='all'">/);
    expect(html).toMatch(/<noscript><link href="https:\/\/fonts\.googleapis\.com\/css2\?[^"]*" rel="stylesheet"><\/noscript>/);
  });

  it('every theme font is self-hosted', async () => {
    const { THEMES } = await import('./theme-defs.js');
    const { themeFontFiles, criticalFontFile } = await import('./fonts.js');
    const { resolveSiteThemeSync } = await import('./themes.js');
    for (const name of Object.keys(THEMES)) {
      const resolved = resolveSiteThemeSync({ theme: name });
      expect(themeFontFiles(resolved), name).not.toBeNull();
      expect(criticalFontFile(resolved), name).toMatch(/-latin-wght-normal\.woff2$/);
    }
  });
});

describe('tables are wrapped at build time', () => {
  it('wraps Markdown tables in .table-wrap', async () => {
    const html = await renderMarkdown('| a | b |\n|---|---|\n| 1 | 2 |\n');
    expect(html).toMatch(/^<div class="table-wrap"><table>/);
  });

  it('does not double-wrap or touch AsciiDoc tables', async () => {
    const pre = await renderMarkdown('<div class="table-wrap"><table><tr><td>x</td></tr></table></div>\n');
    expect(pre.match(/table-wrap/g)).toHaveLength(1);
    const adoc = await renderMarkdown('<wc-asciidoc-table>\n|===\n| a | b\n| 1 | 2\n|===\n</wc-asciidoc-table>\n');
    expect(adoc).not.toContain('class="table-wrap"');
  });
});

describe('deferred rendering of block components', () => {
  it('wraps block components in _lazy and leaves inline ones alone', async () => {
    const js = await buildComponentsFile('static');
    for (const tag of ['wc-code-block', 'wc-callout', 'wc-tabs', 'wc-accordion', 'wc-steps', 'wc-card']) {
      expect(js).toMatch(new RegExp(`customElements\\.define\\('${tag}',_lazy\\(`));
    }
    for (const tag of ['wc-icon', 'wc-badge', 'wc-var', 'wc-tooltip']) {
      expect(js).not.toMatch(new RegExp(`customElements\\.define\\('${tag}',_lazy\\(`));
    }
    expect(js).toContain('function _lazy(Base)');
    expect(js).toContain("window.addEventListener('beforeprint',_dlWakeAll)");
  });

  it('keeps pre-upgrade styling while a component is deferred', async () => {
    const { buildStylesFile } = await import('./template.js');
    const css = await buildStylesFile();
    expect(css).not.toMatch(/wc-[a-z-]+:not\(:defined\)(?!,\[data-dl-defer\])/);
    expect(css).toContain('wc-code-block:is(:not(:defined):not([data-dl-ssr]),[data-dl-defer])');
    expect(css).toContain('wc-callout:is(:not(:defined):not([data-dl-ssr]),[data-dl-defer])');
  });

  it('renders components above a scroll target before measuring it', async () => {
    const app = await buildAppFile('static');
    expect(app).toMatch(/function _tocScroll[\s\S]*?_renderBefore\(el\)\.then\(/);
    expect(app).toMatch(/function _scrollToHash[\s\S]*?_renderBefore\(el\)\.then\(/);
  });
});

describe('split component modules for static builds', () => {
  it('maps every built-in tag to a family, except wc-icon which lives in the core', async () => {
    const { buildComponents, buildComponentChunks } = await import('./components/index.js');
    const all = [...buildComponents().matchAll(/customElements\.define\('(wc-[a-z0-9-]+)'/g)].map((m) => m[1]);
    const { core, chunks, tagChunks } = buildComponentChunks();
    expect(core).toContain("customElements.define('wc-icon'");
    for (const tag of all.filter((t) => t !== 'wc-icon')) expect(tagChunks[tag], tag).toBeTruthy();
    for (const [tag, family] of Object.entries(tagChunks)) expect(chunks[family]).toContain(`customElements.define('${tag}'`);
  });

  it('family modules import the shared helpers from the core', async () => {
    const { buildComponentChunks } = await import('./components/index.js');
    const { core, chunks } = buildComponentChunks();
    for (const src of Object.values(chunks)) {
      expect(src).toMatch(/^import \{ LitElement, html, css, nothing \} from 'lit';/);
      expect(src).toContain("from 'docslit-core';");
      expect(src).not.toContain('function _lazy(Base)');
    }
    expect(core).toMatch(/export \{ [^}]*\b_lazy\b[^}]*\};/);
    expect(core).toContain("import(new URL('./' + _DL_FILES[c], import.meta.url).href)");
    expect(core).toContain('"code":"docslit-c-code.js"');
  });

  it('builds parseable, minified modules', async () => {
    const { buildComponentFiles } = await import('./template.js');
    const files = await buildComponentFiles({ minify: true });
    expect(Object.keys(files)).toEqual(expect.arrayContaining(['docslit.js', 'docslit-core.js', 'docslit-c-code.js']));
    expect(files['docslit-core.js'].length).toBeLessThan(files['docslit.js'].length / 5);
  });

  it('static pages load the core and preload only the families they use', async () => {
    const { renderPage } = await import('./template.js');
    const html = await renderPage({ config: { name: 'T', sidebar: [{ group: 'G', pages: ['a'] }] }, id: 'a', meta: { title: 'A' }, html: '<wc-callout type="tip">x</wc-callout>\n<wc-code-block language="js">y</wc-code-block>' });
    expect(html).toContain('<script type="module" src="docslit-core.js"></script>');
    expect(html).not.toContain('src="docslit.js"');
    expect(html).toContain('<link rel="modulepreload" href="docslit-c-callouts.js">');
    expect(html).toContain('<link rel="modulepreload" href="docslit-c-code.js">');
    expect(html).not.toContain('docslit-c-data.js');
    expect(html.indexOf('rel="modulepreload"')).toBeGreaterThan(html.indexOf('<script type="importmap">'));
  });
});

describe('first content image loads eagerly', () => {
  it('promotes only the first image and respects author attributes', async () => {
    const html = await renderMarkdown('![a](a.png)\n\n![b](b.png#dark=c.png)\n\n<img src="d.png" loading="lazy">');
    const tags = html.match(/<wc-image[^>]*>/g);
    expect(tags[0]).toContain('loading="eager"');
    expect(tags[0]).toContain('fetchpriority="high"');
    expect(tags[0]).toContain('decoding="auto"');
    expect(tags[1]).toContain('loading="lazy"');
    expect(tags[1]).not.toContain('fetchpriority');
    expect(tags[2]).toContain('loading="lazy"');
    const kept = await renderMarkdown('<img src="x.png" loading="lazy">');
    expect(kept).toContain('loading="lazy"');
    expect(kept).not.toContain('fetchpriority');
    expect(kept).not.toContain('decoding');
    const two = await renderMarkdown('<img src="x.png" loading="lazy">\n\n![b](b.png)');
    const t = two.match(/<wc-image[^>]*>/g);
    expect(t[1]).toContain('loading="lazy"');
    expect(t[1]).not.toContain('fetchpriority');
  });

  it('wc-image forwards loading hints to its inner img', async () => {
    const js = await buildComponentsFile();
    expect(js).toContain("loading=${this.loading||'lazy'}");
    expect(js).toContain('fetchpriority=${this.fetchpriority||nothing}');
  });
});

describe('report an issue link', () => {
  it('derives the issue form from editUrl', async () => {
    const { resolveIssueUrl } = await import('./config.js');
    const gh = 'https://github.com/acme/docs/blob/main/docs';
    expect(resolveIssueUrl({ issueUrl: true, editUrl: gh })).toBe('https://github.com/acme/docs/issues/new');
    expect(resolveIssueUrl({ issueUrl: true, editUrl: `https://www.draftview.app/edit?url=${gh}` })).toBe('https://github.com/acme/docs/issues/new');
    expect(resolveIssueUrl({ issueUrl: true, editUrl: 'https://gitlab.com/grp/sub/proj/-/blob/main/docs' })).toBe('https://gitlab.com/grp/sub/proj/-/issues/new');
    expect(resolveIssueUrl({ issueUrl: true, editUrl: 'https://example.com/edit' })).toBeNull();
    expect(resolveIssueUrl({ issueUrl: true })).toBeNull();
    expect(resolveIssueUrl({ editUrl: gh })).toBeNull();
    expect(resolveIssueUrl({ issueUrl: 'https://x.test/new?a=1' })).toBe('https://x.test/new?a=1');
  });

  it('injects the issue URL and renders the link client side', async () => {
    const base = { name: 'T', sidebar: [{ group: 'G', pages: ['intro'] }] };
    const on = await renderShell({ config: { ...base, issueUrl: 'https://github.com/a/b/issues/new' }, mode: 'dev', port: 3000 });
    expect(on).toContain('window.__DOCSLIT_ISSUE_URL__ = "https://github.com/a/b/issues/new"');
    expect(on).toContain('Report an issue</a>');
    expect(on).toContain("'issue[title]='");
    const off = await renderShell({ config: base, mode: 'dev', port: 3000 });
    expect(off).not.toContain('window.__DOCSLIT_ISSUE_URL__ =');
  });
});

describe('logo and favicon by convention', () => {
  it('detects brand assets in order and pairs logo-dark', async () => {
    const { detectBrandAssets } = await import('./site-config.js');
    const fsp = await import('node:fs/promises');
    const os = await import('node:os');
    const path = await import('node:path');
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'dl-brand-'));
    try {
      expect(await detectBrandAssets(dir)).toEqual({});
      await fsp.mkdir(path.join(dir, 'public'), { recursive: true });
      await fsp.mkdir(path.join(dir, 'docs/assets'), { recursive: true });
      await fsp.writeFile(path.join(dir, 'public/favicon.png'), 'x');
      await fsp.writeFile(path.join(dir, 'public/logo.png'), 'x');
      expect(await detectBrandAssets(dir)).toEqual({ favicon: 'public/favicon.png', logo: 'public/logo.png' });
      await fsp.writeFile(path.join(dir, 'docs/assets/favicon.ico'), 'x');
      await fsp.writeFile(path.join(dir, 'docs/assets/logo.svg'), 'x');
      await fsp.writeFile(path.join(dir, 'docs/assets/logo-dark.png'), 'x');
      expect(await detectBrandAssets(dir)).toEqual({ favicon: 'docs/assets/favicon.ico', logo: { light: 'docs/assets/logo.svg', dark: 'docs/assets/logo-dark.png' } });
      await fsp.writeFile(path.join(dir, 'favicon.png'), 'x');
      await fsp.writeFile(path.join(dir, 'favicon.svg'), 'x');
      expect((await detectBrandAssets(dir)).favicon).toBe('favicon.svg');
    } finally {
      await fsp.rm(dir, { recursive: true, force: true });
    }
  });

  it('loadConfig applies detection but explicit config wins', async () => {
    const { loadConfig } = await import('./config.js');
    const fsp = await import('node:fs/promises');
    const os = await import('node:os');
    const path = await import('node:path');
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'dl-brand-'));
    try {
      await fsp.mkdir(path.join(dir, 'docs'));
      await fsp.writeFile(path.join(dir, 'docs/a.md'), '# A');
      await fsp.writeFile(path.join(dir, 'favicon.svg'), 'x');
      await fsp.writeFile(path.join(dir, 'logo.svg'), 'x');
      await fsp.writeFile(path.join(dir, 'docslit.json'), JSON.stringify({ name: 'T', sidebar: [{ group: 'G', pages: ['a'] }], favicon: 'mine.ico' }));
      const cfg = await loadConfig(dir);
      expect(cfg.favicon).toBe('mine.ico');
      expect(cfg.logo).toBe('logo.svg');
    } finally {
      await fsp.rm(dir, { recursive: true, force: true });
    }
  });

  it('renders a monogram favicon and uses it for the nav logo', async () => {
    const { monogramSvg, monogramAccent, faviconLinks, resolveLogo } = await import('./site-config.js');
    const svg = monogramSvg('<ünit & co', '#336699');
    expect(svg).toContain('fill="#336699"');
    expect(svg).toContain('>&lt;</text>');
    expect(monogramSvg('élan', '#abc')).toContain('>É</text>');
    expect(monogramSvg('日本語', 'url(x)')).toContain('fill="#111827"');
    expect(monogramSvg('日本語', '#111827')).toContain('>日</text>');
    expect(monogramAccent({ colors: { accent: '#ff0000' } })).toBe('#ff0000');
    expect(monogramAccent(null)).toBe('#111827');
    const links = faviconLinks({ name: 'T' }, '/x/');
    expect(links).toBe('<link rel="icon" type="image/svg+xml" href="/x/favicon.svg">');
    expect(faviconLinks({ name: 'T', favicon: 'a/b.ico' })).toBe('<link rel="icon" href="a/b.ico">');
    expect(resolveLogo({ name: 'T' }).light).toBe('/favicon.svg');
    expect(resolveLogo({ name: 'T', favicon: 'docs/assets/favicon.png' }).light).toBe('/docs/assets/favicon.png');
    expect(resolveLogo({ name: 'T', logo: 'l.svg', favicon: 'f.png' }).light).toBe('/l.svg');
  });
});

describe('SEO extras', () => {
  const base = { name: 'Acme', url: 'https://docs.acme.test', sidebar: [{ group: 'G', pages: ['intro'] }] };

  it('applies seo.titleTemplate to the document title and the client', async () => {
    const { renderPage } = await import('./template.js');
    const cfg = { ...base, seo: { titleTemplate: '%s | %site% <Docs>' } };
    const html = await renderPage({ config: cfg, id: 'intro', meta: { title: 'Intro' }, html: '<h1>Intro</h1>' });
    expect(html).toContain('<title>Intro | Acme &lt;Docs&gt;</title>');
    expect(html).toContain('<meta property="og:title" content="Intro">');
    expect(html).toContain('window.__DOCSLIT_TITLE_TEMPLATE__ = "%s | %site% <Docs>"');
    const app = await buildAppFile('static');
    expect(app).toContain('function _docTitle(t)');
    expect(app).not.toContain("meta.title + ' — '");
    const plain = await renderPage({ config: base, id: 'intro', meta: { title: 'Intro' }, html: '<h1>Intro</h1>' });
    expect(plain).toContain('<title>Intro — Acme</title>');
    expect(plain).not.toContain('__DOCSLIT_TITLE_TEMPLATE__');
    const head = await renderPage({ config: cfg, id: 'intro', meta: { title: 'Intro', headline: 'Custom' }, html: '<h1>Intro</h1>' });
    expect(head).toContain('<title>Custom</title>');
  });

  it('emits a valid Organization publisher in the JSON-LD', async () => {
    const { renderPage } = await import('./template.js');
    const cfg = { ...base, logo: 'assets/logo.svg', footer: { socials: { github: 'https://github.com/acme', x: 'x.com/acme' } }, seo: { organization: { name: 'Acme Inc' } } };
    const html = await renderPage({ config: cfg, id: 'intro', meta: { title: 'Intro' }, html: '<h1>Intro</h1>' });
    const ld = JSON.parse(html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1]);
    expect(ld['@type']).toBe('TechArticle');
    expect(ld.publisher).toEqual({
      '@type': 'Organization', name: 'Acme Inc', url: 'https://docs.acme.test',
      logo: 'https://docs.acme.test/assets/logo.svg', sameAs: ['https://github.com/acme', 'https://x.com/acme'],
    });
    const noUrl = await renderPage({ config: { name: 'Acme', logo: 'l.svg', sidebar: base.sidebar }, id: 'intro', meta: { title: 'Intro' }, html: '<h1>Intro</h1>' });
    const ld2 = JSON.parse(noUrl.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1]);
    expect(ld2.publisher).toEqual({ '@type': 'Organization', name: 'Acme' });
  });

  it('lists hreflang alternates only for translated pages', async () => {
    const { discoverTranslations, getI18nConfig, buildHreflangTags } = await import('./i18n.js');
    const { renderPage } = await import('./template.js');
    const fsp = await import('node:fs/promises');
    const os = await import('node:os');
    const path = await import('node:path');
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'dl-i18n-'));
    try {
      await fsp.mkdir(path.join(dir, 'docs.fr/sub'), { recursive: true });
      await fsp.writeFile(path.join(dir, 'docs.fr/intro.md'), '# Intro');
      await fsp.writeFile(path.join(dir, 'docs.fr/sub/deep.md'), '# Deep');
      const cfg = { ...base, i18n: { defaultLocale: 'en', locales: ['en', 'fr', 'de'] }, sidebar: [{ group: 'G', pages: ['intro', 'other', 'sub/deep'] }] };
      const i18n = getI18nConfig(cfg);
      const translations = await discoverTranslations(dir, i18n);
      expect([...translations.get('intro')]).toEqual(['fr']);
      expect(translations.has('other')).toBe(false);
      expect(translations.has('sub/deep')).toBe(true);
      const tags = (id) => buildHreflangTags({ i18n, config: cfg, pageId: id, translatedLocales: translations.get(id) || new Set() });
      expect(tags('intro')).toBe([
        '<link rel="alternate" hreflang="en" href="https://docs.acme.test/intro">',
        '<link rel="alternate" hreflang="fr" href="https://docs.acme.test/fr/intro">',
        '<link rel="alternate" hreflang="x-default" href="https://docs.acme.test/intro">',
      ].join('\n  '));
      expect(tags('other')).toBe('');
      const defaultPage = await renderPage({ config: cfg, id: 'other', meta: { title: 'O' }, html: '<h1>O</h1>', translations });
      expect(defaultPage).not.toContain('hreflang');
      const translated = await renderPage({ config: cfg, id: 'intro', meta: { title: 'I' }, html: '<h1>I</h1>', translations });
      expect(translated).toContain('hreflang="fr"');
      expect(translated).not.toContain('hreflang="de"');
      const fallback = await renderPage({ config: cfg, id: 'intro', locale: 'de', untranslated: true, meta: { title: 'I' }, html: '<h1>I</h1>', translations });
      expect(fallback).not.toContain('hreflang');
    } finally {
      await fsp.rm(dir, { recursive: true, force: true });
    }
  });
});
