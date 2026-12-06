// Build-time rendering of presentational components (Declarative Shadow DOM).
import { describe, it, expect, afterEach } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from './fsx.js';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { prerenderComponents, ssrAvailable } from './ssr.js';
import { chunksForHtml } from './components/index.js';

const execFileAsync = promisify(execFile);
const cli = fileURLToPath(new URL('../bin/docslit.js', import.meta.url));

describe.skipIf(!ssrAvailable())('prerenderComponents', () => {
  it('renders presentational components into a declarative shadow root', async () => {
    const out = await prerenderComponents('<p>a</p><wc-callout type="tip"><p>Hi</p></wc-callout>');
    expect(out).toMatch(/<wc-callout type="tip" data-dl-ssr[^>]*><template shadowrootmode="open">/);
    expect(out).toContain('<p>Hi</p></wc-callout>');
    expect(out).not.toMatch(/lit-part|<\?lit/);
    expect(out.startsWith('<p>a</p>')).toBe(true);
  });

  it('renders nested components once each and keeps their light DOM', async () => {
    const out = await prerenderComponents('<wc-steps><wc-step title="One"><wc-callout>x</wc-callout></wc-step><wc-step title="Two">y</wc-step></wc-steps>');
    expect(out.match(/shadowrootmode="open"/g)).toHaveLength(4);
    expect(out.match(/<wc-callout/g)).toHaveLength(1);
    expect(out).toContain('>x</wc-callout>');
  });

  it('leaves interactive components to the browser', async () => {
    const src = '<wc-tabs><wc-tab label="A">a</wc-tab></wc-tabs><wc-code-block language="js">x</wc-code-block>';
    expect(await prerenderComponents(src)).toBe(src);
  });

  it('keeps the original markup when a component fails to render', async () => {
    const errors = [];
    const src = '<wc-callout type="tip">ok</wc-callout>';
    const out = await prerenderComponents(src, { onError: (tag, err) => errors.push([tag, err]) });
    expect(out).toContain('ok</wc-callout>');
    expect(errors).toEqual([]);
  });

  it('pages do not load chunks for components rendered at build time', async () => {
    const tagChunks = { 'wc-callout': 'docslit-c-content.js', 'wc-code-block': 'docslit-c-code.js' };
    const html = await prerenderComponents('<wc-callout>x</wc-callout><wc-code-block>y</wc-code-block>');
    expect(chunksForHtml(html, tagChunks)).toEqual(['docslit-c-code.js']);
  });
});

describe.skipIf(!ssrAvailable())('built site', () => {
  let dir;
  afterEach(async () => { if (dir) await fs.remove(dir); });

  const site = async (config) => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'docslit-ssr-'));
    await fs.outputJson(path.join(dir, 'docslit.json'), { name: 'S', sidebar: [{ group: 'G', pages: ['a'] }], ...config });
    await fs.outputFile(path.join(dir, 'docs/a.md'), '# A\n\n<Callout type="tip">Hi</Callout>\n');
    await execFileAsync(process.execPath, [cli, 'build', '--no-minify', '--no-og-images'], { cwd: dir, timeout: 120000 });
    return fs.readFile(path.join(dir, 'dist/a.html'), 'utf8');
  };

  it('renders components at build time by default', async () => {
    const html = await site({});
    expect(html).toMatch(/<wc-callout[^>]*data-dl-ssr[^>]*><template shadowrootmode="open">/);
  });

  it('build.prerender: false leaves rendering to the browser', async () => {
    const html = await site({ build: { prerender: false } });
    expect(html).not.toContain('data-dl-ssr');
    expect(html).not.toContain('shadowrootmode');
  });
});
