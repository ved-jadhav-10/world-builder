import { and, asc, count, eq, getTableColumns, inArray, isNull, max, sql } from 'drizzle-orm';
import type { z } from 'zod';
import {
  deriveSearchText,
  fieldSchemaFor,
  searchHiddenFieldKeys,
  type Audience,
  type FieldDefinition,
  type EntityType,
  type entityTypeCreateSchema,
  type entityTypeUpdateSchema,
} from '@atlas/shared';
import type { DbOrTx } from '../../db/client';
import { entities, entityTypes, manuscriptNodes } from '../../db/schema';
import { badRequest, conflict, notFound } from '../../errors';
import { uniqueKey } from '../../lib/keys';
import { getToday } from '../calendar/service';
import { visibleTo } from '../../lib/visibility';

type EntityTypeRow = typeof entityTypes.$inferSelect;

const sameKeys = (a: string[], b: string[]) =>
  a.length === b.length && a.every((key) => b.includes(key));

/** Re-derives the search text of a type's entries, after which of its fields are hidden changed. */
async function rebuildSearchTextForType(db: DbOrTx, type: EntityTypeRow): Promise<void> {
  const hidden = searchHiddenFieldKeys(type.fieldSchema);
  const rows = await db.select().from(entities).where(eq(entities.typeId, type.id));
  for (const row of rows) {
    await db
      .update(entities)
      .set({ searchText: deriveSearchText(row, hidden) })
      .where(eq(entities.id, row.id));
  }
}

/**
 * A field held back until a chapter must name a chapter of this world's manuscript. A chapter a
 * field already waited for is let through even if it was deleted since, so the type can still be
 * saved (the wiki keeps such a field back until the end of the story).
 */
async function checkRevealChapters(
  db: DbOrTx,
  worldId: string,
  fields: readonly FieldDefinition[] | undefined,
  before: readonly FieldDefinition[] = [],
): Promise<void> {
  const kept = new Set(before.map((field) => field.revealChapterId));
  const wanted = [
    ...new Set(
      (fields ?? []).flatMap((field) =>
        field.revealChapterId && !kept.has(field.revealChapterId) ? [field.revealChapterId] : [],
      ),
    ),
  ];
  if (wanted.length === 0) return;
  const found = await db
    .select({ id: manuscriptNodes.id })
    .from(manuscriptNodes)
    .where(
      and(
        eq(manuscriptNodes.worldId, worldId),
        eq(manuscriptNodes.kind, 'chapter'),
        inArray(manuscriptNodes.id, wanted),
      ),
    );
  if (found.length !== wanted.length) throw badRequest('Pick a chapter of this world’s manuscript');
}

function toEntityType(row: EntityTypeRow, entityCount = 0): EntityType {
  return {
    id: row.id,
    key: row.key,
    name: row.name,
    icon: row.icon,
    color: row.color,
    fieldSchema: row.fieldSchema,
    isBuiltin: row.isBuiltin,
    sortOrder: row.sortOrder,
    startLabel: row.startLabel,
    endLabel: row.endLabel,
    entityCount,
  };
}

/** Types, with how many entries each has. Counts only include entries the audience can see. */
export async function listEntityTypes(
  db: DbOrTx,
  worldId: string,
  audience: Audience = 'gm',
): Promise<EntityType[]> {
  const visible = visibleTo(entities.visibility, audience) ?? sql`true`;
  const rows = await db
    .select({
      ...getTableColumns(entityTypes),
      entityCount:
        sql<number>`count(${entities.id}) filter (where ${entities.deletedAt} is null and ${visible})`.mapWith(
          Number,
        ),
    })
    .from(entityTypes)
    .leftJoin(entities, eq(entities.typeId, entityTypes.id))
    .where(eq(entityTypes.worldId, worldId))
    .groupBy(entityTypes.id)
    .orderBy(asc(entityTypes.sortOrder), asc(entityTypes.name));
  // A field that waits for an in-world date is listed once the world's "today" has reached it.
  const today = audience === 'gm' ? null : await getToday(db, worldId);
  return rows.map(({ entityCount, ...row }) =>
    toEntityType(
      { ...row, fieldSchema: fieldSchemaFor(row.fieldSchema, audience, { today }) },
      entityCount,
    ),
  );
}

