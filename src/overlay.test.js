import { describe, expect, it } from 'vitest';
import { parse, query } from './jsonpath.js';
import { applyOverlay } from './overlay.js';

const values = (doc, expr) => query(doc, expr).map((n) => n.value);

// RFC 9535 section 1.5 example document.
const store = {
  store: {
    book: [
      { category: 'reference', author: 'Nigel Rees', title: 'Sayings of the Century', price: 8.95 },
      { category: 'fiction', author: 'Evelyn Waugh', title: 'Sword of Honour', price: 12.99 },
      { category: 'fiction', author: 'Herman Melville', title: 'Moby Dick', isbn: '0-553-21311-3', price: 8.99 },
      { category: 'fiction', author: 'J. R. R. Tolkien', title: 'The Lord of the Rings', isbn: '0-395-19395-8', price: 22.99 },
    ],
    bicycle: { color: 'red', price: 399 },
  },
};

describe('jsonpath (RFC 9535)', () => {
  it('evaluates the RFC 9535 examples', () => {
    expect(values(store, '$.store.book[*].author')).toEqual(['Nigel Rees', 'Evelyn Waugh', 'Herman Melville', 'J. R. R. Tolkien']);
    expect(values(store, '$..author')).toHaveLength(4);
    expect(values(store, '$.store.*')).toHaveLength(2);
    expect(values(store, '$.store..price')).toEqual([8.95, 12.99, 8.99, 22.99, 399]);
    expect(values(store, '$..book[2]').map((b) => b.title)).toEqual(['Moby Dick']);
    expect(values(store, '$..book[-1]').map((b) => b.title)).toEqual(['The Lord of the Rings']);
    expect(values(store, '$..book[0,1]').map((b) => b.title)).toEqual(['Sayings of the Century', 'Sword of Honour']);
    expect(values(store, '$..book[:2]').map((b) => b.title)).toEqual(['Sayings of the Century', 'Sword of Honour']);
    expect(values(store, '$..book[?@.isbn]').map((b) => b.title)).toEqual(['Moby Dick', 'The Lord of the Rings']);
    expect(values(store, '$..book[?@.price<10]').map((b) => b.title)).toEqual(['Sayings of the Century', 'Moby Dick']);
    expect(values(store, '$..*')).toHaveLength(27);
  });

  it('supports slices, unions, quoting and escapes', () => {
    const doc = { a: [0, 1, 2, 3, 4, 5, 6], "it's": 1, 'x-logo': 2, 'a b': 3, 'ü': 4 };
    expect(values(doc, '$.a[1:5:2]')).toEqual([1, 3]);
    expect(values(doc, '$.a[5:1:-2]')).toEqual([5, 3]);
    expect(values(doc, '$.a[::-1]')).toEqual([6, 5, 4, 3, 2, 1, 0]);
    expect(values(doc, '$.a[-2:]')).toEqual([5, 6]);
    expect(values(doc, '$.a[0:0]')).toEqual([]);
    expect(values(doc, '$.a[1:3, 5]')).toEqual([1, 2, 5]);
    expect(values(doc, "$['it\\'s']")).toEqual([1]);
    expect(values(doc, '$["a b"]')).toEqual([3]);
    expect(values(doc, '$.x-logo')).toEqual([2]);
    expect(values(doc, '$.ü')).toEqual([4]);
    expect(values(doc, '$["\\u00fc"]')).toEqual([4]);
  });

  it('evaluates filter logic, comparisons and functions', () => {
    const params = { p: [
      { name: 'limit', in: 'query', required: false, tags: ['a', 'b'] },
      { name: 'id', in: 'path', required: true },
      { name: 'X-Trace', in: 'header' },
    ] };
    const names = (expr) => values(params, expr).map((p) => p.name);
    expect(names("$.p[?@.in == 'query' || @.in == 'path']")).toEqual(['limit', 'id']);
    expect(names("$.p[?(@.in != 'query' && !@.required)]")).toEqual(['X-Trace']);
    expect(names('$.p[?@.required == true]')).toEqual(['id']);
    // Existence, not truthiness: required: false still exists.
    expect(names('$.p[?@.required]')).toEqual(['limit', 'id']);
    expect(names('$.p[?@.missing == @.alsoMissing]')).toEqual(['limit', 'id', 'X-Trace']);
    expect(names("$.p[?match(@.name, 'X-.*')]")).toEqual(['X-Trace']);
    expect(names("$.p[?search(@.name, 'i')]")).toEqual(['limit', 'id']);
    expect(names('$.p[?length(@.name) == 2]')).toEqual(['id']);
    expect(names('$.p[?count(@.tags[*]) > 1]')).toEqual(['limit']);
    expect(names("$.p[?value(@.in) == 'header']")).toEqual(['X-Trace']);
    expect(names("$.p[?@.name == $.p[0].name]")).toEqual(['limit']);
    expect(names("$.p[?@.name < 'j']")).toEqual(['id', 'X-Trace']);
  });

  it('reports parents and keys for each node', () => {
    const doc = { a: { b: [10, 20] } };
    const [node] = query(doc, '$.a.b[1]');
    expect(node).toEqual({ value: 20, parent: doc.a.b, key: 1 });
    expect(query(doc, '$')[0].parent).toBeNull();
  });

  it('rejects invalid expressions with a position', () => {
    for (const bad of ['', 'a.b', '$.', '$[', "$['open", '$[?@.a ==]', '$.a b', '$[?foo(@)]', '$[1.5]', "$[?'x']"]) {
      expect(() => parse(bad), bad).toThrow(SyntaxError);
    }
    expect(() => parse('$.a[')).toThrow(/position 4/);
  });
});

