import { describe, it, expect } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { translateCssHooks, CSS_HOOKS } from './css-hooks.js';
import { renderShell } from './template.js';

const run = promisify(execFile);
const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '../bin/docslit.js');
const ID = ':not(#css\\:hook)';
const CLS = ':not(.css\\:hook)';

describe('translateCssHooks', () => {
  it('leaves values, comments, strings, urls and at-rule preludes alone', () => {
    const css = `/* #navbar .toc { } */
.x { color:#fff; background:url(#x); content:"#navbar {"; background-image:url("a#navbar.png"); }
@media (min-width:600px) and (max-width:#navbar) { .y { color:#000 } }
@font-face { font-family: F; src: url(f.woff2) }
@keyframes k { from { opacity:0 } to { opacity:1 } }
a[href="#sidebar"] { top: 0 }`;
    expect(translateCssHooks(css)).toBe(css);
  });

  it('translates id hooks and keeps specificity', () => {
    const out = translateCssHooks('#navbar .x { color:red }');
    expect(out).toBe(`:where(${CSS_HOOKS.ids.navbar})${ID} .x { color:red }`);
  });

  it('translates selector lists, class hooks, pseudo-classes and :is()', () => {
    const out = translateCssHooks('#sidebar, .toc-item:hover, .toc a { x:y } :is(#navbar) { x:y }');
    expect(out).toContain(`:where(#docs-sidebar)${ID},`);
    expect(out).toContain('.toc-item:hover');
    expect(out).toContain(`:where(.docs-toc)${CLS} a`);
    expect(out).toContain(`:is(:where(.nav)${ID})`);
  });

  it('translates rules nested in @media, @supports and @layer', () => {
    const out = translateCssHooks('@media (min-width:1px){ @supports (display:grid){ #footer{x:y} } } @layer a { #banner{x:y} }');
    expect(out).toContain('@media (min-width:1px)');
    expect(out).toContain(`:where(.site-footer)${ID}`);
    expect(out).toContain(`:where(.announcement-banner)${ID}`);
  });

  it('does not match longer names or unknown hooks', () => {
    const css = '#sidebar-extra, .toc-foo, #unknown { x:y }';
    expect(translateCssHooks(css)).toBe(css);
    expect(translateCssHooks('#sidebar-content{x:y}')).toContain(':where(#sidebar-scroll)');
  });

  it('does not touch rules inside @keyframes or @font-face', () => {
    const css = '@keyframes k { #navbar { x:y } }';
    expect(translateCssHooks(css)).toBe(css);
  });
});

describe('data-layout-item attributes', () => {
  it('are on the rendered page elements', async () => {
    const config = { name: 'T', sidebar: [{ group: 'G', pages: ['a'] }], announcement: { message: 'Hi', type: 'info' }, footer: { copyright: 'c' } };
    const html = await renderShell({ config, mode: 'dev', port: 3000 });
    for (const v of ['topbar', 'sidebar', 'content', 'toc', 'banner', 'search-entry']) expect(html).toContain(`data-layout-item="${v}"`);
    expect(html).toContain('data-layout-item="pagination"');
    expect(html).toContain('data-layout-item="footer"');
    expect(html).toContain('data-component-name="theme-toggle"');
  });

  it('every mapped selector exists in the rendered page', async () => {
    const config = { name: 'T', sidebar: [{ group: 'G', pages: ['a'] }], announcement: { message: 'Hi', type: 'info' }, footer: { copyright: 'c' } };
    const html = await renderShell({ config, mode: 'dev', port: 3000 });
    // Selectors whose element only exists after client-side rendering or a navbar CTA.
    const dynamic = new Set(['.toc-scroll', '#docs-content h1', '.nav-cta .nav-btn', '.copy-page-menu']);
    for (const sel of [...Object.values(CSS_HOOKS.ids), ...Object.values(CSS_HOOKS.classes)]) {
      if (dynamic.has(sel)) continue;
      const m = /^([#.])([\w-]+)$/.exec(sel);
      const needle = m[1] === '#' ? `id="${m[2]}"` : m[2];
      expect(html, sel).toContain(needle);
    }
  });
});

describe('build copies custom CSS', () => {
  async function buildWith(extra) {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'docslit-csshooks-'));
    await fs.mkdir(path.join(dir, 'docs'));
    await fs.writeFile(path.join(dir, 'docs/a.md'), '---\ntitle: A\n---\n# A\n\nHello\n');
    await fs.writeFile(path.join(dir, 'custom.css'), '#sidebar { color:#fff }\n');
    await fs.writeFile(path.join(dir, 'docslit.json'), JSON.stringify({ name: 'T', css: 'custom.css', sidebar: [{ group: 'G', pages: ['a'] }], ...extra }));
    await run(process.execPath, [BIN, 'build', '--no-og-images', '--no-search-index', '--no-llms-txt', '--no-mcp', '--no-sitemap'], { cwd: dir, timeout: 60000 });
    return fs.readFile(path.join(dir, 'dist/custom.css'), 'utf8');
  }

  it('writes translated custom.css by default', async () => {
    const out = await buildWith({});
    expect(out).toContain(`:where(#docs-sidebar)${ID}`);
    expect(out).toContain('color:#fff');
  }, 90000);

  it('leaves it unchanged with cssHooks: false', async () => {
    expect(await buildWith({ cssHooks: false })).toBe('#sidebar { color:#fff }\n');
  }, 90000);
});
