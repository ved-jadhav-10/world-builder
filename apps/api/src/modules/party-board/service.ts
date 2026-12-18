import { and, asc, count, desc, eq, inArray, isNull, sql, type SQL } from 'drizzle-orm';
import type { z } from 'zod';
import {
  boardEntryIds,
  boardMentionedIds,
  boardPlainText,
  boardSnippet,
  HIDDEN_ENTRY_TEXT,
  hasRole,
  MAX_POSTS_PER_THREAD,
  normalizeBoardBody,
  type Audience,
  type BoardCategory,
  type BoardEntryLink,
  type BoardPerson,
  type BoardPost,
  type BoardSearchResult,
  type BoardThreadDetail,
  type BoardThreadExport,
  type BoardThreadPage,
  type BoardThreadSummary,
  type BoardUnread,
  type boardPostCreateSchema,
  type boardPostUpdateSchema,
  type boardSearchQuerySchema,
  type boardThreadCreateSchema,
  type boardThreadUpdateSchema,
  type Role,
} from '@atlas/shared';
import { user } from '../../db/auth-schema';
import type { DbOrTx } from '../../db/client';
import {
  boardFollows,
  boardPosts,
  boardReads,
  boardThreads,
  entities,
  notifications,
  worldMembers,
} from '../../db/schema';
import { badRequest, conflict, forbidden, notFound } from '../../errors';
import { noteVisibleChange } from '../../lib/activity-scope';
import { visibleTo } from '../../lib/visibility';
import { publishWorldEvent } from '../../lib/world-events';
import { toPrefixQuery } from '../search/service';

/*
 * The party board (M101). Everyone in a world may read it, and everyone but readers may write:
 * the owner, co-GMs, players and commenters. A thread marked "GMs only" is for the owner and
 * co-GMs; for everyone else it does not exist (a 404, not in a list, a count, a hint, a
 * notification, the feed or an export). That rule lives in `threadWhere` and is applied by every
 * query here, so a new query only has to use it.
 *
 * Previews: a GM looking at the world "as a player" gets the player's audience, so the board is
 * what that player sees, and the routes refuse every change.
 */

/** Who is acting. `audience` is the view they have now (a GM previewing as a player is `player`). */
export interface Actor {
  userId: string;
  role: Role;
  audience: Audience;
}

/** The GMs: the owner and co-GMs. Only they pin, lock, and remove what others wrote. */
const isGm = (actor: Actor) => hasRole(actor.role, 'editor') && actor.audience === 'gm';

/** What an audience may read. The public has no part in the board. */
export function threadWhere(worldId: string, audience: Audience): SQL {
  return and(
    eq(boardThreads.worldId, worldId),
    isNull(boardThreads.deletedAt),
    audience === 'gm' ? undefined : eq(boardThreads.gmOnly, false),
    audience === 'public' ? sql`false` : undefined,
  )!;
}

type ThreadRow = typeof boardThreads.$inferSelect;

async function loadThread(
  db: DbOrTx,
  worldId: string,
  threadId: string,
  audience: Audience,
): Promise<ThreadRow> {
  const [row] = await db
    .select()
    .from(boardThreads)
    .where(and(eq(boardThreads.id, threadId), threadWhere(worldId, audience)));
  if (!row) throw notFound('Thread');
  return row;
}

/** Tells the open pages of the people who may read this thread to ask again. */
function announce(worldId: string, gmOnly: boolean) {
  publishWorldEvent(worldId, 'board', { scope: gmOnly ? 'gm' : 'public' });
}

// ---- People and entries ----------------------------------------------------------------

/** The members who can read a thread (everyone, or only the GMs for a GM-only one), id to name. */
export async function boardPeople(
  db: DbOrTx,
  worldId: string,
  gmOnly: boolean,
): Promise<Map<string, string>> {
  const rows = await db
    .select({ id: worldMembers.userId, name: user.name })
    .from(worldMembers)
    .innerJoin(user, eq(user.id, worldMembers.userId))
    .where(
      and(
        eq(worldMembers.worldId, worldId),
        gmOnly ? inArray(worldMembers.role, ['owner', 'editor']) : undefined,
      ),
    );
  return new Map(rows.map((row) => [row.id, row.name]));
}