describe('applyOverlay', () => {
  const spec = () => ({
    info: { title: 'API', version: '1' },
    tags: [{ name: 'pets' }],
    paths: {
      '/pets': {
        get: { tags: ['pets'], parameters: [{ name: 'limit', in: 'query' }, { name: 'id', in: 'path' }], responses: { 200: {}, default: {} } },
        post: { responses: { 201: {}, default: {} } },
      },
    },
  });

  it('merges updates, appending nested arrays and to target arrays', () => {
    const out = applyOverlay(spec(), { actions: [
      { target: "$.paths['/pets'].get", update: { description: 'List', tags: ['extra'], 'x-meta': { a: 1 } } },
      { target: "$.paths['/pets'].get", update: { 'x-meta': { b: 2 } } },
      { target: '$.tags', update: { name: 'appended' } },
      { target: '$.info.title', update: 'Renamed' },
      { target: '$', update: { 'x-root': true } },
    ] });
    expect(out.paths['/pets'].get.description).toBe('List');
    expect(out.paths['/pets'].get.tags).toEqual(['pets', 'extra']);
    expect(out.paths['/pets'].get['x-meta']).toEqual({ a: 1, b: 2 });
    expect(out.tags).toEqual([{ name: 'pets' }, { name: 'appended' }]);
    expect(out.info.title).toBe('Renamed');
    expect(out['x-root']).toBe(true);
  });

  it('removes every matching node, including several items of one array', () => {
    const out = applyOverlay(spec(), { actions: [
      { target: '$.paths.*.*.responses.default', remove: true },
      { target: '$.paths.*.get.parameters[*]', remove: true },
    ] });
    expect(out.paths['/pets'].get.responses).toEqual({ 200: {} });
    expect(out.paths['/pets'].post.responses).toEqual({ 201: {} });
    expect(out.paths['/pets'].get.parameters).toEqual([]);
  });

  it('gives each target its own copy of the update', () => {
    const out = applyOverlay(spec(), { actions: [
      { target: '$.paths.*.*', update: { 'x-shared': { n: 1 } } },
    ] });
    out.paths['/pets'].get['x-shared'].n = 2;
    expect(out.paths['/pets'].post['x-shared'].n).toBe(1);
  });

  it('warns about and skips broken actions without stopping later ones', () => {
    const warnings = [];
    const out = applyOverlay(spec(), { actions: [
      { target: '$.paths[', update: { x: 1 } },
      { update: { x: 1 } },
      { target: '$.info', update: { 'x-ok': 1 } },
    ] }, { warn: (m) => warnings.push(m) });
    expect(warnings).toHaveLength(2);
    expect(warnings[0]).toMatch(/action 1.*Invalid JSONPath/);
    expect(warnings[1]).toMatch(/action 2.*missing "target"/);
    expect(out.info['x-ok']).toBe(1);
  });

  it('does not let overlay keys pollute Object.prototype', () => {
    const update = JSON.parse('{"__proto__": {"polluted": true}, "constructor": {"prototype": {"polluted": true}}}');
    applyOverlay(spec(), { actions: [{ target: '$.info', update }] });
    expect({}.polluted).toBeUndefined();
  });

  it('ignores an overlay with no actions', () => {
    expect(applyOverlay(spec(), {})).toEqual(spec());
    expect(applyOverlay(spec(), null)).toEqual(spec());
  });
});
