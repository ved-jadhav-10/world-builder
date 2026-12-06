import { and, eq, inArray, isNull } from 'drizzle-orm';
import { redactWareLinks, wareLinkIds, type Audience, type FieldDefinition } from '@atlas/shared';
import type { DbOrTx } from '../../db/client';
import { entities } from '../../db/schema';
import { visibleTo } from '../../lib/visibility';

/**
 * Field values as an audience may see them: a ware linked to an entry the audience cannot see
 * (hidden, in the Trash or from another world) loses its link, so the entry is not given away.
 * The GM is sent the values as they are.
 */
export async function withVisibleWareLinks(
  db: DbOrTx,
  worldId: string,
  fieldSchema: readonly FieldDefinition[],
  values: Record<string, unknown>,
  audience: Audience,
): Promise<Record<string, unknown>> {
  if (audience === 'gm') return values;
  const linked = wareLinkIds(fieldSchema, values);
  if (linked.length === 0) return values;
  const rows = await db
    .select({ id: entities.id })
    .from(entities)
    .where(
      and(
        eq(entities.worldId, worldId),
        inArray(entities.id, linked),
        isNull(entities.deletedAt),
        visibleTo(entities.visibility, audience),
      ),
    );
  const seen = new Set(rows.map((row) => row.id));
  return redactWareLinks(fieldSchema, values, (id) => seen.has(id));
}
