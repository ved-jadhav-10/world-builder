import { createHmac, timingSafeEqual } from 'node:crypto';
import { and, asc, desc, eq, gt, gte, isNull, lt, lte, or, sql } from 'drizzle-orm';
import type {
  WikiFollowedWorld,
  WikiFollowInput,
  WikiFollowStatus,
  WikiFollowState,
  WikiUnsubscribeResult,
  WikiUpdateItem,
  WikiUpdatesPage,
} from '@atlas/shared';
import { user } from '../../db/auth-schema';
import type { DbOrTx } from '../../db/client';
import { entities, wikiFollows, wikiUpdates, worldMembers, worlds } from '../../db/schema';
import { env } from '../../env';
import { badRequest, notFound } from '../../errors';
import { wikiDigestEmail } from '../../lib/email-templates';
import { sendMail, type Mail } from '../../lib/mailer';

/*
 * Following a world's public wiki. A follower is a signed-in person who is not a member of the
 * world; they hear about what the public wiki shows and nothing else:
 *
 * - The thing that is announced is an entry becoming readable on the wiki: new and public, made
 *   public, its chapter gate removed, or restored from the Trash (the trigger on `entities` in
 *   migration 0043 writes `wiki_updates`). Entries held back until a chapter are never announced,
 *   because a follower has no reading progress and the name could spoil the book. Changes inside
 *   an entry (a field, a GM-only field turning public, an edit of the article) and new timeline
 *   dates, links, maps or pictures are not announced; a dated entry is an entry, so a new public
 *   event on the timeline is announced as the entry it is.
 * - A notification holds no text. Its name is read when it is listed or mailed, and only if the
 *   entry is still public, live and not held back at that moment.
 * - Everything stops by itself when the world is deleted, its wiki is closed or protected with a
 *   password, or the server has public wikis switched off: each query below checks all four.
 *   A follow of such a wiki stays on the follower's list as a bare row (a status, the address, no
 *   name, no count, no link) so it can be unfollowed; it picks up again if the wiki reopens.
 * - The owner sees how many followers there are (the stats), never who they are.
 */

type WorldRow = typeof worlds.$inferSelect;

/** A wiki a visitor may read without a password: open, live, public wikis switched on. */
const wikiIsOpen = and(
  isNull(worlds.deletedAt),
  eq(worlds.wikiEnabled, true),
  isNull(worlds.wikiPasswordHash),
);

/** An entry anyone reading the wiki from its start can see. */
const readableEntry = and(
  isNull(entities.deletedAt),
  eq(entities.visibility, 'public'),
  isNull(entities.revealNodeId),
  isNull(entities.revealDay),
);

/* Following and unfollowing. */

async function isMember(db: DbOrTx, worldId: string, userId: string): Promise<boolean> {
  const [row] = await db
    .select({ userId: worldMembers.userId })
    .from(worldMembers)
    .where(and(eq(worldMembers.worldId, worldId), eq(worldMembers.userId, userId)));
  return Boolean(row);
}

export async function followState(
  db: DbOrTx,
  world: WorldRow,
  userId: string | null,
): Promise<WikiFollowState> {
  const canFollow = world.wikiPasswordHash === null;
  if (!userId) {
    return { signedIn: false, isMember: false, following: false, emailDigest: false, canFollow };
  }
  const [member, [follow]] = await Promise.all([
    isMember(db, world.id, userId),
    db
      .select({ emailDigest: wikiFollows.emailDigest })
      .from(wikiFollows)
      .where(and(eq(wikiFollows.worldId, world.id), eq(wikiFollows.userId, userId))),
  ]);
  return {
    signedIn: true,
    isMember: member,
    following: Boolean(follow),
    emailDigest: follow?.emailDigest ?? false,
    canFollow,
  };
}

export async function followWiki(
  db: DbOrTx,
  world: WorldRow,
  userId: string,
  input: WikiFollowInput,
): Promise<WikiFollowState> {
  if (world.wikiPasswordHash) throw badRequest('A wiki with a password cannot be followed');
  if (await isMember(db, world.id, userId)) {
    throw badRequest('You are in this world already, so there is nothing to follow');
  }
  await db
    .insert(wikiFollows)
    .values({ worldId: world.id, userId, emailDigest: input.emailDigest ?? false })
    .onConflictDoUpdate({
      target: [wikiFollows.worldId, wikiFollows.userId],
      set:
        input.emailDigest === undefined
          ? { worldId: world.id }
          : { emailDigest: input.emailDigest },
    });
  return followState(db, world, userId);
}

