import fs from 'node:fs/promises';
import { pathExists } from './fs-helpers.js';
import path from 'path';
import { titleCase, expandAllSidebars, expandSidebarValue, expandTabsValue, hasTabAutogenerate, createFileListSource, hasAutogenerate } from './auto-sidebar.js';
import { applyNavigation, collectIds } from './navigation.js';

const _warned = new Set();
function warnOnce(msg) {
  if (_warned.has(msg)) return;
  _warned.add(msg);
  console.warn(`  Warning: ${msg}`);
}
import { detectBrandAssets } from './site-config.js';
import { setMathConfig } from './math.js';
import { initPythonApi } from './api-python/site.js';
import { execFile } from 'node:child_process';
import { readFileAtRef, listFilesAtRef, changedFiles } from './git.js';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

let _zeroConfigNoted = false;

/**
 * Zero-config projects: no docslit.json but a docs/ folder with at least one .md file.
 * Returns the default config ({ name, sidebar: 'auto' }) or null when it does not apply.
 */
export async function defaultConfigFor(cwd) {
  if (await pathExists(path.join(cwd, 'docslit.json'))) return null;
  try {
    const entries = await fs.readdir(path.join(cwd, 'docs'), { recursive: true });
    if (!entries.some((e) => String(e).endsWith('.md'))) return null;
  } catch {
    return null;
  }
  return { name: titleCase(path.basename(path.resolve(cwd))) || 'Docs', sidebar: 'auto' };
}

function noteZeroConfig() {
  if (_zeroConfigNoted) return;
  _zeroConfigNoted = true;
  console.log('  \x1b[2mNo docslit.json found: the sidebar is generated automatically from docs/. Create docslit.json or run `docslit init` to customize.\x1b[0m');
}

export async function loadConfig(cwd) {
  const configPath = path.join(cwd, 'docslit.json');
  let parsed;
  if (!await pathExists(configPath)) {
    parsed = await defaultConfigFor(cwd);
    if (!parsed) {
      console.error(`  Error: docslit.json not found in ${cwd}`);
      console.error(`  Run "docslit init" to create a new project, or add a docs/ folder of .md files (docslit.json is optional).`);
      process.exit(1);
    }
    noteZeroConfig();
  } else {
    const raw = await fs.readFile(configPath, 'utf8');
    try {
      parsed = JSON.parse(raw);
    } catch (e) {
      console.error(`  Error: docslit.json is not valid JSON.`);
      process.exit(1);
    }
  }
  try {
    if (!parsed.attributes || typeof parsed.attributes !== 'object' || Array.isArray(parsed.attributes)) {
      parsed.attributes = {};
    }
    if (!parsed.editUrl) {
      parsed.editUrl = await detectEditUrl(cwd);
    }
    if (!parsed.favicon || !parsed.logo) {
      const found = await detectBrandAssets(cwd);
      if (!parsed.favicon && found.favicon) parsed.favicon = found.favicon;
      if (!parsed.logo && found.logo) parsed.logo = found.logo;
    }
    setMathConfig(parsed.math);
    await initPythonApi(parsed, cwd);
    return await expandAllSidebars(parsed, cwd, { warn: warnOnce });
  } catch (e) {
    console.error(`  Error: could not load docslit.json: ${e.message}`);
    process.exit(1);
  }
}

/**
 * Base URL of the "new issue" form for the "Report an issue" link, or null for no link.
 * `issueUrl` is a string (used as is), or `true` (derived from a github.com / gitlab.com `editUrl`).
 */
