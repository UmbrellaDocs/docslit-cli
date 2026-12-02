import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from './fsx.js';
import os from 'os';
import path from 'path';
import { execFile } from 'child_process';
import { stripVTControlCharacters } from 'util';
import { fileURLToPath } from 'url';
import { prepareCompatProject, syncDir, assertSafeCacheDir, COMPAT_SUBDIR } from './compat.js';

const BIN = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../bin/docslit.js');
const run = (args, cwd) => new Promise((resolve) => execFile('node', [BIN, ...args], { cwd, timeout: 90000 }, (err, stdout, stderr) => resolve({ code: err ? err.code : 0, stdout: stripVTControlCharacters(stdout), stderr: stripVTControlCharacters(stderr) })));

async function makeMintlify(dir) {
  await fs.outputJson(path.join(dir, 'docs.json'), {
    name: 'Acme',
    navigation: [{ group: 'Start', pages: ['index', 'guide/setup'] }],
  });
  await fs.outputFile(path.join(dir, 'index.mdx'), '---\ntitle: Home\n---\n\n<Note>Careful here</Note>\n\n<Card title="Go" href="/guide/setup">Card body</Card>\n');
  await fs.outputFile(path.join(dir, 'guide/setup.mdx'), '---\ntitle: Setup\n---\n\nimport Hello from "/snippets/hello.mdx";\n\n![x](/images/a.png)\n\n<Hello />\n');
  await fs.outputFile(path.join(dir, 'AGENTS.md'), '# Agents\n');
  await fs.outputFile(path.join(dir, 'snippets/hello.mdx'), 'Hello from snippet\n');
  await fs.outputFile(path.join(dir, 'images/a.png'), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3]));
}

