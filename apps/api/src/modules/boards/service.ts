import { and, count, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { z } from 'zod';
import {
  MAX_BOARDS,
  MAX_BOARD_EXCERPTS,
  articleExcerpt,
  boardForPlayers,
  hasConditionalBlocks,
  type Audience,
  type Board,
  type BoardDoc,
  type BoardEntry,
  type BoardImage,
  type BoardKind,
  type BoardSummary,
  type EntryExcerpt,
  type RichTextDoc,
  type boardCreateSchema,
  type boardUpdateSchema,
} from '@atlas/shared';
import type { DbOrTx } from '../../db/client';
import { boards, entities } from '../../db/schema';
import { conflict, notFound } from '../../errors';
import { visibleTo } from '../../lib/visibility';
import { loadVariableValues } from '../variables/service';
import { afterEdit, beforeEdit, boardSnapshot } from '../revisions/service';
import { portraitsFor, visibleImagesById } from '../gallery/service';

export type BoardRow = typeof boards.$inferSelect;
type Row = BoardRow;

/** Players see only boards shown to them; readers and the public see none. */
function boardVisible(audience: Audience) {
  if (audience === 'gm') return undefined;
  return audience === 'player' ? eq(boards.shared, true) : sql`false`;
}

export async function getRow(
  db: DbOrTx,
  worldId: string,
  id: string,
  audience: Audience,
): Promise<Row> {
  const [row] = await db
    .select()
    .from(boards)
    .where(and(eq(boards.id, id), eq(boards.worldId, worldId), boardVisible(audience)));
  if (!row) throw notFound('Board');
  return row;
}

const entryIds = (doc: BoardDoc) => [
  ...new Set(doc.items.flatMap((item) => (item.type === 'entry' ? [item.entityId] : []))),
];
/** The entries of cards that are open, in the order they lie on the board. */
const expandedEntryIds = (doc: BoardDoc) => [
  ...new Set(
    doc.items.flatMap((item) => (item.type === 'entry' && item.expanded ? [item.entityId] : [])),
  ),
];
const imageIds = (doc: BoardDoc) => [
  ...new Set(doc.items.flatMap((item) => (item.type === 'image' ? [item.imageId] : []))),
];

/**
 * The starts of articles for the given entries, as the audience may read them: entries they cannot
 * see are absent, secret blocks never come through, and spoiler blocks are left out for everyone
 * but the GM (whose copy shows their words). Fields, which can be GM-only, are not part of it.
 */
async function excerptsFor(
  db: DbOrTx,
  worldId: string,
  ids: string[],
  audience: Audience,
): Promise<Record<string, EntryExcerpt>> {
  if (ids.length === 0) return {};
  const rows = await db
    .select({ id: entities.id, summary: entities.summary, body: entities.body })
    .from(entities)
    .where(
      and(
        eq(entities.worldId, worldId),
        inArray(entities.id, ids),
        isNull(entities.deletedAt),
        visibleTo(entities.visibility, audience),
      ),
    );
  const result: Record<string, EntryExcerpt> = {};
  // "Show only when" blocks are judged by the world's variables, for the GM's copy too.
  const variables = rows.some((row) => hasConditionalBlocks(row.body))
    ? await loadVariableValues(db, worldId)
    : null;
  for (const row of rows) {
    const { body, truncated } = articleExcerpt(row.body as RichTextDoc | null, {
      showSpoilers: audience === 'gm',
      variables,
    });
    result[row.id] = { entityId: row.id, summary: row.summary, body, truncated };
  }
  return result;
}

/**
 * The ids of the items of a board that this audience is given: for the GM all of them, for a
 * player those not marked GM-only and not cards or pictures they may not see. Comments pinned to
 * an item follow this, so a thread about something hidden is never shown, or announced, to them.
 */
export async function visibleItemIds(
  db: DbOrTx,
  row: Pick<Row, 'worldId' | 'doc'>,
  audience: Audience,
): Promise<Set<string>> {
  if (audience === 'gm') return new Set(row.doc.items.map((item) => item.id));
  const ids = entryIds(row.doc);
  const seenEntries =
    ids.length === 0
      ? []
      : await db
          .select({ id: entities.id })
          .from(entities)
          .where(
            and(
              eq(entities.worldId, row.worldId),
              inArray(entities.id, ids),
              isNull(entities.deletedAt),
              visibleTo(entities.visibility, audience),
            ),
          );
  const seenImages = await visibleImagesById(db, row.worldId, imageIds(row.doc), audience);
  const kept = boardForPlayers(
    row.doc,
    new Set(seenEntries.map((entry) => entry.id)),
    new Set(seenImages.map((image) => image.id)),
  );
  return new Set(kept.items.map((item) => item.id));
}

/**
 * A board with the entries and pictures its cards point to, as the audience may see them. Entries
 * in the trash, in another world or hidden from the audience are simply absent, so an ID on a
 * board never reveals anything by itself.
 */
async function toBoard(db: DbOrTx, row: Row, audience: Audience): Promise<Board> {
  const ids = entryIds(row.doc);
  const entryRows =
    ids.length === 0
      ? []
      : await db
          .select({
            id: entities.id,
            name: entities.name,
            typeId: entities.typeId,
            summary: entities.summary,
            visibility: entities.visibility,
          })
          .from(entities)
          .where(
            and(
              eq(entities.worldId, row.worldId),
              inArray(entities.id, ids),
              isNull(entities.deletedAt),
              visibleTo(entities.visibility, audience),
            ),
          );
  const portraits = await portraitsFor(
    db,
    row.worldId,
    entryRows.map((entry) => entry.id),
    audience,
  );
  const imageRows = await visibleImagesById(db, row.worldId, imageIds(row.doc), audience);

  const entries: Record<string, BoardEntry> = {};
  for (const entry of entryRows) {
    entries[entry.id] = { ...entry, portraitId: portraits.get(entry.id) ?? null };
  }
  const images: Record<string, BoardImage> = {};
  for (const image of imageRows) images[image.id] = image;

  const doc =
    audience === 'gm'
      ? row.doc
      : boardForPlayers(row.doc, new Set(Object.keys(entries)), new Set(Object.keys(images)));
  // Only cards the viewer is given (a GM-only card is not on a player's board), and not all of a
  // huge board at once: the page asks for the rest as it needs them.
  const excerpts = await excerptsFor(
    db,
    row.worldId,
    expandedEntryIds(doc)
      .filter((id) => entries[id])
      .slice(0, MAX_BOARD_EXCERPTS),
    audience,
  );

  return {
    id: row.id,
    name: row.name,
    kind: row.kind as BoardKind,
    shared: row.shared,
    version: row.version,
    doc,
    entries,
    images,
    excerpts,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** Boards, the latest changed first. Counts and previews are of what the audience may see. */
export async function listBoards(
  db: DbOrTx,
  worldId: string,
  audience: Audience,
): Promise<BoardSummary[]> {
  const rows = await db
    .select()
    .from(boards)
    .where(and(eq(boards.worldId, worldId), boardVisible(audience)))
    .orderBy(desc(boards.updatedAt), desc(boards.id));
  const result: BoardSummary[] = [];
  for (const row of rows) {
    // A player's count must not hint at hidden cards, so their boards are filtered in full.
    const doc = audience === 'gm' ? row.doc : (await toBoard(db, row, audience)).doc;
    result.push({
      id: row.id,
      name: row.name,
      kind: row.kind as BoardKind,
      shared: row.shared,
      itemCount: doc.items.length,
      previewImageIds: imageIds(doc).slice(0, 4),
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    });
  }
  return result;
}

export async function getBoard(
  db: DbOrTx,
  worldId: string,
  id: string,
  audience: Audience,
): Promise<Board> {
  return toBoard(db, await getRow(db, worldId, id, audience), audience);
}

/** The board laid out as it would be with another arrangement, for looking at an old version (GM side only). */
export async function getBoardWithDoc(
  db: DbOrTx,
  worldId: string,
  id: string,
  doc: BoardDoc,
): Promise<Board> {
  return toBoard(db, { ...(await getRow(db, worldId, id, 'gm')), doc }, 'gm');
}

/**
 * The start of the article of one card, for a card that has just been opened. The entry must be on
 * this board in a card the viewer is given, so this cannot be used to read entries in general.
 */
export async function getEntryExcerpt(
  db: DbOrTx,
  worldId: string,
  id: string,
  entityId: string,
  audience: Audience,
): Promise<EntryExcerpt> {
  const board = await getBoard(db, worldId, id, audience);
  const onBoard = board.doc.items.some(
    (item) => item.type === 'entry' && item.entityId === entityId,
  );
  const excerpt = onBoard
    ? ((await excerptsFor(db, worldId, [entityId], audience))[entityId] ?? null)
    : null;
  if (!excerpt) throw notFound('Entry');
  return excerpt;
}

export async function createBoard(
  db: DbOrTx,
  worldId: string,
  userId: string,
  input: z.output<typeof boardCreateSchema> & { doc?: BoardDoc },
): Promise<Board> {
  const [{ total } = { total: 0 }] = await db
    .select({ total: count() })
    .from(boards)
    .where(eq(boards.worldId, worldId));
  if (total >= MAX_BOARDS) {
    throw conflict(`A world holds up to ${MAX_BOARDS} boards. Delete one you no longer need.`);
  }
  const [row] = await db
    .insert(boards)
    .values({
      worldId,
      name: input.name,
      kind: input.kind,
      createdBy: userId,
      ...(input.doc ? { doc: input.doc } : {}),
    })
    .returning();
  return toBoard(db, row!, 'gm');
}

/**
 * Renames, shares or saves a board. Saving the arrangement must name the version it was made on:
 * if someone else has saved since, nothing is written and the editor is told to reload.
 *
 * A save of the arrangement also feeds the board's history (like an entry's): what the board said
 * before its first edit is kept, and saves by one person within ten minutes of a version's start
 * are folded into it, so dragging never makes a version per save. Run it in a transaction.
 */
export async function updateBoard(
  db: DbOrTx,
  worldId: string,
  id: string,
  input: z.output<typeof boardUpdateSchema>,
  userId: string,
): Promise<Board> {
  const before = await getRow(db, worldId, id, 'gm');
  const subject = { kind: 'board', id } as const;
  if (input.doc !== undefined && input.baseVersion === before.version) {
    await beforeEdit(db, worldId, subject, boardSnapshot(before));
  }
  const set: Partial<typeof boards.$inferInsert> = {};
  if (input.name !== undefined) set.name = input.name;
  if (input.shared !== undefined) set.shared = input.shared;
  if (input.doc !== undefined) set.doc = input.doc;
  if (Object.keys(set).length > 0) {
    const [row] = await db
      .update(boards)
      .set(input.doc !== undefined ? { ...set, version: sql`${boards.version} + 1` } : set)
      .where(
        and(
          eq(boards.id, id),
          eq(boards.worldId, worldId),
          input.doc !== undefined ? eq(boards.version, input.baseVersion!) : undefined,
        ),
      )
      .returning();
    if (!row) {
      throw conflict('This board was changed somewhere else. Reload it to carry on.');
    }
    if (input.doc !== undefined) await afterEdit(db, worldId, subject, userId, boardSnapshot(row));
  }
  return getBoard(db, worldId, id, 'gm');
}

export async function deleteBoard(db: DbOrTx, worldId: string, id: string): Promise<void> {
  await getRow(db, worldId, id, 'gm');
  await db.delete(boards).where(and(eq(boards.id, id), eq(boards.worldId, worldId)));
}

/** Every board in full, for the world export. */
export async function exportBoards(db: DbOrTx, worldId: string) {
  const rows = await db
    .select()
    .from(boards)
    .where(eq(boards.worldId, worldId))
    .orderBy(boards.createdAt, boards.id);
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    kind: row.kind as BoardKind,
    shared: row.shared,
    doc: row.doc,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }));
}
