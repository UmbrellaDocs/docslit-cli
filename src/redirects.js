/**
 * Site and frontmatter redirect generation for static hosts.
 */
import path from 'path';
import fs from 'node:fs/promises';
import { pathExists, ensureDir, writeFileIfChanged } from './fs-helpers.js';

function normalizeFrom(p) {
  let s = String(p || '').trim();
  if (!s.startsWith('/')) s = '/' + s;
  return s.replace(/\/+$/, '') || '/';
}

function normalizeTo(p, basePath = '') {
  if (/^https?:\/\//i.test(p)) return p;
  let s = String(p || '').trim();
  if (!s.startsWith('/')) s = '/' + s;
  const base = basePath && basePath !== '/' ? basePath.replace(/\/+$/, '') : '';
  if (base && !s.startsWith(base + '/') && s !== base) return base + s;
  return s;
}

const CAPTURE_NAME = /^[A-Za-z_][A-Za-z0-9_-]*$/;

/**
 * Parse and validate one redirect rule. Pure: no I/O.
 * Source segments: `:name` (one non-empty segment), `:name*` or `*` (the rest of the path,
 * final segment only). A destination may reference captures as `:name`, `:name*`, `*` or `:splat`.
 * Returns { ok: true, exact, params, rest } or { ok: false, error }.
 * `rest` is the rest capture's name (`splat` for a bare `*`) or null.
 */
export function parseRedirectPattern(source, destination) {
  if (typeof source !== 'string' || !source.trim()) return { ok: false, error: 'source must be a non-empty string' };
  if (typeof destination !== 'string' || !destination.trim()) return { ok: false, error: 'destination must be a non-empty string' };
  const segments = source.trim().replace(/^\/+|\/+$/g, '').split('/');
  const params = [];
  let rest = null;
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    if (!/[:*]/.test(seg)) continue;
    const last = i === segments.length - 1;
    if (seg === '*') {
      if (!last) return { ok: false, error: 'a rest capture (*) must be the final segment' };
      rest = 'splat';
      continue;
    }
    const m = /^:([^*]*)(\*?)$/.exec(seg);
    if (!m) return { ok: false, error: `invalid pattern segment "${seg}"` };
    if (!CAPTURE_NAME.test(m[1])) return { ok: false, error: `invalid capture name "${m[1]}" (use letters, digits, _ and -, starting with a letter or _)` };
    if (params.includes(m[1]) || m[1] === rest) return { ok: false, error: `duplicate capture name "${m[1]}"` };
    if (m[2]) {
      if (!last) return { ok: false, error: `a rest capture (:${m[1]}*) must be the final segment` };
      rest = m[1];
    } else params.push(m[1]);
  }
  const exact = !params.length && rest === null;
  if (!exact) {
    for (const m of destination.matchAll(/:([A-Za-z_][A-Za-z0-9_-]*)(\*?)|\*/g)) {
      if (m[0] === '*' || m[1] === 'splat') {
        if (rest === null) return { ok: false, error: `destination uses "${m[0]}" but the source has no rest capture` };
      } else if (m[1] !== rest && !params.includes(m[1])) {
        return { ok: false, error: `destination references ":${m[1]}", which the source does not capture` };
      }
    }
  }
  return { ok: true, exact, params, rest };
}

/** Normalize the `redirects` config (object or array form) to [{ source, destination, permanent }]. */
export function normalizeRedirectRules(redirects) {
  if (Array.isArray(redirects)) {
    return redirects.map((r) => ({
      source: r?.source, destination: r?.destination, permanent: r?.permanent !== false,
    }));
  }
  if (redirects && typeof redirects === 'object') {
    return Object.entries(redirects).map(([source, destination]) => ({ source, destination, permanent: true }));
  }
  return [];
}

/** Validate every rule of a `redirects` config value: [{ source, destination, error }] for the invalid ones. */
export function findInvalidRedirects(redirects) {
  const bad = [];
  for (const r of normalizeRedirectRules(redirects)) {
    const res = parseRedirectPattern(r.source, r.destination);
    if (!res.ok) bad.push({ source: r.source, destination: r.destination, error: res.error });
  }
  return bad;
}

export function collectRedirects(config, pagesData = {}, basePath = '', onWarning = null) {
  const map = new Map();
  for (const r of normalizeRedirectRules(config.redirects)) {
    const parsed = parseRedirectPattern(r.source, r.destination);
    if (!parsed.ok) {
      if (onWarning) onWarning({ file: 'docslit.json', message: `Invalid redirect "${r.source}" -> "${r.destination}": ${parsed.error}. Skipped.` });
      continue;
    }
    map.set(normalizeFrom(r.source), { to: normalizeTo(r.destination, basePath), permanent: r.permanent, pattern: parsed.exact ? null : parsed });
  }
  for (const [id, page] of Object.entries(pagesData)) {
    const target = page?.meta?.redirect;
    if (typeof target === 'string' && target) {
      map.set(normalizeFrom('/' + id), { to: normalizeTo(target, basePath), permanent: true, pattern: null });
    }
  }
  return [...map.entries()].map(([from, v]) => ({ from, ...v }));
}

