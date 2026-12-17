import { createHash, randomBytes } from 'node:crypto';
import { and, desc, eq, gte, isNull, lt, sql } from 'drizzle-orm';
import {
  isBotUserAgent,
  WIKI_VIEW_KINDS,
  WIKI_VIEW_RETENTION_DAYS,
  type WikiStats,
  type WikiStatsDay,
  type WikiViewInput,
  type WikiViewKind,
} from '@atlas/shared';
import { db as mainDb, type DbOrTx } from '../../db/client';
import {
  entities,
  maps,
  wikiFollows,
  wikiViews,
  wikiVisitors,
  worldMembers,
  type worlds,
} from '../../db/schema';

/*
 * Counting readers of a public wiki without tracking them.
 *
 * What is kept: for each world, UTC day, kind of page and entry or map, how many times it was
 * opened; and for each world and day a rough number of different readers. What is never kept: an
 * address, a browser name, a cookie, a session or any identifier. No cookie is set and no script
 * from anyone else is loaded; the page tells this server which page it showed, and that is all.
 *
 * The visitor estimate works like this. The first time a reader opens a page of a wiki on a day,
 * the server makes a fingerprint from their address and browser name mixed with a random salt
 * made for that day. It lives only in this process's memory, in a set that answers "seen already
 * today?", and is dropped at midnight along with the salt; only the count of new fingerprints is
 * written to the database. Restarting the server forgets the set, so a reader who comes back
 * after a restart on the same day is counted again (a small overcount), and two readers behind
 * one address with the same browser count as one (a small undercount). Several API instances
 * would each keep their own set. The estimate is for trends, not for billing.
 */

type WorldRow = typeof worlds.$inferSelect;

/** How often the buffer is written out. */
const FLUSH_MS = 5000;
/** A flush starts early once this many different counters wait, so memory stays small. */
const MAX_PENDING = 2000;
/** The most fingerprints kept for one world on one day; beyond it new readers are not counted. */
const MAX_VISITORS = 200_000;
const CHUNK = 400;

export const utcDay = (when: Date | number = Date.now()): string =>
  new Date(when).toISOString().slice(0, 10);

function addDays(day: string, delta: number): string {
  return utcDay(Date.parse(`${day}T00:00:00Z`) + delta * 86_400_000);
}

interface Counter {
  worldId: string;
  day: string;
  kind: WikiViewKind;
  target: string;
  count: number;
}

interface DayFingerprints {
  salt: Buffer;
  seen: Map<string, Set<string>>;
}

export interface ViewWho {
  ip: string;
  userAgent: string | undefined;
}

