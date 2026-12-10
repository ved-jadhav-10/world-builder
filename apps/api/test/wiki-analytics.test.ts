import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Entity, WikiStats } from '@atlas/shared';
import { buildApp } from '../src/app';
import { db } from '../src/db/client';
import { wikiViews, wikiVisitors } from '../src/db/schema';
import { env } from '../src/env';
import {
  createWikiViewBuffer,
  pruneWikiViews,
  utcDay,
  wikiViewBuffer,
} from '../src/modules/wiki/analytics';
import { joinWorld, signUp, signUpWithWorld, type TestApp } from './helpers';

let app: TestApp;
beforeAll(async () => {
  app = await buildApp();
});
afterAll(() => app.close());

const CHROME =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';
const FIREFOX = 'Mozilla/5.0 (X11; Linux x86_64; rv:130.0) Gecko/20100101 Firefox/130.0';

/** A world with its wiki open, one public entry, one GM-only entry and a public map-less wiki. */
async function build() {
  const gm = await signUpWithWorld(app, `Readers ${Math.random().toString(36).slice(2, 8)}`);
  const entry = async (name: string, visibility: string) => {
    const res = await gm.api.post(`${gm.w}/entities`, {
      typeId: gm.typeId('character'),
      name,
      visibility,
    });
    expect(res.statusCode, res.body).toBe(201);
    return res.json<Entity>();
  };
  const open = await gm.api.patch(`${gm.w}/wiki-settings`, { enabled: true });
  expect(open.statusCode, open.body).toBe(200);
  return {
    gm,
    slug: gm.world.slug,
    mira: await entry('Mira Vey', 'public'),
    tam: await entry('Old Tam', 'gm'),
  };
}

interface Visit {
  ip?: string;
  agent?: string | null;
  cookie?: string;
  headers?: Record<string, string>;
}

/** What a wiki page sends when it is shown. Returns the status. */
async function view(slug: string, body: object, who: Visit = {}) {
  const headers: Record<string, string> = { ...(who.headers ?? {}) };
  // An empty header stands for a client that names no browser at all.
  headers['user-agent'] = who.agent === null ? '' : (who.agent ?? CHROME);
  if (who.cookie) headers.cookie = who.cookie;
  const res = await app.inject({
    method: 'POST',
    url: `/api/wiki/${slug}/view`,
    headers,
    payload: body,
    remoteAddress: who.ip ?? '203.0.113.7',
  });
  return res.statusCode;
}

const stats = async (gm: Awaited<ReturnType<typeof build>>['gm'], days = 7) => {
  const res = await gm.api.get(`${gm.w}/wiki-stats?days=${days}`);
  expect(res.statusCode, res.body).toBe(200);
  return res.json<WikiStats>();
};