/** Of these entry ids, the ones that are live and visible to the audience, with their names. */
export async function visibleEntries(
  db: DbOrTx,
  worldId: string,
  audience: Audience,
  ids: readonly string[],
): Promise<Map<string, BoardEntryLink>> {
  if (ids.length === 0) return new Map();
  const rows = await db
    .select({ id: entities.id, name: entities.name, typeId: entities.typeId })
    .from(entities)
    .where(
      and(
        inArray(entities.id, [...ids]),
        eq(entities.worldId, worldId),
        isNull(entities.deletedAt),
        visibleTo(entities.visibility, audience),
      ),
    );
  return new Map(rows.map((row) => [row.id, { name: row.name, typeId: row.typeId }]));
}

/**
 * Checks what a writer typed against what they may do: mentions limited to people who can read
 * the thread, entry links to entries the writer can open, and the entry they post as (if any),
 * which must be one they can see.
 */
async function cleanBody(
  db: DbOrTx,
  worldId: string,
  actor: Actor,
  gmOnly: boolean,
  body: string,
  asCharacterId: string | null,
) {
  const people = await boardPeople(db, worldId, gmOnly);
  const wanted = boardEntryIds(body);
  const known = await visibleEntries(db, worldId, actor.audience, [
    ...wanted,
    ...(asCharacterId ? [asCharacterId] : []),
  ]);
  if (asCharacterId && !known.has(asCharacterId)) throw badRequest('Choose an entry you can see');
  const cleaned = normalizeBoardBody(body, { people, entries: new Set(known.keys()) });
  return { body: cleaned.body, mentioned: cleaned.mentioned };
}

// ---- Reading ---------------------------------------------------------------------------

/** When this person joined, the line below which nothing counts as unread for them. */
async function memberSince(db: DbOrTx, worldId: string, userId: string): Promise<Date> {
  const [row] = await db
    .select({ at: worldMembers.createdAt })
    .from(worldMembers)
    .where(and(eq(worldMembers.worldId, worldId), eq(worldMembers.userId, userId)));
  return row?.at ?? new Date();
}

const unreadFor = (userId: string, since: Date) =>
  sql<number>`(select count(*)::int from ${boardPosts}
    where ${boardPosts.threadId} = ${boardThreads.id}
      and ${boardPosts.deletedAt} is null
      and ${boardPosts.authorId} is distinct from ${userId}
      and ${boardPosts.createdAt} > coalesce(${boardReads.readAt}, ${since.toISOString()}::timestamptz))`;

const postCountOf = sql<number>`(select count(*)::int from ${boardPosts}
    where ${boardPosts.threadId} = ${boardThreads.id} and ${boardPosts.deletedAt} is null)`;

/** Does this person follow the thread: what they chose, or else whether they started it or posted in it. */
const followingFor = (userId: string) =>
  sql<boolean>`case ${boardFollows.mode} when 'follow' then true when 'mute' then false
    else (${boardThreads.authorId} = ${userId} or exists (select 1 from ${boardPosts}
      where ${boardPosts.threadId} = ${boardThreads.id} and ${boardPosts.authorId} = ${userId}
        and ${boardPosts.deletedAt} is null)) end`;

function summarize(
  row: ThreadRow,
  authorName: string | null,
  postCount: number,
  unread: number,
  following: boolean,
): BoardThreadSummary {
  return {
    id: row.id,
    title: row.title,
    category: row.category as BoardCategory,
    pinned: row.pinned,
    locked: row.locked,
    gmOnly: row.gmOnly,
    author: row.authorId ? { id: row.authorId, name: authorName ?? 'Someone' } : null,
    createdAt: row.createdAt.toISOString(),
    lastPostAt: row.lastPostAt.toISOString(),
    postCount,
    unread,
    following,
  };
}

const selectSummaries = (db: DbOrTx, userId: string, since: Date) =>
  db
    .select({
      thread: boardThreads,
      authorName: user.name,
      postCount: postCountOf,
      unread: unreadFor(userId, since),
      following: followingFor(userId),
    })
    .from(boardThreads)
    .leftJoin(user, eq(user.id, boardThreads.authorId))
    .leftJoin(
      boardReads,
      and(eq(boardReads.threadId, boardThreads.id), eq(boardReads.userId, userId)),
    )
    .leftJoin(
      boardFollows,
      and(eq(boardFollows.threadId, boardThreads.id), eq(boardFollows.userId, userId)),
    );

