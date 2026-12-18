import { z } from 'zod';

/*
 * Publishing around the reader wiki: counting readers without tracking them, following a wiki,
 * and the discover page. The rules that need no database live here so the API and its tests (and
 * the page) share them.
 */

/* Readers: what is counted, and who is not. */

/** The pages of a wiki that are counted. A map's list is a "map" with no target. */
export const WIKI_VIEW_KINDS = ['home', 'entry', 'timeline', 'map', 'graph'] as const;
export type WikiViewKind = (typeof WIKI_VIEW_KINDS)[number];

/** What a page tells the server when it is opened: which page, and which entry or map. */
export const wikiViewSchema = z.object({
  kind: z.enum(WIKI_VIEW_KINDS),
  target: z.uuid().optional(),
});
export type WikiViewInput = z.infer<typeof wikiViewSchema>;

/** The crawlers that robots.txt asks to stay out of the site; they are never counted as readers. */
export const AI_CRAWLER_NAMES = [
  'GPTBot',
  'ChatGPT-User',
  'OAI-SearchBot',
  'ClaudeBot',
  'Claude-Web',
  'anthropic-ai',
  'Google-Extended',
  'CCBot',
  'PerplexityBot',
  'Bytespider',
  'Amazonbot',
  'Applebot-Extended',
  'FacebookBot',
  'Meta-ExternalAgent',
  'cohere-ai',
  'Diffbot',
  'Omgilibot',
  'ImagesiftBot',
] as const;

const AI_CRAWLER_PATTERN = new RegExp(
  AI_CRAWLER_NAMES.map((name) => name.replace(/[.*+?^${}()|[\]\\-]/g, '\\$&')).join('|'),
  'i',
);

/** Words that say a program, not a person, is asking. Deliberately broad: a missed reader is cheap. */
const BOT_PATTERN =
  /bot\b|bot[/;_ -]|crawl|spider|slurp|scrape|fetch|monitor|uptime|headless|phantom|lighthouse|preview|facebookexternalhit|embedly|curl\/|wget|python|requests\/|httpclient|okhttp|java\/|go-http|node-fetch|axios|libwww|http_request|postman/i;

/** True for an empty user agent, a known AI crawler, or anything that calls itself a bot. */
export function isBotUserAgent(userAgent: string | undefined | null): boolean {
  const text = (userAgent ?? '').trim();
  if (!text) return true;
  return AI_CRAWLER_PATTERN.test(text) || BOT_PATTERN.test(text);
}

/** How long the daily counts are kept. */
export const WIKI_VIEW_RETENTION_DAYS = 400;

export const WIKI_STATS_RANGES = [7, 30, 90] as const;
export const wikiStatsQuerySchema = z.object({
  days: z.coerce
    .number()
    .int()
    .refine((value) => (WIKI_STATS_RANGES as readonly number[]).includes(value), {
      message: 'Choose 7, 30 or 90 days',
    })
    .default(30),
});

export interface WikiStatsDay {
  /** A UTC date, `YYYY-MM-DD`. */
  day: string;
  views: number;
  /** An estimate of different readers that day; see the note on the page. */
  visitors: number;
}

export interface WikiStatsEntry {
  id: string;
  name: string;
  views: number;
}

export interface WikiStats {
  days: number;
  totals: { views: number; visitors: number };
  /** One item for each day in the range, oldest first, zeros included. */
  daily: WikiStatsDay[];
  byKind: Record<WikiViewKind, number>;
  topEntries: WikiStatsEntry[];
  followers: number;
}

/* Following a wiki. */

export const wikiFollowInputSchema = z.object({
  /** Also email a summary, at most once a day, when new entries are published. */
  emailDigest: z.boolean().optional(),
});
export type WikiFollowInput = z.infer<typeof wikiFollowInputSchema>;

/** What the wiki page needs to draw its Follow button. */
export interface WikiFollowState {
  signedIn: boolean;
  /** A member of the world (owner, co-GM, player, reader, ...) reads it inside the app instead. */
  isMember: boolean;
  following: boolean;
  emailDigest: boolean;
  /** False for a world whose wiki has a password: those cannot be followed. */
  canFollow: boolean;
}

export const wikiUnsubscribeSchema = z.object({
  token: z.string().min(10).max(300),
  /** Also stop following, not only the emails. */
  unfollow: z.boolean().default(false),
});
export type WikiUnsubscribeInput = z.infer<typeof wikiUnsubscribeSchema>;

export interface WikiUnsubscribeResult {
  /** Null when the wiki is closed, has a password or is gone: its name is not given out then. */
  worldName: string | null;
  /** True when the person no longer follows the wiki at all. */
  unfollowed: boolean;
}

/**
 * Where a followed wiki stands now. Only an open wiki is read, mailed about and linked to; the
 * rest stay on the list so the person can unfollow, and tell nothing about the world.
 */
export type WikiFollowStatus = 'open' | 'closed' | 'password' | 'gone';

export interface WikiFollowedWorld {
  slug: string;
  /** Null unless the wiki is open: a closed wiki gives out no name (the address is all there is). */
  name: string | null;
  status: WikiFollowStatus;
  emailDigest: boolean;
  followedAt: string;
  unread: number;
}

/** What the "Wikis you follow" page says about a wiki that is not open. */
export function followStatusLabel(status: WikiFollowStatus): string {
  switch (status) {
    case 'open':
      return '';
    case 'closed':
      return 'This wiki is closed now';
    case 'password':
      return 'This wiki needs a password now';
    case 'gone':
      return 'This wiki is gone';
  }
}

/** One new thing in a wiki a person follows. It only ever names an entry the public can read. */
export interface WikiUpdateItem {
  id: string;
  kind: 'entry';
  at: string;
  unread: boolean;
  world: { slug: string; name: string };
  entry: { id: string; name: string };
}

export interface WikiUpdatesPage {
  items: WikiUpdateItem[];
  worlds: WikiFollowedWorld[];
  unread: number;
}

export const wikiUpdatesQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

/* The discover page. */

export const DISCOVER_SORTS = ['recent', 'followed'] as const;
export type DiscoverSort = (typeof DISCOVER_SORTS)[number];

export const discoverQuerySchema = z.object({
  sort: z.enum(DISCOVER_SORTS).default('recent'),
  q: z.string().trim().max(100).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(24),
  offset: z.coerce.number().int().min(0).max(10_000).default(0),
});

export interface DiscoverWorld {
  slug: string;
  name: string;
  /** The world's short description, cut to a card's length. */
  description: string;
  /** A public picture that shows from the start of the wiki, when there is one. */
  coverImageId: string | null;
  entryCount: number;
  followers: number;
  updatedAt: string;
}

/** A world an administrator picked for the Featured row, with their short note (may be empty). */
export interface FeaturedDiscoverWorld extends DiscoverWorld {
  note: string;
}

export interface DiscoverPage {
  /** False when the server has public wikis switched off: nothing is listed then. */
  available: boolean;
  items: DiscoverWorld[];
  total: number;
  /**
   * The Featured row. Each world is checked on every request, so one that stops qualifying (closed,
   * given a password, unlisted, deleted) is not here.
   */
  featured: FeaturedDiscoverWorld[];
}

/** A card's description: a few lines, cut at a word. */
export function discoverBlurb(description: string, max = 220): string {
  const text = description.replace(/\s+/g, ' ').trim();
  if (text.length <= max) return text;
  const cut = text.slice(0, max - 1);
  const space = cut.lastIndexOf(' ');
  return `${(space > max / 2 ? cut.slice(0, space) : cut).trimEnd()}…`;
}
