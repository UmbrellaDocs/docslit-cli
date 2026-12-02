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
    // Component hooks target the host element (shadow internals need ::part()).
    // No DocsLit light-DOM class uses these names, so none are skipped.
    card: 'wc-card',
    callout: 'wc-callout, wc-alert',
    'code-block': 'wc-code-block',
    'code-group': 'wc-code-group',
    frame: 'wc-frame',
    tabs: 'wc-tabs',
    steps: 'wc-steps',
    step: 'wc-step',
    accordion: 'wc-accordion',
    'accordion-group': 'wc-accordion-group',
    expandable: 'wc-expandable',
    tooltip: 'wc-tooltip',
    update: 'wc-update',
    tile: 'wc-tile',
    badge: 'wc-badge',
    field: 'wc-field',
  },
};

/**
 * Mintlify `[data-component-part="..."]` values -> [host tag, ::part() name].
 * Parts live in shadow trees, so these only work when the attribute selector is the final compound.
 */
export const PART_HOOKS = {
  'card-icon': ['wc-card', 'icon'],
  'card-title': ['wc-card', 'title'],
  'card-content': ['wc-card', 'content'],
  'card-image': ['wc-card', 'image'],
  'card-cta': ['wc-card', 'cta'],
  'code-block-root': ['wc-code-block', 'root'],
  'code-group-tab-bar': ['wc-code-group', 'tab-bar'],
  'code-group-tab-content': ['wc-code-group', 'tab-content'],
  prompt: ['wc-prompt', 'body'],
  'prompt-description': ['wc-prompt', 'description'],
  'prompt-actions-wrapper': ['wc-prompt', 'actions'],
  'prompt-action-copy-button': ['wc-prompt', 'copy-button'],
};

// Pseudo-classes that may follow ::part().
const PART_SUFFIX = /^(?::(?:hover|focus|focus-visible|focus-within|active))*\s*$/;
const PART_ATTR = /\[\s*data-component-part\s*=\s*(?:"([\w-]+)"|'([\w-]+)'|([\w-]+))\s*\]/g;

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

/** Split a selector list on top-level commas (not inside (), [], strings or escapes). */
function splitSelectorList(sel) {
  const parts = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < sel.length; i++) {
    const c = sel[i];
    if (c === '\\') i++;
    else if (c === '"' || c === "'") i = skipString(sel, i) - 1;
    else if (c === '(' || c === '[') depth++;
    else if (c === ')' || c === ']') depth--;
    else if (c === ',' && depth === 0) { parts.push(sel.slice(start, i)); start = i + 1; }
  }
  parts.push(sel.slice(start));
  return parts;
}

/** Rewrite `[data-component-part]` in the final compound of each selector; warn on other positions. */
function translateParts(sel, map, warnings) {
  if (!sel.includes('data-component-part')) return sel;
  return splitSelectorList(sel).map((one) => {
    const matches = [...one.matchAll(PART_ATTR)].filter((m) => Object.hasOwn(PART_HOOKS, m[1] || m[2] || m[3]));
    if (!matches.length) return one;
    const last = matches[matches.length - 1];
    const warn = (m) => warnings?.push(`[data-component-part="${m[1] || m[2] || m[3]}"] only works as the last compound of a selector (optionally followed by :hover, :focus or :active); left unchanged in "${one.trim()}"`);
    for (const m of matches) if (m !== last) warn(m);
    const before = one.slice(0, last.index);
    const after = one.slice(last.index + last[0].length);
    const atCompoundStart = before === '' || /[\s>+~]$/.test(before);
    if (!atCompoundStart || !PART_SUFFIX.test(after)) { warn(last); return one; }
    const [host, part] = PART_HOOKS[last[1] || last[2] || last[3]];
    let head = before;
    const prev = /(^|[\s>+~])\.([\w-]+)\s+$/.exec(before);
    if (prev && map.classes[prev[2]] === host) head = before.slice(0, prev.index + prev[1].length);
    return `${head}${host}::part(${part})${after}`;
  }).join(',');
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
 * Pass an array as `warnings` to collect unsupported `[data-component-part]` positions.
 */
export function translateCssHooks(css, map = CSS_HOOKS, warnings = null) {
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
        const next = translateSelector(translateParts(raw, map, warnings), map);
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
