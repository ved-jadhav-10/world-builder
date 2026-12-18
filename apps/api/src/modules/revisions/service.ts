import { createHash } from 'node:crypto';
import { and, desc, eq, inArray, sql, type SQL } from 'drizzle-orm';
import { ZodError, type z } from 'zod';
import {
  countWords,
  MAX_AUTO_REVISIONS,
  MAX_BOARD_AUTO_REVISIONS,
  MAX_BOARD_NAMED_REVISIONS,
  MAX_BOARD_RESTORE_COPIES,
  MAX_NAMED_REVISIONS,
  MAX_RESTORE_COPIES,
  REVISION_WINDOW_MINUTES,
  richTextBlocks,
  type BoardDoc,
  type BoardRevisionContent,
  type Entity,
  type entityUpdateSchema,
  type ChapterRevisionContent,
  type EntityRevisionContent,
  type RevisionDetail,
  type RevisionKind,
  type RevisionSummary,
  type RichTextDoc,
  type SceneRevisionContent,
} from '@atlas/shared';
import type { DbOrTx } from '../../db/client';
import { boards, entities, manuscriptNodes, revisions } from '../../db/schema';
import { user } from '../../db/auth-schema';
import { badRequest, notFound } from '../../errors';
import { getEntityRow, updateEntity } from '../entities/service';
import { saveSceneBody, updateNode } from '../manuscript/service';

/**
 * What has a history: an entry, a scene of the manuscript, a chapter's title and synopsis, or a
 * board's arrangement.
 */
export interface Subject {
  kind: 'entity' | 'scene' | 'chapter' | 'board';
  id: string;
}

export interface Snapshot {
  content: Record<string, unknown>;
  title: string;
  words: number;
}

export const subjectWhere = (worldId: string, subject: Subject): SQL | undefined =>
  and(
    eq(revisions.worldId, worldId),
    subject.kind === 'entity'
      ? eq(revisions.entityId, subject.id)
      : subject.kind === 'board'
        ? eq(revisions.boardId, subject.id)
        : eq(revisions.nodeId, subject.id),
  );

/** How many versions of each kind a subject keeps. A board's are big, so it keeps fewer. */
const caps = (subject: Subject) =>
  subject.kind === 'board'
    ? {
        auto: MAX_BOARD_AUTO_REVISIONS,
        named: MAX_BOARD_NAMED_REVISIONS,
        restore: MAX_BOARD_RESTORE_COPIES,
      }
    : { auto: MAX_AUTO_REVISIONS, named: MAX_NAMED_REVISIONS, restore: MAX_RESTORE_COPIES };

/** What a board's version holds, and what the list shows of it: the name, and how many items. */
export function boardSnapshot(row: { name: string; doc: BoardDoc }): Snapshot {
  const content: BoardRevisionContent = { doc: row.doc };
  return {
    content: content as unknown as Record<string, unknown>,
    title: row.name,
    words: row.doc.items.length,
  };
}

export const hashOf = (content: unknown) =>
  createHash('sha256').update(JSON.stringify(content)).digest('hex').slice(0, 32);

/** The history belongs to a live thing; a missing entry or scene is a 404. */
export async function snapshot(db: DbOrTx, worldId: string, subject: Subject): Promise<Snapshot> {
  if (subject.kind === 'board') {
    const [row] = await db
      .select({ name: boards.name, doc: boards.doc })
      .from(boards)
      .where(and(eq(boards.id, subject.id), eq(boards.worldId, worldId)));
    if (!row) throw notFound('Board');
    return boardSnapshot(row);
  }
  if (subject.kind === 'entity') {
    const [row] = await db
      .select()
      .from(entities)
      .where(and(eq(entities.id, subject.id), eq(entities.worldId, worldId)));
    if (!row) throw notFound('Entry');
    const content: EntityRevisionContent = {
      typeId: row.typeId,
      name: row.name,
      aliases: row.aliases,
      summary: row.summary,
      fields: row.fields,
      body: row.body ?? null,
      startDay: row.startDay,
      endDay: row.endDay,
    };
    return {
      content: content as unknown as Record<string, unknown>,
      title: row.name,
      words: countWords(`${row.summary}\n${richTextBlocks(row.body).join('\n')}`),
    };
  }
  const [row] = await db
    .select()
    .from(manuscriptNodes)
    .where(
      and(
        eq(manuscriptNodes.id, subject.id),
        eq(manuscriptNodes.worldId, worldId),
        eq(manuscriptNodes.kind, subject.kind),
      ),
    );
  if (!row) throw notFound(subject.kind === 'chapter' ? 'Chapter' : 'Scene');
  // A chapter has no text of its own: its title and synopsis are what its versions keep.
  const content: SceneRevisionContent | ChapterRevisionContent =
    subject.kind === 'chapter'
      ? { title: row.title, summary: row.summary }
      : { title: row.title, summary: row.summary, body: row.body ?? null };
  return {
    content: content as unknown as Record<string, unknown>,
    title: row.title,
    words: row.wordCount,
  };
}

