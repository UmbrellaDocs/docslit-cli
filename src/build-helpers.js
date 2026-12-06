/**
 * Shared helpers for the static build pipeline.
 */
import path from 'path';
import fs from 'node:fs/promises';
import { serialize } from 'node:v8';
import { fileURLToPath } from 'url';
import { ensureDir, writeFileIfChanged, copyFileIfChanged, pathExists } from './fs-helpers.js';
import { getOpenAPIConfig } from './config.js';
import { parseDoc } from './markdown.js';
import { buildStylesFile, buildComponentFiles, buildAppFile, buildAppHookSource, APP_HOOKS, minifyScript, LIT_VENDOR_FILES, LIT_VENDOR_DIR, ASSET_DIR, hashedAssetName, setAssetNames } from './template.js';
import { generateOgImages, ogColorsFromTheme } from './og-image.js';
import { themeFontFiles, fontFaceCss, FONT_DIR } from './fonts.js';
import { resolveSiteThemeSync } from './themes.js';
import { isOgImageEnabled } from './build-options.js';
import { pythonApiFingerprint } from './api-python/site.js';
import { contentHash, pageCacheKey, readPageCache, writePageCache, readRenderedPageCache, writeRenderedPageCache } from './build-cache.js';

export function createBuildProfiler(enabled) {
  if (!enabled) {
    return { start() {}, end() {}, log() {} };
  }
  const phases = {};
  let stack = [];
  return {
    start(name) {
      stack.push({ name, t: performance.now() });
    },
    end(name) {
      const frame = stack.pop();
      if (frame && frame.name === name) {
        phases[name] = (phases[name] || 0) + (performance.now() - frame.t);
      }
    },
    log() {
      const entries = Object.entries(phases).sort((a, b) => b[1] - a[1]);
      if (!entries.length) return;
      console.log(`\n  ${'Phase'.padEnd(16)} Time`);
      for (const [name, ms] of entries) {
        console.log(`  ${name.padEnd(16)} ${(ms / 1000).toFixed(2)}s`);
      }
      console.log('');
    },
  };
}

export async function loadOpenApiIfNeeded(config, cwd) {
  const openapiConfig = getOpenAPIConfig(config);
  if (!openapiConfig?.spec) return { specData: null, apiMeta: null, resolveSpecRefs: null, buildApiPageMarkdown: null };
  try {
    const openapi = await import('./openapi.js');
    const spec = await openapi.loadSpec(
      path.resolve(cwd, openapiConfig.spec),
      openapiConfig.overlay ? path.resolve(cwd, openapiConfig.overlay) : null,
    );
    return {
      specData: openapi.getEndpoints(spec),
      apiMeta: openapi.getApiMeta(spec),
      resolveSpecRefs: openapi.resolveSpecRefs,
      buildApiPageMarkdown: openapi.buildApiPageMarkdown,
    };
  } catch (e) {
    return { specData: null, apiMeta: null, resolveSpecRefs: null, buildApiPageMarkdown: null, error: e };
  }
}

/**
 * Build every shared static asset once. Pages load content-hashed copies from docslit-assets/
 * (safe to cache for a year: a changed file gets a new name); docslit.css, docslit-app.js,
 * docslit.js and docslit-vendor/ keep their plain names for anything that links them directly.
 * Registers the hashed names with the page template. Returns { files: { relPath: source } }.
 */
