/**
 * rehype plugin: lazy images, dark variants, CLS dimensions, wrap for lightbox.
 */
import { visit } from 'unist-util-visit';
import path from 'path';
import fs from 'node:fs/promises';
import { pathExists } from '../fs-helpers.js';
import sizeOf from 'image-size';

function parseHash(url) {
  const hashIdx = url.indexOf('#');
  if (hashIdx < 0) return { src: url, dark: null };
  const src = url.slice(0, hashIdx);
  const hash = url.slice(hashIdx + 1);
  const darkMatch = hash.match(/(?:^|&)dark=([^&]+)/);
  return { src, dark: darkMatch ? decodeURIComponent(darkMatch[1]) : null };
}

export default function rehypeDocslitImages(opts = {}) {
  const docsDir = opts.docsDir || null;
  const cwd = opts.cwd || process.cwd();

  return async function transformer(tree) {
    const imgs = [];
    visit(tree, 'element', (node, _i, parent) => {
      if (node.tagName !== 'img' || !node.properties?.src) return;
      // images that are component icons (build-time `<span slot="icon" class="dl-icon"><img>`) stay plain <img>:
      // a <wc-image> wrapper has no intrinsic size and collapses to 0x0 inside the icon box
      const cls = [].concat(parent?.properties?.className || []).map(String);
      if (parent?.tagName === 'wc-icon' || (parent?.tagName === 'span' && (cls.includes('dl-icon') || /^icon/.test(String(parent.properties?.slot || ''))))) return;
      imgs.push(node);
    });

    let first = true;
    for (const node of imgs) {
      const rawSrc = String(node.properties.src);
      const { src, dark } = parseHash(rawSrc);
      node.properties.src = src;
      if (first && !node.properties.loading) {
        // the first content image is usually the LCP element: load it eagerly at high priority
        // (an author-set `loading` leaves the image alone; it still counts as the first one)
        node.properties.loading = 'eager';
        node.properties.fetchPriority = node.properties.fetchPriority || 'high';
        node.properties.decoding = node.properties.decoding || 'auto';
      } else if (!first) {
        node.properties.loading = node.properties.loading || 'lazy';
        node.properties.decoding = node.properties.decoding || 'async';
      }
      first = false;

      if (dark) {
        node.properties['data-dark-src'] = dark;
        // Promote to wc-image when dark variant present
        node.tagName = 'wc-image';
        node.properties.darkSrc = dark;
      }

      // Try to inject width/height for local images
      if (docsDir && !/^https?:\/\//i.test(src) && !src.startsWith('data:')) {
        const local = path.resolve(docsDir, src.replace(/^\//, ''));
        const alt = path.resolve(cwd, src.replace(/^\//, ''));
        for (const candidate of [local, alt]) {
          try {
            if (await pathExists(candidate)) {
              const buf = await fs.readFile(candidate);
              const dim = sizeOf(buf);
              if (dim.width && !node.properties.width) node.properties.width = dim.width;
              if (dim.height && !node.properties.height) node.properties.height = dim.height;
              break;
            }
          } catch { /* ignore */ }
        }
      }

      // Wrap plain img in wc-image for lightbox unless already custom element
      if (node.tagName === 'img' && opts.lightbox !== false) {
        node.tagName = 'wc-image';
      }
    }
  };
}
