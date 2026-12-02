// Pure helpers for llms.txt: rendering, splitting a large index into sub-indexes,
// and the llms-full.txt size cap. build.js supplies the data and writes the files.

export const DEFAULT_FULL_MAX_CHARS = 4000000;
export const DEFAULT_INDEX_MAX_CHARS = 100000;

export const FULL_TRUNCATED_MARKER = '\n\n<!-- llms-full.txt truncated: size limit reached. Read individual pages through their .md URLs listed in llms.txt. -->\n';

function limit(value, fallback) {
  return Number.isInteger(value) && value >= 0 ? value : fallback;
}

/** `agents.llms` limits with defaults; 0 means unlimited. */
export function getLlmsLimits(config) {
  const llms = config?.agents?.llms || {};
  return {
    fullMaxChars: limit(llms.fullMaxChars, DEFAULT_FULL_MAX_CHARS),
    indexMaxChars: limit(llms.indexMaxChars, DEFAULT_INDEX_MAX_CHARS),
  };
}

/** Lowercase, runs of other characters become "-", de-duplicated with -2, -3 ... */
export function uniqueSlug(text, used) {
  const base = String(text).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'section';
  let slug = base;
  for (let n = 2; used.has(slug); n++) slug = `${base}-${n}`;
  used.add(slug);
  return slug;
}

/** The classic single-file layout. sections: [{ title, lines }]. */
export function renderLlms(headerLines, sections, optionalLines) {
  const out = [...headerLines];
  for (const s of sections) out.push(`## ${s.title}`, '', ...s.lines, '');
  out.push('## Optional', '', ...optionalLines, '');
  return out.join('\n');
}

/**
 * Render llms.txt for one directory. Returns { 'llms.txt': text, 'llms/<slug>.txt': text, ... }
 * with paths relative to the llms.txt directory (callers prefix per-tab directories).
 * Splits into sub-indexes only when the single file would exceed maxChars (0 = never).
 *   baseUrl   absolute URL (or path) of that directory, ending in "/"
 *   subDir    directory of the sub-indexes relative to the llms.txt directory ("llms")
 */
export function buildLlmsFiles({ siteTitle, headerLines, sections, optionalLines, maxChars, baseUrl, subDir = 'llms' }) {
  const single = renderLlms(headerLines, sections, optionalLines);
  if (!maxChars || single.length <= maxChars) return { 'llms.txt': single };

  const files = {};
  const used = new Set();
  const entries = [];
  for (const section of sections) {
    const slug = uniqueSlug(section.title, used);
    const head = [`# ${siteTitle}: ${section.title}`, ''];
    const whole = [...head, ...section.lines, ''].join('\n');
    if (whole.length <= maxChars) {
      const rel = `${subDir}/${slug}.txt`;
      files[rel] = whole;
      entries.push({ title: section.title, rel, count: section.lines.length });
      continue;
    }
    // Still too big: parts of whole page lines, each with the same header.
    const parts = [];
    let cur = [];
    let len = head.join('\n').length + 1;
    for (const line of section.lines) {
      if (cur.length && len + line.length + 1 > maxChars) { parts.push(cur); cur = []; len = head.join('\n').length + 1; }
      cur.push(line);
      len += line.length + 1;
    }
    if (cur.length) parts.push(cur);
    parts.forEach((lines, i) => {
      const partSlug = uniqueSlug(`${slug}-${i + 1}`, used);
      const rel = `${subDir}/${partSlug}.txt`;
      files[rel] = [...head, ...lines, ''].join('\n');
      entries.push({ title: parts.length > 1 ? `${section.title} (part ${i + 1})` : section.title, rel, count: lines.length });
    });
  }
  const root = [...headerLines, '## Sections', ''];
  for (const e of entries) root.push(`- [${e.title}](${baseUrl}${e.rel}): ${e.count} page${e.count === 1 ? '' : 's'}`);
  root.push('', '## Optional', '', ...optionalLines, '');
  files['llms.txt'] = root.join('\n');
  return files;
}
