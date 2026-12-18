import {
  and,
  asc,
  count,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import type { z } from 'zod';
import {
  anchorForText,
  anchorText,
  hasRole,
  HIDDEN_ANCHOR,
  MAX_COMMENTS_PER_SUBJECT,
  mentionedUserIds,
  hasConditionalBlocks,
  normalizeCommentMentions,
  bodyForAudience,
  type Audience,
  type Comment,
  type commentCreateSchema,
  type commentUpdateSchema,
  type InboxThread,
  type MentionablePerson,
  type Role,
} from '@atlas/shared';
import { user } from '../../db/auth-schema';
import type { DbOrTx } from '../../db/client';
import { boards, comments, entities, manuscriptNodes } from '../../db/schema';
import { badRequest, conflict, forbidden, notFound } from '../../errors';
import { noteTeamChange, noteVisibleChange } from '../../lib/activity-scope';
import { publishWorldEvent } from '../../lib/world-events';
import { visibleTo } from '../../lib/visibility';
import { getToday } from '../calendar/service';
import { getRow as getBoardRow, visibleItemIds } from '../boards/service';
import { loadVariableValues } from '../variables/service';
import {
  announceNotifications,
  eligibleMembers,
  notifyForComment,
  notifyNewMentions,
} from '../notifications/service';

/** What a comment is about. On a board, `itemId` is the card or item the thread is pinned to. */
export type Subject = { kind: 'entity' | 'scene' | 'board'; id: string; itemId?: string | null };

/** What a new comment holds: the shared fields of an entry's and a board's. */
export interface CommentInput {
  body: string;
  parentId: string | null;
  anchor?: z.output<typeof commentCreateSchema>['anchor'];
  itemId?: string | null;
}

/** Who is acting, for the rules about editing and removing other people's comments. */
export interface Actor {
  userId: string;
  role: Role;
  audience: Audience;
}

type Row = {
  comment: typeof comments.$inferSelect;
  authorName: string | null;
};

function toComment({ comment, authorName }: Row): Comment {
  return {
    id: comment.id,
    parentId: comment.parentId,
    entityId: comment.entityId,
    nodeId: comment.nodeId,
    boardId: comment.boardId,
    itemId: comment.itemId,
    author: comment.authorId ? { id: comment.authorId, name: authorName ?? 'Someone' } : null,
    body: comment.body,
    anchor: comment.anchor ?? null,
    resolvedAt: comment.resolvedAt?.toISOString() ?? null,
    editedAt: comment.editedAt?.toISOString() ?? null,
    createdAt: comment.createdAt.toISOString(),
  };
}

const selectComments = (db: DbOrTx) =>
  db
    .select({ comment: comments, authorName: user.name })
    .from(comments)
    .leftJoin(user, eq(user.id, comments.authorId));

const subjectWhere = (worldId: string, subject: Subject): SQL =>
  and(
    eq(comments.worldId, worldId),
    subject.kind === 'entity'
      ? eq(comments.entityId, subject.id)
      : subject.kind === 'board'
        ? eq(comments.boardId, subject.id)
        : eq(comments.nodeId, subject.id),
  )!;

/** The subject a stored comment belongs to. */
const subjectOf = (comment: typeof comments.$inferSelect): Subject =>
  comment.entityId
    ? { kind: 'entity', id: comment.entityId }
    : comment.boardId
      ? { kind: 'board', id: comment.boardId, itemId: comment.itemId }
      : { kind: 'scene', id: comment.nodeId! };

/**
 * Comments on entries and scenes are for the owner, co-GMs and commenters. Boards are different:
 * whoever can see a board (the GM side, and players on a shared one) can talk about it. Everyone
 * else gets a plain refusal, as before.
 */
function assertMayComment(actor: Actor, subject: Subject) {
  if (subject.kind !== 'board' && !hasRole(actor.role, 'commenter')) throw forbidden();
}

/**
 * Tells the open pages of the people who can see this board comment that comments changed. A
 * comment on a board players cannot see, or on an item kept from them, goes to the GM side alone;
 * the hint carries nothing else.
 */
async function announceBoardComments(db: DbOrTx, worldId: string, subject: Subject) {
  if (subject.kind !== 'board') return;
  publishWorldEvent(worldId, 'canvas', { scope: await boardScope(db, worldId, subject) });
}

/** `player` (the GMs and players) when players can see what the comment is about, otherwise `gm`. */
async function boardScope(db: DbOrTx, worldId: string, subject: Subject): Promise<'player' | 'gm'> {
  const [board] = await db
    .select({ worldId: boards.worldId, doc: boards.doc, shared: boards.shared })
    .from(boards)
    .where(and(eq(boards.id, subject.id), eq(boards.worldId, worldId)));
  if (!board?.shared) return 'gm';
  if (!subject.itemId) return 'player';
  return (await visibleItemIds(db, board, 'player')).has(subject.itemId) ? 'player' : 'gm';
}

/**
 * The thing being discussed must exist and be something this person may see: an entry that is
 * live and visible to their audience, or a scene (which only the GM side can see).
 */
/**
 * Checks the person can see what a comment is about. Also notes who could see this entry, since
 * every change to a comment goes through here: the team is told only if readers could see it too.
 */
async function assertSubject(db: DbOrTx, worldId: string, subject: Subject, audience: Audience) {
  if (subject.kind === 'board') {
    // A board the person cannot see is a 404 (a player's boards are the shared ones; readers have
    // none), and so is a pinned item they are not given: its comments are not theirs to read.
    const board = await getBoardRow(db, worldId, subject.id, audience);
    if (subject.itemId && !(await visibleItemIds(db, board, audience)).has(subject.itemId)) {
      throw notFound('Item');
    }
    noteVisibleChange((await boardScope(db, worldId, subject)) === 'player' ? 'player' : 'gm');
    return;
  }
  if (subject.kind === 'entity') {
    const [found] = await db
      .select({ id: entities.id, visibility: entities.visibility })
      .from(entities)
      .where(
        and(
          eq(entities.id, subject.id),
          eq(entities.worldId, worldId),
          isNull(entities.deletedAt),
          visibleTo(entities.visibility, audience),
        ),
      );
    if (!found) throw notFound('Entry');
    noteTeamChange(found.visibility);
    return;
  }
  const [found] = await db
    .select({ id: manuscriptNodes.id })
    .from(manuscriptNodes)
    .where(
      and(
        eq(manuscriptNodes.id, subject.id),
        eq(manuscriptNodes.worldId, worldId),
        eq(manuscriptNodes.kind, 'scene'),
      ),
    );
  if (!found || audience !== 'gm') throw notFound('Scene');
}

/**
 * The comments with each passage anchor as this audience may have it. The GM side gets them as
 * written. Anyone else gets the quote only if it is in the article as they are sent it (secret
 * blocks taken out and conditional ones judged by the variables), with the surrounding words taken from that text too; otherwise the words are
 * left out and the thread reads as a removed passage. A passage that sits in a secret block is
 * therefore never quoted to people who cannot read it.
 */
async function withAnchorsFor(db: DbOrTx, list: Comment[], audience: Audience): Promise<Comment[]> {
  if (audience === 'gm') return list;
  const entityIds = [
    ...new Set(list.filter((c) => c.anchor && c.entityId).map((c) => c.entityId!)),
  ];
  const texts = new Map<string, string>();
  if (entityIds.length > 0) {
    const rows = await db
      .select({ id: entities.id, worldId: entities.worldId, body: entities.body })
      .from(entities)
      .where(inArray(entities.id, entityIds));
    // "Show only when" blocks are judged by the world's variables, as in the article they are sent.
    const variables = new Map<string, Awaited<ReturnType<typeof loadVariableValues>>>();
    for (const row of rows) {
      if (hasConditionalBlocks(row.body) && !variables.has(row.worldId)) {
        variables.set(row.worldId, await loadVariableValues(db, row.worldId));
      }
      // The same article as they are sent: blocks that wait for an in-world date the world's
      // today has not reached are gone too, so a quote cannot give their words away.
      texts.set(
        row.id,
        anchorText(
          bodyForAudience(
            row.body,
            variables.get(row.worldId) ?? null,
            await getToday(db, row.worldId),
          ),
        ),
      );
    }
  }
  return list.map((c) => {
    if (!c.anchor) return c;
    const text = c.entityId ? texts.get(c.entityId) : undefined;
    return { ...c, anchor: text === undefined ? HIDDEN_ANCHOR : anchorForText(c.anchor, text) };
  });
}

/**
 * On a board, the threads pinned to an item this audience is not given are left out: the GM side
 * reads all of them, a player only the ones about the board as a whole and about items they see.
 */
async function onlyVisibleItems(
  db: DbOrTx,
  worldId: string,
  subject: Subject,
  list: Comment[],
  audience: Audience,
): Promise<Comment[]> {
  if (subject.kind !== 'board' || audience === 'gm' || !list.some((c) => c.itemId)) return list;
  const board = await getBoardRow(db, worldId, subject.id, audience);
  const seen = await visibleItemIds(db, board, audience);
  return list.filter((c) => !c.itemId || seen.has(c.itemId));
}

export async function listComments(
  db: DbOrTx,
  worldId: string,
  subject: Subject,
  audience: Audience,
): Promise<Comment[]> {
  await assertSubject(db, worldId, subject, audience);
  const rows = await selectComments(db)
    .where(subjectWhere(worldId, subject))
    .orderBy(asc(comments.createdAt), asc(comments.id));
  const list = await onlyVisibleItems(db, worldId, subject, rows.map(toComment), audience);
  return withAnchorsFor(db, list, audience);
}

/** The people who can be mentioned on this entry or scene: a name and an id each, never an email. */
export async function listMentionable(
  db: DbOrTx,
  worldId: string,
  subject: Subject,
  audience: Audience,
): Promise<MentionablePerson[]> {
  await assertSubject(db, worldId, subject, audience);
  const people = await eligibleMembers(db, worldId, subject);
  return [...people]
    .map(([id, name]) => ({ id, name }))
    .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

export async function createComment(
  db: DbOrTx,
  worldId: string,
  subject: Subject,
  actor: Actor,
  input: CommentInput,
): Promise<Comment> {
  assertMayComment(actor, subject);
  // A board is checked once its pin is known, so only the most specific audience is noted.
  if (subject.kind !== 'board') await assertSubject(db, worldId, subject, actor.audience);
  if (input.anchor && input.parentId) {
    throw badRequest('Only the start of a thread can point at a passage');
  }
  if (input.anchor && subject.kind === 'board') {
    throw badRequest('A board comment cannot point at a passage');
  }
  let itemId: string | null = null;
  if (input.parentId) {
    const [parent] = await db
      .select({ id: comments.id, parentId: comments.parentId, itemId: comments.itemId })
      .from(comments)
      .where(and(eq(comments.id, input.parentId), subjectWhere(worldId, subject)));
    if (!parent) throw notFound('Comment');
    if (parent.parentId !== null) throw badRequest('Reply to the start of the thread');
    // A reply stays with its thread's pin, whatever the request says.
    itemId = parent.itemId;
  } else if (subject.kind === 'board') {
    itemId = input.itemId ?? null;
  }
  if (subject.kind === 'board') {
    subject = { ...subject, itemId };
    // The board, and the pinned item, must be ones this person is given (a reply to a thread
    // they cannot see is a 404).
    await assertSubject(db, worldId, subject, actor.audience);
  }
  const [{ total } = { total: 0 }] = await db
    .select({ total: count() })
    .from(comments)
    .where(subjectWhere(worldId, subject));
  if (total >= MAX_COMMENTS_PER_SUBJECT) {
    throw conflict(`There are already ${MAX_COMMENTS_PER_SUBJECT} comments here.`);
  }
  // Mentions are checked here, never taken on trust: only people who may be told about this
  // entry or scene stay mentions, and the rest become plain words.
  const eligible = await eligibleMembers(db, worldId, subject);
  const { body, ids: mentioned } = normalizeCommentMentions(input.body, eligible);
  const [row] = await db
    .insert(comments)
    .values({
      worldId,
      entityId: subject.kind === 'entity' ? subject.id : null,
      nodeId: subject.kind === 'scene' ? subject.id : null,
      boardId: subject.kind === 'board' ? subject.id : null,
      itemId: subject.kind === 'board' ? itemId : null,
      parentId: input.parentId,
      authorId: actor.userId,
      body,
      anchor: input.anchor ?? null,
    })
    .returning({ id: comments.id });
  const told = await notifyForComment(db, {
    worldId,
    commentId: row!.id,
    actorId: actor.userId,
    eligible,
    mentioned,
    parentId: input.parentId,
  });
  announceNotifications(worldId, told);
  await announceBoardComments(db, worldId, subject);
  const [created] = await withAnchorsFor(
    db,
    [await getComment(db, worldId, row!.id)],
    actor.audience,
  );
  return created!;
}

async function getRow(db: DbOrTx, worldId: string, id: string): Promise<Row> {
  const [row] = await selectComments(db).where(
    and(eq(comments.id, id), eq(comments.worldId, worldId)),
  );
  if (!row) throw notFound('Comment');
  return row;
}

async function getComment(db: DbOrTx, worldId: string, id: string): Promise<Comment> {
  return toComment(await getRow(db, worldId, id));
}

/** Loads a comment and checks the person can still see what it is about. */
async function getVisibleRow(db: DbOrTx, worldId: string, id: string, audience: Audience) {
  const row = await getRow(db, worldId, id);
  const subject = subjectOf(row.comment);
  await assertSubject(db, worldId, subject, audience);
  return { ...row, subject };
}

export async function updateComment(
  db: DbOrTx,
  worldId: string,
  id: string,
  actor: Actor,
  input: z.output<typeof commentUpdateSchema>,
): Promise<Comment> {
  const { comment, subject } = await getVisibleRow(db, worldId, id, actor.audience);
  assertMayComment(actor, subject);
  const isAuthor = comment.authorId === actor.userId;
  const set: Partial<typeof comments.$inferInsert> = {};
  let eligible = new Map<string, string>();

  if (input.body !== undefined) {
    // Nobody rewrites what someone else said, not even the owner; they can remove it instead.
    if (!isAuthor) throw forbidden('You can only edit your own comments');
    eligible = await eligibleMembers(db, worldId, subject);
    const cleaned = normalizeCommentMentions(input.body, eligible).body;
    if (cleaned !== comment.body) {
      set.body = cleaned;
      set.editedAt = new Date();
    }
  }
  if (input.resolved !== undefined) {
    if (comment.parentId !== null) throw badRequest('Resolve the thread, not a single reply');
    if (!isAuthor && !hasRole(actor.role, 'editor')) {
      throw forbidden('Only the author or a co-GM can resolve this thread');
    }
    if (input.resolved !== (comment.resolvedAt !== null)) {
      set.resolvedAt = input.resolved ? new Date() : null;
    }
  }
  if (Object.keys(set).length > 0) {
    await db
      .update(comments)
      .set(set)
      .where(and(eq(comments.id, id), eq(comments.worldId, worldId)));
  }
  if (set.body !== undefined) {
    // Only the people this edit adds are told; those mentioned before already were.
    const before = new Set(mentionedUserIds(comment.body));
    const told = await notifyNewMentions(db, {
      worldId,
      commentId: id,
      actorId: actor.userId,
      eligible,
      added: mentionedUserIds(set.body).filter((who) => !before.has(who)),
    });
    announceNotifications(worldId, told);
  }
  await announceBoardComments(db, worldId, subject);
  const [updated] = await withAnchorsFor(db, [await getComment(db, worldId, id)], actor.audience);
  return updated!;
}

/** The author, or a co-GM or the owner. Removing the first comment of a thread removes its replies. */
export async function deleteComment(
  db: DbOrTx,
  worldId: string,
  id: string,
  actor: Actor,
): Promise<void> {
  const { comment, subject } = await getVisibleRow(db, worldId, id, actor.audience);
  assertMayComment(actor, subject);
  if (comment.authorId !== actor.userId && !hasRole(actor.role, 'editor')) {
    throw forbidden('You can only remove your own comments');
  }
  await db.delete(comments).where(and(eq(comments.id, id), eq(comments.worldId, worldId)));
  await announceBoardComments(db, worldId, subject);
}

/**
 * Threads across the world for the comment inbox, newest activity first. Only threads about
 * something the person can see are listed.
 */
export async function listInbox(
  db: DbOrTx,
  worldId: string,
  audience: Audience,
  status: 'open' | 'resolved' | 'all',
  page: { limit: number; offset: number } = { limit: 100, offset: 0 },
): Promise<InboxThread[]> {
  const statusWhere =
    status === 'open'
      ? isNull(comments.resolvedAt)
      : status === 'resolved'
        ? isNotNull(comments.resolvedAt)
        : undefined;
  // Who may see what is decided here, in the query, so a page is always a full page of visible
  // threads. A trashed entry has no row from the join; only a GM sees scene threads.
  const seen =
    audience === 'gm'
      ? or(
          isNotNull(entities.id),
          and(isNull(comments.entityId), isNotNull(manuscriptNodes.id)),
          isNotNull(boards.id),
        )
      : and(
          isNotNull(comments.entityId),
          isNotNull(entities.id),
          visibleTo(entities.visibility, audience),
        );
  const visible = await db
    .select({
      comment: comments,
      authorName: user.name,
      entityName: entities.name,
      entityType: entities.typeId,
      sceneTitle: manuscriptNodes.title,
      boardName: boards.name,
    })
    .from(comments)
    .leftJoin(user, eq(user.id, comments.authorId))
    .leftJoin(entities, and(eq(entities.id, comments.entityId), isNull(entities.deletedAt)))
    .leftJoin(manuscriptNodes, eq(manuscriptNodes.id, comments.nodeId))
    .leftJoin(boards, eq(boards.id, comments.boardId))
    .where(and(eq(comments.worldId, worldId), isNull(comments.parentId), statusWhere, seen))
    .orderBy(desc(comments.createdAt), desc(comments.id))
    .limit(page.limit)
    .offset(page.offset);
  if (visible.length === 0) return [];

  const counts = await db
    .select({ parentId: comments.parentId, replies: sql<number>`count(*)::int` })
    .from(comments)
    .where(
      inArray(
        comments.parentId,
        visible.map((row) => row.comment.id),
      ),
    )
    .groupBy(comments.parentId);
  const replyCount = new Map(counts.map((c) => [c.parentId, c.replies]));

  const shown = await withAnchorsFor(db, visible.map(toComment), audience);
  return visible.map((row, index) => ({
    comment: shown[index]!,
    replyCount: replyCount.get(row.comment.id) ?? 0,
    subject: row.comment.entityId
      ? {
          kind: 'entity' as const,
          id: row.comment.entityId,
          title: row.entityName!,
          typeId: row.entityType,
        }
      : row.comment.boardId
        ? { kind: 'board' as const, id: row.comment.boardId, title: row.boardName!, typeId: null }
        : {
            kind: 'scene' as const,
            id: row.comment.nodeId!,
            title: row.sceneTitle!,
            typeId: null,
          },
  }));
}

/** Every comment in the world, oldest first, for the export. Comments on trashed entries wait with them. */
export async function listAllComments(db: DbOrTx, worldId: string): Promise<Comment[]> {
  const rows = await selectComments(db)
    .leftJoin(entities, eq(entities.id, comments.entityId))
    .where(and(eq(comments.worldId, worldId), isNull(entities.deletedAt)))
    .orderBy(asc(comments.createdAt), asc(comments.id));
  return rows.map(toComment);
}
