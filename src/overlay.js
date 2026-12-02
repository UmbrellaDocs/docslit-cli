/**
 * OpenAPI Overlay 1.0 (https://spec.openapis.org/overlay/v1.0.0) applied to a parsed document.
 *
 * Each action selects nodes with a JSONPath `target`, then either removes them (`remove: true`)
 * or merges `update` into them: objects merge recursively, arrays nested in the update are
 * appended, primitives replace. When the target itself is an array, the update is appended to it.
 * Actions run in order, each against the result of the previous ones.
 */
import { query } from './jsonpath.js';

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const clone = (v) => (v !== null && typeof v === 'object' ? structuredClone(v) : v);

function mergeInto(target, update) {
  for (const [key, value] of Object.entries(update)) {
    // Never let overlay keys reach Object.prototype.
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
    const existing = target[key];
    if (isObject(existing) && isObject(value)) mergeInto(existing, value);
    else if (Array.isArray(existing) && Array.isArray(value)) existing.push(...clone(value));
    else target[key] = clone(value);
  }
  return target;
}

function applyUpdate(node, update, root) {
  const { value, parent, key } = node;
  if (Array.isArray(value)) {
    value.push(...(Array.isArray(update) ? clone(update) : [clone(update)]));
    return root;
  }
  if (isObject(value) && isObject(update)) {
    mergeInto(value, update);
    return root;
  }
  if (parent == null) return clone(update);
  parent[key] = clone(update);
  return root;
}

function removeNodes(nodes) {
  // Remove array items from the highest index down so earlier indexes stay valid.
  const index = (n) => (Array.isArray(n.parent) ? n.key : -1);
  const sorted = nodes.filter((n) => n.parent != null).sort((a, b) => index(b) - index(a));
  for (const { parent, key } of sorted) {
    if (Array.isArray(parent)) parent.splice(key, 1);
    else delete parent[key];
  }
}

/**
 * Apply `overlay` to `spec` (mutated in place where possible) and return the result.
 * Problems with single actions are reported through `warn` and that action is skipped.
 */
export function applyOverlay(spec, overlay, { warn = (msg) => process.stderr.write(`${msg}\n`) } = {}) {
  const actions = Array.isArray(overlay?.actions) ? overlay.actions : [];
  let doc = spec;
  actions.forEach((action, i) => {
    const label = `OpenAPI overlay action ${i + 1}${action?.description ? ` (${action.description})` : ''}`;
    if (!isObject(action) || typeof action.target !== 'string') {
      warn(`${label}: missing "target"; skipped`);
      return;
    }
    let nodes;
    try {
      nodes = query(doc, action.target);
    } catch (e) {
      warn(`${label}: ${e.message}; skipped`);
      return;
    }
    if (action.remove === true) {
      removeNodes(nodes);
    } else if (action.update !== undefined) {
      // Snapshot targets first: an update can add nodes a later match would otherwise see.
      for (const node of nodes) doc = applyUpdate(node, action.update, doc);
    }
  });
  return doc;
}
