/**
 * WebMCP (experimental, opt-in via agents.webmcp). Registers read-only documentation tools with the
 * browser's document.modelContext so in-browser AI agents can search and read the docs.
 *
 * WEBMCP_RUNTIME is a plain-JS string embedded in the app script. It relies on app-script globals:
 * _OFFLINE, _docsBase, _docsRoot, _loadSearchIndex, _searchDocs and loadPage.
 */
export const WEBMCP_RUNTIME = String.raw`
(function _initWebMcp() {
  if (typeof _OFFLINE !== 'undefined' && _OFFLINE) return;
  if (!window.__DOCSLIT_WEBMCP__) return;
  var mc = (typeof document !== 'undefined' && document.modelContext) ||
    (typeof navigator !== 'undefined' && navigator.modelContext) || null;
  if (!mc || typeof mc.registerTool !== 'function') return;

  var SLUG_RE = /^[A-Za-z0-9][A-Za-z0-9._\/-]*$/;
  var MAX_MD = 200000;
  var controller = new AbortController();
  var RO = { readOnlyHint: true, untrustedContentHint: true };

  function bad(message) { return { ok: false, error: 'invalid_input', message: message }; }
  function validSlug(s) {
    return typeof s === 'string' && s.length <= 300 && SLUG_RE.test(s) && s.indexOf('..') < 0;
  }
  function cap(text) {
    return text.length > MAX_MD ? { text: text.slice(0, MAX_MD), truncated: true } : { text: text, truncated: false };
  }
  function pageUrl(slug) { return location.origin + _docsBase() + slug; }
  function guard(fn) {
    return async function (input, ctx) {
      try { return await fn(input || {}, ctx || {}); }
      catch (e) {
        if (e && e.name === 'AbortError') throw e;
        return { ok: false, error: 'failed', message: String((e && e.message) || e) };
      }
    };
  }
  async function fetchText(url, ctx) {
    var res = await fetch(url, ctx && ctx.signal ? { signal: ctx.signal } : undefined);
    if (!res.ok) throw new Error('HTTP ' + res.status + ' for ' + url);
    return res.text();
  }

  var tools = [
    {
      name: 'search_docs',
      description: 'Full-text search of this documentation site. Returns up to "limit" results with title, heading, page URL, Markdown URL and a short snippet. Scoped to the current version and language.',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Search terms.' },
          limit: { type: 'integer', minimum: 1, maximum: 20, default: 8, description: 'Maximum results (1-20).' }
        },
        required: ['query'],
        additionalProperties: false
      },
      annotations: RO,
      execute: guard(async function (input) {
        var q = typeof input.query === 'string' ? input.query.trim() : '';
        if (!q) return bad('query must be a non-empty string');
        var limit = 8;
        if (input.limit !== undefined) {
          if (!Number.isInteger(input.limit) || input.limit < 1 || input.limit > 20) return bad('limit must be an integer from 1 to 20');
          limit = input.limit;
        }
        await _loadSearchIndex();
        var found = _searchDocs(q, limit) || [];
        return {
          ok: true,
          query: q,
          results: found.slice(0, limit).map(function (d) {
            var page = d.page || String(d.id || '').split('#')[0];
            var text = String(d.desc || d.body || '').replace(/\s+/g, ' ').trim();
            return {
              title: d.title || '',
              heading: d.heading || '',
              url: pageUrl(page) + (d.anchor ? '#' + d.anchor : ''),
              markdownUrl: pageUrl(page) + '.md',
              snippet: text.length > 200 ? text.slice(0, 199) + '…' : text
            };
          })
        };
      })
    },
    {
      name: 'get_current_page',
      description: 'Returns the id, title, URL, Markdown URL and h2/h3 outline of the documentation page currently open in the browser, in the current version and language.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      annotations: RO,
      execute: guard(async function () {
        var id = window.__DOCSLIT_CURRENT_PAGE__ || window.__DOCSLIT_PAGE_ID__ || '';
        var root = document.querySelector('#docs-content');
        var h1 = root && root.querySelector('h1');
        var headings = [];
        if (root) {
          Array.prototype.forEach.call(root.querySelectorAll('h2, h3'), function (h) {
            headings.push({ level: Number(String(h.tagName).charAt(1)), text: String(h.textContent || '').trim(), id: h.id || '' });
          });
        }
        return {
          ok: true,
          id: id,
          title: (h1 && String(h1.textContent || '').trim()) || document.title || '',
          url: location.origin + location.pathname,
          markdownUrl: id ? pageUrl(id) + '.md' : '',
          headings: headings
        };
      })
    },
    {
      name: 'read_page',
      description: 'Returns the Markdown source of one documentation page by slug (for example "getting-started/introduction"). Scoped to the current version and language; very long pages are truncated.',
      inputSchema: {
        type: 'object',
        properties: { slug: { type: 'string', description: 'Page slug without extension.' } },
        required: ['slug'],
        additionalProperties: false
      },
      annotations: RO,
      execute: guard(async function (input, ctx) {
        if (!validSlug(input.slug)) return bad('slug must be a page id such as "getting-started/introduction"');
        var url = _docsBase() + input.slug + '.md';
        var c = cap(await fetchText(url, ctx));
        var out = { ok: true, slug: input.slug, url: location.origin + url, markdown: c.text };
        if (c.truncated) out.truncated = true;
        return out;
      })
    },
    {
      name: 'get_site_overview',
      description: 'Returns the site llms.txt, an index of the documentation pages with titles and descriptions. Scoped to the current version and language.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      annotations: RO,
      execute: guard(async function (input, ctx) {
        var c = cap(await fetchText(_docsRoot() + 'llms.txt', ctx));
        var out = { ok: true, llms: c.text };
        if (c.truncated) out.truncated = true;
        return out;
      })
    },
    {
      name: 'open_page',
      description: 'Navigates the browser to a documentation page by slug in the current version and language. Returns the page URL. Changes what the user sees.',
      inputSchema: {
        type: 'object',
        properties: { slug: { type: 'string', description: 'Page slug without extension.' } },
        required: ['slug'],
        additionalProperties: false
      },
      annotations: { untrustedContentHint: false },
      execute: guard(async function (input) {
        if (!validSlug(input.slug)) return bad('slug must be a page id such as "getting-started/introduction"');
        if (typeof loadPage === 'function') await loadPage(input.slug);
        else location.href = _docsBase() + input.slug;
        return { ok: true, url: pageUrl(input.slug) };
      })
    }
  ];

  function onError(name, err) {
    if (err && err.name === 'AbortError') return;
    console.warn('DocsLit WebMCP:', name, err);
  }
  var legacyNames = [];
  tools.forEach(function (tool) {
    try {
      var p = mc.registerTool(tool, { signal: controller.signal });
      if (p && typeof p.then === 'function') p.then(null, function (e) { onError(tool.name, e); });
      else legacyNames.push(tool.name);
    } catch (e) {
      onError(tool.name, e);
      legacyNames.push(tool.name);
    }
  });
  controller.signal.addEventListener('abort', function () {
    if (typeof mc.unregisterTool !== 'function') return;
    legacyNames.forEach(function (n) { try { mc.unregisterTool(n); } catch (e) { /* already gone */ } });
  });
  // No pagehide abort: a real unload clears registrations, and aborting would break bfcache restores.
})();
`;