describe('counting wiki readers', () => {
  it('counts each kind of page by day, and shows it to the GM', async () => {
    const { gm, slug, mira } = await build();
    expect(await view(slug, { kind: 'home' })).toBe(204);
    expect(await view(slug, { kind: 'home' })).toBe(204);
    expect(await view(slug, { kind: 'entry', target: mira.id })).toBe(204);
    expect(await view(slug, { kind: 'timeline' })).toBe(204);
    expect(await view(slug, { kind: 'graph' })).toBe(204);
    expect(await view(slug, { kind: 'map' })).toBe(204);

    const result = await stats(gm);
    expect(result.days).toBe(7);
    expect(result.totals.views).toBe(6);
    expect(result.byKind).toEqual({ home: 2, entry: 1, timeline: 1, map: 1, graph: 1 });
    expect(result.topEntries).toEqual([{ id: mira.id, name: 'Mira Vey', views: 1 }]);
    expect(result.daily).toHaveLength(7);
    expect(result.daily.at(-1)).toMatchObject({ day: utcDay(), views: 6 });
    expect(result.daily.slice(0, 6).every((day) => day.views === 0)).toBe(true);
    // One reader (the same address and browser) opened them all.
    expect(result.totals.visitors).toBe(1);
  });

  it('estimates different readers without storing who they are', async () => {
    const { gm, slug } = await build();
    await view(slug, { kind: 'home' }, { ip: '198.51.100.1', agent: CHROME });
    await view(slug, { kind: 'timeline' }, { ip: '198.51.100.1', agent: CHROME });
    await view(slug, { kind: 'home' }, { ip: '198.51.100.2', agent: CHROME });
    await view(slug, { kind: 'home' }, { ip: '198.51.100.1', agent: FIREFOX });
    const result = await stats(gm);
    expect(result.totals.views).toBe(4);
    expect(result.totals.visitors).toBe(3);

    // Only numbers are stored: no column holds an address, a browser or any identifier.
    await wikiViewBuffer.flush();
    const rows = await db.select().from(wikiViews).where(eq(wikiViews.worldId, gm.world.id));
    const visitors = await db
      .select()
      .from(wikiVisitors)
      .where(eq(wikiVisitors.worldId, gm.world.id));
    const stored = JSON.stringify([rows, visitors]);
    expect(stored).not.toContain('198.51.100');
    expect(stored).not.toContain('Mozilla');
    expect(Object.keys(rows[0]!).sort()).toEqual(['count', 'day', 'kind', 'target', 'worldId']);
    expect(Object.keys(visitors[0]!).sort()).toEqual(['count', 'day', 'worldId']);
  });

  it('sets no cookie and answers the same whether or not a visit was counted', async () => {
    const { slug } = await build();
    const counted = await app.inject({
      method: 'POST',
      url: `/api/wiki/${slug}/view`,
      headers: { 'user-agent': CHROME },
      payload: { kind: 'home' },
    });
    const ignored = await app.inject({
      method: 'POST',
      url: `/api/wiki/${slug}/view`,
      headers: { 'user-agent': 'Googlebot/2.1' },
      payload: { kind: 'home' },
    });
    for (const res of [counted, ignored]) {
      expect(res.statusCode).toBe(204);
      expect(res.headers['set-cookie']).toBeUndefined();
      expect(res.body).toBe('');
    }
  });

  it('ignores bots, AI crawlers, a missing user agent, and readers who opt out', async () => {
    const { gm, slug } = await build();
    for (const agent of [
      'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
      'Mozilla/5.0 (compatible; GPTBot/1.1; +https://openai.com/gptbot)',
      'ClaudeBot/1.0',
      'curl/8.4.0',
      'python-requests/2.31.0',
    ]) {
      expect(await view(slug, { kind: 'home' }, { agent }), agent).toBe(204);
    }
    expect(await view(slug, { kind: 'home' }, { agent: null })).toBe(204);
    expect(await view(slug, { kind: 'home' }, { headers: { dnt: '1' } })).toBe(204);
    expect(await view(slug, { kind: 'home' }, { headers: { 'sec-gpc': '1' } })).toBe(204);
    const result = await stats(gm);
    expect(result.totals).toEqual({ views: 0, visitors: 0 });

    // The same request from a real browser counts.
    await view(slug, { kind: 'home' });
    expect((await stats(gm)).totals.views).toBe(1);
  });

  it("leaves out the world's own members, and counts a signed-in stranger", async () => {
    const { gm, slug } = await build();
    const player = await joinWorld(app, gm.world.id, 'player');
    const stranger = await signUp(app);
    expect(await view(slug, { kind: 'home' }, { cookie: gm.cookie })).toBe(204);
    expect(await view(slug, { kind: 'home' }, { cookie: player.cookie })).toBe(204);
    expect((await stats(gm)).totals.views).toBe(0);
    expect(await view(slug, { kind: 'home' }, { cookie: stranger.cookie })).toBe(204);
    expect((await stats(gm)).totals.views).toBe(1);
  });

  it('counts only entries and maps that are really public in this world', async () => {
    const { gm, slug, tam } = await build();
    const other = await build();
    const gone = await gm.api.post(`${gm.w}/entities`, {
      typeId: gm.typeId('character'),
      name: 'Trashed',
      visibility: 'public',
    });
    const trashed = gone.json<Entity>();
    await gm.api.delete(`${gm.w}/entities/${trashed.id}`);
    // Public, but held back until a chapter: not readable from the start, so not counted.
    const book = (
      await gm.api.post(`${gm.w}/manuscript/nodes`, { kind: 'book', title: 'Book' })
    ).json<{ id: string }>();
    const chapter = (
      await gm.api.post(`${gm.w}/manuscript/nodes`, {
        kind: 'chapter',
        title: 'Later',
        parentId: book.id,
      })
    ).json<{ id: string }>();
    const held = await gm.api.post(`${gm.w}/entities`, {
      typeId: gm.typeId('character'),
      name: 'Held back',
      visibility: 'public',
      revealNodeId: chapter.id,
    });
    expect(held.statusCode, held.body).toBe(201);
    const gated = held.json<Entity>();

    for (const target of [tam.id, trashed.id, gated.id, other.mira.id, randomUUID()]) {
      expect(await view(slug, { kind: 'entry', target })).toBe(204);
    }
    expect(await view(slug, { kind: 'entry' })).toBe(204);
    expect(await view(slug, { kind: 'map', target: randomUUID() })).toBe(204);
    const result = await stats(gm);
    expect(result.totals.views).toBe(0);
    expect(result.topEntries).toEqual([]);
    expect((await stats(other.gm)).totals.views).toBe(0);
  });

  it('refuses a made-up kind, and answers 404 when the wiki is closed, off or locked', async () => {
    const { gm, slug } = await build();
    expect(await view(slug, { kind: 'admin' })).toBe(400);
    expect(await view(slug, { kind: 'entry', target: 'nope' })).toBe(400);

    await gm.api.patch(`${gm.w}/wiki-settings`, { password: 'open sesame' });
    expect(await view(slug, { kind: 'home' })).toBe(401);
    await gm.api.patch(`${gm.w}/wiki-settings`, { password: '' });

    const was = env.publicWikis;
    env.publicWikis = false;
    try {
      expect(await view(slug, { kind: 'home' })).toBe(404);
    } finally {
      env.publicWikis = was;
    }
    await gm.api.patch(`${gm.w}/wiki-settings`, { enabled: false });
    expect(await view(slug, { kind: 'home' })).toBe(404);
    expect((await stats(gm)).totals.views).toBe(0);
  });
});

