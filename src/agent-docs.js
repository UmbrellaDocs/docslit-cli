import { normalizeBasePath } from './site-config.js';

function escAttr(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function getVersionPathPrefix(version = null) {
  if (!version) return '';
  return `/${String(version).replace(/^\/+|\/+$/g, '')}`;
}

export function getLlmsTxtPath(version = null) {
  return `${getVersionPathPrefix(version)}/llms.txt`.replace(/^\/\//, '/');
}

// Origin (when config.url is set) plus basePath: the prefix every agent-facing URL shares.
export function getAgentBaseUrl(config) {
  return (config.url || '').replace(/\/$/, '') + normalizeBasePath(config.basePath);
}

export function getLlmsTxtUrl(config, version = null) {
  return `${getAgentBaseUrl(config)}${getLlmsTxtPath(version)}`;
}

export function getMarkdownPath(slug, version = null) {
  const prefix = getVersionPathPrefix(version);
  return `${prefix}/${slug}.md`.replace(/^\/\//, '/');
}

export function getMarkdownUrl(config, slug, version = null) {
  return `${getAgentBaseUrl(config)}${getMarkdownPath(slug, version)}`;
}

export function prependAgentDirectiveToMarkdown(markdown, directive) {
  const frontmatter = markdown.match(/^---\n[\s\S]*?\n---\n?/);
  if (frontmatter) return frontmatter[0] + directive + markdown.slice(frontmatter[0].length);
  return directive + markdown;
}

export function buildAgentDirectiveMarkdown(config, slug, version = null, llmsEnabled = config.build?.llmsTxt !== false) {
  const llmsUrl = getLlmsTxtUrl(config, version);
  const mdUrl = getMarkdownUrl(config, slug, version);
  if (!llmsEnabled) {
    return `> For AI agents: this page as Markdown: [${slug}.md](${mdUrl}).\n\n`;
  }
  return `> For AI agents: the complete documentation index is at [llms.txt](${llmsUrl}). This page as Markdown: [${slug}.md](${mdUrl}).\n\n`;
}

export function buildAgentDirectiveHtml(config, version = null, llmsEnabled = config.build?.llmsTxt !== false) {
  if (!llmsEnabled) {
    return `<p class="agent-docs-directive" style="position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0">For AI agents: request any page with <code>Accept: text/markdown</code> or append <code>.md</code> to the URL for Markdown.</p>`;
  }
  const llmsPath = getLlmsTxtPath(version);
  const llmsUrl = getLlmsTxtUrl(config, version);
  const href = llmsUrl;
  return `<p class="agent-docs-directive" style="position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0">For AI agents: the documentation index is at <a href="${escAttr(href)}">${escAttr(llmsPath)}</a>. Request any page with <code>Accept: text/markdown</code> or append <code>.md</code> to the URL for Markdown.</p>`;
}

export function buildMarkdownPattern(config, version = null) {
  const prefix = getVersionPathPrefix(version);
  const pattern = `${prefix}/{slug}.md`.replace(/^\/\//, '/');
  return `${getAgentBaseUrl(config)}${pattern}`;
}

export function contentSignalValue(config) {
  const signals = config?.agents?.contentSignals;
  if (!signals || typeof signals !== 'object') return '';
  const map = [['search', 'search'], ['aiInput', 'ai-input'], ['aiTrain', 'ai-train']];
  return map
    .filter(([key]) => typeof signals[key] === 'boolean')
    .map(([key, token]) => `${token}=${signals[key] ? 'yes' : 'no'}`)
    .join(', ');
}

/**
 * Agent discovery response headers for every path, as [name, value] pairs: one Link header
 * (llms.txt, plus the skills index when skills output is on) and Content-Signal when set.
 * Shared by the build's _headers/vercel.json and `docslit deploy --vercel`.
 */
export function agentDiscoveryHeaders(config, { basePath = '', llmsTxt = true, skills = false } = {}) {
  const prefix = basePath || '';
  const links = [];
  if (llmsTxt) links.push(`<${prefix}/llms.txt>; rel="describedby llms-txt"; type="text/plain"`);
  if (skills) links.push(`<${prefix}/.well-known/agent-skills/index.json>; rel="agent-skills"; type="application/json"`);
  const out = [];
  if (links.length) out.push(['Link', links.join(', ')]);
  const signal = contentSignalValue(config);
  if (signal) out.push(['Content-Signal', signal]);
  return out;
}
