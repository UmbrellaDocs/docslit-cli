/**
 * rehype plugin: build-time structure for changelog pages made of `<wc-update>` entries.
 *
 *  - Entries without an `id` get a stable one, `slug(label || date)`, with `-2`, `-3`... for
 *    duplicates on the page (same slug algorithm as the client, see components/shared.js `_slug`).
 *    Entries with neither label nor date get none.
 *  - When the entries in one parent carry 2+ distinct tags, `<wc-update-filter>` is inserted
 *    right before the first tagged entry, so the control is already in the static HTML.
 */
import { visit } from 'unist-util-visit';
import { updateSlug, parseTags } from '../changelog.js';

const str = (v) => (Array.isArray(v) ? v.join(' ') : v == null ? '' : String(v));

export default function rehypeDocslitChangelog() {
  return function transformer(tree) {
    const used = new Set();
    const groups = new Map(); // parent -> entries
    visit(tree, 'element', (node, index, parent) => {
      if (node.tagName !== 'wc-update' || !parent) return;
      if (node.properties?.id) used.add(str(node.properties.id));
      if (!groups.has(parent)) groups.set(parent, []);
      groups.get(parent).push(node);
    });
    for (const nodes of groups.values()) {
      for (const node of nodes) {
        if (node.properties?.id) continue;
        const base = updateSlug(str(node.properties?.label) || str(node.properties?.date));
        if (!base) continue;
        let id = base;
        for (let n = 2; used.has(id); n++) id = `${base}-${n}`;
        used.add(id);
        node.properties = { ...node.properties, id };
      }
    }
    for (const [parent, nodes] of groups) {
      const tags = new Set();
      for (const n of nodes) for (const t of parseTags(str(n.properties?.tags))) tags.add(t);
      if (tags.size < 2) continue;
      const first = nodes.find((n) => parseTags(str(n.properties?.tags)).length);
      const at = parent.children.indexOf(first);
      parent.children.splice(at, 0, { type: 'element', tagName: 'wc-update-filter', properties: {}, children: [] });
    }
  };
}
