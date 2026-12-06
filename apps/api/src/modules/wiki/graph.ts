import { and, eq, isNull } from 'drizzle-orm';
import {
  wikiGraph,
  type WikiGraph,
  type WikiGraphEntry,
  type WikiGraphLinkType,
  type WikiProgress,
} from '@atlas/shared';
import type { DbOrTx } from '../../db/client';
import { relationships, relationshipTypes, type worlds } from '../../db/schema';
import { fillShelf, openBook } from './service';

/*
 * The connections page on the reader wiki. Entries are the shelf's (public, reached, named as
 * they stood at the reader's point) and links are only those between two of them, narrowed by
 * `wikiGraph` in packages/shared. A link has no visibility of its own, so it is public exactly
 * when both its ends are. Link notes are not even read from the database.
 */

type WorldRow = typeof worlds.$inferSelect;

export async function wikiConnections(
  db: DbOrTx,
  world: WorldRow,
  progress: WikiProgress,
): Promise<WikiGraph> {
  const book = await openBook(db, world.id, progress);
  const [shelf, candidates, typeRows] = await Promise.all([
    fillShelf(db, world.id, book),
    db
      .select({
        id: relationships.id,
        sourceId: relationships.sourceId,
        targetId: relationships.targetId,
        typeId: relationships.typeId,
        validFromDay: relationships.validFromDay,
        validToDay: relationships.validToDay,
      })
      .from(relationships)
      .where(and(eq(relationships.worldId, world.id), isNull(relationships.deletedAt)))
      .orderBy(relationships.createdAt, relationships.id),
    db.select().from(relationshipTypes).where(eq(relationshipTypes.worldId, world.id)),
  ]);

  const entries = new Map<string, WikiGraphEntry>();
  for (const { row, state } of shelf.entries.values()) {
    const type = shelf.types.get(row.typeId);
    if (!type) continue;
    entries.set(row.id, {
      id: row.id,
      name: state.name || row.name,
      typeKey: type.key,
      links: state.links,
    });
  }
  const linkTypes = new Map<string, WikiGraphLinkType>(
    typeRows.map((type) => [type.id, { label: type.label, inverseLabel: type.inverseLabel }]),
  );

  const { nodes, edges, truncated } = wikiGraph(candidates, entries, linkTypes, book.reader);
  const used = new Set(nodes.map((node) => node.typeKey));
  return {
    world: { name: world.name, slug: world.slug },
    progress: book.progress,
    types: [...shelf.types.values()]
      .filter((type) => used.has(type.key))
      .sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name))
      .map((type) => ({ key: type.key, name: type.name, icon: type.icon, color: type.color })),
    nodes,
    edges,
    truncated,
  };
}