export async function latestRevision(db: DbOrTx, worldId: string, subject: Subject) {
  const [row] = await db
    .select({
      id: revisions.id,
      kind: revisions.kind,
      contentHash: revisions.contentHash,
      createdBy: revisions.createdBy,
      // Compared in the database, so the app server's clock does not matter.
      fresh: sql<boolean>`${revisions.createdAt} > now() - make_interval(mins => ${REVISION_WINDOW_MINUTES})`,
    })
    .from(revisions)
    .where(subjectWhere(worldId, subject))
    .orderBy(desc(revisions.createdAt), desc(revisions.id))
    .limit(1);
  return row;
}

export async function insertRevision(
  db: DbOrTx,
  worldId: string,
  subject: Subject,
  kind: RevisionKind,
  label: string,
  snap: Snapshot,
  userId: string | null,
) {
  await db.insert(revisions).values({
    worldId,
    entityId: subject.kind === 'entity' ? subject.id : null,
    nodeId: subject.kind === 'entity' || subject.kind === 'board' ? null : subject.id,
    boardId: subject.kind === 'board' ? subject.id : null,
    kind,
    label,
    content: snap.content,
    contentHash: hashOf(snap.content),
    title: snap.title,
    words: snap.words,
    createdBy: userId,
    // Not the transaction's start, so versions made in one go stay in the order they were made.
    createdAt: sql`clock_timestamp()`,
  });
}

/** Deletes the oldest versions of a kind past its cap. */
export async function prune(
  db: DbOrTx,
  worldId: string,
  subject: Subject,
  kind: RevisionKind,
  keep: number,
) {
  const extra = await db
    .select({ id: revisions.id })
    .from(revisions)
    .where(and(subjectWhere(worldId, subject), eq(revisions.kind, kind)))
    .orderBy(desc(revisions.createdAt), desc(revisions.id))
    .offset(keep);
  if (extra.length > 0) {
    await db.delete(revisions).where(
      inArray(
        revisions.id,
        extra.map((r) => r.id),
      ),
    );
  }
}

/**
 * Call before the first edit of something. If it has no history yet, what it says now is kept
 * as the earliest version, so the very first edit can be undone too.
 */
export async function beforeEdit(
  db: DbOrTx,
  worldId: string,
  subject: Subject,
  /** What it says now, when the caller already holds it (a board is large to read twice). */
  current?: Snapshot,
): Promise<void> {
  if (await latestRevision(db, worldId, subject)) return;
  await insertRevision(
    db,
    worldId,
    subject,
    'auto',
    '',
    current ?? (await snapshot(db, worldId, subject)),
    null,
  );
}

/**
 * Call after each edit. Writing makes many saves in a row, so saves by the same person within
 * ten minutes of a version's start are folded into it rather than each becoming a version.
 */
export async function afterEdit(
  db: DbOrTx,
  worldId: string,
  subject: Subject,
  userId: string,
  /** What it says now, when the caller already holds it. */
  current?: Snapshot,
): Promise<void> {
  const snap = current ?? (await snapshot(db, worldId, subject));
  const hash = hashOf(snap.content);
  const latest = await latestRevision(db, worldId, subject);
  if (latest?.contentHash === hash) return;
  if (latest && latest.kind === 'auto' && latest.createdBy === userId && latest.fresh) {
    await db
      .update(revisions)
      .set({ content: snap.content, contentHash: hash, title: snap.title, words: snap.words })
      .where(eq(revisions.id, latest.id));
    return;
  }
  await insertRevision(db, worldId, subject, 'auto', '', snap, userId);
  await prune(db, worldId, subject, 'auto', caps(subject).auto);
}

