// Build-time rendering of presentational components (Declarative Shadow DOM).
//
// Static builds render the components below to HTML at build time with Lit's server renderer,
// using the components' own templates and styles, so they paint with the page and need no
// JavaScript: their family module is not loaded for them. The browser attaches the shadow root
// from <template shadowrootmode="open">; the element keeps its light-DOM children (slots, text
// for search engines and agents) and is marked data-dl-ssr. If its family module loads anyway
// (another tag in the family is on the page), the upgrade keeps the server render (see
// components/shared.js). Interactive components are left to the browser.
//
// Only the matched elements are rewritten: everything else in the page HTML stays byte for byte.
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import fs from 'node:fs';
import { buildComponents } from './components/index.js';

const VENDOR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'vendor', 'lit-ssr.js');

/** Tags rendered at build time. Each renders from its attributes and light DOM alone. */
export const SSR_TAGS = new Set([
  'wc-callout', 'wc-alert', 'wc-badge', 'wc-card', 'wc-tiles', 'wc-tile',
  'wc-columns', 'wc-frame', 'wc-panel', 'wc-aside', 'wc-steps', 'wc-step', 'wc-indent',
]);

/** Elements left to the browser even though their tag is in SSR_TAGS. */
function skipElement(tag, attrs) {
  // The dark/light choice of icon-color-dark is made in the browser.
  if (tag === 'wc-card' && attrs.has('icon-color-dark')) return true;
  return false;
}

export function ssrAvailable() {
  return fs.existsSync(VENDOR);
}

const RE_TAGS = new RegExp(`<(?:${[...SSR_TAGS].join('|')})[\\s>/]`);

let _env = null;

/** Load Lit's server renderer and define the built-in components in it (once per process). */
async function loadEnv() {
  if (_env) return _env;
  const url = pathToFileURL(VENDOR).href;
  // Import through data: modules so Node's own loader resolves the bundle, once, for both this
  // file and the components (a test runner's loader would otherwise make a second Lit).
  const lit = await import('data:text/javascript,' + encodeURIComponent(`export * from '${url}';`));
  installBrowserStubs(lit);
  const src = buildComponents()
    .replace("import { LitElement, html, css, nothing } from 'lit';", `import { LitElement, html, css, nothing } from '${url}';`)
    .replace("import { unsafeHTML } from 'lit/directives/unsafe-html.js';", `import { unsafeHTML } from '${url}';`)
    .replace(/^console\.log\(.*\);\s*$/m, '');
  await import('data:text/javascript;base64,' + Buffer.from(src).toString('base64'));
  _env = lit;
  return lit;
}

// ── Light-DOM context ───────────────────────────────────────────────────────
// Components read their children, parent and slot use (e.g. a step counts its siblings, a card
// checks for an icon slot) and set custom properties on themselves. During a render each element
// carries data-dl-ssr-id, which looks up the parse5 node it came from.
const _ctx = new Map();
let _seq = 0;

function attrMap(node) {
  return new Map((node.attrs || []).map((a) => [a.name, a.value]));
}

function fakeElement(node) {
  if (!node || !node.childNodes && !node.tagName) return null;
  const attrs = attrMap(node);
  const tag = node.tagName || 'div'; // the fragment root stands for the content container
  return {
    tagName: tag.toUpperCase(),
    localName: tag,
    nodeType: 1,
    slot: attrs.get('slot') || '',
    hasAttribute: (n) => attrs.has(n),
    getAttribute: (n) => (attrs.has(n) ? attrs.get(n) : null),
    get children() { return elementChildren(node).map(fakeElement); },
    get textContent() { return textOf(node); },
  };
}

function elementChildren(node) {
  const kids = node.tagName === 'template' && node.content ? node.content.childNodes : node.childNodes || [];
  return kids.filter((c) => c.tagName);
}

function textOf(node) {
  if (node.nodeName === '#text') return node.value;
  return (node.childNodes || []).map(textOf).join('');
}

function ctxFor(el) {
  const id = el.getAttribute && el.getAttribute('data-dl-ssr-id');
  return id ? _ctx.get(id) : null;
}

