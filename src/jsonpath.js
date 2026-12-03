/**
 * JSONPath (RFC 9535) for OpenAPI Overlays: parse an expression once, then query a document.
 *
 * Supported: `$`, `.name`, `['name']`, `[0]`, `[-1]`, `[start:end:step]`, `*`, unions
 * (`['a','b']`), descendants (`..name`, `..*`, `..[0]`) and filters (`[?@.in == 'query']`,
 * `[?(@.deprecated)]`, `&&`, `||`, `!`, comparisons, and the functions length, count, match,
 * search and value). Member-name shorthand also accepts `-` (`$.info.x-logo`), as older JSONPath
 * libraries did.
 *
 * query(doc, expr) returns nodes as { value, parent, key }; `parent` is null for the root.
 */

const NOTHING = Symbol('nothing');

// ── Lexing helpers ──────────────────────────────────────────────────────────────

class Parser {
  constructor(src) {
    this.src = src;
    this.i = 0;
  }

  fail(msg) {
    throw new SyntaxError(`Invalid JSONPath ${JSON.stringify(this.src)} at position ${this.i}: ${msg}`);
  }

  peek(n = 0) { return this.src[this.i + n]; }
  eof() { return this.i >= this.src.length; }
  skipWs() { while (/[ \t\n\r]/.test(this.peek() ?? '')) this.i++; }

  eat(token) {
    if (this.src.startsWith(token, this.i)) { this.i += token.length; return true; }
    return false;
  }

  expect(token) {
    if (!this.eat(token)) this.fail(`expected "${token}"`);
  }

  // ── Query ──
  parseQuery(rootChar) {
    this.expect(rootChar);
    const segments = [];
    for (;;) {
      const save = this.i;
      this.skipWs();
      if (this.eat('..')) {
        segments.push({ descendant: true, selectors: this.parseSegmentBody(true) });
      } else if (this.peek() === '.' || this.peek() === '[') {
        segments.push({ descendant: false, selectors: this.parseSegmentBody(false) });
      } else {
        this.i = save;
        break;
      }
    }
    return { root: rootChar, segments };
  }

  parseSegmentBody(afterDescendant) {
    if (this.peek() === '[') return this.parseBracket();
    if (!afterDescendant) this.expect('.');
    if (this.eat('*')) return [{ type: 'wildcard' }];
    return [{ type: 'name', name: this.parseShorthandName() }];
  }

  parseShorthandName() {
    const m = /^[A-Za-z_\u0080-￿][A-Za-z0-9_\-\u0080-￿]*/u.exec(this.src.slice(this.i));
    if (!m) this.fail('expected a member name');
    this.i += m[0].length;
    return m[0];
  }

  parseBracket() {
    this.expect('[');
    const selectors = [];
    do {
      this.skipWs();
      selectors.push(this.parseSelector());
      this.skipWs();
    } while (this.eat(','));
    this.expect(']');
    return selectors;
  }

  parseSelector() {
    const c = this.peek();
    if (c === "'" || c === '"') return { type: 'name', name: this.parseString() };
    if (c === '*') { this.i++; return { type: 'wildcard' }; }
    if (c === '?') { this.i++; this.skipWs(); return { type: 'filter', expr: this.parseOr() }; }
    // index or slice
    const start = this.parseIntOpt();
    this.skipWs();
    if (this.eat(':')) {
      this.skipWs();
      const end = this.parseIntOpt();
      this.skipWs();
      let step = null;
      if (this.eat(':')) { this.skipWs(); step = this.parseIntOpt(); }
      return { type: 'slice', start, end, step };
    }
    if (start == null) this.fail('expected a selector');
    return { type: 'index', index: start };
  }

  parseIntOpt() {
    const m = /^-?(0|[1-9][0-9]*)/.exec(this.src.slice(this.i));
    if (!m) return null;
    this.i += m[0].length;
    return Number(m[0]);
  }

  parseString() {
    const quote = this.src[this.i++];
    let out = '';
    for (;;) {
      if (this.eof()) this.fail('unterminated string');
      const c = this.src[this.i++];
      if (c === quote) return out;
      if (c !== '\\') { out += c; continue; }
      const e = this.src[this.i++];
      const simple = { b: '\b', f: '\f', n: '\n', r: '\r', t: '\t', '/': '/', '\\': '\\', "'": "'", '"': '"' };
      if (e in simple) out += simple[e];
      else if (e === 'u') {
        const hex = this.src.slice(this.i, this.i + 4);
        if (!/^[0-9a-fA-F]{4}$/.test(hex)) this.fail('bad \\u escape');
        out += String.fromCharCode(parseInt(hex, 16));
        this.i += 4;
      } else this.fail('bad escape');
    }
  }

  // ── Filter expressions ──
  parseOr() {
    let left = this.parseAnd();
    for (;;) {
      this.skipWs();
      if (!this.eat('||')) return left;
      this.skipWs();
      left = { op: '||', left, right: this.parseAnd() };
    }
  }

