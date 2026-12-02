/**
 * Agent skills published by a project: skills/<name>/SKILL.md (the Agent Skills format),
 * plus a generated site skill (skill.md). Output goes to .well-known/agent-skills/ with a
 * discovery index and a legacy .well-known/skills/ copy.
 */
import fs from 'fs/promises';
import path from 'path';
import { createHash } from 'crypto';
import * as yaml from 'js-yaml';
import pc from './term-colors.js';
import { ensureDir, writeFileIfChanged } from './fs-helpers.js';
import { getAgentBaseUrl, getMarkdownUrl, getLlmsTxtUrl } from './agent-docs.js';
import { slugify } from './navigation.js';

export const SKILL_MAX_BYTES = 1024 * 1024;
const NAME_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const FRONTMATTER = /^---\n([\s\S]*?)\n---(?:\n|$)/;

export function skillsEnabled(config) {
  return config?.agents?.skills !== false;
}

/** Parse one SKILL.md buffer. Returns { skill } or { issue } (a message string). */
export function parseSkill(dirName, buf) {
  if (buf.length > SKILL_MAX_BYTES) return { issue: `Skill "${dirName}" is over 1 MiB` };
  const m = buf.toString('utf8').replace(/^﻿/, '').replace(/\r\n/g, '\n').match(FRONTMATTER);
  if (!m) return { issue: `Skill "${dirName}" has no YAML frontmatter with name and description` };
  let data;
  try { data = yaml.load(m[1]); } catch (e) { return { issue: `Skill "${dirName}" has invalid YAML frontmatter: ${e.reason || e.message}` }; }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return { issue: `Skill "${dirName}" has invalid YAML frontmatter` };
  const { name, description } = data;
  if (typeof name !== 'string' || !name) return { issue: `Skill "${dirName}" is missing a name` };
  if (name.length > 64 || !NAME_RE.test(name)) return { issue: `Skill "${dirName}" has an invalid name "${name}" (use 1-64 lowercase letters, digits and single hyphens)` };
  if (name !== dirName) return { issue: `Skill name "${name}" does not match its directory "${dirName}"` };
  if (typeof description !== 'string' || !description.trim()) return { issue: `Skill "${dirName}" is missing a description` };
  if (description.length > 1024) return { issue: `Skill "${dirName}" has a description over 1024 characters` };
  return { skill: { name, description, bytes: buf, digest: sha256(buf), dir: dirName } };
}

export function sha256(buf) {
  return 'sha256:' + createHash('sha256').update(buf).digest('hex');
}

/** Discover skills/<dir>/SKILL.md. Invalid skills are skipped and reported as issues. */
export async function collectSiteSkills(cwd) {
  const skills = [];
  const issues = [];
  const root = path.join(cwd, 'skills');
  let entries;
  try { entries = await fs.readdir(root, { withFileTypes: true }); } catch { return { skills, issues }; }
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const e of entries) {
    if (!e.isDirectory() || e.name.startsWith('.')) continue;
    const rel = path.join('skills', e.name);
    let files;
    try { files = await fs.readdir(path.join(root, e.name)); } catch { continue; }
    if (!files.includes('SKILL.md')) {
      const wrongCase = files.find((f) => f.toLowerCase() === 'skill.md');
      if (wrongCase) issues.push({ file: path.join(rel, wrongCase), message: `Skill file must be named exactly SKILL.md (found ${wrongCase})` });
      continue;
    }
    const file = path.join(rel, 'SKILL.md');
    const buf = await fs.readFile(path.join(cwd, file));
    const { skill, issue } = parseSkill(e.name, buf);
    if (issue) issues.push({ file, message: issue });
    else skills.push(skill);
  }
  return { skills, issues };
}

export function siteSkillName(config) {
  const slug = slugify(config.name || '').slice(0, 58).replace(/-+$/, '');
  if (!slug) return 'docs';
  return slug === 'docs' || slug.endsWith('-docs') ? slug : `${slug}-docs`;
}

