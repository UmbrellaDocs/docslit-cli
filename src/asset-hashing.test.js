// Content-hashed page assets (docslit-assets/) and their cache headers.
import { describe, it, expect, afterEach } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from './fsx.js';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { hashedAssetName, buildComponentFiles, setAssetNames, renderPage, buildAppFile, buildAppHookSource, APP_HOOKS } from './template.js';

const execFileAsync = promisify(execFile);
const cli = fileURLToPath(new URL('../bin/docslit.js', import.meta.url));

describe('hashed asset names', () => {
  afterEach(() => setAssetNames(null));

  it('name a file by its content', () => {
    expect(hashedAssetName('docslit-core.js', 'a')).toMatch(/^docslit-assets\/docslit-core\.[0-9a-f]{10}\.js$/);
    expect(hashedAssetName('docslit-core.js', 'a')).toBe(hashedAssetName('docslit-core.js', 'a'));
    expect(hashedAssetName('docslit-core.js', 'a')).not.toBe(hashedAssetName('docslit-core.js', 'b'));
    expect(hashedAssetName('docslit-vendor/lit.js', 'x')).toMatch(/^docslit-assets\/lit\.[0-9a-f]{10}\.js$/);
  });

  it('the core loads the hashed family modules', async () => {
    const { files, names } = await buildComponentFiles({ hashed: true });
    const core = files[names['docslit-core.js']];
    const code = names['docslit-c-code.js'];
    expect(code).toMatch(/^docslit-assets\/docslit-c-code\.[0-9a-f]{10}\.js$/);
    expect(core).toContain(JSON.stringify(code.replace('docslit-assets/', '')));
    expect(files[code]).toContain("from 'docslit-core'");
  });

  it('pages reference the registered names', async () => {
    setAssetNames({ 'docslit.css': 'docslit-assets/docslit.abc.css', 'docslit-core.js': 'docslit-assets/docslit-core.abc.js', 'docslit-c-code.js': 'docslit-assets/docslit-c-code.abc.js' });
    const html = await renderPage({ config: { name: 'T', sidebar: [{ group: 'G', pages: ['a'] }] }, id: 'a', meta: { title: 'A' }, html: '<wc-code-block language="js">y</wc-code-block>' });
    expect(html).toContain('href="docslit-assets/docslit.abc.css"');
    expect(html).toContain('<script type="module" src="docslit-assets/docslit-core.abc.js"></script>');
    expect(html).toContain('<link rel="modulepreload" href="docslit-assets/docslit-c-code.abc.js">');
    expect(html).toContain('"docslit-core":"./docslit-assets/docslit-core.abc.js"');
  });
});

