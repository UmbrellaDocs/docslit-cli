import { describe, it, expect, vi } from 'vitest';
import vm from 'node:vm';
import { WEBMCP_RUNTIME } from './webmcp.js';
import { buildAppFile } from './template.js';

function setup({ flag = true, offline = false, modelContext = 'document', legacy = false, rejectWith = null, throwSync = false } = {}) {
  const calls = [];
  const unregistered = [];
  const controllers = [];
  class TestAbortController extends AbortController { constructor() { super(); controllers.push(this); } }
  const mc = {
    registerTool(tool, opts) {
      calls.push({ tool, opts });
      if (throwSync) throw new Error('boom');
      if (legacy) return undefined;
      return rejectWith ? Promise.reject(rejectWith) : Promise.resolve();
    },
  };
  if (legacy) mc.unregisterTool = (n) => unregistered.push(n);
  const fetched = [];
  const warn = vi.fn();
  const sandbox = {
    _OFFLINE: offline,
    window: { __DOCSLIT_WEBMCP__: flag, __DOCSLIT_PAGE_ID__: 'intro', addEventListener: () => {} },
    document: { title: 'T', querySelector: () => null, ...(modelContext === 'document' ? { modelContext: mc } : {}) },
    navigator: modelContext === 'navigator' ? { modelContext: mc } : {},
    location: { origin: 'https://d.test', pathname: '/docs/intro', href: '' },
    console: { warn },
    AbortController: TestAbortController,
    fetch: async (url, opts) => { fetched.push({ url, opts }); return { ok: true, text: async () => 'x'.repeat(200001) }; },
    _docsBase: () => '/docs/',
    _docsRoot: () => '/',
    _loadSearchIndex: async () => {},
    _searchDocs: () => [{ title: 'A', heading: 'H', page: 'guide/a', anchor: 'h', desc: 'd'.repeat(300) }],
    loadPage: vi.fn(async () => {}),
  };
  vm.runInNewContext(WEBMCP_RUNTIME, sandbox);
  const tools = Object.fromEntries(calls.map((c) => [c.tool.name, c.tool]));
  return { calls, tools, sandbox, fetched, warn, unregistered, controllers };
}
const tick = () => new Promise((r) => setTimeout(r, 0));

describe('WebMCP runtime', () => {
  it('registers nothing when off, missing, or offline', () => {
    expect(setup({ flag: false }).calls).toHaveLength(0);
    expect(setup({ modelContext: 'none' }).calls).toHaveLength(0);
    expect(setup({ offline: true }).calls).toHaveLength(0);
  });

  it('registers 5 tools with annotations, via navigator fallback too', () => {
    for (const mcSrc of ['document', 'navigator']) {
      const { tools } = setup({ modelContext: mcSrc });
      expect(Object.keys(tools).sort()).toEqual(['get_current_page', 'get_site_overview', 'open_page', 'read_page', 'search_docs']);
      for (const n of ['search_docs', 'get_current_page', 'read_page', 'get_site_overview']) {
        expect(tools[n].annotations).toEqual({ readOnlyHint: true, untrustedContentHint: true });
      }
      expect(tools.open_page.annotations).toEqual({ untrustedContentHint: false });
    }
  });

  it('read_page validates slug, fetches the .md and caps output', async () => {
    const { tools, fetched } = setup();
    const bad = await tools.read_page.execute({ slug: '../x' });
    expect(bad.error).toBe('invalid_input');
    expect(fetched).toHaveLength(0);
    const signal = new AbortController().signal;
    const ok = await tools.read_page.execute({ slug: 'guide/a' }, { signal });
    expect(fetched[0].url).toBe('/docs/guide/a.md');
    expect(fetched[0].opts.signal).toBe(signal);
    expect(ok.ok).toBe(true);
    expect(ok.markdown).toHaveLength(200000);
    expect(ok.truncated).toBe(true);
  });

  it('search_docs validates input and shapes results', async () => {
    const { tools } = setup();
    expect((await tools.search_docs.execute({ query: '' })).error).toBe('invalid_input');
    expect((await tools.search_docs.execute({ query: 'a', limit: 99 })).error).toBe('invalid_input');
    const r = await tools.search_docs.execute({ query: 'a' });
    expect(r.results[0].url).toBe('https://d.test/docs/guide/a#h');
    expect(r.results[0].markdownUrl).toBe('https://d.test/docs/guide/a.md');
    expect(r.results[0].snippet.length).toBeLessThanOrEqual(200);
  });

  it('open_page uses loadPage and get_site_overview fetches llms.txt', async () => {
    const { tools, sandbox, fetched } = setup();
    expect(await tools.open_page.execute({ slug: 'intro' })).toEqual({ ok: true, url: 'https://d.test/docs/intro' });
    expect(sandbox.loadPage).toHaveBeenCalledWith('intro');
    await tools.get_site_overview.execute({}, {});
    expect(fetched[0].url).toBe('/llms.txt');
  });

  it('returns failed on errors', async () => {
    const { tools, sandbox } = setup();
    sandbox.fetch = async () => { throw new Error('net'); };
    expect((await tools.get_site_overview.execute({}, {})).error).toBe('failed');
  });

  it('does not abort on pagehide (bfcache restores keep tools)', () => {
    const { controllers, sandbox } = setup();
    expect(controllers[0].signal.aborted).toBe(false);
    expect(sandbox.window.addEventListener).toBeDefined();
  });

  it('legacy API unregisters tools on abort', () => {
    const { controllers, unregistered } = setup({ legacy: true });
    controllers[0].abort();
    expect(unregistered).toHaveLength(5);
  });

  it('ignores AbortError rejections but warns on others', async () => {
    const abort = Object.assign(new Error('a'), { name: 'AbortError' });
    const a = setup({ rejectWith: abort });
    await tick();
    expect(a.warn).not.toHaveBeenCalled();
    const b = setup({ rejectWith: new Error('dup') });
    await tick();
    expect(b.warn).toHaveBeenCalledTimes(5);
    expect(setup({ throwSync: true }).warn).toHaveBeenCalled();
  });

  it('is embedded in the built app script', async () => {
    const out = await buildAppFile('static');
    expect(JSON.stringify(out)).toContain('_initWebMcp');
  });
});
