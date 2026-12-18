import { and, desc, eq, inArray, isNotNull, isNull, or, sql, type SQL } from 'drizzle-orm';
import {
  audienceForRole,
  canSee,
  commentPlainText,
  hasRole,
  isShownByDay,
  ROLES,
  type NotificationItem,
  type NotificationKind,
  type NotificationPage,
  type Role,
} from '@atlas/shared';
import { user } from '../../db/auth-schema';
import type { DbOrTx } from '../../db/client';
import {
  boardPosts,
  boards,
  boardThreads,
  comments,
  entities,
  manuscriptNodes,
  notifications,
  worldMembers,
} from '../../db/schema';
import { badRequest, notFound } from '../../errors';
import { visibleTo } from '../../lib/visibility';
import { getToday } from '../calendar/service';
import { publishWorldEvent } from '../../lib/world-events';
import { excerptFor } from '../party-board/service';
import { visibleItemIds } from '../boards/service';

/*
 * Notifications are in-app only. No email is sent: a later step could mail a digest of unread
 * notifications (with a per-person opt-out), reading the same rows through `listNotifications`.
 */

/** What a comment is about. On a board, `itemId` is the card or item the thread is pinned to. */
export type NotifySubject = {
  kind: 'entity' | 'scene' | 'board';
  id: string;
  itemId?: string | null;
};

/** Comments on entries and scenes are for the owner, co-GMs and commenters, so only they can be told about one. */
const COMMENTING_ROLES: readonly Role[] = ROLES.filter((role) => hasRole(role, 'commenter'));
/**
 * Boards are seen by the GM side and by players (readers and commenters have none), so those are
 * the people who comment on one and can be told about a comment.
 */
const BOARD_COMMENTING_ROLES: readonly Role[] = ROLES.filter(
  (role) => audienceForRole(role) !== 'reader',
);

/**
 * The people who may be mentioned on, and told about, one entry or scene right now: members whose
 * role comments at all and whose view of the world includes the subject. A player never counts
 * (comments are not for them), and nobody does for a GM-only or hidden entry unless they are a GM.
 * Returns each person's id and display name; never anything else about them (no email).
 */
export async function eligibleMembers(
  db: DbOrTx,
  worldId: string,
  subject: NotifySubject,
): Promise<Map<string, string>> {
  const members = await db
    .select({ id: worldMembers.userId, role: worldMembers.role, name: user.name })
    .from(worldMembers)
    .innerJoin(user, eq(user.id, worldMembers.userId))
    .where(
      and(
        eq(worldMembers.worldId, worldId),
        inArray(worldMembers.role, [
          ...(subject.kind === 'board' ? BOARD_COMMENTING_ROLES : COMMENTING_ROLES),
        ]),
      ),
    );

  let canSeeSubject: (role: Role) => boolean;
  if (subject.kind === 'entity') {
    const [entry] = await db
      .select({ visibility: entities.visibility, revealDay: entities.revealDay })
      .from(entities)
      .where(
        and(eq(entities.id, subject.id), eq(entities.worldId, worldId), isNull(entities.deletedAt)),
      );
    if (!entry) return new Map();
    // An entry waiting for an in-world date the world's today has not reached is the GM's alone.
    const today = entry.revealDay === null ? null : await getToday(db, worldId);
    canSeeSubject = (role) => {
      const audience = audienceForRole(role);
      return canSee(audience, entry.visibility) && isShownByDay(audience, entry.revealDay, today);
    };
  } else if (subject.kind === 'board') {
    const [board] = await db
      .select({ worldId: boards.worldId, doc: boards.doc, shared: boards.shared })
      .from(boards)
      .where(and(eq(boards.id, subject.id), eq(boards.worldId, worldId)));
    if (!board) return new Map();
    // A player sees a shared board and, on it, only the items the GM has not kept back.
    const playerSees =
      board.shared &&
      (!subject.itemId || (await visibleItemIds(db, board, 'player')).has(subject.itemId));
    canSeeSubject = (role) => audienceForRole(role) === 'gm' || playerSees;
  } else {
    // Scenes belong to the manuscript, which only the GM side has.
    const [scene] = await db
      .select({ id: manuscriptNodes.id })
      .from(manuscriptNodes)
      .where(and(eq(manuscriptNodes.id, subject.id), eq(manuscriptNodes.worldId, worldId)));
    if (!scene) return new Map();
    canSeeSubject = (role) => audienceForRole(role) === 'gm';
  }
  return new Map(members.filter((m) => canSeeSubject(m.role)).map((m) => [m.id, m.name]));
}