export async function buildSharedAssets({ minify, siteTheme, incremental }) {
  const [css, componentFiles, app, vendor] = await Promise.all([
    buildStylesFile({ minify, siteTheme, incremental }),
    buildComponentFiles({ minify, incremental, hashed: true }),
    buildAppFile('static', { minify, incremental }),
    readLitVendor(),
  ]);
  const names = { ...componentFiles.names };
  const files = { 'docslit-app.js': app, 'docslit.js': componentFiles.files['docslit.js'] };
  for (const [rel, src] of Object.entries(componentFiles.files)) if (rel !== 'docslit.js') files[rel] = src;
  // Self-hosted theme fonts sit next to the hashed stylesheet; the plain-named copy reaches them
  // through docslit-assets/.
  const faces = themeFontFiles(siteTheme ?? resolveSiteThemeSync(null));
  let hashedCss = css;
  files['docslit.css'] = css;
  if (faces) {
    await Promise.all([...new Set(faces.map((f) => f.file))].map(async (file) => {
      const data = await fs.readFile(path.join(FONT_DIR, file));
      names[`font:${file}`] = hashedAssetName(file, data);
      files[names[`font:${file}`]] = data;
    }));
    hashedCss = `${css}\n${fontFaceCss(faces, (file) => names[`font:${file}`].slice(ASSET_DIR.length + 1))}`;
    files['docslit.css'] = `${css}\n${fontFaceCss(faces, (file) => names[`font:${file}`])}`;
  }
  // The hashed app script loads search, the sidebar filter and WebMCP from their own files on
  // first use; the plain-named docslit-app.js keeps them inline.
  const hookFiles = Object.fromEntries(APP_HOOKS.map((hook) => [hook, null]));
  await Promise.all(APP_HOOKS.map(async (hook) => {
    const raw = buildAppHookSource(hook);
    const src = minify ? await minifyScript(raw, incremental) : raw;
    const logical = `docslit-h-${hook}.js`;
    names[logical] = hashedAssetName(logical, src);
    files[names[logical]] = src;
    hookFiles[hook] = names[logical].slice(ASSET_DIR.length + 1);
  }));
  const hookedApp = await buildAppFile('static', { minify, incremental, hooks: hookFiles });
  for (const [logical, src] of [['docslit.css', hashedCss], ['docslit-app.js', hookedApp]]) {
    names[logical] = hashedAssetName(logical, src);
    files[names[logical]] = src;
  }
  for (const [file, src] of Object.entries(vendor)) {
    files[`${LIT_VENDOR_DIR}/${file}`] = src;
    names[`${LIT_VENDOR_DIR}/${file}`] = hashedAssetName(file, src);
    files[names[`${LIT_VENDOR_DIR}/${file}`]] = src;
  }
  setAssetNames(names);
  return { files, names };
}

export async function writeSharedAssets(outDir, options, outputTracker = null) {
  await writeSharedFiles(outDir, await buildSharedAssets(options), options.incremental, outputTracker);
}

/** Write the files from buildSharedAssets() into a site, version or locale folder. */
export async function writeSharedFiles(outDir, shared, incremental = false, outputTracker = null) {
  await ensureDir(path.join(outDir, ASSET_DIR));
  await ensureDir(path.join(outDir, LIT_VENDOR_DIR));
  await Promise.all(Object.entries(shared.files).map(async ([rel, src]) => {
    const dest = path.join(outDir, rel);
    await writeFileIfChanged(dest, src, incremental);
    // Hashed files get a new name on every change: track them so incremental builds remove old ones.
    if (outputTracker && rel.startsWith(ASSET_DIR + '/')) outputTracker.add(dest);
  }));
}

const VENDOR_SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), 'vendor');

/** The Lit bundles the page import map points at, keyed by file name. */
export async function readLitVendor() {
  const out = {};
  await Promise.all(Object.values(LIT_VENDOR_FILES).map(async (file) => {
    const src = path.join(VENDOR_SRC, file);
    if (!await pathExists(src)) {
      throw new Error(`Missing ${path.relative(process.cwd(), src)}: run \`npm run vendor\` to bundle Lit before building.`);
    }
    out[file] = await fs.readFile(src, 'utf8');
  }));
  return out;
}