export function createWikiViewBuffer(handle: DbOrTx = mainDb) {
  let counters = new Map<string, Counter>();
  let newVisitors = new Map<string, { worldId: string; day: string; count: number }>();
  const fingerprints = new Map<string, DayFingerprints>();
  let timer: NodeJS.Timeout | null = null;
  let writing: Promise<void> = Promise.resolve();
  let lastPruned = '';

  /** Fingerprints of past days are forgotten, and with them their salts. */
  function forgetOldDays(today: string) {
    for (const day of fingerprints.keys()) if (day !== today) fingerprints.delete(day);
  }

  function noteVisitor(worldId: string, day: string, who: ViewWho) {
    forgetOldDays(day);
    let today = fingerprints.get(day);
    if (!today) fingerprints.set(day, (today = { salt: randomBytes(16), seen: new Map() }));
    let seen = today.seen.get(worldId);
    if (!seen) today.seen.set(worldId, (seen = new Set()));
    if (seen.size >= MAX_VISITORS) return;
    const print = createHash('sha256')
      .update(today.salt)
      .update(worldId)
      .update('\0')
      .update(who.ip)
      .update('\0')
      .update(who.userAgent ?? '')
      .digest('base64url')
      .slice(0, 22);
    if (seen.has(print)) return;
    seen.add(print);
    const key = `${worldId}|${day}`;
    const row = newVisitors.get(key);
    if (row) row.count += 1;
    else newVisitors.set(key, { worldId, day, count: 1 });
  }

  /** Adds one counted page view (already checked as a real reader) to the buffer. */
  function record(
    worldId: string,
    kind: WikiViewKind,
    target: string,
    who: ViewWho,
    now: Date | number = Date.now(),
  ) {
    const day = utcDay(now);
    const key = `${worldId}|${day}|${kind}|${target}`;
    const row = counters.get(key);
    if (row) row.count += 1;
    else counters.set(key, { worldId, day, kind, target, count: 1 });
    noteVisitor(worldId, day, who);
    if (counters.size >= MAX_PENDING) void flush();
  }

  async function writeCounters(rows: Counter[]) {
    for (let at = 0; at < rows.length; at += CHUNK) {
      const chunk = rows.slice(at, at + CHUNK);
      try {
        await handle
          .insert(wikiViews)
          .values(chunk)
          .onConflictDoUpdate({
            target: [wikiViews.worldId, wikiViews.day, wikiViews.kind, wikiViews.target],
            set: { count: sql`${wikiViews.count} + excluded.count` },
          });
      } catch {
        // A world deleted a moment ago fails the whole statement; keep the rest of the chunk.
        for (const row of chunk) {
          await handle
            .insert(wikiViews)
            .values(row)
            .onConflictDoUpdate({
              target: [wikiViews.worldId, wikiViews.day, wikiViews.kind, wikiViews.target],
              set: { count: sql`${wikiViews.count} + excluded.count` },
            })
            .catch(() => undefined);
        }
      }
    }
  }

  async function writeVisitors(rows: { worldId: string; day: string; count: number }[]) {
    for (const row of rows) {
      await handle
        .insert(wikiVisitors)
        .values(row)
        .onConflictDoUpdate({
          target: [wikiVisitors.worldId, wikiVisitors.day],
          set: { count: sql`${wikiVisitors.count} + excluded.count` },
        })
        .catch(() => undefined);
    }
  }

  /** Writes everything waiting. Calls queue up, so two flushes never overlap. */
  function flush(): Promise<void> {
    writing = writing
      .then(async () => {
        const rows = [...counters.values()];
        const visitors = [...newVisitors.values()];
        counters = new Map();
        newVisitors = new Map();
        if (rows.length) await writeCounters(rows);
        if (visitors.length) await writeVisitors(visitors);
        const today = utcDay();
        if (lastPruned !== today) {
          lastPruned = today;
          await pruneWikiViews(handle).catch(() => undefined);
        }
      })
      // A failed write must not stop the next one; its counts are lost, which is only a statistic.
      .catch(() => undefined);
    return writing;
  }

  return {
    record,
    flush,
    /** Starts writing every few seconds. Safe to call again. */
    start() {
      if (timer) return;
      timer = setInterval(() => void flush(), FLUSH_MS);
      timer.unref();
    },
    /** Stops the timer and writes what is left, so nothing counted is lost on shutdown. */
    async stop() {
      if (timer) clearInterval(timer);
      timer = null;
      await flush();
    },
    /** How many counters wait to be written (for tests). */
    get waiting() {
      return counters.size;
    },
  };
}

export const wikiViewBuffer = createWikiViewBuffer();

/** Deletes counts older than the retention period (400 days). Returns nothing; it is housekeeping. */
export async function pruneWikiViews(handle: DbOrTx, now: Date | number = Date.now()) {
  const oldest = addDays(utcDay(now), -WIKI_VIEW_RETENTION_DAYS);
  await handle.delete(wikiViews).where(lt(wikiViews.day, oldest));
  await handle.delete(wikiVisitors).where(lt(wikiVisitors.day, oldest));
}

/* Deciding who counts. */

export interface ViewRequest extends ViewWho {
  /** The signed-in person, if any: only used to leave out the world's own members. */
  userId: string | null;
  /** "Do not track" or "Global privacy control" was sent. */
  optedOut: boolean;
}

/**
 * Counts one page view of a wiki, if it is one: not a bot, not someone who asked not to be
 * counted, not a member of the world, and the page (an entry or map) is really public there.
 * Returns whether it was counted; the caller answers the same either way.
 */