export async function listThreads(
  db: DbOrTx,
  worldId: string,
  actor: Actor,
  query: { category?: BoardCategory; limit: number; offset: number },
): Promise<BoardThreadPage> {
  const since = await memberSince(db, worldId, actor.userId);
  const rows = await selectSummaries(db, actor.userId, since)
    .where(
      and(
        threadWhere(worldId, actor.audience),
        query.category ? eq(boardThreads.category, query.category) : undefined,
      ),
    )
    .orderBy(desc(boardThreads.pinned), desc(boardThreads.lastPostAt), desc(boardThreads.id))
    .limit(query.limit + 1)
    .offset(query.offset);
  return {
    items: rows
      .slice(0, query.limit)
      .map((r) => summarize(r.thread, r.authorName, r.postCount, r.unread, r.following)),
    more: rows.length > query.limit,
  };
}

/** How much is new to this person across the board, for the sidebar badge. */
export async function unreadSummary(
  db: DbOrTx,
  worldId: string,
  actor: Actor,
): Promise<BoardUnread> {
  const since = await memberSince(db, worldId, actor.userId);
  const rows = await db
    .select({ unread: unreadFor(actor.userId, since) })
    .from(boardThreads)
    .leftJoin(
      boardReads,
      and(eq(boardReads.threadId, boardThreads.id), eq(boardReads.userId, actor.userId)),
    )
    .where(threadWhere(worldId, actor.audience));
  const unread = rows.map((row) => row.unread).filter((n) => n > 0);
  return { threads: unread.length, posts: unread.reduce((sum, n) => sum + n, 0) };
}

/** The posts of one thread as this reader may read them. */
async function postsOf(
  db: DbOrTx,
  worldId: string,
  threadId: string,
  audience: Audience,
): Promise<{ posts: BoardPost[]; entries: Record<string, BoardEntryLink> }> {
  const rows = await db
    .select({ post: boardPosts, authorName: user.name })
    .from(boardPosts)
    .leftJoin(user, eq(user.id, boardPosts.authorId))
    .where(and(eq(boardPosts.threadId, threadId), eq(boardPosts.worldId, worldId)))
    .orderBy(asc(boardPosts.createdAt), asc(boardPosts.id))
    .limit(MAX_POSTS_PER_THREAD);
  const live = rows.filter((row) => row.post.deletedAt === null);
  const wanted = new Set<string>();
  for (const { post } of live) {
    for (const id of boardEntryIds(post.body)) wanted.add(id);
    if (post.asCharacterId) wanted.add(post.asCharacterId);
  }
  const seen = await visibleEntries(db, worldId, audience, [...wanted]);
  const posts = rows.map(({ post, authorName }): BoardPost => {
    const removed = post.deletedAt !== null;
    const character = !removed && post.asCharacterId ? seen.get(post.asCharacterId) : undefined;
    return {
      id: post.id,
      threadId: post.threadId,
      author:
        removed || !post.authorId ? null : { id: post.authorId, name: authorName ?? 'Someone' },
      body: removed ? '' : post.body,
      removed,
      asCharacter: character ? { id: post.asCharacterId!, ...character } : null,
      editedAt: removed ? null : (post.editedAt?.toISOString() ?? null),
      createdAt: post.createdAt.toISOString(),
    };
  });
  // Only the entries the posts really link to (a character is named on its own, not here).
  const linked = new Set<string>();
  for (const { post } of live) for (const id of boardEntryIds(post.body)) linked.add(id);
  const entries: Record<string, BoardEntryLink> = {};
  for (const id of linked) {
    const entry = seen.get(id);
    if (entry) entries[id] = entry;
  }
  return { posts, entries };
}

export async function getThread(
  db: DbOrTx,
  worldId: string,
  threadId: string,
  actor: Actor,
): Promise<BoardThreadDetail> {
  const row = await loadThread(db, worldId, threadId, actor.audience);
  const since = await memberSince(db, worldId, actor.userId);
  const [summary] = await selectSummaries(db, actor.userId, since).where(
    eq(boardThreads.id, row.id),
  );
  const { posts, entries } = await postsOf(db, worldId, row.id, actor.audience);
  return {
    thread: summarize(
      summary!.thread,
      summary!.authorName,
      summary!.postCount,
      summary!.unread,
      summary!.following,
    ),
    posts,
    entries,
  };
}

