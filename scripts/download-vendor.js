/**
 * Bundles Lit 3.x and FlexSearch from node_modules into self-contained ESM
 * files under src/vendor/ using esbuild.
 *
 * Run:  npm run vendor
 */

import esbuild from 'esbuild';
import fs from 'node:fs/promises';
import { ensureDir } from '../src/fs-helpers.js';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const VENDOR_DIR = path.resolve(__dirname, '../src/vendor');
const ROOT = path.resolve(__dirname, '..');

await ensureDir(VENDOR_DIR);

// lit.js is the only bundle that contains Lit's core (lit-html, ReactiveElement,
// LitElement). Every other Lit bundle imports the bare specifier 'lit' for those
// modules, which the page's import map points at lit.js, so a page loads exactly
// one copy of Lit. Bundling each entry on its own would inline a second lit-html
// into lit-unsafe-html.js (and so on), doubling bytes and splitting Lit's state.
const LIT_CORE_RE = /[\\/]node_modules[\\/](?:lit-html[\\/](?:development[\\/])?lit-html\.js|lit-element[\\/](?:development[\\/])?lit-element\.js|@lit[\\/]reactive-element[\\/](?:development[\\/])?(?:reactive-element|css-tag)\.js)$/;
const shareLitCore = {
  name: 'share-lit-core',
  setup(build) {
    build.onResolve({ filter: /.*/ }, async (args) => {
      if (args.pluginData?.skip || args.kind === 'entry-point') return;
      const res = await build.resolve(args.path, { kind: args.kind, resolveDir: args.resolveDir, importer: args.importer, pluginData: { skip: true } });
      if (res.errors.length) return;
      return LIT_CORE_RE.test(res.path) ? { path: 'lit', external: true } : undefined;
    });
  },
};
const LIT_SHARED = { plugins: [shareLitCore] };

const ENTRIES = [
  { entry: 'lit',                          out: 'lit.js' },
  { entry: 'lit/decorators.js',            out: 'lit-decorators.js', ...LIT_SHARED },
  { entry: 'lit/directives/unsafe-html.js', out: 'lit-unsafe-html.js', ...LIT_SHARED },
  // These three are subsets of what 'lit' exports; re-export from it rather than
  // bundling separate copies (they stay in the import map for custom components).
  { entry: '@lit/reactive-element',        out: 'reactive-element.js', stdin: `export * from '@lit/reactive-element';`, ...LIT_SHARED },
  { entry: 'lit-html',                     out: 'lit-html.js', stdin: `export * from 'lit-html';`, ...LIT_SHARED },
  { entry: 'lit-element/lit-element.js',   out: 'lit-element.js', stdin: `export * from 'lit-element/lit-element.js';`, ...LIT_SHARED },
  // FlexSearch's ESM build has BOTH a default export ({ Document, Index, ... })
  // and the same names as named exports. `export *` alone drops the default,
  // which the search runtime (template.js) relies on, so re-export both.
  {
    entry: 'flexsearch',
    out: 'flexsearch.js',
    stdin: `export * from 'flexsearch'; export { default } from 'flexsearch';`,
  },
  // Classic-script build for --offline sites: module imports are blocked on
  // file:// (opaque origin), so offline pages load this with <script> and read
  // window.FlexSearch.
  {
    entry: 'flexsearch',
    out: 'flexsearch.iife.js',
    format: 'iife',
    stdin: `import FS from 'flexsearch'; globalThis.FlexSearch = FS;`,
  },
  // Build-time rendering (src/ssr.js): Lit's server renderer with its DOM shim, the same Lit it
  // renders with, and parse5 to find components in page HTML. Node only; never sent to browsers.
  {
    entry: '@lit-labs/ssr',
    out: 'lit-ssr.js',
    platform: 'node',
    conditions: ['node'],
    // Lit's Node build installs the minimal DOM shim (HTMLElement, customElements) it needs;
    // @lit-labs/ssr's full window shim would pull in node-fetch and is not used.
    stdin: `export { render } from '@lit-labs/ssr/lib/render.js';
export { collectResult } from '@lit-labs/ssr/lib/render-result.js';
export { html as staticHtml, unsafeStatic } from 'lit/static-html.js';
export { LitElement, ReactiveElement, html, css, nothing, svg } from 'lit';
export { unsafeHTML } from 'lit/directives/unsafe-html.js';
export { parseFragment } from 'parse5';`,
  },
];

