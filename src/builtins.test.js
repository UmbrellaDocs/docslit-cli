// Tests for the in-repo replacements of express, ws, chokidar, fs-extra, picocolors and isomorphic-git.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { once } from 'node:events';
import { createServer, request } from 'node:http';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { accepts, attachLiveReload, createApp, serveStatic } from './dev-server.js';
import { watchPaths } from './watch.js';
import fsx from './fsx.js';
import git from './test-fixtures/git.js';
import { changedFiles, lastCommitTimes, listFilesAtRef, readFileAtRef } from './git.js';
import { getChangedDocs, getVersionNavigation, gitReadFile } from './config.js';

let dir;
beforeEach(async () => { dir = await mkdtemp(path.join(os.tmpdir(), 'docslit-builtins-')); });
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

async function listen(app, setup) {
  const server = createServer(app);
  setup?.(server);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return { server, base: `http://127.0.0.1:${server.address().port}` };
}

/** Raw request so the path reaches the server without URL normalisation by the client. */
function rawGet(base, rawPath) {
  const { hostname, port } = new URL(base);
  return new Promise((resolve, reject) => {
    const req = request({ hostname, port, path: rawPath }, (res) => {
      let body = '';
      res.on('data', (c) => { body += c; });
      res.on('end', () => resolve({ status: res.statusCode, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

describe('dev-server router', () => {
  it('routes params, wildcards, regexes and prefixes', async () => {
    const app = createApp();
    app.get('/api/page/:id', (req, res) => res.json(req.params));
    app.get('/api/all/{*path}', (req, res) => res.json(req.params));
    app.get(/\.md$/, (req, res) => res.type('text/markdown').send(req.path));
    app.use('/mounted', (req, res) => res.send(`mounted:${req.path}`));
    app.get('/boom', () => { throw new Error('kaboom'); });
    const { server, base } = await listen(app);
    try {
      expect(await (await fetch(`${base}/api/page/hello%20world`)).json()).toEqual({ id: 'hello world' });
      expect(await (await fetch(`${base}/api/all/a/b/c`)).json()).toEqual({ path: 'a/b/c' });
      expect(await (await fetch(`${base}/api/all`)).json()).toEqual({ path: '' });
      const md = await fetch(`${base}/guide/intro.md`);
      expect(md.headers.get('content-type')).toBe('text/markdown; charset=utf-8');
      expect(await md.text()).toBe('/guide/intro.md');
      expect(await (await fetch(`${base}/mounted/x/y`)).text()).toBe('mounted:/x/y');
      expect((await fetch(`${base}/nothing-here`)).status).toBe(404);
      const boom = await fetch(`${base}/boom`);
      expect(boom.status).toBe(500);
      expect(await boom.text()).toBe('kaboom');
    } finally {
      server.close();
    }
  });

  it('serves static files without escaping the root', async () => {
    await mkdir(path.join(dir, 'public'));
    await writeFile(path.join(dir, 'public', 'app.js'), 'export {}');
    await writeFile(path.join(dir, 'secret.txt'), 'top secret');
    const app = createApp();
    app.use('/static', serveStatic(path.join(dir, 'public')));
    const { server, base } = await listen(app);
    try {
      const ok = await fetch(`${base}/static/app.js`);
      expect(ok.headers.get('content-type')).toBe('text/javascript; charset=utf-8');
      expect(await ok.text()).toBe('export {}');
      for (const p of ['/static/../secret.txt', '/static/%2e%2e/secret.txt', '/static/..%2fsecret.txt',
        '/static/%2e%2e%5csecret.txt', '/static/app.js%00.txt', '/static/%E0%A4%A']) {
        const res = await rawGet(base, p);
        expect(res.status, p).toBe(404);
        expect(res.body, p).not.toContain('top secret');
      }
    } finally {
      server.close();
    }
  });

  it('parses Accept headers like express for markdown negotiation', () => {
    expect(accepts(undefined, 'text/markdown')).toBe(true);
    expect(accepts('text/markdown', 'text/markdown')).toBe(true);
    expect(accepts('text/markdown', 'text/html')).toBe(false);
    expect(accepts('text/html,*/*;q=0.8', 'text/markdown')).toBe(true);
    expect(accepts('text/*', 'text/markdown')).toBe(true);
    expect(accepts('text/markdown;q=0, text/html', 'text/markdown')).toBe(false);
  });
});

describe('live reload WebSocket', () => {
  it('delivers broadcasts to browser-style WebSocket clients and survives disconnects', async () => {
    let live;
    const { server, base } = await listen(createApp(), (s) => { live = attachLiveReload(s); });
    const url = base.replace('http', 'ws');
    try {
      const a = new WebSocket(url);
      const b = new WebSocket(url);
      await Promise.all([once(a, 'open'), once(b, 'open')]);
      const got = new Promise((resolve) => a.addEventListener('message', (e) => resolve(JSON.parse(e.data))));
      b.close();
      await once(b, 'close');
      live.broadcast({ type: 'reload', big: 'x'.repeat(70000) });
      expect(await got).toEqual({ type: 'reload', big: 'x'.repeat(70000) });
      a.close();
      await once(a, 'close');
      expect(live.clients.size).toBe(0);
    } finally {
      server.close();
    }
  });

  it('rejects non-WebSocket upgrades', async () => {
    const { server, base } = await listen(createApp(), (s) => attachLiveReload(s));
    try {
      const { hostname, port } = new URL(base);
      const status = await new Promise((resolve) => {
        const req = request({ hostname, port, headers: { Connection: 'Upgrade', Upgrade: 'h2c' } });
        req.on('response', (res) => resolve(res.statusCode));
        req.on('upgrade', () => resolve(101));
        req.end();
      });
      expect(status).toBe(400);
    } finally {
      server.close();
    }
  });
});

describe('watchPaths', () => {
  const settle = () => new Promise((r) => setTimeout(r, 250));

  it('reports nested, renamed-over and late-created paths once per change', async () => {
    await mkdir(path.join(dir, 'docs'));
    await writeFile(path.join(dir, 'docslit.json'), '{}');
    const seen = [];
    const watcher = watchPaths([
      path.join(dir, 'docs'), path.join(dir, 'docslit.json'), path.join(dir, 'components'),
    ], (f) => seen.push(path.relative(dir, f).split(path.sep).join('/')));
    try {
      await settle();
      await mkdir(path.join(dir, 'docs', 'deep', 'er'), { recursive: true });
      await settle();
      await writeFile(path.join(dir, 'docs', 'deep', 'er', 'page.md'), '# hi');
      await settle();
      // Atomic save: write elsewhere, rename over the watched file.
      await writeFile(path.join(dir, 'docslit.json.tmp'), '{"a":1}');
      await rename(path.join(dir, 'docslit.json.tmp'), path.join(dir, 'docslit.json'));
      await settle();
      await writeFile(path.join(dir, 'unrelated.txt'), 'x');
      await settle();
      await mkdir(path.join(dir, 'components'));
      await settle();
      await writeFile(path.join(dir, 'components', 'card.js'), 'x');
      await settle();
    } finally {
      watcher.close();
    }
    expect(seen).toContain('docs/deep/er/page.md');
    expect(seen.filter((f) => f === 'docslit.json')).toHaveLength(1);
    expect(seen).toContain('components/card.js');
    expect(seen).not.toContain('unrelated.txt');
    expect(seen).not.toContain('docslit.json.tmp');
  });

  it('reports handler errors instead of crashing', async () => {
    await mkdir(path.join(dir, 'docs'));
    const errors = [];
    const watcher = watchPaths([path.join(dir, 'docs')], async () => { throw new Error('handler failed'); }, {
      onError: (e) => errors.push(e.message),
    });
    try {
      await settle();
      await writeFile(path.join(dir, 'docs', 'a.md'), 'x');
      await settle();
    } finally {
      watcher.close();
    }
    expect(errors).toContain('handler failed');
  });
});

describe('fsx', () => {
  it('covers the fs-extra helpers DocsLit uses', async () => {
    const nested = path.join(dir, 'a', 'b', 'c.json');
    await fsx.outputJson(nested, { ok: true }, { spaces: 2 });
    expect(await readFile(nested, 'utf8')).toBe('{\n  "ok": true\n}\n');
    expect(await fsx.readJson(nested)).toEqual({ ok: true });
    expect(fsx.readJsonSync(nested)).toEqual({ ok: true });
    await fsx.copy(path.join(dir, 'a'), path.join(dir, 'copy'));
    expect(await fsx.pathExists(path.join(dir, 'copy', 'b', 'c.json'))).toBe(true);
    expect(fsx.pathExistsSync(path.join(dir, 'copy', 'b', 'c.json'))).toBe(true);
    await fsx.outputFile(path.join(dir, 'copy', 'b', 'c.json'), 'changed');
    await fsx.copy(path.join(dir, 'copy', 'b', 'c.json'), nested);
    expect(await readFile(nested, 'utf8')).toBe('changed');
    await fsx.remove(path.join(dir, 'a'));
    await fsx.remove(path.join(dir, 'does-not-exist'));
    expect(await fsx.pathExists(path.join(dir, 'a'))).toBe(false);
  });
});

describe('term-colors', () => {
  const load = (env) => execFileSync(process.execPath, ['--input-type=module', '-e',
    `import pc from ${JSON.stringify(new URL('./term-colors.js', import.meta.url).href)};`
    + `process.stdout.write(JSON.stringify(pc.dim('a ' + pc.bold('b') + ' c')));`,
  ], { env: { PATH: process.env.PATH, ...env }, encoding: 'utf8' });

  it('honours NO_COLOR and FORCE_COLOR, and re-opens outer styles after nested ones', () => {
    expect(JSON.parse(load({ NO_COLOR: '1', FORCE_COLOR: '1' }))).toBe('a b c');
    expect(JSON.parse(load({ FORCE_COLOR: '1' })))
      .toBe('\x1b[2ma \x1b[1mb\x1b[22m\x1b[2m c\x1b[22m');
  });
});

describe('git via the git executable', () => {
  async function repo() {
    git.init({ dir, defaultBranch: 'main' });
    await mkdir(path.join(dir, 'docs', 'guide'), { recursive: true });
    await writeFile(path.join(dir, 'docslit.json'), JSON.stringify({ name: 'T', sidebar: [{ group: 'Docs', autogenerate: { directory: '.' } }] }));
    await writeFile(path.join(dir, 'docs', 'intro.md'), '# Intro');
    await writeFile(path.join(dir, 'docs', 'guide', 'setup.md'), '# Setup ünïcode');
    git.add({ dir, filepath: '.' });
    git.commit({ dir, message: 'main', author: { timestamp: 1577836800 } });
    git.branch({ dir, ref: 'v1', checkout: true });
    await writeFile(path.join(dir, 'docs', 'guide', 'setup.md'), '# Setup v1');
    await writeFile(path.join(dir, 'docs', 'old.md'), '# Old');
    await writeFile(path.join(dir, 'docs', 'old.agent.md'), '# Old (agent)');
    git.add({ dir, filepath: '.' });
    git.commit({ dir, message: 'v1', author: { timestamp: 1580515200 } });
    git.checkout({ dir, ref: 'main' });
  }

  it('reads files, trees and diffs at a ref', async () => {
    await repo();
    expect(await readFileAtRef(dir, 'main', 'docs/guide/setup.md')).toBe('# Setup ünïcode');
    expect(await gitReadFile('v1', 'docs\\guide\\setup.md'.replace(/\\/g, path.sep), dir)).toBe('# Setup v1');
    expect(await readFileAtRef(dir, 'v1', 'docs/missing.md')).toBeNull();
    expect(await readFileAtRef(dir, 'no-such-branch', 'docs/intro.md')).toBeNull();
    expect(await readFileAtRef(dir, '--output=/tmp/x', 'docs/intro.md')).toBeNull();
    expect(await readFileAtRef(dir, 'main', '../outside.md')).toBeNull();
    expect((await listFilesAtRef(dir, 'v1')).sort()).toEqual([
      'docs/guide/setup.md', 'docs/intro.md', 'docs/old.agent.md', 'docs/old.md', 'docslit.json',
    ]);
    expect((await changedFiles(dir, 'main', 'v1')).sort()).toEqual(['docs/guide/setup.md', 'docs/old.agent.md', 'docs/old.md']);
    expect((await getChangedDocs('main', 'v1', dir)).sort()).toEqual(['guide/setup', 'old']);
    expect(await getChangedDocs('main', 'missing', dir)).toEqual([]);
  });

  it('expands an autogenerated sidebar from a version branch', async () => {
    await repo();
    const nav = await getVersionNavigation('v1', dir);
    const ids = JSON.stringify(nav.sidebar);
    expect(ids).toContain('old');
    expect(ids).toContain('guide/setup');
  });

  it('collects last commit times in one pass, relative to a subdirectory', async () => {
    await repo();
    const times = await lastCommitTimes(dir);
    expect(times.get('docs/intro.md')).toBe(1577836800);
    expect(times.has('docs/old.md')).toBe(false);
    const sub = await lastCommitTimes(path.join(dir, 'docs'));
    expect(sub.get('guide/setup.md')).toBe(1577836800);
    expect(await lastCommitTimes(os.tmpdir())).toBeNull();
  });
});

describe('published npm-shrinkwrap.json', () => {
  it('contains every production package from package-lock.json and no dev-only ones', async () => {
    const { productionShrinkwrap } = await import('../scripts/shrinkwrap.js');
    const root = path.resolve(import.meta.dirname, '..');
    const lock = JSON.parse(await readFile(path.join(root, 'package-lock.json'), 'utf8'));
    const pkg = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
    const wrap = productionShrinkwrap(lock);
    const entries = Object.entries(wrap.packages).filter(([k]) => k);
    expect(entries.some(([, e]) => e.dev)).toBe(false);
    expect(wrap.packages[''].devDependencies).toBeUndefined();
    for (const name of [...Object.keys(pkg.dependencies), ...Object.keys(pkg.optionalDependencies || {})]) {
      expect(wrap.packages[`node_modules/${name}`]?.version, name).toBe(pkg.dependencies?.[name] ?? pkg.optionalDependencies[name]);
    }
    for (const name of Object.keys(pkg.devDependencies)) {
      expect(wrap.packages[`node_modules/${name}`], name).toBeUndefined();
    }
    const prodInLock = Object.entries(lock.packages).filter(([k, e]) => k && !e.dev).length;
    expect(entries).toHaveLength(prodInLock);
    expect(pkg.files).toContain('npm-shrinkwrap.json');
  });
});
