/**
 * Load an OpenAPI document and replace every `$ref` with what it points to (replaces
 * @redocly/openapi-core's `bundle({ dereference: true })`).
 *
 * - `#/components/...` (same file), `schemas/pet.yaml`, `common.yaml#/Error` (other local files,
 *   relative to the file that contains the reference) and `file:` URLs are resolved.
 * - Remote references (`https://…`) are never fetched: a build should not download files named
 *   in a spec. They are reported as errors with instructions to bundle the spec first.
 * - Keys written beside a `$ref` override the same keys of the target (OpenAPI 3.1 summary /
 *   description overrides), as Redocly did.
 * - Each reference gets its own shallow copy of the target. A schema that refers to itself
 *   becomes a cycle in the result (`Node.properties.parent.properties === Node.properties`).
 * - Literal values are left alone: `$ref` keys inside example, default, const and enum values
 *   are data, not references.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { load as yamlLoad, CORE_SCHEMA, mergeTag } from 'js-yaml';

// YAML 1.2 core schema plus `<<` merge keys. Dates stay strings (`example: 2024-01-01`).
const YAML_SCHEMA = CORE_SCHEMA.withTags(mergeTag);

const LITERAL_KEYS = new Set(['example', 'default', 'const', 'enum']);
const EXAMPLE_OBJECT = Symbol('example object');
const EXAMPLE_LITERALS = new Set([...LITERAL_KEYS, 'value']);
// Keys whose value maps user-chosen names to objects (so a child named "default" is not a keyword).
const NAMED_MAPS = new Set([
  'properties', 'patternProperties', 'dependentSchemas', '$defs', 'definitions', 'paths', 'webhooks',
  'schemas', 'responses', 'parameters', 'requestBodies', 'headers', 'securitySchemes', 'links',
  'callbacks', 'pathItems', 'content', 'encoding', 'variables',
]);

export const BUNDLE_HINT = 'Bundle the spec into one file first, for example '
  + '`npx @redocly/cli bundle openapi.yaml -o openapi.bundled.yaml`, and point docslit at the bundled file.';

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function parseDocument(text, file) {
  try {
    return yamlLoad(text, { schema: YAML_SCHEMA, filename: file });
  } catch (e) {
    throw new Error(`${file} is not valid YAML or JSON: ${e.message}`);
  }
}

function decodePointer(fragment) {
  if (fragment === '' || fragment === '/') return fragment === '' ? [] : [''];
  if (!fragment.startsWith('/')) return null;
  let decoded;
  try { decoded = decodeURIComponent(fragment); } catch { return null; }
  return decoded.slice(1).split('/').map((t) => t.replace(/~1/g, '/').replace(/~0/g, '~'));
}

function resolvePointer(doc, tokens) {
  let node = doc;
  for (const token of tokens) {
    if (Array.isArray(node) && /^(0|[1-9][0-9]*)$/.test(token) && Number(token) < node.length) node = node[Number(token)];
    else if (isObject(node) && Object.prototype.hasOwnProperty.call(node, token)) node = node[token];
    else return undefined;
  }
  return node;
}

/**
 * dereferenceSpec(file) → { spec, problems }
 * `problems` lists references that could not be resolved; those `$ref` objects are left as they are.
 */