/**
 * Writes the notifications for a comment that was just written and tells those people's open
 * pages. `mentioned` and the thread's earlier writers must already be limited to `eligible`
 * people. The writer is never told, and a person who is both mentioned and in the thread gets one
 * notification, as a mention. Returns who was notified.
 */
export async function notifyForComment(
  db: DbOrTx,
  input: {
    worldId: string;
    commentId: string;
    actorId: string;
    eligible: ReadonlyMap<string, string>;
    mentioned: readonly string[];
    /** The comment that starts the thread, when this is a reply. */
    parentId: string | null;
  },
): Promise<string[]> {
  const rows = new Map<string, NotificationKind>();
  for (const id of input.mentioned) {
    if (id !== input.actorId && input.eligible.has(id)) rows.set(id, 'mention');
  }
  if (input.parentId) {
    const writers = await db
      .select({ authorId: comments.authorId })
      .from(comments)
      .where(
        and(
          eq(comments.worldId, input.worldId),
          or(eq(comments.id, input.parentId), eq(comments.parentId, input.parentId)),
          isNotNull(comments.authorId),
        ),
      );
    for (const { authorId } of writers) {
      if (!authorId || authorId === input.actorId || !input.eligible.has(authorId)) continue;
      if (!rows.has(authorId)) rows.set(authorId, 'reply');
    }
  }
  if (rows.size === 0) return [];
  await db
    .insert(notifications)
    .values(
      [...rows].map(([userId, kind]) => ({
        worldId: input.worldId,
        userId,
        kind,
        commentId: input.commentId,
        actorId: input.actorId,
      })),
    )
    .onConflictDoNothing();
  return [...rows.keys()];
}

/**
 * People newly mentioned by an edit. Someone already told of this comment as a thread member is
 * moved up to a mention and shown as unread again; someone already mentioned is left alone.
 */
export async function notifyNewMentions(
  db: DbOrTx,
  input: {
    worldId: string;
    commentId: string;
    actorId: string;
    eligible: ReadonlyMap<string, string>;
    added: readonly string[];
  },
): Promise<string[]> {
  const ids = input.added.filter((id) => id !== input.actorId && input.eligible.has(id));
  if (ids.length === 0) return [];
  await db
    .insert(notifications)
    .values(
      ids.map((userId) => ({
        worldId: input.worldId,
        userId,
        kind: 'mention' satisfies NotificationKind,
        commentId: input.commentId,
        actorId: input.actorId,
      })),
    )
    .onConflictDoUpdate({
      target: [notifications.userId, notifications.commentId],
      set: { kind: 'mention', readAt: null, actorId: input.actorId, createdAt: sql`now()` },
      setWhere: sql`${notifications.kind} <> 'mention'`,
    });
  return ids;
}

/** A hint, for these people only, to ask for their notifications again. */
export const announceNotifications = (worldId: string, userIds: readonly string[]) =>
  publishWorldEvent(worldId, 'notifications', { userIds });

// ---- Reading ---------------------------------------------------------------------

/**
 * Only what the person can still see, judged now and not when it was written. For a comment: they
 * must still comment at all, and the entry must still be live and visible to them (or, for a
 * scene, they must still be on the GM side). For a mention on the party board: the post and its
 * thread must still be there, and a GM-only thread only counts for the GMs.
 */
function stillVisible(role: Role): SQL {
  const audience = audienceForRole(role);
  const onEntry = and(
    isNotNull(comments.entityId),
    isNotNull(entities.id),
    visibleTo(entities.visibility, audience),
  );
  const onScene =
    audience === 'gm' ? and(isNotNull(comments.nodeId), isNotNull(manuscriptNodes.id)) : sql`false`;
  // A board is seen by the GM side, and by players when it is shared. A comment pinned to one
  // item is checked against that item too, afterwards (see `pinnedOutOfSight`).
  const onBoard =
    audience === 'reader'
      ? sql`false`
      : and(
          isNotNull(comments.boardId),
          isNotNull(boards.id),
          audience === 'gm' ? undefined : eq(boards.shared, true),
        );
  const comment = and(
    isNotNull(notifications.commentId),
    isNotNull(comments.id),
    or(hasRole(role, 'commenter') ? or(onEntry, onScene) : sql`false`, onBoard),
  );
  const board = and(
    isNotNull(notifications.boardPostId),
    isNotNull(boardPosts.id),
    isNull(boardPosts.deletedAt),
    isNotNull(boardThreads.id),
    isNull(boardThreads.deletedAt),
    audience === 'gm' ? undefined : eq(boardThreads.gmOnly, false),
  );
  return or(comment, board)!;
}