export function collectOgJobs(pagesData, { buildOptions, siteName, ogColors, outDir, toLabel }) {
  if (!buildOptions.ogImages) return [];
  const jobs = [];
  for (const [id, { meta }] of Object.entries(pagesData)) {
    if (!isOgImageEnabled(buildOptions, meta)) continue;
    const safeId = id.replace(/\//g, '--');
    jobs.push({
      title: meta.title || toLabel(id),
      siteName,
      colors: ogColors,
      outFile: path.join(outDir, 'og', `${safeId}.png`),
    });
  }
  return jobs;
}

export async function generateOgImagesForPages(jobs, { incremental = false, onOutput = null } = {}) {
  if (!jobs.length) return 0;
  const count = await generateOgImages(jobs, { incremental, onOutput });
  return count;
}

let rendererFingerprint;
async function getRendererFingerprint() {
  if (!rendererFingerprint) {
    // Pages carry build-time renders of the components (ssr.js), so their sources count too.
    const files = ['template.js', 'build.js', 'build-helpers.js', 'build-options.js', 'sidebar.js', 'config.js', 'themes.js', 'agent-docs.js', 'site-config.js', 'i18n.js', 'ssr.js',
      ...(await fs.readdir(new URL('./components/', import.meta.url))).filter((f) => f.endsWith('.js') && !f.endsWith('.test.js')).map((f) => `components/${f}`)];
    const contents = await Promise.all(files.map(file => fs.readFile(new URL(`./${file}`, import.meta.url), 'utf8')));
    rendererFingerprint = contentHash(contents.join('\0'));
  }
  return rendererFingerprint;
}

export async function writePageHtmlBatch(entries, renderPageFn, { incremental = false, context = {} } = {}) {
  const hasAnnouncement = context.config?.announcement || context.versionConfig?.list?.some(entry => entry.announcement);
  const useCache = incremental && !hasAnnouncement;
  const contextHash = useCache
    ? contentHash(serialize([await getRendererFingerprint(), renderPageFn.toString(), context]))
    : null;
  let reused = 0;
  await Promise.all(entries.map(async ([id, data]) => {
    const { destHtml, ...pageData } = data;
    const key = useCache ? contentHash(serialize([contextHash, id, pageData])) : null;
    let pageHtml = key ? await readRenderedPageCache(key) : null;
    if (pageHtml === null) {
      pageHtml = await renderPageFn(id, data);
      if (key) await writeRenderedPageCache(key, pageHtml);
    } else reused++;
    await ensureDir(path.dirname(destHtml));
    await writeFileIfChanged(destHtml, pageHtml, incremental);
  }));
  return { reused };
}

async function dependenciesMatch(dependencies, docsRoot) {
  if (!Array.isArray(dependencies)) return false;
  if (!dependencies.length) return true;
  const root = path.resolve(docsRoot, '_reusables');
  try {
    const realRoot = await fs.realpath(root);
    for (const dep of dependencies) {
      if (!dep || typeof dep.path !== 'string' || typeof dep.hash !== 'string'
        || !dep.path.startsWith(root + path.sep)) return false;
      const realTarget = await fs.realpath(dep.path);
      if (!realTarget.startsWith(realRoot + path.sep)) return false;
      if (contentHash(await fs.readFile(dep.path, 'utf8')) !== dep.hash) return false;
    }
    return true;
  } catch (error) {
    if (['ENOENT', 'ENOTDIR', 'ELOOP'].includes(error.code)) return false;
    throw error;
  }
}

let parserFingerprintPromise;
function getParserFingerprint() {
  if (!parserFingerprintPromise) {
    parserFingerprintPromise = (async () => {
      const files = ['markdown.js', 'preprocess.js', 'frontmatter.js', 'unified.js', 'mdx-bridge.js', 'asciidoc-table.js', 'highlighter.js'];
      const plugins = await fs.readdir(new URL('./plugins/', import.meta.url));
      files.push(...plugins.filter(file => file.endsWith('.js')).sort().map(file => `plugins/${file}`));
      const contents = await Promise.all(files.map(file => fs.readFile(new URL(`./${file}`, import.meta.url), 'utf8')));
      return contentHash(contents.join('\0'));
    })();
  }
  return parserFingerprintPromise;
}

export async function parsePageWithCache({ id, mdPath, raw, parseOpts, incremental }) {
  if (incremental && !parseOpts.readFile && !parseOpts.pathExists && parseOpts.strictFsSafety !== false && !parseOpts.onDependencyRead) {
    const key = pageCacheKey({
      raw,
      docsRoot: parseOpts.docsRoot,
      pagePath: parseOpts.pagePath,
      globalAttributes: parseOpts.globalAttributes,
      versionSlug: parseOpts.versionSlug,
      parserFingerprint: (await getParserFingerprint()) + pythonApiFingerprint(),
    });
    const cached = await readPageCache(key);
    if (cached?.cacheVersion === 1 && cached.meta && typeof cached.meta === 'object'
      && typeof cached.html === 'string' && typeof cached.preprocessedMarkdown === 'string'
      && await dependenciesMatch(cached.dependencies, parseOpts.docsRoot)) {
      return { id, meta: cached.meta, html: cached.html, preprocessedMarkdown: cached.preprocessedMarkdown };
    }
    const snapshots = new Map();
    const parsed = await parseDoc(raw, {
      ...parseOpts,
      onDependencyRead(file, content) {
        const hash = contentHash(content);
        if (snapshots.has(file) && snapshots.get(file) !== hash) snapshots.set(file, null);
        else if (!snapshots.has(file)) snapshots.set(file, hash);
      },
    });
    if ([...snapshots.values()].every(Boolean)) {
      await writePageCache(key, {
        cacheVersion: 1,
        dependencies: [...snapshots].map(([file, hash]) => ({ path: file, hash })),
        meta: parsed.meta,
        html: parsed.html,
        preprocessedMarkdown: parsed.preprocessedMarkdown,
      });
    }
    return { id, ...parsed };
  }
  const parsed = await parseDoc(raw, parseOpts);
  return { id, ...parsed };
}

export function getOgImagePath(buildOptions, meta, id) {
  if (!isOgImageEnabled(buildOptions, meta)) return null;
  const safeId = id.replace(/\//g, '--');
  return `og/${safeId}.png`;
}

export { ogColorsFromTheme };