export async function dereferenceSpec(file) {
  const root = path.resolve(file);
  const docs = new Map(); // abs path -> Promise<parsed doc>
  const resolved = new Map(); // `${abs}#${pointer}` -> dereferenced node (placeholder while in progress)
  const problems = [];
  const inProgress = new Set(); // location keys still being filled (references to them form cycles)
  const aliases = new Set(); // locations that are themselves only a $ref, being followed

  const loadDoc = (abs) => {
    if (!docs.has(abs)) docs.set(abs, fs.readFile(abs, 'utf8').then((text) => parseDocument(text, abs)));
    return docs.get(abs);
  };

  const rel = (abs) => path.relative(path.dirname(root), abs) || path.basename(abs);

  /** Resolve a `$ref` string found in `fromFile` to { abs, tokens } or report why not. */
  function locate(ref, fromFile) {
    const hash = ref.indexOf('#');
    const filePart = hash === -1 ? ref : ref.slice(0, hash);
    const fragment = hash === -1 ? '' : ref.slice(hash + 1);
    let abs = fromFile;
    if (filePart) {
      if (/^[a-z][a-z0-9+.-]*:/i.test(filePart) && !/^[a-z]:[\\/]/i.test(filePart)) {
        if (!/^file:/i.test(filePart)) {
          problems.push(`Remote $ref "${ref}" in ${rel(fromFile)} is not fetched. ${BUNDLE_HINT}`);
          return null;
        }
        abs = fileURLToPath(filePart);
      } else {
        let decoded = filePart;
        try { decoded = decodeURI(filePart); } catch { /* keep as written */ }
        abs = path.resolve(path.dirname(fromFile), decoded);
      }
    }
    const tokens = decodePointer(fragment);
    if (!tokens) {
      problems.push(`Can't resolve $ref "${ref}" in ${rel(fromFile)}: only JSON Pointer fragments (#/...) are supported`);
      return null;
    }
    return { abs, tokens, key: `${abs}#${tokens.join('/')}` };
  }

  async function derefRef(node, fromFile) {
    const { $ref: ref, ...siblings } = node;
    const loc = locate(ref, fromFile);
    if (!loc) return node;
    let target;
    if (aliases.has(loc.key)) {
      problems.push(`Can't resolve $ref "${ref}" in ${rel(fromFile)}: the references form a loop with no schema in it`);
      return node;
    }
    if (resolved.has(loc.key)) {
      target = resolved.get(loc.key);
    } else {
      let doc;
      try {
        doc = await loadDoc(loc.abs);
      } catch (e) {
        problems.push(`Can't resolve $ref "${ref}" in ${rel(fromFile)}: ${e.code === 'ENOENT' ? `file not found: ${rel(loc.abs)}` : e.message}`);
        return node;
      }
      const raw = resolvePointer(doc, loc.tokens);
      if (raw === undefined) {
        problems.push(`Can't resolve $ref "${ref}" in ${rel(fromFile)}: nothing at #/${loc.tokens.join('/')}`);
        return node;
      }
      target = await derefLocation(raw, loc);
    }
    const extra = Object.keys(siblings).length ? await derefChildren(siblings, fromFile) : null;
    // A reference back into a target that is still being built is a cycle: link to it, don't copy it.
    if (inProgress.has(loc.key)) return target;
    if (!isObject(target)) return extra ? { ...extra } : target;
    // Shallow copy per reference (siblings first and winning), like Redocly.
    return extra ? { ...extra, ...Object.fromEntries(Object.entries(target).filter(([k]) => !(k in extra))) } : { ...target };
  }

  /** Dereference the node found at a location; a placeholder registered first makes cycles terminate. */
  async function derefLocation(raw, loc) {
    if (!isObject(raw) && !Array.isArray(raw)) {
      resolved.set(loc.key, raw);
      return raw;
    }
    if (isObject(raw) && typeof raw.$ref === 'string') {
      // A reference to a reference: follow it, guarding against a $ref loop.
      aliases.add(loc.key);
      const out = await derefRef(raw, loc.abs);
      aliases.delete(loc.key);
      resolved.set(loc.key, out);
      return out;
    }
    const placeholder = Array.isArray(raw) ? [] : {};
    resolved.set(loc.key, placeholder);
    inProgress.add(loc.key);
    // A target such as #/components/examples/Pet is an Example Object: its `value` is literal.
    const context = loc.tokens.at(-2) === 'examples' && !NAMED_MAPS.has(loc.tokens.at(-3)) ? EXAMPLE_OBJECT : null;
    const filled = await derefChildren(raw, loc.abs, context);
    if (Array.isArray(placeholder)) placeholder.push(...filled);
    else Object.assign(placeholder, filled);
    inProgress.delete(loc.key);
    return placeholder;
  }

  /**
   * `parentKey` is the key under which `node` sits. Inside maps of named entries
   * (properties, components.schemas, …) a child called "default" or "examples" is a name,
   * not a keyword, so it is dereferenced like any other entry.
   */
  async function derefChildren(node, fromFile, parentKey = null) {
    if (Array.isArray(node)) {
      const out = [];
      for (const item of node) out.push(await deref(item, fromFile));
      return out;
    }
    const named = NAMED_MAPS.has(parentKey);
    const literal = parentKey === EXAMPLE_OBJECT ? EXAMPLE_LITERALS : LITERAL_KEYS;
    const out = {};
    for (const [key, value] of Object.entries(node)) {
      if (!named && literal.has(key)) out[key] = value;
      else out[key] = await deref(value, fromFile, named ? null : key);
    }
    return out;
  }

  async function deref(node, fromFile, key = null) {
    // JSON Schema `examples` is an array of literal values.
    if (Array.isArray(node)) return key === 'examples' ? node : derefChildren(node, fromFile);
    if (!isObject(node)) return node;
    if (typeof node.$ref === 'string') return derefRef(node, fromFile);
    if (key === 'examples') {
      // OpenAPI `examples`: a map of Example Objects, whose `value` is literal.
      const out = {};
      for (const [name, ex] of Object.entries(node)) {
        out[name] = isObject(ex) && typeof ex.$ref !== 'string'
          ? await derefChildren(ex, fromFile, EXAMPLE_OBJECT)
          : await deref(ex, fromFile);
      }
      return out;
    }
    return derefChildren(node, fromFile, key);
  }

  const doc = await loadDoc(root);
  const spec = await derefLocation(doc, { abs: root, tokens: [], key: `${root}#` });
  return { spec, problems };
}