/** Fetches a type and proves it belongs to the world. */
export async function getEntityTypeRow(
  db: DbOrTx,
  worldId: string,
  typeId: string,
): Promise<EntityTypeRow> {
  const [row] = await db
    .select()
    .from(entityTypes)
    .where(and(eq(entityTypes.id, typeId), eq(entityTypes.worldId, worldId)));
  if (!row) throw notFound('Entity type');
  return row;
}

/**
 * A stat block is the GM's unless they say otherwise: a stat block field that arrives new (or
 * newly turned into one) without saying who sees it is made GM-only. The types page already
 * ticks the box; this covers the API and anything else that leaves it out.
 */
function statBlocksGmOnly<T extends FieldDefinition[] | undefined>(
  fields: T,
  before: readonly FieldDefinition[] = [],
): T {
  if (!fields) return fields;
  const was = new Map(before.map((field) => [field.key, field.type]));
  return fields.map((field) =>
    field.type === 'statBlock' && field.gmOnly === undefined && was.get(field.key) !== 'statBlock'
      ? { ...field, gmOnly: true }
      : field,
  ) as T;
}

export async function createEntityType(
  db: DbOrTx,
  worldId: string,
  input: z.output<typeof entityTypeCreateSchema>,
): Promise<EntityType> {
  await checkRevealChapters(db, worldId, input.fieldSchema);
  const existing = await db
    .select({ key: entityTypes.key })
    .from(entityTypes)
    .where(eq(entityTypes.worldId, worldId));
  const [last] = await db
    .select({ maxOrder: max(entityTypes.sortOrder) })
    .from(entityTypes)
    .where(eq(entityTypes.worldId, worldId));

  const [row] = await db
    .insert(entityTypes)
    .values({
      ...input,
      fieldSchema: statBlocksGmOnly(input.fieldSchema),
      worldId,
      key: uniqueKey(input.name, new Set(existing.map((e) => e.key)), 'type'),
      sortOrder: (last?.maxOrder ?? -1) + 1,
    })
    .returning();
  return toEntityType(row!);
}

export async function updateEntityType(
  db: DbOrTx,
  worldId: string,
  typeId: string,
  input: z.output<typeof entityTypeUpdateSchema>,
): Promise<EntityType> {
  const [before] = await db
    .select({ fieldSchema: entityTypes.fieldSchema })
    .from(entityTypes)
    .where(and(eq(entityTypes.id, typeId), eq(entityTypes.worldId, worldId)));
  await checkRevealChapters(db, worldId, input.fieldSchema, before?.fieldSchema);
  const [row] = await db
    .update(entityTypes)
    .set({ ...input, fieldSchema: statBlocksGmOnly(input.fieldSchema, before?.fieldSchema) })
    .where(and(eq(entityTypes.id, typeId), eq(entityTypes.worldId, worldId)))
    .returning();
  if (!row) throw notFound('Entity type');
  // Making a field GM-only, or held until a date (or public again) changes what the entries'
  // search text may hold.
  if (
    before &&
    !sameKeys(searchHiddenFieldKeys(before.fieldSchema), searchHiddenFieldKeys(row.fieldSchema))
  ) {
    await rebuildSearchTextForType(db, row);
  }
  const [counted] = await db
    .select({ n: count() })
    .from(entities)
    .where(and(eq(entities.typeId, typeId), isNull(entities.deletedAt)));
  return toEntityType(row, counted?.n ?? 0);
}

export async function deleteEntityType(db: DbOrTx, worldId: string, typeId: string): Promise<void> {
  await getEntityTypeRow(db, worldId, typeId);
  // Trashed entities still reference the type, so count them too.
  const [counted] = await db
    .select({ n: count() })
    .from(entities)
    .where(eq(entities.typeId, typeId));
  const n = counted?.n ?? 0;
  if (n > 0) {
    throw conflict(
      `This type still has ${n} ${n === 1 ? 'entity' : 'entities'} (including any in Trash). Delete them first.`,
    );
  }
  await db
    .delete(entityTypes)
    .where(and(eq(entityTypes.id, typeId), eq(entityTypes.worldId, worldId)));
}
