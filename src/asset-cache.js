// Cache rules for the content-hashed page assets in docslit-assets/ (see template.js). A hashed
// file never changes under the same name, so browsers and CDNs may keep it for a year.
export const ASSET_CACHE_CONTROL = 'public, max-age=31536000, immutable';

/** vercel.json header rules for docslit-assets/ in the site, version and locale folders. */
export function assetCacheVercelHeaders(basePath = '') {
  return [`${basePath}/docslit-assets/(.*)`, `${basePath}/(.*)/docslit-assets/(.*)`]
    .map((source) => ({ source, headers: [{ key: 'Cache-Control', value: ASSET_CACHE_CONTROL }] }));
}

/** _headers (Netlify, Cloudflare Pages) block for the given folder URL paths, e.g. ["/docslit-assets"]. */
export function assetCacheHeadersBlock(dirs) {
  return `# BEGIN DocsLit asset caching\n${dirs.map((d) => `${d}/*\n  Cache-Control: ${ASSET_CACHE_CONTROL}\n`).join('')}# END DocsLit asset caching\n`;
}
