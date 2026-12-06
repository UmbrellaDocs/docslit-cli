import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { buildComponents, buildComponentChunks, chunksForHtml } from './components/index.js';
import { codePreUpgradeCss } from './components/code.js';
import { componentPageCss } from './components/page-css.js';
import { findGroupForPage, toLabel } from './sidebar.js';
import { getAnnouncement, hashAnnouncementMessage, getAllPageIds, resolveIssueUrl } from './config.js';
import {
  NAV_TOKENS_CSS, NAV_RULES_CSS, NAV_RUNTIME_JS, buildNavState, buildSidebarHtml, renderTabsBar, renderSidebarTabs,
  renderAnchors, withApiTab, docsPageAttrs, bodyClassesFor, pageClientInfo, pageHeaderHtml, esc as navEsc,
} from './nav-chrome.js';
import { hasTabs, tabIdForPage, tabLabel, resolvePageOptions, buildLayoutCss, contextualFor, normalizeContextual, pageNavMeta, isNoindexMeta, normalizeLogo } from './navigation.js';
import { WEBMCP_RUNTIME } from './webmcp.js';
import { contextualItems, contextualItemsHtml, contextualMenuHtml, CONTEXTUAL_RUNTIME } from './contextual.js';
import { renderIcon } from './nav-icons.js';
import { siteSkillName } from './site-skills.js';
import { renderMarkdown } from './unified.js';
import { criticalFontFile, themeFontFiles, fontFaceCss } from './fonts.js';
import { extractUpdates } from './changelog.js';
import { htmlUsesMath } from './math.js';
import { buildThemePickerHtml } from './theme-picker.js';
import { resolveSiteThemeSync, buildThemeCss, buildHtmlTag, buildBaseTokens, themeSignatures, themeGoogleFontsHref, themeFontFaces, themeColors } from './themes.js';
import { buildAgentDirectiveHtml, getAgentBaseUrl } from './agent-docs.js';
import {
  normalizeBasePath,
  withBasePath,
  buildAnalyticsSnippet,
  buildCustomHead,
  buildNavbarHtml,
  resolveLogo,
  buildFooterHtml,
  faviconLinks,
  applyTitleTemplate,
  organizationJsonLd,
} from './site-config.js';
import { buildLocaleSwitcherHtml, buildHreflangTags, getI18nConfig } from './i18n.js';
import { assetCacheKey, readAssetCache, writeAssetCache } from './build-cache.js';

const require = createRequire(import.meta.url);

// ── Minification helpers ──────────────────────────────────────────────────
// Used by build.js (default on) but bypassed by tests and dev mode so the
// served output stays readable for debugging. esbuild is loaded lazily via
// createRequire so dev/npx installs without esbuild still work.
function _getEsbuild() {
  try {
    return require('esbuild');
  } catch (error) {
    if (error.code === 'MODULE_NOT_FOUND' && error.message.startsWith("Cannot find module 'esbuild'")) return null;
    throw error;
  }
}

export function isEsbuildAvailable() {
  return _getEsbuild() !== null;
}

async function _minify(code, loader, incremental) {
  const esbuild = _getEsbuild();
  if (!esbuild) return code;
  const key = incremental ? assetCacheKey(code, loader, esbuild.version) : null;
  if (key) {
    const cached = await readAssetCache(key);
    if (cached !== null) return cached;
  }
  const options = loader === 'js'
    ? { loader, minify: true, legalComments: 'none' }
    : { loader, minify: true };
  const result = await esbuild.transform(code, options);
  if (key) await writeAssetCache(key, result.code);
  return result.code;
}
const _minifyJS = (code, incremental = false) => _minify(code, 'js', incremental);
/** Minify a classic app script (build-helpers: on-demand app hooks). */
export const minifyScript = _minifyJS;
const _minifyCSS = (code, incremental = false) => _minify(code, 'css', incremental);

export async function renderShell({ config: baseConfig, siteTheme = null, mode = 'dev', port = 3000, out = 'dist', pagesData = null, offline = false, draftPageIds = [], versionConfig = null, currentVersion = null, searchIndex = null, minify = false, specData = null, apiMeta = null, vendorData = null, pdfManifest = null, locale = null, titleMap = null, navMeta = null }) {
  const config = withApiTab(baseConfig, !!specData);
  const siteTitle = config.name || 'DocsLit';
  const basePath = normalizeBasePath(config.basePath);
  // Offline sites are opened via file://, so absolute ("/favicon.svg") URLs
  // resolve to the filesystem root. Root-level assets are reached relative to the
  // shell: versioned offline shells live in <version>/, one level below them.
  const offlineAssetPrefix = offline && versionConfig && currentVersion
    ? '../'.repeat(String(currentVersion).split('/').filter(Boolean).length) : '';
  const logo = resolveLogo(config, { basePath, offline, assetPrefix: offlineAssetPrefix });
  const tabsOn = hasTabs(config);
  const isHybrid = specData && (config.sidebar || []).length > 0 && !tabsOn;
  const i18n = getI18nConfig(config);
  const currentLocale = locale || i18n.defaultLocale;
  const chrome = buildSiteChrome(config, { basePath, offline, locale: currentLocale, pageId: '', assetPrefix: offline ? (offlineAssetPrefix || './') : '' });
  const hrefPrefix = `${basePath}${currentLocale !== i18n.defaultLocale ? `/${currentLocale}` : ''}${currentVersion ? `/${currentVersion}` : ''}`;
  const nav = buildNavState({ config, activePageId: null, locale: currentLocale, basePath, hrefPrefix, offline, navMeta, knownIds: new Set(getAllPageIds(config)) });

  let apiSidebarHtml = null;
  let hybridLinks = null;
  let sidebarHtml;

  if (tabsOn) {
    if (specData) nav.apiSidebarHtml = buildApiSidebarHtml(specData, null, apiMeta, offline, nav.hrefFor);
    sidebarHtml = buildSidebarHtml(config, draftPageIds, null, null, offline, titleMap, nav);
  } else if (isHybrid) {
    const firstApiPage = getFirstApiPageId(specData);
    const firstDocPage = getFirstDocPageId(config);
    sidebarHtml = buildSidebarHtml(config, draftPageIds, null, 'api/', offline, titleMap, nav)
      + (firstApiPage ? buildSidebarModeLink(firstApiPage, 'API Reference', _apiIcon, offline, nav.hrefFor) : '');
    apiSidebarHtml = buildApiSidebarHtml(specData, null, apiMeta, offline, nav.hrefFor)
      + (firstDocPage ? buildSidebarModeLink(firstDocPage, 'Documentation', _docsIcon, offline, nav.hrefFor) : '');
    hybridLinks = firstApiPage && firstDocPage ? { apiPage: firstApiPage, docsPage: firstDocPage, initialMode: 'docs' } : null;
  } else {
    sidebarHtml = buildSidebarHtml(config, draftPageIds, null, null, offline, titleMap, nav);
  }
  const shellOptions = resolvePageOptions(config, {});
  const shellPageAttrs = docsPageAttrs({ layout: 'guide', hideToc: false, hideNav: shellOptions.hideNav, tocDepth: shellOptions.tocDepth }, nav);
  const navChromeProps = { navbarCta: chrome.navbarCta, navbarLinks: chrome.navbarLinks, localeSwitcher: chrome.localeSwitcher, basePath, logo, nav };
  const layoutProps = { nav, pageAttrs: shellPageAttrs, mobileExtras: chrome.navbarMobile };
  const bodyClass = bodyClassesFor(nav).join(' ');

  const versionScript = versionConfig
    ? `<script>window.__DOCSLIT_VERSIONS__ = ${JSON.stringify({ current: currentVersion, default: versionConfig.default, list: versionConfig.list })};</script>`
    : '';
  const issueBase = resolveIssueUrl(config);
  const editUrlScript = (config.editUrl
    ? `<script>window.__DOCSLIT_EDIT_URL__ = ${JSON.stringify(config.editUrl)};</script>`
    : '') + (issueBase ? `<script>window.__DOCSLIT_ISSUE_URL__ = ${JSON.stringify(issueBase)};</script>` : '')
    + (typeof config.seo?.titleTemplate === 'string' ? `<script>window.__DOCSLIT_TITLE_TEMPLATE__ = ${JSON.stringify(config.seo.titleTemplate)};</script>` : '');
  const basePathScript = `<script>window.__DOCSLIT_BASE_PATH__=${JSON.stringify(basePath)};window.__DOCSLIT_LOCALE__=${JSON.stringify(currentLocale)};</script>`;
  const playgroundScript = config.playground?.proxyUrl
    ? `<script>window.__DOCSLIT_PLAYGROUND_PROXY__=${JSON.stringify(config.playground.proxyUrl)};</script>`
    : '';
  const webmcpScript = config.agents?.webmcp === true ? '<script>window.__DOCSLIT_WEBMCP__=true;</script>' : '';
  const siteUrlScript = config.url
    ? `<script>window.__DOCSLIT_SITE_URL__=${JSON.stringify(config.url.replace(/\/$/, ''))};window.__DOCSLIT_MCP_NAME__=${JSON.stringify(siteSkillName(config))};</script>`
    : '';
  const feedbackScript = buildFeedbackScript(config);
  const contextualScript = buildContextualScript(config);
  const versionSelectorHtml = versionConfig ? buildVersionSelector(versionConfig, currentVersion, offline) : '';
  const importMap = buildImportMap(mode, vendorData);
  const announcementChrome = await buildAnnouncementChrome({ config, versionConfig, currentVersion, offline });
  const resolvedTheme = siteTheme ?? resolveSiteThemeSync(config);
  const htmlTag = buildHtmlTag(resolvedTheme, currentLocale);

  if (offline) {
    const rawStyles = buildStyles(resolvedTheme).replace(/^<style>\n?/, '').replace(/<\/style>$/, '');
    const offlineLoaderScript = buildOfflineLoader();
    const rawApp = buildAppScript('static', offlineLoaderScript, '', true);
    const [minStyles, minComponents, minApp] = minify
      ? await Promise.all([_minifyCSS(rawStyles), _minifyJS(buildComponents()), _minifyJS(rawApp)])
      : [rawStyles, buildComponents(), rawApp];
    const offlineStyles = minify ? `<style>${minStyles}</style>` : buildStyles(resolvedTheme);
    const offlineComponents = minComponents;
    const offlineApp = minApp;

    return `<!DOCTYPE html>
${htmlTag}
<head>
  <meta charset="UTF-8" />
  ${buildThemeInit(resolvedTheme)}
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta name="description" content="${escHtml(config.description || siteTitle)}">
  ${chrome.favicon}
  <title>${siteTitle} — DocsLit</title>
  ${announcementChrome.head}
  ${chrome.head}
  ${offlineStyles}
  ${chrome.layoutStyle}
  ${chrome.cssLink}
</head>
<body${bodyClass ? ` class="${bodyClass}"` : ''}>
${announcementChrome.html}
${buildNavHtml(siteTitle, versionSelectorHtml, hybridLinks, offline, navChromeProps)}
${renderTabsBar(nav)}
${buildSearchOverlayHtml(offline)}
<div class="sidebar-overlay" id="sidebar-overlay"></div>

${buildMainLayoutHtml(sidebarHtml, siteTitle, '<div class="loading-state">Loading…</div>', 'Loading…', false, apiSidebarHtml, offline, '', layoutProps)}
${chrome.footer}
${buildThemePickerHtml(resolvedTheme)}

${versionScript}
${editUrlScript}
${basePathScript}
${playgroundScript}
${siteUrlScript}
${webmcpScript}
${feedbackScript}
${contextualScript}
${announcementChrome.hashScript}
<script type="importmap">${importMap}</script>
<script type="module">
${offlineComponents}
</script>
<script>
${offlineApp}
</script>
</body>
</html>`;
  }

  const wsScript = mode === 'dev' ? buildWsScript(port) : '';
  const loaderScript = mode === 'dev' ? buildDevLoader() : buildStaticLoader();
  const rawStyles = buildStyles(resolvedTheme).replace(/^<style>\n?/, '').replace(/<\/style>$/, '');
  const rawComponents = buildComponents();
  const rawApp = buildAppScript(mode, loaderScript, wsScript, false);

  const [minStyles, minComponents, minApp] = minify
    ? await Promise.all([_minifyCSS(rawStyles), _minifyJS(rawComponents), _minifyJS(rawApp)])
    : [rawStyles, rawComponents, rawApp];

  const stylesBlock = minify ? `<style>${minStyles}</style>` : buildStyles(resolvedTheme);
  const componentsBlock = minComponents;
  const appBlock = minApp;

  return `<!DOCTYPE html>
${htmlTag}
<head>
  <meta charset="UTF-8" />
  ${buildThemeInit(resolvedTheme)}
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta name="description" content="${escHtml(config.description || siteTitle)}">
  ${chrome.favicon}
  <title>${siteTitle} — DocsLit</title>
  ${announcementChrome.head}
  ${chrome.head}
  ${chrome.analytics}
  ${buildFontLinks(resolvedTheme, offline, { mode })}
  ${stylesBlock}
  ${chrome.layoutStyle}
  ${chrome.cssLink}
</head>
<body${bodyClass ? ` class="${bodyClass}"` : ''}>
${announcementChrome.html}
${buildNavHtml(siteTitle, versionSelectorHtml, hybridLinks, false, navChromeProps)}
${renderTabsBar(nav)}
${buildSearchOverlayHtml()}
<div class="sidebar-overlay" id="sidebar-overlay"></div>

${buildMainLayoutHtml(sidebarHtml, siteTitle, '<div class="loading-state">Loading…</div>', 'Loading…', false, apiSidebarHtml, false, '', layoutProps)}
${chrome.footer}
${buildThemePickerHtml(resolvedTheme)}

${versionScript}
${editUrlScript}
${basePathScript}
${playgroundScript}
${siteUrlScript}
${webmcpScript}
${feedbackScript}
${contextualScript}
${announcementChrome.hashScript}
${pdfManifest ? `<script>window.__DOCSLIT_PDF__ = ${JSON.stringify(pdfManifest)};</script>\n` : ''}
<script type="importmap">${importMap}</script>
<script type="module">
${componentsBlock}
</script>
<script>
${appBlock}
</script>
</body>
</html>`;
}

export async function renderPage({ config: baseConfig, siteTheme = null, id, meta, html, draftPageIds = [], versionConfig = null, currentVersion = null, specData = null, apiMeta = null, pdfManifest = null, locale = null, ogImagePath = null, titleMap = null, navMeta = null, untranslated = false, translations = null, searchEnabled = true, llmsEnabled = baseConfig.build?.llmsTxt !== false }) {
  if (_prerender) html = await _prerender(html, id);
  const config = withApiTab(baseConfig, !!specData);
  const basePath = normalizeBasePath(config.basePath);
  const i18n = getI18nConfig(config);
  const currentLocale = locale || i18n.defaultLocale;
  const tabsOn = hasTabs(config);
  const isHybridEarly = specData && (config.sidebar || []).length > 0 && !tabsOn;
  const localePrefixEarly = currentLocale !== i18n.defaultLocale ? `/${currentLocale}` : '';
  const hrefPrefix = `${basePath}${localePrefixEarly}${currentVersion ? `/${currentVersion}` : ''}`;
  const pageOptions = resolvePageOptions(config, meta);
  const nav = buildNavState({ config, activePageId: id, activeMeta: meta, locale: currentLocale, basePath, hrefPrefix, offline: false, navMeta, knownIds: new Set(getAllPageIds(config)) });
  if (tabsOn && specData) nav.apiSidebarHtml = buildApiSidebarHtml(specData, id.startsWith('api/') || meta.layout === 'api' ? id : null, apiMeta, false, nav.hrefFor);
  const sidebarHtml = buildSidebarHtml(config, draftPageIds, id, isHybridEarly ? 'api/' : null, false, titleMap, nav);
  const siteTitle = config.name || 'DocsLit';
  const logo = resolveLogo(config, { basePath });
  const versionSelectorHtml = versionConfig ? buildVersionSelector(versionConfig, currentVersion) : '';
  const versionScript = versionConfig
    ? `<script>window.__DOCSLIT_VERSIONS__ = ${JSON.stringify({ current: currentVersion, default: versionConfig.default, list: versionConfig.list })};</script>`
    : '';
  const issueBase = resolveIssueUrl(config);
  const editUrlScript = (config.editUrl
    ? `<script>window.__DOCSLIT_EDIT_URL__ = ${JSON.stringify(config.editUrl)};</script>`
    : '') + (issueBase ? `<script>window.__DOCSLIT_ISSUE_URL__ = ${JSON.stringify(issueBase)};</script>` : '')
    + (typeof config.seo?.titleTemplate === 'string' ? `<script>window.__DOCSLIT_TITLE_TEMPLATE__ = ${JSON.stringify(config.seo.titleTemplate)};</script>` : '');
  const basePathScript = `<script>window.__DOCSLIT_BASE_PATH__=${JSON.stringify(basePath)};window.__DOCSLIT_LOCALE__=${JSON.stringify(currentLocale)};</script>`;
  const playgroundScript = config.playground?.proxyUrl
    ? `<script>window.__DOCSLIT_PLAYGROUND_PROXY__=${JSON.stringify(config.playground.proxyUrl)};</script>`
    : '';
  const webmcpScript = config.agents?.webmcp === true ? '<script>window.__DOCSLIT_WEBMCP__=true;</script>' : '';
  const siteUrlScript = config.url
    ? `<script>window.__DOCSLIT_SITE_URL__=${JSON.stringify(config.url.replace(/\/$/, ''))};window.__DOCSLIT_MCP_NAME__=${JSON.stringify(siteSkillName(config))};</script>`
    : '';
  const feedbackScript = buildFeedbackScript(config);
  const contextualScript = buildContextualScript(config);

  const pageTitle = meta.title || toLabel(id);
  const desc = meta.description || meta.desc || pageOptions.subtitle || config.description || '';
  const baseUrl = (config.url || '').replace(/\/$/, '');
  const localePrefix = currentLocale !== i18n.defaultLocale ? `/${currentLocale}` : '';
  const versionPrefix = currentVersion ? `/${currentVersion}` : '';
  const pathPrefix = `${basePath}${localePrefix}${versionPrefix}`;
  // An untranslated page served in a locale folder is a copy of the default-locale page.
  const canonicalPrefix = untranslated ? `${basePath}${versionPrefix}` : pathPrefix;
  const canonicalUrl = baseUrl ? `${baseUrl}${canonicalPrefix}/${id}` : '';

  const depth = id.split('/').length - 1;
  const assetPrefix = '../'.repeat(depth);
  const importMap = buildImportMap('static', null, assetPrefix);
  const chrome = buildSiteChrome(config, { basePath, locale: currentLocale, pageId: id, assetPrefix, translatedLocales: translations?.get(id) || new Set(), untranslated });

  let seoTags = '';
  if (desc) seoTags += `\n  <meta name="description" content="${escHtml(desc)}">`;
  if (canonicalUrl) {
    seoTags += `\n  <link rel="canonical" href="${escHtml(canonicalUrl)}">`;
    seoTags += `\n  <meta property="og:url" content="${escHtml(canonicalUrl)}">`;
  }
  seoTags += `\n  <link rel="alternate" type="text/markdown" href="${escHtml(`${pathPrefix}/${id}.md`)}">`;
  // Per-page changelog feed (default locale; versioned sites: the default version only), see writeUpdateFeeds.
  if (canonicalUrl && !untranslated && currentLocale === i18n.defaultLocale
      && (!currentVersion || currentVersion === versionConfig?.default) && extractUpdates(html).length) {
    seoTags += `\n  <link rel="alternate" type="application/rss+xml" title="${escHtml(`${pageTitle} \u2013 ${siteTitle}`)}" href="${escHtml(`${canonicalUrl}.rss.xml`)}">`;
  }
  seoTags += `\n  <meta property="og:type" content="article">`;
  seoTags += `\n  <meta property="og:title" content="${escHtml(pageTitle)}">`;
  seoTags += `\n  <meta property="og:site_name" content="${escHtml(siteTitle)}">`;
  if (desc) seoTags += `\n  <meta property="og:description" content="${escHtml(desc)}">`;
  const ogEnabled = config.ogImage !== false && meta.ogImage !== false;
  if (ogEnabled && ogImagePath && baseUrl) {
    const ogUrl = `${baseUrl}${pathPrefix}/${ogImagePath}`;
    seoTags += `\n  <meta property="og:image" content="${escHtml(ogUrl)}">`;
    seoTags += `\n  <meta name="twitter:card" content="summary_large_image">`;
    seoTags += `\n  <meta name="twitter:image" content="${escHtml(ogUrl)}">`;
  } else {
    seoTags += `\n  <meta name="twitter:card" content="summary">`;
  }
  seoTags += `\n  <meta name="twitter:title" content="${escHtml(pageTitle)}">`;
  if (desc) seoTags += `\n  <meta name="twitter:description" content="${escHtml(desc)}">`;
  if (chrome.hreflang) seoTags += `\n  ${chrome.hreflang}`;

  const jsonLd = { '@context': 'https://schema.org', '@type': 'TechArticle', headline: pageTitle, name: pageTitle, isPartOf: { '@type': 'WebSite', name: siteTitle } };
  if (desc) jsonLd.description = desc;
  if (canonicalUrl) jsonLd.url = canonicalUrl;
  if (baseUrl) jsonLd.isPartOf.url = baseUrl;
  const orgNode = organizationJsonLd(config, normalizeLogo(config.logo)?.light || config.favicon || 'favicon.svg');
  if (orgNode) jsonLd.publisher = orgNode;

  const groupName = findGroupForPage(config.sidebar || [], id);
  const activeTab = tabsOn ? (config.tabs || []).find((t) => t.id === nav.activeTabId) : null;
  const crumbParts = [activeTab ? tabLabel(activeTab, currentLocale) : '', groupName].filter(Boolean).filter((p, i, a) => i === 0 || p.toLowerCase() !== a[i - 1].toLowerCase());
  const breadcrumbText = crumbParts.length ? `${crumbParts.map(escHtml).join(' › ')} › ${escHtml(pageTitle)}` : escHtml(pageTitle);
  const isApiPage = id.startsWith('api/') || meta.layout === 'api';
  const apiClass = isApiPage ? ' api-layout' : '';
  const isHybrid = specData && (config.sidebar || []).length > 0 && !tabsOn;

  let docsSidebarHtml = sidebarHtml;
  let apiSidebarHtml = null;
  let hybridLinks = null;

  if (isHybrid) {
    const firstApiPage = getFirstApiPageId(specData);
    const firstDocPage = getFirstDocPageId(config);
    apiSidebarHtml = buildApiSidebarHtml(specData, isApiPage ? id : null, apiMeta, false, nav.hrefFor)
      + (firstDocPage ? buildSidebarModeLink(firstDocPage, 'Documentation', _docsIcon, false, nav.hrefFor) : '');
    docsSidebarHtml += firstApiPage ? buildSidebarModeLink(firstApiPage, 'API Reference', _apiIcon, false, nav.hrefFor) : '';
    hybridLinks = firstApiPage && firstDocPage ? { apiPage: firstApiPage, docsPage: firstDocPage, initialMode: isApiPage ? 'api' : 'docs' } : null;
  } else if (isApiPage && specData && !tabsOn) {
    docsSidebarHtml = buildApiSidebarHtml(specData, id, apiMeta, false, nav.hrefFor);
    apiSidebarHtml = null;
  }

  const announcementChrome = await buildAnnouncementChrome({ config, versionConfig, currentVersion });
  const resolvedTheme = siteTheme ?? resolveSiteThemeSync(config);
  const htmlTag = buildHtmlTag(resolvedTheme, currentLocale, '/' + id);
  // Non-default locales have their own llms.txt under /<locale>/ (versions and i18n don't combine).
  const agentDirective = buildAgentDirectiveHtml(config, currentVersion || (currentLocale !== i18n.defaultLocale ? currentLocale : null), llmsEnabled);
  const siteUrl = (config.url || '').replace(/\/$/, '');
  const header = pageHeaderHtml(config, id, meta);
  const metaBarHtml = header.after + injectPageMeta(config, meta, id, pdfManifest, assetPrefix, siteUrl, hrefPrefix);
  const pageContent = (header.before ? html.replace(/<h1/, header.before + '<h1') : html).replace(/<\/h1>/, '</h1>' + metaBarHtml);
  const pageInfo = pageClientInfo(config, id, meta);
  const pageAttrs = docsPageAttrs({ ...pageInfo, tab: nav.activeTabId || pageInfo.tab }, nav);
  const robotsTag = (isNoindexMeta(meta) || nav.hidden.has(id)) ? '\n  <meta name="robots" content="noindex">' : '';
  const documentTitle = pageOptions.headline || applyTitleTemplate(config.seo?.titleTemplate, pageTitle, siteTitle);
  const bodyClasses = [apiClass.trim(), ...bodyClassesFor(nav)].filter(Boolean).join(' ');

  const page = `<!DOCTYPE html>
${htmlTag}
<head>
  <meta charset="UTF-8" />
  ${buildThemeInit(resolvedTheme)}
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  ${chrome.favicon}
  <title>${escHtml(documentTitle)}</title>${robotsTag}${seoTags}
  ${announcementChrome.head}
  ${chrome.head}
  ${chrome.analytics}
  <script type="application/ld+json">${JSON.stringify(jsonLd)}</script>
  ${buildFontLinks(resolvedTheme, false, { assetPrefix })}
  <link rel="stylesheet" href="${assetPrefix}${_asset('docslit.css')}">
  ${htmlUsesMath(html) ? `<link rel="stylesheet" href="${assetPrefix}katex/katex.min.css">` : ''}
  ${chrome.layoutStyle}
  ${chrome.cssLink}
</head>
<body class="${bodyClasses}">
${agentDirective}
${announcementChrome.html}
${buildNavHtml(siteTitle, versionSelectorHtml, hybridLinks, false, { navbarCta: chrome.navbarCta, navbarLinks: chrome.navbarLinks, localeSwitcher: chrome.localeSwitcher, basePath, logo, nav, searchEnabled })}
${renderTabsBar(nav)}
${searchEnabled ? buildSearchOverlayHtml() : ''}
<div class="sidebar-overlay" id="sidebar-overlay"></div>

${buildMainLayoutHtml(docsSidebarHtml, siteTitle, pageContent, breadcrumbText, isApiPage, apiSidebarHtml, false, pageOptions.hideFeedback ? ' data-feedback-off' : '', { nav, pageAttrs, mobileExtras: chrome.navbarMobile })}
${chrome.footer}
${buildThemePickerHtml(resolvedTheme)}

${versionScript}
${editUrlScript}
${basePathScript}
${playgroundScript}
${siteUrlScript}
${webmcpScript}
${feedbackScript}
${contextualScript}
${announcementChrome.hashScript}
${pdfManifest ? `<script>window.__DOCSLIT_PDF__ = ${JSON.stringify(pdfManifest)};</script>\n` : ''}
<script>window.__DOCSLIT_PAGE_ID__ = ${JSON.stringify(id)};</script>
<script type="importmap">${importMap}</script>
<!--docslit-preload-->
<script type="module" src="${assetPrefix}${_asset('docslit-core.js')}"></script>
<script defer src="${assetPrefix}${_asset('docslit-app.js')}"></script>
</body>
</html>`;
  // Static pages load the small core module, which imports each component family on demand.
  // Preload the families this page uses so they download in parallel with the core.
  const preloads = chunksForHtml(page, _componentTagChunks())
    .map((c) => `<link rel="modulepreload" href="${assetPrefix}${_asset(`docslit-c-${c}.js`)}">`).join('\n');
  return page.replace('<!--docslit-preload-->', preloads);
}

