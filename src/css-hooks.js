/**
 * Mintlify-style CSS hooks. Custom stylesheets migrated from Mintlify target ids such as
 * `#sidebar` and classes such as `.toc`. DocsLit does not emit those ids (they would collide
 * with heading anchors), so selectors are rewritten at build time to match DocsLit's markup.
 * `[data-layout-item="..."]` hooks are real attributes and need no translation.
 */

/** Hook name -> DocsLit selector. Extend here. Hooks without a DocsLit element are left alone. */
export const CSS_HOOKS = {
  ids: {
    navbar: '.nav',
    sidebar: '#docs-sidebar',
    'sidebar-content': '#sidebar-scroll',
    'content-area': '.docs-main-col',
    content: '#docs-content',
    header: '.docs-nav-top',
    'page-title': '#docs-content h1',
    footer: '.site-footer',
    pagination: '.page-nav',
    banner: '.announcement-banner',
    'table-of-contents': '#docs-toc',
    'table-of-contents-content': '.toc-scroll',
    'search-bar-entry': '.search-trigger',
    'topbar-cta-button': '.nav-cta .nav-btn',
    'page-context-menu': '.copy-page-menu',
  },
  // `.toc-item` is already a DocsLit class, so it needs no entry.
  classes: {
    toc: '.docs-toc',
    'sidebar-group-header': '.sidebar-group-title',
    'sidebar-title': '.sidebar-item-label',
  },
};

// Block at-rules whose body holds more style rules.
const GROUP_AT_RULES = new Set(['media', 'supports', 'layer', 'container', 'scope', 'document', 'starting-style']);

const isIdentChar = (c) => c !== undefined && (/[A-Za-z0-9_-]/.test(c) || c.charCodeAt(0) > 127);

function skipComment(css, i) {
  const end = css.indexOf('*/', i + 2);
  return end === -1 ? css.length : end + 2;
}

function skipString(css, i) {
  const q = css[i];
  for (let j = i + 1; j < css.length; j++) {
    if (css[j] === '\\') j++;
    else if (css[j] === q || css[j] === '\n') return j + 1;
  }
  return css.length;
}

/** Rewrite hook ids/classes inside one selector list. Skips comments, strings, [attr] and escapes. */
function translateSelector(sel, map) {
  let out = '';
  let i = 0;
  while (i < sel.length) {
    const c = sel[i];
    if (c === '/' && sel[i + 1] === '*') { const e = skipComment(sel, i); out += sel.slice(i, e); i = e; continue; }
    if (c === '"' || c === "'") { const e = skipString(sel, i); out += sel.slice(i, e); i = e; continue; }
    if (c === '\\') { out += sel.slice(i, i + 2); i += 2; continue; }
    if (c === '[') {
      let j = i + 1;
      while (j < sel.length && sel[j] !== ']') j += (sel[j] === '"' || sel[j] === "'") ? skipString(sel, j) - j : 1;
      out += sel.slice(i, j + 1); i = j + 1; continue;
    }
    if (c === '#' || c === '.') {
      let j = i + 1;
      while (j < sel.length && (isIdentChar(sel[j]) || sel[j] === '\\')) j += sel[j] === '\\' ? 2 : 1;
      const name = sel.slice(i + 1, j);
      const table = c === '#' ? map.ids : map.classes;
      if (name && Object.hasOwn(table, name)) {
        out += `:where(${table[name]}):not(${c}css\\:hook)`;
        i = j; continue;
      }
      out += sel.slice(i, j); i = j; continue;
    }
    out += c; i++;
  }
  return out;
}

/** Index of the first character of `s` that is neither whitespace nor part of a comment. */
function firstSignificant(s) {
  let i = 0;
  while (i < s.length) {
    if (/\s/.test(s[i])) i++;
    else if (s[i] === '/' && s[i + 1] === '*') i = skipComment(s, i);
    else break;
  }
  return i;
}

/**
 * Translate Mintlify id/class hooks in style-rule selectors. Only selector preludes change:
 * declarations, at-rule preludes, comments and strings are copied verbatim.
 */
export function translateCssHooks(css, map = CSS_HOOKS) {
  if (typeof css !== 'string' || !css) return css;
  const edits = [];
  const stack = []; // 'group' | 'rule' | 'opaque'
  let preludeStart = 0;
  let i = 0;
  while (i < css.length) {
    const c = css[i];
    if (c === '/' && css[i + 1] === '*') { i = skipComment(css, i); continue; }
    if (c === '"' || c === "'") { i = skipString(css, i); continue; }
    if (c === '\\') { i += 2; continue; }
    if ((c === 'u' || c === 'U') && /^url\(/i.test(css.slice(i, i + 4)) && !isIdentChar(css[i - 1])) {
      let j = i + 4;
      while (j < css.length && /\s/.test(css[j])) j++;
      if (css[j] === '"' || css[j] === "'") { i = skipString(css, j); continue; }
      const end = css.indexOf(')', j);
      i = end === -1 ? css.length : end + 1; continue;
    }
    if (c === ';') { preludeStart = i + 1; i++; continue; }
    if (c === '}') { stack.pop(); preludeStart = i + 1; i++; continue; }
    if (c === '{') {
      const raw = css.slice(preludeStart, i);
      const lead = firstSignificant(raw);
      const parent = stack[stack.length - 1];
      if (raw[lead] === '@') {
        const name = (/^@([\w-]+)/.exec(raw.slice(lead)) || [])[1]?.toLowerCase();
        stack.push(parent === 'opaque' || !GROUP_AT_RULES.has(name) ? 'opaque' : 'group');
      } else if (parent === 'opaque') {
        stack.push('opaque');
      } else {
        const next = translateSelector(raw, map);
        if (next !== raw) edits.push([preludeStart, i, next]);
        stack.push('rule');
      }
      preludeStart = i + 1; i++; continue;
    }
    i++;
  }
  if (!edits.length) return css;
  let out = '';
  let pos = 0;
  for (const [a, b, text] of edits) { out += css.slice(pos, a) + text; pos = b; }
  return out + css.slice(pos);
}
