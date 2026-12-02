import { describe, it, expect } from 'vitest';
import { contextualItems } from './contextual.js';
import { normalizeContextual, DEFAULT_CONTEXTUAL } from './navigation.js';
import { siteSkillName } from './site-skills.js';
import * as content from './components/content.js';

const ctx = {
  siteUrl: 'https://docs.example.com/base',
  pageUrl: 'https://docs.example.com/base/intro',
  markdownUrl: 'https://docs.example.com/base/intro.md',
  title: 'Intro',
  path: '/intro',
  mcpName: 'acme-docs',
};
const byId = (ids, c = ctx) => Object.fromEntries(contextualItems(ids, c).map((i) => [i.id, i]));

describe('contextual page menu app links', () => {
  it('keeps the default list unchanged', () => {
    expect(DEFAULT_CONTEXTUAL).toEqual(['copy', 'chatgpt', 'claude', 'mcp']);
    expect(normalizeContextual(undefined).options.map((o) => o.id)).toEqual(DEFAULT_CONTEXTUAL);
  });

  it('accepts the new ids in config', () => {
    const ids = ['claude-code', 'codex', 'cursor-mcp', 'vscode-mcp'];
    expect(normalizeContextual(ids).options.map((o) => o.id)).toEqual(ids);
  });

  it('builds exact hrefs for the four new items', () => {
    const it = byId(['claude-code', 'codex', 'cursor-mcp', 'vscode-mcp']);
    const prompt = encodeURIComponent('Read from https://docs.example.com/base/intro so I can ask questions about it.');
    expect(it['claude-code'].href).toBe('claude://code/new?q=' + prompt);
    expect(it.codex.href).toBe('codex://threads/new?prompt=' + prompt);
    for (const id of Object.keys(it)) expect(it[id].external).toBeFalsy();

    const args = ['-y', 'docslit', 'mcp', 'https://docs.example.com/base'];
    const cur = new URL(it['cursor-mcp'].href.replace('cursor://', 'http://'));
    expect(it['cursor-mcp'].href.startsWith('cursor://anysphere.cursor-deeplink/mcp/install?name=acme-docs&config=')).toBe(true);
    const cfg = cur.searchParams.get('config');
    expect(JSON.parse(Buffer.from(cfg, 'base64').toString('utf8'))).toEqual({ command: 'npx', args });
    expect(it['cursor-mcp'].href).toContain('config=' + encodeURIComponent(cfg));

    expect(it['vscode-mcp'].href).toBe('vscode:mcp/install?' + encodeURIComponent(JSON.stringify({ name: 'acme-docs', command: 'npx', args })));
    expect(it['cursor-mcp'].title).toBe('Install MCP in Cursor');
    expect(it['vscode-mcp'].desc).toBe('Connect VS Code to these docs');
  });

  it('uses mcpUrl (site url plus basePath) for the MCP server url', () => {
    const it = byId(['cursor-mcp', 'vscode-mcp'], { ...ctx, mcpUrl: 'https://docs.example.com/base/docs' });
    const args = ['-y', 'docslit', 'mcp', 'https://docs.example.com/base/docs'];
    expect(it['vscode-mcp'].href).toBe('vscode:mcp/install?' + encodeURIComponent(JSON.stringify({ name: 'acme-docs', command: 'npx', args })));
    const cfg = new URL(it['cursor-mcp'].href.replace('cursor://', 'http://')).searchParams.get('config');
    expect(JSON.parse(Buffer.from(cfg, 'base64').toString('utf8')).args).toEqual(args);
  });

  it('skips the new items without a site url, like the mcp item', () => {
    expect(contextualItems(['claude-code', 'codex', 'cursor-mcp', 'vscode-mcp', 'mcp'], { ...ctx, siteUrl: '', pageUrl: '' })).toEqual([]);
  });

  it('uses the site skill slug as server name', () => {
    expect(siteSkillName({ name: 'Acme Docs' })).toBe('acme-docs');
  });
});

describe('wc-prompt app actions', () => {
  const src = Object.values(content).filter((v) => typeof v === 'string').join('\n');
  it('knows claude-code and codex without target=_blank', () => {
    expect(src).toContain("'claude-code':{label:'Open in Claude Code',url:'claude://code/new?q='+p,app:true}");
    expect(src).toContain("codex:{label:'Open in Codex',url:'codex://threads/new?prompt='+p,app:true}");
    expect(src).toContain("target=${a.app?nothing:'_blank'}");
  });
});