let ok = 0;
for (const item of ENTRIES) {
  const { out } = item;
  const destPath = path.join(VENDOR_DIR, out);
  process.stdout.write(`  Bundling ${out}… `);
  try {
    const result = await esbuild.build({
      stdin: {
        contents: item.stdin || `export * from ${JSON.stringify(item.entry)};`,
        resolveDir: ROOT,
      },
      bundle: true,
      format: item.format || 'esm',
      ...(item.platform ? { platform: item.platform } : {}),
      ...(item.conditions ? { conditions: item.conditions } : {}),
      write: false,
      minify: true,
      legalComments: 'none',
      plugins: item.plugins || [],
    });
    const text = result.outputFiles[0].text;
    await fs.writeFile(destPath, text, 'utf8');
    const kb = (text.length / 1024).toFixed(1);
    console.log(`✓ (${kb} KB)`);
    ok++;
  } catch (err) {
    console.error(`✗ ${err.message}`);
  }
}

console.log(`\n  ${ok}/${ENTRIES.length} files saved to src/vendor/\n`);
if (ok < ENTRIES.length) process.exit(1);

// ── Web fonts ──────────────────────────────────────────────────────────────
// The theme fonts, self-hosted from Fontsource (OFL-1.1) so published sites make no request to
// Google Fonts. Each family keeps the name the themes use ('Inter', not 'Inter Variable'). Every
// unicode-range subset is kept; browsers download only the subsets a page's text needs.
const FONTS = [
  { family: 'Inter', css: '@fontsource-variable/inter/wght.css' },
  { family: 'JetBrains Mono', css: '@fontsource-variable/jetbrains-mono/wght.css' },
  { family: 'Roboto', css: '@fontsource-variable/roboto/wght.css' },
  { family: 'Roboto Mono', css: '@fontsource-variable/roboto-mono/wght.css' },
  { family: 'Source Serif 4', css: '@fontsource-variable/source-serif-4/opsz.css' },
  { family: 'IBM Plex Sans', css: '@fontsource-variable/ibm-plex-sans/wght.css' },
  { family: 'IBM Plex Mono', css: ['@fontsource/ibm-plex-mono/400.css', '@fontsource/ibm-plex-mono/500.css', '@fontsource/ibm-plex-mono/600.css'] },
];
const FONT_DIR = path.join(VENDOR_DIR, 'fonts');
await ensureDir(FONT_DIR);
const manifest = {};
let fontBytes = 0;
for (const { family, css } of FONTS) {
  manifest[family] = [];
  for (const spec of [].concat(css)) {
    const cssPath = path.join(ROOT, 'node_modules', spec);
    const text = await fs.readFile(cssPath, 'utf8');
    for (const [, body] of text.matchAll(/@font-face\s*\{([^}]*)\}/g)) {
      const get = (prop) => body.match(new RegExp(`${prop}:\\s*([^;]+);`))?.[1].trim();
      const file = body.match(/url\(\.\/files\/([^)]+\.woff2)\)/)?.[1];
      if (!file || get('font-style') !== 'normal') continue;
      const subset = file.match(/-(latin-ext|latin|cyrillic-ext|cyrillic|greek-ext|greek|vietnamese|math|symbols)-/)?.[1] || 'other';
      await fs.copyFile(path.join(path.dirname(cssPath), 'files', file), path.join(FONT_DIR, file));
      fontBytes += (await fs.stat(path.join(FONT_DIR, file))).size;
      manifest[family].push({ file, weight: get('font-weight'), unicodeRange: get('unicode-range'), subset, variable: /woff2-variations/.test(body) });
    }
  }
  if (!manifest[family].length) { console.error(`  ✗ no font files found for ${family}`); process.exit(1); }
  // The OFL requires its text to travel with the fonts.
  const pkgDir = path.join(ROOT, 'node_modules', [].concat(css)[0].split('/').slice(0, 2).join('/'));
  await fs.copyFile(path.join(pkgDir, 'LICENSE'), path.join(FONT_DIR, `LICENSE-${family.replace(/\s+/g, '-')}.txt`));
}
await fs.writeFile(path.join(FONT_DIR, 'fonts.json'), JSON.stringify(manifest, null, 2) + '\n');
console.log(`  ✓ ${Object.values(manifest).flat().length} font files for ${FONTS.length} families (${(fontBytes / 1024).toFixed(0)} KB) saved to src/vendor/fonts/\n`);