describe('Mintlify compatibility mode', () => {
  let dir;
  beforeEach(async () => { dir = await fs.mkdtemp(path.join(os.tmpdir(), 'docslit-compat-')); });
  afterEach(() => fs.remove(dir));

  it('returns null with a docslit.json or for a non-Mintlify folder', async () => {
    await makeMintlify(dir);
    await fs.outputJson(path.join(dir, 'docslit.json'), { name: 'x', sidebar: [] });
    expect(await prepareCompatProject(dir, { log: () => {} })).toBeNull();
    const other = await fs.mkdtemp(path.join(os.tmpdir(), 'docslit-compat-other-'));
    try {
      await fs.outputFile(path.join(other, 'docs/index.md'), '# Hi\n');
      expect(await prepareCompatProject(other, { log: () => {} })).toBeNull();
    } finally { await fs.remove(other); }
  });

  it('converts into the cache dir and drops removed pages on re-run', async () => {
    await makeMintlify(dir);
    const logs = [];
    const c = await prepareCompatProject(dir, { log: (m) => logs.push(m) });
    expect(c.dir).toBe(path.join(dir, 'node_modules/.cache/docslit/mintlify'));
    expect(c.source).toBe(dir);
    expect(await fs.pathExists(path.join(c.dir, 'docslit.json'))).toBe(true);
    expect(await fs.pathExists(path.join(c.dir, 'docs/guide/setup.md'))).toBe(true);
    expect(await fs.pathExists(path.join(c.dir, 'docs/AGENTS.md'))).toBe(false);
    expect(logs).toHaveLength(1);
    await fs.remove(path.join(dir, 'guide/setup.mdx'));
    await fs.outputJson(path.join(dir, 'docs.json'), { name: 'Acme', navigation: [{ group: 'Start', pages: ['index'] }] });
    const c2 = await prepareCompatProject(dir, { log: () => {} });
    expect(await fs.pathExists(path.join(c2.dir, 'docs/guide/setup.md'))).toBe(false);
  });

  it('docslit build works and writes dist under the original folder', async () => {
    await makeMintlify(dir);
    const r = await run(['build'], dir);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('Mintlify project detected');
    expect(r.stdout).toMatch(/Output: .*dist\//);
    expect(r.stdout).not.toContain('../');
    expect(r.stdout).toContain('npx serve dist');
    const index = await fs.readFile(path.join(dir, 'dist/index.html'), 'utf8');
    const setup = await fs.readFile(path.join(dir, 'dist/guide/setup.html'), 'utf8');
    expect(index).toMatch(/<wc-(callout|note)/);
    expect(index).toContain('<wc-card');
    expect(setup).toContain('Hello from snippet');
    const imgs = (await fs.readdir(path.join(dir, 'dist'), { recursive: true })).filter((f) => f.endsWith('a.png'));
    expect(imgs.length).toBeGreaterThan(0);
  });

  it('--no-compat fails with the usual error', async () => {
    await makeMintlify(dir);
    const r = await run(['build', '--no-compat'], dir);
    expect(r.code).not.toBe(0);
    expect(r.stderr).toContain('docslit.json not found');
    expect(await fs.pathExists(path.join(dir, 'dist'))).toBe(false);
  });

  it('syncDir copies added and changed files and deletes removed ones', async () => {
    const a = path.join(dir, 'a'); const b = path.join(dir, 'b');
    await fs.outputFile(path.join(a, 'keep.md'), 'same');
    await fs.outputFile(path.join(a, 'new/page.md'), 'new');
    await fs.outputFile(path.join(a, 'edit.md'), 'v2');
    await fs.outputFile(path.join(b, 'keep.md'), 'same');
    await fs.outputFile(path.join(b, 'edit.md'), 'v1');
    await fs.outputFile(path.join(b, 'gone/old.md'), 'old');
    const before = (await fs.stat(path.join(b, 'keep.md'))).mtimeMs;
    const r = await syncDir(a, b);
    expect(r).toEqual({ added: [path.join('new', 'page.md')], changed: ['edit.md'], removed: [path.join('gone', 'old.md')] });
    expect(await fs.readFile(path.join(b, 'edit.md'), 'utf8')).toBe('v2');
    expect(await fs.pathExists(path.join(b, 'gone/old.md'))).toBe(false);
    expect((await fs.stat(path.join(b, 'keep.md'))).mtimeMs).toBe(before);
  });

  it('refuses a cache path that goes through a symlink', async () => {
    const outside = await fs.mkdtemp(path.join(os.tmpdir(), 'docslit-compat-outside-'));
    try {
      await fs.outputFile(path.join(outside, '.cache/docslit/mintlify/keep.txt'), 'keep');
      await fs.symlink(outside, path.join(dir, 'node_modules'));
      await expect(assertSafeCacheDir(dir, path.join(dir, COMPAT_SUBDIR))).rejects.toThrow(/symbolic link/);
      expect(await fs.pathExists(path.join(outside, '.cache/docslit/mintlify/keep.txt'))).toBe(true);
    } finally { await fs.remove(outside); }
    await fs.remove(path.join(dir, 'node_modules'));
    await expect(assertSafeCacheDir(dir, path.join(dir, COMPAT_SUBDIR))).resolves.toBeUndefined();
  });

  it('never copies files from outside the project into the conversion', async () => {
    const site = path.join(dir, 'site');
    await makeMintlify(site);
    await fs.outputFile(path.join(dir, 'secret.txt'), 'TOPSECRET-config');
    await fs.outputFile(path.join(dir, 'secret.png'), 'TOPSECRET-image');
    await fs.outputFile(path.join(dir, 'secret.mdx'), 'TOPSECRET-snippet');
    await fs.outputFile(path.join(dir, 'code.sh'), 'echo TOPSECRET-code');
    const cfg = await fs.readJson(path.join(site, 'docs.json'));
    await fs.outputJson(path.join(site, 'docs.json'), { ...cfg, logo: '../secret.txt', favicon: '../secret.png' });
    await fs.outputFile(path.join(site, 'index.mdx'), '---\ntitle: Home\n---\n\nimport S from "../secret.mdx";\n\n![a](../secret.png)\n\n<Code src="../code.sh" />\n\n<S />\n');
    const compat = await prepareCompatProject(site, { log: () => {} });
    const files = [];
    const walk = async (d) => { for (const e of await fs.readdir(d, { withFileTypes: true })) { const f = path.join(d, e.name); if (e.isDirectory()) await walk(f); else files.push(f); } };
    await walk(compat.dir);
    for (const f of files) expect(await fs.readFile(f, 'utf8'), f).not.toContain('TOPSECRET');
  });
});
