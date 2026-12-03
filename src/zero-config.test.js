import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from './fsx.js';
import os from 'os';
import path from 'path';
import { execFile } from 'child_process';
import { fileURLToPath } from 'url';
import { titleFromMarkdown } from './frontmatter.js';
import { defaultConfigFor } from './config.js';
import { runValidation } from './validate.js';

const BIN = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../bin/docslit.js');
const run = (args, cwd) => new Promise((resolve) => execFile('node', [BIN, ...args], { cwd, timeout: 60000 }, (err, stdout, stderr) => resolve({ code: err ? err.code : 0, stdout, stderr })));

describe('titleFromMarkdown', () => {
  it('ignores fenced code, strips inline Markdown, returns null without an H1', () => {
    expect(titleFromMarkdown('```sh\n# x\n```\n\n# Real\n')).toBe('Real');
    expect(titleFromMarkdown('# **Bold** _it_ `code` [link](http://a.b) #\n')).toBe('Bold it code link');
    expect(titleFromMarkdown('## Only h2\n\ntext')).toBeNull();
    expect(titleFromMarkdown('```\n# x\n```')).toBeNull();
  });
});

describe('zero-config projects', () => {
  let dir;
  beforeEach(async () => { dir = await fs.mkdtemp(path.join(os.tmpdir(), 'docslit-zc-')); });
  afterEach(() => fs.remove(dir));

  it('builds with only docs/, using the H1 as title and sidebar label', async () => {
    await fs.outputFile(path.join(dir, 'docs/index.md'), '# Welcome Home\n\nHi there.\n');
    await fs.outputFile(path.join(dir, 'docs/guide/setup.md'), '# Set Up Guide\n\nSteps.\n');
    const r = await run(['build'], dir);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('No docslit.json found');
    const html = await fs.readFile(path.join(dir, 'dist/index.html'), 'utf8').catch(() => '');
    const page = await fs.readFile(path.join(dir, 'dist/guide/setup.html'), 'utf8');
    // docs/index.md is the root page itself, not a redirect stub to /index (a loop)
    expect(html).toContain('<title>Welcome Home');
    expect(html).not.toContain('Redirecting');
    expect(page).toContain('<title>Set Up Guide');
    expect(page).toContain('Welcome Home');
    expect(html + page).toContain('guide/setup');
    const llms = await fs.readFile(path.join(dir, 'dist/llms.txt'), 'utf8');
    expect(llms).toContain('[Welcome Home]');
    expect(llms).toContain('[Set Up Guide]');
  });

  it('errors helpfully with neither docslit.json nor docs/*.md', async () => {
    const r = await run(['build'], dir);
    expect(r.code).not.toBe(0);
    expect(r.stderr).toContain('docs/ folder of .md files');
    expect(await defaultConfigFor(dir)).toBeNull();
  });

  it('validate reports no sidebar error and no title warning with an H1', async () => {
    await fs.outputFile(path.join(dir, 'docs/index.md'), '# Home\n\nHi.\n');
    const res = await runValidation(dir, {});
    const all = JSON.stringify(res);
    expect(all).not.toContain('Missing required field: \\"sidebar\\"');
    expect(all).not.toContain('docslit.json not found');
    expect(all).not.toContain('Missing frontmatter field');
  });
});
