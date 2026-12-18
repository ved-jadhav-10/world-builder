import { eq, and, sql } from 'drizzle-orm';
import {
  boardDocSchema,
  type Board,
  type BoardRevisionContent,
  type BoardRevisionDetail,
} from '@atlas/shared';
import type { DbOrTx } from '../../db/client';
import { boards } from '../../db/schema';
import { badRequest } from '../../errors';
import { getBoard, getBoardWithDoc } from '../boards/service';
import { getRevision, keepCurrent, keepRestored, type Subject } from './service';

/** The doc a version holds, checked against today's rules; a version nobody can read is a 400. */
function docOf(content: BoardRevisionContent) {
  const parsed = boardDocSchema.safeParse(content.doc);
  if (!parsed.success) throw badRequest('That version can no longer be read.');
  return parsed.data;
}

/** An old version laid out like the board, for looking at it read-only. GM side only. */
export async function getBoardRevision(
  db: DbOrTx,
  worldId: string,
  boardId: string,
  revisionId: string,
): Promise<BoardRevisionDetail> {
  const subject: Subject = { kind: 'board', id: boardId };
  const { content, ...summary } = await getRevision<BoardRevisionContent>(
    db,
    worldId,
    subject,
    revisionId,
  );
  return { ...summary, board: await getBoardWithDoc(db, worldId, boardId, docOf(content)) };
}

/**
 * Brings an older arrangement back. What the board says now is kept first (as a version of its
 * own), so a restore can be undone. The name and whether it is shared are left as they are. The
 * board's version moves on, so an editor that still holds the old arrangement is told to reload
 * rather than saving over the restore. Run it in a transaction.
 */
export async function restoreBoardRevision(
  db: DbOrTx,
  worldId: string,
  boardId: string,
  revisionId: string,
  userId: string,
): Promise<Board> {
  const subject: Subject = { kind: 'board', id: boardId };
  const { content } = await getRevision<BoardRevisionContent>(db, worldId, subject, revisionId);
  const doc = docOf(content);
  await keepCurrent(db, worldId, subject, userId);
  await db
    .update(boards)
    .set({ doc, version: sql`${boards.version} + 1` })
    .where(and(eq(boards.id, boardId), eq(boards.worldId, worldId)));
  await keepRestored(db, worldId, subject, userId);
  return getBoard(db, worldId, boardId, 'gm');
}