async function followedWorld(db: DbOrTx, slug: string, userId: string) {
  const [row] = await db
    .select({ worldId: worlds.id })
    .from(wikiFollows)
    .innerJoin(worlds, eq(worlds.id, wikiFollows.worldId))
    .where(and(eq(worlds.slug, slug), eq(wikiFollows.userId, userId)));
  if (!row) throw notFound('Followed wiki');
  return row.worldId;
}

/** Stops following, whatever state the wiki is in now (a person can always leave). */
export async function unfollowWiki(db: DbOrTx, slug: string, userId: string): Promise<void> {
  const worldId = await followedWorld(db, slug, userId);
  await db
    .delete(wikiFollows)
    .where(and(eq(wikiFollows.worldId, worldId), eq(wikiFollows.userId, userId)));
}

export async function setFollowEmail(
  db: DbOrTx,
  slug: string,
  userId: string,
  emailDigest: boolean,
): Promise<void> {
  const worldId = await followedWorld(db, slug, userId);
  await db
    .update(wikiFollows)
    .set({ emailDigest })
    .where(and(eq(wikiFollows.worldId, worldId), eq(wikiFollows.userId, userId)));
}

/* Notifications. */

/**
 * Every wiki the person follows. One that is open has its name and its unread count; one that is
 * closed, has a password now or is gone stays on the list with a status and nothing else (no
 * name, no count), so it can still be unfollowed without telling anything about the world.
 */
async function followedWorlds(db: DbOrTx, userId: string): Promise<WikiFollowedWorld[]> {
  if (!env.publicWikis) return [];
  const unread = sql<number>`(
    select count(*)::int from ${wikiUpdates}
    inner join ${entities} on ${entities.id} = ${wikiUpdates.entityId}
    where ${wikiUpdates.worldId} = ${wikiFollows.worldId}
      and ${wikiUpdates.createdAt} >= ${wikiFollows.createdAt}
      and ${wikiUpdates.createdAt} > ${wikiFollows.seenAt}
      and ${entities.deletedAt} is null and ${entities.visibility} = 'public' and ${entities.revealNodeId} is null
      and ${entities.revealDay} is null
  )`;
  const rows = await db
    .select({
      slug: worlds.slug,
      name: worlds.name,
      deleted: sql<boolean>`${worlds.deletedAt} is not null`,
      enabled: worlds.wikiEnabled,
      locked: sql<boolean>`${worlds.wikiPasswordHash} is not null`,
      emailDigest: wikiFollows.emailDigest,
      followedAt: wikiFollows.createdAt,
      unread,
    })
    .from(wikiFollows)
    .innerJoin(worlds, eq(worlds.id, wikiFollows.worldId))
    .where(eq(wikiFollows.userId, userId))
    .orderBy(asc(sql`lower(${worlds.name})`));
  const followed = rows.map((row): WikiFollowedWorld => {
    const status = followStatus(row);
    return {
      slug: row.slug,
      name: status === 'open' ? row.name : null,
      status,
      emailDigest: row.emailDigest,
      followedAt: row.followedAt.toISOString(),
      unread: status === 'open' ? row.unread : 0,
    };
  });
  // Open wikis first (by name, as queried), then the ones that are shut (by address).
  const open = followed.filter((world) => world.status === 'open');
  const shut = followed
    .filter((world) => world.status !== 'open')
    .sort((a, b) => a.slug.localeCompare(b.slug));
  return [...open, ...shut];
}

/** What a followed world's wiki is doing now. A world in the Trash is gone, whatever its wiki said. */
export function followStatus(world: {
  deleted: boolean;
  enabled: boolean;
  locked: boolean;
}): WikiFollowStatus {
  if (world.deleted) return 'gone';
  if (!world.enabled) return 'closed';
  return world.locked ? 'password' : 'open';
}

export async function listWikiUpdates(
  db: DbOrTx,
  userId: string,
  limit: number,
): Promise<WikiUpdatesPage> {
  const followed = await followedWorlds(db, userId);
  if (followed.length === 0) return { items: [], worlds: followed, unread: 0 };
  const rows = await db
    .select({
      entityId: entities.id,
      entityName: entities.name,
      slug: worlds.slug,
      worldName: worlds.name,
      at: wikiUpdates.createdAt,
      seenAt: wikiFollows.seenAt,
    })
    .from(wikiFollows)
    .innerJoin(worlds, eq(worlds.id, wikiFollows.worldId))
    .innerJoin(wikiUpdates, eq(wikiUpdates.worldId, wikiFollows.worldId))
    .innerJoin(entities, eq(entities.id, wikiUpdates.entityId))
    .where(
      and(
        eq(wikiFollows.userId, userId),
        wikiIsOpen,
        gte(wikiUpdates.createdAt, wikiFollows.createdAt),
        readableEntry,
      ),
    )
    .orderBy(desc(wikiUpdates.createdAt), asc(entities.name))
    .limit(limit);
  const items = rows.map((row): WikiUpdateItem => ({
    id: `${row.slug}:${row.entityId}`,
    kind: 'entry',
    at: row.at.toISOString(),
    unread: row.at > row.seenAt,
    world: { slug: row.slug, name: row.worldName },
    entry: { id: row.entityId, name: row.entityName },
  }));
  return { items, worlds: followed, unread: followed.reduce((sum, w) => sum + w.unread, 0) };
}

