import path from 'path';
import { mapLimit, DEFAULT_LIMIT } from './concurrency.js';
import { prefillHighlights } from './highlight-prefill.js';
import { writeObjectsInv } from './api-python/site.js';
import fs from 'node:fs/promises';
import { buildLlmsFiles, getLlmsLimits, FULL_TRUNCATED_MARKER } from './llms-index.js';
import { translateCssHooks } from './css-hooks.js';
import { pathExists, ensureDir, emptyDir, writeFileIfChanged, copyFileIfChanged } from './fs-helpers.js';
import pc from './term-colors.js';
import { fileURLToPath } from 'url';
import { loadConfig, getAllPageIds, getVersionConfig, getOpenAPIConfig, getVersionNavigation, getChangedDocs, gitReadFile } from './config.js';
import { parseDoc } from './markdown.js';
import { sidebarLabel } from './sidebar.js';
import { writeUpdateFeeds } from './changelog.js';
import { hasTabs, tabIdForPage, tabLandingId, walkPages, pageNavMeta, isNoindexMeta, isSearchableMeta, collectHiddenIds } from './navigation.js';
import { pageClientInfo, withApiTab } from './nav-chrome.js';
import { assetCacheVercelHeaders, assetCacheHeadersBlock } from './asset-cache.js';
import { prerenderComponents, ssrAvailable } from './ssr.js';
import { renderShell, renderPage, buildOfflineThemeInitFile, buildOfflineAppFile, isEsbuildAvailable, LIT_VENDOR_FILES, ASSET_DIR, setPrerender } from './template.js';
import * as yaml from 'js-yaml';
import { skillsEnabled, writeSiteSkills, SKILLS_INDEX_PATH, SKILL_MD_PATH } from './site-skills.js';
import { resolveSiteTheme } from './themes.js';
import { resolvePdfOptions, buildPdfManifest, getChapterManifest, generatePdfs } from './pdf.js';
import {
  buildAgentDirectiveMarkdown,
  buildMarkdownPattern,
  contentSignalValue,
  agentDiscoveryHeaders,
  getAgentBaseUrl,
  getLlmsTxtUrl,
  getMarkdownUrl,
  getVersionPathPrefix,
  prependAgentDirectiveToMarkdown,
} from './agent-docs.js';
import { normalizeBasePath, withBasePath, logoFiles, monogramSvg, monogramAccent } from './site-config.js';
import { collectRedirects, writeRedirectArtifacts, redirectStubHtml } from './redirects.js';
import { writeFeeds } from './feeds.js';
import { shutdownOgImagePool } from './og-image.js';
import { buildSearchEntries } from './search-index.js';
import { getI18nConfig, discoverTranslations, localeDocsDir, getSidebarForLocale, discoverLocales, localeUrlPrefix } from './i18n.js';
import { loadHooks } from './hooks.js';
import { PREFERS_MARKDOWN_SRC } from './negotiation.js';
import { extractCodeExamples } from './mcp/code-examples.js';
import { buildDocsPrompts } from './mcp/prompts.js';
import { pagesUseMath, writeKatexAssets } from './math.js';
import { parsePages } from './parse-pool.js';
import { resolveBuildOptions } from './build-options.js';
import { contentHash, readGeneratorCache, writeGeneratorCache } from './build-cache.js';
import { createOutputTracker } from './build-output.js';
import { serialize } from 'node:v8';
import {
  createBuildProfiler,
  loadOpenApiIfNeeded,
  buildSharedAssets,
  writeSharedAssets,
  writeSharedFiles,
  collectOgJobs,
  generateOgImagesForPages,
  writePageHtmlBatch,
  parsePageWithCache,
  getOgImagePath,
  ogColorsFromTheme,
} from './build-helpers.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function preparePdfManifest(config, pagesData, pdfOptions) {
  if (!pdfOptions.enabled) return null;
  const { chapters, pageToChapter } = getChapterManifest(config, pagesData, pdfOptions);
  return buildPdfManifest({ options: pdfOptions, chapters, pageToChapter, pagesData });
}

function buildTitleMap(pagesData) {
  const map = {};
  for (const [id, { meta }] of Object.entries(pagesData)) {
    const label = sidebarLabel(meta);
    if (label) map[id] = label;
  }
  return map;
}

/** Sidebar-relevant frontmatter (icon, badge, availability, hidden) per page id. */
function buildNavMeta(pagesData) {
  const map = {};
  for (const [id, { meta }] of Object.entries(pagesData)) {
    const m = pageNavMeta(meta);
    if (Object.keys(m).length) map[id] = m;
  }
  return map;
}

/** Ids that are built and linkable but kept out of the sidebar, search, llms.txt and the sitemap. */
function indexExcludedIds(config, pagesData) {
  const out = collectHiddenIds(config.sidebar);
  for (const [id, { meta }] of Object.entries(pagesData)) if (isNoindexMeta(meta)) out.add(id);
  return out;
}

/** First page that should be the site's entry point: a visible page, falling back to any page. */
function firstVisibleId(config, pagesData) {
  // Sidebar order, not pagesData key order: locale builds fill pagesData from
  // Promise.all, so its keys follow whichever page finished parsing first.
  const ordered = Array.isArray(config.sidebar) ? getAllPageIds(config).filter((id) => pagesData[id]) : [];
  const ids = [...new Set([...ordered, ...Object.keys(pagesData)])];
  const hidden = indexExcludedIds(config, pagesData);
  if (hasTabs(config)) {
    for (const tab of config.tabs) {
      const landing = tabLandingId(tab, hidden);
      if (landing && pagesData[landing]) return landing;
    }
  }
  return ids.find((id) => !hidden.has(id)) || ids[0];
}

/**
 * The index.html of a site, version or locale root. It redirects to the first page
 * instead of duplicating it: a copy would carry the first page's canonical while
 * the URL is "/", and its relative content links were written for the page's own
 * folder, so they 404 from the root. `urlPrefix` is basePath + locale + version.
 */
async function writeRootIndexStub({ dir, firstId, urlPrefix = '', config, outputTracker = null, pageIds = null }) {
  // A page named `index` is already written to <dir>/index.html. A stub there would
  // replace it with a redirect to /index, which hosts serve as index.html: a loop.
  if (pageIds && pageIds.includes('index')) return;
  const to = `${urlPrefix}/${firstId}`;
  const baseUrl = (config.url || '').replace(/\/$/, '');
  const dest = path.join(dir, 'index.html');
  await writeFileIfChanged(dest, redirectStubHtml(to, {
    canonical: baseUrl ? `${baseUrl}${to}` : to,
    fileHref: `${firstId}.html`,
  }), true);
  if (outputTracker) outputTracker.add(dest);
}

function getRuntimeAttributes(config, version = null, branch = null) {
  const attrs = { ...(config.attributes || {}) };
  attrs.DOCSLIT_VERSION = version || 'unversioned';
  attrs.DOCSLIT_BRANCH = branch || 'working-tree';
  return attrs;
}

const AGENT_RENDITION_MAX_BYTES = 1024 * 1024;
const FRONTMATTER_BLOCK = /^---\n([\s\S]*?)\n---\n?/;

/**
 * Body of a docs/<id>.agent.md file: the page body for agents (dist/<id>.md and llms-full.txt).
 * Used as written, minus its own frontmatter. Returns null (with a warning) over 1 MiB.
 */
function parseAgentRendition(raw, file) {
  if (typeof raw !== 'string') return null;
  if (Buffer.byteLength(raw) > AGENT_RENDITION_MAX_BYTES) {
    warnPage({ file, message: 'Agent rendition is over 1 MiB and was ignored' });
    return null;
  }
  const normalized = raw.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  const m = normalized.match(FRONTMATTER_BLOCK);
  return m ? normalized.slice(m[0].length) : normalized;
}

async function readAgentRendition(docsDir, id) {
  const file = path.join(docsDir, `${id}.agent.md`);
  if (!await pathExists(file)) return null;
  return parseAgentRendition(await fs.readFile(file, 'utf8'), file);
}

function buildPageMarkdown(content, config, id, version, llmsEnabled, agentFrontmatter, agentBody, withDirective = true) {
  if (agentBody != null) {
    const fm = content.match(FRONTMATTER_BLOCK);
    content = (fm ? fm[0] : '') + agentBody;
  }
  if (agentFrontmatter) content = withAgentFrontmatter(content, agentFrontmatter);
  return withDirective ? prependAgentDirectiveToMarkdown(content, buildAgentDirectiveMarkdown(config, id, version, llmsEnabled)) : content;
}

/**
 * Writes dist/<id>.md. With `agentBody` (from docs/<id>.agent.md) the file carries that body
 * instead of the derived Markdown. `pageData.searchMarkdown` always holds the derived human
 * Markdown without the agent directive, for the site search index.
 */
async function writePageMarkdown(destMd, content, config, id, version = null, llmsEnabled = true, incremental = false, agentFrontmatter = null, agentBody = null, pageData = null) {
  await ensureDir(path.dirname(destMd));
  const markdown = buildPageMarkdown(content, config, id, version, llmsEnabled, agentFrontmatter, agentBody);
  if (pageData) pageData.searchMarkdown = buildPageMarkdown(content, config, id, version, llmsEnabled, agentFrontmatter, null, false);
  await writeFileIfChanged(destMd, markdown, incremental);
  return markdown;
}

/**
 * Opt-in (agents.markdownFrontmatter): fields for the frontmatter of a page's .md copy.
 * Returns null when the option is off, so default builds do no extra work (no git reads).
 * `withDate` is false for versions built from other git branches: the working-tree
 * date would be wrong for them.
 */
async function buildAgentFrontmatter({ config, id, meta, version = null, locale = null, untranslated = false, sourcePath = null, cwd, cache, withDate = true }) {
  if (!config.agents?.markdownFrontmatter) return null;
  const fm = { title: meta.title || toLabel(id) };
  const description = meta.description || meta.desc;
  if (description) fm.description = description;
  if (config.url) {
    // Same prefix order as the canonical in renderPage: basePath, locale, version.
    const localePrefix = locale && !untranslated ? `/${locale}` : '';
    fm.url = `${config.url.replace(/\/$/, '')}${normalizeBasePath(config.basePath)}${localePrefix}${version ? `/${version}` : ''}/${id}`;
  }
  if (withDate) {
    const { getFileLastmod } = await import('./git-dates.js');
    fm.updated = await getFileLastmod(cwd, sourcePath || path.join('docs', `${id}.md`), cache);
  }
  return fm;
}

function withAgentFrontmatter(content, generated) {
  const m = content.match(/^---\n([\s\S]*?)\n---\n?/);
  let authored = {};
  if (m) {
    try { authored = yaml.load(m[1]) || {}; } catch { return content; }
    if (typeof authored !== 'object' || Array.isArray(authored)) return content;
  }
  const body = m ? content.slice(m[0].length) : content;
  const { title, description, ...forced } = generated;
  const data = { ...authored };
  if (data.title == null) data.title = title;
  if (description && data.description == null) data.description = description;
  Object.assign(data, forced);
  data.tokens = Math.ceil(body.trim().length / 4);
  return `---\n${yaml.dump(data, { lineWidth: -1 })}---\n${body}`;
}

function _formatBytes(b) {
  if (b < 1024) return b + ' B';
  if (b < 1024 * 1024) return (b / 1024).toFixed(0) + ' KB';
  return (b / 1024 / 1024).toFixed(1) + ' MB';
}