/** The people who can be mentioned in this thread, by name; never an email. */
export async function threadPeople(
  db: DbOrTx,
  worldId: string,
  threadId: string,
  actor: Actor,
): Promise<BoardPerson[]> {
  const row = await loadThread(db, worldId, threadId, actor.audience);
  return peopleList(await boardPeople(db, worldId, row.gmOnly));
}

/** The people who can be mentioned in a new thread (everyone, or the GMs for a GM-only one). */
export async function newThreadPeople(
  db: DbOrTx,
  worldId: string,
  actor: Actor,
  gmOnly: boolean,
): Promise<BoardPerson[]> {
  if (actor.audience === 'public') throw notFound('World');
  if (gmOnly && !isGm(actor)) throw forbidden('Only a GM can start a thread for GMs only');
  return peopleList(await boardPeople(db, worldId, gmOnly));
}

const peopleList = (people: ReadonlyMap<string, string>): BoardPerson[] =>
  [...people]
    .map(([id, name]) => ({ id, name }))
    .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));

// ---- Marking read ----------------------------------------------------------------------

export async function markThreadRead(
  db: DbOrTx,
  worldId: string,
  threadId: string,
  actor: Actor,
): Promise<void> {
  const row = await loadThread(db, worldId, threadId, actor.audience);
  await db
    .insert(boardReads)
    .values({ threadId: row.id, userId: actor.userId, worldId })
    .onConflictDoUpdate({
      target: [boardReads.threadId, boardReads.userId],
      set: { readAt: new Date() },
    });
}

// ---- Writing ---------------------------------------------------------------------------

/** Tells the people mentioned in a post (those who can read the thread, not the writer). */
async function notifyMentions(
  db: DbOrTx,
  worldId: string,
  postId: string,
  actorId: string,
  ids: readonly string[],
) {
  const who = ids.filter((id) => id !== actorId);
  if (who.length === 0) return;
  await db
    .insert(notifications)
    .values(
      who.map((userId) => ({
        worldId,
        userId,
        kind: 'mention',
        boardPostId: postId,
        actorId,
      })),
    )
    // Someone already told of this post as a follower is moved up to a mention, unread again.
    .onConflictDoUpdate({
      target: [notifications.userId, notifications.boardPostId],
      set: { kind: 'mention', readAt: null, actorId, createdAt: sql`now()` },
      setWhere: sql`${notifications.kind} <> 'mention'`,
    });
  // A hint, for these people only, to ask for their notifications again.
  publishWorldEvent(worldId, 'notifications', { userIds: who });
}

/**
 * Who follows a thread and may hear about a reply: its starter, everyone who has posted in it and
 * anyone who chose to follow it, less anyone who muted it. Only current members count, and only
 * those who can read the thread (a GMs-only thread is for the owner and co-GMs). `except` are
 * people who are told another way, or not at all (the writer, those mentioned).
 */
export async function threadFollowers(
  db: DbOrTx,
  worldId: string,
  thread: Pick<ThreadRow, 'id' | 'authorId' | 'gmOnly'>,
  except: ReadonlySet<string>,
): Promise<string[]> {
  const writers = await db
    .selectDistinct({ id: boardPosts.authorId })
    .from(boardPosts)
    .where(and(eq(boardPosts.threadId, thread.id), isNull(boardPosts.deletedAt)));
  const chosen = await db
    .select({ id: boardFollows.userId, mode: boardFollows.mode })
    .from(boardFollows)
    .where(eq(boardFollows.threadId, thread.id));
  const muted = new Set(chosen.filter((c) => c.mode === 'mute').map((c) => c.id));
  const wanted = new Set<string>();
  for (const id of [thread.authorId, ...writers.map((w) => w.id)]) if (id) wanted.add(id);
  for (const c of chosen) if (c.mode === 'follow') wanted.add(c.id);
  const candidates = [...wanted].filter((id) => !muted.has(id) && !except.has(id));
  if (candidates.length === 0) return [];
  const members = await db
    .select({ id: worldMembers.userId })
    .from(worldMembers)
    .where(
      and(
        eq(worldMembers.worldId, worldId),
        inArray(worldMembers.userId, candidates),
        thread.gmOnly ? inArray(worldMembers.role, ['owner', 'editor']) : undefined,
      ),
    );
  return members.map((m) => m.id);
}