export async function countWikiUnread(db: DbOrTx, userId: string): Promise<number> {
  const followed = await followedWorlds(db, userId);
  return followed.reduce((sum, world) => sum + world.unread, 0);
}

/** Marks everything seen so far as read. */
export async function markWikiUpdatesSeen(db: DbOrTx, userId: string): Promise<void> {
  await db
    .update(wikiFollows)
    .set({ seenAt: sql`now()` })
    .where(eq(wikiFollows.userId, userId));
}

/* The emailed summary. */

const DIGEST_GAP_HOURS = 20;
const DIGEST_NAMES = 10;
/** Notifications older than this are tidied away; nobody reads a three-month-old "new entry". */
const UPDATE_KEEP_DAYS = 90;

function digestSignature(worldId: string, userId: string): string {
  return createHmac('sha256', env.BETTER_AUTH_SECRET)
    .update(`wiki-unsubscribe:${worldId}:${userId}`)
    .digest('base64url');
}

/** A link that stops one person's emails from one wiki. It names no one but the holder, needs no sign-in and does not expire. */
export function signUnsubscribeToken(worldId: string, userId: string): string {
  const who = Buffer.from(`${worldId}:${userId}`).toString('base64url');
  return `${who}.${digestSignature(worldId, userId)}`;
}

export function readUnsubscribeToken(token: string): { worldId: string; userId: string } | null {
  const [who, signature, extra] = token.split('.');
  if (!who || !signature || extra !== undefined) return null;
  const decoded = Buffer.from(who, 'base64url').toString();
  const at = decoded.indexOf(':');
  if (at < 0) return null;
  const worldId = decoded.slice(0, at);
  const userId = decoded.slice(at + 1);
  const expected = Buffer.from(digestSignature(worldId, userId));
  const given = Buffer.from(signature);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  return { worldId, userId };
}

/** The unsubscribe page's action: stops the emails, and the following too when asked. */
export async function unsubscribeByToken(
  db: DbOrTx,
  token: string,
  unfollow: boolean,
): Promise<WikiUnsubscribeResult> {
  const who = readUnsubscribeToken(token);
  if (!who) throw badRequest('This link is not valid');
  // Works for a wiki that has closed or gone since, so nobody is stuck with its emails; the name
  // is only given back while the wiki is open.
  const [world] = await db
    .select({
      name: worlds.name,
      deleted: sql<boolean>`${worlds.deletedAt} is not null`,
      enabled: worlds.wikiEnabled,
      locked: sql<boolean>`${worlds.wikiPasswordHash} is not null`,
    })
    .from(worlds)
    .where(eq(worlds.id, who.worldId));
  if (!world) throw notFound('Wiki');
  const match = and(eq(wikiFollows.worldId, who.worldId), eq(wikiFollows.userId, who.userId));
  if (unfollow) await db.delete(wikiFollows).where(match);
  else await db.update(wikiFollows).set({ emailDigest: false }).where(match);
  return {
    worldName: followStatus(world) === 'open' ? world.name : null,
    unfollowed: unfollow,
  };
}

export type DigestSender = (mail: Mail) => Promise<void>;

/**
 * Sends the daily summary to everyone who asked for one and has something new. At most one email
 * for each person per run (all their wikis in one), and no wiki is mailed to the same person
 * more than once in 20 hours. Returns how many emails went out.
 *
 * A follow is claimed (its `last_digest_at` moved) before sending, comparing the old value, so
 * two runs at once, or two API processes, never mail the same person twice; if sending fails the
 * claim is undone and the next run tries again. The job runs inside the API process (see
 * `startWikiDigestJob`): when the process is down at the usual time, the summary goes out at the
 * next run, and nothing is lost because the notifications stay in the database.
 */
