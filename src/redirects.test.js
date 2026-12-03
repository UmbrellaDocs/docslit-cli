import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from './fsx.js';
import os from 'os';
import path from 'path';
import { parseRedirectPattern, collectRedirects, writeRedirectArtifacts } from './redirects.js';

describe('parseRedirectPattern', () => {
  it('accepts exact rules and patterns', () => {
    expect(parseRedirectPattern('/old', '/new')).toMatchObject({ ok: true, exact: true });
    expect(parseRedirectPattern('/a/:id', '/b/:id')).toMatchObject({ ok: true, exact: false, params: ['id'], rest: null });
    expect(parseRedirectPattern('/a/:slug*', '/b/:slug*')).toMatchObject({ ok: true, rest: 'slug' });
    expect(parseRedirectPattern('/a/*', '/b/*')).toMatchObject({ ok: true, rest: 'splat' });
    expect(parseRedirectPattern('/a/*', '/b/:splat')).toMatchObject({ ok: true });
    expect(parseRedirectPattern('/a/:v/:rest*', '/b/:v/x/:rest*')).toMatchObject({ ok: true, params: ['v'], rest: 'rest' });
  });

  it('rejects a rest capture that is not final', () => {
    expect(parseRedirectPattern('/a/*/b', '/x').ok).toBe(false);
    expect(parseRedirectPattern('/a/:r*/b', '/x').ok).toBe(false);
  });

  it('rejects unknown captures in the destination', () => {
    expect(parseRedirectPattern('/a/:id', '/b/:other')).toMatchObject({ ok: false });
    expect(parseRedirectPattern('/a/:id', '/b/*').ok).toBe(false);
    expect(parseRedirectPattern('/a/:id', '/b/:splat').ok).toBe(false);
  });

  it('rejects bad names, partial segments and duplicates', () => {
    expect(parseRedirectPattern('/a/:1x', '/b').ok).toBe(false);
    expect(parseRedirectPattern('/a/:', '/b').ok).toBe(false);
    expect(parseRedirectPattern('/a/foo*', '/b').ok).toBe(false);
    expect(parseRedirectPattern('/a/:x/:x', '/b/:x').ok).toBe(false);
    expect(parseRedirectPattern('', '/b').ok).toBe(false);
  });
});

describe('collectRedirects', () => {
  it('accepts both forms, defaults to permanent and warns for invalid rules', () => {
    const warnings = [];
    const list = collectRedirects({ redirects: [
      { source: '/a', destination: '/b', permanent: false },
      { source: '/c/:s*', destination: '/d/:s*' },
      { source: '/bad/*/x', destination: '/y' },
    ] }, {}, '', (w) => warnings.push(w));
    expect(list.map((r) => [r.from, r.permanent, !!r.pattern])).toEqual([['/a', false, false], ['/c/:s*', true, true]]);
    expect(warnings).toHaveLength(1);
    expect(collectRedirects({ redirects: { '/x': '/y' } })).toEqual([{ from: '/x', to: '/y', permanent: true, pattern: null }]);
  });
});

describe('writeRedirectArtifacts', () => {
  let out;
  beforeEach(async () => { out = await fs.mkdtemp(path.join(os.tmpdir(), 'docslit-redir-')); });
  afterEach(() => fs.remove(out));

  it('writes exact rules before patterns, translates syntax, honors 302 and basePath, and skips stubs for patterns', async () => {
    const config = { redirects: [
      { source: '/old/:slug*', destination: '/new/:slug*' },
      { source: '/tmp', destination: '/dest', permanent: false },
      { source: '/v/:id/info', destination: '/items/:id' },
      { source: '/all/*', destination: '/home/:splat' },
    ] };
    const redirects = collectRedirects(config, {}, '/docs');
    const res = await writeRedirectArtifacts({ redirects, outDir: out, basePath: '/docs' });
    expect(res).toMatchObject({ stubs: 1, patternCount: 3 });
    expect(await fs.readFile(path.join(out, '_redirects'), 'utf8')).toBe([
      '# BEGIN DocsLit redirects',
      '/docs/tmp  /docs/dest  302',
      '/docs/old/*  /docs/new/:splat  301',
      '/docs/v/:id/info  /docs/items/:id  301',
      '/docs/all/*  /docs/home/:splat  301',
      '# END DocsLit redirects',
      '',
    ].join('\n'));
    expect((await fs.readJson(path.join(out, 'vercel.json'))).redirects).toEqual([
      { source: '/docs/tmp', destination: '/docs/dest', permanent: false },
      { source: '/docs/old/:slug*', destination: '/docs/new/:slug*', permanent: true },
      { source: '/docs/v/:id/info', destination: '/docs/items/:id', permanent: true },
      { source: '/docs/all/:splat*', destination: '/docs/home/:splat*', permanent: true },
    ]);
    expect(await fs.pathExists(path.join(out, 'tmp.html'))).toBe(true);
    expect(await fs.pathExists(path.join(out, 'old'))).toBe(false);
    expect(await fs.pathExists(path.join(out, 'all'))).toBe(false);
  });
});