/** Tells the people following a thread that someone replied (not the writer, not those mentioned). */
async function notifyFollowers(
  db: DbOrTx,
  worldId: string,
  thread: ThreadRow,
  postId: string,
  actorId: string,
  mentioned: readonly string[],
) {
  const who = await threadFollowers(db, worldId, thread, new Set([actorId, ...mentioned]));
  if (who.length === 0) return;
  await db
    .insert(notifications)
    .values(who.map((userId) => ({ worldId, userId, kind: 'reply', boardPostId: postId, actorId })))
    .onConflictDoNothing();
  publishWorldEvent(worldId, 'notifications', { userIds: who });
}

export async function createThread(
  db: DbOrTx,
  worldId: string,
  actor: Actor,
  input: z.output<typeof boardThreadCreateSchema>,
): Promise<BoardThreadDetail> {
  if (input.gmOnly && !isGm(actor)) throw forbidden('Only a GM can start a thread for GMs only');
  const cleaned = await cleanBody(
    db,
    worldId,
    actor,
    input.gmOnly,
    input.body,
    input.asCharacterId,
  );
  // The thread and its first post come together or not at all. Hints go out after they are saved.
  const { thread, post } = await db.transaction(async (tx) => {
    const [thread] = await tx
      .insert(boardThreads)
      .values({
        worldId,
        authorId: actor.userId,
        title: input.title,
        category: input.category,
        gmOnly: input.gmOnly,
      })
      .returning();
    const [post] = await tx
      .insert(boardPosts)
      .values({
        threadId: thread!.id,
        worldId,
        authorId: actor.userId,
        body: cleaned.body,
        asCharacterId: input.asCharacterId,
      })
      .returning({ id: boardPosts.id });
    return { thread: thread!, post: post! };
  });
  await notifyMentions(db, worldId, post.id, actor.userId, cleaned.mentioned);
  // A new thread that is not for the GMs alone shows in everyone's activity feed.
  if (!input.gmOnly) noteVisibleChange('public');
  announce(worldId, input.gmOnly);
  return getThread(db, worldId, thread.id, actor);
}

export async function updateThread(
  db: DbOrTx,
  worldId: string,
  threadId: string,
  actor: Actor,
  input: z.output<typeof boardThreadUpdateSchema>,
): Promise<BoardThreadDetail> {
  const row = await loadThread(db, worldId, threadId, actor.audience);
  const gm = isGm(actor);
  const wantsGmPowers =
    input.pinned !== undefined || input.locked !== undefined || input.gmOnly !== undefined;
  if (wantsGmPowers && !gm) throw forbidden('Only a GM can pin, lock or hide a thread');
  if (!gm) {
    if (row.authorId !== actor.userId) throw forbidden('You can only change your own threads');
    if (row.locked) throw conflict('This thread is locked');
  }
  const set: Partial<typeof boardThreads.$inferInsert> = {};
  if (input.title !== undefined) set.title = input.title;
  if (input.category !== undefined) set.category = input.category;
  if (input.pinned !== undefined) set.pinned = input.pinned;
  if (input.locked !== undefined) set.locked = input.locked;
  if (input.gmOnly !== undefined) set.gmOnly = input.gmOnly;
  await db
    .update(boardThreads)
    .set(set)
    .where(and(eq(boardThreads.id, row.id), eq(boardThreads.worldId, worldId)));
  // Moving a thread in or out of the GMs' view changes what players see, so they are told too.
  if (set.gmOnly !== undefined && set.gmOnly !== row.gmOnly) {
    // People mentioned before it became GM-only no longer see it, and their notices go with it
    // (they are only listed while the thread is readable by them; see notifications/service.ts).
    noteVisibleChange('public');
    announce(worldId, false);
  } else {
    announce(worldId, row.gmOnly);
  }
  return getThread(db, worldId, row.id, actor);
}

/** The GM, or the author while nobody else has written in it. */
export async function deleteThread(
  db: DbOrTx,
  worldId: string,
  threadId: string,
  actor: Actor,
): Promise<void> {
  const row = await loadThread(db, worldId, threadId, actor.audience);
  if (!isGm(actor)) {
    if (row.authorId !== actor.userId) throw forbidden('You can only remove your own threads');
    const [others] = await db
      .select({ total: count() })
      .from(boardPosts)
      .where(
        and(
          eq(boardPosts.threadId, row.id),
          isNull(boardPosts.deletedAt),
          sql`${boardPosts.authorId} is distinct from ${actor.userId}`,
        ),
      );
    if ((others?.total ?? 0) > 0) {
      throw forbidden('Other people have answered. Ask a GM to remove it.');
    }
  }
  await db
    .update(boardThreads)
    .set({ deletedAt: new Date() })
    .where(and(eq(boardThreads.id, row.id), eq(boardThreads.worldId, worldId)));
  if (!row.gmOnly) noteVisibleChange('public');
  announce(worldId, row.gmOnly);
}

