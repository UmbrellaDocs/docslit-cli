/**
 * `docslit check a11y`: run axe-core against an already-built site in Chromium.
 * Playwright and axe-core are optional peer dependencies loaded from the user's project.
 */
import http from 'node:http';
import path from 'node:path';
import fs from './fsx.js';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import pc from './term-colors.js';
import { loadConfig } from './config.js';
import { resolveOutDir } from './deploy.js';
import { normalizeBasePath } from './site-config.js';
import { importFromProject } from './project-import.js';

const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.md': 'text/markdown; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.woff2': 'font/woff2',
};

const LEVEL_TAGS = {
  wcag2a: ['wcag2a'],
  wcag2aa: ['wcag2a', 'wcag2aa'],
  wcag21aa: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'],
  wcag22aa: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'],
};

const IMPACTS = ['minor', 'moderate', 'serious', 'critical'];
const SKIP_DIRS = new Set(['docslit-vendor']);

export function tagsForLevel(level = 'wcag2aa') {
  return LEVEL_TAGS[level] || null;
}

export function impactRank(impact) {
  const i = IMPACTS.indexOf(impact);
  return i === -1 ? 0 : i;
}

// ─── Static server ─────────────────────────────────────────────────────────────

async function isFile(p) {
  try { return (await fs.stat(p)).isFile(); } catch { return false; }
}

function resolveRequest(root, basePath, rawUrl) {
  let pathname;
  try { pathname = decodeURIComponent(new URL(rawUrl, 'http://x').pathname); } catch { return null; }
  if (pathname.includes('\0')) return null;
  if (basePath) {
    if (pathname === basePath) pathname = '/';
    else if (pathname.startsWith(basePath + '/')) pathname = pathname.slice(basePath.length);
    else return null;
  }
  const rel = pathname.replace(/^\/+/, '');
  const trailing = pathname.endsWith('/');
  const abs = path.resolve(root, rel);
  const rootAbs = path.resolve(root);
  if (abs !== rootAbs && !abs.startsWith(rootAbs + path.sep)) return null;
  return { abs, trailing, rel };
}

