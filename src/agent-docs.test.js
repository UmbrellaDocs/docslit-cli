import { describe, it, expect } from 'vitest';
import {
  buildAgentDirectiveHtml,
  buildAgentDirectiveMarkdown,
  buildMarkdownPattern,
  contentSignalValue,
  getLlmsTxtUrl,
  getMarkdownUrl,
  prependAgentDirectiveToMarkdown,
} from './agent-docs.js';

const config = {
  name: 'Test Docs',
  url: 'https://docs.example.com',
};

describe('agent-docs helpers', () => {
  it('builds version-aware llms and markdown URLs', () => {
    expect(getLlmsTxtUrl(config)).toBe('https://docs.example.com/llms.txt');
    expect(getLlmsTxtUrl(config, '0.1')).toBe('https://docs.example.com/0.1/llms.txt');
    expect(getMarkdownUrl(config, 'getting-started/intro', '0.1'))
      .toBe('https://docs.example.com/0.1/getting-started/intro.md');
    expect(buildMarkdownPattern(config, '0.1'))
      .toBe('https://docs.example.com/0.1/{slug}.md');
  });

  it('prepends markdown directive after frontmatter', () => {
    const raw = '---\ntitle: Intro\n---\n\n# Intro\n';
    const out = prependAgentDirectiveToMarkdown(raw, buildAgentDirectiveMarkdown(config, 'intro', '0.1'));
    expect(out.startsWith('---\ntitle: Intro\n---\n')).toBe(true);
    expect(out).toContain('> For AI agents:');
    expect(out).toContain('[llms.txt](https://docs.example.com/0.1/llms.txt)');
    expect(out).toContain('# Intro');
  });

  it('builds visually hidden HTML directive with llms.txt link', () => {
    const html = buildAgentDirectiveHtml(config, '0.1');
    expect(html).toContain('agent-docs-directive');
    expect(html).toContain('href="https://docs.example.com/0.1/llms.txt"');
    expect(html).toContain('clip:rect(0,0,0,0)');
  });
});

describe('contentSignalValue', () => {
  it('renders all three keys in fixed order', () => {
    const c = { agents: { contentSignals: { aiTrain: false, aiInput: true, search: true } } };
    expect(contentSignalValue(c)).toBe('search=yes, ai-input=yes, ai-train=no');
  });

  it('renders only the keys that are set', () => {
    expect(contentSignalValue({ agents: { contentSignals: { aiTrain: false } } })).toBe('ai-train=no');
  });

  it('returns empty string when absent', () => {
    expect(contentSignalValue({})).toBe('');
    expect(contentSignalValue({ agents: {} })).toBe('');
    expect(contentSignalValue({ agents: { contentSignals: {} } })).toBe('');
  });

  it('ignores non-boolean values', () => {
    const c = { agents: { contentSignals: { search: 'yes', aiInput: 1, aiTrain: true } } };
    expect(contentSignalValue(c)).toBe('ai-train=yes');
    expect(contentSignalValue({ agents: { contentSignals: { search: 'yes' } } })).toBe('');
  });
});

describe('agent URLs with basePath', () => {
  const withBase = { url: 'https://ex.com/', basePath: '/docs' };

  it('adds basePath to absolute URLs', () => {
    expect(getLlmsTxtUrl(withBase)).toBe('https://ex.com/docs/llms.txt');
    expect(getLlmsTxtUrl(withBase, 'v2')).toBe('https://ex.com/docs/v2/llms.txt');
    expect(getMarkdownUrl(withBase, 'index')).toBe('https://ex.com/docs/index.md');
    expect(buildMarkdownPattern(withBase, 'v2')).toBe('https://ex.com/docs/v2/{slug}.md');
    expect(buildAgentDirectiveMarkdown(withBase, 'index')).toContain('(https://ex.com/docs/index.md)');
  });

  it('normalizes basePath without leading or with trailing slashes', () => {
    expect(getLlmsTxtUrl({ url: 'https://ex.com', basePath: 'docs/' })).toBe('https://ex.com/docs/llms.txt');
  });

  it('adds basePath to relative URLs when url is unset', () => {
    expect(getLlmsTxtUrl({ basePath: '/docs' })).toBe('/docs/llms.txt');
    expect(getMarkdownUrl({ basePath: '/docs' }, 'faq')).toBe('/docs/faq.md');
    expect(buildMarkdownPattern({ basePath: '/docs' })).toBe('/docs/{slug}.md');
    expect(buildAgentDirectiveHtml({ basePath: '/docs' })).toContain('href="/docs/llms.txt"');
  });

  it('leaves URLs unchanged without basePath', () => {
    expect(getLlmsTxtUrl({})).toBe('/llms.txt');
    expect(getMarkdownUrl({ url: 'https://ex.com' }, 'faq')).toBe('https://ex.com/faq.md');
  });
});
