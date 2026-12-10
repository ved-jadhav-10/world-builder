import { and, asc, count, eq, isNull, sql } from 'drizzle-orm';
import {
  conditionsIn,
  conditionVariables,
  isPackVariableName,
  MAX_VARIABLES_PER_WORLD,
  normalizeVariableValue,
  parseCondition,
  variableValuesOf,
  type VariableCreateInput,
  type VariableList,
  type VariableUpdateInput,
  type VariableValues,
  type WorldVariable,
} from '@atlas/shared';
import type { z } from 'zod';
import type { variableCreateSchema } from '@atlas/shared';
import type { DbOrTx } from '../../db/client';
import { entities, worldVariables } from '../../db/schema';
import { badRequest, conflict, notFound } from '../../errors';

/*
 * A world's variables, for the "show only when" blocks in articles. The GM's alone: the list is
 * never sent to anyone else, and what players get from the rest of the API is only the text the
 * variables decided (see `loadVariableValues`, used wherever an article leaves the GM's view).
 */

type Row = typeof worldVariables.$inferSelect;

const toVariable = (row: Row, entryCount: number): WorldVariable => ({
  id: row.id,
  name: row.name,
  kind: row.kind,
  value: row.value,
  note: row.note,
  entryCount,
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
});

/**
 * What the world's variables are right now, as a condition reads them. Called wherever an
 * article is sent to anyone but the GM; the lookup never leaves the server.
 */
export async function loadVariableValues(db: DbOrTx, worldId: string): Promise<VariableValues> {
  const rows = await db
    .select({ name: worldVariables.name, kind: worldVariables.kind, value: worldVariables.value })
    .from(worldVariables)
    .where(eq(worldVariables.worldId, worldId));
  return variableValuesOf(rows);
}

/** How many entries read each name in a "show only when" block (lower case). */
async function usageByName(db: DbOrTx, worldId: string): Promise<Map<string, number>> {
  const rows = await db
    .select({ body: entities.body })
    .from(entities)
    .where(
      and(
        eq(entities.worldId, worldId),
        isNull(entities.deletedAt),
        sql`${entities.body}::text like '%conditionalBlock%'`,
      ),
    );
  const used = new Map<string, number>();
  for (const row of rows) {
    const names = new Set<string>();
    for (const text of conditionsIn(row.body)) {
      const parsed = parseCondition(text);
      if (parsed.ok) conditionVariables(parsed.condition).forEach((name) => names.add(name));
    }
    for (const name of names) used.set(name, (used.get(name) ?? 0) + 1);
  }
  return used;
}

export async function listVariables(db: DbOrTx, worldId: string): Promise<VariableList> {
  const [rows, used] = await Promise.all([
    db
      .select()
      .from(worldVariables)
      .where(eq(worldVariables.worldId, worldId))
      .orderBy(asc(sql`lower(${worldVariables.name})`)),
    usageByName(db, worldId),
  ]);
  // The switches of a game system pack share this table but are not the GM's variables.
  const own = rows.filter((row) => !isPackVariableName(row.name));
  const known = new Set(own.map((row) => row.name.toLowerCase()));
  return {
    variables: own.map((row) => toVariable(row, used.get(row.name.toLowerCase()) ?? 0)),
    missing: [...used]
      .filter(([name]) => !known.has(name))
      .map(([name, entryCount]) => ({ name, entryCount }))
      .sort((a, b) => a.name.localeCompare(b.name)),
  };
}

async function getRow(db: DbOrTx, worldId: string, id: string): Promise<Row> {
  const [row] = await db
    .select()
    .from(worldVariables)
    .where(and(eq(worldVariables.id, id), eq(worldVariables.worldId, worldId)));
  if (!row || isPackVariableName(row.name)) throw notFound('Variable');
  return row;
}

async function assertNameFree(db: DbOrTx, worldId: string, name: string, exceptId?: string) {
  const [taken] = await db
    .select({ id: worldVariables.id })
    .from(worldVariables)
    .where(
      and(
        eq(worldVariables.worldId, worldId),
        sql`lower(${worldVariables.name}) = ${name.toLowerCase()}`,
      ),
    );
  if (taken && taken.id !== exceptId) throw conflict(`There is already a variable called ${name}`);
}

export async function createVariable(
  db: DbOrTx,
  worldId: string,
  input: z.output<typeof variableCreateSchema>,
): Promise<WorldVariable> {
  const [{ total } = { total: 0 }] = await db
    .select({ total: count() })
    .from(worldVariables)
    .where(eq(worldVariables.worldId, worldId));
  if (total >= MAX_VARIABLES_PER_WORLD) {
    throw badRequest(`A world can have at most ${MAX_VARIABLES_PER_WORLD} variables`);
  }
  await assertNameFree(db, worldId, input.name);
  const [row] = await db
    .insert(worldVariables)
    .values({ worldId, name: input.name, kind: input.kind, value: input.value, note: input.note })
    .returning();
  return toVariable(row!, 0);
}

export async function updateVariable(
  db: DbOrTx,
  worldId: string,
  id: string,
  input: VariableUpdateInput,
): Promise<WorldVariable> {
  const row = await getRow(db, worldId, id);
  const kind = input.kind ?? row.kind;
  const set: Partial<typeof worldVariables.$inferInsert> = {};
  if (input.name !== undefined && input.name !== row.name) {
    await assertNameFree(db, worldId, input.name, row.id);
    set.name = input.name;
  }
  if (input.note !== undefined) set.note = input.note;
  if (input.kind !== undefined || input.value !== undefined) {
    // A new kind needs a value to match; a new value must fit the kind it will have.
    if (input.kind !== undefined && input.kind !== row.kind && input.value === undefined) {
      throw badRequest('Give a value that fits the new kind');
    }
    const value = normalizeVariableValue(kind, input.value ?? row.value);
    if (value === null)
      throw badRequest('That value does not fit the kind: use yes or no, a number, or some text');
    set.kind = kind;
    set.value = value;
  }
  if (Object.keys(set).length > 0) {
    await db.update(worldVariables).set(set).where(eq(worldVariables.id, row.id));
  }
  const [fresh, used] = await Promise.all([getRow(db, worldId, id), usageByName(db, worldId)]);
  return toVariable(fresh, used.get(fresh.name.toLowerCase()) ?? 0);
}

export async function deleteVariable(db: DbOrTx, worldId: string, id: string): Promise<void> {
  const row = await getRow(db, worldId, id);
  await db.delete(worldVariables).where(eq(worldVariables.id, row.id));
}

export type { VariableCreateInput };