export async function createPost(
  db: DbOrTx,
  worldId: string,
  threadId: string,
  actor: Actor,
  input: z.output<typeof boardPostCreateSchema>,
): Promise<BoardPost> {
  const thread = await loadThread(db, worldId, threadId, actor.audience);
  if (thread.locked && !isGm(actor)) throw conflict('This thread is locked');
  const [{ total } = { total: 0 }] = await db
    .select({ total: count() })
    .from(boardPosts)
    .where(eq(boardPosts.threadId, thread.id));
  if (total >= MAX_POSTS_PER_THREAD) {
    throw conflict(`There are already ${MAX_POSTS_PER_THREAD} posts in this thread.`);
  }
  const cleaned = await cleanBody(
    db,
    worldId,
    actor,
    thread.gmOnly,
    input.body,
    input.asCharacterId,
  );
  const row = await db.transaction(async (tx) => {
    const [inserted] = await tx
      .insert(boardPosts)
      .values({
        threadId: thread.id,
        worldId,
        authorId: actor.userId,
        body: cleaned.body,
        asCharacterId: input.asCharacterId,
      })
      .returning({ id: boardPosts.id, createdAt: boardPosts.createdAt });
    await tx
      .update(boardThreads)
      .set({ lastPostAt: inserted!.createdAt })
      .where(eq(boardThreads.id, thread.id));
    return inserted!;
  });
  await notifyMentions(db, worldId, row.id, actor.userId, cleaned.mentioned);
  await notifyFollowers(db, worldId, thread, row.id, actor.userId, cleaned.mentioned);
  announce(worldId, thread.gmOnly);
  const { posts } = await postsOf(db, worldId, thread.id, actor.audience);
  return posts.find((p) => p.id === row.id)!;
}

async function loadPost(db: DbOrTx, worldId: string, postId: string, audience: Audience) {
  const [row] = await db
    .select({ post: boardPosts, thread: boardThreads })
    .from(boardPosts)
    .innerJoin(boardThreads, eq(boardThreads.id, boardPosts.threadId))
    .where(
      and(
        eq(boardPosts.id, postId),
        eq(boardPosts.worldId, worldId),
        isNull(boardPosts.deletedAt),
        threadWhere(worldId, audience),
      ),
    );
  if (!row) throw notFound('Post');
  return row;
}

export async function updatePost(
  db: DbOrTx,
  worldId: string,
  postId: string,
  actor: Actor,
  input: z.output<typeof boardPostUpdateSchema>,
): Promise<BoardPost> {
  const { post, thread } = await loadPost(db, worldId, postId, actor.audience);
  // Nobody rewrites what someone else said, not even the owner; they can remove it instead.
  if (post.authorId !== actor.userId) throw forbidden('You can only edit your own posts');
  if (thread.locked && !isGm(actor)) throw conflict('This thread is locked');
  const body = input.body ?? post.body;
  const asCharacterId =
    input.asCharacterId !== undefined ? input.asCharacterId : post.asCharacterId;
  const cleaned = await cleanBody(db, worldId, actor, thread.gmOnly, body, asCharacterId);
  const changed = cleaned.body !== post.body || asCharacterId !== post.asCharacterId;
  if (changed) {
    await db
      .update(boardPosts)
      .set({ body: cleaned.body, asCharacterId, editedAt: new Date() })
      .where(eq(boardPosts.id, post.id));
    // Only the people this edit adds are told; those mentioned before already were.
    const before = new Set(boardMentionedIds(post.body));
    await notifyMentions(
      db,
      worldId,
      post.id,
      actor.userId,
      cleaned.mentioned.filter((id) => !before.has(id)),
    );
    announce(worldId, thread.gmOnly);
  }
  const { posts } = await postsOf(db, worldId, thread.id, actor.audience);
  return posts.find((p) => p.id === post.id)!;
}