function installBrowserStubs(lit) {
  const noop = () => {};
  const g = globalThis;
  // Module-level code in the component bundle touches these; nothing here runs at render time.
  g.window ??= g;
  g.addEventListener ??= noop;
  g.removeEventListener ??= noop;
  g.matchMedia ??= () => ({ matches: false, addEventListener: noop, removeEventListener: noop });
  g.requestAnimationFrame ??= noop;
  g.localStorage ??= { getItem: () => null, setItem: noop, removeItem: noop };
  const classList = { contains: () => false, add: noop, remove: noop, toggle: noop };
  g.document ??= {
    addEventListener: noop, removeEventListener: noop, querySelector: () => null, querySelectorAll: () => [],
    getElementById: () => null, documentElement: { classList, getAttribute: () => null, hasAttribute: () => false, setAttribute: noop },
    readyState: 'complete', head: { appendChild: noop }, body: null,
    createTreeWalker: () => ({}), importNode: (n) => n,
    createElement: () => ({ style: {}, setAttribute: noop, appendChild: noop, classList }),
  };

  const proto = Object.getPrototypeOf(lit.LitElement.prototype); // ReactiveElement
  const base = Object.getPrototypeOf(proto); // the shim's HTMLElement
  g.HTMLElement ??= base.constructor;
  const define = (name, get) => Object.defineProperty(base, name, { configurable: true, get });
  define('children', function () { const c = ctxFor(this); return c ? elementChildren(c.node).map(fakeElement) : []; });
  define('childElementCount', function () { return this.children.length; });
  define('textContent', function () { const c = ctxFor(this); return c ? textOf(c.node) : ''; });
  define('parentElement', function () {
    const c = ctxFor(this);
    if (!c?.parent) return null;
    const parent = fakeElement(c.parent);
    const self = this;
    return { ...parent, get children() { return elementChildren(c.parent).map((n) => (n === c.node ? self : fakeElement(n))); } };
  });
  define('classList', function () { return classList; });
  // Reflected attributes components read as properties.
  define('id', function () { return this.getAttribute('id') || ''; });
  define('slot', function () { return this.getAttribute('slot') || ''; });
  define('className', function () { return this.getAttribute('class') || ''; });
  define('hidden', function () { return this.hasAttribute('hidden'); });
  define('style', function () {
    const c = ctxFor(this);
    const props = c ? c.style : new Map();
    return { setProperty: (k, v) => props.set(k, v), removeProperty: (k) => props.delete(k), getPropertyValue: (k) => props.get(k) || '' };
  });
  base.querySelector = function (sel) {
    const c = ctxFor(this);
    const m = /^:scope\s*>\s*\[slot="([^"]+)"\]$/.exec(sel);
    if (!c || !m) return null;
    return fakeElement(elementChildren(c.node).find((n) => attrMap(n).get('slot') === m[1]));
  };
  base.querySelectorAll = function () { return []; };
  base.closest = function () { return null; };
  base.getRootNode = function () { return g.document; };
}

// ── Rendering ───────────────────────────────────────────────────────────────