function _pageFileName(id) {
  return id.replace(/\//g, '--') + '.js';
}

function _writePageJs(outDir, id, data) {
  // data: { meta, html, nav } — `nav` carries the page's tab/layout switches for the offline runtime.
  const file = path.join(outDir, 'pages', _pageFileName(id));
  const js = `(window.__DOCSLIT_PAGES__=window.__DOCSLIT_PAGES__||{})[${JSON.stringify(id)}]=${JSON.stringify(data)};`;
  return ensureDir(path.dirname(file)).then(() => fs.writeFile(file, js));
}

/** Build-time page warning (e.g. invalid TeX). Printed, never fatal. */
function warnPage({ file, line, message }) {
  const where = file ? `${path.isAbsolute(file) ? path.relative(process.cwd(), file) : file}${line ? `:${line}` : ''}` : '';
  console.log(`  ${pc.yellow('⚠')} ${where ? `${where}  ` : ''}${message}`);
}

// Copy configured logo/favicon/css to the same relative path the HTML references
// (dev serves them from the project root, so "assets/logo.png" -> /assets/logo.png).
function _assetDest(p) {
  const rel = path.posix.normalize(String(p).replace(/\\/g, '/').replace(/^\/+/, ''));
  return rel.startsWith('..') ? path.basename(rel) : rel;
}

async function copyVersionFavicon(config, outDir, versionDir, incremental, outputTracker) {
  const favicon = config.favicon;
  if (favicon && /^https?:\/\//i.test(String(favicon))) return;
  const relativePath = favicon ? _assetDest(favicon) : 'favicon.svg';
  const source = path.join(outDir, relativePath);
  if (!await pathExists(source)) return;
  const destination = path.join(versionDir, relativePath);
  await ensureDir(path.dirname(destination));
  await copyFileIfChanged(source, destination, incremental);
  outputTracker.add(destination);
}

function _writeSearchIndexJs(outDir, searchIndex) {
  const js = `window.__DOCSLIT_SEARCH_INDEX__=${JSON.stringify(searchIndex)};`;
  // Offline pages load FlexSearch as a classic script (modules can't load on file://).
  const iife = path.join(__dirname, 'vendor', 'flexsearch.iife.js');
  return Promise.all([
    fs.writeFile(path.join(outDir, 'search-index.js'), js),
    pathExists(iife).then(ok => ok && fs.copyFile(iife, path.join(outDir, 'flexsearch.iife.js'))),
  ]);
}


async function _loadVendorData() {
  const vendorDir = path.join(__dirname, 'vendor');
  const data = {};
  await Promise.all(Object.entries(LIT_VENDOR_FILES).map(async ([key, file]) => {
    data[key] = await fs.readFile(path.join(vendorDir, file), 'utf8');
  }));
  return data;
}

export async function build({
  out = 'dist',
  offline = false,
  minify = true,
  pdf = false,
  noPdf = false,
  pdfDir = null,
  incremental = false,
  ogImages = false,
  noOgImages = false,
  noSearchIndex = false,
  noLlmsTxt = false,
  noMcp = false,
  noSitemap = false,
  profile = false,
  verbose = false,
  displayCwd = process.cwd(),
} = {}) {
  const t0 = performance.now();
  const cwd = process.cwd();
  const config = await loadConfig(cwd);
  const buildOptions = resolveBuildOptions(config, {
    offline, minify, incremental, ogImages, noOgImages, noSearchIndex, noLlmsTxt, noMcp, noSitemap, profile, verbose,
  });
  const profiler = createBuildProfiler(buildOptions.profile);
  const siteTheme = await resolveSiteTheme(config, cwd);
  const outDir = path.resolve(cwd, out);
  const outputTracker = createOutputTracker(outDir);
  outputTracker.protect(path.join(outDir, 'index.html'));
  const versionConfig = getVersionConfig(config);
  const pdfOptions = resolvePdfOptions(config, { pdf, noPdf, pdfDir });
  const hooks = await loadHooks(cwd);
  const basePath = normalizeBasePath(config.basePath);

  const modeLabel = buildOptions.offline ? ' (offline mode)' : '';
  const minifyLabel = buildOptions.minify ? '' : ' (unminified)';
  const pdfLabel = pdfOptions.enabled ? ' + PDF' : '';
  console.log(`\n  ${pc.bold('DocsLit')} building static site${modeLabel}${minifyLabel}${pdfLabel}...\n`);

  if (hooks.file) {
    console.log(`  ${pc.green('✓')} Loaded hooks from ${path.basename(hooks.file)}`);
  }

  // Render presentational components into the page HTML (src/ssr.js). Offline sites load their
  // pages through innerHTML from page scripts, so they keep rendering in the browser.
  const prerenderWarned = new Set();
  setPrerender(!buildOptions.offline && config.build?.prerender !== false && ssrAvailable()
    ? (html, id) => prerenderComponents(html, {
      onError: (tag, e) => {
        if (prerenderWarned.has(tag)) return;
        prerenderWarned.add(tag);
        console.warn(`  ${pc.yellow('⚠')} ${tag} on ${id} renders in the browser instead (${e.message})`);
      },
    })
    : null);

  if (pdfOptions.enabled && buildOptions.offline) {
    console.log(`  ${pc.yellow('⚠')} PDF generation skipped in offline mode (use a standard build with --pdf)\n`);
    pdfOptions.enabled = false;
  }

  if (buildOptions.minify && !isEsbuildAvailable()) {
    console.log(`  ${pc.yellow('⚠')} esbuild not found — output unminified; install esbuild or use --no-minify\n`);
  }

  if (!buildOptions.incremental) {
    await emptyDir(outDir);
  } else {
    await ensureDir(outDir);
    console.log(`  ${pc.dim('○')} Incremental build — preserving existing dist output`);
    const ogOptedOut = noOgImages || config.build?.ogImages === false || config.ogImage === false;
    if (!offline && (ogOptedOut || !buildOptions.searchIndex || !buildOptions.llmsTxt || !buildOptions.mcp || !buildOptions.sitemap)) {
      console.log(`  ${pc.yellow('⚠')} Untracked previously generated optional files may remain; use a clean build to remove them`);
    }
  }

  // Copy user components (shared across versions)
  const componentsDir = path.join(cwd, 'components');
  if (await pathExists(componentsDir)) {
    const entries = await fs.readdir(componentsDir);
    if (entries.length) {
      await fs.cp(componentsDir, path.join(outDir, 'components'), { recursive: true, verbatimSymlinks: true });
      outputTracker.protectDirectory(path.join(outDir, 'components'));
      console.log(`  ${pc.green('✓')} Copied components/`);
    }
  }

  // Generated monogram favicon when none is configured or detected
  if (!config.favicon) {
    await writeFileIfChanged(path.join(outDir, 'favicon.svg'), monogramSvg(config.name, monogramAccent(siteTheme)), buildOptions.incremental);
    outputTracker.protect(path.join(outDir, 'favicon.svg'));
    console.log(`  ${pc.green('✓')} Generated favicon.svg`);
  }

  // Copy custom favicon if configured
  if (config.favicon) {
    const faviconFile = path.resolve(cwd, config.favicon);
    if (await pathExists(faviconFile)) {
      await ensureDir(path.dirname(path.join(outDir, _assetDest(config.favicon))));
      await copyFileIfChanged(faviconFile, path.join(outDir, _assetDest(config.favicon)), buildOptions.incremental);
      outputTracker.protect(path.join(outDir, _assetDest(config.favicon)));
      console.log(`  ${pc.green('✓')} Copied custom favicon ${config.favicon}`);
    }
  }

  // Copy custom CSS if configured
  if (config.css) {
    const cssFile = path.resolve(cwd, config.css);
    if (await pathExists(cssFile)) {
      await ensureDir(path.dirname(path.join(outDir, _assetDest(config.css))));
      const cssDest = path.join(outDir, _assetDest(config.css));
      if (config.cssHooks === false) await copyFileIfChanged(cssFile, cssDest, buildOptions.incremental);
      else {
        const hookWarnings = [];
        await writeFileIfChanged(cssDest, translateCssHooks(await fs.readFile(cssFile, 'utf8'), undefined, hookWarnings), buildOptions.incremental);
        for (const w of new Set(hookWarnings)) console.log(`  ${pc.yellow('⚠')} ${config.css}: ${w}`);
      }
      outputTracker.protect(cssDest);
      console.log(`  ${pc.green('✓')} Copied custom CSS ${config.css}`);
    }
  }

  for (const logo of logoFiles(config)) {
    const logoFile = path.resolve(cwd, logo);
    if (await pathExists(logoFile)) {
      await ensureDir(path.dirname(path.join(outDir, _assetDest(logo))));
      await copyFileIfChanged(logoFile, path.join(outDir, _assetDest(logo)), buildOptions.incremental);
      outputTracker.protect(path.join(outDir, _assetDest(logo)));
      console.log(`  ${pc.green('✓')} Copied logo ${logo}`);
    } else {
      console.log(`  ${pc.yellow('⚠')} Logo file not found: ${logo}`);
    }
  }

  // Copy FlexSearch vendor bundle (ESM, loaded via import() by online builds).
  // Offline builds load flexsearch.iife.js instead (see _writeSearchIndexJs), and
  // versioned builds load the copy inside <version>/ (the search base is the version
  // dir), so a root copy would be dead weight in both.
  const flexSearchSrc = path.join(__dirname, 'vendor', 'flexsearch.js');
  if (buildOptions.searchIndex && !versionConfig && await pathExists(flexSearchSrc)) {
    await copyFileIfChanged(flexSearchSrc, path.join(outDir, 'flexsearch.js'), buildOptions.incremental);
    outputTracker.protect(path.join(outDir, 'flexsearch.js'));
    outputTracker.add(path.join(outDir, 'flexsearch.js'));
  }

  // Copy docs media (images) preserving relative paths
  await copyDocsMedia(path.join(cwd, 'docs'), outDir, { incremental: buildOptions.incremental, outputTracker });

  if (versionConfig) {
    await buildVersioned({ config, versionConfig, cwd, outDir, out, buildOptions, pdfOptions, siteTheme, hooks, basePath, profiler, outputTracker });
  } else {
    await buildSingle({ config, cwd, outDir, out, buildOptions, pdfOptions, siteTheme, hooks, basePath, profiler, outputTracker });
  }

  if (!offline) await writeAssetCacheHeaders(outDir, basePath);
  setPrerender(null);

  await shutdownOgImagePool();
  profiler.start('cleanup');
  await outputTracker.finish(buildOptions.incremental);
  profiler.end('cleanup');

  const shownOut = path.relative(displayCwd, outDir) || '.';
  const sizeKb = await getDirSize(outDir);
  const elapsed = ((performance.now() - t0) / 1000).toFixed(1);
  profiler.log();
  console.log(`\n  ${pc.bold('Done!')} Output: ${pc.cyan(shownOut)}/ (${sizeKb} KB) in ${pc.green(elapsed + 's')}\n`);
  if (buildOptions.offline) {
    console.log(`  Serve locally:  ${pc.cyan(`npx serve ${shownOut}`)}  ${pc.dim('or')}  ${pc.cyan(`open ${shownOut}/index.html`)}`);
    console.log(`  ${pc.dim('Self-contained — no internet connection required')}\n`);
  } else {
    console.log(`  Serve locally:  ${pc.cyan(`npx serve ${shownOut}`)}`);
    console.log(`  Deploy to:      GitHub Pages, Vercel, Netlify, S3, or any static host\n`);
  }
}

/** Highlight the pages' code blocks in worker threads before the (single-threaded) parse. */
async function prefillPageHighlights(cwd, ids, profiler) {
  profiler.start('highlight');
  try {
    const sources = await mapLimit(ids, DEFAULT_LIMIT, async (id) => {
      try { return await fs.readFile(path.join(cwd, 'docs', `${id}.md`), 'utf8'); } catch { return ''; }
    });
    return (await prefillHighlights(sources)).entries;
  } catch { /* best effort: the parse highlights anything missing */ } finally {
    profiler.end('highlight');
  }
  return [];
}

/**
 * Parse the pages `ids` of the current docs/ folder, in worker threads for large sites
 * (src/parse-pool.js). Missing files come back as { id, notFound: true }.
 */
async function parseSitePages({ config, cwd, ids, incremental, profiler, parseOpts }) {
  const docsRoot = path.join(cwd, 'docs');
  const sources = await mapLimit(ids, DEFAULT_LIMIT, async (id) => {
    const mdPath = path.join(docsRoot, `${id}.md`);
    if (!await pathExists(mdPath)) return null;
    return { id, mdPath, raw: await fs.readFile(mdPath, 'utf8'), parseOpts: { ...parseOpts, docsRoot, pagePath: mdPath } };
  });
  const jobs = sources.filter(Boolean);
  const highlights = await prefillPageHighlights(cwd, ids, profiler);
  profiler.start('parse');
  const parsed = await parsePages(jobs, { config, cwd, incremental, onWarning: warnPage, highlights });
  profiler.end('parse');
  let j = 0;
  return sources.map((src, i) => (src ? parsed[j++] : { id: ids[i], notFound: true }));
}

async function buildSingle({ config, cwd, outDir, out, buildOptions, pdfOptions, siteTheme, hooks, basePath, profiler, outputTracker }) {
  const { offline, minify, incremental } = buildOptions;
  const mdDateCache = {}; // shared git-date cache for agents.markdownFrontmatter
  const pageIds = getAllPageIds(config);
  const pagesData = {};
  const draftPageIds = [];
  let built = 0, drafts = 0, failed = 0;

  profiler.start('openapi');
  const { specData, apiMeta, resolveSpecRefs, buildApiPageMarkdown, error: openApiError } = await loadOpenApiIfNeeded(config, cwd);
  profiler.end('openapi');
  if (openApiError) {
    console.log(`  ${pc.yellow('⚠')} Failed to load OpenAPI spec: ${openApiError.message}`);
  } else if (specData) {
    console.log(`  ${pc.green('✓')} Loaded OpenAPI spec (${specData.length} endpoints)`);
  }

  if (specData) {
    for (const ep of specData) {
      if (!ep.operationId) continue;
      const slug = ep.operationId.replace(/([a-z])([A-Z])/g, '$1-$2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1-$2').toLowerCase();
      const apiId = `api/${slug}`;
      if (!pageIds.includes(apiId)) pageIds.push(apiId);
    }
  }

  const parseResults = await parseSitePages({
    config, cwd, ids: pageIds, incremental, profiler,
    parseOpts: { globalAttributes: getRuntimeAttributes(config) },
  });

  for (const result of parseResults) {
    if (result.notFound) {
      console.log(`  ${pc.yellow('!')} Skipped ${result.id}.md — file not found`);
      failed++;
      continue;
    }

    let { id, meta, html, preprocessedMarkdown } = result;

    if (meta.draft === true) {
      draftPageIds.push(id);
      drafts++;
      console.log(`  ${pc.dim('○')} Skipped ${id} — draft`);
      continue;
    }

    if (specData && resolveSpecRefs) {
      html = resolveSpecRefs(html, specData);
    }

    // Apply transformPage hook
    if (hooks.transformPage) {
      try {
        html = await hooks.transformPage({ id, meta, html }) || html;
      } catch (e) {
        console.log(`  ${pc.yellow('⚠')} transformPage hook failed for ${id}: ${e.message}`);
      }
    }

    const isApiPage = id.startsWith('api/') || meta.layout === 'api';
    pagesData[id] = { meta, html, isApiPage, preprocessedMarkdown };
    if (!offline) {
      const destMd = path.join(outDir, `${id}.md`);
      const mdContent = isApiPage && specData && buildApiPageMarkdown
        ? buildApiPageMarkdown(preprocessedMarkdown, specData)
        : preprocessedMarkdown;
      pagesData[id].outputMarkdown = await writePageMarkdown(destMd, mdContent, config, id, null, buildOptions.llmsTxt, incremental,
        await buildAgentFrontmatter({ config, id, meta, cwd, cache: mdDateCache }),
        await readAgentRendition(path.join(cwd, 'docs'), id), pagesData[id]);
      outputTracker.add(destMd);
    }
    built++;
  }

  const skippedNote = failed ? pc.yellow(` (${failed} skipped)`) : '';
  const draftNote = drafts ? pc.dim(` (${drafts} draft${drafts !== 1 ? 's' : ''} hidden)`) : '';
  const titleMap = buildTitleMap(pagesData);
  const navMeta = buildNavMeta(pagesData);
  const navConfig = withApiTab(config, !!specData);
  const pdfManifest = !offline ? preparePdfManifest(config, pagesData, pdfOptions) : null;
  const ogColors = ogColorsFromTheme(siteTheme);
  const siteName = config.name || 'Documentation';

  if (pagesUseMath(pagesData)) await writeKatexAssets(outDir);
  if (offline) {
    const vendorData = await _loadVendorData();
    const searchIndex = buildSearchIndex(config, pagesData);
    const indexHtml = await renderShell({ config, siteTheme, mode: 'static', out, offline: true, draftPageIds, minify, specData, apiMeta, vendorData, titleMap, navMeta });
    await Promise.all([
      fs.writeFile(path.join(outDir, 'index.html'), indexHtml),
      _writeSearchIndexJs(outDir, searchIndex),
      ...Object.entries(pagesData).map(([id, { meta, html }]) => _writePageJs(outDir, id, { meta, html, nav: pageClientInfo(navConfig, id, meta) })),
    ]);
    outputTracker.add(path.join(outDir, 'search-index.js'));
    for (const id of Object.keys(pagesData)) outputTracker.add(path.join(outDir, 'pages', _pageFileName(id)));
    console.log(`  ${pc.green('✓')} Built ${built} page${built !== 1 ? 's' : ''} (offline)${draftNote}${skippedNote}`);
  } else {
    profiler.start('minify');
    await writeSharedAssets(outDir, { minify, siteTheme, incremental }, outputTracker);
    profiler.end('minify');

    const publishedIds = Object.keys(pagesData);
    const hasRegularDocs = (config.sidebar || []).length > 0;
    const isHybrid = specData && hasRegularDocs;

    profiler.start('og');
    const ogJobs = collectOgJobs(pagesData, { buildOptions, siteName, ogColors, outDir, toLabel });
    const ogCount = await generateOgImagesForPages(ogJobs, { incremental, onOutput: file => outputTracker.add(file) });
    profiler.end('og');
    if (ogCount) {
      console.log(`  ${pc.green('✓')} Generated ${ogCount} OG image${ogCount !== 1 ? 's' : ''}`);
    }

    profiler.start('html');
    const translations = await discoverTranslations(cwd, getI18nConfig(config));
    const { reused } = await writePageHtmlBatch(
      Object.entries(pagesData).map(([id, { meta, html, isApiPage }]) => [
        id,
        { meta, html, isApiPage, translated: [...(translations.get(id) || [])].sort(), destHtml: path.join(outDir, `${id}.html`) },
      ]),
      async (id, { meta, html, isApiPage }) => renderPage({
        config, siteTheme, id, meta, html, draftPageIds,
        specData: (isApiPage || isHybrid) ? specData : null,
        apiMeta: (isApiPage || isHybrid) ? apiMeta : null,
        pdfManifest,
        translations,
        ogImagePath: getOgImagePath(buildOptions, meta, id),
        titleMap,
        navMeta,
        searchEnabled: buildOptions.searchIndex,
        llmsEnabled: buildOptions.llmsTxt,
      }),
      { incremental, context: { config, siteTheme, draftPageIds, specData, apiMeta, pdfManifest, titleMap, buildOptions, isHybrid } },
    );
    profiler.end('html');
    for (const id of publishedIds) if (id !== 'index') outputTracker.add(path.join(outDir, `${id}.html`));
    for (const file of await writeUpdateFeeds({ pagesData, config, outDir, urlPrefix: basePath })) outputTracker.add(file);
    if (reused) console.log(`  ${pc.dim('○')} Reused ${reused} cached page${reused !== 1 ? 's' : ''}`);

    if (publishedIds.length) {
      await writeRootIndexStub({ dir: outDir, firstId: firstVisibleId(config, pagesData), urlPrefix: basePath, config, outputTracker, pageIds: Object.keys(pagesData) });
    }

    console.log(`  ${pc.green('✓')} Built ${built} page${built !== 1 ? 's' : ''} + shared assets${draftNote}${skippedNote}`);
    if (buildOptions.llmsTxt || buildOptions.searchIndex) {
      profiler.start('llms');
      const llmsFiles = await generateLlmsTxt({ config, pagesData, outDir, buildOptions, changesMd: !!(buildOptions.sitemap && config.url), skillMd: skillsEnabled(config) });
      const invCount = await writeObjectsInv(outDir, { project: config.name || 'Documentation' });
      if (invCount) console.log(`  ${pc.green('✓')} Generated objects.inv (${invCount} Python objects)`);
      for (const file of llmsFiles) outputTracker.add(file);
      profiler.end('llms');
    }
  }

  if (!offline) {
    if (buildOptions.sitemap && config.url) {
      profiler.start('seo');
      const { getPageLastmods } = await import('./git-dates.js');
      const lastmods = await getPageLastmods(cwd, pagesData);
      await generateRobotsTxt({ config, outDir, buildOptions });
      await generateSitemap({ config, pagesData, outDir, lastmods, buildOptions });
      await generateChangesMd({ config, pagesData, outDir, lastmods, incremental });
      outputTracker.add(path.join(outDir, 'changes.md'));
      outputTracker.add(path.join(outDir, 'robots.txt'));
      outputTracker.add(path.join(outDir, 'sitemap.xml'));
      profiler.end('seo');
    }
    await generateMarkdownMiddleware({ pageIds: Object.keys(pagesData), outDir, cwd, basePath, incremental, config, llmsTxt: buildOptions.llmsTxt !== false, skills: skillsEnabled(config) });
    if (skillsEnabled(config)) {
      const { files } = await writeSiteSkills({ config, cwd, outDir, incremental, changesMd: !!(buildOptions.sitemap && config.url) });
      for (const file of files) outputTracker.add(file);
    }
    if (buildOptions.mcp) {
      await generateAgentJson({ config, pageIds: Object.keys(pagesData), pagesData, outDir, buildOptions, changesMd: !!(buildOptions.sitemap && config.url), skills: skillsEnabled(config) });
      await generateMcpServer({ config, pagesData, outDir, buildOptions });
      outputTracker.add(path.join(outDir, '.well-known', 'agent.json'));
      outputTracker.add(path.join(outDir, 'mcp-server.js'));
    }

    // Redirects
    const redirects = collectRedirects(config, pagesData, basePath, warnPage);
    if (redirects.length) {
      const { stubs, patternCount, ownsRedirects } = await writeRedirectArtifacts({ redirects, outDir, basePath, incremental });
      if (ownsRedirects) outputTracker.add(path.join(outDir, '_redirects'));
      for (const { from, pattern } of redirects) {
        if (!pattern && from !== '/') outputTracker.add(path.join(outDir, from.replace(/^\//, '') + '.html'));
      }
      console.log(`  ${pc.green('✓')} Generated ${stubs} redirect stub${stubs !== 1 ? 's' : ''}`);
      if (patternCount) console.log(`  ${pc.dim('○')} ${patternCount} pattern redirect${patternCount !== 1 ? 's' : ''} need a host that reads _redirects or vercel.json (Netlify, Cloudflare Pages, Vercel); GitHub Pages ignores them`);
    }

    // RSS/Atom feeds
    const wroteFeeds = await writeFeeds({ config, pagesData, outDir, basePath });
    if (wroteFeeds) {
      console.log(`  ${pc.green('✓')} Generated rss.xml + atom.xml`);
    }
  }

  if (pdfOptions.enabled && !offline) {
    await generatePdfs({ outDir, config, pagesData, pdfOptions });
  }

  // i18n: build non-default locale pages
  const i18n = getI18nConfig(config);
  if (i18n.enabled && !offline) {
    const locales = await discoverLocales(cwd, i18n);
    for (const locale of locales) {
      if (locale === i18n.defaultLocale) continue;
      await buildLocalePages({ config, cwd, outDir, locale, i18n, siteTheme, buildOptions, hooks, basePath, specData, apiMeta, draftPageIds, pdfManifest, resolveSpecRefs, outputTracker });
    }
  }

  // onBuildEnd hook
  if (hooks.onBuildEnd) {
    try {
      await hooks.onBuildEnd({ outDir, pages: pagesData, config });
    } catch (e) {
      console.log(`  ${pc.yellow('⚠')} onBuildEnd hook failed: ${e.message}`);
    }
  }
}

async function buildVersioned({ config, versionConfig, cwd, outDir, out, buildOptions, pdfOptions, siteTheme, hooks, basePath, profiler, outputTracker }) {
  const { offline, minify, incremental } = buildOptions;
  const mdDateCache = {}; // shared git-date cache for agents.markdownFrontmatter
  const defaultVersion = versionConfig.default;
  const defaultEntry = versionConfig.list.find(v => v.version === defaultVersion);
  const defaultBranch = defaultEntry?.branch || 'main';

  console.log(`  ${pc.bold('Versions:')} ${versionConfig.list.map(v => v.version === defaultVersion ? pc.cyan(v.version + ' (default)') : v.version).join(', ')}\n`);

  profiler.start('openapi');
  const { specData, apiMeta, resolveSpecRefs, buildApiPageMarkdown, error: openApiError } = await loadOpenApiIfNeeded(config, cwd);
  profiler.end('openapi');
  if (openApiError) {
    console.log(`  ${pc.yellow('⚠')} Failed to load OpenAPI spec: ${openApiError.message}`);
  } else if (specData) {
    console.log(`  ${pc.green('✓')} Loaded OpenAPI spec (${specData.length} endpoints)`);
  }

  // Build default version fully from the working directory
  const defaultDir = path.join(outDir, defaultVersion);
  outputTracker.protect(path.join(defaultDir, 'index.html'));
  const defaultPageIds = getAllPageIds(config);
  if (specData) {
    for (const ep of specData) {
      if (!ep.operationId) continue;
      const slug = ep.operationId.replace(/([a-z])([A-Z])/g, '$1-$2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1-$2').toLowerCase();
      const apiId = `api/${slug}`;
      if (!defaultPageIds.includes(apiId)) defaultPageIds.push(apiId);
    }
  }
  const defaultPagesData = {};
  const draftPageIds = [];
  let built = 0;

  const defaultParseResults = await parseSitePages({
    config, cwd, ids: defaultPageIds, incremental, profiler,
    parseOpts: { globalAttributes: getRuntimeAttributes(config, defaultVersion, defaultBranch), basePath },
  });

  for (const result of defaultParseResults) {
    if (result.notFound) continue;
    let { id, meta, html, preprocessedMarkdown } = result;
    if (meta.draft === true) { draftPageIds.push(id); continue; }
    if (specData && resolveSpecRefs) html = resolveSpecRefs(html, specData);
    if (hooks.transformPage) {
      try { html = await hooks.transformPage({ id, meta, html }) || html; } catch {}
    }
    const isApiPage = id.startsWith('api/') || meta.layout === 'api';
    defaultPagesData[id] = { meta, html, isApiPage };
    if (!offline) {
      const destMd = path.join(defaultDir, `${id}.md`);
      const mdContent = isApiPage && specData && buildApiPageMarkdown
        ? buildApiPageMarkdown(preprocessedMarkdown, specData)
        : preprocessedMarkdown;
      defaultPagesData[id].outputMarkdown = await writePageMarkdown(destMd, mdContent, config, id, defaultVersion, buildOptions.llmsTxt, incremental,
        await buildAgentFrontmatter({ config, id, meta, version: defaultVersion, cwd, cache: mdDateCache }),
        await readAgentRendition(path.join(cwd, 'docs'), id), defaultPagesData[id]);
      outputTracker.add(destMd);
    }
    built++;
  }

  profiler.start('minify');
  const sharedAssets = offline ? null : await buildSharedAssets({ minify, siteTheme, incremental });
  profiler.end('minify');
  const vendorData = offline ? await _loadVendorData() : null;
  const defaultTitleMap = buildTitleMap(defaultPagesData);
  const defaultNavMeta = buildNavMeta(defaultPagesData);
  const defaultNavConfig = withApiTab(config, !!specData);
  const defaultPdfManifest = !offline ? preparePdfManifest(config, defaultPagesData, pdfOptions) : null;

  if (pagesUseMath(defaultPagesData)) await writeKatexAssets(defaultDir);
  // pages are served from /<version>/..., so their relative image / poster / download paths resolve inside the version dir
  await copyDocsMedia(path.join(cwd, 'docs'), defaultDir, { locales: false, quiet: true, incremental, outputTracker });
  await copyVersionFavicon(config, outDir, defaultDir, incremental, outputTracker);
  if (offline) {
    await ensureDir(defaultDir);
    const defaultShell = await renderShell({
      config, siteTheme, mode: 'static', out, draftPageIds,
      versionConfig, currentVersion: defaultVersion,
      offline: true, minify,
      specData, apiMeta, vendorData, titleMap: defaultTitleMap, navMeta: defaultNavMeta,
    });
    const searchIndex = buildSearchIndex(config, defaultPagesData);
    await Promise.all([
      fs.writeFile(path.join(defaultDir, 'index.html'), defaultShell),
      _writeSearchIndexJs(defaultDir, searchIndex),
      ...Object.entries(defaultPagesData).map(([id, { meta, html }]) => _writePageJs(defaultDir, id, { meta, html, nav: pageClientInfo(defaultNavConfig, id, meta) })),
    ]);
    outputTracker.add(path.join(defaultDir, 'index.html'));
    outputTracker.add(path.join(defaultDir, 'search-index.js'));
    for (const id of Object.keys(defaultPagesData)) outputTracker.add(path.join(defaultDir, 'pages', _pageFileName(id)));
  } else {
    await writeSharedFiles(defaultDir, sharedAssets, incremental, outputTracker);
    // Copy FlexSearch into version dir
    const flexSrc = path.join(__dirname, 'vendor', 'flexsearch.js');
    if (buildOptions.searchIndex && await pathExists(flexSrc)) {
      await copyFileIfChanged(flexSrc, path.join(defaultDir, 'flexsearch.js'), incremental);
      outputTracker.add(path.join(defaultDir, 'flexsearch.js'));
    }

    const publishedIds = Object.keys(defaultPagesData);
    const defaultHasRegularDocs = (config.sidebar || []).length > 0;
    const defaultIsHybrid = specData && defaultHasRegularDocs;
    const ogColors = ogColorsFromTheme(siteTheme);
    const siteName = config.name || 'Documentation';

    profiler.start('og');
    const ogJobs = collectOgJobs(defaultPagesData, { buildOptions, siteName, ogColors, outDir: defaultDir, toLabel });
    await generateOgImagesForPages(ogJobs, { incremental, onOutput: file => outputTracker.add(file) });
    profiler.end('og');

    profiler.start('html');
    await writePageHtmlBatch(
      Object.entries(defaultPagesData).map(([id, { meta, html, isApiPage }]) => [
        id,
        { meta, html, isApiPage, destHtml: path.join(defaultDir, `${id}.html`) },
      ]),
      async (id, { meta, html, isApiPage }) => renderPage({
        config, siteTheme, id, meta, html, draftPageIds, versionConfig, currentVersion: defaultVersion,
        specData: (isApiPage || defaultIsHybrid) ? specData : null,
        apiMeta: (isApiPage || defaultIsHybrid) ? apiMeta : null,
        pdfManifest: defaultPdfManifest,
        ogImagePath: getOgImagePath(buildOptions, meta, id),
        titleMap: defaultTitleMap,
        navMeta: defaultNavMeta,
        searchEnabled: buildOptions.searchIndex,
        llmsEnabled: buildOptions.llmsTxt,
      }),
      { incremental, context: { config, siteTheme, draftPageIds, versionConfig, defaultVersion, specData, apiMeta, defaultPdfManifest, defaultTitleMap, buildOptions, defaultIsHybrid } },
    );
    profiler.end('html');
    for (const id of publishedIds) if (id !== 'index') outputTracker.add(path.join(defaultDir, `${id}.html`));
    for (const file of await writeUpdateFeeds({ pagesData: defaultPagesData, config, outDir: defaultDir, urlPrefix: `${basePath}/${defaultVersion}` })) outputTracker.add(file);

    if (publishedIds.length) {
      await writeRootIndexStub({ dir: defaultDir, firstId: firstVisibleId(config, defaultPagesData), urlPrefix: `${basePath}/${defaultVersion}`, config, outputTracker, pageIds: Object.keys(defaultPagesData) });
    }
    if (buildOptions.llmsTxt || buildOptions.searchIndex) {
      profiler.start('llms');
      const llmsFiles = await generateLlmsTxt({ config, pagesData: defaultPagesData, outDir: defaultDir, version: defaultVersion, buildOptions, changesMd: !!(buildOptions.sitemap && config.url), skillMd: skillsEnabled(config) });
      await writeObjectsInv(defaultDir, { project: config.name || 'Documentation', version: String(defaultVersion || '') });
      profiler.end('llms');
      for (const file of llmsFiles) outputTracker.add(file);
    }
    if (pdfOptions.enabled) {
      await generatePdfs({ outDir: defaultDir, config, pagesData: defaultPagesData, pdfOptions });
    }
  }

  console.log(`  ${pc.green('✓')} ${defaultVersion}: ${built} pages (full build)`);
  // Page lists per version for the generated mcp-server.js (files live in <version>/).
  const versionPages = { [defaultVersion]: pageListOf(defaultPagesData, config) };

  // Build non-default versions — only changed pages
  profiler.start('versions');
  for (const entry of versionConfig.list) {
    if (entry.version === defaultVersion) continue;
    const versionDir = path.join(outDir, entry.version);
    outputTracker.protect(path.join(versionDir, 'index.html'));
    const versionBranch = entry.branch;

    const versionNav = await getVersionNavigation(versionBranch, cwd);
    const versionConf = versionNav.sidebar.length
      ? { ...config, sidebar: versionNav.sidebar, tabs: versionNav.tabs || undefined }
      : config;
    const versionPageIds = getAllPageIds(versionConf);
    const changedSlugs = new Set(await getChangedDocs(defaultBranch, versionBranch, cwd));
    const manifest = {};
    const versionPagesData = {};
    let vBuilt = 0;

    for (const id of versionPageIds) {
      if (changedSlugs.has(id)) {
        const raw = await gitReadFile(versionBranch, `docs/${id}.md`, cwd);
        if (!raw) continue;
        const readFromVersion = async (absPath) => {
          const relFromDocs = path.relative(path.join(cwd, 'docs'), absPath).replace(/\\/g, '/');
          const gitPath = `docs/${relFromDocs}`;
          const fromGit = await gitReadFile(versionBranch, gitPath, cwd);
          if (fromGit == null) throw new Error(`Include target not found in ${versionBranch}: ${gitPath}`);
          return fromGit;
        };
        const existsFromVersion = async (absPath) => {
          const relFromDocs = path.relative(path.join(cwd, 'docs'), absPath).replace(/\\/g, '/');
          const gitPath = `docs/${relFromDocs}`;
          const fromGit = await gitReadFile(versionBranch, gitPath, cwd);
          return fromGit != null;
        };
        let { meta, html, preprocessedMarkdown } = await parseDoc(raw, {
      onWarning: warnPage,
          docsRoot: path.join(cwd, 'docs'),
          pagePath: `docs/${id}.md@${versionBranch}`,
          globalAttributes: getRuntimeAttributes(config, entry.version, versionBranch),
          basePath,
          readFile: readFromVersion,
          pathExists: existsFromVersion,
          strictFsSafety: false,
        });
        if (meta.draft === true) continue;
        if (specData && resolveSpecRefs) html = resolveSpecRefs(html, specData);
        if (hooks.transformPage) {
          try { html = await hooks.transformPage({ id, meta, html }) || html; } catch {}
        }
        versionPagesData[id] = { meta, html };
        if (!offline) {
          const destMd = path.join(versionDir, `${id}.md`);
          const agentRaw = await gitReadFile(versionBranch, `docs/${id}.agent.md`, cwd);
          versionPagesData[id].outputMarkdown = await writePageMarkdown(destMd, preprocessedMarkdown, config, id, entry.version, buildOptions.llmsTxt, incremental,
            await buildAgentFrontmatter({ config, id, meta, version: entry.version, cwd, withDate: false }),
            parseAgentRendition(agentRaw, `docs/${id}.agent.md@${versionBranch}`), versionPagesData[id]);
          outputTracker.add(destMd);
        }
        manifest[id] = entry.version;
        vBuilt++;
      } else {
        manifest[id] = defaultVersion;
        if (defaultPagesData[id]) versionPagesData[id] = { ...defaultPagesData[id], outputMarkdown: undefined };
      }
    }

    await ensureDir(versionDir);
    await copyDocsMedia(path.join(cwd, 'docs'), versionDir, { locales: false, quiet: true, incremental, outputTracker });
    await copyVersionFavicon(config, outDir, versionDir, incremental, outputTracker);
    if (pagesUseMath(versionPagesData)) await writeKatexAssets(versionDir);
    const versionTitleMap = buildTitleMap(versionPagesData);
    const versionNavMeta = buildNavMeta(versionPagesData);
    const versionNavConfig = withApiTab(versionConf, !!specData);

    if (offline) {
      const versionShell = await renderShell({
        config: versionConf, siteTheme, mode: 'static', out, draftPageIds: [],
        versionConfig, currentVersion: entry.version,
        offline: true, minify,
        specData, apiMeta, vendorData, titleMap: versionTitleMap, navMeta: versionNavMeta,
      });
      const vSearchIndex = buildSearchIndex(versionConf, versionPagesData);
      await Promise.all([
        fs.writeFile(path.join(versionDir, 'index.html'), versionShell),
        _writeSearchIndexJs(versionDir, vSearchIndex),
        ...Object.entries(versionPagesData).map(([id, { meta, html }]) => _writePageJs(versionDir, id, { meta, html, nav: pageClientInfo(versionNavConfig, id, meta) })),
      ]);
      outputTracker.add(path.join(versionDir, 'index.html'));
      outputTracker.add(path.join(versionDir, 'search-index.js'));
      for (const id of Object.keys(versionPagesData)) outputTracker.add(path.join(versionDir, 'pages', _pageFileName(id)));
    } else {
      await writeSharedFiles(versionDir, sharedAssets, incremental, outputTracker);
      const flexSrcV = path.join(__dirname, 'vendor', 'flexsearch.js');
      if (buildOptions.searchIndex && await pathExists(flexSrcV)) {
        await copyFileIfChanged(flexSrcV, path.join(versionDir, 'flexsearch.js'), incremental);
        outputTracker.add(path.join(versionDir, 'flexsearch.js'));
      }

      const vPublishedIds = Object.keys(versionPagesData);
      const vIsHybrid = specData && (versionConf.sidebar || []).length > 0;
      const versionPdfManifest = preparePdfManifest(versionConf, versionPagesData, pdfOptions);
      await writePageHtmlBatch(
        Object.entries(versionPagesData).map(([id, { meta, html }]) => [
          id,
          { meta, html, isApiPage: id.startsWith('api/') || meta.layout === 'api', destHtml: path.join(versionDir, `${id}.html`) },
        ]),
        async (id, { meta, html, isApiPage }) => renderPage({
          config: versionConf, siteTheme, id, meta, html, draftPageIds: [], versionConfig, currentVersion: entry.version,
          specData: (isApiPage || vIsHybrid) ? specData : null,
          apiMeta: (isApiPage || vIsHybrid) ? apiMeta : null,
          pdfManifest: versionPdfManifest,
          titleMap: versionTitleMap,
          navMeta: versionNavMeta,
          searchEnabled: buildOptions.searchIndex,
          llmsEnabled: buildOptions.llmsTxt,
        }),
        { incremental, context: { config: versionConf, siteTheme, versionConfig, currentVersion: entry.version, specData, apiMeta, versionPdfManifest, versionTitleMap, buildOptions, vIsHybrid } },
      );
      for (const id of vPublishedIds) if (id !== 'index') outputTracker.add(path.join(versionDir, `${id}.html`));

      if (vPublishedIds.length) {
        await writeRootIndexStub({ dir: versionDir, firstId: firstVisibleId(versionConf, versionPagesData), urlPrefix: `${basePath}/${entry.version}`, config: versionConf, outputTracker, pageIds: Object.keys(versionPagesData) });
      }
      if (pdfOptions.enabled) {
        await generatePdfs({ outDir: versionDir, config: versionConf, pagesData: versionPagesData, pdfOptions });
      }
    }

    await writeFileIfChanged(path.join(versionDir, '_manifest.json'), JSON.stringify(manifest, null, 2), incremental);
    if (!offline && (buildOptions.llmsTxt || buildOptions.searchIndex)) {
      const llmsFiles = await generateLlmsTxt({ config: versionConf, pagesData: versionPagesData, outDir: versionDir, version: entry.version, buildOptions });
      for (const file of llmsFiles) outputTracker.add(file);
    }

    versionPages[entry.version] = pageListOf(versionPagesData, versionConf);
    console.log(`  ${pc.green('✓')} ${entry.version}: ${vBuilt} changed page${vBuilt !== 1 ? 's' : ''} built, ${Object.keys(manifest).length - vBuilt} shared from ${defaultVersion}`);
  }
  profiler.end('versions');

  // Root index.html redirects to default version
  const defaultFirstId = firstVisibleId(config, defaultPagesData) || 'introduction';
  const redirectUrl = offline
    ? `${defaultVersion}/index.html#${defaultFirstId}`
    : `${basePath}/${defaultVersion}/${defaultFirstId}`;
  const siteUrl = (config.url || '').replace(/\/$/, '');
  await writeFileIfChanged(path.join(outDir, 'index.html'), redirectStubHtml(redirectUrl, {
    canonical: !offline && siteUrl ? `${siteUrl}${redirectUrl}` : redirectUrl,
    fileHref: offline ? null : `${defaultVersion}/${defaultFirstId}.html`,
  }), incremental);

  if (!offline) {
    const allPagesData = {};
    for (const id of defaultPageIds) {
      if (defaultPagesData[id]) allPagesData[id] = defaultPagesData[id];
    }
    if (buildOptions.llmsTxt) {
      await generateRootLlmsIndex({ config, versionConfig, outDir, incremental });
      outputTracker.add(path.join(outDir, 'llms.txt'));
    }
    if (buildOptions.sitemap && config.url) {
      profiler.start('seo');
      const { getPageLastmods } = await import('./git-dates.js');
      const lastmods = await getPageLastmods(cwd, allPagesData);
      await generateRobotsTxt({ config, outDir, versionConfig, buildOptions });
      await generateSitemap({ config, pagesData: allPagesData, outDir, versionConfig, defaultVersion, lastmods, buildOptions });
      // Only the default version has git dates for its pages; other versions come from other branches.
      await generateChangesMd({ config, pagesData: defaultPagesData, outDir: defaultDir, version: defaultVersion, lastmods, incremental });
      outputTracker.add(path.join(defaultDir, 'changes.md'));
      outputTracker.add(path.join(outDir, 'robots.txt'));
      for (const entry of versionConfig.list) outputTracker.add(path.join(outDir, entry.version, 'sitemap.xml'));
      profiler.end('seo');
    }
    const allPageIds = Object.keys(allPagesData);
    await generateMarkdownMiddleware({ pageIds: allPageIds, outDir, cwd, versionConfig, basePath, incremental, config, llmsTxt: buildOptions.llmsTxt !== false, skills: skillsEnabled(config) });
    if (skillsEnabled(config)) {
      const { files } = await writeSiteSkills({ config, cwd, outDir, incremental, changesMd: !!(buildOptions.sitemap && config.url) });
      for (const file of files) outputTracker.add(file);
    }
    if (buildOptions.mcp) {
      await generateAgentJson({ config, pageIds: allPageIds, pagesData: allPagesData, outDir, versionConfig, buildOptions, changesMd: !!(buildOptions.sitemap && config.url), skills: skillsEnabled(config) });
      await generateMcpServer({ config, pagesData: allPagesData, outDir, versionConfig, versionPages, buildOptions });
      outputTracker.add(path.join(outDir, '.well-known', 'agent.json'));
      outputTracker.add(path.join(outDir, 'mcp-server.js'));
    }

    // Redirects
    const redirects = collectRedirects(config, allPagesData, basePath, warnPage);
    if (redirects.length) {
      const { stubs, patternCount, ownsRedirects } = await writeRedirectArtifacts({ redirects, outDir, basePath, incremental });
      if (ownsRedirects) outputTracker.add(path.join(outDir, '_redirects'));
      for (const { from, pattern } of redirects) {
        if (!pattern && from !== '/') outputTracker.add(path.join(outDir, from.replace(/^\//, '') + '.html'));
      }
      console.log(`  ${pc.green('✓')} Generated ${stubs} redirect stub${stubs !== 1 ? 's' : ''}`);
      if (patternCount) console.log(`  ${pc.dim('○')} ${patternCount} pattern redirect${patternCount !== 1 ? 's' : ''} need a host that reads _redirects or vercel.json (Netlify, Cloudflare Pages, Vercel); GitHub Pages ignores them`);
    }

    // RSS/Atom feeds
    const wroteFeeds = await writeFeeds({ config, pagesData: allPagesData, outDir, basePath });
    if (wroteFeeds) console.log(`  ${pc.green('✓')} Generated rss.xml + atom.xml`);
  }

  // onBuildEnd hook
  if (hooks.onBuildEnd) {
    try {
      await hooks.onBuildEnd({ outDir, pages: defaultPagesData, config });
    } catch (e) {
      console.log(`  ${pc.yellow('⚠')} onBuildEnd hook failed: ${e.message}`);
    }
  }
}

// ── llms.txt generation ────────────────────────────────────────────────────
// Follows the llmstxt.org specification:
//   https://llmstxt.org
//
// Structure:
//   # Site Title
//   > Optional site description
//
//   ## Sidebar Group
//   - [Page Title](url/to/slug.md): Short description from frontmatter
//
// Also writes llms-full.txt — all pages concatenated for models that want
// the complete corpus in one request.

function buildSearchIndex(config, pagesData) {
  const index = [];
  const excluded = indexExcludedIds(config, pagesData);
  const seen = new Set();
  for (const entry of walkPages(config)) {
    const { id, item } = entry;
    if (seen.has(id) || !pagesData[id] || excluded.has(id) || !isSearchableMeta(pagesData[id].meta)) continue;
    seen.add(id);
    const { meta, html } = pagesData[id];
    const entries = buildSearchEntries({
      id,
      title: meta.title || (item && item.title) || toLabel(id),
      group: entry.group || 'Pages',
      desc: meta.description || meta.desc || '',
      html: html || '',
      markdown: pagesData[id].preprocessedMarkdown || meta.description || '',
    });
    if (entry.tabLabel) for (const en of entries) en.tab = entry.tabLabel;
    index.push(...entries);
  }
  return index;
}

function stripFrontmatter(src) {
  const m = src.match(/^---\n[\s\S]*?\n---\n?([\s\S]*)$/);
  return m ? m[1].trim() : src.trim();
}

let generatorFingerprint;
async function getGeneratorFingerprint() {
  if (!generatorFingerprint) {
    const sources = await Promise.all(['build.js', 'agent-docs.js', 'llms-index.js'].map(file => fs.readFile(new URL(`./${file}`, import.meta.url), 'utf8')));
    generatorFingerprint = contentHash(sources.join('\0'));
  }
  return generatorFingerprint;
}

async function generateLlmsTxt({ config, pagesData, outDir, version = null, buildOptions = null, changesMd = false, skillMd = false }) {
  const includeLlms = !buildOptions || buildOptions.llmsTxt !== false;
  const includeSearch = !buildOptions || buildOptions.searchIndex !== false;
  if (!includeLlms && !includeSearch) return [];
  const written = (outputs) => Object.keys(outputs).map(file => path.join(outDir, file));

  let cacheKey = null;
  if (buildOptions?.incremental && Object.values(pagesData).every(page => typeof page.outputMarkdown === 'string')) {
    const inputs = Object.entries(pagesData).map(([id, page]) => [id, page.meta, page.outputMarkdown, page.searchMarkdown]);
    cacheKey = contentHash(serialize([await getGeneratorFingerprint(), config, version, includeLlms, includeSearch, changesMd, skillMd, inputs]));
    const cached = await readGeneratorCache(cacheKey);
    if (cached !== null) {
      let outputs;
      try {
        outputs = JSON.parse(cached);
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
      }
      const base = [...(includeLlms ? ['llms.txt', 'llms-full.txt', 'sitemap.md'] : []), ...(includeSearch ? ['search-index.json'] : [])];
      // Split indexes and per-tab files are extra outputs recorded in the cache entry itself.
      const expected = outputs && typeof outputs === 'object' && !Array.isArray(outputs)
        ? Object.keys(outputs).filter(file => base.includes(file) || (includeLlms && /\.txt$/.test(file) && !file.startsWith('/') && !file.split('/').includes('..')))
        : [];
      if (outputs && typeof outputs === 'object' && !Array.isArray(outputs)
        && expected.length === Object.keys(outputs).length
        && base.every(file => typeof outputs[file] === 'string')
        && expected.every(file => typeof outputs[file] === 'string')) {
        let matches = true;
        for (const file of expected) {
          try {
            if (await fs.readFile(path.join(outDir, file), 'utf8') !== outputs[file]) matches = false;
          } catch (error) {
            if (error.code !== 'ENOENT') throw error;
            matches = false;
          }
        }
        if (matches) {
          console.log(`  ${pc.dim('○')} Reused cached documentation indexes`);
          return written(outputs);
        }
      } else {
        console.warn('  Warning: invalid documentation index cache; regenerating');
      }
    }
  }

  const siteTitle = config.name || 'Documentation';
  const siteDesc = config.description || '';
  const mdPattern = buildMarkdownPattern(config, version);

  // ── llms.txt ──
  const excluded = indexExcludedIds(config, pagesData);
  // One section per (tab, group): "## Tab — Group" (just "## Group" without tabs).
  const sections = [];
  const sectionByKey = new Map();
  for (const entry of walkPages(config)) {
    if (!pagesData[entry.id] || excluded.has(entry.id)) continue;
    const key = `${entry.tab || ''}\u0000${entry.groupIndex}`;
    let section = sectionByKey.get(key);
    if (!section) {
      const title = entry.tabLabel && entry.group ? `${entry.tabLabel} — ${entry.group}` : (entry.tabLabel || entry.group || 'Pages');
      section = { title, tab: entry.tab || '', tabLabel: entry.tabLabel || '', group: entry.group || '', ids: [] };
      sectionByKey.set(key, section);
      sections.push(section);
    }
    if (!section.ids.includes(entry.id)) section.ids.push(entry.id);
  }

  const outputs = {};
  if (includeLlms) {
    const lines = [`# ${siteTitle}`];
    if (siteDesc) lines.push(`\n> ${siteDesc}`);
    // Not a URL: a literal "{slug}" link reads as a broken link to crawlers and link checkers.
    lines.push(`\n> Raw Markdown for each page: append \`.md\` to the page URL, or request the page with \`Accept: text/markdown\`. Every link below already points at the Markdown.`);
    lines.push('');
    const { fullMaxChars, indexMaxChars } = getLlmsLimits(config);
    const pageLine = (id) => {
      const { meta } = pagesData[id];
      const title = meta.title || toLabel(id);
      const desc = meta.description || meta.desc || '';
      const mdUrl = getMarkdownUrl(config, id, version);
      return desc ? `- [${title}](${mdUrl}): ${desc}` : `- [${title}](${mdUrl})`;
    };
    const llmsSections = sections.map(section => ({ title: section.title, lines: section.ids.map(pageLine) }));
    const llmsUrl = getLlmsTxtUrl(config, version);
    const dirUrl = llmsUrl.replace(/llms\.txt$/, '');
    const optional = [`- [Site map](${getMarkdownUrl(config, 'sitemap', version)})`];
    if (changesMd) optional.push(`- [Recent changes](${getMarkdownUrl(config, 'changes', version)})`);
    optional.push(`- [Full documentation](${llmsUrl.replace(/llms\.txt$/, 'llms-full.txt')})`);
    if (skillMd) optional.push(`- [Agent skill](${getAgentBaseUrl(config)}${SKILL_MD_PATH})`);

    // Per-tab indexes: <tab-id>/llms.txt, each covering only that tab's groups.
    const tabFiles = {};
    const tabIds = new Map();
    for (const section of sections) {
      if (section.tab && section.tabLabel && /^[a-z0-9][a-z0-9_-]*$/i.test(section.tab) && section.tab !== 'llms' && !tabIds.has(section.tab)) tabIds.set(section.tab, section.tabLabel);
    }
    for (const [tabId, tabLabel] of tabIds) {
      const tabSections = sections.map((section, i) => ({ section, i })).filter(({ section }) => section.tab === tabId)
        .map(({ section, i }) => ({ title: section.group || 'Pages', lines: llmsSections[i].lines }));
      const tabHeader = [`# ${siteTitle}: ${tabLabel}`, ...lines.slice(1)];
      const tabOptional = [`- [Site index](${llmsUrl})`, `- [Full documentation](${llmsUrl.replace(/llms\.txt$/, 'llms-full.txt')})`];
      const files = buildLlmsFiles({ siteTitle: `${siteTitle}: ${tabLabel}`, headerLines: tabHeader, sections: tabSections, optionalLines: tabOptional, maxChars: indexMaxChars, baseUrl: `${dirUrl}${tabId}/` });
      for (const [rel, text] of Object.entries(files)) tabFiles[`${tabId}/${rel}`] = text;
      optional.push(`- [${tabLabel} index](${dirUrl}${tabId}/llms.txt)`);
    }
    Object.assign(outputs, buildLlmsFiles({ siteTitle, headerLines: lines, sections: llmsSections, optionalLines: optional, maxChars: indexMaxChars, baseUrl: dirUrl }), tabFiles);

    // ── sitemap.md: the navigation tree (tabs, groups, nested groups) as Markdown ──
    const map = [`# ${siteTitle} site map`];
    let curTab; let curGroup; let curSub = [];
    const seen = new Set();
    for (const entry of walkPages(config)) {
      if (!pagesData[entry.id] || excluded.has(entry.id) || seen.has(entry.id)) continue;
      seen.add(entry.id);
      const tabKey = entry.tab || '';
      if (tabKey !== curTab && entry.tabLabel) map.push('', `## ${entry.tabLabel}`);
      if (tabKey !== curTab || entry.groupIndex !== curGroup) {
        curTab = tabKey; curGroup = entry.groupIndex; curSub = [];
        map.push('', `${entry.tabLabel ? '###' : '##'} ${entry.group || 'Pages'}`, '');
      }
      const sub = (entry.groupPath || []).slice(1);
      let common = 0;
      while (common < curSub.length && common < sub.length && curSub[common] === sub[common]) common++;
      for (let k = common; k < sub.length; k++) map.push(`${'  '.repeat(k)}- **${sub[k]}**`);
      curSub = sub;
      const { meta } = pagesData[entry.id];
      map.push(`${'  '.repeat(sub.length)}- [${meta.title || toLabel(entry.id)}](${getMarkdownUrl(config, entry.id, version)})`);
    }
    outputs['sitemap.md'] = map.join('\n') + '\n';
  }

  const fullParts = includeLlms ? [
    `# ${siteTitle} — Full Documentation`,
    `# Generated by DocsLit · https://docslit.com`,
    '',
  ] : [];
  const searchIndex = [];
  const { fullMaxChars: fullLimit } = getLlmsLimits(config);
  let fullLen = fullParts.join('\n').length;
  let fullPages = 0;
  let fullTotal = 0;
  let fullTruncated = false;

  for (const section of sections) {
    const groupName = section.group || 'Pages';
    for (const id of section.ids) {
      let src = pagesData[id]?.outputMarkdown;
      if (typeof src !== 'string') {
        const mdPath = path.join(outDir, `${id}.md`);
        const mdPathFallback = path.join(outDir, 'docs', `${id}.md`);
        const resolvedMdPath = await pathExists(mdPath) ? mdPath : mdPathFallback;
        if (await pathExists(resolvedMdPath)) src = await fs.readFile(resolvedMdPath, 'utf8');
      }
      if (typeof src === 'string') {
        if (includeLlms) {
          fullTotal++;
          if (!fullTruncated) {
            const chunk = ['---', `# Source: ${id}.md`, '', src.trim(), ''];
            const added = 1 + chunk.join('\n').length;
            if (fullLimit > 0 && fullPages > 0 && fullLen + added > fullLimit) {
              fullTruncated = true;
            } else {
              fullParts.push(...chunk);
              fullLen += added;
              fullPages++;
            }
          }
        }
        if (includeSearch) {
          const { meta } = pagesData[id];
          const doc = {
            id,
            title: meta.title || toLabel(id),
            group: groupName,
            desc: meta.description || meta.desc || '',
            body: stripFrontmatter(pagesData[id]?.searchMarkdown ?? src),
          };
          if (section.tabLabel) doc.tab = section.tabLabel;
          searchIndex.push(doc);
        }
      }
    }
  }

  if (includeLlms) {
    outputs['llms-full.txt'] = fullParts.join('\n') + (fullTruncated ? FULL_TRUNCATED_MARKER : '');
    if (fullTruncated) console.warn(`  Warning: llms-full.txt reached the agents.llms.fullMaxChars limit (${fullLimit}); included ${fullPages} of ${fullTotal} pages`);
  }
  if (includeSearch) outputs['search-index.json'] = JSON.stringify(searchIndex);
  await Promise.all(Object.entries(outputs).map(async ([file, contents]) => {
    await ensureDir(path.dirname(path.join(outDir, file)));
    await writeFileIfChanged(path.join(outDir, file), contents, buildOptions?.incremental);
  }));
  if (cacheKey) await writeGeneratorCache(cacheKey, JSON.stringify(outputs));

  const count = Object.keys(pagesData).length;
  const parts = [];
  if (includeLlms) parts.push('llms.txt', 'llms-full.txt', 'sitemap.md');
  if (includeSearch) parts.push('search-index.json');
  console.log(`  ${pc.green('✓')} Generated ${parts.join(' + ')} (${count} page${count !== 1 ? 's' : ''} indexed)`);
  return written(outputs);
}

async function generateChangesMd({ config, pagesData, outDir, version = null, lastmods = {}, incremental = false }) {
  const excluded = indexExcludedIds(config, pagesData);
  const entries = [];
  for (const entry of walkPages(config)) {
    if (!pagesData[entry.id] || excluded.has(entry.id) || entries.some(e => e.id === entry.id)) continue;
    entries.push({ id: entry.id, date: lastmods[entry.id] || '' });
  }
  // Array.prototype.sort is stable, so equal dates keep navigation order.
  entries.sort((a, b) => b.date.localeCompare(a.date));
  const lines = [
    `# Recent changes: ${config.name || 'Documentation'}`,
    '',
    '> Pages sorted by last-modified date (from git history), newest first. Agents can use this to refresh cached pages.',
    '',
    ...entries.map(({ id, date }) => `- ${date} [${pagesData[id].meta.title || toLabel(id)}](${getMarkdownUrl(config, id, version)})`),
    '',
  ];
  await writeFileIfChanged(path.join(outDir, 'changes.md'), lines.join('\n'), incremental);
  console.log(`  ${pc.green('✓')} Generated changes.md`);
}

async function generateRootLlmsIndex({ config, versionConfig, outDir, incremental = false }) {
  const siteTitle = config.name || 'Documentation';
  const siteDesc = config.description || '';
  const lines = [`# ${siteTitle}`];
  if (siteDesc) lines.push(`\n> ${siteDesc}`);
  lines.push('\n> Version-specific documentation indexes are listed below. Each links to an llms.txt with page-level Markdown URLs.');
  lines.push('\n## Versions');
  lines.push('');
  for (const entry of versionConfig.list) {
    const label = entry.version === versionConfig.default
      ? `${entry.version} (default)`
      : entry.version;
    const llmsUrl = getLlmsTxtUrl(config, entry.version);
    lines.push(`- [${label}](${llmsUrl}): Documentation for version ${entry.version}`);
  }
  lines.push('');
  await writeFileIfChanged(path.join(outDir, 'llms.txt'), lines.join('\n'), incremental);
  console.log(`  ${pc.green('✓')} Generated root llms.txt (version index)`);
}

const ROBOTS_AGENTS = ['*', 'GPTBot', 'ChatGPT-User', 'OAI-SearchBot', 'ClaudeBot', 'Claude-User', 'Claude-SearchBot', 'PerplexityBot', 'Google-Extended', 'Applebot-Extended', 'CCBot'];

async function generateRobotsTxt({ config, outDir, versionConfig = null, buildOptions = null }) {
  if (buildOptions && !buildOptions.sitemap) return;
  const baseUrl = (config.url || '').replace(/\/$/, '') + normalizeBasePath(config.basePath);
  const signal = contentSignalValue(config);
  const lines = [];
  ROBOTS_AGENTS.forEach((agent, i) => {
    if (i > 0) lines.push('');
    lines.push(`User-agent: ${agent}`, 'Allow: /');
    if (signal) lines.push(`Content-Signal: ${signal}`);
  });

  if (baseUrl) {
    lines.push('');
    if (versionConfig) {
      for (const v of versionConfig.list) {
        lines.push(`Sitemap: ${baseUrl}/${v.version}/sitemap.xml`);
      }
    } else {
      lines.push(`Sitemap: ${baseUrl}/sitemap.xml`);
    }
  }

  lines.push('');
  await writeFileIfChanged(path.join(outDir, 'robots.txt'), lines.join('\n'), buildOptions?.incremental);
  console.log(`  ${pc.green('✓')} Generated robots.txt`);
}

async function generateSitemap({ config, pagesData, outDir, versionConfig = null, defaultVersion = null, lastmods = {}, buildOptions = null }) {
  // Page URLs match each page's canonical: <url><basePath>[/<version>]/<id>. Roots
  // ("/", "/<version>/") are redirect stubs to the first page, so they are not listed.
  const baseUrl = (config.url || '').replace(/\/$/, '') + normalizeBasePath(config.basePath);
  if (!baseUrl) {
    console.log(`  ${pc.dim('○')} Skipped sitemap.xml — no url in docslit.json`);
    return;
  }

  const today = new Date().toISOString().split('T')[0];
  // Hidden / noindex pages are built and linkable but stay out of the sitemap.
  const noIndex = indexExcludedIds(config, pagesData);
  const sitemapIds = Object.keys(pagesData).filter((id) => !noIndex.has(id));

  if (versionConfig) {
    for (const entry of versionConfig.list) {
      const versionDir = path.join(outDir, entry.version);
      const isDefault = entry.version === defaultVersion;
      const urls = [];


      for (const id of sitemapIds) {
        const lastmod = lastmods[id] || today;
        urls.push(`  <url>\n    <loc>${escXml(baseUrl)}/${escXml(entry.version)}/${escXml(id)}</loc>\n    <lastmod>${lastmod}</lastmod>\n    <priority>${isDefault ? '0.8' : '0.5'}</priority>\n  </url>`);
      }

      const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>\n`;
      await ensureDir(versionDir);
      await writeFileIfChanged(path.join(versionDir, 'sitemap.xml'), xml, buildOptions?.incremental);
    }
  } else {
    const urls = [];


    for (const id of sitemapIds) {
      const lastmod = lastmods[id] || today;
      urls.push(`  <url>\n    <loc>${escXml(baseUrl)}/${escXml(id)}</loc>\n    <lastmod>${lastmod}</lastmod>\n    <priority>0.8</priority>\n  </url>`);
    }

    const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>\n`;
    await writeFileIfChanged(path.join(outDir, 'sitemap.xml'), xml, buildOptions?.incremental);
  }

  console.log(`  ${pc.green('✓')} Generated sitemap.xml (${sitemapIds.length} URLs)`);
}

function escXml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

// Cloudflare Pages only reads Functions from <project root>/functions, not from
// the output dir. We never create that file implicitly (builds must not write
// into the user's source tree); `docslit deploy --cloudflare` installs it. If a
// project already has a DocsLit-generated copy (from older versions or deploy),
// keep it fresh so Accept: text/markdown negotiation does not go stale.
async function refreshProjectMiddleware(cwd, middleware) {
  const file = path.join(cwd, 'functions', '_middleware.js');
  try {
    const existing = await fs.readFile(file, 'utf8');
    if (existing.includes('generated by DocsLit')) await writeFileIfChanged(file, middleware);
  } catch { /* not present: leave the source tree alone */ }
}

async function generateMarkdownMiddleware({ pageIds, outDir, cwd, versionConfig = null, basePath = '', incremental = false, config = {}, llmsTxt = true, skills = false }) {
  const mdPaths = new Set();
  const versions = versionConfig ? versionConfig.list.map(v => v.version) : [];

  for (const id of pageIds) {
    if (versionConfig) {
      for (const v of versions) mdPaths.add(`/${v}/${id}`);
    } else {
      mdPaths.add(`/${id}`);
    }
  }

  const pathsJson = JSON.stringify([...mdPaths]);
  const versionsJson = JSON.stringify(versions);

  const middleware = `// Content negotiation middleware — generated by DocsLit
// Serves raw Markdown when the request has Accept: text/markdown
// Compatible with Cloudflare Pages Functions and Netlify Edge Functions.
// Vercel does not load this file: run \`docslit deploy --vercel\` for its middleware.js.
const MD_PATHS = new Set(${pathsJson});
const VERSIONS = ${versionsJson};

${PREFERS_MARKDOWN_SRC}

export default async function middleware(request, context) {
  const url = new URL(request.url);
  let pathname = url.pathname.replace(/\\/$/, '') || '/';

  const wantsMarkdown = prefersMarkdown(request.headers.get('accept') || '');
  if (!wantsMarkdown) return context.next ? context.next() : fetch(request);

  if (pathname === '/' && MD_PATHS.size) {
    const first = [...MD_PATHS][0];
    pathname = first;
  }

  if (MD_PATHS.has(pathname)) {
    const mdUrl = new URL(pathname + '.md', url.origin);
    const res = await fetch(mdUrl);
    if (res.ok) {
      return new Response(res.body, {
        status: 200,
        headers: {
          'Content-Type': 'text/markdown; charset=utf-8',
          'Vary': 'Accept',
          'X-Robots-Tag': 'noindex',
          'Link': '<' + url.origin + pathname + '>; rel="canonical"',
        },
      });
    }
  }

  return context.next ? context.next() : fetch(request);
}

// Cloudflare Pages
export function onRequest(context) {
  return middleware(context.request, { next: context.next });
}
`;

  const sourcePrefix = basePath || '';
  // Agent discovery headers for every response: llms.txt pointer and Content-Signal.
  const discovery = agentDiscoveryHeaders(config, { basePath: sourcePrefix, llmsTxt, skills });
  const vercelConfig = {
    headers: [
      {
        source: `${sourcePrefix}/(.*)\\.md`,
        headers: [
          { key: 'Content-Type', value: 'text/markdown; charset=utf-8' },
          { key: 'X-Robots-Tag', value: 'noindex' },
        ],
      },
      ...(discovery.length ? [{
        source: `${sourcePrefix}/(.*)`,
        headers: discovery.map(([key, value]) => ({ key, value })),
      }] : []),
      ...assetCacheVercelHeaders(sourcePrefix),
    ],
    // Pretty URLs (/guide/setup -> guide/setup.html). Accept: text/markdown is handled by
    // the root middleware.js from \`docslit deploy --vercel\`: a vercel.json rewrite never
    // runs for it, because Vercel applies rewrites only after a static file fails to match.
    cleanUrls: true,
    trailingSlash: false,
  };

  let headersFile = '/*.md\n  Content-Type: text/markdown; charset=utf-8\n  X-Robots-Tag: noindex\n';
  if (discovery.length) headersFile += `\n/*\n${discovery.map(([key, value]) => `  ${key}: ${value}\n`).join('')}`;
  // Keep the asset caching block from the last build (writeAssetCacheHeaders refreshes it at the
  // end), so an incremental build that changes nothing leaves _headers untouched.
  const headersPath = path.join(outDir, '_headers');
  if (incremental && await pathExists(headersPath)) {
    headersFile += (await fs.readFile(headersPath, 'utf8')).match(ASSET_BLOCK_RE)?.[0] || '';
  }

  await Promise.all([
    writeFileIfChanged(path.join(outDir, '_middleware.js'), middleware, incremental),
    ensureDir(path.join(outDir, 'functions')).then(() =>
      writeFileIfChanged(path.join(outDir, 'functions', '_middleware.js'), middleware, incremental)),
    refreshProjectMiddleware(cwd, middleware),
    writeFileIfChanged(headersPath, headersFile, incremental),
    writeFileIfChanged(path.join(outDir, 'vercel.json'), JSON.stringify(vercelConfig, null, 2) + '\n', incremental),
  ]);
  console.log(`  ${pc.green('✓')} Generated _middleware.js, functions/_middleware.js + _headers + vercel.json (content negotiation for ${mdPaths.size} pages)`);
}

const ASSET_BLOCK_RE = /\n?# BEGIN DocsLit asset caching\r?\n[\s\S]*?# END DocsLit asset caching(?:\r?\n|$)/g;

/** Folders below outDir (any depth up to 4) named docslit-assets, as URL paths like "/v2/docslit-assets". */
async function findAssetDirs(outDir) {
  const found = [];
  async function walk(dir, rel, depth) {
    let entries;
    try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      const childRel = `${rel}/${e.name}`;
      if (e.name === ASSET_DIR) found.push(childRel);
      else if (depth < 4 && !e.name.startsWith('.') && e.name !== 'node_modules') await walk(path.join(dir, e.name), childRel, depth + 1);
    }
  }
  await walk(outDir, '', 0);
  return found.sort();
}

/**
 * Hashed assets never change under the same name, so let browsers and CDNs keep them for a year
 * without revalidating. _headers (Netlify, Cloudflare Pages) gets one rule per docslit-assets/
 * folder the build wrote; vercel.json covers them with patterns (see asset-cache.js).
 */
async function writeAssetCacheHeaders(outDir, basePath = '') {
  const dirs = (await findAssetDirs(outDir)).map((d) => `${basePath || ''}${d}`);
  if (!dirs.length) return;
  const headersPath = path.join(outDir, '_headers');
  if (!await pathExists(headersPath)) return;
  let text = (await fs.readFile(headersPath, 'utf8')).replace(ASSET_BLOCK_RE, '');
  if (text && !text.endsWith('\n')) text += '\n';
  await writeFileIfChanged(headersPath, text + (text ? '\n' : '') + assetCacheHeadersBlock(dirs), true);
}

async function generateAgentJson({ config, pageIds, pagesData = null, outDir, versionConfig = null, buildOptions = {}, changesMd = false, skills = false }) {
  const baseUrl = getAgentBaseUrl(config);
  const defaultVersion = versionConfig?.default || null;
  const versionPrefix = getVersionPathPrefix(defaultVersion);
  const llmsFullPath = `${versionPrefix}/llms-full.txt`.replace(/^\/\//, '/');
  const searchIndexPath = `${versionPrefix}/search-index.json`.replace(/^\/\//, '/');
  const agent = {
    name: config.name || 'Documentation',
    description: config.description || '',
    spec: 'https://agentdocsspec.com/spec/',
    docs: {
      ...(buildOptions.llmsTxt ? {
        llms_txt: getLlmsTxtUrl(config, versionConfig ? null : defaultVersion),
        llms_full_txt: `${baseUrl}${llmsFullPath}`,
        sitemap_md: getMarkdownUrl(config, 'sitemap', defaultVersion),
        ...(changesMd ? { changes_md: getMarkdownUrl(config, 'changes', defaultVersion) } : {}),
      } : {}),
      ...(buildOptions.searchIndex ? { search_index: `${baseUrl}${searchIndexPath}` } : {}),
      ...(skills ? { skills_index: `${baseUrl}${SKILLS_INDEX_PATH}`, skill_md: `${baseUrl}${SKILL_MD_PATH}` } : {}),
      markdown_pattern: versionConfig
        ? `${baseUrl}/{version}/{slug}.md`
        : buildMarkdownPattern(config),
    },
    content_negotiation: {
      accept: 'text/markdown',
      description: 'Request any page URL with Accept: text/markdown to receive raw Markdown',
    },
    pages: pageIds.map((id) => {
      const entry = { slug: id, markdown: getMarkdownUrl(config, id, defaultVersion) };
      if (hasTabs(config)) {
        const tabId = tabIdForPage(config, id, pagesData?.[id]?.meta);
        if (tabId) entry.tab = tabId;
      }
      if (pagesData?.[id] && isNoindexMeta(pagesData[id].meta)) entry.hidden = true;
      return entry;
    }),
  };
  if (hasTabs(config)) {
    const hidden = pagesData ? indexExcludedIds(config, pagesData) : new Set();
    agent.tabs = config.tabs.map((t) => {
      const out = { id: t.id, label: t.label };
      if (t.href) out.url = t.href;
      else {
        const landing = tabLandingId(t, hidden);
        if (landing) out.landing = landing;
      }
      return out;
    });
  }

  if (versionConfig) {
    agent.versions = versionConfig.list.map(v => v.version);
    agent.default_version = versionConfig.default;
    if (buildOptions.llmsTxt) agent.docs.llms_txt = getLlmsTxtUrl(config);
  }

  const wellKnown = path.join(outDir, '.well-known');
  await ensureDir(wellKnown);
  await writeFileIfChanged(path.join(wellKnown, 'agent.json'), JSON.stringify(agent, null, 2) + '\n', buildOptions.incremental);
  console.log(`  ${pc.green('✓')} Generated .well-known/agent.json`);
}

/**
 * Generates a dependency-free stdio MCP server next to the built site.
 *
 * The server sits at the output root. For unversioned sites the Markdown pages
 * (<id>.md) and search-index.json live right next to it; for versioned builds
 * they live in <version>/ (and non-default versions only carry pages that changed,
 * the rest are shared with the default version via <version>/_manifest.json), so
 * the server is version-aware: every tool takes an optional `version` argument and
 * defaults to the build's default version.
 */
function pageListOf(data, config = null) {
  const tabs = config && hasTabs(config) ? new Map(config.tabs.map((t) => [t.id, t.label])) : null;
  return Object.keys(data).map((id) => {
    const entry = {
      id,
      title: data[id].meta.title || toLabel(id),
      desc: data[id].meta.description || data[id].meta.desc || '',
    };
    if (tabs) {
      const tabId = tabIdForPage(config, id, data[id].meta);
      if (tabId && tabs.has(tabId)) entry.tab = tabs.get(tabId);
    }
    return entry;
  });
}

async function generateMcpServer({ config, pagesData, outDir, versionConfig = null, versionPages = null, buildOptions = {} }) {
  const siteTitle = config.name || 'Documentation';
  const siteDesc = config.description || '';
  const versioned = !!(versionConfig && versionPages && Object.keys(versionPages).length);
  const pages = versioned ? null : pageListOf(pagesData, config);
  const defaultVersion = versioned ? (versionConfig.default || Object.keys(versionPages)[0]) : null;
  const pageCount = versioned ? (versionPages[defaultVersion] || []).length : pages.length;

  const server = `#!/usr/bin/env node
// MCP server for ${siteTitle} — generated by DocsLit
// Run: node mcp-server.js
// Protocol: MCP over stdio (JSON-RPC 2.0)

import { createInterface } from 'readline';
import { readFile } from 'fs/promises';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));

const SITE = ${JSON.stringify(siteTitle)};
const DESCRIPTION = ${JSON.stringify(siteDesc)};
// Unversioned sites: PAGES + files next to this script.
// Versioned sites: VERSION_PAGES[version] + files under <version>/.
const PAGES = ${JSON.stringify(pages)};
const VERSION_PAGES = ${JSON.stringify(versioned ? versionPages : null)};
const DEFAULT_VERSION = ${JSON.stringify(defaultVersion)};

const searchIndexes = new Map();

class ToolFailure extends Error {}

/** Resolve the requested version (default: the build's default). null for unversioned sites. */
function resolveVersion(args) {
  if (!VERSION_PAGES) return null;
  const v = args.version === undefined || args.version === null || args.version === '' ? DEFAULT_VERSION : String(args.version);
  if (!Object.prototype.hasOwnProperty.call(VERSION_PAGES, v)) {
    throw new ToolFailure(\`Unknown version "\${v}". Available versions: \${Object.keys(VERSION_PAGES).join(', ')} (default: \${DEFAULT_VERSION}).\`);
  }
  return v;
}

function pagesFor(version) {
  return version === null ? PAGES : VERSION_PAGES[version];
}

function dirFor(version) {
  return version === null ? __dirname : join(__dirname, version);
}

async function readJsonFile(file) {
  try {
    return JSON.parse(await readFile(file, 'utf8'));
  } catch {
    return null;
  }
}

async function loadSearchIndex(version) {
  const key = version === null ? '' : version;
  if (searchIndexes.has(key)) return searchIndexes.get(key);
  const index = (await readJsonFile(join(dirFor(version), 'search-index.json'))) || [];
  searchIndexes.set(key, index);
  return index;
}

async function getPage(id, version) {
  const slug = String(id || '').trim().replace(/^\\/+/, '').replace(/\\.md$/, '');
  // Only serve pages that exist in this version's page list (also blocks path traversal).
  if (!pagesFor(version).some((p) => p.id === slug)) return null;
  const dirs = [dirFor(version)];
  if (version !== null) {
    // Non-default versions only contain changed pages; others are shared (see _manifest.json).
    const manifest = await readJsonFile(join(dirFor(version), '_manifest.json'));
    if (manifest && manifest[slug] && manifest[slug] !== version && Object.prototype.hasOwnProperty.call(VERSION_PAGES, manifest[slug])) {
      dirs.push(dirFor(manifest[slug]));
    }
    if (version !== DEFAULT_VERSION) dirs.push(dirFor(DEFAULT_VERSION));
  }
  for (const dir of dirs) {
    try {
      return await readFile(join(dir, slug + '.md'), 'utf8');
    } catch { /* try the next location */ }
  }
  return null;
}

${extractCodeExamples.toString()}

const buildDocsPrompts = ${buildDocsPrompts.toString()};
const PROMPTS = buildDocsPrompts(${JSON.stringify(config.url ? `the documentation at ${config.url}` : `the ${siteTitle} documentation`)});

const versionProperty = VERSION_PAGES
  ? { version: { type: 'string', description: \`Documentation version (default: \${DEFAULT_VERSION}). Available: \${Object.keys(VERSION_PAGES).join(', ')}\` } }
  : {};

const tools = [
  {
    name: 'list_pages',
    description: 'List all documentation pages with titles and descriptions',
    inputSchema: { type: 'object', properties: { ...versionProperty } },
  },
  {
    name: 'get_page',
    description: 'Get the full Markdown content of a documentation page by its slug',
    inputSchema: {
      type: 'object',
      properties: {
        slug: { type: 'string', description: 'Page slug (e.g. "quickstart" or "guides/setup")' },
        ...versionProperty,
      },
      required: ['slug'],
    },
  },
  {
    name: 'get_code_examples',
    description: 'Extract the fenced code examples from one documentation page as JSON ({ language, code, title, meta }). Optionally filter by language (exact, case-insensitive match, e.g. "js" or "bash").',
    inputSchema: {
      type: 'object',
      properties: {
        slug: { type: 'string', description: 'Page slug relative to the site, without ".md" (see list_pages).' },
        language: { type: 'string', description: 'Only return examples whose language matches exactly (case-insensitive).' },
        ...versionProperty,
      },
      required: ['slug'],
    },
  },
  {
    name: 'get_navigation',
    description: 'The docs navigation as a Markdown outline (groups, nested sections and page links), from the site\\'s sitemap.md. Without sitemap.md, returns a flat list of the pages.',
    inputSchema: { type: 'object', properties: { ...versionProperty } },
  },
  ${buildOptions.searchIndex ? `{
    name: 'search_docs',
    description: 'Search documentation by keyword. Returns matching pages with excerpts.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Search query' },
        ...versionProperty,
      },
      required: ['query'],
    },
  },` : ''}
];

async function handleToolCall(name, args) {
  if (name === 'list_pages') {
    const version = resolveVersion(args);
    const list = pagesFor(version).map(p => p.desc ? \`- **\${p.title}** (\${p.id}): \${p.desc}\` : \`- **\${p.title}** (\${p.id})\`).join('\\n');
    return \`# \${SITE}\${version !== null ? \` (version \${version})\` : ''}\\n\\n\${list}\`;
  }

  if (name === 'get_page') {
    const version = resolveVersion(args);
    const slug = args.slug;
    const content = await getPage(slug, version);
    if (!content) throw new ToolFailure(\`Page "\${slug}" not found\${version !== null ? \` in version \${version}\` : ''}. Use list_pages to see available pages.\`);
    return content;
  }

  if (name === 'get_code_examples') {
    const version = resolveVersion(args);
    const slug = String(args.slug || '').trim().replace(/^\\/+/, '').replace(/\\.md$/, '');
    const content = await getPage(slug, version);
    if (!content) throw new ToolFailure(\`Page "\${slug}" not found\${version !== null ? \` in version \${version}\` : ''}. Use list_pages to see available pages.\`);
    let examples = extractCodeExamples(content);
    if (args.language) examples = examples.filter((e) => e.language.toLowerCase() === String(args.language).toLowerCase());
    return JSON.stringify({ page: slug, version, language: args.language || null, count: examples.length, examples }, null, 2);
  }

  if (name === 'get_navigation') {
    const version = resolveVersion(args);
    try {
      return await readFile(join(dirFor(version), 'sitemap.md'), 'utf8');
    } catch { /* older build: fall back to the page list below */ }
    const lines = ['# Navigation', ''];
    for (const p of pagesFor(version)) lines.push(\`- [\${p.title}](\${p.id}.md)\`);
    return lines.join('\\n') + '\\n';
  }

  if (name === 'search_docs') {
    if (!${buildOptions.searchIndex}) return 'Search is disabled for this build.';
    const version = resolveVersion(args);
    const query = (args.query || '').toLowerCase();
    const index = await loadSearchIndex(version);
    const results = index
      .filter(p => (p.title || '').toLowerCase().includes(query) ||
                   (p.desc || '').toLowerCase().includes(query) ||
                   (p.body || '').toLowerCase().includes(query))
      .slice(0, 10);

    if (!results.length) return \`No results for "\${args.query}".\`;

    return results.map(r => {
      const body = (r.body || '').toLowerCase();
      const idx = body.indexOf(query);
      let excerpt = '';
      if (idx >= 0) {
        const start = Math.max(0, idx - 80);
        const end = Math.min(body.length, idx + query.length + 80);
        excerpt = '\\n  > ...' + (r.body || '').slice(start, end).replace(/\\n/g, ' ') + '...';
      }
      return \`- **\${r.title}** (\${r.id})\${r.desc ? ': ' + r.desc : ''}\${excerpt}\`;
    }).join('\\n');
  }

  throw new ToolFailure(\`Unknown tool: \${name}\`);
}

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + '\\n');
}

function respond(id, result) {
  send({ jsonrpc: '2.0', id, result });
}

function respondError(id, code, message) {
  send({ jsonrpc: '2.0', id, error: { code, message } });
}

const SERVER_INFO = { name: \`\${SITE} Docs MCP\`, version: '1.0.0' };
const CAPABILITIES = { tools: {}, prompts: { listChanged: false } };

function handleMessage(msg) {
  const { id, method, params } = msg;

  if (method === 'initialize') {
    const SUPPORTED = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
    const asked = params && params.protocolVersion;
    return respond(id, { protocolVersion: SUPPORTED.includes(asked) ? asked : SUPPORTED[0], capabilities: CAPABILITIES, serverInfo: SERVER_INFO });
  }
  if (method === 'notifications/initialized') return;
  if (method === 'ping') return respond(id, {});
  if (method === 'tools/list') {
    return respond(id, { tools });
  }
  if (method === 'prompts/list') {
    return respond(id, { prompts: PROMPTS.map(({ get, ...rest }) => rest) });
  }
  if (method === 'prompts/get') {
    const p = PROMPTS.find((x) => x.name === (params && params.name));
    if (!p) return respondError(id, -32602, \`Unknown prompt: \${params && params.name}\`);
    const pargs = (params && params.arguments) || {};
    for (const a of p.arguments || []) {
      if (a.required && (pargs[a.name] === undefined || pargs[a.name] === '')) return respondError(id, -32602, \`Missing required prompt argument: \${a.name}\`);
    }
    return respond(id, p.get(pargs));
  }
  if (method === 'tools/call') {
    const { name, arguments: args } = params || {};
    handleToolCall(name, args || {}).then(text => {
      respond(id, { content: [{ type: 'text', text }] });
    }).catch(e => {
      if (e instanceof ToolFailure) respond(id, { content: [{ type: 'text', text: e.message }], isError: true });
      else respondError(id, -32603, String(e && e.message || e));
    });
    return;
  }
  if (id !== undefined) {
    respondError(id, -32601, \`Method not found: \${method}\`);
  }
}

let buffer = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buffer += chunk;
  let nl;
  while ((nl = buffer.indexOf('\\n')) !== -1) {
    const line = buffer.slice(0, nl).trim();
    buffer = buffer.slice(nl + 1);
    if (!line) continue;
    try {
      handleMessage(JSON.parse(line));
    } catch {
      send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
    }
  }
});

process.stderr.write(\`\${SITE} MCP server running on stdio\\n\`);
`;

  await writeFileIfChanged(path.join(outDir, 'mcp-server.js'), server, buildOptions.incremental);
  const verNote = versioned ? `, ${Object.keys(versionPages).length} versions (default ${defaultVersion})` : '';
  console.log(`  ${pc.green('✓')} Generated mcp-server.js (${pageCount} pages${verNote}, tools: list_pages, get_page, get_code_examples, get_navigation, search_docs; 2 prompts)`);
}

function toLabel(id) {
  return id.replace(/-/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
}

async function getDirSize(dir) {
  return Math.round(await getDirBytes(dir) / 1024);
}

async function getDirBytes(dir) {
  let total = 0;
  const entries = await fs.readdir(dir, { withFileTypes: true });
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) total += await getDirBytes(p);
    else total += (await fs.stat(p)).size;
  }
  return total;
}

const MEDIA_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.svg', '.webp', '.ico']);

async function copyDocsMedia(docsDir, outDir, { locales = true, quiet = false, incremental = false, outputTracker = null } = {}) {
  if (!await pathExists(docsDir)) return;
  let copied = 0;
  async function walk(dir) {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (e.name.startsWith('_')) continue;
        await walk(full);
      } else if (MEDIA_EXTENSIONS.has(path.extname(e.name).toLowerCase())) {
        const rel = path.relative(docsDir, full);
        const dest = path.join(outDir, rel);
        await ensureDir(path.dirname(dest));
        await copyFileIfChanged(full, dest, incremental);
        if (outputTracker) outputTracker.protect(dest);
        copied++;
      }
    }
  }
  await walk(docsDir);

  // Also copy from locale docs dirs (docs.fr/ etc.)
  if (!locales) { if (copied && !quiet) console.log(`  ${pc.green('✓')} Copied ${copied} media file${copied !== 1 ? 's' : ''} from docs/`); return; }
  const parent = path.dirname(docsDir);
  const entries = await fs.readdir(parent, { withFileTypes: true });
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    const m = e.name.match(/^docs\.([a-z]{2,})$/);
    if (!m) continue;
    const locale = m[1];
    const locDir = path.join(parent, e.name);
    async function walkLoc(dir) {
      const subs = await fs.readdir(dir, { withFileTypes: true });
      for (const s of subs) {
        const full = path.join(dir, s.name);
        if (s.isDirectory()) {
          if (s.name.startsWith('_')) continue;
          await walkLoc(full);
        } else if (MEDIA_EXTENSIONS.has(path.extname(s.name).toLowerCase())) {
          const rel = path.relative(locDir, full);
          const dest = path.join(outDir, locale, rel);
          await ensureDir(path.dirname(dest));
          await copyFileIfChanged(full, dest, incremental);
          if (outputTracker) outputTracker.protect(dest);
          copied++;
        }
      }
    }
    await walkLoc(locDir);
  }

  if (copied) console.log(`  ${pc.green('✓')} Copied ${copied} media file${copied !== 1 ? 's' : ''} from docs/`);
}

async function buildLocalePages({ config, cwd, outDir, locale, i18n, siteTheme, buildOptions, hooks, basePath, specData, apiMeta, draftPageIds, pdfManifest, resolveSpecRefs, outputTracker }) {
  const { minify, incremental } = buildOptions;
  const docsDir = localeDocsDir(cwd, locale, i18n.defaultLocale);
  if (!await pathExists(docsDir)) return;

  // With tabs, locale builds keep the tab structure (per-locale sidebar overrides apply to plain sidebars only).
  const sidebar = hasTabs(config) ? config.sidebar : getSidebarForLocale(config, locale, i18n.defaultLocale);
  const localeConfig = { ...config, sidebar };
  const pageIds = getAllPageIds(localeConfig);
  const localeOutDir = path.join(outDir, locale);
  outputTracker.protect(path.join(localeOutDir, 'index.html'));
  await ensureDir(localeOutDir);

  let built = 0;
  const localePagesData = {};
  const localeParsed = [];

  const defaultDocsDir = path.join(cwd, 'docs');
  const translations = await discoverTranslations(cwd, i18n);
  await Promise.all(pageIds.map(async (id) => {
    // Untranslated pages fall back to the default-locale source so every sidebar link
    // in the locale site resolves; their canonical points at the default-locale page.
    let mdPath = path.join(docsDir, `${id}.md`);
    let untranslated = false;
    if (!await pathExists(mdPath)) {
      mdPath = path.join(defaultDocsDir, `${id}.md`);
      untranslated = true;
      if (!await pathExists(mdPath)) return;
    }
    const raw = await fs.readFile(mdPath, 'utf8');
    const result = await parsePageWithCache({
      id,
      mdPath,
      raw,
      parseOpts: {
        onWarning: untranslated ? () => {} : warnPage,
        docsRoot: untranslated ? defaultDocsDir : docsDir,
        pagePath: mdPath,
        globalAttributes: getRuntimeAttributes(config),
      },
      incremental,
    });
    let { meta, html, preprocessedMarkdown } = result;

    if (meta.draft === true) return;
    if (specData && resolveSpecRefs) html = resolveSpecRefs(html, specData);
    if (hooks.transformPage) {
      try { html = await hooks.transformPage({ id, meta, html, locale }) || html; } catch {}
    }

    const isApiPage = id.startsWith('api/') || meta.layout === 'api';
    localePagesData[id] = { meta, html, isApiPage };
    localeParsed.push({ id, meta, html, isApiPage, preprocessedMarkdown, untranslated, sourcePath: mdPath });
  }));

  const localeTitleMap = buildTitleMap(localePagesData);
  const localeNavMeta = buildNavMeta(localePagesData);
  const ogColors = ogColorsFromTheme(siteTheme);
  const siteName = config.name || 'Documentation';
  const ogJobs = collectOgJobs(localePagesData, { buildOptions, siteName, ogColors, outDir: localeOutDir, toLabel });
  await generateOgImagesForPages(ogJobs, { incremental, onOutput: file => outputTracker.add(file) });

  await writePageHtmlBatch(
    localeParsed.map(({ id, meta, html, isApiPage, untranslated }) => [
      id,
      { meta, html, isApiPage, untranslated, translated: [...(translations.get(id) || [])].sort(), destHtml: path.join(localeOutDir, `${id}.html`) },
    ]),
    async (id, { meta, html, untranslated }) => renderPage({
      config: localeConfig, siteTheme, id, meta, html, draftPageIds, specData, apiMeta, pdfManifest, locale, translations,
      ogImagePath: getOgImagePath(buildOptions, meta, id),
      titleMap: localeTitleMap,
      navMeta: localeNavMeta,
      untranslated,
      searchEnabled: buildOptions.searchIndex,
      llmsEnabled: buildOptions.llmsTxt,
    }),
    { incremental, context: { config: localeConfig, siteTheme, draftPageIds, specData, apiMeta, pdfManifest, locale, localeTitleMap, buildOptions } },
  );
  for (const id of Object.keys(localePagesData)) if (id !== 'index') outputTracker.add(path.join(localeOutDir, `${id}.html`));

  const mdDateCache = {};
  for (const { id, meta, preprocessedMarkdown, untranslated, sourcePath } of localeParsed) {
    const destMd = path.join(localeOutDir, `${id}.md`);
    // Translated pages use i18n/<locale>/docs/<id>.agent.md; untranslated fallbacks use the default docs/<id>.agent.md.
    const agentBody = await readAgentRendition(untranslated ? defaultDocsDir : docsDir, id);
    // The locale's own llms.txt and .md files live under /<locale>/, like a version folder.
    const outputMarkdown = await writePageMarkdown(destMd, preprocessedMarkdown, config, id, locale, buildOptions.llmsTxt, incremental,
      await buildAgentFrontmatter({ config, id, meta, locale, untranslated, sourcePath: path.relative(cwd, sourcePath), cwd, cache: mdDateCache }),
      agentBody, localePagesData[id]);
    if (localePagesData[id]) localePagesData[id].outputMarkdown = outputMarkdown;
    outputTracker.add(destMd);
    if (!untranslated) built++;
  }

  const publishedIds = Object.keys(localePagesData);
  if (publishedIds.length) {
    await writeRootIndexStub({ dir: localeOutDir, firstId: firstVisibleId(localeConfig, localePagesData), urlPrefix: localeUrlPrefix(locale, i18n.defaultLocale, basePath), config, outputTracker, pageIds: Object.keys(localePagesData) });
  }

  // Per-locale llms.txt, llms-full.txt, sitemap.md and search-index.json: the client loads
  // search from the locale folder, and agents get the translated index.
  if (buildOptions.llmsTxt || buildOptions.searchIndex) {
    const llmsFiles = await generateLlmsTxt({ config: localeConfig, pagesData: localePagesData, outDir: localeOutDir, version: locale, buildOptions });
    for (const file of llmsFiles) outputTracker.add(file);
  }

  if (pagesUseMath(localePagesData)) await writeKatexAssets(localeOutDir);
  // Copy shared CSS/JS/app into locale dir
  await writeSharedAssets(localeOutDir, { minify, siteTheme, incremental }, outputTracker);

  if (built) {
    console.log(`  ${pc.green('✓')} Built ${built} page${built !== 1 ? 's' : ''} for locale ${pc.cyan(locale)}`);
  }
}
