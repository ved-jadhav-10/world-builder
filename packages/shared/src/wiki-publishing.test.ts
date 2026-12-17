import { describe, expect, it } from 'vitest';
import {
  AI_CRAWLER_NAMES,
  discoverBlurb,
  discoverQuerySchema,
  followStatusLabel,
  isBotUserAgent,
  wikiStatsQuerySchema,
  wikiViewSchema,
} from './wiki-publishing';

const CHROME =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';
const PHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';

describe('isBotUserAgent', () => {
  it('lets ordinary browsers through', () => {
    expect(isBotUserAgent(CHROME)).toBe(false);
    expect(isBotUserAgent(PHONE)).toBe(false);
    expect(
      isBotUserAgent('Mozilla/5.0 (X11; Linux x86_64; rv:130.0) Gecko/20100101 Firefox/130.0'),
    ).toBe(false);
  });

  it('treats a missing user agent as a program', () => {
    expect(isBotUserAgent(undefined)).toBe(true);
    expect(isBotUserAgent('')).toBe(true);
    expect(isBotUserAgent('   ')).toBe(true);
  });

  it('catches every AI crawler robots.txt names', () => {
    for (const name of AI_CRAWLER_NAMES) {
      expect(isBotUserAgent(`Mozilla/5.0 (compatible; ${name}/1.0)`), name).toBe(true);
    }
  });

  it('catches search engines, link previewers and scripts', () => {
    for (const agent of [
      'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
      'Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)',
      'Mozilla/5.0 (compatible; AhrefsBot/7.0)',
      'curl/8.4.0',
      'python-requests/2.31.0',
      'Wget/1.21',
      'Go-http-client/2.0',
      'facebookexternalhit/1.1',
      'Mozilla/5.0 HeadlessChrome/120.0',
      'Slackbot-LinkExpanding 1.0',
      'UptimeRobot/2.0',
    ]) {
      expect(isBotUserAgent(agent), agent).toBe(true);
    }
  });
});

describe('wiki publishing schemas', () => {
  it('takes only the five page kinds and a uuid target', () => {
    expect(wikiViewSchema.safeParse({ kind: 'home' }).success).toBe(true);
    expect(
      wikiViewSchema.safeParse({ kind: 'entry', target: '3f1d2b5e-8a1c-4a43-9a0e-0d3b6f6a9c11' })
        .success,
    ).toBe(true);
    expect(wikiViewSchema.safeParse({ kind: 'secret' }).success).toBe(false);
    expect(wikiViewSchema.safeParse({ kind: 'entry', target: 'not-an-id' }).success).toBe(false);
  });

  it('allows 7, 30 or 90 days, 30 by default', () => {
    expect(wikiStatsQuerySchema.parse({}).days).toBe(30);
    expect(wikiStatsQuerySchema.parse({ days: '90' }).days).toBe(90);
    expect(wikiStatsQuerySchema.safeParse({ days: '10' }).success).toBe(false);
  });

  it('bounds the discover query', () => {
    expect(discoverQuerySchema.parse({})).toMatchObject({ sort: 'recent', limit: 24, offset: 0 });
    expect(discoverQuerySchema.safeParse({ sort: 'random' }).success).toBe(false);
    expect(discoverQuerySchema.safeParse({ limit: 500 }).success).toBe(false);
  });
});

describe('discoverBlurb', () => {
  it('keeps short text and cuts long text at a word', () => {
    expect(discoverBlurb('  A  salt\nroad. ')).toBe('A salt road.');
    const long = 'word '.repeat(100);
    const cut = discoverBlurb(long, 50);
    expect(cut.length).toBeLessThanOrEqual(50);
    expect(cut.endsWith('…')).toBe(true);
    expect(cut).not.toMatch(/wor…$/);
  });
});

describe('followStatusLabel', () => {
  it('says nothing for an open wiki and something different for each way it can be shut', () => {
    expect(followStatusLabel('open')).toBe('');
    const shut = (['closed', 'password', 'gone'] as const).map(followStatusLabel);
    expect(new Set(shut).size).toBe(3);
    for (const label of shut) expect(label).toMatch(/^This wiki /);
  });
});
