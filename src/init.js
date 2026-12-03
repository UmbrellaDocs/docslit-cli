import fs from 'node:fs/promises';
import { pathExists, ensureDir } from './fs-helpers.js';
import path from 'path';
import pc from './term-colors.js';
import { detectEditUrl } from './config.js';
import { isThemeName, isValidPalette, suggestName, allThemeIds, allPaletteIds } from './themes.js';

export async function init(args) {
  const themeIdx = args.indexOf('--theme');
  const themeArg = themeIdx >= 0 ? args[themeIdx + 1] : undefined;
  if (themeIdx >= 0) {
    const known = themeArg && (isThemeName(themeArg) || isValidPalette(themeArg));
    if (!known) {
      const near = themeArg ? suggestName(themeArg, [...allThemeIds().filter((t) => t !== 'classic'), ...allPaletteIds()]) : null;
      console.error(pc.red(`  Error: ${themeArg ? `Unknown theme "${themeArg}".${near ? ` Did you mean "${near}"?` : ''}` : '--theme needs a value.'}`));
      console.error(pc.dim(`  Themes: ${allThemeIds().filter((t) => t !== 'classic').join(', ')}; palettes: ${allPaletteIds().join(', ')}`));
      process.exit(1);
    }
  }
  const rest = args.filter((a, i) => !(i === themeIdx || (themeIdx >= 0 && i === themeIdx + 1)));
  const dirName = rest.find((a) => !a.startsWith('--')) || 'my-docs';
  const writeAgents = !args.includes('--no-agents');
  const target = path.resolve(process.cwd(), dirName);

  if (await pathExists(target)) {
    console.error(pc.red(`  Error: Directory "${dirName}" already exists.`));
    process.exit(1);
  }

  console.log(`\n  ${pc.bold('DocsLit')} — Scaffolding new project in ${pc.cyan(dirName)}/\n`);

  await ensureDir(path.join(target, 'docs'));

  // docslit.json
  const editUrl = await detectEditUrl(process.cwd());
  const config = {
    $schema: 'https://unpkg.com/docslit/schema/docslit.schema.json',
    name: dirName,
    sidebar: [
      {
        group: "Getting Started",
        pages: ["introduction", "installation", "quickstart"]
      }
    ]
  };
  if (editUrl) config.editUrl = editUrl;
  if (themeArg) config.theme = themeArg;
  await fs.writeFile(path.join(target, 'docslit.json'), JSON.stringify(config, null, 2));

  // docs/introduction.md
  await fs.writeFile(path.join(target, 'docs', 'introduction.md'), `---
title: Introduction
description: What ${dirName} is, how DocsLit turns Markdown into a docs site, and where to go next.
tag: Guide
readtime: 2 min read
updated: ${new Date().toLocaleDateString('en-US', { month: 'long', year: 'numeric' })}
---

# Introduction

Welcome to **${dirName}** docs — powered by [DocsLit](https://docslit.com).

Write standard Markdown and embed interactive web components directly as HTML tags. No imports, no config, no build step.

## How it works

<wc-steps>
<wc-step n="1" title="Write Markdown">
Create \`.md\` files in \`docs/\`. Add YAML frontmatter for title, tags, and metadata.
</wc-step>
<wc-step n="2" title="Drop in components">
Use any built-in web component tag directly in your Markdown — no imports needed.
</wc-step>
<wc-step n="3" title="Ship it">
Run \`docslit build\` to generate a static site. Deploy anywhere.
</wc-step>
</wc-steps>

## Components

<wc-callout type="info" title="50+ built-in components">
  Callouts, code blocks, steps, tabs, panels, cards, API endpoints, and more — all zero-config.
</wc-callout>

<wc-callout type="tip" title="Theme override">
  Pin any component to a specific theme with \`theme="dark"\` or \`theme="light"\` regardless of the page's current theme.
</wc-callout>

## Next steps

<wc-tiles cols="2">
<wc-tile href="installation" icon-name="package" title="Installation" description="Install DocsLit and set up your project."></wc-tile>
<wc-tile href="quickstart" icon-name="zap" title="Quick Start" description="From zero to a live docs site in 4 steps."></wc-tile>
</wc-tiles>
`);

  // docs/installation.md
  await fs.writeFile(path.join(target, 'docs', 'installation.md'), `---
title: Installation
description: Install the DocsLit CLI with npm, pnpm or npx and understand the docslit.json project config.
tag: Guide
readtime: 3 min read
---

# Installation

DocsLit is an npm CLI. Install it globally or run it directly with \`npx\` — no account, no signup required.

## Requirements

- **Node.js** \`>=22.22.0\` — check with \`node --version\`
- Any package manager: npm, pnpm, or yarn

## Install the CLI

Install globally so \`docslit\` is available anywhere:

\`\`\`bash
npm install -g docslit
\`\`\`

Or use \`pnpm\`:

\`\`\`bash
pnpm add -g docslit
\`\`\`

Or skip the install entirely and use \`npx\`:

\`\`\`bash
npx docslit@latest init my-docs
\`\`\`

Verify the install:

\`\`\`bash
docslit --version
\`\`\`

## Your project config

Running \`docslit init\` already created \`docslit.json\` for you:

\`\`\`json
{
  "name": "${dirName}",
  "sidebar": [
    {
      "group": "Getting Started",
      "pages": ["introduction", "installation", "quickstart"]
    }
  ]
}
\`\`\`

Each entry in \`pages\` maps to a file in \`docs/\`. To add a new page, create \`docs/my-page.md\` and add \`"my-page"\` to the relevant group.

## Using web components

Every page can use built-in Lit web components directly in Markdown — no imports needed:

\`\`\`markdown
<wc-callout type="tip" title="Pro Tip">
  Drop any component tag directly in your Markdown.
</wc-callout>
\`\`\`

<wc-callout type="success" title="Ready to write?">Head to the Quick Start page for a full walkthrough.</wc-callout>
`);

  // docs/quickstart.md
  await fs.writeFile(path.join(target, 'docs', 'quickstart.md'), `---
title: Quick Start
description: Go from a scaffolded project to a built static site with the dev server, page writing, the sidebar and the build command.
tag: Guide
readtime: 2 min read
---

# Quick Start

Your project is scaffolded and ready. Here's how to go from zero to a live docs site.

## 1. Start the dev server

\`\`\`bash
docslit dev
\`\`\`

Open [the local preview](http://localhost:3000). The server watches your \`docs/\` folder and hot-reloads on every save — including changes to \`docslit.json\`.

## 2. Write a page

Edit any \`.md\` file in \`docs/\` using standard Markdown. Drop in any built-in web component tag directly:

\`\`\`markdown
---
title: My Page
---

# My Page

<wc-callout type="info" title="Hello">
  This is a Lit web component — no imports needed.
</wc-callout>

<wc-steps>
<wc-step n="1" title="Step one">Do the first thing.</wc-step>
<wc-step n="2" title="Step two">Do the second thing.</wc-step>
</wc-steps>
\`\`\`

Pin any component to a specific theme with the \`theme\` attribute:

\`\`\`markdown
<wc-panel title="Always dark" theme="dark">…</wc-panel>
<wc-panel title="Always light" theme="light">…</wc-panel>
\`\`\`

## 3. Add the page to the sidebar

Open \`docslit.json\` and add the slug (filename without \`.md\`) to a group:

\`\`\`json
{
  "name": "${dirName}",
  "sidebar": [
    {
      "group": "Getting Started",
      "pages": ["introduction", "installation", "quickstart", "my-page"]
    }
  ]
}
\`\`\`

## 4. Build for production

\`\`\`bash
docslit build
\`\`\`

Outputs a static site to \`dist/\`. Deploy to GitHub Pages, Vercel, Netlify, or any static host.

Want a single file you can open without a server?

\`\`\`bash
docslit build --offline
\`\`\`

This inlines all page data into \`dist/index.html\` so it works by double-clicking the file.
`);

  // .gitignore
  await fs.writeFile(path.join(target, '.gitignore'), `node_modules/\ndist/\n`);

  console.log(`  ${pc.green('✓')} Created ${pc.cyan('docslit.json')}`);
  console.log(`  ${pc.green('✓')} Created ${pc.cyan('docs/introduction.md')}`);
  console.log(`  ${pc.green('✓')} Created ${pc.cyan('docs/installation.md')}`);
  console.log(`  ${pc.green('✓')} Created ${pc.cyan('docs/quickstart.md')}`);

  if (writeAgents) {
    const { runAgentsInit } = await import('./agents-cmd.js');
    const r = await runAgentsInit(target, { tools: [] });
    if (r.ok && (r.written.length || r.updated.length)) {
      console.log(`  ${pc.green('✓')} Created ${pc.cyan('AGENTS.md')} ${pc.dim('(instructions for AI coding tools)')}`);
    }
  }

  console.log(`  ${pc.bold('Done!')} Now run:\n`);
  console.log(`    ${pc.cyan(`cd ${dirName}`)}`);
  console.log(`    ${pc.cyan('npx docslit dev')}\n`);
  if (writeAgents) {
    console.log(`  Using an AI coding tool? Run ${pc.cyan('npx docslit agents init --tool all')} for Claude Code, Cursor, Copilot and Windsurf setup.\n`);
  }
}