// ---- Reading ---------------------------------------------------------------

const summaryColumns = {
  id: revisions.id,
  kind: revisions.kind,
  label: revisions.label,
  createdAt: revisions.createdAt,
  title: revisions.title,
  words: revisions.words,
  author: user.name,
};

function toSummary(row: {
  id: string;
  kind: RevisionKind;
  label: string;
  createdAt: Date;
  title: string;
  words: number;
  author: string | null;
}): RevisionSummary {
  return {
    id: row.id,
    kind: row.kind,
    label: row.label,
    createdAt: row.createdAt.toISOString(),
    author: row.author,
    title: row.title,
    words: row.words,
  };
}

export async function listRevisions(
  db: DbOrTx,
  worldId: string,
  subject: Subject,
): Promise<RevisionSummary[]> {
  // Say 404 for a missing entry or scene rather than an empty history.
  await snapshot(db, worldId, subject);
  const rows = await db
    .select(summaryColumns)
    .from(revisions)
    .leftJoin(user, eq(user.id, revisions.createdBy))
    .where(subjectWhere(worldId, subject))
    .orderBy(desc(revisions.createdAt), desc(revisions.id))
    .limit(200);
  return rows.map(toSummary);
}

async function getRevisionRow(db: DbOrTx, worldId: string, subject: Subject, revisionId: string) {
  const [row] = await db
    .select({ ...summaryColumns, content: revisions.content })
    .from(revisions)
    .leftJoin(user, eq(user.id, revisions.createdBy))
    .where(and(subjectWhere(worldId, subject), eq(revisions.id, revisionId)));
  if (!row) throw notFound('Version');
  return row;
}

export async function getRevision<Content>(
  db: DbOrTx,
  worldId: string,
  subject: Subject,
  revisionId: string,
): Promise<RevisionDetail<Content>> {
  const row = await getRevisionRow(db, worldId, subject, revisionId);
  return { ...toSummary(row), content: row.content as Content };
}

// ---- Writing ---------------------------------------------------------------

/** Keeps the present text as a version the author names. */
export async function createNamedRevision(
  db: DbOrTx,
  worldId: string,
  subject: Subject,
  userId: string,
  label: string,
): Promise<RevisionSummary> {
  const snap = await snapshot(db, worldId, subject);
  const [counted] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(revisions)
    .where(and(subjectWhere(worldId, subject), eq(revisions.kind, 'manual')));
  const maxNamed = caps(subject).named;
  if ((counted?.count ?? 0) >= maxNamed) {
    throw badRequest(`You can keep up to ${maxNamed} named versions. Delete one first.`);
  }
  await insertRevision(db, worldId, subject, 'manual', label, snap, userId);
  const [row] = await db
    .select(summaryColumns)
    .from(revisions)
    .leftJoin(user, eq(user.id, revisions.createdBy))
    .where(and(subjectWhere(worldId, subject), eq(revisions.kind, 'manual')))
    .orderBy(desc(revisions.createdAt), desc(revisions.id))
    .limit(1);
  return toSummary(row!);
}

export async function deleteRevision(
  db: DbOrTx,
  worldId: string,
  subject: Subject,
  revisionId: string,
): Promise<void> {
  const row = await getRevisionRow(db, worldId, subject, revisionId);
  await db.delete(revisions).where(eq(revisions.id, row.id));
}

/** Keeps what is there now, unless it already is the newest version, before it is overwritten. */
export async function keepCurrent(
  db: DbOrTx,
  worldId: string,
  subject: Subject,
  userId: string,
  label = 'Before restoring an older version',
) {
  const snap = await snapshot(db, worldId, subject);
  const latest = await latestRevision(db, worldId, subject);
  if (latest?.contentHash === hashOf(snap.content)) return;
  await insertRevision(db, worldId, subject, 'restore', label, snap, userId);
}

/**
 * Records what a restore produced. It is its own kind of version, so the next edit starts a
 * version of its own rather than being folded into (and overwriting) the one before.
 */
