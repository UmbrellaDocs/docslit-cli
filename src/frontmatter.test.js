// Invalid frontmatter is reported as a normal error, never a crash.
import { describe, it, expect, afterAll, beforeAll } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from './fsx.js';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseFrontmatter, FrontmatterError, splitFrontmatter } from './frontmatter.js';

const execFileAsync = promisify(execFile);
const cli = fileURLToPath(new URL('../bin/docslit.js', import.meta.url));
const COLON = '---\ntitle: A\ndescription: Notes for 0.3: agent skills and more.\n---\n\n# A\n\nText.\n';

const parseError = (raw) => { try { parseFrontmatter(raw); } catch (e) { return e; } return null; };

describe('parseFrontmatter errors', () => {
  it('names the line and suggests quoting a value that contains ": "', () => {
    const e = parseError(COLON);
    expect(e).toBeInstanceOf(FrontmatterError);
    expect(e.line).toBe(3);
    expect(e.message).toBe('Invalid frontmatter on line 3: the value of "description" contains ": " and is not quoted');
    expect(e.fix).toBe('Quote the value: description: "Notes for 0.3: agent skills and more."');
  });

  it('reports other YAML errors with their file line', () => {
    const e = parseError('---\ntitle: A\n  bad: indent\n x\n---\n\n# A\n');
    expect(e).toBeInstanceOf(FrontmatterError);
    expect(e.message).toMatch(/^Invalid frontmatter on line \d: /);
    expect(e.fix).toContain('key: value');
  });

  it('rejects frontmatter that is not a mapping', () => {
    expect(parseError('---\n- a\n- b\n---\n\nx').message).toContain('must be a YAML mapping');
  });

  it('a quoted value with ": " parses', () => {
    expect(parseFrontmatter('---\ndescription: "a: b"\n---\nx').data.description).toBe('a: b');
  });

  it('splitFrontmatter separates the body without parsing', () => {
    expect(splitFrontmatter(COLON).content).toBe('\n# A\n\nText.\n');
  });

  it('withFile prefixes the path once', () => {
    const e = parseError(COLON).withFile('docs/a.md');
    expect(e.message).toMatch(/^docs\/a\.md: Invalid frontmatter on line 3/);
    expect(e.withFile('docs/b.md')).toBe(e);
  });
});

describe('commands on a page with invalid frontmatter', () => {
  let dir;
  const run = async (...args) => {
    try {
      const { stdout, stderr } = await execFileAsync(process.execPath, [cli, ...args], { cwd: dir, timeout: 120000 });
      return { code: 0, out: stdout + stderr };
    } catch (e) {
      return { code: e.code, out: (e.stdout || '') + (e.stderr || '') };
    }
  };

  beforeAll(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'docslit-badfm-'));
    await fs.outputJson(path.join(dir, 'docslit.json'), { name: 'B', sidebar: [{ group: 'G', pages: ['a', 'b'] }] });
    await fs.outputFile(path.join(dir, 'docs/a.md'), COLON);
    await fs.outputFile(path.join(dir, 'docs/b.md'), '---\ntitle: B\ndescription: A fine description, long enough for the linter.\n---\n\n# B\n\nSee [missing](nope).\n');
  });
  afterAll(async () => { if (dir) await fs.remove(dir); });

  it('validate reports an error on the file and still checks the others', async () => {
    const { code, out } = await run('validate', '--format', 'json');
    expect(code).toBe(1);
    const issues = JSON.parse(out.slice(out.indexOf('{'))).issues;
    expect(issues).toContainEqual(expect.objectContaining({ level: 'error', code: 'frontmatter-invalid', file: 'docs/a.md', line: 3 }));
    expect(issues.some((i) => i.file === 'docs/b.md' && /nope/.test(i.message))).toBe(true);
    expect(out).not.toMatch(/\n\s+at /);
  });

  it('lint reports an error instead of passing the page', async () => {
    const { code, out } = await run('lint', '--format', 'json');
    expect(code).toBe(1);
    expect(JSON.parse(out.slice(out.indexOf('{'))).issues).toContainEqual(expect.objectContaining({ level: 'error', code: 'frontmatter-invalid', file: 'docs/a.md', line: 3 }));
  });

  it('build stops with the file, the line and the fix, without a stack trace', async () => {
    const { code, out } = await run('build', '--no-og-images');
    expect(code).toBe(1);
    expect(out).toContain('✗ docs/a.md: Invalid frontmatter on line 3');
    expect(out).toContain('Quote the value: description: "Notes for 0.3: agent skills and more."');
    expect(out).not.toMatch(/\n\s+at /);
  });
});