/** The author, or a GM. The post stays as "Post removed" so the thread still reads in order. */
export async function deletePost(
  db: DbOrTx,
  worldId: string,
  postId: string,
  actor: Actor,
): Promise<void> {
  const { post, thread } = await loadPost(db, worldId, postId, actor.audience);
  if (post.authorId !== actor.userId && !isGm(actor)) {
    throw forbidden('You can only remove your own posts');
  }
  if (thread.locked && !isGm(actor)) throw conflict('This thread is locked');
  await db.update(boardPosts).set({ deletedAt: new Date() }).where(eq(boardPosts.id, post.id));
  announce(worldId, thread.gmOnly);
}

// ---- Notifications -------------------------------------------------------------------

/**
 * A post as one line of plain words for this audience: mentions as `@Name`, and a link to an
 * entry by its name only if that audience can open the entry, otherwise `hidden`.
 */
export async function plainBodyFor(
  db: DbOrTx,
  worldId: string,
  body: string,
  audience: Audience,
  hidden: string = HIDDEN_ENTRY_TEXT,
): Promise<string> {
  const seen = await visibleEntries(db, worldId, audience, boardEntryIds(body));
  return boardPlainText(body, (id) => seen.get(id)?.name ?? hidden)
    .replace(/\s+/g, ' ')
    .trim();
}

/** The first words of a post, for a notification: mentions as `@Name`, links by the reader's view. */
export async function excerptFor(
  db: DbOrTx,
  worldId: string,
  body: string,
  audience: Audience,
): Promise<string> {
  const text = await plainBodyFor(db, worldId, body, audience);
  return text.length > 140 ? `${text.slice(0, 139)}…` : text;
}

// ---- Following ------------------------------------------------------------------------------

/**
 * Follow or mute one thread for this person. Whoever started a thread or posted in it follows it
 * unless they mute it; anyone else follows only if they choose to. Only what differs from that
 * default is stored.
 */
export async function setFollowing(
  db: DbOrTx,
  worldId: string,
  threadId: string,
  actor: Actor,
  following: boolean,
): Promise<{ following: boolean }> {
  const row = await loadThread(db, worldId, threadId, actor.audience);
  const [posted] = await db
    .select({ id: boardPosts.id })
    .from(boardPosts)
    .where(
      and(
        eq(boardPosts.threadId, row.id),
        eq(boardPosts.authorId, actor.userId),
        isNull(boardPosts.deletedAt),
      ),
    )
    .limit(1);
  const byDefault = row.authorId === actor.userId || Boolean(posted);
  if (following === byDefault) {
    await db
      .delete(boardFollows)
      .where(and(eq(boardFollows.threadId, row.id), eq(boardFollows.userId, actor.userId)));
  } else {
    const mode = following ? 'follow' : 'mute';
    await db
      .insert(boardFollows)
      .values({ threadId: row.id, userId: actor.userId, worldId, mode })
      .onConflictDoUpdate({
        target: [boardFollows.threadId, boardFollows.userId],
        set: { mode },
      });
  }
  return { following };
}

// ---- Search ---------------------------------------------------------------------------------

/**
 * Finds threads by their title and posts by their words, among what this audience may read: the
 * same `threadWhere` as every other read, so a GMs-only thread is found by the GMs alone, a
 * preview searches as the audience it shows, and a removed post is never found. Entry links hold
 * only an id, so no hidden entry's name is in what is searched or shown.
 */
