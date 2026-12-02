import { describe, it, expect } from 'vitest';
import { buildAnalyticsSnippet } from './site-config.js';
import { renderShell } from './template.js';

const EVIL = '"</script><script>alert(1)</script>';

describe('analytics presets', () => {
  it('clarity loads the tag for the project id', () => {
    const s = buildAnalyticsSnippet({ provider: 'clarity', projectId: 'abc123' });
    expect(s).toContain('https://www.clarity.ms/tag/');
    expect(s).toContain('"abc123"');
    expect(buildAnalyticsSnippet({ provider: 'clarity', siteId: 'zz9' })).toContain('"zz9"');
  });

  it('hotjar loads the numeric site id and rejects others', () => {
    const s = buildAnalyticsSnippet({ provider: 'hotjar', siteId: '1234567' });
    expect(s).toContain('https://static.hotjar.com/c/hotjar-');
    expect(s).toContain('hjid:1234567,hjsv:6');
    expect(buildAnalyticsSnippet({ provider: 'hotjar', siteId: '12ab' })).toBe('');
    expect(buildAnalyticsSnippet({ provider: 'hotjar', siteId: '1);alert(1' })).toBe('');
  });

  it('segment loads analytics.js for the write key and records page views', () => {
    const s = buildAnalyticsSnippet({ provider: 'segment', writeKey: 'WK1' });
    expect(s).toContain('https://cdn.segment.com/analytics.js/v1/');
    expect(s).toContain('/analytics.min.js');
    expect(s).toContain('analytics.load("WK1")');
    expect(s).toContain('analytics.page()');
    expect(s).toContain("'docslit:navigate'");
  });

  it('mixpanel inits with token, optional api_host, and tracks navigation', () => {
    const s = buildAnalyticsSnippet({ provider: 'mixpanel', token: 'tok', apiHost: 'https://api-eu.mixpanel.com' });
    expect(s).toContain('https://cdn.mxpnl.com/libs/mixpanel-2-latest.min.js');
    expect(s).toContain('mixpanel.init("tok",{"track_pageview":"url-with-path","api_host":"https://api-eu.mixpanel.com"})');
    expect(s).not.toContain('docslit:navigate');
    expect(buildAnalyticsSnippet({ provider: 'mixpanel', token: 'tok' })).not.toContain('api_host');
  });

  it('amplitude loads the key script, inits, and honours serverZone', () => {
    const s = buildAnalyticsSnippet({ provider: 'amplitude', apiKey: 'k1', serverZone: 'EU' });
    expect(s).toContain('src="https://cdn.amplitude.com/script/k1.js"');
    expect(s).toContain('window.amplitude.init("k1",{"autocapture":{"pageViews":{"trackHistoryChanges":"pathOnly"}},"serverZone":"EU"})');
    expect(s).not.toContain('docslit:navigate');
    expect(buildAnalyticsSnippet({ provider: 'amplitude', apiKey: 'k1', serverZone: 'XX' })).not.toContain('serverZone');
  });

  it('siteId aliases the key for every new provider', () => {
    for (const provider of ['clarity', 'segment', 'mixpanel', 'amplitude']) {
      expect(buildAnalyticsSnippet({ provider, siteId: 'ALIAS1' }), provider).toContain('ALIAS1');
    }
    expect(buildAnalyticsSnippet({ provider: 'hotjar', siteId: '42' })).toContain('hjid:42');
  });

  it('returns an empty string when the key is missing', () => {
    for (const provider of ['clarity', 'hotjar', 'segment', 'mixpanel', 'amplitude']) {
      expect(buildAnalyticsSnippet({ provider }), provider).toBe('');
    }
  });

  it('cannot be broken out of with a hostile id', () => {
    const cases = [
      { provider: 'clarity', projectId: EVIL },
      { provider: 'segment', writeKey: EVIL },
      { provider: 'mixpanel', token: EVIL, apiHost: EVIL },
      { provider: 'amplitude', apiKey: EVIL },
      { provider: 'ga4', measurementId: EVIL },
      { provider: 'posthog', apiKey: EVIL, host: EVIL },
    ];
    for (const c of cases) {
      const s = buildAnalyticsSnippet(c);
      expect(s, c.provider).not.toContain('</script><script>alert');
      expect(s.match(/<\/script>/g).length, c.provider).toBe(s.match(/<script/g).length);
    }
  });
});

describe('docslit:navigate event', () => {
  const config = { name: 'T', sidebar: [{ group: 'G', pages: ['a'] }] };
  const variants = [
    ['dev', { mode: 'dev', port: 3000 }],
    ['static', { mode: 'static' }],
    ['offline', { mode: 'static', offline: true }],
  ];
  for (const [name, opts] of variants) {
    it(`is dispatched after a client-side load in ${name} mode`, async () => {
      const html = await renderShell({ config, ...opts });
      expect(html).toContain("new CustomEvent('docslit:navigate'");
      expect(html).toContain('__DOCSLIT_NAVIGATED__');
    });
  }
});