describe('the buffer', () => {
  it('holds counts in memory and writes them together on a flush', async () => {
    const { gm } = await build();
    const buffer = createWikiViewBuffer(db);
    const who = { ip: '192.0.2.1', userAgent: CHROME };
    for (let at = 0; at < 50; at += 1) buffer.record(gm.world.id, 'home', '', who);
    buffer.record(gm.world.id, 'timeline', '', who);
    // Fifty views of one page are one counter, and nothing is in the database yet.
    expect(buffer.waiting).toBe(2);
    expect(await db.select().from(wikiViews).where(eq(wikiViews.worldId, gm.world.id))).toEqual([]);
    await buffer.flush();
    expect(buffer.waiting).toBe(0);
    const rows = await db.select().from(wikiViews).where(eq(wikiViews.worldId, gm.world.id));
    expect(Object.fromEntries(rows.map((row) => [row.kind, row.count]))).toEqual({
      home: 50,
      timeline: 1,
    });
    const [visitors] = await db
      .select()
      .from(wikiVisitors)
      .where(eq(wikiVisitors.worldId, gm.world.id));
    expect(visitors?.count).toBe(1);

    // A second flush adds to the day's row instead of replacing it.
    buffer.record(gm.world.id, 'home', '', { ip: '192.0.2.2', userAgent: CHROME });
    await buffer.flush();
    const [home] = await db
      .select()
      .from(wikiViews)
      .where(and(eq(wikiViews.worldId, gm.world.id), eq(wikiViews.kind, 'home')));
    expect(home?.count).toBe(51);
    const [after] = await db
      .select()
      .from(wikiVisitors)
      .where(eq(wikiVisitors.worldId, gm.world.id));
    expect(after?.count).toBe(2);
  });

  it('writes what is left when it is stopped, as on shutdown', async () => {
    const { gm } = await build();
    const buffer = createWikiViewBuffer(db);
    buffer.start();
    buffer.record(gm.world.id, 'graph', '', { ip: '192.0.2.9', userAgent: FIREFOX });
    await buffer.stop();
    const rows = await db.select().from(wikiViews).where(eq(wikiViews.worldId, gm.world.id));
    expect(rows).toMatchObject([{ kind: 'graph', count: 1 }]);
  });

  it('keeps working when a world has been deleted under it', async () => {
    const { gm } = await build();
    const buffer = createWikiViewBuffer(db);
    const who = { ip: '192.0.2.3', userAgent: CHROME };
    buffer.record(randomUUID(), 'home', '', who);
    buffer.record(gm.world.id, 'home', '', who);
    await buffer.flush();
    const rows = await db.select().from(wikiViews).where(eq(wikiViews.worldId, gm.world.id));
    expect(rows).toMatchObject([{ kind: 'home', count: 1 }]);
  });

  it('counts a returning reader again the next day (the salt is made fresh each day)', async () => {
    const { gm } = await build();
    const buffer = createWikiViewBuffer(db);
    const who = { ip: '192.0.2.4', userAgent: CHROME };
    const day = Date.parse('2026-03-10T10:00:00Z');
    buffer.record(gm.world.id, 'home', '', who, day);
    buffer.record(gm.world.id, 'home', '', who, day + 3_600_000);
    buffer.record(gm.world.id, 'home', '', who, day + 86_400_000);
    await buffer.flush();
    const rows = await db.select().from(wikiVisitors).where(eq(wikiVisitors.worldId, gm.world.id));
    expect(Object.fromEntries(rows.map((row) => [row.day, row.count]))).toEqual({
      '2026-03-10': 1,
      '2026-03-11': 1,
    });
  });
});

