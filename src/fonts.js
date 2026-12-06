// Self-hosted theme web fonts. scripts/download-vendor.js copies the woff2 files and a manifest
// (src/vendor/fonts/fonts.json) from Fontsource; built sites serve them next to the stylesheet,
// so pages make no request to Google Fonts. Each family keeps the name the themes use.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { themeGoogleFontsHref } from './themes.js';

export const FONT_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'vendor', 'fonts');

let _manifest;
/** { family: [{ file, weight, unicodeRange, subset, variable }] }, or null before `npm run vendor`. */
export function fontManifest() {
  if (_manifest === undefined) {
    try { _manifest = JSON.parse(fs.readFileSync(path.join(FONT_DIR, 'fonts.json'), 'utf8')); } catch { _manifest = null; }
  }
  return _manifest;
}

/** Web font families the theme loads ("Inter", "Source Serif 4", ...), from its Google Fonts list. */
export function themeFontFamilies(resolved) {
  const href = themeGoogleFontsHref(resolved) || 'family=Inter:&family=JetBrains+Mono:';
  return [...href.matchAll(/family=([^:&]+)/g)].map((m) => decodeURIComponent(m[1].replace(/\+/g, ' ')));
}

/** Manifest entries for the theme's families; null when a family has no self-hosted files. */
export function themeFontFiles(resolved) {
  const manifest = fontManifest();
  if (!manifest) return null;
  const out = [];
  for (const family of themeFontFamilies(resolved)) {
    if (!manifest[family]) return null;
    for (const face of manifest[family]) out.push({ family, ...face });
  }
  return out;
}

/** @font-face rules for the faces; urlFor(file) gives each file's URL from the stylesheet. */
export function fontFaceCss(faces, urlFor) {
  return faces.map((f) => `@font-face{font-family:'${f.family}';font-style:normal;font-display:swap;font-weight:${f.weight};src:url(${urlFor(f.file)}) format('woff2');unicode-range:${f.unicodeRange}}`).join('\n');
}

/** The file worth preloading: the Latin subset of the body (sans) font. */
export function criticalFontFile(resolved) {
  const faces = themeFontFiles(resolved);
  if (!faces) return null;
  return faces.find((f) => f.family === themeFontFamilies(resolved)[0] && f.subset === 'latin')?.file || null;
}