/** Netlify/Cloudflare syntax: rest capture -> `*` in the source, `:splat` in the destination. */
function toNetlify(from, to, pattern) {
  const restName = pattern.rest;
  const source = from.replace(/\/(:[^/*]+\*|\*)$/, '/*');
  const dest = to.replace(/:([A-Za-z_][A-Za-z0-9_-]*)(\*?)|\*/g, (m, name) => (m === '*' || name === 'splat' || name === restName ? ':splat' : m));
  return { source, dest };
}

/** Vercel syntax: rest capture -> `:name*` in both source and destination. */
function toVercel(from, to, pattern) {
  const restName = pattern.rest;
  const source = from.replace(/\/\*$/, `/:${restName}*`);
  const dest = to.replace(/:([A-Za-z_][A-Za-z0-9_-]*)(\*?)|\*/g, (m, name) => (m === '*' || name === 'splat' || name === restName ? `:${restName}*` : m));
  return { source, dest };
}

function escAttr(s) {
  return String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
}

/**
 * A static redirect page: meta refresh + script redirect + canonical to the target.
 * `canonical` defaults to `to` (pass an absolute URL when the site URL is known).
 * `fileHref`, when set, is used instead of `to` when the page is opened from file://
 * (an absolute path like "/guide/intro" would resolve to the filesystem root there).
 */
export function redirectStubHtml(to, { canonical = to, fileHref = null } = {}) {
  const esc = escAttr(to);
  const script = fileHref
    ? `location.replace(location.protocol === 'file:' ? ${JSON.stringify(fileHref)} : ${JSON.stringify(to)});`
    : `location.replace(${JSON.stringify(to)});`;
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="refresh" content="0;url=${esc}">
  <link rel="canonical" href="${escAttr(canonical)}">
  <title>Redirecting…</title>
  <script>${script}</script>
</head>
<body>
  <p>Redirecting to <a href="${esc}">${esc}</a>…</p>
</body>
</html>
`;
}

export async function writeRedirectArtifacts({ redirects, outDir, basePath = '', incremental = false }) {
  if (!redirects.length) return { stubs: 0, patternCount: 0 };

  const netlifyExact = [];
  const netlifyPattern = [];
  const vercelExact = [];
  const vercelPattern = [];
  let stubs = 0;

  for (const { from, to, permanent = true, pattern = null } of redirects) {
    const fromBase = basePath ? (basePath + from).replace(/\/+/g, '/') : from;
    const status = permanent ? 301 : 302;
    if (pattern) {
      const n = toNetlify(fromBase, to, pattern);
      netlifyPattern.push(`${n.source}  ${n.dest}  ${status}`);
      const v = toVercel(fromBase, to, pattern);
      vercelPattern.push({ source: v.source, destination: v.dest, permanent });
      continue;
    }
    const fromPath = from === '/' ? '/index' : from;
    const rel = fromPath.replace(/^\//, '') + '.html';
    const dest = path.join(outDir, rel);
    await ensureDir(path.dirname(dest));
    await writeFileIfChanged(dest, redirectStubHtml(to), incremental);
    stubs++;
    netlifyExact.push(`${fromBase}  ${to}  ${status}`);
    vercelExact.push({ source: fromBase, destination: to, permanent });
  }
  // First match wins: exact rules before pattern rules.
  const netlify = [...netlifyExact, ...netlifyPattern];
  const vercelRedirects = [...vercelExact, ...vercelPattern];
  const patternCount = netlifyPattern.length;

  const redirectsPath = path.join(outDir, '_redirects');
  let existing = '';
  if (await pathExists(redirectsPath)) {
    existing = await fs.readFile(redirectsPath, 'utf8');
  }
  existing = existing.replace(/^# BEGIN DocsLit redirects\r?\n[\s\S]*?^# END DocsLit redirects(?:\r?\n|$)/gm, '');
  if (existing && !existing.endsWith('\n')) existing += '\n';
  const generated = `# BEGIN DocsLit redirects\n${netlify.join('\n')}\n# END DocsLit redirects\n`;
  await writeFileIfChanged(redirectsPath, existing + generated, incremental);

  const vercelPath = path.join(outDir, 'vercel.json');
  let vercel = {};
  if (await pathExists(vercelPath)) {
    try { vercel = JSON.parse(await fs.readFile(vercelPath, 'utf8')); } catch { vercel = {}; }
  }
  vercel.redirects = [...(vercel.redirects || []), ...vercelRedirects];
  await fs.writeFile(vercelPath, JSON.stringify(vercel, null, 2) + '\n');

  return { stubs, patternCount, ownsRedirects: !existing };
}
