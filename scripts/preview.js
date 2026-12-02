/**
 * Component preview server — renders preview/**.md files using the actual
 * DocsLit rendering pipeline so you can visually test all 39 components
 * in dark and light mode.
 *
 * Run:  node scripts/preview.js
 * URL:  http://localhost:4000
 */

import path from 'path';
import fs from 'node:fs/promises';
import { pathExists } from '../src/fs-helpers.js';
import { fileURLToPath } from 'url';
import { createServer } from 'http';
import { createApp, serveStatic, attachLiveReload } from '../src/dev-server.js';
import { watchPaths } from '../src/watch.js';
import pc from '../src/term-colors.js';
import { parseDoc } from '../src/markdown.js';
import { renderShell } from '../src/template.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const PREVIEW_DIR = path.join(ROOT, 'preview');
const PORT = 4000;

const PREVIEW_CONFIG = {
  name: 'Preview',
  sidebar: [
    { group: 'Text & Callouts', pages: ['callouts'] },
    { group: 'Layout',          pages: ['layout'] },
    { group: 'Navigation',      pages: ['navigation'] },
    { group: 'Code',            pages: ['code'] },
    { group: 'Media & Files',   pages: ['media'] },
    { group: 'Data & API',      pages: ['data'] },
    { group: 'Content',         pages: ['content'] },
    { group: 'Utility',         pages: ['utility'] },
    { group: 'Parity',          pages: ['parity'] },
  ],
};

const app = createApp();
const server = createServer(app);
const { broadcast } = attachLiveReload(server);

// Watch both preview markdown files and component source files — any change
// triggers a browser reload so edits to components are instantly visible.
watchPaths([
  PREVIEW_DIR,
  path.join(ROOT, 'src/components'),
  path.join(ROOT, 'src/template.js'),
], (filePath) => {
  const resolved = path.resolve(filePath);
  const componentsDir = path.join(ROOT, 'src/components');
  if (!(resolved.startsWith(PREVIEW_DIR + path.sep) && resolved.endsWith('.md')) &&
      !(resolved.startsWith(componentsDir + path.sep) && resolved.endsWith('.js')) &&
      resolved !== path.join(ROOT, 'src/template.js')) return;
  const rel = path.relative(ROOT, filePath);
  console.log(`  ${pc.cyan('~')} ${rel} changed — reloading`);
  broadcast({ type: 'reload' });
});

// Serve local Lit vendor bundles (no CDN requests)
app.use('/vendor', serveStatic(path.join(ROOT, 'src/vendor')));

// API: list pages
app.get('/api/pages', (_req, res) => {
  res.json({ config: PREVIEW_CONFIG });
});

// API: serve a single preview page
app.get('/api/page/:id', async (req, res) => {
  const id = req.params.id;
  const mdPath = path.join(PREVIEW_DIR, `${id}.md`);
  if (!await pathExists(mdPath)) {
    return res.status(404).json({ error: `Preview page "${id}" not found` });
  }
  const raw = await fs.readFile(mdPath, 'utf8');
  const { meta, html } = await parseDoc(raw, {
    docsRoot: PREVIEW_DIR,
    pagePath: mdPath,
    globalAttributes: {},
  });
  res.json({ id, meta, html });
});

// Catch-all: serve the app shell
app.get('/{*path}', async (_req, res) => {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.send(await renderShell({ config: PREVIEW_CONFIG, mode: 'dev', port: PORT }));
});

server.listen(PORT, () => {
  console.log(`\n  ${pc.bold('DocsLit')} component preview\n`);
  console.log(`  ${pc.green('✓')} Ready at ${pc.cyan(`http://localhost:${PORT}`)}`);
  console.log(`  ${pc.dim('Watching src/components/ and preview/ for changes\n')}`);
});
