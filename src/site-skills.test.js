import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs-extra';
import os from 'os';
import path from 'path';
import { createHash } from 'crypto';
import { collectSiteSkills, siteSkillName, buildSiteSkillMarkdown } from './site-skills.js';

let root;
beforeEach(async () => { root = await fs.mkdtemp(path.join(os.tmpdir(), 'docslit-skills-')); });
afterEach(() => fs.remove(root));
const skill = (dir, fm, body = '# Body\n', file = 'SKILL.md') =>
  fs.outputFile(path.join(root, 'skills', dir, file), `---\n${fm}\n---\n${body}`);

describe('collectSiteSkills', () => {
  it('accepts a valid skill and digests the exact bytes', async () => {
    await skill('deploy-app', 'name: deploy-app\ndescription: Deploys the app.');
    const { skills, issues } = await collectSiteSkills(root);
    expect(issues).toEqual([]);
    expect(skills).toHaveLength(1);
    const bytes = await fs.readFile(path.join(root, 'skills/deploy-app/SKILL.md'));
    expect(skills[0].bytes.equals(bytes)).toBe(true);
    expect(skills[0].digest).toBe('sha256:' + createHash('sha256').update(bytes).digest('hex'));
  });

  it('skips a name that does not match its directory', async () => {
    await skill('one', 'name: two\ndescription: x');
    const r = await collectSiteSkills(root);
    expect(r.skills).toEqual([]);
    expect(r.issues[0].message).toContain('does not match');
  });

  it('skips invalid names, missing descriptions, bad YAML and wrong filename case', async () => {
    await skill('Bad_Name', 'name: Bad_Name\ndescription: x');
    await skill('nodesc', 'name: nodesc');
    await skill('badyaml', 'name: [oops');
    await skill('lower', 'name: lower\ndescription: x', '', 'skill.md');
    const r = await collectSiteSkills(root);
    expect(r.skills).toEqual([]);
    expect(r.issues).toHaveLength(4);
  });

  it('skips a file over 1 MiB', async () => {
    await skill('big', 'name: big\ndescription: x', 'a'.repeat(1024 * 1024));
    const r = await collectSiteSkills(root);
    expect(r.skills).toEqual([]);
    expect(r.issues[0].message).toContain('over 1 MiB');
  });

  it('returns nothing without a skills directory', async () => {
    expect(await collectSiteSkills(root)).toEqual({ skills: [], issues: [] });
  });
});

describe('site skill', () => {
  it('slugifies the site name and falls back to docs', () => {
    expect(siteSkillName({ name: 'My Cool App' })).toBe('my-cool-app-docs');
    expect(siteSkillName({})).toBe('docs');
    expect(siteSkillName({ name: 'Docs' })).toBe('docs');
    expect(siteSkillName({ name: 'My Docs' })).toBe('my-docs');
  });
  it('mentions changes.md and the MCP server only when available', () => {
    const plain = buildSiteSkillMarkdown({ name: 'X' }, []);
    expect(plain).not.toContain('changes.md');
    expect(plain).not.toContain('docslit mcp');
    const full = buildSiteSkillMarkdown({ name: 'X', url: 'https://x.dev' }, [], { changesMd: true });
    expect(full).toContain('changes.md');
    expect(full).toContain('npx -y docslit mcp https://x.dev');
  });
});
