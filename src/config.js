import fs from 'node:fs/promises';
import { pathExists } from './fs-helpers.js';
import path from 'path';
import nodeFs from 'node:fs';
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
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

async function getGit() {
  const mod = await import('isomorphic-git');
  return mod.default;
}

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
      const git = await getGit();
      const remotes = await git.listRemotes({ fs: nodeFs, dir });
      const remote = remotes.find(r => r.remote === 'upstream') || remotes.find(r => r.remote === 'origin');
      if (!remote?.url) return null;
      remoteName = remote.remote;
      url = remote.url;
      try {
        await git.resolveRef({ fs: nodeFs, dir, ref: 'refs/remotes/' + remoteName + '/main' });
        branch = 'main';
      } catch {
        branch = 'master';
      }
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
  try {
    const git = await getGit();
    const oid = await git.resolveRef({ fs: nodeFs, dir, ref: branch });
    const { blob } = await git.readBlob({ fs: nodeFs, dir, oid, filepath: path.posix.normalize(filePath.replace(/\\/g, '/')) });
    return new TextDecoder().decode(blob);
  } catch {
    return null;
  }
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
      const oid = await git.resolveRef({ fs: nodeFs, dir, ref: branch });
      const files = (await git.listFiles({ fs: nodeFs, dir, ref: oid }))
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
  try {
    const git = await getGit();
    await git.resolveRef({ fs: nodeFs, dir, ref: defaultBranch });
    await git.resolveRef({ fs: nodeFs, dir, ref: versionBranch });
    const changed = [];
    await git.walk({
      fs: nodeFs,
      dir,
      trees: [git.TREE({ ref: defaultBranch }), git.TREE({ ref: versionBranch })],
      map: async function(filepath, [entryA, entryB]) {
        if (!filepath.startsWith('docs/')) return;
        if (!filepath.endsWith('.md')) return;
        const oidA = entryA ? await entryA.oid() : null;
        const oidB = entryB ? await entryB.oid() : null;
        if (oidA !== oidB) {
          // docs/<id>.agent.md is a rendition of page <id>
          const id = filepath.replace(/^docs\//, '').replace(/\.md$/, '').replace(/\.agent$/, '');
          if (!changed.includes(id)) changed.push(id);
        }
      },
    });
    return changed;
  } catch {
    return [];
  }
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