const escAttr = (v) => String(v).replace(/&/g, '&amp;').replace(/"/g, '&quot;');

function stripMarkers(s) {
  return s
    .replace(/<!--lit-part[^>]*-->|<!--\/lit-part-->|<!--lit-node \d+-->|<\?lit\$\d+\$>|<\?>/g, '')
    .replace(/ shadowroot="open"/g, '');
}

// Components that are not LitElements, rendered by hand to match their constructor.
const PLAIN = {
  // components/content.js WcTiles
  'wc-tiles': (attrs) => {
    const cols = attrs.get('cols');
    return {
      style: { 'grid-template-columns': cols ? `repeat(${cols},1fr)` : 'repeat(auto-fill,minmax(220px,1fr))' },
      shadow: '<style>:host{display:grid;gap:14px;margin:0 0 20px}@media(max-width:640px){:host{grid-template-columns:1fr !important}}::slotted(*){min-width:0}</style><slot></slot>',
    };
  },
};

function renderPlain(node, inner) {
  const attrs = attrMap(node);
  const { style, shadow } = PLAIN[node.tagName](attrs);
  const css = Object.entries(style).map(([k, v]) => `${k}:${v}`).join(';');
  const own = (node.attrs || []).filter((a) => a.name !== 'style').map((a) => (a.value === '' ? a.name : `${a.name}="${escAttr(a.value)}"`));
  const merged = [attrs.get('style'), css].filter(Boolean).map((v) => v.replace(/;\s*$/, '')).join(';');
  return `<${[node.tagName, ...own, `style="${escAttr(merged)}"`, 'data-dl-ssr'].join(' ')}><template shadowrootmode="open">${shadow}</template>${inner}</${node.tagName}>`;
}

async function renderElement(lit, node, inner, parent) {
  if (PLAIN[node.tagName]) return renderPlain(node, inner);
  const id = String(++_seq);
  const style = new Map();
  _ctx.set(id, { node, parent, style });
  try {
    const attrs = (node.attrs || []).map((a) => (a.value === '' ? a.name : `${a.name}="${escAttr(a.value)}"`));
    const open = [node.tagName, ...attrs, `data-dl-ssr-id="${id}"`].join(' ');
    // Light-DOM children go in after the render: Lit would otherwise render custom elements
    // inside them too (including interactive ones, which must stay to the browser).
    const slot = `<!--dl-ssr-children-${id}-->`;
    const tpl = lit.staticHtml`<${lit.unsafeStatic(open)}>${lit.unsafeHTML(slot)}</${lit.unsafeStatic(node.tagName)}>`;
    let out = stripMarkers(await lit.collectResult(lit.render(tpl)));
    if (!out.includes(slot)) throw new Error('children placeholder lost in render');
    out = out.replace(slot, () => inner);
    // The host carries the custom properties the component set on itself.
    const css = [...style].map(([k, v]) => `${k}:${v}`).join(';');
    out = out.replace(/^\s*(<[a-z0-9-]+)([^>]*?) data-dl-ssr-id="\d+"/, (m, tag, rest) => {
      rest = rest.replace(/^\s+/, ' ').replace(/^ $/, '');
      if (!css) return `${tag}${rest} data-dl-ssr`;
      if (/\sstyle="/.test(rest)) return `${tag}${rest.replace(/\sstyle="([^"]*)"/, (s, v) => ` style="${v.replace(/;?\s*$/, ';')}${escAttr(css)}"`)} data-dl-ssr`;
      return `${tag}${rest} style="${escAttr(css)}" data-dl-ssr`;
    });
    if (out.includes('data-dl-ssr-id')) throw new Error('host tag not found in render');
    return out.trim();
  } finally {
    _ctx.delete(id);
  }
}

/**
 * Render the SSR_TAGS elements in an HTML fragment. Elements that fail to render (or are
 * skipped) are left as they were, for the browser to render.
 */
export async function prerenderComponents(html, { onError = null } = {}) {
  if (!html || !RE_TAGS.test(html)) return html;
  const lit = await loadEnv();
  const root = lit.parseFragment(html, { sourceCodeLocationInfo: true });

  // The HTML of node's source range, with every SSR element inside it rendered.
  async function rewrite(node, parent, start, end) {
    const targets = [];
    (function find(n, p) {
      for (const c of n.tagName === 'template' && n.content ? n.content.childNodes : n.childNodes || []) {
        if (!c.tagName || !c.sourceCodeLocation) continue;
        if (SSR_TAGS.has(c.tagName) && c.sourceCodeLocation.endTag && !skipElement(c.tagName, attrMap(c))) targets.push([c, p]);
        else find(c, c);
      }
    })(node, parent);
    let out = '';
    let pos = start;
    for (const [el, p] of targets) {
      const loc = el.sourceCodeLocation;
      out += html.slice(pos, loc.startOffset);
      const inner = await rewrite(el, el, loc.startTag.endOffset, loc.endTag.startOffset);
      try {
        out += await renderElement(lit, el, inner, p);
      } catch (e) {
        if (onError) onError(el.tagName, e);
        out += html.slice(loc.startOffset, loc.startTag.endOffset) + inner + html.slice(loc.endTag.startOffset, loc.endOffset);
      }
      pos = loc.endOffset;
    }
    return out + html.slice(pos, end);
  }
  return rewrite(root, root, 0, html.length);
}
