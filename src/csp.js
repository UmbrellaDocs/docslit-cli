/**
 * Content-Security-Policy for static pages (opt-in with `build.csp`).
 *
 * Each page gets a <meta http-equiv="Content-Security-Policy"> whose script-src allows the
 * site's own files, the SHA-256 hash of every inline script on that page (theme init, page
 * data, import map, analytics snippets) and the origins of external scripts the page links.
 * DocsLit pages carry no inline event handlers, so no 'unsafe-inline' is needed.
 *
 * A meta policy is used rather than a header because the inline scripts differ from page to
 * page; it works on any static host. Only script-src, object-src and base-uri are restricted:
 * styles, images, fonts and fetches are left to the host.
 *
 *   "build": { "csp": true }
 *   "build": { "csp": { "scriptSrc": ["https://us-assets.i.posthog.com"] } }
 */
import { createHash } from 'node:crypto';

// Mermaid diagrams load the pinned Mermaid build on demand (components/data.js).
const MERMAID_SOURCE = 'https://cdn.jsdelivr.net/npm/mermaid@10.9.8/';

// Script types the browser runs (and so checks against script-src); others are data blocks.
const RUNNABLE = new Set(['', 'text/javascript', 'application/javascript', 'module', 'importmap']);

const sha256 = (text) => `'sha256-${createHash('sha256').update(text, 'utf8').digest('base64')}'`;

/** Normalize the `build.csp` config value: null when off, else { scriptSrc: [...] }. */
export function cspOptions(value) {
  if (!value) return null;
  const extra = Array.isArray(value?.scriptSrc) ? value.scriptSrc.filter((s) => typeof s === 'string' && s.trim()) : [];
  return { scriptSrc: extra.map((s) => s.trim()) };
}

/** The script-src sources a page needs: hashes of its inline scripts and handlers, external origins. */
export function scriptSources(html) {
  const hashes = new Set();
  const origins = new Set();
  for (const m of String(html).matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
    const attrs = m[1];
    const src = /\ssrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(attrs);
    if (src) {
      const url = src[1] ?? src[2] ?? src[3];
      if (/^https?:\/\//i.test(url)) { try { origins.add(new URL(url).origin); } catch { /* not a URL */ } }
      continue;
    }
    const type = (/\stype\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(attrs)?.slice(1).find((v) => v !== undefined) || '').trim().toLowerCase();
    if (RUNNABLE.has(type)) hashes.add(sha256(m[2]));
  }
  // Inline event handlers (only the non-blocking Google Fonts link uses one).
  const handlers = new Set();
  const unescape = (v) => v.replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  for (const tag of String(html).matchAll(/<[a-z][a-z0-9-]*\s[^>]*>/gi)) {
    for (const m of tag[0].matchAll(/\son[a-z]+\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)) handlers.add(sha256(unescape(m[1] ?? m[2])));
  }
  return { hashes: [...hashes], origins: [...origins], handlers: [...handlers] };
}

/** The policy text for a page. */
export function buildPolicy(html, options) {
  const { hashes, origins, handlers } = scriptSources(html);
  const scriptSrc = ["'self'", ...hashes];
  if (handlers.length) scriptSrc.push("'unsafe-hashes'", ...handlers);
  scriptSrc.push(...origins, MERMAID_SOURCE, ...(options?.scriptSrc || []));
  return [`script-src ${[...new Set(scriptSrc)].join(' ')}`, "object-src 'none'", "base-uri 'self'"].join('; ');
}

/** Insert the policy right after <meta charset>, before any script, so it covers all of them. */
export function addContentSecurityPolicy(html, options) {
  const policy = buildPolicy(html, options).replace(/&/g, '&amp;').replace(/"/g, '&quot;');
  const tag = `<meta http-equiv="Content-Security-Policy" content="${policy}">`;
  const s = String(html);
  const charset = /<meta charset="[^"]*"\s*\/?>/i.exec(s);
  if (charset) return s.slice(0, charset.index + charset[0].length) + `\n  ${tag}` + s.slice(charset.index + charset[0].length);
  return s.replace(/<head>/i, `<head>\n  ${tag}`);
}