  parseAnd() {
    let left = this.parseBasic();
    for (;;) {
      this.skipWs();
      if (!this.eat('&&')) return left;
      this.skipWs();
      left = { op: '&&', left, right: this.parseBasic() };
    }
  }

  parseBasic() {
    this.skipWs();
    if (this.eat('!')) {
      this.skipWs();
      return { op: '!', operand: this.parseBasic() };
    }
    if (this.eat('(')) {
      this.skipWs();
      const inner = this.parseOr();
      this.skipWs();
      this.expect(')');
      return inner;
    }
    const left = this.parseComparable();
    this.skipWs();
    const op = ['==', '!=', '<=', '>=', '<', '>'].find((o) => this.src.startsWith(o, this.i));
    if (!op) {
      if (left.kind === 'literal') this.fail('a literal must be compared with something');
      return { op: 'test', operand: left };
    }
    this.i += op.length;
    this.skipWs();
    return { op, left, right: this.parseComparable() };
  }

  parseComparable() {
    const c = this.peek();
    if (c === '@' || c === '$') return { kind: 'query', query: this.parseQuery(c) };
    if (c === "'" || c === '"') return { kind: 'literal', value: this.parseString() };
    const rest = this.src.slice(this.i);
    const num = /^-?(0|[1-9][0-9]*)(\.[0-9]+)?([eE][-+]?[0-9]+)?/.exec(rest);
    if (num) { this.i += num[0].length; return { kind: 'literal', value: Number(num[0]) }; }
    for (const [word, value] of [['true', true], ['false', false], ['null', null]]) {
      if (rest.startsWith(word) && !/[A-Za-z0-9_]/.test(rest[word.length] ?? '')) {
        this.i += word.length;
        return { kind: 'literal', value };
      }
    }
    const fn = /^([a-z][a-z0-9_]*)\(/.exec(rest);
    if (fn) {
      if (!FUNCTIONS[fn[1]]) this.fail(`unknown function ${fn[1]}()`);
      this.i += fn[0].length;
      const args = [];
      this.skipWs();
      if (!this.eat(')')) {
        do {
          this.skipWs();
          args.push(this.peek() === '!' || this.peek() === '(' ? { kind: 'logical', expr: this.parseOr() } : this.parseComparable());
          this.skipWs();
        } while (this.eat(','));
        this.expect(')');
      }
      return { kind: 'function', name: fn[1], args };
    }
    this.fail('expected a value, query or function');
  }
}

// ── Evaluation ──────────────────────────────────────────────────────────────────

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function children(value) {
  if (Array.isArray(value)) return value.map((v, i) => ({ value: v, parent: value, key: i }));
  if (isObject(value)) return Object.keys(value).map((k) => ({ value: value[k], parent: value, key: k }));
  return [];
}

function normIndex(i, len) { return i < 0 ? len + i : i; }

function sliceIndices({ start, end, step }, len) {
  const s = step ?? 1;
  if (s === 0) return [];
  const out = [];
  if (s > 0) {
    const lo = Math.min(Math.max(start == null ? 0 : normIndex(start, len), 0), len);
    const hi = Math.min(Math.max(end == null ? len : normIndex(end, len), 0), len);
    for (let i = lo; i < hi; i += s) out.push(i);
  } else {
    const hi = Math.min(Math.max(start == null ? len - 1 : normIndex(start, len), -1), len - 1);
    const lo = Math.min(Math.max(end == null ? -1 : normIndex(end, len), -1), len - 1);
    for (let i = hi; i > lo; i += s) out.push(i);
  }
  return out;
}

function select(node, selector, root) {
  const { value } = node;
  switch (selector.type) {
    case 'name':
      return isObject(value) && Object.prototype.hasOwnProperty.call(value, selector.name)
        ? [{ value: value[selector.name], parent: value, key: selector.name }] : [];
    case 'wildcard':
      return children(value);
    case 'index': {
      if (!Array.isArray(value)) return [];
      const i = normIndex(selector.index, value.length);
      return i >= 0 && i < value.length ? [{ value: value[i], parent: value, key: i }] : [];
    }
    case 'slice':
      return Array.isArray(value)
        ? sliceIndices(selector, value.length).map((i) => ({ value: value[i], parent: value, key: i })) : [];
    case 'filter':
      return children(value).filter((child) => truthy(selector.expr, child.value, root));
    default:
      return [];
  }
}

// Dereferenced OpenAPI specs can contain cycles (a schema that refers to itself): never revisit
// an object that is already on the current path.
function descendants(node, out = [], ancestors = new Set()) {
  out.push(node);
  const v = node.value;
  if (v === null || typeof v !== 'object' || ancestors.has(v)) return out;
  ancestors.add(v);
  for (const child of children(v)) {
    if (child.value === null || typeof child.value !== 'object' || !ancestors.has(child.value)) descendants(child, out, ancestors);
  }
  ancestors.delete(v);
  return out;
}

function run(parsed, current, root) {
  let nodes = [parsed.root === '$' ? { value: root, parent: null, key: null } : { value: current, parent: null, key: null }];
  for (const seg of parsed.segments) {
    const inputs = seg.descendant ? nodes.flatMap((n) => descendants(n)) : nodes;
    nodes = inputs.flatMap((n) => seg.selectors.flatMap((s) => select(n, s, root)));
  }
  return nodes;
}

function deepEqual(a, b) {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((v, i) => deepEqual(v, b[i]));
  if (isObject(a) && isObject(b)) {
    const ka = Object.keys(a);
    return ka.length === Object.keys(b).length && ka.every((k) => Object.prototype.hasOwnProperty.call(b, k) && deepEqual(a[k], b[k]));
  }
  return false;
}

/** Value of a comparable: a JSON value, or NOTHING for an empty or multi-node query. */
function valueOf(c, current, root) {
  if (c.kind === 'literal') return c.value;
  if (c.kind === 'query') {
    const nodes = run(c.query, current, root);
    return nodes.length === 1 ? nodes[0].value : NOTHING;
  }
  if (c.kind === 'function') return callFunction(c, current, root);
  return NOTHING;
}

function compare(op, a, b) {
  if (op === '==') return a === NOTHING || b === NOTHING ? a === b : deepEqual(a, b);
  if (op === '!=') return !compare('==', a, b);
  if (op === '<=') return compare('<', a, b) || compare('==', a, b);
  if (op === '>=') return compare('<', b, a) || compare('==', a, b);
  if (op === '>') return compare('<', b, a);
  // '<'
  const bothNum = typeof a === 'number' && typeof b === 'number';
  const bothStr = typeof a === 'string' && typeof b === 'string';
  return (bothNum || bothStr) && a < b;
}

function truthy(expr, current, root) {
  switch (expr.op) {
    case '||': return truthy(expr.left, current, root) || truthy(expr.right, current, root);
    case '&&': return truthy(expr.left, current, root) && truthy(expr.right, current, root);
    case '!': return !truthy(expr.operand, current, root);
    case 'test': {
      const { operand } = expr;
      if (operand.kind === 'query') return run(operand.query, current, root).length > 0;
      if (operand.kind === 'function') return callFunction(operand, current, root) === true;
      return false;
    }
    default:
      return compare(expr.op, valueOf(expr.left, current, root), valueOf(expr.right, current, root));
  }
}

// I-Regexp (RFC 9485) patterns are close enough to JS `u`-flag regexes for documentation overlays.
const regexCache = new Map();
function regex(pattern, anchored) {
  const key = (anchored ? '^' : '') + pattern;
  if (!regexCache.has(key)) {
    let re = null;
    try { re = new RegExp(anchored ? `^(?:${pattern})$` : pattern, 'u'); } catch { /* invalid → no match */ }
    regexCache.set(key, re);
  }
  return regexCache.get(key);
}

const FUNCTIONS = {
  length: ([v]) => {
    if (typeof v === 'string') return [...v].length;
    if (Array.isArray(v)) return v.length;
    if (isObject(v)) return Object.keys(v).length;
    return NOTHING;
  },
  count: (_args, [nodes]) => (nodes ? nodes.length : NOTHING),
  match: ([s, p]) => typeof s === 'string' && typeof p === 'string' && !!regex(p, true)?.test(s),
  search: ([s, p]) => typeof s === 'string' && typeof p === 'string' && !!regex(p, false)?.test(s),
  value: (_args, [nodes]) => (nodes && nodes.length === 1 ? nodes[0].value : NOTHING),
};

function callFunction(c, current, root) {
  const values = [];
  const nodeLists = [];
  for (const arg of c.args) {
    if (arg.kind === 'query') {
      const nodes = run(arg.query, current, root);
      nodeLists.push(nodes);
      values.push(nodes.length === 1 ? nodes[0].value : NOTHING);
    } else if (arg.kind === 'logical') {
      nodeLists.push(null);
      values.push(truthy(arg.expr, current, root));
    } else {
      nodeLists.push(null);
      values.push(valueOf(arg, current, root));
    }
  }
  return FUNCTIONS[c.name](values, nodeLists);
}

// ── Public API ──────────────────────────────────────────────────────────────────

const parseCache = new Map();

/** Parse a JSONPath expression; throws SyntaxError with the position of the problem. */
export function parse(expr) {
  if (typeof expr !== 'string') throw new SyntaxError('JSONPath must be a string');
  if (parseCache.has(expr)) return parseCache.get(expr);
  const p = new Parser(expr);
  const parsed = p.parseQuery('$');
  p.skipWs();
  if (!p.eof()) p.fail('unexpected character');
  parseCache.set(expr, parsed);
  return parsed;
}

/** Nodes selected by `expr` in `doc`, in document order: [{ value, parent, key }]. */
export function query(doc, expr) {
  return run(parse(expr), doc, doc);
}