export async function keepRestored(
  db: DbOrTx,
  worldId: string,
  subject: Subject,
  userId: string,
  label = 'Restored an older version',
) {
  await insertRevision(
    db,
    worldId,
    subject,
    'restore',
    label,
    await snapshot(db, worldId, subject),
    userId,
  );
  await prune(db, worldId, subject, 'restore', caps(subject).restore);
}

/**
 * Brings an older version of an entry back. The text as it stands is kept first, so a restore can
 * itself be undone. Visibility is not part of a version and is left as it is.
 */
export async function restoreEntityRevision(
  db: DbOrTx,
  worldId: string,
  entityId: string,
  revisionId: string,
  userId: string,
): Promise<Entity> {
  const subject: Subject = { kind: 'entity', id: entityId };
  const { content } = await getRevision<EntityRevisionContent>(db, worldId, subject, revisionId);
  await keepCurrent(db, worldId, subject, userId);
  const input = {
    name: content.name,
    aliases: content.aliases,
    summary: content.summary,
    body: content.body,
    startDay: content.startDay,
    endDay: content.endDay,
  } as z.output<typeof entityUpdateSchema>;
  // The fields of another type's version do not belong in the type the entry is in now.
  const sameType =
    !content.typeId || content.typeId === (await getEntityRow(db, worldId, entityId)).typeId;
  try {
    const restored = await updateEntity(
      db,
      worldId,
      entityId,
      sameType ? { ...input, fields: content.fields } : input,
    );
    await keepRestored(db, worldId, subject, userId);
    return restored;
  } catch (error) {
    // A field the type no longer has (or now reads differently) must not block getting the text
    // back; the fields are then left as they are.
    if (!(error instanceof ZodError) || !sameType) throw error;
    const restored = await updateEntity(db, worldId, entityId, input);
    await keepRestored(db, worldId, subject, userId);
    return restored;
  }
}

/**
 * Moving entries to another type keeps what an entry was just before and just after, as versions of
 * their own (kind `restore`), so a move is never folded into the version before it and the old
 * fields can always be read back.
 */
export async function keepBeforeMove(
  db: DbOrTx,
  worldId: string,
  entityId: string,
  userId: string,
  typeName: string,
): Promise<void> {
  const subject: Subject = { kind: 'entity', id: entityId };
  const snap = await snapshot(db, worldId, subject);
  const latest = await latestRevision(db, worldId, subject);
  if (latest?.contentHash === hashOf(snap.content)) return;
  await insertRevision(
    db,
    worldId,
    subject,
    'restore',
    `Before moving to ${typeName}`,
    snap,
    userId,
  );
}

export async function keepAfterMove(
  db: DbOrTx,
  worldId: string,
  entityId: string,
  userId: string,
  typeName: string,
): Promise<void> {
  const subject: Subject = { kind: 'entity', id: entityId };
  await insertRevision(
    db,
    worldId,
    subject,
    'restore',
    `Moved to ${typeName}`,
    await snapshot(db, worldId, subject),
    userId,
  );
  await prune(db, worldId, subject, 'restore', MAX_RESTORE_COPIES);
}

/** Brings an older version of a scene back (its title, summary and text). */
export async function restoreSceneRevision(
  db: DbOrTx,
  worldId: string,
  sceneId: string,
  revisionId: string,
  userId: string,
): Promise<void> {
  const subject: Subject = { kind: 'scene', id: sceneId };
  const { content } = await getRevision<SceneRevisionContent>(db, worldId, subject, revisionId);
  await keepCurrent(db, worldId, subject, userId);
  await updateNode(db, worldId, sceneId, { title: content.title, summary: content.summary });
  await saveSceneBody(db, worldId, sceneId, content.body as RichTextDoc | null);
  await keepRestored(db, worldId, subject, userId);
}

/** What kind of history a manuscript node has: scenes and chapters do, books and parts do not. */
export async function historyKindOf(
  db: DbOrTx,
  worldId: string,
  nodeId: string,
): Promise<'scene' | 'chapter' | null> {
  const [row] = await db
    .select({ kind: manuscriptNodes.kind })
    .from(manuscriptNodes)
    .where(and(eq(manuscriptNodes.id, nodeId), eq(manuscriptNodes.worldId, worldId)));
  return row?.kind === 'scene' || row?.kind === 'chapter' ? row.kind : null;
}
