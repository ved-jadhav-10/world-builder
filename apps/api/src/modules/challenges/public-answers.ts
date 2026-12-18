import { and, eq, inArray, isNull } from 'drizzle-orm';
import { READER_START } from '@atlas/shared';
import type { DbOrTx } from '../../db/client';
import { entities, worlds } from '../../db/schema';
import { env } from '../../env';
import { closedPages, fillShelf, openBook } from '../wiki/service';

/*
 * Which linked answers the public challenge page may name. The rule is the wiki's own: an entry
 * may be named only when a signed-out reader of that world's wiki, who has chosen no chapter
 * (the start of the book), could open it right now. That means all of these hold, checked on
 * every request:
 *
 * - the server has public wikis on, the world is not deleted, its wiki is open and has no password;
 * - the entry is not in the Trash and is shown to the public (not private, not hidden);
 * - it is not held back until a chapter or an in-world date (the reader at the start has reached
 *   neither), as worked out by `fillShelf`, the same function that builds the wiki itself;
 * - it has no page password of its own (a reader without the password may see its name in the
 *   wiki's lists, but a challenge page is not a reason to name a locked page).
 *
 * The name shown is the name the wiki shows at that point. Nothing else of the entry is read:
 * not its summary, article, fields or pictures.
 */

export interface ReadableAnswer {
  entryName: string;
  typeName: string;
  worldName: string;
  worldSlug: string;
}

/**
 * The entries among `answers` that a signed-out reader may see, by entry id. Anything missing from
 * the result is not to be named (nor is its world).
 */
export async function readableAnswers(
  db: DbOrTx,
  answers: readonly { entityId: string; worldId: string }[],
): Promise<Map<string, ReadableAnswer>> {
  const out = new Map<string, ReadableAnswer>();
  if (!env.publicWikis || answers.length === 0) return out;

  // A cheap first cut, so a world is only read in full when one of its answers could pass: the
  // world's wiki is open with no password, and the entry is live, public and not held back.
  const worldIds = [...new Set(answers.map((answer) => answer.worldId))];
  const openWorlds = await db
    .select()
    .from(worlds)
    .where(
      and(
        inArray(worlds.id, worldIds),
        isNull(worlds.deletedAt),
        eq(worlds.wikiEnabled, true),
        isNull(worlds.wikiPasswordHash),
      ),
    );
  if (openWorlds.length === 0) return out;
  const open = new Map(openWorlds.map((world) => [world.id, world]));
  const candidates = await db
    .select({ id: entities.id, worldId: entities.worldId })
    .from(entities)
    .where(
      and(
        inArray(
          entities.id,
          answers.map((answer) => answer.entityId),
        ),
        inArray(entities.worldId, [...open.keys()]),
        isNull(entities.deletedAt),
        eq(entities.visibility, 'public'),
        isNull(entities.revealNodeId),
      ),
    );
  const linkedFrom = new Map(answers.map((answer) => [answer.entityId, answer.worldId]));
  const byWorld = new Map<string, Set<string>>();
  for (const row of candidates) {
    // An answer counts only in the world it was linked from.
    if (linkedFrom.get(row.id) !== row.worldId) continue;
    byWorld.set(row.worldId, (byWorld.get(row.worldId) ?? new Set()).add(row.id));
  }

  for (const [worldId, ids] of byWorld) {
    const world = open.get(worldId)!;
    const book = await openBook(db, worldId, READER_START);
    const shelf = await fillShelf(db, worldId, book);
    // No pass: a page with its own password is closed to this reader.
    const closed = closedPages(world, shelf, undefined);
    for (const id of ids) {
      const entry = shelf.entries.get(id);
      if (!entry || closed.has(id)) continue;
      const type = shelf.types.get(entry.row.typeId);
      if (!type) continue;
      out.set(id, {
        entryName: entry.state.name || entry.row.name,
        typeName: type.name,
        worldName: world.name,
        worldSlug: world.slug,
      });
    }
  }
  return out;
}
