import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs-extra';
import os from 'os';
import path from 'path';
import { execFile } from 'child_process';
import { fileURLToPath } from 'url';
import { renderMarkdown } from './unified.js';
import { visibleEntries, labelToPubDate } from './changelog.js';

const BIN = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../bin/docslit.js');
const run = (args, cwd) => new Promise((resolve) => execFile('node', [BIN, ...args], { cwd, timeout: 60000 }, (err, stdout, stderr) => resolve({ code: err ? err.code : 0, stdout, stderr })));

describe('wc-update anchors', () => {
  it('generates ids from label or date, suffixes duplicates, skips empty, keeps explicit ids', async () => {
    const html = await renderMarkdown([
      '<wc-update label="Oct 28, 2026">A</wc-update>',
      '<wc-update label="Oct 28, 2026">B</wc-update>',
      '<wc-update label="Oct 28, 2026">C</wc-update>',
      '<wc-update date="2026-01-02" type="fixed">D</wc-update>',
      '<wc-update id="custom" label="X">E</wc-update>',
      '<wc-update type="fixed">F</wc-update>',
    ].join('\n\n'));
    const ids = [...html.matchAll(/<wc-update\b([^>]*)>/g)].map((m) => /\bid="([^"]*)"/.exec(m[1])?.[1] ?? null);
    expect(ids).toEqual(['oct-28-2026', 'oct-28-2026-2', 'oct-28-2026-3', '2026-01-02', 'custom', null]);
  });
});

describe('wc-update-filter insertion', () => {
  it('is inserted before the first tagged entry only with 2+ distinct tags', async () => {
    const many = await renderMarkdown('<wc-update label="A">x</wc-update>\n\n<wc-update label="B" tags="Feature, Fix">y</wc-update>\n\n<wc-update label="C" tags="Fix">z</wc-update>');
    expect(many.match(/<wc-update-filter><\/wc-update-filter>/g)).toHaveLength(1);
    expect(many.indexOf('<wc-update-filter>')).toBeGreaterThan(many.indexOf('id="a"'));
    expect(many.indexOf('<wc-update-filter>')).toBeLessThan(many.indexOf('id="b"'));
    const one = await renderMarkdown('<wc-update label="A" tags="Fix">x</wc-update>\n\n<wc-update label="B" tags="Fix">y</wc-update>');
    expect(one).not.toContain('wc-update-filter');
  });
});

describe('visibleEntries', () => {
  const tags = [['Feature'], ['Fix', 'Feature'], [], ['feature']];
  it('shows everything without a selection', () => expect(visibleEntries(tags, [])).toEqual([true, true, true, true]));
  it('matches any selected tag exactly and hides untagged entries', () => {
    expect(visibleEntries(tags, ['Feature'])).toEqual([true, true, false, false]);
    expect(visibleEntries(tags, ['Fix', 'feature'])).toEqual([false, true, false, true]);
  });
});

describe('labelToPubDate', () => {
  it('follows the date rules', () => {
    expect(labelToPubDate('2026-10-28')).toBe('Wed, 28 Oct 2026 00:00:00 GMT');
    expect(labelToPubDate('October 28, 2026')).toBe('Wed, 28 Oct 2026 00:00:00 GMT');
    expect(labelToPubDate('Release 2026')).toBe('Thu, 01 Jan 2026 00:00:00 GMT');
    expect(labelToPubDate('1.4.0')).toBeNull();
  });
});

describe('per-page RSS feed', () => {
  let dir;
  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'docslit-rss-'));
    await fs.outputFile(path.join(dir, 'docs/changelog.md'), [
      '---', 'title: Changelog', 'description: What changed', '---', '',
      '<wc-update label="2026-10-28" description="Big &lt;one&gt; &amp; more" tags="Feature, Fix">',
      '', 'Added **bold** things & `code`.', '', '</wc-update>', '',
      '<wc-update label="October 28, 2026" rss-title="Custom title" rss-description="Custom &lt;desc&gt;">', '', 'Body two.', '', '</wc-update>', '',
      '<wc-update label="1.4.0">', '', 'No date here.', '', '</wc-update>', '',
      '<wc-update label="Release 2026" tags="Fix">', '', 'Year only.', '', '</wc-update>', '',
    ].join('\n'));
  });
  afterEach(() => fs.remove(dir));

  it('writes items in order with the head link when url is set', async () => {
    await fs.writeJson(path.join(dir, 'docslit.json'), { name: 'Acme', url: 'https://docs.example.com', sidebar: [{ group: 'G', pages: ['changelog'] }] });
    const r = await run(['build'], dir);
    expect(r.code).toBe(0);
    const xml = await fs.readFile(path.join(dir, 'dist/changelog.rss.xml'), 'utf8');
    expect(xml).toContain('<title>Changelog – Acme</title>');
    expect(xml).toContain('<link>https://docs.example.com/changelog</link>');
    expect(xml).toContain('<description>What changed</description>');
    const items = xml.split('<item>').slice(1);
    expect(items).toHaveLength(4);
    expect(items[0]).toContain('<title>Big &lt;one&gt; &amp; more</title>');
    expect(items[0]).toContain('<guid isPermaLink="true">https://docs.example.com/changelog#2026-10-28</guid>');
    expect(items[0]).toContain('<pubDate>Wed, 28 Oct 2026 00:00:00 GMT</pubDate>');
    expect(items[0]).toContain('<category>Feature</category>');
    expect(items[0]).toContain('<category>Fix</category>');
    expect(items[0]).toContain('Added bold things &amp; code.');
    expect(items[1]).toContain('<title>Custom title</title>');
    expect(items[1]).toContain('<description>Custom &lt;desc&gt;</description>');
    expect(items[1]).toContain('<pubDate>Wed, 28 Oct 2026');
    expect(items[2]).toContain('<title>1.4.0</title>');
    expect(items[2]).not.toContain('<pubDate>');
    expect(items[3]).toContain('<pubDate>Thu, 01 Jan 2026 00:00:00 GMT</pubDate>');
    const page = await fs.readFile(path.join(dir, 'dist/changelog.html'), 'utf8');
    expect(page).toContain('<link rel="alternate" type="application/rss+xml" title="Changelog – Acme" href="https://docs.example.com/changelog.rss.xml">');
    expect(page).toContain('<wc-update-filter></wc-update-filter>');
  });

  it('writes nothing without config.url', async () => {
    await fs.writeJson(path.join(dir, 'docslit.json'), { name: 'Acme', sidebar: [{ group: 'G', pages: ['changelog'] }] });
    expect((await run(['build'], dir)).code).toBe(0);
    expect(await fs.pathExists(path.join(dir, 'dist/changelog.rss.xml'))).toBe(false);
    expect(await fs.readFile(path.join(dir, 'dist/changelog.html'), 'utf8')).not.toContain('application/rss+xml');
  });
});