describe('on-demand app hooks', () => {
  const hooks = { search: 'docslit-h-search.a.js', filter: 'docslit-h-filter.b.js', webmcp: 'docslit-h-webmcp.c.js' };

  it('the hooked app loads search, the sidebar filter and WebMCP on first use', async () => {
    const app = await buildAppFile('static', { hooks });
    expect(app).toContain(`var _DL_HOOKS = ${JSON.stringify(hooks)};`);
    expect(app).not.toContain('function _searchDocs(');
    expect(app).not.toContain('function _getVisibleItems(');
    expect(app).not.toContain('_initWebMcp');
    // Stand-ins keep the inline handlers working until the hook has loaded.
    for (const fn of ['openSearch', 'closeSearch', 'handleSearchInput', 'selectSearchItem', '_filterSidebar', '_filterKey', '_clearSidebarFilter']) {
      expect(app).toMatch(new RegExp(`function ${fn}\\(\\) \\{[^\\n]*_dlHookCall\\('(search|filter)', '${fn}'`));
    }
    // The shortcut and the trigger prefetch stay in the app script.
    expect(app).toContain("e.key === 'k'");
    expect(app).toContain("trigger.addEventListener('pointerenter', _prefetchSearch");
    expect(() => new Function(app)).not.toThrow();
  });

  it('each hook defines the functions its stand-ins hand over to', () => {
    expect(buildAppHookSource('search')).toMatch(/function openSearch\(\)[\s\S]*function selectSearchItem\(/);
    expect(buildAppHookSource('filter')).toMatch(/function _filterSidebar\(query\)[\s\S]*function _clearSidebarFilter\(/);
    expect(buildAppHookSource('webmcp')).toContain('_initWebMcp');
    for (const h of APP_HOOKS) expect(() => new Function(buildAppHookSource(h))).not.toThrow();
  });

  it('the app without hooks keeps every part inline', async () => {
    const app = await buildAppFile('static');
    expect(app).not.toContain('_DL_HOOKS');
    expect(app).toContain('function _searchDocs(');
    expect(app).toContain('function _getVisibleItems(');
    expect(app).toContain('_initWebMcp');
  });
});

describe('built site', () => {
  let dir;
  afterEach(async () => { if (dir) await fs.remove(dir); });

  it('references only assets it wrote, caches them, and drops stale hashed files', async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'docslit-hash-'));
    await fs.outputJson(path.join(dir, 'docslit.json'), { name: 'H', sidebar: [{ group: 'G', pages: ['a'] }] });
    await fs.outputFile(path.join(dir, 'docs/a.md'), '# A\n\n<Callout type="tip">Hi</Callout>\n\n```js\nx\n```\n');
    const build = () => execFileAsync(process.execPath, [cli, 'build', '--incremental', '--no-minify', '--no-og-images'], { cwd: dir, timeout: 120000 });
    await build();
    const dist = path.join(dir, 'dist');
    const html = await fs.readFile(path.join(dist, 'a.html'), 'utf8');
    const refs = [...html.matchAll(/(?:href|src)="(docslit-assets\/[^"]+)"|"(\.\/docslit-assets\/[^"]+)"/g)].map((m) => (m[1] || m[2]).replace(/^\.\//, ''));
    expect(refs.length).toBeGreaterThan(5);
    for (const ref of refs) expect(await fs.pathExists(path.join(dist, ref)), ref).toBe(true);
    // The hashed app names its hooks, which sit next to it.
    const appRef = refs.find((r) => /docslit-app\.[0-9a-f]{10}\.js$/.test(r));
    const hooked = await fs.readFile(path.join(dist, appRef), 'utf8');
    const hookFiles = [...hooked.matchAll(/docslit-h-[a-z]+\.[0-9a-f]{10}\.js/g)].map((m) => m[0]);
    expect(new Set(hookFiles).size).toBe(3);
    for (const f of hookFiles) expect(await fs.pathExists(path.join(dist, 'docslit-assets', f)), f).toBe(true);
    expect(await fs.readFile(path.join(dist, 'docslit-app.js'), 'utf8')).not.toContain('docslit-h-');
    expect(await fs.readFile(path.join(dist, '_headers'), 'utf8')).toContain('# BEGIN DocsLit asset caching\n/docslit-assets/*\n  Cache-Control: public, max-age=31536000, immutable\n# END DocsLit asset caching\n');
    const vj = await fs.readJson(path.join(dist, 'vercel.json'));
    expect(vj.headers).toContainEqual({ source: '/docslit-assets/(.*)', headers: [{ key: 'Cache-Control', value: 'public, max-age=31536000, immutable' }] });

    // A changed stylesheet gets a new name; the old hashed file is removed.
    const before = (await fs.readdir(path.join(dist, 'docslit-assets'))).filter((f) => f.endsWith('.css'));
    await fs.outputFile(path.join(dir, 'docslit.json'), JSON.stringify({ name: 'H', theme: 'ledger', sidebar: [{ group: 'G', pages: ['a'] }] }));
    await build();
    const after = (await fs.readdir(path.join(dist, 'docslit-assets'))).filter((f) => f.endsWith('.css'));
    expect(after).toHaveLength(1);
    expect(after).not.toEqual(before);
    expect((await fs.readFile(path.join(dist, '_headers'), 'utf8')).match(/BEGIN DocsLit asset caching/g)).toHaveLength(1);
  }, 180000);
});