export async function runWikiDigest(
  db: DbOrTx,
  now: Date = new Date(),
  send: DigestSender = sendMail,
): Promise<number> {
  if (!env.publicWikis) return 0;
  const due = new Date(now.getTime() - DIGEST_GAP_HOURS * 3_600_000);
  const follows = await db
    .select({
      worldId: wikiFollows.worldId,
      userId: wikiFollows.userId,
      since: sql<Date>`coalesce(${wikiFollows.lastDigestAt}, ${wikiFollows.createdAt})`.mapWith(
        (value) => new Date(value as string),
      ),
      last: wikiFollows.lastDigestAt,
      email: user.email,
      slug: worlds.slug,
      worldName: worlds.name,
    })
    .from(wikiFollows)
    .innerJoin(user, eq(user.id, wikiFollows.userId))
    .innerJoin(worlds, eq(worlds.id, wikiFollows.worldId))
    .where(
      and(
        eq(wikiFollows.emailDigest, true),
        or(isNull(wikiFollows.lastDigestAt), lte(wikiFollows.lastDigestAt, due)),
        wikiIsOpen,
        env.requireEmailVerification ? eq(user.emailVerified, true) : undefined,
      ),
    );

  const byUser = new Map<string, typeof follows>();
  for (const follow of follows)
    byUser.set(follow.userId, [...(byUser.get(follow.userId) ?? []), follow]);

  let sent = 0;
  for (const [userId, mine] of byUser) {
    const sections = [];
    const claimed: typeof follows = [];
    for (const follow of mine) {
      const fresh = await db
        .select({ id: entities.id, name: entities.name })
        .from(wikiUpdates)
        .innerJoin(entities, eq(entities.id, wikiUpdates.entityId))
        .where(
          and(
            eq(wikiUpdates.worldId, follow.worldId),
            gt(wikiUpdates.createdAt, follow.since),
            readableEntry,
          ),
        )
        .orderBy(desc(wikiUpdates.createdAt), asc(entities.name));
      if (fresh.length === 0) continue;
      // Compare-and-set: only one run gets to mail this follow for this window.
      const won = await db
        .update(wikiFollows)
        .set({ lastDigestAt: now })
        .where(
          and(
            eq(wikiFollows.worldId, follow.worldId),
            eq(wikiFollows.userId, userId),
            follow.last
              ? eq(wikiFollows.lastDigestAt, follow.last)
              : isNull(wikiFollows.lastDigestAt),
          ),
        )
        .returning({ worldId: wikiFollows.worldId });
      if (won.length === 0) continue;
      claimed.push(follow);
      sections.push({
        worldName: follow.worldName,
        wikiUrl: `${env.WEB_ORIGIN}/wiki/${follow.slug}`,
        names: fresh.slice(0, DIGEST_NAMES).map((entry) => entry.name),
        more: Math.max(0, fresh.length - DIGEST_NAMES),
        unsubscribeUrl: `${env.WEB_ORIGIN}/unsubscribe/${signUnsubscribeToken(follow.worldId, userId)}`,
      });
    }
    if (sections.length === 0) continue;
    try {
      await send(wikiDigestEmail(mine[0]!.email, sections));
      sent += 1;
    } catch (error) {
      console.error(`[wiki digest] Could not send to ${mine[0]!.email}:`, error);
      for (const follow of claimed) {
        await db
          .update(wikiFollows)
          .set({ lastDigestAt: follow.last })
          .where(and(eq(wikiFollows.worldId, follow.worldId), eq(wikiFollows.userId, userId)));
      }
    }
  }
  return sent;
}

/** Deletes notifications nobody will read any more. Housekeeping for the digest job. */
export async function pruneWikiUpdates(db: DbOrTx, now: Date = new Date()): Promise<void> {
  const oldest = new Date(now.getTime() - UPDATE_KEEP_DAYS * 86_400_000);
  await db.delete(wikiUpdates).where(lt(wikiUpdates.createdAt, oldest));
}

const DIGEST_CHECK_MS = 15 * 60_000;

/**
 * Runs the digest every 15 minutes inside the API process, with housekeeping. It is in memory, so
 * it needs the process to be running; it is safe to run on several instances (see above).
 * Returns the function that stops it.
 */
export function startWikiDigestJob(
  db: DbOrTx,
  log: { error: (error: unknown, message: string) => void },
): () => void {
  const tick = () => {
    runWikiDigest(db)
      .then(() => pruneWikiUpdates(db))
      .catch((error: unknown) => log.error(error, 'The wiki digest job failed'));
  };
  const timer = setInterval(tick, DIGEST_CHECK_MS);
  timer.unref();
  return () => clearInterval(timer);
}