const AT_KEY = sql<string>`to_char(${notifications.createdAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
const CURSOR = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z)\|([0-9a-f-]{36})$/;

const EXCERPT_LENGTH = 140;
const excerptOf = (body: string): string => {
  const text = commentPlainText(body).replace(/\s+/g, ' ').trim();
  return text.length > EXCERPT_LENGTH ? `${text.slice(0, EXCERPT_LENGTH - 1)}…` : text;
};

const joined = (db: DbOrTx) =>
  db
    .select({
      notification: notifications,
      atKey: AT_KEY,
      comment: comments,
      board: boards,
      post: boardPosts,
      thread: boardThreads,
      actorName: user.name,
      entityName: entities.name,
      entityType: entities.typeId,
      sceneTitle: manuscriptNodes.title,
    })
    .from(notifications)
    .leftJoin(comments, eq(comments.id, notifications.commentId))
    .leftJoin(boardPosts, eq(boardPosts.id, notifications.boardPostId))
    .leftJoin(boardThreads, eq(boardThreads.id, boardPosts.threadId))
    .leftJoin(user, eq(user.id, notifications.actorId))
    .leftJoin(entities, and(eq(entities.id, comments.entityId), isNull(entities.deletedAt)))
    .leftJoin(manuscriptNodes, eq(manuscriptNodes.id, comments.nodeId))
    .leftJoin(boards, eq(boards.id, comments.boardId));

/**
 * Of comments pinned to an item of a board, which ones this audience may no longer see: the item
 * is marked GM-only, is a card for an entry hidden from them, or is gone. The GM side sees all.
 */
async function pinnedOutOfSight<T extends { boardId: string | null; itemId: string | null }>(
  db: DbOrTx,
  role: Role,
  comment: readonly T[],
): Promise<(row: T) => boolean> {
  const audience = audienceForRole(role);
  const pinned = comment.filter((row) => row.boardId && row.itemId);
  if (audience === 'gm' || pinned.length === 0) return () => false;
  const boardIds = [...new Set(pinned.map((row) => row.boardId!))];
  const rows = await db
    .select({ id: boards.id, worldId: boards.worldId, doc: boards.doc })
    .from(boards)
    .where(inArray(boards.id, boardIds));
  const seen = new Map<string, Set<string>>();
  for (const row of rows) seen.set(row.id, await visibleItemIds(db, row, audience));
  return (row) =>
    !!row.boardId && !!row.itemId && !(seen.get(row.boardId)?.has(row.itemId) ?? false);
}

export async function listNotifications(
  db: DbOrTx,
  worldId: string,
  userId: string,
  role: Role,
  options: { before?: string; limit: number },
): Promise<NotificationPage> {
  const cursor = options.before ? CURSOR.exec(options.before) : null;
  if (options.before && !cursor) throw badRequest('That page marker is not valid');

  const rows = await joined(db)
    .where(
      and(
        eq(notifications.userId, userId),
        eq(notifications.worldId, worldId),
        stillVisible(role),
        cursor
          ? sql`(${notifications.createdAt}, ${notifications.id}) < (${cursor[1]}::timestamptz, ${cursor[2]}::uuid)`
          : undefined,
      ),
    )
    .orderBy(desc(notifications.createdAt), desc(notifications.id))
    .limit(options.limit + 1);

  const page = rows.slice(0, options.limit);
  const last = page[page.length - 1];
  const outOfSight = await pinnedOutOfSight(
    db,
    role,
    page.flatMap((row) => (row.comment ? [row.comment] : [])),
  );
  return {
    items: await Promise.all(
      page
        .filter((row) => !(row.comment && outOfSight(row.comment)))
        .map(async (row): Promise<NotificationItem> => {
          const base = {
            id: row.notification.id,
            kind: row.notification.kind as NotificationKind,
            readAt: row.notification.readAt?.toISOString() ?? null,
            createdAt: row.notification.createdAt.toISOString(),
            actor: row.notification.actorId
              ? { id: row.notification.actorId, name: row.actorName ?? 'Someone' }
              : null,
          };
          if (row.post && row.thread) {
            return {
              ...base,
              commentId: null,
              postId: row.post.id,
              threadId: row.thread.id,
              // Links to entries are named as this person may see them, or not named at all.
              excerpt: await excerptFor(db, worldId, row.post.body, audienceForRole(role)),
              subject: { kind: 'board', id: row.thread.id, title: row.thread.title, typeId: null },
            };
          }
          const comment = row.comment!;
          return {
            ...base,
            commentId: comment.id,
            postId: null,
            threadId: comment.parentId ?? comment.id,
            excerpt: excerptOf(comment.body),
            subject: comment.entityId
              ? {
                  kind: 'entity',
                  id: comment.entityId,
                  title: row.entityName!,
                  typeId: row.entityType,
                }
              : comment.boardId
                ? { kind: 'canvas', id: comment.boardId, title: row.board!.name, typeId: null }
                : { kind: 'scene', id: comment.nodeId!, title: row.sceneTitle!, typeId: null },
          };
        }),
    ),
    nextCursor:
      rows.length > options.limit && last ? `${last.atKey}|${last.notification.id}` : null,
  };
}

export async function countUnread(
  db: DbOrTx,
  worldId: string,
  userId: string,
  role: Role,
): Promise<number> {
  const [row] = await db
    .select({ total: sql<number>`count(*)::int` })
    .from(notifications)
    .leftJoin(comments, eq(comments.id, notifications.commentId))
    .leftJoin(boardPosts, eq(boardPosts.id, notifications.boardPostId))
    .leftJoin(boardThreads, eq(boardThreads.id, boardPosts.threadId))
    .leftJoin(entities, and(eq(entities.id, comments.entityId), isNull(entities.deletedAt)))
    .leftJoin(manuscriptNodes, eq(manuscriptNodes.id, comments.nodeId))
    .leftJoin(boards, eq(boards.id, comments.boardId))
    .where(
      and(
        eq(notifications.userId, userId),
        eq(notifications.worldId, worldId),
        isNull(notifications.readAt),
        stillVisible(role),
      ),
    );
  let total = row?.total ?? 0;
  // Unread comments pinned to board items a player may no longer see do not count.
  if (audienceForRole(role) !== 'gm') {
    const pinned = await db
      .select({ boardId: comments.boardId, itemId: comments.itemId })
      .from(notifications)
      .innerJoin(comments, eq(comments.id, notifications.commentId))
      .innerJoin(boards, eq(boards.id, comments.boardId))
      .where(
        and(
          eq(notifications.userId, userId),
          eq(notifications.worldId, worldId),
          isNull(notifications.readAt),
          isNotNull(comments.itemId),
          // The same rule as `stillVisible`: only players, and only a board shared with them.
          audienceForRole(role) === 'player' ? eq(boards.shared, true) : sql`false`,
        ),
      );
    const outOfSight = await pinnedOutOfSight(db, role, pinned);
    total -= pinned.filter(outOfSight).length;
  }
  return total;
}

/** Marks one of the person's own notifications as read. Anyone else's is "not found". */
export async function markRead(
  db: DbOrTx,
  worldId: string,
  userId: string,
  id: string,
): Promise<void> {
  const updated = await db
    .update(notifications)
    .set({ readAt: sql`coalesce(${notifications.readAt}, now())` })
    .where(
      and(
        eq(notifications.id, id),
        eq(notifications.userId, userId),
        eq(notifications.worldId, worldId),
      ),
    )
    .returning({ id: notifications.id });
  if (updated.length === 0) throw notFound('Notification');
}

export async function markAllRead(db: DbOrTx, worldId: string, userId: string): Promise<void> {
  await db
    .update(notifications)
    .set({ readAt: sql`now()` })
    .where(
      and(
        eq(notifications.userId, userId),
        eq(notifications.worldId, worldId),
        isNull(notifications.readAt),
      ),
    );
}
