import path from 'node:path';
import fs from 'fs-extra';
import { toLabel } from './sidebar.js';

/**
 * Changelog helpers for pages built from <wc-update> entries: the stable anchor slug, the tag
 * filter logic shared with <wc-update-filter>, entry extraction from rendered HTML, and a
 * per-page RSS 2.0 feed (`<id>.rss.xml`).
 */

/** Same algorithm as `_slug` in components/shared.js (the client derives anchors the same way). */
export function updateSlug(s) {
  return String(s || '').toLowerCase().replace(/[^a-z0-9À-￿]+/g, '-').replace(/^-+|-+$/g, '');
}

/**
 * Which entries stay visible: `entriesTags` is one tag array per entry, `selected` the active
 * tags. With no selection everything shows; otherwise an entry shows when ANY selected tag
 * matches it exactly (case-sensitive), so untagged entries are hidden. Source of the
 * <wc-update-filter> component (it is inlined there via Function#toString: keep it self-contained).
 */
export function visibleEntries(entriesTags, selected) {
  return entriesTags.map((tags) => !selected.length || tags.some((t) => selected.indexOf(t) !== -1));
}

export function parseTags(value) {
  return String(value || '').split(',').map((s) => s.trim()).filter(Boolean);
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
function decodeEntities(s) {
  return s.replace(/&(?:#x([0-9a-f]+)|#(\d+)|([a-z]+));/gi, (m, hex, dec, name) => {
    if (hex || dec) {
      const cp = hex ? parseInt(hex, 16) : parseInt(dec, 10);
      try { return String.fromCodePoint(cp); } catch { return m; }
    }
    return ENTITIES[name.toLowerCase()] ?? m;
  });
}

function parseAttrs(src) {
  const attrs = {};
  for (const m of src.matchAll(/([^\s"'<>\/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g)) {
    attrs[m[1].toLowerCase()] = decodeEntities(m[2] ?? m[3] ?? m[4] ?? '');
  }
  return attrs;
}

/** Plain-text excerpt of an HTML fragment: tags dropped, whitespace collapsed, max `max` chars. */
export function excerpt(htmlFragment, max = 300) {
  const text = decodeEntities(String(htmlFragment)
    .replace(/<(script|style|template)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<\/?(?:p|div|br|li|ul|ol|h[1-6]|pre|table|thead|tbody|tr|td|th|blockquote|hr|section)\b(?:"[^"]*"|'[^']*'|[^>"'])*>/gi, ' ')
    .replace(/<(?:"[^"]*"|'[^']*'|[^>"'])*>/g, '')).replace(/\s+/g, ' ').trim();
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

/** <wc-update> entries of a rendered page, in document order: { attrs, id, tags, body }. */
export function extractUpdates(html) {
  const out = [];
  for (const m of String(html).matchAll(/<wc-update(?=[\s>])((?:"[^"]*"|'[^']*'|[^>"'])*)>([\s\S]*?)<\/wc-update>/g)) {
    const attrs = parseAttrs(m[1]);
    out.push({ attrs, id: attrs.id || '', tags: parseTags(attrs.tags), body: m[2] });
  }
  return out;
}

/** RFC 822 date for an entry label ("2026-10-28", "October 28, 2026", "Release 2026"), or null. */
export function labelToPubDate(label) {
  const text = String(label || '').trim();
  if (!/\b\d{4}\b/.test(text)) return null;
  let ms = NaN;
  const iso = /^(\d{4})-(\d{2})-(\d{2})(?![\d])/.exec(text);
  if (iso) ms = Date.UTC(+iso[1], +iso[2] - 1, +iso[3]);
  else if (/^\D*(\d{4})\D*$/.test(text) && !/jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec/i.test(text)) {
    ms = Date.UTC(+/(\d{4})/.exec(text)[1], 0, 1);
  } else ms = Date.parse(`${text} UTC`);
  return Number.isNaN(ms) ? null : new Date(ms).toUTCString();
}

export function xmlEscape(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]);
}

/** RSS 2.0 document for one changelog page. `link` is the page's canonical URL. */
export function buildUpdatesRss({ title, link, description, entries }) {
  const items = entries.map((e) => {
    const name = e.attrs.label || e.attrs.date;
    const itemTitle = e.attrs['rss-title'] || e.attrs.description || e.attrs.label || e.attrs.date || 'Update';
    const url = e.id ? `${link}#${e.id}` : link;
    const pub = labelToPubDate(name);
    const desc = e.attrs['rss-description'] || excerpt(e.body);
    return [
      '    <item>',
      `      <title>${xmlEscape(itemTitle)}</title>`,
      `      <link>${xmlEscape(url)}</link>`,
      `      <guid isPermaLink="true">${xmlEscape(url)}</guid>`,
      ...(pub ? [`      <pubDate>${pub}</pubDate>`] : []),
      ...e.tags.map((t) => `      <category>${xmlEscape(t)}</category>`),
      `      <description>${xmlEscape(desc)}</description>`,
      '    </item>',
    ].join('\n');
  });
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>${xmlEscape(title)}</title>
    <link>${xmlEscape(link)}</link>
    <description>${xmlEscape(description || title)}</description>
${items.join('\n')}
  </channel>
</rss>
`;
}

/** Writes `<id>.rss.xml` for every page with <wc-update> entries. Returns the written files. */
export async function writeUpdateFeeds({ pagesData, config, outDir, urlPrefix }) {
  const baseUrl = (config.url || '').replace(/\/$/, '');
  const written = [];
  if (!baseUrl) return written;
  for (const [id, { meta, html }] of Object.entries(pagesData)) {
    if (!html) continue;
    const entries = extractUpdates(html);
    if (!entries.length) continue;
    const link = `${baseUrl}${urlPrefix}/${id}`;
    const pageTitle = meta.title || toLabel(id);
    const xml = buildUpdatesRss({
      title: `${pageTitle} – ${config.name || 'DocsLit'}`,
      link,
      description: meta.description || meta.desc || config.description || '',
      entries,
    });
    const dest = path.join(outDir, `${id}.rss.xml`);
    await fs.outputFile(dest, xml);
    written.push(dest);
  }
  return written;
}