export async function searchBoard(
  db: DbOrTx,
  worldId: string,
  actor: Actor,
  query: z.output<typeof boardSearchQuerySchema>,
): Promise<BoardSearchResult[]> {
  const prefix = toPrefixQuery(query.q);
  if (!prefix) return [];
  const tsquery = sql`to_tsquery('simple', ${prefix})`;
  const where = threadWhere(worldId, actor.audience);

  const titles = await db
    .select({ thread: boardThreads, authorName: user.name })
    .from(boardThreads)
    .leftJoin(user, eq(user.id, boardThreads.authorId))
    .where(and(where, sql`${boardThreads.searchVector} @@ ${tsquery}`))
    .orderBy(
      desc(sql`ts_rank(${boardThreads.searchVector}, ${tsquery})`),
      desc(boardThreads.lastPostAt),
    )
    .limit(query.limit);
  const hits = await db
    .select({ post: boardPosts, thread: boardThreads, authorName: user.name })
    .from(boardPosts)
    .innerJoin(boardThreads, eq(boardThreads.id, boardPosts.threadId))
    .leftJoin(user, eq(user.id, boardPosts.authorId))
    .where(
      and(
        where,
        eq(boardPosts.worldId, worldId),
        isNull(boardPosts.deletedAt),
        sql`${boardPosts.searchVector} @@ ${tsquery}`,
      ),
    )
    .orderBy(desc(sql`ts_rank(${boardPosts.searchVector}, ${tsquery})`), desc(boardPosts.createdAt))
    .limit(query.limit);

  const wanted = new Set<string>();
  for (const { post } of hits) {
    for (const id of boardEntryIds(post.body)) wanted.add(id);
    if (post.asCharacterId) wanted.add(post.asCharacterId);
  }
  const seen = await visibleEntries(db, worldId, actor.audience, [...wanted]);
  const terms = query.q.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

  const fromTitles = titles.map(({ thread, authorName }): BoardSearchResult => ({
    threadId: thread.id,
    threadTitle: thread.title,
    category: thread.category as BoardCategory,
    gmOnly: thread.gmOnly,
    postId: null,
    snippet: '',
    author: thread.authorId ? { id: thread.authorId, name: authorName ?? 'Someone' } : null,
    asCharacter: null,
    createdAt: thread.createdAt.toISOString(),
  }));
  const fromPosts = hits.map(({ post, thread, authorName }): BoardSearchResult => {
    const character = post.asCharacterId ? seen.get(post.asCharacterId) : undefined;
    const plain = boardPlainText(post.body, (id) => seen.get(id)?.name ?? null)
      .replace(/\s+/g, ' ')
      .trim();
    return {
      threadId: thread.id,
      threadTitle: thread.title,
      category: thread.category as BoardCategory,
      gmOnly: thread.gmOnly,
      postId: post.id,
      snippet: boardSnippet(plain, terms),
      author: post.authorId ? { id: post.authorId, name: authorName ?? 'Someone' } : null,
      asCharacter: character ? { id: post.asCharacterId!, ...character } : null,
      createdAt: post.createdAt.toISOString(),
    };
  });
  return [...fromTitles, ...fromPosts].slice(0, query.limit);
}

// ---- Export -----------------------------------------------------------------------------

/** Every thread and post, for the GM's own JSON copy. Removed posts keep their place, blank. */
export async function exportBoard(db: DbOrTx, worldId: string): Promise<BoardThreadExport[]> {
  const threads = await db
    .select({ thread: boardThreads, authorName: user.name })
    .from(boardThreads)
    .leftJoin(user, eq(user.id, boardThreads.authorId))
    .where(and(eq(boardThreads.worldId, worldId), isNull(boardThreads.deletedAt)))
    .orderBy(asc(boardThreads.createdAt), asc(boardThreads.id));
  if (threads.length === 0) return [];
  const posts = await db
    .select({ post: boardPosts, authorName: user.name })
    .from(boardPosts)
    .leftJoin(user, eq(user.id, boardPosts.authorId))
    .where(
      and(
        eq(boardPosts.worldId, worldId),
        inArray(
          boardPosts.threadId,
          threads.map((t) => t.thread.id),
        ),
      ),
    )
    .orderBy(asc(boardPosts.createdAt), asc(boardPosts.id));
  const byThread = new Map<string, BoardThreadExport['posts']>();
  for (const { post, authorName } of posts) {
    const removed = post.deletedAt !== null;
    const list = byThread.get(post.threadId) ?? [];
    list.push({
      id: post.id,
      authorName: authorName ?? null,
      body: removed ? '' : post.body,
      removed,
      asCharacterId: removed ? null : post.asCharacterId,
      editedAt: post.editedAt?.toISOString() ?? null,
      createdAt: post.createdAt.toISOString(),
    });
    byThread.set(post.threadId, list);
  }
  return threads.map(({ thread, authorName }) => ({
    id: thread.id,
    title: thread.title,
    category: thread.category as BoardCategory,
    pinned: thread.pinned,
    locked: thread.locked,
    gmOnly: thread.gmOnly,
    authorName: authorName ?? null,
    createdAt: thread.createdAt.toISOString(),
    posts: byThread.get(thread.id) ?? [],
  }));
}