export function resolveIssueUrl(config) {
  const v = config?.issueUrl;
  if (typeof v === 'string') return v.trim() || null;
  if (v !== true || typeof config.editUrl !== 'string') return null;
  const m = config.editUrl.match(/(?:^|[/=@])(github\.com|gitlab\.com)[/:]([^/?#\s]+(?:\/[^/?#\s]+)*?)\/(?:-\/)?(?:blob|tree|edit)\//);
  if (!m) return null;
  const repo = m[2].replace(/\.git$/, '');
  if (!repo.includes('/')) return null;
  return m[1] === 'github.com'
    ? `https://github.com/${repo}/issues/new`
    : `https://gitlab.com/${repo}/-/issues/new`;
}

/** upstream (else origin) remote URL and its main/master branch, from .git files alone. */
async function readRemoteFromGitDir(dir) {
  let gitDir = path.join(dir, '.git');
  const stat = await fs.stat(gitDir).catch(() => null);
  if (stat?.isFile()) {
    const m = (await fs.readFile(gitDir, 'utf8')).match(/^gitdir:\s*(.+)$/m);
    if (!m) return null;
    gitDir = path.resolve(dir, m[1].trim());
  }
  const configText = await fs.readFile(path.join(gitDir, 'config'), 'utf8').catch(() => '');
  const urls = {};
  let section = null;
  for (const line of configText.split(/\r?\n/)) {
    const header = line.match(/^\s*\[\s*remote\s+"([^"]+)"\s*\]/);
    if (header) { section = header[1]; continue; }
    if (/^\s*\[/.test(line)) { section = null; continue; }
    const kv = section && line.match(/^\s*url\s*=\s*(.+?)\s*$/);
    if (kv && !urls[section]) urls[section] = kv[1];
  }
  const remoteName = urls.upstream ? 'upstream' : urls.origin ? 'origin' : null;
  if (!remoteName) return null;
  const ref = `refs/remotes/${remoteName}/main`;
  const packed = await fs.readFile(path.join(gitDir, 'packed-refs'), 'utf8').catch(() => '');
  const hasMain = await pathExists(path.join(gitDir, ref)) || packed.split('\n').some(l => l.endsWith(' ' + ref));
  return { remoteName, url: urls[remoteName], branch: hasMain ? 'main' : 'master' };
}

export async function detectEditUrl(dir) {
  try {
    if (!await pathExists(path.join(dir, '.git'))) return null;
    let remoteName;
    let url;
    let branch;
    try {
      const { stdout } = await execFileAsync('git', ['config', '--local', '--null', '--get-regexp', '^remote\\.(upstream|origin)\\.url$'], { cwd: dir });
      const remotes = stdout.split('\0').map(entry => entry.match(/^remote\.(upstream|origin)\.url\n([\s\S]*)$/)).filter(Boolean);
      const remote = remotes.find(r => r[1] === 'upstream') || remotes.find(r => r[1] === 'origin');
      if (!remote?.[2]) return null;
      [, remoteName, url] = remote;
      try {
        await execFileAsync('git', ['show-ref', '--verify', '--quiet', `refs/remotes/${remoteName}/main`], { cwd: dir });
        branch = 'main';
      } catch {
        branch = 'master';
      }
    } catch (error) {
      if (error.code !== 'ENOENT') return null;
      // No git executable: read the remotes and refs straight from the repository files.
      const found = await readRemoteFromGitDir(dir);
      if (!found) return null;
      ({ remoteName, url, branch } = found);
    }
    url = url.replace(/^git@github\.com:/, 'https://github.com/');
    url = url.replace(/\.git$/, '');
    if (!url.includes('github.com')) return null;
    return `https://www.draftview.app/edit?url=${url}/blob/${branch}/docs`;
  } catch { return null; }
}

export function getAllPageIds(config) {
  const ids = [];
  for (const group of (config.sidebar || [])) ids.push(...collectIds([group]));
  return ids;
}

export function getOpenAPIConfig(config) {
  if (!config.openapi) return null;
  if (typeof config.openapi === 'string') {
    return { spec: config.openapi, overlay: null };
  }
  return { spec: config.openapi.spec || null, overlay: config.openapi.overlay || null };
}

export function getVersionConfig(config) {
  if (!config.versions || !config.versions.list || !config.versions.list.length) return null;
  return config.versions;
}

export async function gitReadFile(branch, filePath, dir) {
  return readFileAtRef(dir, branch, filePath);
}

/**
 * Navigation of a version branch: { sidebar, tabs }. `sidebar` is always the flat list of
 * groups (derived from the tabs when the branch uses them); `tabs` is null for plain sidebars.
 */
export async function getVersionNavigation(branch, dir) {
  const empty = { sidebar: [], tabs: null };
  const raw = await gitReadFile(branch, 'docslit.json', dir);
  if (!raw) return empty;
  try {
    const config = JSON.parse(raw);
    const needsExpand = hasAutogenerate(config.sidebar) || hasTabAutogenerate(config.tabs);
    let source = null;
    if (needsExpand) {
      // Expand against the branch's git tree (docs/ at that ref).
      const files = (await listFilesAtRef(dir, branch))
        .filter((f) => f.startsWith('docs/')).map((f) => f.slice('docs/'.length));
      source = createFileListSource(files, (rel) => gitReadFile(branch, `docs/${rel}`, dir));
    }
    let sidebar = config.sidebar || [];
    if (hasAutogenerate(sidebar)) {
      const expanded = await expandSidebarValue(sidebar, source, { siteName: config.name, warn: warnOnce });
      sidebar = Array.isArray(expanded) ? expanded : [];
    }
    if (Array.isArray(config.tabs) && config.tabs.length) {
      let tabs = config.tabs;
      if (hasTabAutogenerate(tabs)) tabs = await expandTabsValue(tabs, source, { siteName: config.name, warn: warnOnce });
      const applied = applyNavigation({ ...config, sidebar, tabs }, { warn: warnOnce });
      return { sidebar: applied.sidebar || [], tabs: applied.tabs || null };
    }
    return { sidebar: Array.isArray(sidebar) ? sidebar : [], tabs: null };
  } catch {
    return empty;
  }
}

export async function getVersionSidebar(branch, dir) {
  return (await getVersionNavigation(branch, dir)).sidebar;
}

export async function getChangedDocs(defaultBranch, versionBranch, dir) {
  const files = await changedFiles(dir, defaultBranch, versionBranch, ['docs']);
  const changed = [];
  for (const filepath of files || []) {
    if (!filepath.startsWith('docs/') || !filepath.endsWith('.md')) continue;
    // docs/<id>.agent.md is a rendition of page <id>
    const id = filepath.replace(/^docs\//, '').replace(/\.md$/, '').replace(/\.agent$/, '');
    if (!changed.includes(id)) changed.push(id);
  }
  return changed;
}

export function hashAnnouncementMessage(message) {
  let h = 5381;
  for (let i = 0; i < message.length; i++) {
    h = ((h << 5) + h + message.charCodeAt(i)) >>> 0;
  }
  return h.toString(36);
}

function normalizeAnnouncement(announcement) {
  return {
    message: announcement.message,
    type: announcement.type || 'neutral',
    dismissible: announcement.dismissible !== false,
  };
}

/** Resolve site-wide announcement (version list entry overrides config-level). */
export function getAnnouncement(config, currentVersion = null, versionConfig = null) {
  const vc = versionConfig || config?.versions;
  if (currentVersion && vc?.list) {
    const entry = vc.list.find(v => v.version === currentVersion);
    if (entry?.announcement?.message) return normalizeAnnouncement(entry.announcement);
  }
  if (config?.announcement?.message) return normalizeAnnouncement(config.announcement);
  return null;
}
