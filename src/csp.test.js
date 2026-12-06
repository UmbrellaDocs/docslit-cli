// Content-Security-Policy for static pages (build.csp).
import { describe, it, expect, afterEach } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import fs from './fsx.js';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { scriptSources, buildPolicy, addContentSecurityPolicy, cspOptions } from './csp.js';

const execFileAsync = promisify(execFile);
const cli = fileURLToPath(new URL('../bin/docslit.js', import.meta.url));
const hash = (s) => `'sha256-${createHash('sha256').update(s).digest('base64')}'`;

describe('csp', () => {
  it('hashes runnable inline scripts and collects external script origins', () => {
    const html = '<head><script>a()</script><script type="importmap">{"imports":{}}</script>'
      + '<script type="application/ld+json">{}</script><script src="/x.js"></script>'
      + '<script defer src="https://plausible.io/js/script.js"></script></head>';
    const { hashes, origins, handlers } = scriptSources(html);
    expect(hashes).toEqual([hash('a()'), hash('{"imports":{}}')]);
    expect(origins).toEqual(['https://plausible.io']);
    expect(handlers).toEqual([]);
  });

  it("allows inline handlers only by hash, with 'unsafe-hashes'", () => {
    const policy = buildPolicy(`<link rel="stylesheet" media="print" onload="this.media='all'">`, null);
    expect(policy).toContain(`'unsafe-hashes' ${hash("this.media='all'")}`);
    expect(policy).not.toContain("'unsafe-inline'");
    expect(buildPolicy('<p>x</p>', null)).not.toContain('unsafe-hashes');
  });

  it('adds configured sources and locks down objects and <base>', () => {
    const policy = buildPolicy('', cspOptions({ scriptSrc: ['https://us-assets.i.posthog.com'] }));
    expect(policy).toMatch(/^script-src 'self' .*https:\/\/us-assets\.i\.posthog\.com; object-src 'none'; base-uri 'self'$/);
    expect(cspOptions(false)).toBe(null);
    expect(cspOptions(true)).toEqual({ scriptSrc: [] });
  });

  it('puts the policy right after <meta charset>, before any script', () => {
    const out = addContentSecurityPolicy('<html><head>\n  <meta charset="UTF-8" />\n  <script>a()</script></head></html>', {});
    expect(out).toMatch(/<meta charset="UTF-8" \/>\n {2}<meta http-equiv="Content-Security-Policy" content="script-src 'self' 'sha256-[^"]+">\n {2}<script>/);
  });
});

describe('built site', () => {
  let dir;
  afterEach(async () => { if (dir) await fs.remove(dir); });

  const build = async (config) => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'docslit-csp-'));
    await fs.outputJson(path.join(dir, 'docslit.json'), { name: 'C', sidebar: [{ group: 'G', pages: ['a', 'b'] }], ...config });
    await fs.outputFile(path.join(dir, 'docs/a.md'), '# A\n\nText.\n');
    await fs.outputFile(path.join(dir, 'docs/b.md'), '# B\n\nText.\n');
    await execFileAsync(process.execPath, [cli, 'build', '--no-minify', '--no-og-images'], { cwd: dir, timeout: 120000 });
    return fs.readFile(path.join(dir, 'dist/a.html'), 'utf8');
  };

  it('pages have no inline event handlers and no policy by default', async () => {
    const html = await build({});
    expect(html).not.toMatch(/<[a-z][^>]*\son(click|input|keydown|change|mouseenter)=/i);
    expect(html).not.toContain('Content-Security-Policy');
  });

  it('build.csp covers every inline script on the page', async () => {
    const html = await build({ build: { csp: true } });
    const policy = /<meta http-equiv="Content-Security-Policy" content="([^"]+)">/.exec(html)[1].replace(/&#39;|&quot;/g, "'");
    const inline = [...html.matchAll(/<script(?![^>]*\ssrc=)(?![^>]*ld\+json)[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
    expect(inline.length).toBeGreaterThan(2);
    for (const s of inline) expect(policy).toContain(hash(s));
    expect(policy).not.toContain('unsafe-inline');
  });
});