let _tagChunksCache = null;
function _componentTagChunks() {
  return (_tagChunksCache ??= buildComponentChunks().tagChunks);
}

export async function buildStylesFile({ minify = false, siteTheme = null, incremental = false } = {}) {
  const resolved = siteTheme ?? resolveSiteThemeSync(null);
  const raw = buildStyles(resolved).replace(/^<style>\n?/, '').replace(/<\/style>$/, '');
  return minify ? _minifyCSS(raw, incremental) : raw;
}

export async function buildComponentsFile(mode = 'static', { minify = false, incremental = false } = {}) {
  const raw = buildComponents();
  return minify ? _minifyJS(raw, incremental) : raw;
}

/**
 * Component modules of a static build, keyed by file name: the full bundle (docslit.js, kept for
 * anything that loads it directly), the core module pages load (docslit-core.js) and one module
 * per component family (docslit-c-<family>.js). All are written next to each other.
 * With hashed: true, the core and family modules are named by content hash under docslit-assets/
 * and the result is { files: { relPath: source }, names: { 'docslit-core.js': relPath, ... } }.
 */
export async function buildComponentFiles({ minify = false, incremental = false, hashed = false } = {}) {
  const min = (src) => (minify ? _minifyJS(src, incremental) : src);
  if (!hashed) {
    const { core, chunks } = buildComponentChunks();
    const entries = [['docslit.js', buildComponents()], ['docslit-core.js', core], ...Object.entries(chunks).map(([name, src]) => [`docslit-c-${name}.js`, src])];
    const out = await Promise.all(entries.map(async ([file, src]) => [file, await min(src)]));
    return Object.fromEntries(out);
  }
  // Family modules don't name the core (they import it through the import map), so hash them
  // first, then build the core with their hashed names in its loader table.
  const { chunks } = buildComponentChunks();
  const files = { 'docslit.js': await min(buildComponents()) };
  const names = {};
  const chunkFiles = {};
  await Promise.all(Object.entries(chunks).map(async ([name, src]) => {
    const code = await min(src);
    const rel = hashedAssetName(`docslit-c-${name}.js`, code);
    names[`docslit-c-${name}.js`] = rel;
    chunkFiles[name] = rel.slice(ASSET_DIR.length + 1);
    files[rel] = code;
  }));
  const core = await min(buildComponentChunks(chunkFiles).core);
  names['docslit-core.js'] = hashedAssetName('docslit-core.js', core);
  files[names['docslit-core.js']] = core;
  return { files, names };
}

// ── Hashed static assets ─────────────────────────────────────────────────────
// Static pages load content-hashed copies of the shared assets from this folder, so hosts can
// cache them for a year (Cache-Control: immutable): a changed file always gets a new name.
export const ASSET_DIR = 'docslit-assets';
let _assetNames = null;

/** docslit-assets/<base>.<hash>.<ext> for a file's content. */
export function hashedAssetName(name, src) {
  const hash = createHash('sha256').update(src).digest('hex').slice(0, 10);
  const base = name.slice(name.lastIndexOf('/') + 1);
  const dot = base.lastIndexOf('.');
  return `${ASSET_DIR}/${base.slice(0, dot)}.${hash}${base.slice(dot)}`;
}

let _prerender = null;
/** Set by static builds: async (html, pageId) => html with presentational components rendered (src/ssr.js). */
export function setPrerender(fn) { _prerender = fn; }

/** Set by the build (logical name -> hashed path); null restores the plain names. */
export function setAssetNames(names) { _assetNames = names; }

function _asset(name) { return _assetNames?.[name] || name; }

export async function buildAppFile(mode = 'static', { minify = false, incremental = false, hooks = null } = {}) {
  const loaderScript = mode === 'dev' ? buildDevLoader() : buildStaticLoader();
  const wsScript = mode === 'dev' ? buildWsScript(3000) : '';
  const raw = buildAppScript(mode, loaderScript, wsScript, false, hooks);
  return minify ? _minifyJS(raw, incremental) : raw;
}

export async function buildOfflineThemeInitFile({ minify = false, siteTheme = null } = {}) {
  const raw = buildThemeInitCode(siteTheme) + buildA11yInitCode();
  return minify ? _minifyJS(raw) : raw;
}

export async function buildOfflineAppFile({ minify = false } = {}) {
  const loaderScript = buildOfflineLoader();
  const raw = buildAppScript('static', loaderScript, '', true);
  return minify ? _minifyJS(raw) : raw;
}

// Lit bundles from src/vendor/ (see scripts/download-vendor.js), keyed by import
// specifier. Static builds copy them into <site>/docslit-vendor/ so published sites
// run the exact Lit version DocsLit was tested with and load nothing from a CDN.
export const LIT_VENDOR_FILES = {
  'lit': 'lit.js',
  'lit/decorators.js': 'lit-decorators.js',
  'lit/directives/unsafe-html.js': 'lit-unsafe-html.js',
  '@lit/reactive-element': 'reactive-element.js',
  'lit-html': 'lit-html.js',
  'lit-element/lit-element.js': 'lit-element.js',
};
export const LIT_VENDOR_DIR = 'docslit-vendor';

/**
 * @param {'dev'|'static'} mode
 * @param {object|null} vendorData offline builds: specifier -> bundle source, inlined as data: URLs
 * @param {string} assetPrefix static builds: relative path from the page to the folder holding docslit.js
 */
export function buildImportMap(mode, vendorData = null, assetPrefix = '') {
  const imports = {};
  for (const [key, file] of Object.entries(LIT_VENDOR_FILES)) {
    if (mode === 'dev') imports[key] = `/vendor/${file}`;
    else if (vendorData) imports[key] = 'data:text/javascript;base64,' + Buffer.from(vendorData[key]).toString('base64');
    else imports[key] = `${assetPrefix || './'}${_asset(`${LIT_VENDOR_DIR}/${file}`)}`;
  }
  // Static family modules import the shared helpers as "docslit-core" (see components/index.js).
  if (mode !== 'dev' && !vendorData) imports['docslit-core'] = `${assetPrefix || './'}${_asset('docslit-core.js')}`;
  return JSON.stringify({ imports });
}

function buildThemeInitCode(resolved = null) {
  const themed = resolved && resolved.themeName && resolved.themeName !== 'default';
  const mode = resolved?.appearance || (themed ? 'system' : 'legacy');
  const strict = Boolean(resolved?.strict);
  const colors = themeColors(resolved || { dark: {}, light: {} });
  const picker = Boolean(resolved?.picker);
  // Runs before first paint: sets the light/dark class, the theme-color meta and (picker only) the theme/palette from the URL or storage.
  return `(function(){
      var D=${JSON.stringify(mode)},S=${strict},C=${JSON.stringify(colors)},h=document.documentElement,ls=null;
      try{ls=window.localStorage}catch(e){}
      function get(k){try{return ls&&ls.getItem(k)}catch(e){return null}}
      ${picker ? `try{var q=new URLSearchParams(location.search),SIG=${JSON.stringify(themeSignatures())},t=q.get('theme')||get('docslit-pick-theme'),p=q.get('palette')||get('docslit-pick-palette');
      if(t&&/^[a-z-]+$/.test(t)){if(t==='default'||t==='classic')h.removeAttribute('data-theme-name');else h.setAttribute('data-theme-name',t);if(!p)p=SIG[t]||'teal';}
      if(p&&/^[a-z-]+$/.test(p)){if(p==='teal'&&(!t||t==='default'||t==='classic'))h.removeAttribute('data-theme');else h.setAttribute('data-theme',p);}
      }catch(e){}` : ''}
      var s=S?(D==='legacy'?'system':D):(get('docslit-theme')||(D==='legacy'?'system':D));
      function a(m){
        h.classList.remove('light','dark');
        if(m==='light')h.classList.add('light');
        else if(m==='dark')h.classList.add('dark');
        else if(window.matchMedia('(prefers-color-scheme:dark)').matches)h.classList.add('dark');
        else if(D!=='legacy')h.classList.add('light');
        var t=document.querySelector('meta[name="theme-color"]');
        if(!t){t=document.createElement('meta');t.name='theme-color';document.head.appendChild(t);}
        t.setAttribute('content',h.classList.contains('light')?C.light:C.dark);
      }
      a(s);window.__themeMode=s;window.__themeStrict=S;window.__applyThemeMode=a;
      window.matchMedia('(prefers-color-scheme:dark)').addEventListener('change',function(){if(!S&&(get('docslit-theme')||(D==='legacy'?'system':D))==='system')a('system');});
    })();`;
}

function buildA11yInitCode() {
  return `(function(){
      var h=document.documentElement;
      var ts=parseInt(localStorage.getItem('docslit-a11y-textsize'))||0;
      if(ts){h.classList.add('a11y-text-'+(ts>0?'p':'m')+Math.abs(ts));}
      if(localStorage.getItem('docslit-a11y-contrast')==='1')h.classList.add('a11y-contrast');
      if(localStorage.getItem('docslit-a11y-grayscale')==='1')h.classList.add('a11y-grayscale');
      if(localStorage.getItem('docslit-a11y-underline')==='1')h.classList.add('a11y-underline');
    })();`;
}

function buildThemeInit(resolved = null) {
  return `<script>${buildThemeInitCode(resolved)}${buildA11yInitCode()}</script>`;
}

/**
 * Web fonts. Static pages preload the body font's Latin file; its @font-face rules are in the
 * stylesheet (see build-helpers.js). The dev server serves the same files from /vendor/fonts/.
 * Offline sites (file://, where browsers block local web fonts) and themes whose fonts are not
 * self-hosted keep the non-blocking Google Fonts stylesheet.
 */
function buildFontLinks(resolved = null, offline = false, { mode = 'static', assetPrefix = '' } = {}) {
  if (offline) return '';
  const critical = criticalFontFile(resolved);
  if (critical && mode === 'dev') {
    const preload = `<link rel="preload" href="/vendor/fonts/${critical}" as="font" type="font/woff2" crossorigin>`;
    return `${preload}\n  <style>${fontFaceCss(themeFontFiles(resolved), (file) => `/vendor/fonts/${file}`)}</style>`;
  }
  const hashed = critical && _assetNames?.[`font:${critical}`];
  if (hashed) return `<link rel="preload" href="${assetPrefix}${hashed}" as="font" type="font/woff2" crossorigin>`;
  return buildGoogleFontLinks(resolved);
}

function buildGoogleFontLinks(resolved) {
  const href = themeGoogleFontsHref(resolved) || 'https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&family=JetBrains+Mono:wght@400;500;600&display=swap';
  // Load the web-font stylesheet without blocking first paint: every theme ships
  // metric-matched fallback faces, so text renders at once and swaps in place.
  return `<link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="${href}" rel="stylesheet" media="print" onload="this.media='all'">
  <noscript><link href="${href}" rel="stylesheet"></noscript>`;
}

async function buildAnnouncementChrome({ config, versionConfig, currentVersion, offline = false }) {
  const announcement = getAnnouncement(config, currentVersion, versionConfig);
  if (!announcement) {
    return { head: '', html: '', hashScript: '' };
  }

  const hash = hashAnnouncementMessage(announcement.message);
  const messageHtml = (await renderMarkdown(
    announcement.message,
    [],
    currentVersion ? { versionSlug: currentVersion, basePath: normalizeBasePath(config.basePath) } : {},
  )).trim();
  const type = escHtml(announcement.type || 'neutral');
  const dismissible = announcement.dismissible !== false;
  const dismissBtn = dismissible
    ? `<button class="announcement-dismiss" type="button" aria-label="Dismiss announcement"${offline ? '' : ' onclick="dismissAnnouncement()"'}>✕</button>`
    : '';

  const head = `<script>(function(){try{if(localStorage.getItem('docslit-announcement')===${JSON.stringify(hash)})document.documentElement.classList.add('announcement-dismissed');}catch(e){}})();</script>`;
  // The banner is position: fixed, so the page is offset by --announcement-h.
  // Measure it as soon as it is parsed (stylesheets have loaded by then), so the
  // first paint already has the right offset instead of the deferred runtime
  // pushing the whole page down later (a large layout shift).
  const measure = `<script>(function(){var d=document.documentElement,e=document.getElementById('announcement-banner');if(e&&!d.classList.contains('announcement-dismissed'))d.style.setProperty('--announcement-h',e.offsetHeight+'px');})();</script>`;
  const html = `<div class="announcement-banner announcement-${type}" id="announcement-banner" data-layout-item="banner" role="region" aria-label="Announcement"><div class="announcement-inner">${messageHtml}</div>${dismissBtn}</div>${measure}`;
  const hashScript = `<script>window.__DOCSLIT_ANNOUNCEMENT_HASH__=${JSON.stringify(hash)};</script>`;

  return { head, html, hashScript };
}

function buildAnnouncementRuntime() {
  return `
(function(){
  if (!window.__DOCSLIT_ANNOUNCEMENT_HASH__) return;
  var hash = window.__DOCSLIT_ANNOUNCEMENT_HASH__;
  function syncAnnouncementLayout() {
    var el = document.getElementById('announcement-banner');
    var h = el && !document.documentElement.classList.contains('announcement-dismissed') ? el.offsetHeight : 0;
    document.documentElement.style.setProperty('--announcement-h', h + 'px');
  }
  window.dismissAnnouncement = function() {
    try { localStorage.setItem('docslit-announcement', hash); } catch(e) {}
    document.documentElement.classList.add('announcement-dismissed');
    syncAnnouncementLayout();
  };
  syncAnnouncementLayout();
  window.addEventListener('resize', syncAnnouncementLayout);
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(syncAnnouncementLayout);
})();`;
}

