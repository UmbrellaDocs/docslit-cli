import { describe, it, expect } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { translateCssHooks, CSS_HOOKS } from './css-hooks.js';
import { renderShell, renderPage } from './template.js';
import { listComponentTags, getComponent } from './component-manifest.js';
import { PART_HOOKS } from './css-hooks.js';
import fsSync from 'node:fs';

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

describe('component class hooks', () => {
  const host = (t) => `:where(${t})${CLS}`;
  it('translates .card:hover to the host with the suffix', () => {
    expect(translateCssHooks('.card:hover { color:red }')).toBe(`${host('wc-card')}:hover { color:red }`);
  });
  it('.callout covers every callout host', () => {
    expect(translateCssHooks('.callout { x:1 }')).toBe(`${host('wc-callout, wc-alert')} { x:1 }`);
    for (const tag of ['wc-callout', 'wc-alert']) expect(CSS_HOOKS.classes.callout).toContain(tag);
  });
  it('maps every component hook to its host tag', () => {
    const expected = { 'code-block': 'wc-code-block', 'code-group': 'wc-code-group', frame: 'wc-frame', tabs: 'wc-tabs', steps: 'wc-steps', step: 'wc-step', accordion: 'wc-accordion', 'accordion-group': 'wc-accordion-group', expandable: 'wc-expandable', tooltip: 'wc-tooltip', update: 'wc-update', tile: 'wc-tile', badge: 'wc-badge', field: 'wc-field' };
    for (const [k, v] of Object.entries(expected)) expect(CSS_HOOKS.classes[k]).toBe(v);
  });
  it('leaves unmapped and DocsLit-owned names untouched', () => {
    const css = '.nav-badge { a:b } .card-title { a:b } .toc-item { a:b } .cards { a:b }';
    expect(translateCssHooks(css)).toBe(css);
  });
});

describe('component parts', () => {
  const read = (f) => fsSync.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'components', f), 'utf8');
  it('are present in the shadow templates', () => {
    const src = { callouts: read('callouts.js'), code: read('code.js'), content: read('content.js'), nav: read('navigation.js'), layout: read('layout.js') };
    for (const p of ['root', 'icon', 'content']) expect(src.callouts).toContain(`part="${p}"`);
    for (const p of ['root', 'header', 'copy-button', 'tab-bar', 'tab-content']) expect(src.code).toContain(`part="${p}"`);
    for (const p of ['image', 'icon', 'title', 'content', 'cta', 'actions', 'copy-button']) expect(src.content).toContain(`part="${p}"`);
    for (const p of ['number', 'title', 'content', 'tab-bar', 'tab', 'panel']) expect(src.nav).toContain(`part="${p}"`);
    for (const p of ['summary', 'content']) expect(src.layout).toContain(`part="${p}"`);
    expect(src.content).toContain('part="body');
  });
  it('are documented in the manifest', () => {
    for (const tag of ['wc-card', 'wc-code-block', 'wc-code-group', 'wc-callout', 'wc-tabs', 'wc-accordion', 'wc-step', 'wc-prompt']) {
      expect(getComponent(tag).parts?.length, tag).toBeGreaterThan(0);
    }
    for (const [host, part] of Object.values(PART_HOOKS)) {
      expect(getComponent(host).parts.map((x) => x.name), `${host} ${part}`).toContain(part);
    }
  });
  it('translates a lone attribute selector and keeps :hover', () => {
    expect(translateCssHooks('[data-component-part="card-title"] { a:b }')).toBe('wc-card::part(title) { a:b }');
    expect(translateCssHooks("[data-component-part='prompt-action-copy-button']:hover { a:b }")).toBe('wc-prompt::part(copy-button):hover { a:b }');
    expect(translateCssHooks('.page [data-component-part=prompt] { a:b }')).toBe('.page wc-prompt::part(body) { a:b }');
  });
  it('merges the matching component hook into one host', () => {
    expect(translateCssHooks('.card [data-component-part="card-title"] { a:b }')).toBe('wc-card::part(title) { a:b }');
    expect(translateCssHooks('.page > .card  [data-component-part="card-cta"]:hover, .x { a:b }')).toBe('.page > wc-card::part(cta):hover, .x { a:b }');
  });
  it('warns and leaves selectors alone when the attribute is not the final compound', () => {
    const w = [];
    const css = '[data-component-part="card-title"] span { a:b }\nbutton[data-component-part="card-title"] { a:b }\n[data-component-part="card-title"]::after { a:b }';
    expect(translateCssHooks(css, undefined, w)).toBe(css);
    expect(w).toHaveLength(3);
    expect(w[0]).toContain('card-title');
  });
  it('ignores unknown part names without a warning', () => {
    const w = [];
    const css = '[data-component-part="nope"] { a:b }';
    expect(translateCssHooks(css, undefined, w)).toBe(css);
    expect(w).toEqual([]);
  });
});

describe('html[data-current-path]', () => {
  it('is set on a rendered static page', async () => {
    const config = { name: 'T', sidebar: [{ group: 'G', pages: ['api/users'] }] };
    const html = await renderPage({ config, id: 'api/users', meta: { title: 'Users' }, html: '<h1>Users</h1>' });
    expect(html).toMatch(/<html [^>]*data-current-path="\/api\/users"/);
  });
  it('is updated by every client-side loader', async () => {
    for (const mode of ['dev', 'static']) {
      const html = await renderShell({ config: { name: 'T', sidebar: [{ group: 'G', pages: ['a'] }] }, mode, port: 3000 });
      expect(html).toContain("setAttribute('data-current-path', '/' + id)");
    }
    const off = await renderShell({ config: { name: 'T', sidebar: [{ group: 'G', pages: ['a'] }] }, mode: 'static', offline: true, pagesData: { a: { meta: {}, html: '' } } });
    expect(off).toContain("setAttribute('data-current-path', '/' + id)");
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
      if (/^wc-/.test(sel)) {
        // Component hosts: every tag in the selector list must be a built-in component.
        const known = new Set(listComponentTags());
        for (const tag of sel.split(/\s*,\s*/)) expect(known.has(tag), tag).toBe(true);
        continue;
      }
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
