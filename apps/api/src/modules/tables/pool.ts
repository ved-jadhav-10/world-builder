import { and, asc, eq, inArray, isNull } from 'drizzle-orm';
import {
  describeFieldValue,
  fieldSchemaFor,
  fieldValuesFor,
  shownGmOnlyFields,
  type Audience,
  type EntryPool,
  type EntryRecord,
} from '@atlas/shared';
import type { DbOrTx } from '../../db/client';
import { entities, entityTags, entityTypes, tags } from '../../db/schema';
import { visibleTo } from '../../lib/visibility';
import { getToday } from '../calendar/service';

/** A generator reads at most this many entries; a bigger world is read in name order. */
export const MAX_POOL_ENTRIES = 5000;

const norm = (text: string) => text.trim().replace(/\s+/g, ' ').toLowerCase();

/** What a field holds, as the values a `where Field = …` condition compares with. */
function valuesOf(value: unknown): string[] {
  if (Array.isArray(value) && value.every((item) => typeof item === 'string')) {
    return value.map((item) => String(item)).filter(Boolean);
  }
  const text = describeFieldValue(value);
  return text ? [text] : [];
}

/**
 * The entries a generator may read for one audience. This is the only way generators see the
 * world, and it goes through the same rules as the codex: entries the audience cannot see (and
 * trashed ones) are never loaded, and neither are the fields the audience cannot see, so a
 * hidden name, a hidden field value or a tag only a hidden entry has cannot reach a result, a
 * name model or a filter.
 */
export async function loadEntryPool(
  db: DbOrTx,
  worldId: string,
  audience: Audience,
): Promise<EntryPool> {
  const types = await db
    .select({
      id: entityTypes.id,
      key: entityTypes.key,
      name: entityTypes.name,
      fieldSchema: entityTypes.fieldSchema,
    })
    .from(entityTypes)
    .where(eq(entityTypes.worldId, worldId));
  const typeById = new Map(types.map((type) => [type.id, type]));

  const rows = await db
    .select({
      id: entities.id,
      typeId: entities.typeId,
      name: entities.name,
      fields: entities.fields,
      revealedFields: entities.revealedFields,
    })
    .from(entities)
    .where(
      and(
        eq(entities.worldId, worldId),
        isNull(entities.deletedAt),
        visibleTo(entities.visibility, audience),
      ),
    )
    .orderBy(asc(entities.name), asc(entities.id))
    .limit(MAX_POOL_ENTRIES);

  const tagsByEntry = new Map<string, string[]>();
  if (rows.length > 0) {
    const links = await db
      .select({ entityId: entityTags.entityId, name: tags.name })
      .from(entityTags)
      .innerJoin(tags, eq(tags.id, entityTags.tagId))
      .where(
        and(
          eq(tags.worldId, worldId),
          inArray(
            entityTags.entityId,
            rows.map((row) => row.id),
          ),
        ),
      );
    for (const link of links) {
      const list = tagsByEntry.get(link.entityId) ?? [];
      list.push(norm(link.name));
      tagsByEntry.set(link.entityId, list);
    }
  }

  const today = audience === 'gm' ? null : await getToday(db, worldId);
  const entries: EntryRecord[] = [];
  for (const row of rows) {
    const type = typeById.get(row.typeId);
    if (!type) continue;
    // Fields that wait for a day are read by the world's today; GM-only fields the GM showed on
    // this entry count for a player.
    const access = { today, revealed: row.revealedFields };
    const values = fieldValuesFor(type.fieldSchema, row.fields, audience, access);
    const fields: Record<string, string[]> = {};
    for (const field of [
      ...fieldSchemaFor(type.fieldSchema, audience, access),
      ...shownGmOnlyFields(type.fieldSchema, audience, row.revealedFields, access),
    ]) {
      const held = valuesOf(values[field.key]);
      if (held.length === 0) continue;
      fields[norm(field.label)] = held;
      fields[norm(field.key)] ??= held;
    }
    entries.push({
      id: row.id,
      name: row.name,
      typeKeys: [norm(type.name), norm(type.key)],
      tags: tagsByEntry.get(row.id) ?? [],
      fields,
    });
  }
  return { types: types.map((type) => [norm(type.name), norm(type.key)]), entries };
}