function buildSiteChrome(config, { basePath = '', offline = false, locale = 'en', pageId = '', assetPrefix = '', translatedLocales = null, untranslated = false } = {}) {
  const i18n = getI18nConfig(config);
  let cssLink = '';
  if (config.css) {
    const cssHref = assetPrefix
      ? assetPrefix + String(config.css).replace(/^\//, '')
      : withBasePath(basePath, '/' + String(config.css).replace(/^\//, ''));
    cssLink = `<link rel="stylesheet" href="${escHtml(cssHref)}">`;
  }
  const navbar = buildNavbarHtml(config.navbar, basePath);
  const layoutCss = buildLayoutCss(config);
  return {
    favicon: faviconLinks(config, assetPrefix || (basePath ? basePath.replace(/\/?$/, '/') : '')),
    head: buildCustomHead(config.head),
    analytics: offline ? '' : buildAnalyticsSnippet(config.analytics),
    cssLink,
    layoutStyle: layoutCss ? `<style id="docslit-layout">${layoutCss}</style>` : '',
    navbarLinks: navbar.links,
    navbarCta: navbar.cta,
    navbarMobile: navbar.mobile,
    footer: buildFooterHtml(config.footer, basePath),
    localeSwitcher: buildLocaleSwitcherHtml({ i18n, currentLocale: locale, basePath, pageId, offline }),
    hreflang: pageId ? buildHreflangTags({ i18n, config, pageId, basePath, translatedLocales, untranslated }) : '',
  };
}

function buildNavHtml(siteTitle, versionSelectorHtml, hybridLinks = null, offline = false, extra = {}) {
  const { navbarLinks = '', navbarCta = '', localeSwitcher = '', basePath = '', logo = {}, searchEnabled = true } = extra;
  const { nav = null } = extra;
  // The offline shell is opened from file://, where "/" is the filesystem root.
  const homeHref = logo.href || (offline ? 'index.html' : (basePath || '/'));
  const pageHref = (id) => (nav ? nav.hrefFor(id) : (offline ? '#' + id : (basePath || '') + '/' + id));
  const logoImgs = logo.variants
    ? `<img class="nav-logo-icon nav-logo-light" src="${escHtml(logo.light)}" alt="${escHtml(siteTitle)}"><img class="nav-logo-icon nav-logo-dark" src="${escHtml(logo.dark)}" alt="" aria-hidden="true">`
    : `<img class="nav-logo-icon" src="${escHtml(logo.light || '/favicon.svg')}" alt="${escHtml(siteTitle)}">`;
  const logoAttrs = `${logo.variants ? ' data-logo-variants' : ''}${logo.wordmark ? ' data-logo-wordmark' : ''}${logo.height ? ` style="--logo-h:${Number(logo.height)}px"` : ''}`;
  const logoText = logo.wordmark ? logo.text : siteTitle;
  let modeLinksHtml = '';
  if (hybridLinks) {
    const showApi = hybridLinks.initialMode !== 'api' ? '' : ' style="display:none"';
    const showDocs = hybridLinks.initialMode === 'api' ? '' : ' style="display:none"';
    const modeClick = offline ? '' : ` onclick="loadPage('${escHtml(hybridLinks.apiPage)}');return false;"`;
    const modeClick2 = offline ? '' : ` onclick="loadPage('${escHtml(hybridLinks.docsPage)}');return false;"`;
    modeLinksHtml = `<a id="nav-api-link" class="nav-mode-link" data-page="${escHtml(hybridLinks.apiPage)}" href="${escHtml(pageHref(hybridLinks.apiPage))}"${modeClick}${showApi}>API Reference</a>` +
      `<a id="nav-docs-link" class="nav-mode-link" data-page="${escHtml(hybridLinks.docsPage)}" href="${escHtml(pageHref(hybridLinks.docsPage))}"${modeClick2}${showDocs}>Documentation</a>`;
  }
  const searchClick = offline ? '' : ' onclick="openSearch()"';
  const themeClick = offline ? '' : ' onclick="toggleTheme()"';
  return `<a class="skip-link" href="#docs-content">Skip to content</a>
<nav class="nav" data-layout-item="topbar">
  <div class="nav-left">
    <button class="nav-menu-btn" id="nav-menu-btn" aria-label="Open navigation" aria-expanded="false">
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="3" y1="6" x2="21" y2="6"/><line x1="3" y1="12" x2="21" y2="12"/><line x1="3" y1="18" x2="21" y2="18"/></svg>
    </button>
    <a class="nav-logo" href="${escHtml(homeHref)}" data-site-name="${escHtml(siteTitle)}"${logoAttrs}>
      ${logoImgs}
      ${logoText ? `<span class="nav-logo-text">${escHtml(logoText)}</span>` : ''}
    </a>
  </div>
  <div class="nav-links">
    ${modeLinksHtml}
    ${navbarLinks}
    ${searchEnabled ? `<button class="search-trigger" data-layout-item="search-entry"${searchClick} id="search-trigger" title="Search (⌘K)">
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="M21 21l-4.35-4.35"/></svg>
      <span class="search-trigger-text">Search…</span>
      <span class="search-trigger-kbd"><kbd>⌘</kbd><kbd>K</kbd></span>
    </button>` : ''}
    ${localeSwitcher}
    ${versionSelectorHtml}
    <button class="a11y-btn" id="a11y-btn"${offline ? '' : ' onclick="toggleA11yPanel()"'} aria-label="Accessibility settings">
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="4" r="2"/><path d="M4 8l4.5 1.5M19.5 8L15 9.5"/><path d="M8.5 9.5L12 12l3.5-2.5"/><path d="M12 12v4"/><path d="M9 20l3-4 3 4"/></svg>
    </button>
    <button class="theme-btn" id="theme-btn" data-component-name="theme-toggle"${themeClick} aria-label="Toggle theme"></button>
    ${navbarCta}
  </div>
</nav>
<div class="a11y-panel" id="a11y-panel" role="dialog" aria-label="Accessibility settings">
  <div class="a11y-header">
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="4" r="2"/><path d="M4 8l4.5 1.5M19.5 8L15 9.5"/><path d="M8.5 9.5L12 12l3.5-2.5"/><path d="M12 12v4"/><path d="M9 20l3-4 3 4"/></svg>
    <span class="a11y-title">Accessibility</span>
    <button class="a11y-close"${offline ? '' : ' onclick="closeA11yPanel()"'} aria-label="Close accessibility settings">&times;</button>
  </div>
  <div class="a11y-row">
    <span class="a11y-row-icon"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><text x="6" y="18" font-size="16" fill="currentColor" stroke="none" font-weight="600" font-family="serif">T</text></svg></span>
    <span class="a11y-row-label">Text Size</span>
    <div class="a11y-size-controls">
      <button class="a11y-size-btn"${offline ? '' : ' onclick="a11yTextSize(-1)"'} aria-label="Decrease text size">&minus;</button>
      <span class="a11y-size-value" id="a11y-size-value">0</span>
      <button class="a11y-size-btn"${offline ? '' : ' onclick="a11yTextSize(1)"'} aria-label="Increase text size">+</button>
    </div>
  </div>
  <div class="a11y-row a11y-toggle-row" data-a11y="contrast"${offline ? '' : ' onclick="a11yToggle(\'contrast\')"'}>
    <span class="a11y-row-icon"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><path d="M12 2a10 10 0 0 1 0 20z" fill="currentColor"/></svg></span>
    <span class="a11y-row-label">High Contrast</span>
    <span class="a11y-toggle-label" id="a11y-contrast-label">Off</span>
  </div>
  <div class="a11y-row a11y-toggle-row" data-a11y="grayscale"${offline ? '' : ' onclick="a11yToggle(\'grayscale\')"'}>
    <span class="a11y-row-icon"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="3"/><circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="10"/></svg></span>
    <span class="a11y-row-label">Grayscale</span>
    <span class="a11y-toggle-label" id="a11y-grayscale-label">Off</span>
  </div>
  <div class="a11y-row a11y-toggle-row" data-a11y="underline"${offline ? '' : ' onclick="a11yToggle(\'underline\')"'}>
    <span class="a11y-row-icon"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M6 3v7a6 6 0 0 0 12 0V3"/><line x1="4" y1="21" x2="20" y2="21"/></svg></span>
    <span class="a11y-row-label">Underline Links</span>
    <span class="a11y-toggle-label" id="a11y-underline-label">Off</span>
  </div>
  <button class="a11y-reset"${offline ? '' : ' onclick="a11yReset()"'}>
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M1 4v6h6"/><path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10"/></svg>
    Reset Settings
  </button>
</div>`;
}

function buildSearchOverlayHtml(offline = false) {
  const overlayClick = offline ? '' : ' onclick="handleOverlayClick(event)"';
  const inputHandlers = offline ? '' : ' oninput="handleSearchInput(this.value)" onkeydown="handleSearchKey(event)"';
  return `<div class="search-overlay" id="search-overlay"${overlayClick}>
  <div class="search-modal" role="dialog" aria-modal="true" aria-label="Search documentation">
    <div class="search-input-wrap">
      <svg class="search-icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="M21 21l-4.35-4.35"/></svg>
      <input class="search-input" id="search-input" type="text" placeholder="Search docs…" autocomplete="off" spellcheck="false" role="combobox" aria-expanded="true" aria-controls="search-results" aria-activedescendant=""${inputHandlers}>
      <div class="search-kbd"><kbd>Esc</kbd></div>
    </div>
    <div class="search-results" id="search-results" role="listbox" aria-label="Search results"></div>
    <div class="search-footer">
      <div class="search-hint"><kbd>↑</kbd><kbd>↓</kbd> navigate</div>
      <div class="search-hint"><kbd>↵</kbd> open</div>
      <div class="search-hint"><kbd>Esc</kbd> close</div>
    </div>
  </div>
</div>`;
}

function buildMainLayoutHtml(sidebarHtml, siteTitle, contentHtml, breadcrumbText, isApiPage = false, apiSidebarHtml = null, offline = false, contentAttrs = '', layout = {}) {
  const { nav = null, pageAttrs = '', mobileExtras = '' } = layout;
  const sidebarTabsHtml = nav ? renderSidebarTabs(nav) : '';
  const anchorsHtml = nav ? renderAnchors(nav) : '';
  const examplesPanel = '\n        <div class="docs-examples" id="docs-examples"></div>';
  let sidebarContent;
  if (apiSidebarHtml) {
    const docsDisplay = isApiPage ? ' style="display:none"' : '';
    const apiDisplay = isApiPage ? '' : ' style="display:none"';
    sidebarContent = `<div id="sidebar-docs"${docsDisplay}>${sidebarHtml}</div><div id="sidebar-api"${apiDisplay}>${apiSidebarHtml}</div>`;
  } else {
    sidebarContent = sidebarHtml;
  }
  const filterHandlers = offline ? '' : ' oninput="_filterSidebar(this.value)" onkeydown="_filterKey(event)"';
  const clearClick = offline ? '' : ' onclick="_clearSidebarFilter()"';
  return `<div class="docs-page"${pageAttrs ? ` ${pageAttrs}` : ''}>
  <div class="docs-layout">
    <aside class="docs-sidebar" id="docs-sidebar" data-layout-item="sidebar">
      ${sidebarTabsHtml}${mobileExtras}
      <div class="sidebar-filter-wrap">
        <svg class="sidebar-filter-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="M21 21l-4.35-4.35"/></svg>
        <input class="sidebar-filter" id="sidebar-filter" type="text" placeholder="Filter pages…" autocomplete="off" spellcheck="false"${filterHandlers}>
        <button class="sidebar-filter-clear" id="sidebar-filter-clear"${clearClick} aria-label="Clear filter">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><path d="M18 6L6 18M6 6l12 12"/></svg>
        </button>
      </div>
      ${anchorsHtml}
      <nav class="sidebar-scroll" id="sidebar-scroll" aria-label="Documentation pages">
      ${sidebarContent}
      </nav>
    </aside>
    <div class="docs-main-col">
      <div class="docs-nav-top">
        <div class="docs-breadcrumb">${siteTitle} › <span id="docs-breadcrumb-current">${breadcrumbText}</span></div>
      </div>
      <div class="docs-main">
        <main class="docs-content" id="docs-content" role="main" data-layout-item="content"${contentAttrs}>
          ${contentHtml}
        </main>
        <div class="docs-toc" id="docs-toc" data-layout-item="toc"></div>${examplesPanel}
      </div>
    </div>
  </div>
</div>`;
}

function buildEventDelegation() {
  return `
// ── EVENT DELEGATION (offline CSP-safe) ──────────────────────────────────
(function() {
  var sidebar = document.getElementById('sidebar-scroll');
  if (sidebar) sidebar.addEventListener('click', function(e) {
    var el = e.target.closest('.sidebar-item');
    if (!el) return;
    e.preventDefault();
    loadPage(el.dataset.page, el);
    if (window.innerWidth <= 1024) closeSidebar();
  });

  var menuBtn = document.getElementById('nav-menu-btn');
  if (menuBtn) menuBtn.addEventListener('click', function() { openSidebar(); });

  var sidebarOverlay = document.getElementById('sidebar-overlay');
  if (sidebarOverlay) sidebarOverlay.addEventListener('click', function() { closeSidebar(); });

  var apiLink = document.getElementById('nav-api-link');
  if (apiLink) apiLink.addEventListener('click', function(e) { e.preventDefault(); loadPage(this.dataset.page); });
  var docsLink = document.getElementById('nav-docs-link');
  if (docsLink) docsLink.addEventListener('click', function(e) { e.preventDefault(); loadPage(this.dataset.page); });

  var searchTrigger = document.getElementById('search-trigger');
  if (searchTrigger) searchTrigger.addEventListener('click', function() { openSearch(); });

  var themeBtn = document.getElementById('theme-btn');
  if (themeBtn) themeBtn.addEventListener('click', function() { toggleTheme(); });

  var searchOverlay = document.getElementById('search-overlay');
  if (searchOverlay) searchOverlay.addEventListener('click', function(e) { handleOverlayClick(e); });

  var searchInput = document.getElementById('search-input');
  if (searchInput) {
    searchInput.addEventListener('input', function() { handleSearchInput(this.value); });
    searchInput.addEventListener('keydown', function(e) { handleSearchKey(e); });
  }

  var filterInput = document.getElementById('sidebar-filter');
  if (filterInput) {
    filterInput.addEventListener('input', function() { _filterSidebar(this.value); });
    filterInput.addEventListener('keydown', function(e) { _filterKey(e); });
  }

  var filterClear = document.getElementById('sidebar-filter-clear');
  if (filterClear) filterClear.addEventListener('click', function() { _clearSidebarFilter(); });

  var vsel = document.getElementById('version-select');
  if (vsel) vsel.addEventListener('change', function() { switchVersion(this.value); });

  var content = document.getElementById('docs-content');
  if (content) content.addEventListener('click', function(e) {
    var navBtn = e.target.closest('.page-nav-btn');
    if (navBtn) {
      e.preventDefault();
      loadPage(navBtn.dataset.page);
      if (window.innerWidth <= 1024) closeSidebar();
      return;
    }
    var metaBtn = e.target.closest('.meta-btn');
    if (metaBtn && !metaBtn.closest('.copy-page-menu')) {
      var title = metaBtn.getAttribute('title') || '';
      if (title.indexOf('Save') >= 0) printPage();
      return;
    }
    var notFoundBtn = e.target.closest('.not-found-btn');
    if (notFoundBtn) {
      e.preventDefault();
      if (notFoundBtn.classList.contains('not-found-btn-alt')) { openSearch(); }
      else { var f = document.querySelector('.sidebar-item'); if (f) loadPage(f.dataset.page, f); }
      return;
    }
  });

  var searchResults = document.getElementById('search-results');
  if (searchResults) {
    searchResults.addEventListener('click', function(e) {
      var item = e.target.closest('.search-item');
      if (item) selectSearchItem(item);
    });
    searchResults.addEventListener('mouseover', function(e) {
      var item = e.target.closest('.search-item');
      if (item && item.dataset.idx != null) { _searchActive = parseInt(item.dataset.idx, 10); _updateActive(); }
    });
  }
})();`;
}

/** `contextual` option list for the browser: built-in ids plus custom items with their icon pre-rendered. */
function buildContextualScript(config) {
  const { options } = normalizeContextual(config.contextual);
  const list = options.map((o) => (o.id === 'custom' ? { ...o, iconHtml: o.icon ? renderIcon(o.icon, { size: 16, className: 'nav-icon' }) : '' } : o.id));
  return `<script>window.__DOCSLIT_CONTEXTUAL__=${JSON.stringify(list).replace(/</g, '\\u003c')};</script>`;
}

/** `feedback: true | { question, url }` → page-level script, or '' when disabled. */
function buildFeedbackScript(config) {
  const fb = config.feedback;
  if (!fb) return '';
  const cfg = {};
  if (typeof fb === 'object') {
    if (typeof fb.question === 'string' && fb.question.trim()) cfg.question = fb.question.trim();
    if (typeof fb.url === 'string' && /^https?:\/\//i.test(fb.url.trim())) cfg.url = fb.url.trim();
  }
  return `<script>window.__DOCSLIT_FEEDBACK__=${JSON.stringify(cfg).replace(/</g, '\\u003c')};</script>`;
}

function buildReaderRuntime(mode, offline = false) {
  const katexHref = mode === 'dev' ? `'/katex/katex.min.css'` : offline ? `'katex/katex.min.css'` : `_docsBase() + 'katex/katex.min.css'`;
  return `
// ── READER RUNTIME: math CSS, heading links, page feedback ───────────────
function _katexCssHref() {
  return ${katexHref};
}
function _ensureKatexCss(root) {
  if (!root || !root.querySelector('.katex')) return;
  if (document.querySelector('link[data-docslit-katex],link[href$="katex/katex.min.css"]')) return;
  var l = document.createElement('link');
  l.rel = 'stylesheet';
  l.href = _katexCssHref();
  l.setAttribute('data-docslit-katex', '');
  document.head.appendChild(l);
}

function _addHeadingLinks(root) {
  if (!root || location.protocol === 'file:') return;
  root.querySelectorAll('h2[id], h3[id], h4[id]').forEach(function(h) {
    if (h.querySelector('.heading-anchor')) return;
    var a = document.createElement('a');
    a.className = 'heading-anchor';
    a.href = '#' + h.id;
    a.setAttribute('aria-label', 'Copy link to this section');
    a.setAttribute('data-heading-link', h.id);
    a.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>';
    h.appendChild(a);
  });
}

function _decorateContent(root) {
  _ensureKatexCss(root);
  _addHeadingLinks(root);
}

var _FB_STORE = 'docslit-feedback';
function _fbKey(id) {
  var vc = window.__DOCSLIT_VERSIONS__;
  return (window.__DOCSLIT_LOCALE__ || '') + '|' + ((vc && vc.current) || '') + '|' + id;
}
function _fbRead() {
  try { return JSON.parse(localStorage.getItem(_FB_STORE) || '{}') || {}; } catch (e) { return {}; }
}
function _fbWrite(map) {
  try { localStorage.setItem(_FB_STORE, JSON.stringify(map)); } catch (e) {}
}
var _FB_UP = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 10v12"/><path d="M15 5.88 14 10h5.83a2 2 0 0 1 1.92 2.56l-2.33 8A2 2 0 0 1 17.5 22H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h2.76a2 2 0 0 0 1.79-1.11L12 2a3.13 3.13 0 0 1 3 3.88Z"/></svg>';
var _FB_DOWN = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17 14V2"/><path d="M9 18.12 10 14H4.17a2 2 0 0 1-1.92-2.56l2.33-8A2 2 0 0 1 6.5 2H20a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-2.76a2 2 0 0 0-1.79 1.11L12 22a3.13 3.13 0 0 1-3-3.88Z"/></svg>';

function _buildFeedback(id) {
  var cfg = window.__DOCSLIT_FEEDBACK__;
  if (!cfg || window.__DOCSLIT_FB_OFF__) return '';
  var voted = _fbRead()[_fbKey(id)];
  var q = _escHtml(cfg.question || 'Was this page helpful?');
  var h = '<div class="docs-feedback" data-fb-page="' + _escHtml(id) + '" role="group" aria-label="Page feedback">';
  h += '<div class="fb-row"' + (voted ? ' hidden' : '') + '><span class="fb-question">' + q + '</span>';
  h += '<button type="button" class="fb-btn" data-fb="up" aria-label="Yes, this page was helpful">' + _FB_UP + '<span>Yes</span></button>';
  h += '<button type="button" class="fb-btn" data-fb="down" aria-label="No, this page was not helpful">' + _FB_DOWN + '<span>No</span></button></div>';
  h += '<div class="fb-form" hidden><label class="fb-label" for="fb-comment">What could be better? <span class="fb-optional">(optional)</span></label>';
  h += '<textarea id="fb-comment" class="fb-comment" rows="3" maxlength="2000"></textarea>';
  h += '<div class="fb-actions"><button type="button" class="fb-send" data-fb="send">Send</button><button type="button" class="fb-skip" data-fb="skip">Skip</button></div></div>';
  h += '<div class="fb-thanks" role="status" aria-live="polite"' + (voted ? '' : ' hidden') + '>' + (voted ? 'Thanks for your feedback.' : '') + '</div>';
  h += '</div>';
  return h;
}

function _fbAnalytics(detail) {
  var helpful = detail.helpful ? 'yes' : 'no';
  try {
    if (typeof window.plausible === 'function') window.plausible('Page Feedback', { props: { page: detail.page, helpful: helpful } });
    if (typeof window.gtag === 'function') window.gtag('event', 'page_feedback', { page_path: detail.page, helpful: helpful });
    if (window.posthog && typeof window.posthog.capture === 'function') window.posthog.capture('page_feedback', { page: detail.page, helpful: detail.helpful, version: detail.version });
    if (window.fathom && typeof window.fathom.trackEvent === 'function') window.fathom.trackEvent('page feedback ' + helpful + ': ' + detail.page);
  } catch (e) {}
}

function _fbSend(root, helpful, comment, isFollowUp) {
  var cfg = window.__DOCSLIT_FEEDBACK__ || {};
  var vc = window.__DOCSLIT_VERSIONS__;
  var h1 = document.querySelector('#docs-content h1');
  var detail = {
    page: root.getAttribute('data-fb-page'),
    title: (h1 ? h1.textContent : document.title).trim(),
    helpful: helpful,
    url: location.href
  };
  if (comment) detail.comment = comment;
  if (vc && vc.current) detail.version = vc.current;
  if (!isFollowUp) _fbAnalytics(detail);
  if (cfg.url) {
    try {
      var body = JSON.stringify(detail);
      if (typeof fetch === 'function') {
        fetch(cfg.url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: body, credentials: 'omit', keepalive: true, mode: 'cors' }).catch(function() {});
      } else if (navigator.sendBeacon) {
        navigator.sendBeacon(cfg.url, new Blob([body], { type: 'application/json' }));
      }
    } catch (e) {}
  }
  try { window.dispatchEvent(new CustomEvent('docslit:feedback', { detail: detail })); } catch (e) {}
}

function _fbThanks(root) {
  var row = root.querySelector('.fb-row'), form = root.querySelector('.fb-form'), thanks = root.querySelector('.fb-thanks');
  if (row) row.hidden = true;
  if (form) form.hidden = true;
  if (thanks) { thanks.textContent = 'Thanks for your feedback.'; thanks.hidden = false; }
}

document.addEventListener('click', function(e) {
  var link = e.target.closest('[data-heading-link]');
  if (link) {
    var id = link.getAttribute('data-heading-link');
    var url = location.origin + location.pathname + location.search + '#' + id;
    e.preventDefault();
    try { navigator.clipboard.writeText(url); } catch (err) {}
    link.classList.add('copied');
    link.setAttribute('aria-label', 'Link copied');
    setTimeout(function() { link.classList.remove('copied'); link.setAttribute('aria-label', 'Copy link to this section'); }, 1600);
    return;
  }
  var btn = e.target.closest('.docs-feedback [data-fb]');
  if (!btn) return;
  var root = btn.closest('.docs-feedback');
  var act = btn.getAttribute('data-fb');
  var page = root.getAttribute('data-fb-page');
  if (act === 'up' || act === 'down') {
    var map = _fbRead();
    map[_fbKey(page)] = act;
    _fbWrite(map);
    _fbSend(root, act === 'up', '', false);
    if (act === 'down') {
      var row = root.querySelector('.fb-row'), form = root.querySelector('.fb-form');
      if (row) row.hidden = true;
      if (form) { form.hidden = false; var ta = form.querySelector('textarea'); if (ta) ta.focus(); }
    } else {
      _fbThanks(root);
    }
  } else if (act === 'send') {
    var t = root.querySelector('.fb-comment');
    var text = t ? t.value.trim() : '';
    if (text) _fbSend(root, false, text, true);
    _fbThanks(root);
  } else if (act === 'skip') {
    _fbThanks(root);
  }
});
`;
}

// Parts of the app script that a page needs only once a visitor uses them. Hashed static builds
// ship each as its own classic script (docslit-assets/docslit-h-<name>.<hash>.js) and the app
// loads it on first use; dev, offline and the plain-named docslit-app.js keep them inline.
export const APP_HOOKS = ['search', 'filter', 'webmcp'];

/** Source of one on-demand app hook (see APP_HOOKS). */
export function buildAppHookSource(name, mode = 'static', offline = false) {
  if (name === 'search') return buildSearchScript(mode, offline);
  if (name === 'filter') return buildSidebarFilterScript();
  if (name === 'webmcp') return WEBMCP_RUNTIME;
  throw new Error(`Unknown app hook "${name}"`);
}

// Loader and stand-ins used when the hooks are separate files. A stand-in loads its hook, whose
// function declarations replace the stand-ins on window, then calls the real function.
function buildHookLoader(hooks) {
  const stub = (hook, fn) => `function ${fn}() { return _dlHookCall('${hook}', '${fn}', arguments); }\n${fn}.__dlStub = 1;`;
  return `
// ── ON-DEMAND HOOKS ───────────────────────────────────────────────────────
var _DL_HOOKS = ${JSON.stringify(hooks)};
var _DL_APP_SRC = (document.currentScript && document.currentScript.src) || '';
var _dlHookP = {};
function _dlHook(name) {
  if (_dlHookP[name]) return _dlHookP[name];
  _dlHookP[name] = new Promise(function(resolve, reject) {
    var s = document.createElement('script');
    s.src = new URL(_DL_HOOKS[name], _DL_APP_SRC || document.baseURI).href;
    s.onload = function() { resolve(); };
    s.onerror = function() { delete _dlHookP[name]; reject(new Error('Could not load ' + s.src)); };
    document.head.appendChild(s);
  });
  return _dlHookP[name];
}
function _dlHookCall(hook, fn, args) {
  return _dlHook(hook).then(function() {
    var f = window[fn];
    if (typeof f === 'function' && !f.__dlStub) return f.apply(null, args);
  });
}
${['openSearch', 'handleOverlayClick', 'handleSearchInput', 'handleSearchKey', 'selectSearchItem', '_prefetchSearch'].map((f) => stub('search', f)).join('\n')}
function closeSearch() { if (_dlHookP.search) return _dlHookCall('search', 'closeSearch', arguments); }
closeSearch.__dlStub = 1;
${['_filterSidebar', '_filterKey', '_clearSidebarFilter'].map((f) => stub('filter', f)).join('\n')}
document.addEventListener('focusin', function(e) {
  if (e.target && e.target.id === 'sidebar-filter') _dlHook('filter').catch(function() {});
});
if (window.__DOCSLIT_WEBMCP__) {
  var _dlMc = document.modelContext || navigator.modelContext;
  if (_dlMc && typeof _dlMc.registerTool === 'function') {
    _dlHook('search').then(function() { return _dlHook('webmcp'); }).catch(function(e) { console.warn('[docslit] WebMCP:', e); });
  }
}
`;
}

/**
 * @param {object|null} hooks hook name -> file name next to the app script; null keeps every
 *   part inline.
 */
function buildAppScript(mode, loaderScript, wsScript, offline = false, hooks = null) {
  const filterScript = hooks ? '' : buildSidebarFilterScript();
  return `var _OFFLINE = ${offline ? 'true' : 'false'};
${buildTheme()}
${buildA11y()}
${buildAnnouncementRuntime()}
${buildReaderRuntime(mode, offline)}
${CONTEXTUAL_RUNTIME}
${hooks ? buildHookLoader(hooks) : WEBMCP_RUNTIME}
${NAV_RUNTIME_JS}
${loaderScript}
${hooks ? '' : buildSearchScript(mode, offline)}
${buildSearchBoot()}
${wsScript}

// ── COLLAPSIBLE SIDEBAR GROUPS ────────────────────────────────────────────
// Groups with a boolean "collapsed" render as <details class="sidebar-details">.
// User toggles are remembered in localStorage; programmatic changes (revealing
// the active page, filtering) are tagged with data-sb-auto so they aren't saved.
var _SB_STORE = 'docslit-sidebar-groups';
function _sbLoad() { try { return JSON.parse(localStorage.getItem(_SB_STORE) || '{}') || {}; } catch (e) { return {}; } }
function _sbSave(m) { try { localStorage.setItem(_SB_STORE, JSON.stringify(m)); } catch (e) {} }
function _sbSet(d, open) {
  if (d.open === open) return;
  d.setAttribute('data-sb-auto', '1');
  d.open = open;
}
function _sbReveal(el) {
  var d = el && el.closest ? el.closest('details.sidebar-details') : null;
  while (d) { _sbSet(d, true); d = d.parentElement && d.parentElement.closest('details.sidebar-details'); }
}
function _sbRestore() {
  var saved = _sbLoad();
  document.querySelectorAll('details.sidebar-details').forEach(function(d) {
    var k = d.getAttribute('data-sb-key');
    if (Object.prototype.hasOwnProperty.call(saved, k)) _sbSet(d, !!saved[k]);
  });
  _sbReveal(document.querySelector('.sidebar-item.active'));
}
document.addEventListener('toggle', function(e) {
  var d = e.target;
  if (!d || !d.classList || !d.classList.contains('sidebar-details')) return;
  if (d.hasAttribute('data-sb-auto')) { d.removeAttribute('data-sb-auto'); return; }
  var m = _sbLoad();
  m[d.getAttribute('data-sb-key')] = d.open;
  _sbSave(m);
}, true);
_sbRestore();

// ── SIDEBAR ACTIVATION ────────────────────────────────────────────────────
function activateSidebar(id) {
  document.querySelectorAll('.sidebar-item').forEach(el => el.classList.remove('active'));
  const el = document.querySelector(\`.sidebar-item[data-page="\${id}"]\`);
  if (el) {
    // A page that lives in another tab switches the sidebar pane first.
    var tabId = _tabIdOfPageEl(el);
    if (tabId) _navSetTab(tabId);
    el.classList.add('active');
    _sbReveal(el);
    el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }
}

// ── SIDEBAR MODE SWITCHING ───────────────────────────────────────────────
function _switchSidebarMode(mode) {
  var docsEl = document.getElementById('sidebar-docs');
  var apiEl = document.getElementById('sidebar-api');
  if (!docsEl || !apiEl) return;
  docsEl.style.display = mode === 'docs' ? '' : 'none';
  apiEl.style.display = mode === 'api' ? '' : 'none';
  var apiLink = document.getElementById('nav-api-link');
  var docsLink = document.getElementById('nav-docs-link');
  if (apiLink) apiLink.style.display = mode === 'docs' ? '' : 'none';
  if (docsLink) docsLink.style.display = mode === 'api' ? '' : 'none';
  if (typeof _clearSidebarFilter === 'function') _clearSidebarFilter();
}

// ── TOC ───────────────────────────────────────────────────────────────────
let _tocObserver = null;
let _tocClickGuardUntil = 0;

function _setActiveToc(id) {
  const toc = document.getElementById('docs-toc');
  if (!toc) return;
  toc.querySelectorAll('.toc-item').forEach(a => {
    a.classList.toggle('active', a.dataset.tocTarget === id);
  });
}

/** Scroll to the element named by location.hash (ids may contain dots, e.g. Python API anchors), below the sticky header. */
function _scrollToHash() {
  var h = location.hash ? location.hash.slice(1) : '';
  if (!h) return;
  try { h = decodeURIComponent(h); } catch (e) { /* keep */ }
  var el = document.getElementById(h);
  if (!el) return;
  _renderBefore(el).then(function() { requestAnimationFrame(function() {
    var crumb = document.querySelector('.docs-nav-top');
    var top = el.getBoundingClientRect().top + window.scrollY - _chromeH() - (crumb ? crumb.offsetHeight : 0) - 16;
    window.scrollTo({ top: Math.max(0, top), behavior: 'auto' });
    if (typeof _setActiveToc === 'function' && el.id) { try { _setActiveToc(el.id); } catch (e) { /* not a TOC heading */ } }
  }); });
}
if (location.protocol !== 'file:') window.addEventListener('hashchange', _scrollToHash);

function _tocScroll(id) {
  const el = document.getElementById(id);
  if (!el) return;
  try { history.pushState(null, '', location.pathname + '#' + id); } catch(e) {}
  _setActiveToc(id);
  _tocClickGuardUntil = Date.now() + 700;
  // Components above the heading may not have rendered yet (deferred rendering):
  // render them first so the measured position is final.
  _renderBefore(el).then(function() {
    const crumb = document.querySelector('.docs-nav-top');
    const top = el.getBoundingClientRect().top + window.scrollY - _chromeH() - (crumb ? crumb.offsetHeight : 0) - 16;
    window.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
  });
}

function _renderBefore(el) {
  return window.__docslitRenderBefore ? window.__docslitRenderBefore(el) : Promise.resolve();
}

function buildToc(container) {
  const toc = document.getElementById('docs-toc');
  if (!toc) return;

  if (_tocObserver) { _tocObserver.disconnect(); _tocObserver = null; }
  while (toc.firstChild) toc.removeChild(toc.firstChild);

  var _page = _docsPageEl();
  var _depth = parseInt((_page && _page.getAttribute('data-toc-depth')) || '3', 10) || 3;
  var _levels = [];
  for (var _l = 2; _l <= _depth; _l++) _levels.push('h' + _l);
  const headings = Array.from(container.querySelectorAll(_levels.join(', ')));

  if (headings.length >= 2) {
    const scrollWrap = document.createElement('div');
    scrollWrap.className = 'toc-scroll';

    const title = document.createElement('div');
    title.className = 'toc-title';
    title.textContent = 'On this page';
    scrollWrap.appendChild(title);

    const list = document.createElement('ul');
    list.className = 'toc-list';
    for (const h of headings) {
      const id = h.id || h.textContent.toLowerCase().replace(/[^a-z0-9]+/g,'-');
      h.id = id;
      const li = document.createElement('li');
      const a = document.createElement('a');
      a.className = 'toc-item' + (h.tagName === 'H3' ? ' toc-item-sub' : h.tagName > 'H3' ? ' toc-item-sub toc-item-sub2' : '');
      a.dataset.tocTarget = id;
      a.href = '#' + id;
      a.textContent = h.textContent;
      a.addEventListener('click', (e) => { e.preventDefault(); _tocScroll(id); });
      li.appendChild(a);
      list.appendChild(li);
    }
    scrollWrap.appendChild(list);
    toc.appendChild(scrollWrap);

    // Track the topmost heading whose top has crossed the active line (just
    // below the sticky nav). Picks the lowest heading still "above the line",
    // which is the section the user is currently reading.
    const activeLineY = _chromeH() + 60;
    const compute = () => {
      if (Date.now() < _tocClickGuardUntil) return;
      let current = headings[0];
      for (const h of headings) {
        if (h.getBoundingClientRect().top - activeLineY < 1) current = h;
        else break;
      }
      if (current) _setActiveToc(current.id);
    };
    _tocObserver = new IntersectionObserver(compute, {
      rootMargin: \`-\${activeLineY}px 0px -70% 0px\`,
      threshold: [0, 1],
    });
    headings.forEach(h => _tocObserver.observe(h));

    // Seed: matching hash → that heading; otherwise the first one.
    const hashId = decodeURIComponent(location.hash.slice(1));
    const seed = (hashId && headings.find(h => h.id === hashId)) || headings[0];
    _setActiveToc(seed.id);
  }

  if (!_OFFLINE) {
    const actions = document.createElement('div');
    actions.className = 'toc-actions' + (headings.length < 2 ? ' toc-actions-solo' : '');

    const _ctxItems = _contextualItems();
    if (_ctxItems.length) {
      const first = _ctxItems[0];
      const copyWrap = document.createElement('div');
      copyWrap.className = 'copy-page-menu toc-copy-menu';
      const copyBtn = document.createElement(first.href ? 'a' : 'button');
      copyBtn.className = 'toc-action-btn';
      if (first.href) { copyBtn.href = first.href; if (first.external) { copyBtn.target = '_blank'; copyBtn.rel = 'noopener'; } }
      else copyBtn.setAttribute('data-action', first.action || '');
      if (first.id === 'copy') copyBtn.title = 'Copy page as Markdown';
      copyBtn.innerHTML = String(first.iconHtml || '').replace(/width="16" height="16"/, 'width="13" height="13"') + ' ' + _escHtml(first.id === 'copy' ? 'Copy page' : first.title);
      copyWrap.appendChild(copyBtn);
      const tocToggle = document.createElement('button');
      tocToggle.className = 'toc-action-btn copy-page-toggle toc-chevron';
      tocToggle.setAttribute('aria-haspopup', 'true');
      tocToggle.setAttribute('aria-expanded', 'false');
      tocToggle.setAttribute('aria-label', 'More page actions');
      tocToggle.innerHTML = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>';
      tocToggle.addEventListener('click', function(e) { toggleCopyMenu(e); });
      copyWrap.appendChild(tocToggle);
      const tocDd = document.createElement('div');
      tocDd.className = 'copy-page-dropdown';
      tocDd.setAttribute('role', 'menu');
      tocDd.hidden = true;
      tocDd.innerHTML = _copyPageDropdownItems();
      copyWrap.appendChild(tocDd);
      actions.appendChild(copyWrap);
    }

    const curId = window.__DOCSLIT_CURRENT_PAGE__ || window.__DOCSLIT_PAGE_ID__ || '';
    const pdfManifest = window.__DOCSLIT_PDF__;
    if (pdfManifest) {
      const chapter = (pdfManifest.chapters || []).find(c => c.id === curId) || (pdfManifest.chapters || [])[0];
      if (chapter) {
        const pdfLink = document.createElement('a');
        pdfLink.className = 'toc-action-btn';
        pdfLink.href = _pdfAssetHref(chapter.file);
        pdfLink.download = '';
        pdfLink.title = 'Download PDF';
        pdfLink.innerHTML = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/><polyline points="10 9 9 9 8 9"/></svg> Download PDF';
        actions.appendChild(pdfLink);
      }
    } else {
      const pdfBtn = document.createElement('button');
      pdfBtn.className = 'toc-action-btn';
      pdfBtn.title = 'Save page as PDF';
      pdfBtn.innerHTML = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/><polyline points="10 9 9 9 8 9"/></svg> Save as PDF';
      pdfBtn.addEventListener('click', printPage);
      actions.appendChild(pdfBtn);
    }

    toc.appendChild(actions);

    const pageMeta = container.querySelector('.page-meta');
    if (pageMeta) {
      const metaViz = new IntersectionObserver((entries) => {
        actions.classList.toggle('toc-actions-visible', !entries[0].isIntersecting);
      }, { threshold: 0 });
      metaViz.observe(pageMeta);
    } else {
      actions.classList.add('toc-actions-visible');
    }
  }
}

// ── TABLE WRAPPING ────────────────────────────────────────────────────────
function _show404(id) {
  var content = document.getElementById('docs-content');
  var crumb = document.getElementById('docs-breadcrumb-current');
  if (crumb) crumb.textContent = 'Page not found';
  document.title = 'Page not found';
  var toc = document.getElementById('docs-toc');
  if (toc) toc.innerHTML = '';
  content.innerHTML =
    '<div class="not-found">' +
    '<div class="not-found-code">404</div>' +
    '<h1 class="not-found-title">Page not found</h1>' +
    '<p class="not-found-desc">The page' + (id ? ' <code>' + _escHtml(id) + '</code>' : '') + ' doesn\\u2019t exist or may have been moved.</p>' +
    '<div class="not-found-actions">' +
    '<a class="not-found-btn" href="#"' + (_OFFLINE ? '' : ' onclick="var f=document.querySelector(\\'.sidebar-item\\');if(f)loadPage(f.dataset.page,f);return false;"') + '>Go to first page</a>' +
    (document.getElementById('search-trigger') ? '<button class="not-found-btn not-found-btn-alt"' + (_OFFLINE ? '' : ' onclick="openSearch()"') + '>Search docs</button>' : '') +
    '</div></div>';
}

function _wrapTables(container) {
  container.querySelectorAll('table').forEach(function(t) {
    if (!t.parentElement || t.parentElement.classList.contains('table-wrap')) return;
    if (t.closest('wc-asciidoc-table') || t.parentElement.classList.contains('adoc-table-wrap')) return;
    const w = document.createElement('div');
    w.className = 'table-wrap';
    t.parentNode.insertBefore(w, t);
    w.appendChild(t);
  });
}

// ── PREV / NEXT NAVIGATION ────────────────────────────────────────────────
function _buildPrevNext(id) {
  var container = document.getElementById('sidebar-api');
  if (!container || container.style.display === 'none') container = document.getElementById('sidebar-docs');
  if (!container) container = document.querySelector('.sidebar-pane:not([hidden])');
  if (!container) container = document.getElementById('sidebar-scroll');
  const all = Array.from(container.querySelectorAll('.sidebar-item[data-page]:not(.sidebar-mode-item)'));
  const idx = all.findIndex(function(el){ return el.dataset.page === id; });
  var _pg = _docsPageEl();
  var _noNav = _pg && _pg.getAttribute('data-hide-nav') === 'true';
  // Pages outside the visible sidebar (hidden pages) have no neighbours; neither do pages that opt out.
  // Neighbours expose a clean label (icons/badges excluded) through textContent.
  const _nb = function(el){ return el ? { dataset: el.dataset, textContent: _itemLabel(el) } : null; };
  const prev = !_noNav && idx > 0 ? _nb(all[idx-1]) : null;
  const next = !_noNav && idx >= 0 && idx < all.length-1 ? _nb(all[idx+1]) : null;
  let h = _buildFeedback(id);
  var editBase = window.__DOCSLIT_EDIT_URL__;
  var issueBase = window.__DOCSLIT_ISSUE_URL__;
  if (editBase || issueBase) {
    h += '<div class="page-edit">';
    if (editBase) {
      var editHref = editBase.replace(/\\/+$/, '') + '/' + id + '.md';
      h += '<a href="' + _escHtml(editHref) + '" target="_blank" rel="noopener noreferrer"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg> Edit this page</a>';
    }
    if (issueBase) {
      var _h1 = document.querySelector('#docs-content h1');
      var _title = 'Docs: ' + ((_h1 && _h1.textContent.trim()) || document.title || id);
      var _body = location.href.split('#')[0] + '\\n\\n';
      var _gl = issueBase.indexOf('/-/issues/new') > -1;
      var issueHref = issueBase + (issueBase.indexOf('?') > -1 ? '&' : '?') + (_gl ? 'issue[title]=' : 'title=') + encodeURIComponent(_title) + '&' + (_gl ? 'issue[description]=' : 'body=') + encodeURIComponent(_body);
      h += '<a href="' + _escHtml(issueHref) + '" target="_blank" rel="noopener noreferrer"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg> Report an issue</a>';
    }
    h += '</div>';
  }
  if (!prev && !next) return h;
  h += '<nav class="page-nav" data-layout-item="pagination">';
  if (prev) {
    const pid = _escHtml(prev.dataset.page);
    const phref = _escHtml(_OFFLINE ? '#' + prev.dataset.page : _docsBase() + prev.dataset.page);
    const ptxt = _escHtml(prev.textContent.trim());
    h += '<a class="page-nav-btn" data-page="' + pid + '" href="' + phref + '"' + (_OFFLINE ? '' : ' onclick="loadPage(\\'' + pid + '\\',this);if(window.innerWidth<=1024)closeSidebar();return false;"') + '><span class="page-nav-label">← Previous</span><span class="page-nav-title">' + ptxt + '</span></a>';
  } else { h += '<span></span>'; }
  if (next) {
    const nid = _escHtml(next.dataset.page);
    const nhref = _escHtml(_OFFLINE ? '#' + next.dataset.page : _docsBase() + next.dataset.page);
    const ntxt = _escHtml(next.textContent.trim());
    h += '<a class="page-nav-btn next" data-page="' + nid + '" href="' + nhref + '"' + (_OFFLINE ? '' : ' onclick="loadPage(\\'' + nid + '\\',this);if(window.innerWidth<=1024)closeSidebar();return false;"') + '><span class="page-nav-label">Next →</span><span class="page-nav-title">' + ntxt + '</span></a>';
  } else { h += '<span></span>'; }
  h += '</nav>';
  return h;
}

// ── API EXAMPLES PLACEMENT ────────────────────────────────────────────────
function _placeApiExamples(content, isApi) {
  var exPanel = document.getElementById('docs-examples');
  var inlineWrap = content.querySelector('.api-examples-inline');
  if (!isApi) { if (exPanel) exPanel.innerHTML = ''; if (inlineWrap) inlineWrap.remove(); return; }
  var examples = Array.from(content.querySelectorAll('wc-api-examples'));
  if (!examples.length) { if (exPanel) exPanel.innerHTML = ''; return; }
  if (!inlineWrap) {
    inlineWrap = document.createElement('div');
    inlineWrap.className = 'api-examples-inline';
  }
  inlineWrap.innerHTML = '';
  if (exPanel) exPanel.innerHTML = '';
  var pageNav = content.querySelector('.page-nav');
  if (pageNav) content.insertBefore(inlineWrap, pageNav);
  else content.appendChild(inlineWrap);
  examples.forEach(function(el) {
    var clone = el.cloneNode(true);
    inlineWrap.appendChild(clone);
    if (exPanel) exPanel.appendChild(el);
  });
  if (exPanel && !exPanel.children.length) exPanel.innerHTML = '';
}

// ── MOBILE SIDEBAR TOGGLE ─────────────────────────────────────────────────
function openSidebar() {
  document.getElementById('docs-sidebar').classList.add('open');
  document.getElementById('sidebar-overlay').classList.add('open');
  document.getElementById('nav-menu-btn').setAttribute('aria-expanded','true');
  document.body.style.overflow = 'hidden';
}
function closeSidebar() {
  document.getElementById('docs-sidebar').classList.remove('open');
  document.getElementById('sidebar-overlay').classList.remove('open');
  document.getElementById('nav-menu-btn').setAttribute('aria-expanded','false');
  document.body.style.overflow = '';
}
(function(){
  var btn = document.getElementById('nav-menu-btn');
  var overlay = document.getElementById('sidebar-overlay');
  if (btn) btn.addEventListener('click', function() {
    document.getElementById('docs-sidebar').classList.contains('open') ? closeSidebar() : openSidebar();
  });
  if (overlay) overlay.addEventListener('click', closeSidebar);
  document.addEventListener('keydown', function(e) { if (e.key === 'Escape') closeSidebar(); });
  // Leaving the mobile layout (resize/rotate) must reset the drawer, otherwise
  // the overlay and body scroll-lock stay on and it reappears open when shrunk again.
  window.addEventListener('resize', function() {
    if (window.innerWidth > 1024 && document.getElementById('docs-sidebar').classList.contains('open')) closeSidebar();
  });
})();

function switchVersion(v) {
  var vc = window.__DOCSLIT_VERSIONS__;
  if (!vc) return;
  var pageId = window.__DOCSLIT_CURRENT_PAGE__ || _pageFromUrl() || 'introduction';
  // Offline version shells are sibling folders opened from file://.
  if (_OFFLINE) { window.location.href = '../' + v + '/index.html#' + pageId; return; }
  window.location.href = _docsRoot() + v + '/' + pageId;
}

${filterScript}
function _docsBase() {
  var configured = window.__DOCSLIT_BASE_PATH__ || '';
  var locale = window.__DOCSLIT_LOCALE__;
  var pageId = window.__DOCSLIT_PAGE_ID__ || window.__DOCSLIT_CURRENT_PAGE__;
  var pathName = window.location.pathname.replace(/\\/+$/, '');
  if (pageId && pathName) {
    var htmlSuffix = '/' + pageId + '.html';
    var pageSuffix = '/' + pageId;
    if (pathName.endsWith(htmlSuffix)) return (pathName.slice(0, -htmlSuffix.length) || '') + '/';
    if (pathName.endsWith(pageSuffix)) return (pathName.slice(0, -pageSuffix.length) || '') + '/';
  }
  var vc = window.__DOCSLIT_VERSIONS__;
  if (vc) {
    var marker = '/' + vc.current;
    var ix = pathName.lastIndexOf(marker + '/');
    if (ix >= 0) return pathName.slice(0, ix + marker.length + 1);
    if (pathName.endsWith(marker)) return pathName + '/';
    return (configured || '') + '/' + vc.current + '/';
  }
  if (locale && configured) {
    var locMarker = configured + '/' + locale;
    if (pathName === locMarker || pathName.startsWith(locMarker + '/')) return locMarker + '/';
  }
  if (configured) return configured + '/';
  return '/';
}
function _docsRoot() {
  var vc = window.__DOCSLIT_VERSIONS__;
  var base = _docsBase();
  if (!vc) return base;
  var marker = '/' + vc.current + '/';
  var ix = base.lastIndexOf(marker);
  if (ix < 0) return (window.__DOCSLIT_BASE_PATH__ || '') + '/';
  return base.slice(0, ix + 1);
}
function _pageFromUrl() {
  var vc = window.__DOCSLIT_VERSIONS__;
  var p = window.location.pathname.replace(/\\.html$/, '');
  if (vc) {
    var prefix = '/' + vc.current + '/';
    if (p.startsWith(prefix)) return p.slice(prefix.length) || null;
    return null;
  }
  return p.slice(1) || null;
}
function _escHtml(s) {
  return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}
function _itemLabel(el) {
  var l = el.querySelector('.sidebar-item-label, .api-nav-label');
  return (l || el).textContent.trim();
}
function _docTitle(t) {
  var tpl = window.__DOCSLIT_TITLE_TEMPLATE__;
  if (typeof tpl !== 'string' || tpl.indexOf('%s') < 0) return t + ' \u2014 ' + _siteName();
  var site = _siteName();
  return tpl.replace(/%site%|%s/g, function(m){ return m === '%s' ? t : site; });
}
function _siteName() {
  var n = document.querySelector('.nav-logo');
  var v = n && n.getAttribute('data-site-name');
  if (v) return v;
  var t = document.querySelector('.nav-logo-text');
  return t ? t.textContent.trim() : '';
}
function _toLabel(id) {
  var name = id.indexOf('/') !== -1 ? id.split('/').pop() : id;
  return name.replace(/-/g, ' ').replace(/\\b\\w/g, c => c.toUpperCase());
}
function _groupFor(id) {
  var el = document.querySelector('.sidebar-item[data-page="' + id + '"]');
  if (!el) return '';
  var section = el.closest('.sidebar-section');
  if (!section) return '';
  var title = section.querySelector('.sidebar-group-title');
  if (!title) return '';
  var lab = title.querySelector('.sidebar-group-label, .sidebar-group-root');
  return (lab || title).textContent.trim();
}
function _setBreadcrumb(id, title) {
  var crumb = document.getElementById('docs-breadcrumb-current');
  if (!crumb) return;
  var group = _groupFor(id);
  var tab = _tabLabelFor(id);
  var trail = (tab && group && tab.toLowerCase() === group.toLowerCase() ? [tab] : [tab, group]).filter(Boolean).join(' \\u203A ');
  crumb.textContent = trail ? trail + ' \\u203A ' + title : title;
}
function _pdfAssetHref(file) {
  var base = _docsBase();
  if (!file) return base;
  if (file.charAt(0) === '/') return file;
  return base + file;
}
function _printPdfButton() {
  return '<span class="meta-sep">|</span>' +
    '<button class="meta-btn"' + (_OFFLINE ? '' : ' onclick="printPage()"') + ' title="Save page as PDF"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/><polyline points="10 9 9 9 8 9"/></svg> Save as PDF</button>';
}
function _pdfDownloadButton(id) {
  var m = window.__DOCSLIT_PDF__;
  if (!m) return _printPdfButton();
  var chapterId = m.pageToChapter && m.pageToChapter[id];
  var chapter = null;
  if (chapterId && m.chapters) {
    for (var i = 0; i < m.chapters.length; i++) {
      if (m.chapters[i].id === chapterId) { chapter = m.chapters[i]; break; }
    }
  }
  var items = '<button type="button" class="pdf-menu-item" role="menuitem" onclick="printPage();closePdfMenu()">This page as PDF</button>';
  if (chapter) {
    items += '<a class="pdf-menu-item" role="menuitem" href="' + _escHtml(_pdfAssetHref(chapter.file)) + '" download>Download this chapter as PDF</a>';
  }
  if (m.fullManual) {
    items += '<a class="pdf-menu-item" role="menuitem" href="' + _escHtml(_pdfAssetHref(m.fullManual.file)) + '" download>Download full documentation</a>';
  }
  return '<span class="meta-sep">|</span><div class="pdf-menu">' +
    '<button type="button" class="meta-btn pdf-menu-btn" onclick="togglePdfMenu(event)" aria-haspopup="true" aria-expanded="false" title="Download PDF">' +
    '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/><polyline points="10 9 9 9 8 9"/></svg> Download PDF <span class="pdf-menu-chevron" aria-hidden="true">▾</span></button>' +
    '<div class="pdf-menu-dropdown" role="menu" hidden>' + items + '</div></div>';
}
function _mcpUrl() {
  var siteUrl = window.__DOCSLIT_SITE_URL__ || '';
  return siteUrl ? siteUrl + String(window.__DOCSLIT_BASE_PATH__ || '').replace(/\\/+$/, '') : '';
}
function _contextualItems(title) {
  var pg = _docsPageEl();
  if (pg && pg.getAttribute('data-hide-actions') === 'true') return [];
  var siteUrl = window.__DOCSLIT_SITE_URL__ || '';
  var id = window.__DOCSLIT_CURRENT_PAGE__ || window.__DOCSLIT_PAGE_ID__ || '';
  var pageUrl = siteUrl && id ? siteUrl + _docsBase() + id : '';
  var opts = window.__DOCSLIT_CONTEXTUAL__ || ['copy', 'chatgpt', 'claude', 'mcp'];
  var h1 = document.querySelector('#docs-content h1');
  return dlContextualItems(opts, { siteUrl: siteUrl, mcpUrl: _mcpUrl(), mcpName: window.__DOCSLIT_MCP_NAME__ || '', pageUrl: pageUrl, markdownUrl: pageUrl ? pageUrl + '.md' : '', title: title || (h1 ? h1.textContent.trim() : id), path: '/' + id });
}
function _copyPageDropdownItems() {
  return dlContextualItemsHtml(_contextualItems());
}
function _mdButtons(id, title) {
  var items = _contextualItems(title);
  return (items.length ? '<span class="meta-sep">|</span>' + dlContextualMenuHtml(items) : '') +
    (window.__DOCSLIT_PDF__ ? _pdfDownloadButton(id) : _printPdfButton());
}
function _buildMetaBar(meta, id) {
  const parts = [];
  if (meta.tag) parts.push('<span>' + _escHtml(meta.tag) + '</span>');
  if (meta.component) parts.push('<span>\\u2022</span><span>' + _escHtml(meta.component) + '</span>');
  if (meta.readtime) parts.push('<span>\\u2022</span><span>' + _escHtml(meta.readtime) + '</span>');
  if (meta.updated) parts.push('<span>\\u2022</span><span>Updated ' + _escHtml(meta.updated) + '</span>');
  parts.push(_mdButtons(id, meta.title));
  return '<div class="page-meta">' + parts.join('') + '</div>';
}

async function copyMd() {
  try {
    var id = window.__DOCSLIT_CURRENT_PAGE__ || window.__DOCSLIT_PAGE_ID__ || '';
    if (!id) return;
    var res = await fetch(_docsBase() + id + '.md');
    if (!res.ok) throw new Error('Not found');
    var text = await res.text();
    await navigator.clipboard.writeText(text);
    var btn = document.querySelector('.copy-page-main');
    if (btn) { var orig = btn.innerHTML; btn.innerHTML = btn.innerHTML.replace('Copy page', 'Copied!'); setTimeout(function() { btn.innerHTML = orig; }, 2000); }
  } catch(e) { console.error('Copy failed', e); }
}

window.loadPage = loadPage;
window.activateSidebar = activateSidebar;
window.closeSidebar = closeSidebar;
window.openSidebar = openSidebar;
window.switchVersion = switchVersion;
function viewMd() {
  var id = window.__DOCSLIT_CURRENT_PAGE__ || window.__DOCSLIT_PAGE_ID__ || '';
  if (id) window.open(_docsBase() + id + '.md', '_blank');
}
function printPage() {
  window.print();
}
function togglePdfMenu(e) {
  e.stopPropagation();
  var menu = e.currentTarget.closest('.pdf-menu');
  if (!menu) return;
  var dd = menu.querySelector('.pdf-menu-dropdown');
  var btn = menu.querySelector('.pdf-menu-btn');
  if (!dd) return;
  var open = !dd.hidden;
  document.querySelectorAll('.pdf-menu-dropdown').forEach(function(el) { el.hidden = true; });
  document.querySelectorAll('.pdf-menu-btn').forEach(function(el) { el.setAttribute('aria-expanded', 'false'); });
  if (!open) { dd.hidden = false; if (btn) btn.setAttribute('aria-expanded', 'true'); }
}
function closePdfMenu() {
  document.querySelectorAll('.pdf-menu-dropdown').forEach(function(el) { el.hidden = true; });
  document.querySelectorAll('.pdf-menu-btn').forEach(function(el) { el.setAttribute('aria-expanded', 'false'); });
}
function toggleCopyMenu(e) {
  e.stopPropagation();
  closePdfMenu();
  var src = e.currentTarget && e.currentTarget.closest ? e.currentTarget : e.target;
  var menu = src.closest('.copy-page-menu');
  if (!menu) return;
  var dd = menu.querySelector('.copy-page-dropdown');
  var btn = menu.querySelector('.copy-page-toggle');
  if (!dd) return;
  var open = !dd.hidden;
  closeCopyMenu();
  if (!open) {
    dd.hidden = false;
    if (btn) btn.setAttribute('aria-expanded', 'true');
    var tocEl = menu.closest('.docs-toc');
    if (tocEl) tocEl.style.overflow = 'visible';
  }
}
function closeCopyMenu() {
  document.querySelectorAll('.copy-page-dropdown').forEach(function(el) { el.hidden = true; });
  document.querySelectorAll('.copy-page-toggle').forEach(function(el) { el.setAttribute('aria-expanded', 'false'); });
  var tocEl = document.getElementById('docs-toc');
  if (tocEl) tocEl.style.overflow = '';
}
async function copyMcpCommand() {
  try {
    var siteUrl = _mcpUrl();
    if (!siteUrl) return;
    var cmd = 'npx docslit mcp ' + siteUrl;
    await navigator.clipboard.writeText(cmd);
    var item = document.querySelector('.copy-page-item[onclick*="copyMcpCommand"]');
    if (item) {
      var titleEl = item.querySelector('.copy-page-item-title');
      if (titleEl) { var orig = titleEl.textContent; titleEl.textContent = 'Copied!'; setTimeout(function() { titleEl.textContent = orig; }, 2000); }
    }
  } catch(e) { console.error('Copy failed', e); }
}
document.addEventListener('click', function(e) { if (e && e.__dlKeepMenus) return; closePdfMenu(); closeCopyMenu(); });
window.copyMd = copyMd;
window.viewMd = viewMd;
window.toggleCopyMenu = toggleCopyMenu;
window.closeCopyMenu = closeCopyMenu;
window.copyMcpCommand = copyMcpCommand;
window.printPage = printPage;
window.togglePdfMenu = togglePdfMenu;
window.closePdfMenu = closePdfMenu;
window._filterSidebar = _filterSidebar;
window._filterKey = _filterKey;
window._clearSidebarFilter = _clearSidebarFilter;
${offline ? buildEventDelegation() : ''}`;
}


const PDF_DOC_ICON = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/><polyline points="10 9 9 9 8 9"/></svg>';

function pdfAssetHref(assetPrefix, file) {
  return `${assetPrefix}${file}`;
}

function pdfButtons(id, pdfManifest, assetPrefix = '') {
  if (!pdfManifest) {
    return `<span class="meta-sep">|</span><button class="meta-btn" onclick="printPage()" title="Save page as PDF">${PDF_DOC_ICON} Save as PDF</button>`;
  }
  const chapterId = pdfManifest.pageToChapter?.[id];
  const chapter = chapterId ? pdfManifest.chapters?.find((c) => c.id === chapterId) : null;
  let items = '<button type="button" class="pdf-menu-item" role="menuitem" onclick="printPage();closePdfMenu()">This page as PDF</button>';
  if (chapter) {
    items += `<a class="pdf-menu-item" role="menuitem" href="${escHtml(pdfAssetHref(assetPrefix, chapter.file))}" download>Download this chapter as PDF</a>`;
  }
  if (pdfManifest.fullManual) {
    items += `<a class="pdf-menu-item" role="menuitem" href="${escHtml(pdfAssetHref(assetPrefix, pdfManifest.fullManual.file))}" download>Download full documentation</a>`;
  }
  return `<span class="meta-sep">|</span><div class="pdf-menu"><button type="button" class="meta-btn pdf-menu-btn" onclick="togglePdfMenu(event)" aria-haspopup="true" aria-expanded="false" title="Download PDF">${PDF_DOC_ICON} Download PDF <span class="pdf-menu-chevron" aria-hidden="true">▾</span></button><div class="pdf-menu-dropdown" role="menu" hidden>${items}</div></div>`;
}

function mdButtons(config, meta, id, pdfManifest = null, assetPrefix = '', siteUrl = '', hrefPrefix = '') {
  const pageUrl = siteUrl && id ? `${siteUrl}${hrefPrefix}/${id}` : '';
  const items = contextualItems(contextualFor(config, meta), {
    siteUrl, mcpUrl: siteUrl ? getAgentBaseUrl(config) : '', mcpName: siteSkillName(config), pageUrl, markdownUrl: pageUrl ? `${pageUrl}.md` : '', title: meta.title || toLabel(id), path: `/${id}`,
    iconHtml: (n) => renderIcon(n, { size: 16, className: 'nav-icon' }),
  });
  const menu = items.length ? `<span class="meta-sep">|</span>${contextualMenuHtml(items)}` : '';
  return menu + pdfButtons(id, pdfManifest, assetPrefix);
}

function injectPageMeta(config, meta, id, pdfManifest = null, assetPrefix = '', siteUrl = '', hrefPrefix = '') {
  const parts = [];
  if (meta.tag) parts.push(`<span>${escHtml(meta.tag)}</span>`);
  if (meta.component) parts.push(`<span>•</span><span>${escHtml(meta.component)}</span>`);
  if (meta.readtime) parts.push(`<span>•</span><span>${escHtml(meta.readtime)}</span>`);
  if (meta.updated) parts.push(`<span>•</span><span>Updated ${escHtml(meta.updated)}</span>`);
  parts.push(mdButtons(config, meta, id, pdfManifest, assetPrefix, siteUrl, hrefPrefix));
  return `<div class="page-meta">${parts.join('')}</div>`;
}

function buildApiSidebarHtml(specData, activePageId, apiMeta, offline = false, hrefFor = (id) => id) {
  const byTag = new Map();
  for (const ep of specData) {
    const tag = ep.tags[0] || 'Default';
    if (!byTag.has(tag)) byTag.set(tag, []);
    byTag.get(tag).push(ep);
  }

  function renderEndpoint(ep) {
    if (!ep.operationId) return '';
    const slug = ep.operationId.replace(/([a-z])([A-Z])/g, '$1-$2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1-$2').toLowerCase();
    const pageId = `api/${slug}`;
    const activeClass = pageId === activePageId ? ' active' : '';
    const methodClass = ep.method.toLowerCase();
    const label = ep.summary || ep.path;
    const click = offline ? '' : ` onclick="loadPage('${escHtml(pageId)}',this);if(window.innerWidth<=1024)closeSidebar();return false;"`;
    return `<a class="sidebar-item api-nav-item${activeClass}" data-page="${escHtml(pageId)}" href="${escHtml(hrefFor(pageId))}"${click}><span class="api-nav-label">${escHtml(label)}</span><span class="method-badge ${methodClass}">${ep.method}</span></a>`;
  }

  function renderTagSection(tagName) {
    const eps = byTag.get(tagName);
    if (!eps || !eps.length) return '';
    let out = `<div class="sidebar-tag-section">`;
    out += `<div class="sidebar-tag-title">${escHtml(tagName)}</div>`;
    for (const ep of eps) out += renderEndpoint(ep);
    out += `</div>`;
    return out;
  }

  const tagGroups = apiMeta?.tagGroups || [];
  let html = '';

  if (tagGroups.length) {
    const renderedTags = new Set();
    for (const group of tagGroups) {
      let groupContent = '';
      for (const tagName of group.tags) {
        groupContent += renderTagSection(tagName);
        renderedTags.add(tagName);
      }
      if (!groupContent) continue;
      html += `<div class="sidebar-section">`;
      html += `<div class="sidebar-group-title">${escHtml(group.name)}</div>`;
      html += groupContent;
      html += `</div>`;
    }
    for (const [tag] of byTag) {
      if (!renderedTags.has(tag)) {
        html += `<div class="sidebar-section">`;
        html += `<div class="sidebar-group-title">${escHtml(tag)}</div>`;
        const eps = byTag.get(tag);
        for (const ep of eps) html += renderEndpoint(ep);
        html += `</div>`;
      }
    }
  } else {
    for (const [tag, eps] of byTag) {
      html += `<div class="sidebar-section">`;
      html += `<div class="sidebar-group-title">${escHtml(tag)}</div>`;
      for (const ep of eps) html += renderEndpoint(ep);
      html += `</div>`;
    }
  }
  return html;
}

function buildVersionSelector(versionConfig, currentVersion, offline = false) {
  const options = versionConfig.list.map(v => {
    const label = v.tag ? `${escHtml(v.version)} (${escHtml(v.tag)})` : escHtml(v.version);
    const selected = v.version === currentVersion ? ' selected' : '';
    return `<option value="${escHtml(v.version)}"${selected}>${label}</option>`;
  }).join('');
  const changeHandler = offline ? '' : ' onchange="switchVersion(this.value)"';
  return `<select class="version-select" id="version-select"${changeHandler} aria-label="Documentation version">${options}</select>`;
}

function escHtml(s) {
  return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}

function getFirstDocPageId(config) {
  for (const group of (config.sidebar || [])) {
    for (const item of (group.pages || [])) {
      if (typeof item === 'string' && !item.startsWith('api/')) return item;
      if (item.id && !item.id.startsWith('api/')) return item.id;
    }
  }
  return null;
}

function getFirstApiPageId(specData) {
  if (!specData?.length) return null;
  const ep = specData[0];
  if (!ep.operationId) return null;
  const slug = ep.operationId.replace(/([a-z])([A-Z])/g, '$1-$2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1-$2').toLowerCase();
  return `api/${slug}`;
}

const _apiIcon = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M16 18l6-6-6-6"/><path d="M8 6l-6 6 6 6"/></svg>';
const _docsIcon = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 19.5A2.5 2.5 0 016.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 014 19.5v-15A2.5 2.5 0 016.5 2z"/></svg>';

function buildSidebarModeLink(targetPageId, label, icon, offline = false, hrefFor = (id) => id) {
  const click = offline ? '' : ` onclick="loadPage('${escHtml(targetPageId)}',this);if(window.innerWidth<=1024)closeSidebar();return false;"`;
  return `<div class="sidebar-mode-link"><a class="sidebar-item sidebar-mode-item" data-page="${escHtml(targetPageId)}" href="${escHtml(hrefFor(targetPageId))}"${click}>${icon} ${escHtml(label)}</a></div>`;
}

function buildWsScript(port) {
  return `
(function(){
  const ws = new WebSocket('ws://localhost:${port}');
  ws.addEventListener('message', e => {
    const msg = JSON.parse(e.data);
    if (msg.type === 'reload') window.location.reload();
  });
  ws.addEventListener('close', () => setTimeout(() => window.location.reload(), 1500));
})();`;
}

function buildDevLoader() {
  return `
async function loadPage(id, el) {
  window.__DOCSLIT_CURRENT_PAGE__ = id;
  document.documentElement.setAttribute('data-current-path', '/' + id);
  activateSidebar(id);
  window.scrollTo(0, 0);
  const target = _docsBase() + id;
  if (location.pathname !== target) history.pushState({page: id}, '', target);
  _setBreadcrumb(id, _toLabel(id));
  const content = document.getElementById('docs-content');
  content.innerHTML = '<div class="loading-state">Loading…</div>';
  try {
    var vc = window.__DOCSLIT_VERSIONS__;
    const apiPath = vc ? '/api/page/' + vc.current + '/' + id : '/api/page/' + id;
    const res = await fetch(apiPath);
    if (!res.ok) throw new Error(res.statusText);
    const { meta, html, nav } = await res.json();
    window.__DOCSLIT_FB_OFF__ = nav ? !!nav.hideFeedback : meta.feedback === false;
    _applyPageInfo(nav);
    var isApi = id.startsWith('api/') || meta.layout === 'api';
    if (isApi) document.body.classList.add('api-layout'); else document.body.classList.remove('api-layout');
    _switchSidebarMode(isApi ? 'api' : 'docs');
    if (meta.title) {
      document.title = _docTitle(meta.title);
      _setBreadcrumb(id, meta.title);
      var sidebarEl = document.querySelector('.sidebar-item[data-page="' + id + '"]');
      if (sidebarEl) {
        var labelSpan = sidebarEl.querySelector('.sidebar-item-label, .api-nav-label');
        var sidebarLabel = (typeof meta.sidebar_title === 'string' && meta.sidebar_title.trim()) || meta.title;
        if (labelSpan) labelSpan.textContent = sidebarLabel;
        else sidebarEl.textContent = sidebarLabel;
      }
    }
    var metaDesc = document.querySelector('meta[name="description"]');
    if (metaDesc) metaDesc.setAttribute('content', meta.description || meta.desc || '');
    content.innerHTML = '';
    if (meta.draft) content.insertAdjacentHTML('beforeend', '<div class="draft-banner" role="status"><span><strong>Draft page</strong> — not visible in production. Remove <code>draft: true</code> from frontmatter to publish.</span></div>');
    const metaBar = _buildMetaBar(meta, id);
    const tmp = document.createElement('div');
    tmp.innerHTML = html;
    const h1 = tmp.querySelector('h1');
    if (h1) { if (nav && nav.before) content.insertAdjacentHTML('beforeend', nav.before); content.appendChild(document.importNode(h1, true)); content.insertAdjacentHTML('beforeend', (nav && nav.after ? nav.after : '') + metaBar); tmp.querySelector('h1').remove(); }
    else { content.insertAdjacentHTML('beforeend', metaBar); }
    content.insertAdjacentHTML('beforeend', tmp.innerHTML);
    _wrapTables(content);
    _decorateContent(content);
    buildToc(content);
    content.insertAdjacentHTML('beforeend', _buildPrevNext(id));
    _placeApiExamples(content, isApi);
    if (window.__DOCSLIT_NAVIGATED__) document.dispatchEvent(new CustomEvent('docslit:navigate', { detail: { page: id, path: location.pathname } }));
    window.__DOCSLIT_NAVIGATED__ = true;
  } catch(e) {
    _show404(id);
  }
}

window.addEventListener('DOMContentLoaded', () => {
  _updateThemeBtn();
  _a11yUpdateUI();
  const fromPath = _pageFromUrl();
  const fromHash = location.hash.slice(1);
  const firstEl = document.querySelector('.sidebar-item');
  const firstId = fromPath || fromHash || (firstEl && firstEl.dataset.page) || 'introduction';
  history.replaceState({page: firstId}, '', _docsBase() + firstId);
  loadPage(firstId, document.querySelector(\`.sidebar-item[data-page="\${firstId}"]\`));
});

window.addEventListener('popstate', () => {
  const id = _pageFromUrl() || document.querySelector('.sidebar-item')?.dataset.page || 'introduction';
  // same page, only the #fragment changed: scroll to it instead of reloading the page
  if (id === window.__DOCSLIT_CURRENT_PAGE__ && location.hash) { _scrollToHash(); return; }
  loadPage(id, document.querySelector(\`.sidebar-item[data-page="\${id}"]\`));
});`;
}

function buildStaticLoader() {
  return `
const _htmlCache = {};

async function _fetchPageHtml(id) {
  if (_htmlCache[id] !== undefined) return _htmlCache[id];
  try {
    const res = await fetch(_docsBase() + id + '.html');
    if (!res.ok) {
      var vc = window.__DOCSLIT_VERSIONS__;
      if (vc && vc.current !== vc.default) {
        const fallback = await fetch(_docsRoot() + vc.default + '/' + id + '.html');
        if (fallback.ok) { _htmlCache[id] = await fallback.text(); return _htmlCache[id]; }
      }
      throw new Error('Not found');
    }
    _htmlCache[id] = await res.text();
  } catch(e) { _htmlCache[id] = null; }
  return _htmlCache[id];
}

async function loadPage(id, el) {
  window.__DOCSLIT_CURRENT_PAGE__ = id;
  document.documentElement.setAttribute('data-current-path', '/' + id);
  activateSidebar(id);
  window.scrollTo(0, 0);
  const target = _docsBase() + id;
  if (location.pathname !== target) history.pushState({page: id}, '', target);
  const content = document.getElementById('docs-content');
  content.textContent = 'Loading…';
  const htmlText = await _fetchPageHtml(id);
  if (!htmlText) { _show404(id); return; }
  const parser = new DOMParser();
  const doc = parser.parseFromString(htmlText, 'text/html');
  const isApi = doc.body.classList.contains('api-layout');
  if (isApi) document.body.classList.add('api-layout'); else document.body.classList.remove('api-layout');
  _switchSidebarMode(isApi ? 'api' : 'docs');
  _applyPageInfo(_pageInfoFromDoc(doc));
  const remoteContent = doc.getElementById('docs-content');
  window.__DOCSLIT_FB_OFF__ = !!(remoteContent && remoteContent.hasAttribute('data-feedback-off'));
  var _hasTpl = typeof window.__DOCSLIT_TITLE_TEMPLATE__ === 'string';
  const fullTitle = doc.querySelector('title')?.textContent || '';
  const pageTitle = _hasTpl
    ? ((doc.querySelector('#docs-content h1') || {}).textContent || fullTitle).trim()
    : fullTitle.split(' — ')[0];
  if (pageTitle) {
    document.title = _hasTpl ? fullTitle : _docTitle(pageTitle);
    _setBreadcrumb(id, pageTitle);
  }
  var remoteDesc = doc.querySelector('meta[name="description"]');
  var metaDesc = document.querySelector('meta[name="description"]');
  if (metaDesc) metaDesc.setAttribute('content', remoteDesc ? remoteDesc.getAttribute('content') || '' : '');
  // setHTMLUnsafe attaches the build-time shadow roots (<template shadowrootmode>); innerHTML
  // leaves them inert, and the component loader attaches them.
  if (content.setHTMLUnsafe) content.setHTMLUnsafe(remoteContent ? remoteContent.innerHTML : '');
  else content.innerHTML = remoteContent ? remoteContent.innerHTML : '';
  _wrapTables(content);
  _decorateContent(content);
  buildToc(content);
  content.insertAdjacentHTML('beforeend', _buildPrevNext(id));
  _placeApiExamples(content, isApi);
  if (window.__DOCSLIT_NAVIGATED__) document.dispatchEvent(new CustomEvent('docslit:navigate', { detail: { page: id, path: location.pathname } }));
  window.__DOCSLIT_NAVIGATED__ = true;
}

window.addEventListener('DOMContentLoaded', () => {
  _updateThemeBtn();
  _a11yUpdateUI();
  var preRenderedId = window.__DOCSLIT_PAGE_ID__;
  if (preRenderedId) {
    window.__DOCSLIT_CURRENT_PAGE__ = preRenderedId;
    activateSidebar(preRenderedId);
    var content = document.getElementById('docs-content');
    window.__DOCSLIT_FB_OFF__ = content.hasAttribute('data-feedback-off');
    _wrapTables(content);
    _decorateContent(content);
    buildToc(content);
    content.insertAdjacentHTML('beforeend', _buildPrevNext(preRenderedId));
    var isApi = preRenderedId.startsWith('api/') || document.body.classList.contains('api-layout');
    _placeApiExamples(content, isApi);
    window.__DOCSLIT_NAVIGATED__ = true;
    // keep the #fragment (dropping it cancelled the browser's jump to the anchor) and scroll once decorated
    history.replaceState({page: preRenderedId}, '', location.pathname + location.hash);
    _scrollToHash();
  } else {
    const fromPath = _pageFromUrl();
    const fromHash = location.hash.slice(1);
    const firstEl = document.querySelector('.sidebar-item');
    const firstId = fromPath || fromHash || (firstEl && firstEl.dataset.page) || 'introduction';
    history.replaceState({page: firstId}, '', _docsBase() + firstId);
    loadPage(firstId, document.querySelector(\`.sidebar-item[data-page="\${firstId}"]\`));
  }
});

window.addEventListener('popstate', () => {
  const id = _pageFromUrl() || document.querySelector('.sidebar-item')?.dataset.page || 'introduction';
  // same page, only the #fragment changed: scroll to it instead of reloading the page
  if (id === window.__DOCSLIT_CURRENT_PAGE__ && location.hash) { _scrollToHash(); return; }
  loadPage(id, document.querySelector(\`.sidebar-item[data-page="\${id}"]\`));
});`;
}

function buildOfflineLoader() {
  return `
window.__DOCSLIT_PAGES__ = window.__DOCSLIT_PAGES__ || {};
const _loadedScripts = {};
const _isFile = location.protocol === 'file:';

function _safePushState(state, title, url) {
  if (_isFile) { location.hash = '#' + state.page; return; }
  history.pushState(state, title, url);
}
function _safeReplaceState(state, title, url) {
  if (_isFile) { location.hash = '#' + state.page; return; }
  history.replaceState(state, title, url);
}

function _loadPageData(id) {
  if (window.__DOCSLIT_PAGES__[id]) return Promise.resolve(window.__DOCSLIT_PAGES__[id]);
  const file = 'pages/' + id.replace(/\\//g, '--') + '.js';
  if (_loadedScripts[file]) return _loadedScripts[file];
  _loadedScripts[file] = new Promise((resolve) => {
    const s = document.createElement('script');
    s.src = file;
    s.onload = () => resolve(window.__DOCSLIT_PAGES__[id] || null);
    s.onerror = () => resolve(null);
    document.head.appendChild(s);
  });
  return _loadedScripts[file];
}

async function loadPage(id, el) {
  window.__DOCSLIT_CURRENT_PAGE__ = id;
  document.documentElement.setAttribute('data-current-path', '/' + id);
  activateSidebar(id);
  window.scrollTo(0, 0);
  _safePushState({page: id}, '', _isFile ? '' : _docsBase() + id);
  const content = document.getElementById('docs-content');
  content.textContent = 'Loading…';
  const data = await _loadPageData(id);
  if (!data) { _show404(id); return; }
  const { meta, html, nav } = data;
  window.__DOCSLIT_FB_OFF__ = nav ? !!nav.hideFeedback : meta.feedback === false;
  _applyPageInfo(nav);
  var isApi = id.startsWith('api/') || meta.layout === 'api';
  if (isApi) document.body.classList.add('api-layout'); else document.body.classList.remove('api-layout');
  _switchSidebarMode(isApi ? 'api' : 'docs');
  if (meta.title) {
    document.title = _docTitle(meta.title);
    _setBreadcrumb(id, meta.title);
  }
  var metaDescEl = document.querySelector('meta[name="description"]');
  if (metaDescEl) metaDescEl.setAttribute('content', meta.description || meta.desc || '');
  const metaBar = _buildMetaBar(meta, id);
  const tmp = document.createElement('div');
  tmp.innerHTML = html;
  const h1 = tmp.querySelector('h1');
  content.innerHTML = '';
  if (meta.draft) content.insertAdjacentHTML('beforeend', '<div class="draft-banner" role="status"><span><strong>Draft page</strong> — not visible in production builds.</span></div>');
  if (h1) { if (nav && nav.before) content.insertAdjacentHTML('beforeend', nav.before); content.appendChild(document.importNode(h1,true)); content.insertAdjacentHTML('beforeend', (nav && nav.after ? nav.after : '') + metaBar); tmp.querySelector('h1').remove(); }
  else { content.insertAdjacentHTML('beforeend', metaBar); }
  content.insertAdjacentHTML('beforeend', tmp.innerHTML);
  _wrapTables(content);
  _decorateContent(content);
  buildToc(content);
  content.insertAdjacentHTML('beforeend', _buildPrevNext(id));
  _placeApiExamples(content, isApi);
  if (window.__DOCSLIT_NAVIGATED__) document.dispatchEvent(new CustomEvent('docslit:navigate', { detail: { page: id, path: location.pathname } }));
  window.__DOCSLIT_NAVIGATED__ = true;
}

window.addEventListener('DOMContentLoaded', () => {
  _updateThemeBtn();
  _a11yUpdateUI();
  const _knownPages = new Set(Array.from(document.querySelectorAll('.sidebar-item[data-page]')).map(el => el.dataset.page));
  function _resolvePageLink(href) {
    var id = href.replace(/^\\.?\\//, '').replace(/\\.html$/, '').replace(/\\/$/, '');
    if (_knownPages.has(id)) return id;
    var cur = window.__DOCSLIT_CURRENT_PAGE__ || '';
    var dir = cur.lastIndexOf('/') >= 0 ? cur.slice(0, cur.lastIndexOf('/') + 1) : '';
    if (dir) { var resolved = dir + id; if (_knownPages.has(resolved)) return resolved; }
    return null;
  }
  document.addEventListener('click', function(e) {
    var href, el;
    el = e.target.closest('#docs-content a[href]');
    if (el) { href = el.getAttribute('href'); }
    if (!href) {
      el = e.target.closest('#docs-content [href]');
      if (el) href = el.getAttribute('href');
    }
    if (!href || href.startsWith('#') || href.startsWith('http://') || href.startsWith('https://') || href.startsWith('mailto:')) return;
    const id = _resolvePageLink(href);
    if (id) {
      e.preventDefault();
      loadPage(id);
    }
  });
  const fromHash = location.hash.slice(1);
  const fromPath = _isFile ? null : _pageFromUrl();
  const firstEl = document.querySelector('.sidebar-item');
  const firstId = fromHash || fromPath || (firstEl && firstEl.dataset.page) || 'introduction';
  _safeReplaceState({page: firstId}, '', _isFile ? '' : _docsBase() + firstId);
  loadPage(firstId, document.querySelector(\`.sidebar-item[data-page="\${firstId}"]\`));
});

window.addEventListener('popstate', () => {
  const id = location.hash.slice(1) || (_isFile ? null : _pageFromUrl()) || document.querySelector('.sidebar-item')?.dataset.page || 'introduction';
  loadPage(id, document.querySelector(\`.sidebar-item[data-page="\${id}"]\`));
});

if (_isFile) window.addEventListener('hashchange', () => {
  const id = location.hash.slice(1);
  if (id && id !== window.__DOCSLIT_CURRENT_PAGE__ && document.querySelector('.sidebar-item[data-page="' + id + '"]')) loadPage(id);
});

(function() {
  let _scrollbarHideTimer = null;
  function _showScrollbar() {
    document.documentElement.classList.add('scrolling');
    if (_scrollbarHideTimer) clearTimeout(_scrollbarHideTimer);
    _scrollbarHideTimer = setTimeout(() => {
      document.documentElement.classList.remove('scrolling');
    }, 1200);
  }
  window.addEventListener('scroll', _showScrollbar, { passive: true });
  window.addEventListener('mousemove', (e) => {
    if (e.clientX > window.innerWidth - 24) _showScrollbar();
  }, { passive: true });
})();`;
}

function buildSearchScript(mode, offline = false) {
  const fetchUrl = mode === 'dev'
    ? `(() => { var vc = window.__DOCSLIT_VERSIONS__; return vc ? '/api/search-index/' + vc.current : '/api/search-index'; })()`
    : `_docsBase() + 'search-index.json'`;

  const loadIndexBlock = offline
    ? `
    if (window.__DOCSLIT_SEARCH_INDEX__) {
      _searchIndex = window.__DOCSLIT_SEARCH_INDEX__;
    } else {
      await new Promise(function(resolve) {
        var s = document.createElement('script');
        s.src = 'search-index.js';
        s.onload = function() { resolve(); };
        s.onerror = function() { resolve(); };
        document.head.appendChild(s);
      });
      _searchIndex = window.__DOCSLIT_SEARCH_INDEX__ || [];
    }`
    : `
    if (window.__DOCSLIT_SEARCH_INDEX__) {
      _searchIndex = window.__DOCSLIT_SEARCH_INDEX__;
    } else {
      var url = ${fetchUrl};
      var res = await fetch(url);
      _searchIndex = await res.json();
    }`;

  const buildFlexBlock = `
    ${offline
      ? `if (!window.FlexSearch) {
      // file:// pages cannot import() modules; load the classic-script build.
      await new Promise(function(resolve, reject) {
        var s = document.createElement('script');
        s.src = 'flexsearch.iife.js';
        s.onload = resolve;
        s.onerror = function() { reject(new Error('flexsearch.iife.js not found')); };
        document.head.appendChild(s);
      });
    }
    var FlexSearch = window.FlexSearch;`
      : `var flexUrl = ${mode === 'dev' ? `'/vendor/flexsearch.js'` : `_docsBase() + 'flexsearch.js'`};
    var _fsMod = await import(flexUrl);
    var FlexSearch = _fsMod.default || _fsMod;`}
    _searchFlex = new FlexSearch.Document({
      document: { id: 'id', index: ['title', 'desc', 'body'], store: ['id', 'title', 'group', 'desc', 'section', 'pageTitle', 'tab'] },
      tokenize: 'forward',
      resolution: 9,
    });
    // Index in slices that yield to the main thread, so building the index
    // never shows up as one long task (it can take hundreds of ms on big sites).
    var _yield = (typeof scheduler !== 'undefined' && scheduler.yield)
      ? function() { return scheduler.yield(); }
      : function() { return new Promise(function(r) { setTimeout(r, 0); }); };
    var _sliceStart = performance.now();
    for (var _i = 0; _i < _searchIndex.length; _i++) {
      _searchFlex.add(_searchIndex[_i]);
      if (performance.now() - _sliceStart > 8) { await _yield(); _sliceStart = performance.now(); }
    }`;

  return `
var _searchIndex = null;
var _searchFlex = null;
var _searchActive = -1;
var _searchLoadPromise = null;
var _searchFailed = false;

function _searchOverlayOpen() {
  var overlay = document.getElementById('search-overlay');
  return !!(overlay && overlay.classList.contains('open'));
}

function _renderSearchLoading() {
  var container = document.getElementById('search-results');
  if (!container) return;
  var rows = '';
  for (var i = 0; i < 5; i++) {
    rows += '<div class="search-skel" aria-hidden="true">' +
      '<div class="search-skel-icon"></div>' +
      '<div class="search-skel-text"><div class="search-skel-line"></div><div class="search-skel-line short"></div></div>' +
      '</div>';
  }
  container.innerHTML =
    '<div class="search-loading" role="status" aria-live="polite">' +
      '<div class="search-loading-label"><span class="search-spinner" aria-hidden="true"></span>Preparing search…</div>' +
      rows +
    '</div>';
}

async function _loadSearchIndex() {
  if (_searchIndex && _searchFlex) return;
  if (_searchLoadPromise) return _searchLoadPromise;
  _searchLoadPromise = (async function() {
    try {
      ${loadIndexBlock}
      ${buildFlexBlock}
      _searchFailed = false;
    } catch(e) {
      console.error('Search index load failed:', e);
      _searchFailed = true;
      _searchIndex = _searchIndex || [];
    } finally {
      if (_searchOverlayOpen()) {
        var input = document.getElementById('search-input');
        var q = input ? input.value : '';
        if (q && q.trim()) handleSearchInput(q);
        else _renderDefaultResults();
      }
    }
  })();
  return _searchLoadPromise;
}

function _prefetchSearch() {
  if (_searchLoadPromise || (_searchIndex && _searchFlex)) return;
  var run = function() { _loadSearchIndex(); };
  if (typeof requestIdleCallback === 'function') requestIdleCallback(run, { timeout: 2500 });
  else setTimeout(run, 800);
}

function openSearch() {
  var overlay = document.getElementById('search-overlay');
  if (!overlay) return;
  overlay.classList.add('open');
  var input = document.getElementById('search-input');
  input.value = '';
  input.focus();
  _searchActive = -1;
  if (_searchIndex && _searchIndex.length) _renderDefaultResults();
  else _renderSearchLoading();
  _loadSearchIndex();
  document.body.style.overflow = 'hidden';
  overlay.addEventListener('keydown', _trapFocus);
}

function closeSearch() {
  var overlay = document.getElementById('search-overlay');
  overlay.classList.remove('open');
  overlay.removeEventListener('keydown', _trapFocus);
  document.body.style.overflow = '';
  var trigger = document.getElementById('search-trigger');
  if (trigger) trigger.focus();
}

function _trapFocus(e) {
  if (e.key !== 'Tab') return;
  var modal = document.querySelector('.search-modal');
  var focusable = modal.querySelectorAll('input, button, [tabindex]:not([tabindex="-1"])');
  if (!focusable.length) return;
  var first = focusable[0];
  var last = focusable[focusable.length - 1];
  if (e.shiftKey) {
    if (document.activeElement === first) { e.preventDefault(); last.focus(); }
  } else {
    if (document.activeElement === last) { e.preventDefault(); first.focus(); }
  }
}

function handleOverlayClick(e) {
  if (e.target === e.currentTarget) closeSearch();
}

function _quickAccessItems() {
  if (!_searchIndex || !_searchIndex.length) return [];
  var pages = [];
  for (var i = 0; i < _searchIndex.length; i++) {
    var doc = _searchIndex[i];
    if (doc.id && String(doc.id).indexOf('#') === -1) pages.push(doc);
    if (pages.length >= 8) break;
  }
  return pages.length ? pages : _searchIndex.slice(0, 8);
}

function _renderDefaultResults() {
  var container = document.getElementById('search-results');
  if (!container) return;
  if (_searchFailed && (!_searchIndex || !_searchIndex.length)) {
    container.innerHTML = '<div class="search-empty">Search is unavailable. Try refreshing the page.</div>';
    return;
  }
  if (!_searchIndex || !_searchIndex.length) {
    _renderSearchLoading();
    return;
  }
  var items = _quickAccessItems();
  var html = '<div class="search-group-title">Quick Access</div>';
  items.forEach(function(item, i) {
    html += _renderItem(item, i);
  });
  container.innerHTML = html;
  _searchActive = 0;
  _updateActive();
}

function _renderItem(item, idx) {
  var label = item.section ? (_esc(item.pageTitle || item.title) + ' → ' + _esc(item.section)) : _esc(item.title);
  var desc = item.section ? '' : (item.desc ? '<div class="search-item-desc">' + _esc(item.desc) + '</div>' : '');
  return '<div class="search-item" id="search-opt-' + idx + '" role="option" data-idx="' + idx + '" data-id="' + _esc(item.id) + '"' + (_OFFLINE ? '' : ' onclick="selectSearchItem(this)" onmouseenter="_searchActive=' + idx + ';_updateActive()"') + '>' +
    '<div class="search-item-icon"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z"/><polyline points="14 2 14 8 20 8"/></svg></div>' +
    '<div class="search-item-text"><div class="search-item-title">' + label + '</div>' +
    desc +
    '</div>' +
    '<span class="search-item-badge">' + _esc(item.tab || item.group) + '</span>' +
    '</div>';
}

function _renderItemHl(item, idx, query) {
  var title = item.section ? ((item.pageTitle || '') + ' → ' + item.section) : item.title;
  var desc = item.section ? '' : (item.desc ? '<div class="search-item-desc">' + _highlight(item.desc, query) + '</div>' : '');
  return '<div class="search-item" id="search-opt-' + idx + '" role="option" data-idx="' + idx + '" data-id="' + _esc(item.id) + '"' + (_OFFLINE ? '' : ' onclick="selectSearchItem(this)" onmouseenter="_searchActive=' + idx + ';_updateActive()"') + '>' +
    '<div class="search-item-icon"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z"/><polyline points="14 2 14 8 20 8"/></svg></div>' +
    '<div class="search-item-text"><div class="search-item-title">' + _highlight(title, query) + '</div>' +
    desc +
    '</div>' +
    '<span class="search-item-badge">' + _esc(item.tab || item.group) + '</span>' +
    '</div>';
}

function _esc(s) {
  return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}

function _highlight(text, query) {
  if (!query) return _esc(text);
  var safe = _esc(text);
  var q = query.replace(/[.*+?^\${}()|[\\]\\\\]/g, '\\\\$&');
  return safe.replace(new RegExp('(' + q + ')', 'gi'), '<mark class="hl">$1</mark>');
}

function _searchDocs(q, limit) {
  var results = [];
  if (_searchFlex) {
    var raw = _searchFlex.search(q, { limit: limit, enrich: true });
    var seen = {};
    for (var field of raw) {
      for (var entry of (field.result || [])) {
        if (!seen[entry.id]) {
          seen[entry.id] = true;
          results.push(entry.doc);
        }
      }
    }
  } else if (_searchIndex) {
    var ql = q.toLowerCase();
    for (var doc of _searchIndex) {
      if ((doc.title && doc.title.toLowerCase().includes(ql)) ||
          (doc.desc && doc.desc.toLowerCase().includes(ql)) ||
          (doc.body && doc.body.toLowerCase().includes(ql))) {
        results.push(doc);
        if (results.length >= limit) break;
      }
    }
  } else {
    return null;
  }
  return results;
}

function handleSearchInput(value) {
  var container = document.getElementById('search-results');
  var q = value.trim();
  if (!q) { _renderDefaultResults(); return; }
  var results = _searchDocs(q, 20);
  if (!results) { _renderSearchLoading(); return; }

  if (!results.length) {
    container.innerHTML = '<div class="search-empty">No results for "<strong>' + _esc(q) + '</strong>"</div>';
    _searchActive = -1;
    return;
  }

  var groups = {};
  results.forEach(function(r) {
    var g = (r.tab ? r.tab + ' \\u203A ' : '') + (r.group || 'Pages');
    if (!groups[g]) groups[g] = [];
    groups[g].push(r);
  });

  var html = '';
  var idx = 0;
  for (var g in groups) {
    html += '<div class="search-group-title">' + _esc(g) + '</div>';
    groups[g].forEach(function(item) {
      html += _renderItemHl(item, idx, q);
      idx++;
    });
  }
  container.innerHTML = html;
  _searchActive = 0;
  _updateActive();
}

function handleSearchKey(e) {
  var items = document.querySelectorAll('.search-item');
  if (e.key === 'ArrowDown') {
    e.preventDefault();
    _searchActive = Math.min(_searchActive + 1, items.length - 1);
    _updateActive();
  } else if (e.key === 'ArrowUp') {
    e.preventDefault();
    _searchActive = Math.max(_searchActive - 1, 0);
    _updateActive();
  } else if (e.key === 'Enter') {
    e.preventDefault();
    if (items[_searchActive]) selectSearchItem(items[_searchActive]);
  } else if (e.key === 'Escape') {
    closeSearch();
  }
}

function _updateActive() {
  var items = document.querySelectorAll('.search-item');
  items.forEach(function(el, i) { el.classList.toggle('active', i === _searchActive); el.setAttribute('aria-selected', i === _searchActive ? 'true' : 'false'); });
  var input = document.getElementById('search-input');
  if (items[_searchActive]) {
    items[_searchActive].scrollIntoView({ block: 'nearest' });
    if (input) input.setAttribute('aria-activedescendant', items[_searchActive].id);
  } else {
    if (input) input.setAttribute('aria-activedescendant', '');
  }
}

function selectSearchItem(el) {
  var id = el.dataset.id || '';
  var hash = '';
  var hashIdx = id.indexOf('#');
  if (hashIdx >= 0) {
    hash = id.slice(hashIdx + 1);
    id = id.slice(0, hashIdx);
  }
  closeSearch();
  loadPage(id).then(function() {
    if (hash) {
      var target = document.getElementById(hash);
      if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
      try { history.replaceState(history.state, '', (window.location.pathname || '') + '#' + hash); } catch (e) {}
    }
  }).catch(function() {
    loadPage(id);
    if (hash) setTimeout(function() {
      var target = document.getElementById(hash);
      if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 50);
  });
}

window.openSearch = openSearch;
window.closeSearch = closeSearch;
window.handleOverlayClick = handleOverlayClick;
window.handleSearchInput = handleSearchInput;
window.handleSearchKey = handleSearchKey;
window.selectSearchItem = selectSearchItem;
`;
}

/** Search entry points that stay in the app script: the shortcut, the trigger prefetch, the key labels. */
function buildSearchBoot() {
  return `
document.addEventListener('keydown', function(e) {
  if ((e.metaKey || e.ctrlKey) && e.key === 'k') {
    var overlay = document.getElementById('search-overlay');
    if (!overlay) return;
    e.preventDefault();
    if (overlay.classList.contains('open')) closeSearch();
    else openSearch();
  }
});

(function() {
  var isMac = navigator.platform.indexOf('Mac') > -1 || navigator.userAgent.indexOf('Mac') > -1;
  if (!isMac) {
    document.querySelectorAll('.search-trigger-kbd kbd:first-child').forEach(function(k) { k.textContent = 'Ctrl'; });
  }
  var trigger = document.getElementById('search-trigger');
  // Load and index search only when a visitor heads for it (hover, focus or
  // touch on the trigger; the keyboard shortcut opens it directly). Building
  // the index on every page load blocked the main thread for no benefit to
  // visitors who never search.
  if (trigger) {
    trigger.addEventListener('pointerenter', _prefetchSearch, { once: true });
    trigger.addEventListener('focus', _prefetchSearch, { once: true });
    trigger.addEventListener('touchstart', _prefetchSearch, { once: true, passive: true });
  }
})();

`;
}

/** The sidebar filter (an on-demand hook in hashed static builds). */
function buildSidebarFilterScript() {
  return `
// ── SIDEBAR FILTER ───────────────────────────────────────────────────────
var _filterIdx = -1;

function _getVisibleItems() {
  return Array.from(document.querySelectorAll('.sidebar-item')).filter(function(el) {
    return el.style.display !== 'none' && el.offsetParent !== null;
  });
}

function _updateFilterActive() {
  var items = _getVisibleItems();
  items.forEach(function(el, i) {
    el.classList.toggle('filter-focus', i === _filterIdx);
  });
  if (_filterIdx >= 0 && items[_filterIdx]) {
    items[_filterIdx].scrollIntoView({ block: 'nearest' });
  }
}

function _filterSidebar(query) {
  var clearBtn = document.getElementById('sidebar-filter-clear');
  clearBtn.classList.toggle('visible', query.length > 0);

  // With tabs only the visible pane is filtered.
  var scrollRoot = document.getElementById('sidebar-scroll');
  var scroll = scrollRoot.querySelector('.sidebar-pane:not([hidden])') || scrollRoot;
  var q = query.trim().toLowerCase();

  scroll.querySelectorAll('.sidebar-item').forEach(function(item) {
    if (!item.dataset.label) {
      var labelEl = item.querySelector('.sidebar-item-label, .api-nav-label');
      item.dataset.label = labelEl ? labelEl.textContent : item.textContent;
    }
  });
  scroll.querySelectorAll('.sidebar-link').forEach(function(l) { l.style.display = q ? 'none' : ''; });

  var noResults = scroll.querySelector('.sidebar-no-results');
  if (noResults) noResults.remove();

  _filterIdx = -1;

  if (!q) {
    scroll.querySelectorAll('.sidebar-item').forEach(function(item) {
      var target = item.querySelector('.sidebar-item-label, .api-nav-label') || item;
      target.innerHTML = _escFilter(item.dataset.label);
      item.style.display = '';
      item.classList.remove('filter-focus');
    });
    scroll.querySelectorAll('.sidebar-section').forEach(function(s) { s.style.display = ''; });
    scroll.querySelectorAll('.sidebar-group-title').forEach(function(g) { g.style.display = ''; });
    _sbRestore();
    return;
  }

  var anyVisible = false;
  scroll.querySelectorAll('.sidebar-section').forEach(function(section) {
    var items = section.querySelectorAll('.sidebar-item');
    var groupVisible = false;

    items.forEach(function(item) {
      item.classList.remove('filter-focus');
      var text = item.dataset.label;
      var lower = text.toLowerCase();
      var idx = lower.indexOf(q);
      if (item.classList.contains('sidebar-group-root')) { if (idx >= 0) { groupVisible = true; anyVisible = true; } return; }
      if (idx >= 0) {
        var target = item.querySelector('.sidebar-item-label, .api-nav-label') || item;
        target.innerHTML = _escFilter(text.slice(0, idx))
          + '<mark class="filter-hl">' + _escFilter(text.slice(idx, idx + q.length)) + '</mark>'
          + _escFilter(text.slice(idx + q.length));
        item.style.display = '';
        groupVisible = true;
        anyVisible = true;
      } else {
        item.style.display = 'none';
      }
    });

    section.style.display = groupVisible ? '' : 'none';
    if (groupVisible) section.querySelectorAll('details.sidebar-details').forEach(function(d) {
      if (Array.prototype.some.call(d.querySelectorAll('.sidebar-item'), function(i) { return i.style.display !== 'none'; })) _sbSet(d, true);
    });
    var gt = section.querySelector('.sidebar-group-title');
    if (gt) gt.style.display = groupVisible ? '' : 'none';
  });

  if (!anyVisible) {
    var msg = document.createElement('div');
    msg.className = 'sidebar-no-results';
    msg.textContent = 'No pages match \\u201c' + query.trim() + '\\u201d';
    scroll.appendChild(msg);
  }
}

function _filterKey(e) {
  var items = _getVisibleItems();
  if (!items.length) return;
  var input = document.getElementById('sidebar-filter');

  if (e.key === 'ArrowDown') {
    e.preventDefault();
    _filterIdx = Math.min(_filterIdx + 1, items.length - 1);
    _updateFilterActive();
  } else if (e.key === 'ArrowUp') {
    e.preventDefault();
    if (_filterIdx <= 0) { _filterIdx = -1; _updateFilterActive(); return; }
    _filterIdx--;
    _updateFilterActive();
  } else if (e.key === 'Enter') {
    e.preventDefault();
    if (_filterIdx >= 0 && items[_filterIdx]) {
      var id = items[_filterIdx].dataset.page;
      input.value = '';
      _filterSidebar('');
      loadPage(id, items[_filterIdx]);
      if (window.innerWidth <= 1024) closeSidebar();
    } else if (items.length === 1) {
      var id = items[0].dataset.page;
      input.value = '';
      _filterSidebar('');
      loadPage(id, items[0]);
      if (window.innerWidth <= 1024) closeSidebar();
    }
  } else if (e.key === 'Escape') {
    if (input.value) {
      e.preventDefault();
      e.stopPropagation();
      input.value = '';
      _filterSidebar('');
    }
  }
}

function _clearSidebarFilter() {
  var input = document.getElementById('sidebar-filter');
  input.value = '';
  input.focus();
  _filterSidebar('');
}

function _escFilter(s) {
  return s.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
}

`;
}

function buildTheme() {
  return `
const _THEME_CYCLE = ['system','light','dark'];
const _THEME_ICONS = {
  system: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75"><rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8M12 17v4"/></svg>',
  light:  '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41"/></svg>',
  dark:   '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>'
};

function _updateThemeBtn() {
  const mode = window.__themeMode || 'system';
  const btn = document.getElementById('theme-btn');
  if (btn) btn.innerHTML = _THEME_ICONS[mode];
}

function toggleTheme() {
  if (window.__themeStrict) return;
  const cur = window.__themeMode || 'system';
  const next = _THEME_CYCLE[(_THEME_CYCLE.indexOf(cur) + 1) % _THEME_CYCLE.length];
  window.__themeMode = next;
  try { localStorage.setItem('docslit-theme', next); } catch (e) {}
  const h = document.documentElement;
  if (window.__applyThemeMode) window.__applyThemeMode(next);
  else {
    h.classList.remove('light', 'dark');
    if (next === 'light') h.classList.add('light');
    else if (next === 'dark') h.classList.add('dark');
    else if (window.matchMedia('(prefers-color-scheme:dark)').matches) h.classList.add('dark');
  }
  _updateThemeBtn();
}`;
}

function buildA11y() {
  return `
const _A11Y_TEXT_MIN = -3, _A11Y_TEXT_MAX = 5;

function _a11yRemoveTextClasses() {
  var h = document.documentElement;
  for (var i = _A11Y_TEXT_MIN; i <= _A11Y_TEXT_MAX; i++) {
    if (i !== 0) h.classList.remove('a11y-text-' + (i > 0 ? 'p' : 'm') + Math.abs(i));
  }
}

function _a11yUpdateUI() {
  var ts = parseInt(localStorage.getItem('docslit-a11y-textsize')) || 0;
  var el = document.getElementById('a11y-size-value');
  if (el) el.textContent = ts;
  ['contrast', 'grayscale', 'underline'].forEach(function(k) {
    var lbl = document.getElementById('a11y-' + k + '-label');
    if (lbl) {
      var on = localStorage.getItem('docslit-a11y-' + k) === '1';
      lbl.textContent = on ? 'On' : 'Off';
      lbl.closest('.a11y-toggle-row')?.classList.toggle('active', on);
    }
  });
}

function toggleA11yPanel() {
  var panel = document.getElementById('a11y-panel');
  if (!panel) return;
  var open = panel.classList.toggle('open');
  if (open) _a11yUpdateUI();
}

function closeA11yPanel() {
  var panel = document.getElementById('a11y-panel');
  if (panel) panel.classList.remove('open');
}

function a11yTextSize(delta) {
  var cur = parseInt(localStorage.getItem('docslit-a11y-textsize')) || 0;
  var next = Math.max(_A11Y_TEXT_MIN, Math.min(_A11Y_TEXT_MAX, cur + delta));
  _a11yRemoveTextClasses();
  if (next !== 0) document.documentElement.classList.add('a11y-text-' + (next > 0 ? 'p' : 'm') + Math.abs(next));
  localStorage.setItem('docslit-a11y-textsize', String(next));
  _a11yUpdateUI();
}

function a11yToggle(key) {
  var storageKey = 'docslit-a11y-' + key;
  var cls = 'a11y-' + key;
  var on = localStorage.getItem(storageKey) !== '1';
  if (on) {
    localStorage.setItem(storageKey, '1');
    document.documentElement.classList.add(cls);
  } else {
    localStorage.removeItem(storageKey);
    document.documentElement.classList.remove(cls);
  }
  _a11yUpdateUI();
}

function a11yReset() {
  _a11yRemoveTextClasses();
  document.documentElement.classList.remove('a11y-contrast', 'a11y-grayscale', 'a11y-underline');
  localStorage.removeItem('docslit-a11y-textsize');
  localStorage.removeItem('docslit-a11y-contrast');
  localStorage.removeItem('docslit-a11y-grayscale');
  localStorage.removeItem('docslit-a11y-underline');
  _a11yUpdateUI();
}

document.addEventListener('click', function(e) {
  var panel = document.getElementById('a11y-panel');
  var btn = document.getElementById('a11y-btn');
  if (!panel) return;
  if (panel.classList.contains('open') && !panel.contains(e.target) && e.target !== btn && !btn.contains(e.target)) {
    closeA11yPanel();
    return;
  }
  if (btn && (e.target === btn || btn.contains(e.target)) && _OFFLINE) { toggleA11yPanel(); return; }
  var t = e.target.closest ? e.target.closest('[data-a11y]') : null;
  if (t && _OFFLINE) { a11yToggle(t.dataset.a11y); return; }
  var sizeBtn = e.target.closest ? e.target.closest('.a11y-size-btn') : null;
  if (sizeBtn && _OFFLINE) { a11yTextSize(sizeBtn.textContent.trim() === '+' ? 1 : -1); return; }
  if (e.target.closest && e.target.closest('.a11y-close') && _OFFLINE) { closeA11yPanel(); return; }
  if (e.target.closest && e.target.closest('.a11y-reset') && _OFFLINE) { a11yReset(); return; }
});

document.addEventListener('keydown', function(e) {
  if (e.key === 'Escape') closeA11yPanel();
});

window.toggleA11yPanel = toggleA11yPanel;
window.closeA11yPanel = closeA11yPanel;
window.a11yTextSize = a11yTextSize;
window.a11yToggle = a11yToggle;
window.a11yReset = a11yReset;
`;
}

// Pre-upgrade rules (:not(:defined)) reserve space for components until their module loads.
// Elements rendered at build time (data-dl-ssr) are already final, so the rules skip them.
function buildStyles(resolvedTheme = null) {
  return _buildStylesRaw(resolvedTheme).replace(/:not\(:defined\)/g, ':not(:defined):not([data-dl-ssr])');
}

function _buildStylesRaw(resolvedTheme = null) {
  const resolved = resolvedTheme ?? resolveSiteThemeSync(null);
  const themeCss = buildThemeCss(resolved, { all: Boolean(resolved.picker) });
  const themeFaces = themeFontFaces(resolved);
  return `<style>
*, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }

@font-face { font-family: 'Inter-fallback'; src: local('Arial'); size-adjust: 107%; ascent-override: 90%; descent-override: 22%; line-gap-override: 0%; }
@font-face { font-family: 'JetBrains-fallback'; src: local('Courier New'); size-adjust: 118%; ascent-override: 77%; descent-override: 20%; line-gap-override: 0%; }
${themeFaces}

:root {
  --bg: #0a0a0a; --surface: #111; --surface2: #1a1a1a; --surface3: #222;
  --border: #2a2a2a; --border2: #3a3a3a;
  --text: #f0f0f0; --text2: #a0a0a0; --text3: #8f8f8f;
  --accent: #01696f; --accent-light: #4f98a3;
  --accent-dim: rgba(1,105,111,.15); --accent-dim2: rgba(1,105,111,.25);
  --sidebar-bg: #0f0f0f; --code-bg: #161616; --code-text: #e2e8f0;
  --font-sans: 'Inter', 'Inter-fallback', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
  --font-mono: 'JetBrains Mono', 'JetBrains-fallback', 'Fira Code', 'Cascadia Code', monospace;
  --radius: 8px; --radius-lg: 12px;
  --nav-h: 60px; --announcement-h: 0px; --sidebar-w: 264px;
}
html.announcement-dismissed { --announcement-h: 0px; }
html.announcement-dismissed #announcement-banner { display: none; }
html.light {
  --bg: #ffffff; --surface: #f8f8f8; --surface2: #f0f0f0; --surface3: #e8e8e8;
  --border: #e2e2e2; --border2: #d0d0d0;
  --text: #0f0f0f; --text2: #555; --text3: #656565;
  --accent-light: #015e63;
  --accent-dim: rgba(1,105,111,.08); --accent-dim2: rgba(1,105,111,.15);
  --sidebar-bg: #f5f5f5; --code-bg: #f6f8fa; --code-text: #24292f;
}
${buildBaseTokens()}
${NAV_TOKENS_CSS}
${themeCss}
html {
  /* Reserve the scrollbar gutter at all times so SPA page swaps don't flash:
     during the brief moment loadPage() clears innerHTML, the page would
     otherwise become non-scrollable, the browser drops the scrollbar, the
     viewport widens, and everything reflows — then snaps back when the new
     content lands. scrollbar-gutter holds the slot. */
  scrollbar-gutter: stable;
  /* Firefox: hide the thumb by default; .scrolling reveals it. */
  scrollbar-color: transparent transparent;
  scrollbar-width: thin;
}
html.scrolling {
  scrollbar-color: var(--border) transparent;
}
/* Webkit/Blink: render a real (layout-occupying) scrollbar with a transparent
   thumb so the macOS overlay scrollbar never kicks in to fade in/out during
   navigation. The thumb only appears when the user scrolls or moves the mouse
   to the right edge — see the JS shim further down. */
html::-webkit-scrollbar { width: 10px; }
html::-webkit-scrollbar-track { background: transparent; }
html::-webkit-scrollbar-thumb {
  background: transparent;
  border-radius: 5px;
  border: 2px solid transparent;
  background-clip: padding-box;
  transition: background-color .25s;
}
html.scrolling::-webkit-scrollbar-thumb { background-color: var(--border); }
html.scrolling::-webkit-scrollbar-thumb:hover { background-color: var(--text3); }
@media (prefers-reduced-motion: reduce) {
  html::-webkit-scrollbar-thumb { transition: none; }
}
html, body {
  font-family: var(--font-sans);
  background: var(--bg); color: var(--text);
  min-height: 100vh; line-height: 1.6;
  font-size: 16px;
  -webkit-font-smoothing: antialiased; -moz-osx-font-smoothing: grayscale;
  text-rendering: optimizeLegibility;
  font-feature-settings: 'cv02', 'cv03', 'cv04', 'cv11';
  hanging-punctuation: first last;
  transition: background .2s, color .2s;
}
body { background-image: var(--page-bg-image); background-repeat: no-repeat; background-size: 100% 560px; }
html[data-strict] .theme-btn { display: none; }

/* ANNOUNCEMENT */
.announcement-banner {
  position: fixed; top: 0; left: 0; right: 0; z-index: 350;
  display: flex; align-items: center; justify-content: center; gap: 12px;
  padding: 10px 44px 10px 20px;
  font-family: var(--font-sans); font-size: 13px; line-height: 1.55; text-align: center;
  border-bottom: 1px solid;
}
.announcement-inner { flex: 1; min-width: 0; }
.announcement-inner p { margin: 0; }
.announcement-inner a { color: inherit; text-decoration: underline; text-underline-offset: 2px; }
.announcement-dismiss {
  position: absolute; right: 12px; top: 50%; transform: translateY(-50%);
  background: none; border: none; cursor: pointer; color: inherit; opacity: .55;
  font-size: 16px; line-height: 1; padding: 4px 6px; flex-shrink: 0; transition: opacity .15s;
}
.announcement-dismiss:hover { opacity: 1; }
.announcement-dismiss:focus-visible { outline: 2px solid currentColor; outline-offset: 2px; border-radius: 2px; }
.announcement-neutral { background: var(--surface, #111); border-color: var(--border); color: var(--text2); }
.announcement-info { background: #0c1a2e; border-color: rgba(59,130,246,.45); color: #93c5fd; }
html.light .announcement-info { background: #eff6ff; color: #1d4ed8; border-color: rgba(37,99,235,.35); }
.announcement-warning { background: #1c1408; border-color: rgba(245,158,11,.45); color: #fcd34d; }
html.light .announcement-warning { background: #fffbeb; color: #b45309; border-color: rgba(180,83,9,.3); }
.announcement-success { background: #071a14; border-color: rgba(16,185,129,.45); color: #34d399; }
html.light .announcement-success { background: #ecfdf5; color: #047857; border-color: rgba(4,120,87,.3); }
.announcement-error { background: #1a0c0c; border-color: rgba(239,68,68,.45); color: #f87171; }
html.light .announcement-error { background: #fef2f2; color: #dc2626; border-color: rgba(220,38,38,.3); }

/* NAV */
.nav {
  position: fixed; top: var(--announcement-h); left: 0; right: 0; z-index: 300;
  height: var(--nav-h);
  background: var(--nav-bg);
  backdrop-filter: blur(var(--nav-blur)); -webkit-backdrop-filter: blur(var(--nav-blur));
  border-bottom: 1px solid var(--nav-border);
  box-shadow: var(--nav-shadow);
  display: flex; align-items: center; justify-content: space-between;
  padding: 0 20px 0 12px;
  transition: background .2s;
}
.nav-left { display: flex; align-items: center; gap: 4px; min-width: 0; }
.nav-logo {
  display: flex; align-items: center; gap: 9px;
  font-weight: var(--logo-weight); font-size: 16px; letter-spacing: var(--logo-tracking);
  color: var(--text); text-decoration: none; min-width: 0;
}
.nav-logo-icon {
  width: 30px; height: 30px; flex-shrink: 0;
  border-radius: 7px;
}
.nav-logo-text { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.nav-links { display: flex; align-items: center; gap: 6px; flex-shrink: 0; }
.nav-ext-link { font-size: 13px; font-weight: 500; color: var(--dl-text-muted, var(--text2)); text-decoration: none; padding: 6px 10px; border-radius: 6px; }
.nav-ext-link:hover { color: var(--dl-text, var(--text)); background: var(--surface2); }
.locale-switcher { font-size: 12px; font-weight: 600; background: transparent; border: 1px solid var(--dl-border, rgba(255,255,255,.12)); color: inherit; border-radius: 6px; padding: 5px 8px; }
.site-footer { background: var(--surface); border-top: 1px solid var(--border); }
.site-footer-inner { max-width: 1560px; margin: 0 auto; padding: 40px 24px 28px; display: flex; flex-direction: column; gap: 32px; }
.site-footer-columns { display: flex; flex-wrap: wrap; gap: 32px 64px; justify-content: center; }
.site-footer-col { display: flex; flex-direction: column; gap: 8px; min-width: 120px; }
.site-footer-col-title { font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: .08em; color: var(--text); margin-bottom: 4px; }
.site-footer-col a { color: var(--text2); text-decoration: none; font-size: 13px; line-height: 1.6; }
.site-footer-col a:hover { color: var(--text); }
.site-footer-bottom { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 12px; padding-top: 20px; border-top: 1px solid var(--border); }
.site-footer-links { display: flex; flex-wrap: wrap; gap: 8px 20px; }
.site-footer-links a { color: var(--text2); text-decoration: none; font-size: 13px; }
.site-footer-links a:hover { color: var(--text); }
.site-footer-copy { font-size: 12px; color: var(--text3); }
.nav-menu-btn {
  display: none;
  width: 36px; height: 36px; padding: 0;
  background: transparent; border: none;
  border-radius: var(--radius);
  cursor: pointer; align-items: center; justify-content: center;
  color: var(--text2); transition: background .15s; flex-shrink: 0;
}
.nav-menu-btn:hover { background: var(--surface2); }
.theme-btn {
  width: 34px; height: 34px;
  background: var(--surface2); border: 1px solid var(--border);
  border-radius: var(--radius);
  cursor: pointer; display: flex; align-items: center; justify-content: center;
  color: var(--text2); transition: all .15s;
}
.theme-btn:hover { background: var(--surface3); }
.version-select {
  height: 34px; padding: 0 28px 0 10px;
  background: var(--surface2); border: 1px solid var(--border);
  border-radius: var(--radius); color: var(--text2);
  font-family: var(--font-sans); font-size: 13px; font-weight: 500;
  cursor: pointer; appearance: none; -webkit-appearance: none;
  background-image: url("data:image/svg+xml,%3Csvg width='10' height='6' viewBox='0 0 10 6' fill='none' xmlns='http://www.w3.org/2000/svg'%3E%3Cpath d='M1 1l4 4 4-4' stroke='%23666' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E");
  background-repeat: no-repeat; background-position: right 10px center;
  transition: all .15s;
}
.version-select:hover { background-color: var(--surface3); border-color: var(--border2); }
.version-select:focus { outline: none; border-color: var(--accent); }

/* OVERLAY */
.sidebar-overlay {
  display: none;
  position: fixed; inset: var(--chrome-h) 0 0 0;
  background: rgba(0,0,0,.6);
  z-index: 199;
  backdrop-filter: blur(2px); -webkit-backdrop-filter: blur(2px);
  cursor: pointer;
}
.sidebar-overlay.open { display: block; }

/* LAYOUT */
.docs-page { padding-top: var(--chrome-h); min-height: 100vh; }
.docs-layout {
  display: flex; max-width: var(--page-w); margin: 0 auto;
  min-height: calc(100vh - var(--chrome-h));
}

/* SIDEBAR */
.docs-sidebar {
  width: var(--sidebar-w); flex-shrink: 0;
  background: var(--sidebar-bg);
  border-right: var(--sidebar-border-w) solid var(--sidebar-border);
  padding: 0;
  position: sticky; top: var(--chrome-h);
  height: calc(100vh - var(--chrome-h));
  display: flex; flex-direction: column;
  align-self: flex-start; z-index: 200;
}
.sidebar-scroll {
  scrollbar-width: thin; scrollbar-color: var(--border) transparent;
}
.sidebar-scroll::-webkit-scrollbar { width: 4px; }
.sidebar-scroll::-webkit-scrollbar-track { background: transparent; }
.sidebar-scroll::-webkit-scrollbar-thumb { background: var(--border); border-radius: 2px; }
/* SIDEBAR FILTER */
.sidebar-filter-wrap {
  position: sticky; top: 0; z-index: 10;
  height: 44px; box-sizing: border-box;
  padding: 0 14px;
  background: var(--sidebar-bg);
  display: flex; align-items: center; gap: 8px;
  border-bottom: 1px solid var(--border);
}
.sidebar-filter-icon { flex-shrink: 0; color: var(--text3); }
.sidebar-filter {
  flex: 1; min-width: 0; border: none; outline: none;
  background: transparent; font-family: var(--font-sans);
  font-size: 13px; color: var(--text); padding: 0;
}
.sidebar-filter::placeholder { color: var(--text3); }
.sidebar-filter-clear {
  display: none; width: 20px; height: 20px; padding: 0;
  background: var(--surface2); border: 1px solid var(--border);
  border-radius: 4px; cursor: pointer;
  align-items: center; justify-content: center;
  color: var(--text3); transition: all .12s; flex-shrink: 0;
}
.sidebar-filter-clear.visible { display: flex; }
.sidebar-filter-clear:hover { background: var(--surface3); color: var(--text2); }
.sidebar-scroll { overflow-y: auto; flex: 1; padding: 4px 0 80px; }
.sidebar-item mark.filter-hl {
  background: rgba(234,179,8,.25); color: inherit;
  border-radius: 2px; padding: 0 1px;
}
html.light .sidebar-item mark.filter-hl { background: rgba(202,138,4,.2); }
.sidebar-item.active mark.filter-hl { background: rgba(234,179,8,.35); }
html.light .sidebar-item.active mark.filter-hl { background: rgba(202,138,4,.3); }
.sidebar-item.filter-focus { background: var(--surface2, #1a1a1a); color: var(--text, #f0f0f0); }
html.light .sidebar-item.filter-focus { background: var(--surface3, #e8e8e8); }
.sidebar-no-results {
  padding: 16px 18px; font-size: 13px; color: var(--text3); text-align: center;
}

.sidebar-section { margin-bottom: 2px; }
.sidebar-group-title {
  padding: var(--sb-group-pt) 18px var(--sb-group-pb) var(--sb-group-pl);
  font-size: var(--sb-group-fs); font-weight: var(--sb-group-weight);
  text-transform: var(--sb-group-transform); letter-spacing: var(--sb-group-tracking); color: var(--sb-group-color);
}
.sidebar-section:first-child .sidebar-group-title { padding-top: 10px; }
summary.sidebar-group-title, summary.sidebar-subgroup-title {
  list-style: none; cursor: pointer; display: flex; align-items: center; justify-content: space-between;
}
summary.sidebar-group-title::-webkit-details-marker, summary.sidebar-subgroup-title::-webkit-details-marker { display: none; }
summary.sidebar-group-title::after, summary.sidebar-subgroup-title::after {
  content: ''; width: 6px; height: 6px; margin-left: 8px; flex-shrink: 0;
  border-right: 1.5px solid currentColor; border-bottom: 1.5px solid currentColor;
  transform: rotate(-45deg); transition: transform .15s;
}
details[open] > summary.sidebar-group-title::after, details[open] > summary.sidebar-subgroup-title::after { transform: rotate(45deg); }
summary.sidebar-group-title:hover, summary.sidebar-subgroup-title:hover { color: var(--text); }
.sidebar-subgroup { margin-bottom: 2px; }
.sidebar-subgroup-title { padding: 10px 18px 4px; font-size: 13px; font-weight: 600; color: var(--text2); }
.sidebar-item {
  display: block; padding: var(--sidebar-item-pad-y) 18px var(--sidebar-item-pad-y) var(--sb-item-pl);
  margin: 0 var(--sb-item-mx);
  font-size: var(--sidebar-fs); color: var(--text2);
  cursor: pointer; transition: all .12s;
  text-decoration: none; border-left: var(--sb-bar-w) solid transparent; border-radius: var(--sb-item-radius); line-height: var(--sb-item-lh);
}
.sidebar-item:hover { color: var(--text); background: var(--sb-hover-bg); }
.sidebar-item.active {
  color: var(--sb-active-fg); border-left-color: var(--sb-active-bar);
  background: var(--sb-active-bg); font-weight: var(--sb-active-weight);
}
.sidebar-mode-link { padding: 12px 18px; border-top: 1px solid var(--border); margin-top: 8px; }
.sidebar-mode-item { display: flex !important; align-items: center; gap: 8px; font-weight: 500 !important; color: var(--accent-light) !important; border-left: none !important; }
.sidebar-mode-item:hover { color: var(--accent-light) !important; background: var(--accent-dim) !important; }
.nav-mode-link {
  font-family: var(--font-sans); font-size: 13px; font-weight: 500;
  color: var(--text2); text-decoration: none; padding: 6px 12px;
  border-radius: var(--radius); transition: color .15s, background .15s; cursor: pointer;
}
.nav-mode-link:hover { color: var(--accent-light); background: var(--surface2); }

/* MAIN COLUMN */
.docs-main-col { flex: 1; min-width: 0; display: flex; flex-direction: column; }
.docs-nav-top {
  position: sticky; top: var(--chrome-h); height: 44px;
  background: var(--bg); border-bottom: 1px solid var(--border);
  display: flex; align-items: center; padding: 0 52px; z-index: 40;
  box-shadow: 100vw 0 0 0 var(--bg), 100vw 1px 0 0 var(--border);
}
.docs-breadcrumb { font-size: 13px; color: var(--text3); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.docs-breadcrumb span { color: var(--text2); }
.docs-main { flex: 1; display: flex; justify-content: var(--content-align); }

/* CONTENT */
.docs-content { flex: 0 1 var(--content-w); min-width: 0; max-width: var(--content-w); padding: 48px var(--content-pad-x) 80px; }

/* TOC */
.docs-toc {
  width: var(--toc-w); flex-shrink: 0;
  padding: 48px 0 48px 16px;
  position: sticky; top: calc(var(--chrome-h) + 44px);
  align-self: flex-start;
  max-height: calc(100vh - var(--chrome-h) - 44px);
  overflow-y: hidden; scrollbar-width: none;
  display: flex; flex-direction: column;
}
.docs-toc::-webkit-scrollbar, .toc-scroll::-webkit-scrollbar { display: none; }
.toc-scroll { flex: 1; min-height: 0; overflow-y: auto; scrollbar-width: none; padding-right: 24px; }
.toc-actions { flex-shrink: 0; display: flex; flex-direction: column; gap: 1px; padding: 12px 24px 0 0; margin-top: 12px; border-top: 1px solid var(--border); opacity: 0; pointer-events: none; transform: translateY(6px); transition: opacity .22s ease, transform .22s ease; }
.toc-actions.toc-actions-visible { opacity: 1; pointer-events: auto; transform: translateY(0); }
.toc-actions-solo { border-top: none; margin-top: 4px; padding-top: 0; }
.toc-action-btn { display: flex; align-items: center; gap: 7px; background: none; border: none; padding: 5px 0; font-family: var(--font-sans); font-size: 12px; color: var(--text3); cursor: pointer; text-align: left; width: 100%; transition: color .15s; text-decoration: none; }
.toc-action-btn:hover { color: var(--text2); }
.toc-action-btn svg { flex-shrink: 0; }
.toc-title { font-size: var(--toc-title-fs); font-weight: 700; text-transform: var(--toc-title-transform); letter-spacing: var(--toc-title-tracking); color: var(--text3); margin-bottom: 10px; }
.toc-list {
  list-style: none; margin: 0; padding: 0;
  border-left: var(--toc-line-w) solid var(--toc-line);
}
.toc-list li { margin: 0; padding: 0; }
.toc-item {
  position: relative;
  display: block;
  font-size: var(--toc-fs); line-height: 1.4;
  color: var(--text3);
  text-decoration: none;
  padding: 4px 0 4px 14px;
  margin-left: -1px; /* align the active accent with the static line */
  border-left: var(--toc-bar-w) solid transparent;
  transition: color .12s, border-color .12s, font-weight .12s;
}
.toc-item-sub { padding-left: 26px; }
.toc-item-sub2 { padding-left: 38px; }
.toc-item:hover { color: var(--text2); }
.toc-item.active {
  color: var(--toc-active-fg);
  border-left-color: var(--toc-active-bar);
  font-weight: 600;
}
@media (prefers-reduced-motion: reduce) {
  .toc-item { transition: none; }
}

/* TYPOGRAPHY */
.docs-content { font-size: var(--content-fs); }
.docs-content h1, .docs-content h2, .docs-content h3, .docs-content h4 { font-family: var(--font-heading); font-feature-settings: var(--heading-features); }
.docs-content h1 { font-size: var(--h1-size); font-weight: var(--h1-weight); letter-spacing: var(--h1-tracking); margin-bottom: var(--h1-mb); line-height: var(--h1-lh); color: var(--heading-color); text-wrap: balance; }
.docs-content h2 { font-size: var(--h2-size); font-weight: var(--h2-weight); letter-spacing: var(--h2-tracking); line-height: var(--h2-lh); margin: var(--h2-mt) 0 var(--h2-mb); color: var(--heading-color); }
.docs-content h3 { font-size: var(--h3-size); font-weight: var(--h3-weight); letter-spacing: var(--h3-tracking); line-height: var(--h3-lh); margin: var(--h3-mt) 0 var(--h3-mb); color: var(--heading-color); }
.docs-content h4 { font-size: var(--h4-size); font-weight: var(--h4-weight); letter-spacing: var(--h4-tracking); line-height: var(--h4-lh); margin: var(--h4-mt) 0 var(--h4-mb); color: var(--heading-color); }
.docs-content p { color: var(--prose-color); line-height: var(--body-lh); margin-bottom: var(--p-mb); text-wrap: pretty; }
.docs-content ul, .docs-content ol { color: var(--prose-color); line-height: var(--body-lh); margin: 0 0 var(--p-mb) 24px; }
.docs-content li { margin-bottom: var(--li-mb); }
.docs-content li > ul, .docs-content li > ol { margin-top: 6px; margin-bottom: 6px; }
.docs-content li::marker { color: var(--text3); }
.docs-content strong { color: var(--text); font-weight: 600; }
.docs-content code { font-family: var(--font-mono); font-size: var(--inline-code-fs); background: var(--inline-code-bg); border: 1px solid var(--inline-code-border); padding: 3px 7px; border-radius: var(--r-xs, 4px); color: var(--inline-code-color); word-break: break-word; font-feature-settings: 'ss01'; }
.docs-content kbd { font-family: var(--font-mono); font-size: .8125em; line-height: 1; padding: 3px 6px; color: var(--text); background: var(--surface2); border: 1px solid var(--border2); border-bottom-width: 2px; border-radius: 5px; white-space: nowrap; }
.docs-content details { margin: 0 0 16px; border: 1px solid var(--border); border-radius: var(--radius-lg); background: var(--surface); overflow: hidden; }
.docs-content details > summary { cursor: pointer; padding: 12px 16px; font-weight: 500; color: var(--text); background: var(--surface2); list-style: none; display: flex; align-items: center; gap: 8px; user-select: none; }
.docs-content details > summary::-webkit-details-marker { display: none; }
.docs-content details > summary::before { content: ''; width: 6px; height: 6px; border-right: 2px solid var(--text3); border-bottom: 2px solid var(--text3); transform: rotate(-45deg); transition: transform .15s; flex-shrink: 0; }
.docs-content details[open] > summary::before { transform: rotate(45deg); }
.docs-content details > summary:hover { background: var(--surface3); }
.docs-content details > summary:focus-visible { outline: var(--focus-w) solid var(--focus-color); outline-offset: -2px; }
.docs-content details > :not(summary) { margin-left: 16px; margin-right: 16px; }
.docs-content details > summary + * { margin-top: 14px; }
.docs-content details > :last-child { margin-bottom: 14px; }
@media (prefers-reduced-motion: reduce) { .docs-content details > summary::before { transition: none; } }
.docs-content h2, .docs-content h3, .docs-content h4 { position: relative; }
.docs-content .heading-anchor { display: inline-flex; align-items: center; vertical-align: middle; margin-left: 8px; padding: 2px; color: var(--text3); opacity: 0; border-radius: 4px; transition: opacity .15s, color .15s; }
.docs-content .heading-anchor:hover { color: var(--accent-light); text-decoration: none; }
.docs-content :is(h2, h3, h4):hover .heading-anchor, .docs-content .heading-anchor:focus-visible, .docs-content .heading-anchor.copied { opacity: 1; }
.docs-content .heading-anchor.copied { color: #34d399; }
.docs-content .heading-anchor:focus-visible { outline: var(--focus-w) solid var(--focus-color); }
@media (hover: none) { .docs-content .heading-anchor { opacity: .5; } }
@media (prefers-reduced-motion: reduce) { .docs-content .heading-anchor { transition: none; } }
.docs-content .katex-display { overflow-x: auto; overflow-y: hidden; padding: 4px 0; margin: 20px 0; }
.docs-content .katex { color: var(--text); }
.docs-content .katex-error { font-family: var(--font-mono); color: #f87171; }
.docs-content .docslit-math-block { margin: 20px 0; }
.docs-content .docslit-math-block .katex-display { margin: 0; }
.docs-content pre { background: var(--code-bg); border: 1px solid var(--code-border, var(--border)); border-radius: var(--code-radius); padding: 20px 24px; overflow-x: auto; margin: 24px 0; -webkit-overflow-scrolling: touch; tab-size: 2; }
.docs-content pre code { background: none; border: none; padding: 0; color: var(--code-text); font-size: var(--code-fs); line-height: 1.7; word-break: normal; font-variant-ligatures: none; }
.docs-content a { color: var(--link-color); text-decoration: none; transition: color .15s; }
.docs-content a:hover { text-decoration: underline; text-underline-offset: 3px; text-decoration-thickness: 1px; }
.docs-content .table-wrap { overflow-x: auto; -webkit-overflow-scrolling: touch; border: 1px solid var(--table-border); border-radius: var(--table-radius); margin: 20px 0; }
.docs-content table { width: 100%; border-collapse: collapse; font-size: var(--table-fs); min-width: 480px; }
.docs-content .table-wrap table { margin: 0; min-width: unset; }
wc-asciidoc-table .adoc-table-wrap { display: block; }
wc-asciidoc-table table.adoc-table { width: 100%; border-collapse: collapse; font-size: 14px; min-width: unset; margin: 0; }
wc-asciidoc-table table.adoc-table caption { caption-side: top; text-align: left; padding: 12px 16px 4px; font-size: 13px; font-weight: 600; color: var(--text); }
wc-asciidoc-table table.adoc-table th,
wc-asciidoc-table table.adoc-table td {
  padding: 10px 16px;
  border-bottom: 1px solid var(--border);
  border-right: 1px solid var(--border);
  vertical-align: top;
  line-height: 1.6;
}
wc-asciidoc-table table.adoc-table th:last-child,
wc-asciidoc-table table.adoc-table td:last-child { border-right: none; }
wc-asciidoc-table table.adoc-table th { background: var(--surface2, var(--surface)); font-size: 12px; font-weight: 700; text-transform: uppercase; letter-spacing: .08em; color: var(--text3); white-space: nowrap; }
wc-asciidoc-table table.adoc-table td { color: var(--text2); }
wc-asciidoc-table table.adoc-table > :last-child > tr:last-child > td,
wc-asciidoc-table table.adoc-table > :last-child > tr:last-child > th { border-bottom: none; }
wc-asciidoc-table table.adoc-table.stripes-hover tbody tr:hover td { background: rgba(128,128,128,.04); }
wc-asciidoc-table table.adoc-table.stripes-even tbody tr:nth-child(even) td { background: rgba(128,128,128,.04); }
wc-asciidoc-table table.adoc-table.stripes-odd tbody tr:nth-child(odd) td { background: rgba(128,128,128,.04); }
wc-asciidoc-table table.adoc-table.stripes-all tbody td { background: rgba(128,128,128,.03); }
wc-asciidoc-table table.adoc-table.grid-none th,
wc-asciidoc-table table.adoc-table.grid-none td { border: none; }
wc-asciidoc-table table.adoc-table.grid-cols th,
wc-asciidoc-table table.adoc-table.grid-cols td { border-bottom: none; border-right: 1px solid var(--border); }
wc-asciidoc-table table.adoc-table.grid-cols th:last-child,
wc-asciidoc-table table.adoc-table.grid-cols td:last-child { border-right: none; }
wc-asciidoc-table table.adoc-table.grid-rows th,
wc-asciidoc-table table.adoc-table.grid-rows td { border-right: none; }
wc-asciidoc-table table.adoc-table pre.adoc-literal { margin: 0; white-space: pre-wrap; font-family: 'JetBrains Mono', ui-monospace, monospace; font-size: 12px; }
wc-asciidoc-table table.adoc-table p { margin: 0 0 .55em; }
wc-asciidoc-table table.adoc-table p:last-child { margin: 0; }
wc-asciidoc-table table.adoc-table ul,
wc-asciidoc-table table.adoc-table ol { margin: 0 0 .55em; padding-left: 1.25em; }
.docs-content th {
  text-align: left;
  padding: var(--table-pad-y) 16px;
  background: var(--table-head-bg);
  border-bottom: 1px solid var(--table-line);
  border-right: var(--table-col-line-w) solid var(--table-line);
  font-weight: 600;
  color: var(--table-head-color);
  white-space: nowrap;
}
.docs-content td {
  padding: var(--table-pad-y) 16px;
  border-bottom: 1px solid var(--table-line);
  border-right: var(--table-col-line-w) solid var(--table-line);
  color: var(--text2);
  vertical-align: top;
  line-height: 1.6;
  font-variant-numeric: tabular-nums;
}
.docs-content th:last-child,
.docs-content td:last-child { border-right: none; }
.docs-content table > :last-child > tr:last-child > td,
.docs-content table > :last-child > tr:last-child > th { border-bottom: none; }
.docs-content tr:hover td { background: rgba(255,255,255,.015); }
html.light .docs-content tr:hover td { background: rgba(0,0,0,.015); }
.docs-content blockquote { border-left: 3px solid var(--accent); padding: 14px 24px; background: var(--surface); border-radius: 0 var(--r-md, 8px) var(--r-md, 8px) 0; margin: 24px 0; color: var(--text2); }
.docs-content blockquote p:last-child { margin-bottom: 0; }
.docs-content hr { border: none; border-top: 1px solid var(--border); margin: 40px 0; }
.docs-content img { max-width: 100%; height: auto; border-radius: var(--radius); display: block; }

/* LIGHT-DOM WC-* LAYOUT — applied before Lit upgrades elements, independent of shadow DOM.
   Prevents inline-display flash and guarantees consistent block spacing. */
wc-callout, wc-alert, wc-banner, wc-update, wc-update-filter,
wc-card, wc-prompt,
wc-fields, wc-response-fields, wc-color, wc-table, wc-asciidoc-table, wc-schema, wc-mermaid,
wc-endpoint, wc-runnable-endpoint,
wc-steps, wc-tabs, wc-view,
wc-files, wc-tree, wc-download,
wc-code-block, wc-code-group,
wc-columns, wc-frame, wc-panel, wc-expandable, wc-accordion, wc-aside,
wc-anchor, wc-indent, wc-visibility, wc-versions, wc-page-meta {
  display: block;
  margin-bottom: 20px;
}
wc-columns:is(:not(:defined),[data-dl-defer]) { display: grid; grid-template-columns: repeat(2, 1fr); gap: 24px; }
wc-columns:is(:not(:defined),[data-dl-defer])[cols="3"] { grid-template-columns: repeat(3, 1fr); }
wc-columns:is(:not(:defined),[data-dl-defer])[cols="4"] { grid-template-columns: repeat(4, 1fr); }
@media(max-width:768px) { wc-columns:is(:not(:defined),[data-dl-defer]) { grid-template-columns: 1fr !important; } }
/* Pre-upgrade tiles mirror wc-tiles' grid and reserve each tile's height, so the
   content below does not jump when the components render. */
wc-tiles:is(:not(:defined),[data-dl-defer]) { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 14px; margin-bottom: 20px; }
wc-tiles:is(:not(:defined),[data-dl-defer])[cols="2"] { grid-template-columns: repeat(2, 1fr); }
wc-tiles:is(:not(:defined),[data-dl-defer])[cols="3"] { grid-template-columns: repeat(3, 1fr); }
wc-tiles:is(:not(:defined),[data-dl-defer])[cols="4"] { grid-template-columns: repeat(4, 1fr); }
wc-tile:is(:not(:defined),[data-dl-defer]) { display: block; min-width: 0; min-height: 74px; }
wc-tile:is(:not(:defined),[data-dl-defer])[description] { min-height: 98px; }
@media(max-width:640px) {
  wc-tiles:is(:not(:defined),[data-dl-defer]) { grid-template-columns: 1fr !important; }
  wc-tile:is(:not(:defined),[data-dl-defer]) { min-height: 58px; }
  wc-tile:is(:not(:defined),[data-dl-defer])[description] { min-height: 86px; }
}
wc-tabs:is(:not(:defined),[data-dl-defer]) { min-height: 120px; }
${codePreUpgradeCss}
${componentPageCss}
wc-accordion:is(:not(:defined),[data-dl-defer]), wc-expandable:is(:not(:defined),[data-dl-defer]) { min-height: 52px; }

/* PAGE META */
.page-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; padding: 0 0 24px; font-size: 13px; color: var(--text3); border-bottom: 1px solid var(--border); margin-bottom: 28px; }
.meta-sep { color: var(--border); font-size: 14px; user-select: none; }
.meta-btn { display: inline-flex; align-items: center; gap: 5px; background: none; border: none; padding: 0; font-family: var(--font-sans); font-size: 13px; color: var(--text3); cursor: pointer; text-decoration: none; transition: color .15s; }
.meta-btn:hover { color: var(--accent-light); }
.meta-btn svg { flex-shrink: 0; }

/* PDF DOWNLOAD MENU */
.pdf-menu { position: relative; display: inline-flex; }
.pdf-menu-btn { gap: 4px; }
.pdf-menu-chevron { font-size: 10px; opacity: 0.7; margin-left: 2px; }
.pdf-menu-dropdown {
  position: absolute; top: calc(100% + 6px); right: 0; z-index: 200;
  min-width: 220px; padding: 6px;
  background: var(--surface); border: 1px solid var(--border);
  border-radius: var(--radius); box-shadow: 0 8px 24px rgba(0,0,0,.35);
}
.pdf-menu-dropdown[hidden] { display: none !important; }
.pdf-menu-item {
  display: block; width: 100%; text-align: left;
  padding: 8px 12px; border: none; border-radius: 6px;
  font-family: var(--font-sans); font-size: 13px; font-weight: 500;
  color: var(--text2); background: none; cursor: pointer;
  text-decoration: none; box-sizing: border-box;
}
.pdf-menu-item:hover { background: var(--surface2); color: var(--text); }
.pdf-menu-item:focus-visible { outline: var(--focus-w) solid var(--focus-color); outline-offset: -2px; }
@media print { .pdf-menu { display: none !important; } }

/* COPY PAGE SPLIT BUTTON */
.copy-page-menu { position: relative; display: inline-flex; align-items: center; }
.copy-page-main { border-right: none; }
.copy-page-toggle { padding: 2px 6px !important; margin-left: -2px; gap: 0 !important; }
.copy-page-chevron { display: inline-flex; align-items: center; }
.copy-page-dropdown {
  position: absolute; top: calc(100% + 6px); right: 0; z-index: 200;
  min-width: 300px; padding: 6px;
  background: var(--surface); border: 1px solid var(--border);
  border-radius: var(--radius); box-shadow: 0 8px 24px rgba(0,0,0,.35);
}
.copy-page-dropdown[hidden] { display: none !important; }
.copy-page-item {
  display: flex; align-items: flex-start; gap: 10px; width: 100%; text-align: left;
  padding: 10px 12px; border: none; border-radius: 6px;
  font-family: var(--font-sans); font-size: 13px;
  color: var(--text2); background: none; cursor: pointer;
  text-decoration: none; box-sizing: border-box;
}
.copy-page-item:hover { background: var(--surface2); color: var(--text); }
.copy-page-item:focus-visible { outline: var(--focus-w) solid var(--focus-color); outline-offset: -2px; }
.copy-page-item-icon { flex-shrink: 0; width: 20px; height: 20px; display: flex; align-items: center; justify-content: center; margin-top: 1px; opacity: 0.7; }
.copy-page-item-text { display: flex; flex-direction: column; gap: 1px; min-width: 0; }
.copy-page-item-title { font-weight: 600; font-size: 13px; color: var(--text); white-space: nowrap; }
.copy-page-item-desc { font-size: 12px; color: var(--text3); }
.copy-page-arrow { font-size: 11px; opacity: 0.6; }
.toc-copy-menu { display: flex; align-items: center; white-space: nowrap; }
.toc-copy-menu .toc-action-btn { width: auto; }
.toc-chevron { padding: 5px 2px !important; margin-left: 0 !important; flex-shrink: 0; }
.toc-copy-menu .copy-page-dropdown { top: calc(100% + 6px); bottom: auto; right: auto; left: 0; }
@media print { .copy-page-menu { display: none !important; } }

/* PAGE FEEDBACK */
.docs-feedback { margin: 48px 0 0; padding: 18px 0 0; border-top: 1px solid var(--border); }
.docs-feedback [hidden] { display: none !important; }
.docs-feedback .fb-row { display: flex; align-items: center; flex-wrap: wrap; gap: 10px; }
.docs-feedback .fb-question { font-size: 14px; font-weight: 500; color: var(--text2); margin-right: 4px; }
.docs-feedback .fb-btn { display: inline-flex; align-items: center; gap: 6px; padding: 6px 12px; font: inherit; font-size: 13px; font-weight: 500; color: var(--text2); background: transparent; border: 1px solid var(--border); border-radius: var(--radius); cursor: pointer; transition: color .15s, border-color .15s, background .15s; }
.docs-feedback .fb-btn:hover { color: var(--text); border-color: var(--border2); background: var(--surface); }
.docs-feedback .fb-btn:focus-visible, .docs-feedback .fb-send:focus-visible, .docs-feedback .fb-skip:focus-visible, .docs-feedback .fb-comment:focus-visible { outline: var(--focus-w) solid var(--focus-color); outline-offset: 2px; }
.docs-feedback .fb-btn svg { flex-shrink: 0; }
.docs-feedback .fb-form { display: flex; flex-direction: column; gap: 8px; max-width: 520px; }
.docs-feedback .fb-label { font-size: 14px; font-weight: 500; color: var(--text2); }
.docs-feedback .fb-optional { color: var(--text3); font-weight: 400; }
.docs-feedback .fb-comment { width: 100%; resize: vertical; min-height: 72px; padding: 10px 12px; font: inherit; font-size: 14px; line-height: 1.5; color: var(--text); background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius); }
.docs-feedback .fb-comment:focus { border-color: var(--accent); }
.docs-feedback .fb-actions { display: flex; gap: 8px; }
.docs-feedback .fb-send, .docs-feedback .fb-skip { padding: 6px 14px; font: inherit; font-size: 13px; font-weight: 500; border-radius: var(--radius); cursor: pointer; transition: background .15s, color .15s, border-color .15s; }
.docs-feedback .fb-send { color: #fff; background: var(--accent); border: 1px solid var(--accent); }
.docs-feedback .fb-send:hover { filter: brightness(1.1); }
.docs-feedback .fb-skip { color: var(--text2); background: transparent; border: 1px solid var(--border); }
.docs-feedback .fb-skip:hover { color: var(--text); border-color: var(--border2); }
.docs-feedback .fb-thanks { font-size: 14px; font-weight: 500; color: var(--text2); }
.docs-feedback + .page-edit { margin-top: 20px; }
.docs-feedback + .page-nav { margin-top: 32px; }
@media (prefers-reduced-motion: reduce) { .docs-feedback .fb-btn, .docs-feedback .fb-send, .docs-feedback .fb-skip { transition: none; } }

/* EDIT THIS PAGE */
.page-edit { margin: 48px 0 0; }
.page-edit a { display: inline-flex; align-items: center; gap: 6px; font-size: 13px; font-weight: 500; color: var(--text3); text-decoration: none; transition: color .15s; }
.page-edit a:hover { color: var(--accent); }
.page-edit a svg { flex-shrink: 0; }
.page-edit a + a { margin-left: 18px; }

/* PREV / NEXT */
.page-nav { display: flex; justify-content: space-between; gap: 12px; margin: 56px 0 0; padding-top: 24px; border-top: 1px solid var(--border); }
.page-edit + .page-nav { margin-top: 24px; }
.page-nav-btn { display: flex; flex-direction: column; gap: 4px; padding: 14px 18px; border: 1px solid var(--border); border-radius: var(--card-radius); box-shadow: var(--card-shadow); text-decoration: none; transition: all .15s; min-width: 0; flex: 1; max-width: 48%; background: transparent; }
.page-nav-btn:hover { border-color: var(--border2); background: var(--surface); }
.page-nav-btn.next { text-align: right; }
.page-nav-label { font-size: 11px; color: var(--text3); font-weight: 600; text-transform: uppercase; letter-spacing: .06em; }
.page-nav-title { font-size: 14px; color: var(--text); font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }

/* STATES */
.loading-state { color: var(--text3); font-size: 15px; padding: 48px 0; }
.draft-banner { display: flex; align-items: flex-start; gap: 10px; padding: 14px 18px; margin-bottom: 28px; border-radius: 10px; border: 1px solid rgba(245,158,11,.35); background: rgba(245,158,11,.08); font-size: 14px; color: #fbbf24; line-height: 1.55; }
.draft-banner strong { font-weight: 700; }
.draft-banner code { font-family: var(--font-mono); font-size: .82em; background: rgba(245,158,11,.15); border: 1px solid rgba(245,158,11,.25); padding: 1px 5px; border-radius: 4px; color: #fcd34d; }

/* SEARCH TRIGGER */
.search-trigger {
  display: flex; align-items: center; gap: 8px;
  height: 34px; padding: 0 10px;
  background: var(--surface2); border: 1px solid var(--border);
  border-radius: var(--radius); color: var(--text3);
  font-family: var(--font-sans); font-size: 13px;
  cursor: pointer; transition: all .15s; white-space: nowrap;
}
.search-trigger:hover { background: var(--surface3); border-color: var(--border2); color: var(--text2); }
.search-trigger svg { flex-shrink: 0; }
.search-trigger-kbd { display: flex; gap: 3px; margin-left: 4px; }
.search-trigger-kbd kbd {
  font-family: var(--font-sans); font-size: 11px; font-weight: 500;
  background: var(--surface3); border: 1px solid var(--border);
  border-radius: 4px; padding: 1px 5px; color: var(--text2); line-height: 1.4;
}

/* SEARCH OVERLAY */
.search-overlay {
  display: none; position: fixed; inset: 0; z-index: 500;
  background: rgba(0,0,0,.55);
  backdrop-filter: blur(4px); -webkit-backdrop-filter: blur(4px);
  justify-content: center; align-items: flex-start; padding-top: 100px;
}
.search-overlay.open { display: flex; }
.search-modal {
  width: 100%; max-width: 600px;
  background: var(--surface); border: 1px solid var(--border);
  border-radius: var(--radius-lg); box-shadow: var(--shadow-modal);
  overflow: hidden; display: flex; flex-direction: column;
  animation: searchIn .15s ease-out;
}
@keyframes searchIn { from { opacity: 0; transform: scale(.97) translateY(-8px); } }
.search-input-wrap {
  display: flex; align-items: center; gap: 10px;
  padding: 14px 18px; border-bottom: 1px solid var(--border);
}
.search-icon { flex-shrink: 0; color: var(--text3); }
.search-input {
  flex: 1; border: none; outline: none; background: transparent;
  font-family: var(--font-sans); font-size: 15px; color: var(--text);
}
.search-input::placeholder { color: var(--text3); }
.search-kbd kbd {
  font-family: var(--font-sans); font-size: 11px; font-weight: 500;
  background: var(--surface3); border: 1px solid var(--border);
  border-radius: 4px; padding: 2px 6px; color: var(--text2);
}
.search-results {
  max-height: 440px; overflow-y: auto;
  scrollbar-width: thin; scrollbar-color: var(--border) transparent;
}
.search-results::-webkit-scrollbar { width: 4px; }
.search-results::-webkit-scrollbar-thumb { background: var(--border); border-radius: 2px; }
.search-group-title {
  padding: 10px 18px 4px; font-size: 11px; font-weight: 700;
  text-transform: uppercase; letter-spacing: .08em; color: var(--text3);
}
.search-item {
  display: flex; align-items: center; gap: 12px;
  padding: 10px 18px; cursor: pointer; transition: background .1s;
}
.search-item:hover, .search-item.active { background: var(--accent-dim); }
.search-item-icon {
  width: 28px; height: 28px; flex-shrink: 0;
  background: var(--surface2); border: 1px solid var(--border);
  border-radius: 6px; display: flex; align-items: center; justify-content: center;
  color: var(--text3);
}
.search-item.active .search-item-icon { background: var(--accent-dim2); border-color: var(--accent); color: var(--accent-light); }
.search-item-text { flex: 1; min-width: 0; }
.search-item-title { font-size: 14px; font-weight: 500; color: var(--text); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.search-item-desc { font-size: 12px; color: var(--text3); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; margin-top: 1px; }
.search-item-badge {
  font-size: 11px; color: var(--text3); background: var(--surface2);
  border: 1px solid var(--border); border-radius: 4px; padding: 2px 7px;
  white-space: nowrap; flex-shrink: 0;
}
.search-empty { padding: 32px 18px; text-align: center; color: var(--text3); font-size: 14px; }
.search-loading { padding: 8px 0 12px; }
.search-loading-label {
  display: flex; align-items: center; justify-content: center; gap: 10px;
  padding: 8px 18px 14px; font-size: 13px; color: var(--text3);
}
.search-spinner {
  width: 14px; height: 14px; border-radius: 50%;
  border: 2px solid var(--border2, var(--border));
  border-top-color: var(--accent-light, var(--accent, #38bdf8));
  animation: searchSpin .7s linear infinite; flex-shrink: 0;
}
@keyframes searchSpin { to { transform: rotate(360deg); } }
.search-skel {
  display: flex; align-items: center; gap: 12px; padding: 10px 18px;
}
.search-skel-icon {
  width: 28px; height: 28px; border-radius: 6px; flex-shrink: 0;
  background: var(--surface2); border: 1px solid var(--border);
}
.search-skel-text { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 6px; }
.search-skel-line {
  height: 10px; border-radius: 4px; width: 72%;
  background: linear-gradient(90deg, var(--surface2) 0%, var(--surface3) 50%, var(--surface2) 100%);
  background-size: 200% 100%;
  animation: searchShimmer 1.2s ease-in-out infinite;
}
.search-skel-line.short { width: 44%; }
@keyframes searchShimmer {
  0% { background-position: 100% 0; }
  100% { background-position: -100% 0; }
}
.search-footer {
  display: flex; gap: 16px; padding: 10px 18px;
  border-top: 1px solid var(--border); font-size: 12px; color: var(--text3);
}
.search-hint { display: flex; align-items: center; gap: 4px; }
.search-hint kbd {
  font-family: var(--font-sans); font-size: 11px; font-weight: 500;
  background: var(--surface3); border: 1px solid var(--border);
  border-radius: 3px; padding: 1px 5px; line-height: 1.4; color: var(--text2);
}
mark.hl { background: var(--accent-dim2); color: var(--text); border-radius: 2px; padding: 0 1px; }

/* API LAYOUT — three-column Stripe-style for API reference pages */
.api-layout .docs-main { justify-content: flex-start; }
.api-layout .docs-content { flex: 1 1 auto; max-width: 720px; padding: 48px 40px 80px; }
.api-layout .docs-toc { display: none; }
.api-layout .docs-examples {
  width: 480px; flex-shrink: 0;
  background: transparent;
  position: sticky; top: calc(var(--chrome-h) + 44px);
  align-self: flex-start; max-height: calc(100vh - var(--chrome-h) - 44px);
  overflow-y: auto; padding: 48px 24px 24px;
}
.docs-examples { display: none; }
.api-layout .docs-examples { display: block; }
.api-examples-inline { display: none; }
.method-badge { font-family: var(--font-mono); font-size: 10px; font-weight: 700; padding: 1px 6px; border-radius: 3px; text-transform: uppercase; margin-right: 6px; }
.method-badge.get { background: rgba(16,185,129,.15); color: #34d399; }
.method-badge.post { background: rgba(59,130,246,.15); color: #60a5fa; }
.method-badge.put, .method-badge.patch { background: rgba(245,158,11,.15); color: #fbbf24; }
.method-badge.delete { background: rgba(239,68,68,.15); color: #f87171; }
.api-nav-item { font-size: 13px !important; font-family: var(--font-sans); display: flex !important; align-items: center; justify-content: space-between; gap: 8px; }
.api-nav-label { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; }
.sidebar-tag-section { margin: 0 0 4px; }
.sidebar-tag-title { font-size: 13px; font-weight: 600; color: var(--text); padding: 6px 16px 4px; }

${NAV_RULES_CSS}
/* RESPONSIVE */
@media(max-width:1280px) {
  .docs-toc { display: none; }
  .api-layout .docs-examples { display: none; }
  .api-layout .docs-content { max-width: 100%; }
  .api-layout .docs-content .api-examples-inline { display: block; margin-top: 32px; padding-top: 24px; border-top: 1px solid var(--border); }
  /* No TOC means content can grow naturally — restore flex grow + full width. */
  .docs-content { flex: 1 1 auto; max-width: 100%; }
}
@media(max-width:1100px) {
  .docs-content { padding: 40px var(--content-pad-x) 72px; }
}
@media(max-width:1024px) {
  .nav-menu-btn { display: flex; }
  .docs-sidebar {
    position: fixed; top: var(--chrome-h); left: 0; height: calc(100vh - var(--chrome-h)); height: calc(100dvh - var(--chrome-h));
    transform: translateX(-100%);
    transition: transform .25s cubic-bezier(.4,0,.2,1), box-shadow .25s;
    width: min(var(--sidebar-w), 85vw); box-shadow: none;
  }
  .docs-sidebar.open { transform: translateX(0); box-shadow: 8px 0 40px rgba(0,0,0,.5); }
  .docs-nav-top { padding: 0 28px; }
  .docs-content { padding: 36px var(--content-pad-x) 64px; max-width: 100%; }
}
@media(max-width:768px) {
  .docs-content { padding: 28px var(--content-pad-x) 56px; }
  .docs-content h1 { font-size: var(--h1-size-md); }
  .docs-content h2 { font-size: var(--h2-size-md); margin: 40px 0 12px; }
  .docs-content h3 { font-size: var(--h3-size-md); }
  .docs-nav-top { padding: 0 20px; }
}
@media(max-width:640px) {
  :root { --nav-h: 56px; }
  .nav { padding: 0 14px 0 8px; }
  .nav-logo-text { display: none; }
  .page-meta .meta-sep { display: none; } /* a wrapped row would strand the divider at a line end */
  /* wide wordmark logos + locale/version switchers: let the logo shrink instead of sliding under the controls */
  .nav-left { flex: 1 1 0; }
  .nav-logo-icon { flex-shrink: 1; min-width: 0; max-width: 100%; object-fit: contain; object-position: left center; }
  .search-trigger-text, .search-trigger-kbd { display: none; }
  .search-trigger { padding: 0 8px; }
  .search-modal { margin: 0 12px; }
  .search-overlay { padding-top: 60px; }
  .docs-content { padding: 24px var(--content-pad-x) 48px; }
  .docs-content h1 { font-size: var(--h1-size-sm); }
  .docs-content h2 { font-size: var(--h2-size-sm); margin: 36px 0 10px; }
  .docs-content h3 { font-size: var(--h3-size-sm); }
  .docs-content pre { padding: 14px 16px; }
  .docs-nav-top { height: 40px; padding: 0 16px; }
  .docs-breadcrumb { font-size: 12px; }
  .page-nav { flex-direction: column; }
  .page-nav-btn, .page-nav-btn.next { max-width: 100%; text-align: left; }
  .page-meta { gap: 8px; font-size: 12px; padding-bottom: 20px; margin-bottom: 20px; }
}
@media(max-width:400px) {
  .docs-content { padding: 20px var(--content-pad-x) 40px; }
  .docs-content h1 { font-size: var(--h1-size-xs); }
}

/* ACCESSIBILITY WIDGET */
.a11y-btn {
  width: 34px; height: 34px;
  background: var(--surface2); border: 1px solid var(--border);
  border-radius: var(--radius);
  cursor: pointer; display: flex; align-items: center; justify-content: center;
  color: var(--text2); transition: all .15s;
}
.a11y-btn:hover { background: var(--surface3); }
.a11y-panel {
  display: none; position: fixed; top: calc(var(--chrome-h) + 4px); right: 54px;
  width: 300px; background: var(--bg); border: 1px solid var(--border);
  border-radius: var(--radius-lg); box-shadow: 0 8px 32px rgba(0,0,0,.18);
  z-index: 1000; font-family: var(--font-sans); overflow: hidden;
}
.a11y-panel.open { display: block; }
.a11y-header {
  display: flex; align-items: center; gap: 8px;
  padding: 14px 16px; border-bottom: 1px solid var(--border);
  color: var(--text);
}
.a11y-title { font-size: 15px; font-weight: 600; flex: 1; }
.a11y-close {
  width: 28px; height: 28px; display: flex; align-items: center; justify-content: center;
  background: none; border: none; cursor: pointer; border-radius: var(--radius);
  color: var(--text3); font-size: 18px; line-height: 1; transition: all .15s;
}
.a11y-close:hover { background: var(--surface2); color: var(--text); }
.a11y-row {
  display: flex; align-items: center; gap: 10px;
  padding: 12px 16px; font-size: 14px; color: var(--text);
}
.a11y-row-icon { flex-shrink: 0; display: flex; color: var(--text3); }
.a11y-row-label { flex: 1; }
.a11y-toggle-row { cursor: pointer; transition: background .15s; border-radius: 0; }
.a11y-toggle-row:hover { background: var(--surface2); }
.a11y-toggle-row.active .a11y-toggle-label { color: var(--accent-light); font-weight: 600; }
.a11y-toggle-label { font-size: 13px; color: var(--text3); font-weight: 500; }
.a11y-size-controls { display: flex; align-items: center; gap: 0; }
.a11y-size-btn {
  width: 30px; height: 30px; display: flex; align-items: center; justify-content: center;
  background: var(--surface2); border: 1px solid var(--border);
  cursor: pointer; font-size: 15px; color: var(--text2); transition: all .15s;
  font-family: var(--font-sans); line-height: 1;
}
.a11y-size-btn:first-child { border-radius: var(--radius) 0 0 var(--radius); }
.a11y-size-btn:last-child { border-radius: 0 var(--radius) var(--radius) 0; }
.a11y-size-btn:hover { background: var(--surface3); color: var(--text); }
.a11y-size-value {
  width: 32px; height: 30px; display: flex; align-items: center; justify-content: center;
  font-size: 13px; font-weight: 600; color: var(--text);
  border-top: 1px solid var(--border); border-bottom: 1px solid var(--border);
  background: var(--bg);
}
.a11y-reset {
  display: flex; align-items: center; justify-content: center; gap: 8px;
  width: calc(100% - 32px); margin: 8px 16px 14px; padding: 10px;
  background: var(--surface2); border: 1px solid var(--border);
  border-radius: var(--radius); cursor: pointer;
  font-family: var(--font-sans); font-size: 13px; font-weight: 500;
  color: var(--text2); transition: all .15s;
}
.a11y-reset:hover { background: var(--surface3); color: var(--text); }
/* Accessibility effect classes */
.a11y-text-p1 .docs-content { font-size: 17px; }
.a11y-text-p2 .docs-content { font-size: 19px; }
.a11y-text-p3 .docs-content { font-size: 21px; }
.a11y-text-p4 .docs-content { font-size: 23px; }
.a11y-text-p5 .docs-content { font-size: 25px; }
.a11y-text-m1 .docs-content { font-size: 14px; }
.a11y-text-m2 .docs-content { font-size: 13px; }
.a11y-text-m3 .docs-content { font-size: 12px; }
html.a11y-contrast { --text: #000; --text2: #111; --text3: #333; --border: #555; --border2: #777; }
html.a11y-contrast.light, html.light.a11y-contrast { --text: #000; --text2: #111; --text3: #333; --border: #888; --border2: #666; --bg: #fff; --surface: #f0f0f0; --surface2: #e0e0e0; --surface3: #d0d0d0; }
html.a11y-contrast:not(.light) { --text: #fff; --text2: #eee; --text3: #ccc; --bg: #000; --surface: #111; --surface2: #1a1a1a; --surface3: #222; }
html.a11y-grayscale body { filter: grayscale(1); }
html.a11y-underline .docs-content a { text-decoration: underline !important; text-decoration-thickness: 2px !important; text-underline-offset: 3px; }
@media(max-width:640px) {
  .a11y-panel { right: 8px; left: 8px; width: auto; }
}
@media print {
  .a11y-btn, .a11y-panel { display: none !important; }
}

/* SKIP LINK */
.skip-link {
  position: fixed; top: -100px; left: 16px; z-index: 9999;
  padding: 8px 16px; background: var(--accent); color: var(--on-accent, #fff);
  font-family: var(--font-sans); font-size: 14px; font-weight: 600;
  border-radius: 0 0 var(--radius) var(--radius);
  text-decoration: none; transition: top .15s;
}
.skip-link:focus { top: var(--announcement-h); outline: none; }

/* FOCUS INDICATORS */
*:focus-visible {
  outline: var(--focus-w) solid var(--focus-color); outline-offset: 2px;
  border-radius: 4px;
}
.sidebar-item:focus-visible { outline-offset: -2px; }
.search-input:focus-visible { outline: none; }
.a11y-btn:focus-visible, .theme-btn:focus-visible, .nav-menu-btn:focus-visible,
.search-trigger:focus-visible, .version-select:focus-visible {
  outline: var(--focus-w) solid var(--focus-color); outline-offset: 2px;
}

/* LINKS — underline for distinguishability */
.docs-content a { text-decoration: var(--link-decoration); text-decoration-color: var(--link-underline-color); text-underline-offset: var(--link-underline-offset); }
.docs-content a:hover { color: var(--link-hover-color); text-decoration-color: var(--link-underline-hover); }

/* REDUCED MOTION */
@media(prefers-reduced-motion: reduce) {
  *, *::before, *::after { animation-duration: 0.01ms !important; animation-iteration-count: 1 !important; transition-duration: 0.01ms !important; scroll-behavior: auto !important; }
  .search-modal { animation: none; }
  .docs-sidebar { transition: none; }
}

/* HIGH CONTRAST */
@media(prefers-contrast: more) {
  :root { --border: #555; --border2: #777; --text2: #ccc; --text3: #aaa; }
  html.light { --border: #999; --border2: #777; --text2: #333; --text3: #555; }
}
.not-found { display: flex; flex-direction: column; align-items: center; justify-content: center; text-align: center; padding: 80px 24px 40px; }
.not-found-code { font-size: 96px; font-weight: 800; letter-spacing: -4px; color: var(--border2, #333); font-family: 'Inter', sans-serif; line-height: 1; margin-bottom: 8px; }
.not-found-title { font-size: 24px; font-weight: 700; color: var(--text, #f0f0f0); margin: 0 0 12px; font-family: 'Inter', sans-serif; }
.not-found-desc { font-size: 15px; color: var(--text2, #a0a0a0); margin: 0 0 32px; line-height: 1.6; font-family: 'Inter', sans-serif; }
.not-found-desc code { background: var(--surface2, #1a1a1a); padding: 2px 7px; border-radius: 4px; font-size: 13px; }
.not-found-actions { display: flex; gap: 12px; }
.not-found-btn { display: inline-flex; align-items: center; padding: 10px 20px; border-radius: 8px; font-family: 'Inter', sans-serif; font-size: 14px; font-weight: 500; text-decoration: none; cursor: pointer; background: #01696f; color: #fff; border: none; }
.not-found-btn:hover { background: #017f86; }
.not-found-btn-alt { background: var(--surface2, #1a1a1a); color: var(--text, #f0f0f0); border: 1px solid var(--border, #2a2a2a); }
.not-found-btn-alt:hover { background: var(--surface3, #222); }
@media(max-width: 640px) { .not-found-code { font-size: 64px; } .not-found-title { font-size: 20px; } .not-found-actions { flex-direction: column; } }

/* PRINT / SAVE AS PDF */
@media print {
  @page { margin: 1.5cm 2cm; size: A4; }
  body { background: #fff !important; color: #000 !important; font-size: 12pt; }
  .docs-sidebar, .docs-toc, .docs-examples, .docs-nav-top, .docs-topbar,
  .nav, .announcement-banner, .page-meta, .page-nav, .page-edit, .search-overlay, .skip-link, .sidebar-toggle,
  .nav-menu-btn, .feedback-widget, .docs-feedback, .heading-anchor, .pdf-menu, .copy-page-menu { display: none !important; }
  .docs-layout { display: block !important; }
  .docs-main { margin: 0 !important; padding: 0 !important; max-width: 100% !important; }
  .docs-content { padding: 0 !important; max-width: 100% !important; }
  .docs-content h1 { font-size: 24pt; font-weight: 500; margin-top: 0; }
  .docs-content h2 { font-size: 18pt; font-weight: 500; }
  .docs-content h3 { font-size: 14pt; font-weight: 500; }
  .docs-content a { color: #000 !important; text-decoration: underline; }
  .docs-content a[href^="http"]::after { content: " (" attr(href) ")"; font-size: 9pt; color: #555; word-break: break-all; }
  .docs-content pre { border: 1px solid #ddd; padding: 12px; page-break-inside: avoid; break-inside: avoid; white-space: pre-wrap; word-wrap: break-word; font-size: 9pt; background: #f8f8f8 !important; color: #000 !important; }
  .docs-content code { background: #f0f0f0 !important; color: #000 !important; }
  .docs-content img { max-width: 100% !important; page-break-inside: avoid; break-inside: avoid; }
  .docs-content table { page-break-inside: avoid; break-inside: avoid; }
  .docs-content wc-code-block, .docs-content wc-code-group,
  .docs-content wc-callout, .docs-content wc-warning, .docs-content wc-info, .docs-content wc-tip, .docs-content wc-check, .docs-content wc-note,
  .docs-content wc-panel, .docs-content wc-steps, .docs-content wc-tabs,
  .docs-content wc-accordion, .docs-content wc-expandable,
  .docs-content blockquote { page-break-inside: avoid; break-inside: avoid; }
  h2, h3, h4 { page-break-after: avoid; break-after: avoid; }
}
</style>`;
}