describe('retention and the numbers the GM sees', () => {
  it('deletes counts older than 400 days and keeps the rest', async () => {
    const { gm } = await build();
    const now = Date.parse('2026-12-10T12:00:00Z');
    const day = (daysAgo: number) => utcDay(now - daysAgo * 86_400_000);
    for (const daysAgo of [401, 400, 399, 10]) {
      await db
        .insert(wikiViews)
        .values({ worldId: gm.world.id, day: day(daysAgo), kind: 'home', target: '', count: 2 });
      await db.insert(wikiVisitors).values({ worldId: gm.world.id, day: day(daysAgo), count: 1 });
    }
    await pruneWikiViews(db, now);
    const kept = (await db.select().from(wikiViews).where(eq(wikiViews.worldId, gm.world.id))).map(
      (row) => row.day,
    );
    expect(kept.sort()).toEqual([day(400), day(399), day(10)].sort());
    const keptVisitors = await db
      .select()
      .from(wikiVisitors)
      .where(eq(wikiVisitors.worldId, gm.world.id));
    expect(keptVisitors).toHaveLength(3);
  });

  it('adds up only the days asked for', async () => {
    const { gm } = await build();
    const today = Date.now();
    const day = (daysAgo: number) => utcDay(today - daysAgo * 86_400_000);
    for (const [daysAgo, count] of [
      [0, 3],
      [6, 4],
      [7, 5],
      [29, 6],
      [30, 7],
      [89, 8],
      [95, 9],
    ] as const) {
      await db
        .insert(wikiViews)
        .values({ worldId: gm.world.id, day: day(daysAgo), kind: 'home', target: '', count });
    }
    expect((await stats(gm, 7)).totals.views).toBe(7);
    expect((await stats(gm, 30)).totals.views).toBe(3 + 4 + 5 + 6);
    expect((await stats(gm, 90)).totals.views).toBe(3 + 4 + 5 + 6 + 7 + 8);
    expect((await stats(gm, 90)).daily).toHaveLength(90);
  });

  it('ranks the most read entries, naming only live ones of this world', async () => {
    const { gm, slug, mira } = await build();
    const second = (
      await gm.api.post(`${gm.w}/entities`, {
        typeId: gm.typeId('location'),
        name: 'Vesh',
        visibility: 'public',
      })
    ).json<Entity>();
    for (let at = 0; at < 3; at += 1) {
      await view(slug, { kind: 'entry', target: second.id }, { ip: `192.0.2.${at + 20}` });
    }
    await view(slug, { kind: 'entry', target: mira.id });
    const result = await stats(gm);
    expect(result.topEntries.map((entry) => [entry.name, entry.views])).toEqual([
      ['Vesh', 3],
      ['Mira Vey', 1],
    ]);
    // An entry sent to the Trash drops off the list, though its counts stay in the totals.
    await gm.api.delete(`${gm.w}/entities/${second.id}`);
    const after = await stats(gm);
    expect(after.topEntries.map((entry) => entry.name)).toEqual(['Mira Vey']);
    expect(after.totals.views).toBe(4);
  });

  it('is for the GM side only', async () => {
    const { gm, slug } = await build();
    await view(slug, { kind: 'home' });
    const url = `${gm.w}/wiki-stats?days=30`;
    const coGm = await joinWorld(app, gm.world.id, 'editor');
    const player = await joinWorld(app, gm.world.id, 'player');
    const reader = await joinWorld(app, gm.world.id, 'reader');
    const stranger = await signUp(app);
    expect((await gm.api.get(url)).statusCode).toBe(200);
    expect((await coGm.api.get(url)).statusCode).toBe(200);
    expect((await player.api.get(url)).statusCode).toBe(403);
    expect((await reader.api.get(url)).statusCode).toBe(403);
    expect((await stranger.api.get(url)).statusCode).toBe(404);
    const signedOut = await app.inject({ method: 'GET', url: `/api${url}` });
    expect(signedOut.statusCode).toBe(401);
    expect((await gm.api.get(`${gm.w}/wiki-stats?days=12`)).statusCode).toBe(400);
  });

  it('sends only numbers, entry names and the follower count', async () => {
    const { gm, slug } = await build();
    await view(slug, { kind: 'home' }, { ip: '198.51.100.77' });
    const body = (await gm.api.get(`${gm.w}/wiki-stats`)).body;
    expect(body).not.toContain('198.51.100.77');
    expect(body).not.toContain('Mozilla');
    expect(Object.keys(JSON.parse(body) as object).sort()).toEqual([
      'byKind',
      'daily',
      'days',
      'followers',
      'topEntries',
      'totals',
    ]);
  });
});