/** Serve `root` under `basePath` on 127.0.0.1 with a random port. Returns `{ url, close }`. */
export async function startStaticServer({ root, basePath = '' }) {
  const base = normalizeBasePath(basePath);
  const server = http.createServer(async (req, res) => {
    const notFound = () => { res.writeHead(404, { 'content-type': 'text/plain' }); res.end('Not found'); };
    try {
      const r = resolveRequest(root, base, req.url || '/');
      if (!r) return notFound();
      let candidates;
      if (r.trailing || r.rel === '') candidates = [path.join(r.abs, 'index.html')];
      else candidates = [r.abs + '.html', r.abs];
      for (const file of candidates) {
        if (await isFile(file)) {
          const type = CONTENT_TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream';
          res.writeHead(200, { 'content-type': type });
          return res.end(await fs.readFile(file));
        }
      }
      notFound();
    } catch {
      notFound();
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address();
  return {
    url: `http://127.0.0.1:${port}${base}`,
    close: () => new Promise((resolve) => { server.close(() => resolve()); server.closeAllConnections?.(); }),
  };
}

// ─── Page discovery ────────────────────────────────────────────────────────────

async function walkHtml(dir, rel = '') {
  const out = [];
  for (const entry of await fs.readdir(path.join(dir, rel), { withFileTypes: true })) {
    const r = rel ? `${rel}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      out.push(...await walkHtml(dir, r));
    } else if (entry.name.endsWith('.html')) {
      out.push(r);
    }
  }
  return out;
}

/** Returns `[{ id, file, urlPath }]` sorted by id. */
export async function discoverPages(outDir, { pages, max } = {}) {
  if (!await fs.pathExists(outDir)) return [];
  const found = [];
  for (const file of (await walkHtml(outDir)).sort()) {
    if (path.posix.basename(file) === '404.html') continue;
    const html = await fs.readFile(path.join(outDir, file), 'utf8');
    if (/http-equiv=["']?refresh/i.test(html)) continue;
    const id = file.replace(/\.html$/, '');
    let urlPath;
    if (id === 'index') urlPath = '/';
    else if (id.endsWith('/index')) urlPath = '/' + id.slice(0, -'index'.length);
    else urlPath = '/' + id;
    found.push({ id, file, urlPath });
  }
  let list = found;
  if (pages?.length) {
    const wanted = new Set(pages);
    list = list.filter((p) => wanted.has(p.id));
  }
  if (max && max > 0) list = list.slice(0, max);
  return list;
}

// ─── Install hints and loaders ─────────────────────────────────────────────────

function printInstallHint(what) {
  console.error(`\n  ${pc.red('Error:')} ${what} requires Playwright and axe-core in your project:\n`);
  console.error(`    ${pc.cyan('npm install -D playwright axe-core')}`);
  console.error(`    ${pc.cyan('npx playwright install chromium')}`);
  console.error(`\n  Then re-run: ${pc.cyan('docslit check a11y')}\n`);
}

async function loadPlaywright() {
  try {
    const mod = await importFromProject('playwright');
    return mod.chromium ? mod : (mod.default || mod);
  } catch {
    return null;
  }
}

async function loadAxeSource() {
  try {
    const mod = await importFromProject('axe-core');
    const axe = mod.default || mod;
    return axe?.source || null;
  } catch {
    return null;
  }
}

// ─── Running ───────────────────────────────────────────────────────────────────

const trimHtml = (s) => {
  const t = String(s || '').replace(/\s+/g, ' ').trim();
  return t.length > 200 ? t.slice(0, 199) + '…' : t;
};

export function normalizeViolations(axeResult) {
  return (axeResult?.violations || []).map((v) => ({
    id: v.id,
    impact: v.impact || 'minor',
    help: v.help,
    helpUrl: v.helpUrl,
    nodes: (v.nodes || []).map((n) => ({
      target: Array.isArray(n.target) ? n.target.map((t) => (Array.isArray(t) ? t.join(' >>> ') : t)).join(' >>> ') : String(n.target ?? ''),
      html: trimHtml(n.html),
      ...(n.failureSummary ? { summary: trimHtml(n.failureSummary) } : {}),
    })),
  }));
}

const WAIT_UPGRADED = () => [...document.querySelectorAll(':not(:defined)')].filter((e) => e.localName.startsWith('wc-')).length === 0;

/** Apply a theme the way the theme toggle does: localStorage `docslit-theme` + html.light/html.dark. */
function applyTheme(theme) {
  try { localStorage.setItem('docslit-theme', theme); } catch { /* storage may be blocked */ }
  window.__themeMode = theme;
  if (typeof window.__applyThemeMode === 'function') {
    window.__applyThemeMode(theme);
  } else {
    const h = document.documentElement;
    h.classList.remove('light', 'dark');
    h.classList.add(theme);
  }
}

// Theme switches and page entrances animate; measuring mid-transition reports false
// contrast failures (colors between the light and dark values). Freeze transitions and
// animations in the document AND in every shadow root (document styles don't reach shadow
// DOM, where component transitions live), finish any that are running, and wait for fonts.
// It runs before the theme switch, so the switch applies instantly, and again after it,
// for shadow roots that components created in between.
const SETTLE = async () => {
  // Render components DocsLit defers until they near the viewport, so axe sees what a
  // reader sees, not the plain pre-upgrade placeholders.
  if (typeof window.__docslitRenderAll === 'function') {
    window.__docslitRenderAll();
    await Promise.all([...document.querySelectorAll('*')].filter((e) => e.updateComplete).map((e) => e.updateComplete.catch(() => {})));
  }
  const FREEZE = '*,*::before,*::after{transition:none!important;animation:none!important}';
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(FREEZE);
  const roots = [document];
  for (let i = 0; i < roots.length; i++) {
    for (const el of roots[i].querySelectorAll('*')) if (el.shadowRoot) roots.push(el.shadowRoot);
  }
  for (const root of roots) {
    if (root.__dlA11yFrozen) continue;
    root.__dlA11yFrozen = true;
    root.adoptedStyleSheets = [...root.adoptedStyleSheets, sheet];
  }
  for (const root of roots) {
    for (const a of root.getAnimations ? root.getAnimations() : []) { try { a.finish(); } catch { /* infinite */ } }
  }
  if (document.fonts && document.fonts.ready) await document.fonts.ready;
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
};

const RUN_AXE = (tags) => window.axe.run(document, { runOnly: { type: 'tag', values: tags } });

export function summarize(pages) {
  const byImpact = { minor: 0, moderate: 0, serious: 0, critical: 0 };
  let violations = 0;
  for (const p of pages) for (const t of p.themes) for (const v of t.violations) {
    violations++;
    byImpact[v.impact] = (byImpact[v.impact] || 0) + 1;
  }
  return { pages: pages.length, violations, byImpact };
}

export function shouldFail(pages, failOn = 'serious') {
  const min = impactRank(failOn);
  return pages.some((p) => p.themes.some((t) => t.violations.some((v) => impactRank(v.impact) >= min)));
}

/**
 * @param {{ outDir: string, config?: object, options?: object, deps?: { playwright?: object, axeSource?: string } }} args
 * @returns {Promise<{ ok: boolean, level: string, pages: object[], summary: object, failed: boolean }>}
 */
export async function runA11yCheck({ outDir, config = {}, options = {}, deps = {} }) {
  const level = options.level || 'wcag2aa';
  const tags = tagsForLevel(level);
  if (!tags) throw new Error(`Unknown --level "${level}". Use wcag2a, wcag2aa, wcag21aa or wcag22aa.`);
  const theme = options.theme || 'both';
  if (!['light', 'dark', 'both'].includes(theme)) throw new Error(`Unknown --theme "${theme}". Use light, dark or both.`);
  const failOn = options.failOn || 'serious';
  if (!IMPACTS.includes(failOn)) throw new Error(`Unknown --fail-on "${failOn}". Use minor, moderate, serious or critical.`);
  const themes = theme === 'both' ? ['light', 'dark'] : [theme];

  const list = await discoverPages(outDir, { pages: options.pages, max: options.max });
  if (!list.length) {
    const err = new Error(`No built pages found in ${outDir}. Run docslit build first.`);
    err.code = 'NO_PAGES';
    throw err;
  }

  const playwright = deps.playwright ?? await loadPlaywright();
  const axeSource = deps.axeSource ?? await loadAxeSource();
  if (!playwright || !axeSource) {
    const err = new Error('Playwright and axe-core are required.');
    err.code = 'MISSING_DEPS';
    throw err;
  }

  const server = await startStaticServer({ root: outDir, basePath: config.basePath });
  let browser;
  const results = [];
  try {
    browser = await playwright.chromium.launch();
    const page = await browser.newPage();
    for (const p of list) {
      await page.goto(server.url + (p.urlPath === '/' ? '/' : p.urlPath), { waitUntil: 'load', timeout: 30_000 });
      try { await page.waitForFunction(WAIT_UPGRADED, undefined, { timeout: 5000 }); } catch { /* not an error */ }
      await page.addScriptTag({ content: axeSource });
      const entry = { id: p.id, file: p.file, themes: [] };
      for (const t of themes) {
        await page.evaluate(SETTLE);
        await page.evaluate(applyTheme, t);
        await page.evaluate(SETTLE);
        const axeResult = await page.evaluate(RUN_AXE, tags);
        entry.themes.push({ theme: t, violations: normalizeViolations(axeResult) });
      }
      results.push(entry);
    }
  } finally {
    try { await browser?.close(); } catch { /* ignore */ }
    await server.close();
  }

  const summary = summarize(results);
  const failed = shouldFail(results, failOn);
  return { ok: !failed, level, pages: results, summary, failed };
}

// ─── Formatters ────────────────────────────────────────────────────────────────

export function formatText(result) {
  const byRule = new Map();
  for (const p of result.pages) for (const t of p.themes) for (const v of t.violations) {
    if (!byRule.has(v.id)) byRule.set(v.id, { rule: v, pages: new Map(), count: 0 });
    const r = byRule.get(v.id);
    r.count += v.nodes.length || 1;
    const key = p.id;
    if (!r.pages.has(key)) r.pages.set(key, { themes: new Set(), targets: [] });
    const rp = r.pages.get(key);
    rp.themes.add(t.theme);
    for (const n of v.nodes) if (!rp.targets.includes(n.target)) rp.targets.push(n.target);
  }
  const lines = [''];
  for (const { rule, pages, count } of byRule.values()) {
    lines.push(`  ${pc.bold(rule.id)} (${rule.impact}) - ${rule.help}`);
    lines.push(`    ${count} node${count === 1 ? '' : 's'} on ${pages.size} page${pages.size === 1 ? '' : 's'}  ${pc.dim(rule.helpUrl || '')}`);
    for (const [id, info] of pages) {
      lines.push(`    ${pc.cyan(id)} ${pc.dim(`[${[...info.themes].join(', ')}]`)}`);
      for (const tg of info.targets.slice(0, 3)) lines.push(`      ${tg}`);
      if (info.targets.length > 3) lines.push(`      ${pc.dim(`... and ${info.targets.length - 3} more`)}`);
    }
    lines.push('');
  }
  const s = result.summary;
  const impacts = IMPACTS.slice().reverse().filter((i) => s.byImpact[i]).map((i) => `${s.byImpact[i]} ${i}`).join(', ');
  lines.push(`  ${s.violations === 0 ? pc.green('No accessibility violations') : pc.red(`${s.violations} violation${s.violations === 1 ? '' : 's'}`)} across ${s.pages} page${s.pages === 1 ? '' : 's'} (${result.level})${impacts ? `: ${impacts}` : ''}`);
  lines.push('');
  return lines.join('\n');
}

export function formatJson(result) {
  return JSON.stringify({ ok: result.ok, level: result.level, pages: result.pages, summary: result.summary }, null, 2);
}

/** `::error`/`::warning` annotations; `fileFor(page)` returns the file the annotation points at. */
export function formatGithub(result, fileFor = (p) => p.file) {
  const out = [];
  for (const p of result.pages) {
    const file = fileFor(p);
    for (const t of p.themes) for (const v of t.violations) {
      const level = v.impact === 'critical' || v.impact === 'serious' ? 'error' : 'warning';
      const first = v.nodes[0]?.target;
      const msg = `${v.help} (${v.nodes.length} node${v.nodes.length === 1 ? '' : 's'}, ${t.theme} theme${first ? `, e.g. ${first}` : ''}) ${v.helpUrl || ''}`.trim();
      const params = [file && `file=${file}`, `title=${v.id}`].filter(Boolean).join(',');
      out.push(`::${level} ${params}::${msg.replace(/\r?\n/g, ' ')}`);
    }
  }
  return out.join('\n');
}

// ─── CLI ───────────────────────────────────────────────────────────────────────

function flagValue(args, name) {
  const i = args.indexOf(name);
  if (i !== -1) return args[i + 1];
  const eq = args.find((a) => a.startsWith(name + '='));
  return eq ? eq.slice(name.length + 1) : undefined;
}

export async function checkA11y(args = []) {
  const cwd = process.cwd();
  const format = flagValue(args, '--format') || 'text';
  if (!['text', 'json', 'github'].includes(format)) {
    console.error(`  Error: --format must be text, json or github.\n`);
    process.exit(1);
  }
  const rawOut = flagValue(args, '--out');
  const outRel = resolveOutDir(cwd, rawOut);
  const outDir = path.resolve(cwd, outRel);
  const pagesArg = flagValue(args, '--pages');
  const maxArg = flagValue(args, '--max');
  const options = {
    level: flagValue(args, '--level') || 'wcag2aa',
    theme: flagValue(args, '--theme') || 'both',
    failOn: flagValue(args, '--fail-on') || 'serious',
    pages: pagesArg ? pagesArg.split(',').map((s) => s.trim()).filter(Boolean) : undefined,
    max: maxArg ? Number(maxArg) : undefined,
  };

  const hasHtml = await fs.pathExists(outDir) && (await walkHtml(outDir)).length > 0;
  if (!hasHtml) {
    console.error(`\n  ${pc.red('Error:')} No built site found in ${outRel}/. Run docslit build first.\n`);
    process.exit(1);
  }
  const config = await loadConfig(cwd);

  let result;
  try {
    result = await runA11yCheck({ outDir, config, options });
  } catch (err) {
    if (err.code === 'MISSING_DEPS') { printInstallHint('docslit check a11y'); process.exit(1); }
    if (err.code === 'NO_PAGES') { console.error(`\n  ${pc.red('Error:')} ${err.message}\n`); process.exit(1); }
    console.error(`\n  ${pc.red('Error:')} ${err.message}\n`);
    process.exit(1);
  }

  if (format === 'json') {
    process.stdout.write(formatJson(result) + '\n');
  } else if (format === 'github') {
    const fileFor = (p) => {
      const md = path.join(cwd, 'docs', `${p.id}.md`);
      return fs.existsSync(md) ? `docs/${p.id}.md` : `${outRel}/${p.file}`;
    };
    const text = formatGithub(result, fileFor);
    if (text) console.log(text);
  } else {
    process.stdout.write(formatText(result));
  }
  process.exit(result.failed ? 1 : 0);
}