export const SKILLS_INDEX_PATH = '/.well-known/agent-skills/index.json';
export const SKILL_MD_PATH = '/skill.md';

function skillUrl(config, name) {
  return `${getAgentBaseUrl(config)}/.well-known/agent-skills/${name}/SKILL.md`;
}

/** The generated site skill: how an agent should read these docs. */
export function buildSiteSkillMarkdown(config, skills, { changesMd = false } = {}) {
  const siteName = config.name || 'Documentation';
  const base = getAgentBaseUrl(config);
  const lines = [
    '---',
    `name: ${siteSkillName(config)}`,
    `description: ${yaml.dump(`Read and search the ${siteName} documentation. Use when a task needs facts, APIs or examples from these docs.`, { lineWidth: -1 }).trim()}`,
    '---',
    '',
    `# ${siteName} documentation`,
    '',
    `1. Start from [llms.txt](${getLlmsTxtUrl(config)}). It lists every page with a one-line summary.`,
    '2. Fetch any page as Markdown by appending `.md` to its URL, or by sending `Accept: text/markdown`.',
    `3. Use [sitemap.md](${getMarkdownUrl(config, 'sitemap')}) to see how the pages are organized.`,
  ];
  if (changesMd) lines.push(`4. Use [changes.md](${getMarkdownUrl(config, 'changes')}) to find recently updated pages.`);
  lines.push('');
  if (config.url) {
    lines.push('## MCP server', '', 'Search and read the docs from an MCP client:', '', '```', `npx -y docslit mcp ${base}`, '```', '');
  }
  if (skills.length) {
    lines.push('## Skills from this project', '');
    for (const s of skills) lines.push(`- [${s.name}](${skillUrl(config, s.name)}): ${s.description}`);
    lines.push('');
  }
  lines.push('## Install', '', '```', `npx skills add ${base || '<site-url>'}`, '```', '');
  return lines.join('\n');
}

/**
 * Write skill.md and the discovery indexes. Returns { files, issues } where files is every
 * path written (for the output tracker).
 */
export async function writeSiteSkills({ config, cwd, outDir, incremental = false, changesMd = false }) {
  const { skills, issues } = await collectSiteSkills(cwd);
  for (const i of issues) console.log(`  ${pc.yellow('⚠')} ${i.file}  ${i.message}`);
  const siteMd = Buffer.from(buildSiteSkillMarkdown(config, skills, { changesMd }));
  const files = [];
  const write = async (rel, data) => {
    const dest = path.join(outDir, rel);
    await ensureDir(path.dirname(dest));
    await writeFileIfChanged(dest, data, incremental);
    files.push(dest);
  };

  await write('skill.md', siteMd);
  let published = skills;
  if (!skills.length) {
    const parsed = parseSkill(siteSkillName(config), siteMd);
    published = parsed.skill ? [parsed.skill] : [];
  }
  for (const s of published) {
    await write(`.well-known/agent-skills/${s.name}/SKILL.md`, s.bytes);
    await write(`.well-known/skills/${s.name}/SKILL.md`, s.bytes);
  }
  await write('.well-known/agent-skills/index.json', JSON.stringify({
    $schema: 'https://schemas.agentskills.io/discovery/0.2.0/schema.json',
    skills: published.map((s) => ({ name: s.name, type: 'skill-md', description: s.description, url: skillUrl(config, s.name), digest: s.digest })),
  }, null, 2) + '\n');
  await write('.well-known/skills/index.json', JSON.stringify({
    skills: published.map((s) => ({ name: s.name, description: s.description, files: ['SKILL.md'] })),
  }, null, 2) + '\n');
  await write('.nojekyll', '');
  console.log(`  ${pc.green('✓')} Generated skill.md + .well-known/agent-skills (${published.length} skill${published.length !== 1 ? 's' : ''})`);
  return { files, issues };
}
