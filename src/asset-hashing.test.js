// Content-hashed page assets (docslit-assets/) and their cache headers.
import { describe, it, expect, afterEach } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from './fsx.js';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { hashedAssetName, buildComponentFiles, setAssetNames, renderPage } from './template.js';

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