export async function countWikiView(
  handle: DbOrTx,
  world: WorldRow,
  input: WikiViewInput,
  request: ViewRequest,
  buffer = wikiViewBuffer,
): Promise<boolean> {
  if (request.optedOut || isBotUserAgent(request.userAgent)) return false;
  if (request.userId) {
    const [member] = await handle
      .select({ userId: worldMembers.userId })
      .from(worldMembers)
      .where(and(eq(worldMembers.worldId, world.id), eq(worldMembers.userId, request.userId)));
    if (member) return false;
  }

  let target = '';
  if (input.kind === 'entry') {
    if (!input.target) return false;
    const [entry] = await handle
      .select({ id: entities.id })
      .from(entities)
      .where(
        and(
          eq(entities.id, input.target),
          eq(entities.worldId, world.id),
          eq(entities.visibility, 'public'),
          isNull(entities.deletedAt),
          // An entry held back until a chapter is not readable from the start, so it is not counted.
          isNull(entities.revealNodeId),
          isNull(entities.revealDay),
        ),
      );
    if (!entry) return false;
    target = entry.id;
  } else if (input.kind === 'map' && input.target) {
    const [map] = await handle
      .select({ id: maps.id })
      .from(maps)
      .where(
        and(
          eq(maps.id, input.target),
          eq(maps.worldId, world.id),
          eq(maps.visibility, 'public'),
          eq(maps.status, 'ready'),
        ),
      );
    if (!map) return false;
    target = map.id;
  }
  buffer.record(world.id, input.kind, target, request);
  return true;
}

/* Reading the counts, for the world's GMs. */

export async function wikiStats(
  handle: DbOrTx,
  worldId: string,
  days: number,
  buffer = wikiViewBuffer,
  now: Date | number = Date.now(),
): Promise<WikiStats> {
  // What was counted a moment ago is still in memory; write it out so it shows.
  await buffer.flush();
  const today = utcDay(now);
  const from = addDays(today, -(days - 1));

  const [perDay, visitorRows, perKind, top, followers] = await Promise.all([
    handle
      .select({ day: wikiViews.day, views: sql<number>`sum(${wikiViews.count})::int` })
      .from(wikiViews)
      .where(and(eq(wikiViews.worldId, worldId), gte(wikiViews.day, from)))
      .groupBy(wikiViews.day),
    handle
      .select({ day: wikiVisitors.day, count: wikiVisitors.count })
      .from(wikiVisitors)
      .where(and(eq(wikiVisitors.worldId, worldId), gte(wikiVisitors.day, from))),
    handle
      .select({ kind: wikiViews.kind, views: sql<number>`sum(${wikiViews.count})::int` })
      .from(wikiViews)
      .where(and(eq(wikiViews.worldId, worldId), gte(wikiViews.day, from)))
      .groupBy(wikiViews.kind),
    handle
      .select({
        id: entities.id,
        name: entities.name,
        views: sql<number>`sum(${wikiViews.count})::int`,
      })
      .from(wikiViews)
      // The target is text (it has no foreign key); only a real, live entry of this world joins.
      .innerJoin(
        entities,
        and(
          sql`${entities.id}::text = ${wikiViews.target}`,
          eq(entities.worldId, worldId),
          isNull(entities.deletedAt),
        ),
      )
      .where(
        and(eq(wikiViews.worldId, worldId), eq(wikiViews.kind, 'entry'), gte(wikiViews.day, from)),
      )
      .groupBy(entities.id, entities.name)
      .orderBy(desc(sql`sum(${wikiViews.count})`), entities.name)
      .limit(10),
    handle
      .select({ total: sql<number>`count(*)::int` })
      .from(wikiFollows)
      .where(eq(wikiFollows.worldId, worldId)),
  ]);

  const views = new Map(perDay.map((row) => [row.day, row.views]));
  const visitors = new Map(visitorRows.map((row) => [row.day, row.count]));
  const daily: WikiStatsDay[] = [];
  for (let at = 0; at < days; at += 1) {
    const day = addDays(from, at);
    daily.push({ day, views: views.get(day) ?? 0, visitors: visitors.get(day) ?? 0 });
  }
  const byKind = Object.fromEntries(WIKI_VIEW_KINDS.map((kind) => [kind, 0])) as Record<
    WikiViewKind,
    number
  >;
  for (const row of perKind) {
    if ((WIKI_VIEW_KINDS as readonly string[]).includes(row.kind)) {
      byKind[row.kind as WikiViewKind] = row.views;
    }
  }
  return {
    days,
    totals: {
      views: daily.reduce((sum, day) => sum + day.views, 0),
      visitors: daily.reduce((sum, day) => sum + day.visitors, 0),
    },
    daily,
    byKind,
    topEntries: top,
    followers: followers[0]?.total ?? 0,
  };
}
