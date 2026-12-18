import { randomInt, randomUUID } from 'node:crypto';
import { and, asc, count, desc, eq, notInArray, sql } from 'drizzle-orm';
import {
  ROLL_LOG_LIMIT,
  collectQuestions,
  describeDiceRoll,
  describeTableRoll,
  findTableExample,
  parseDice,
  readAnyStatBlock,
  rollEntryContent,
  rollTable,
  rollTerms,
  statBlockRollLabel,
  tableFinder,
  fieldSchemaFor,
  fieldValuesFor,
  shownGmOnlyFields,
  type Audience,
  type DiceRollInput,
  type Entity,
  type RollToEntryInput,
  type TableQuestion,
  type TableRollResult,
  type RollLogEntry,
  type RollTable,
  type RollTableCreateInput,
  type RollTableSummary,
  type RollTableUpdateInput,
  type TableLike,
  type TableRollInput,
} from '@atlas/shared';
import { entityCreateSchema, rollTableCreateSchema, rollTableUpdateSchema } from '@atlas/shared';
import type { Db, DbOrTx } from '../../db/client';
import { rollTableRows, rollTables, rolls, user, worlds } from '../../db/schema';
import { badRequest, conflict, notFound } from '../../errors';
import { visibleTo } from '../../lib/visibility';
import { getToday } from '../calendar/service';
import { createEntity, getEntityRow } from '../entities/service';
import { getEntityTypeRow } from '../entity-types/service';
import { loadEntryPool } from './pool';

type TableRow = typeof rollTables.$inferSelect;

const toSummary = (row: TableRow, rowCount: number): RollTableSummary => ({
  id: row.id,
  name: row.name,
  description: row.description,
  visibility: row.visibility,
  rowCount,
  updatedAt: row.updatedAt.toISOString(),
});

export async function listTables(
  db: DbOrTx,
  worldId: string,
  audience: Audience,
): Promise<RollTableSummary[]> {
  const rows = await db
    .select({ table: rollTables, rowCount: count(rollTableRows.id) })
    .from(rollTables)
    .leftJoin(rollTableRows, eq(rollTableRows.tableId, rollTables.id))
    .where(and(eq(rollTables.worldId, worldId), visibleTo(rollTables.visibility, audience)))
    .groupBy(rollTables.id)
    .orderBy(asc(sql`lower(${rollTables.name})`));
  return rows.map(({ table, rowCount }) => toSummary(table, rowCount));
}

async function loadRows(db: DbOrTx, tableId: string) {
  return db
    .select({ id: rollTableRows.id, weight: rollTableRows.weight, text: rollTableRows.text })
    .from(rollTableRows)
    .where(eq(rollTableRows.tableId, tableId))
    .orderBy(asc(rollTableRows.sortOrder));
}

/** A hidden table answers like a missing one. */
export async function getTable(
  db: DbOrTx,
  worldId: string,
  tableId: string,
  audience: Audience,
): Promise<RollTable> {
  const [table] = await db
    .select()
    .from(rollTables)
    .where(
      and(
        eq(rollTables.id, tableId),
        eq(rollTables.worldId, worldId),
        visibleTo(rollTables.visibility, audience),
      ),
    );
  if (!table) throw notFound('Table');
  const rows = await loadRows(db, table.id);
  return {
    ...toSummary(table, rows.length),
    rows,
    createdAt: table.createdAt.toISOString(),
  };
}

const rowValues = (tableId: string, rows: { weight: number; text: string }[]) =>
  rows.map((row, index) => ({ tableId, sortOrder: index, weight: row.weight, text: row.text }));

export async function createTable(
  db: Db,
  worldId: string,
  userId: string,
  input: RollTableCreateInput,
): Promise<RollTable> {
  const data = rollTableCreateSchema.parse(input);
  const id = await db.transaction(async (tx) => {
    const [table] = await tx
      .insert(rollTables)
      .values({
        worldId,
        name: data.name,
        description: data.description,
        visibility: data.visibility,
        createdBy: userId,
      })
      .returning({ id: rollTables.id });
    if (data.rows.length) await tx.insert(rollTableRows).values(rowValues(table!.id, data.rows));
    return table!.id;
  });
  return getTable(db, worldId, id, 'gm');
}

export async function updateTable(
  db: Db,
  worldId: string,
  tableId: string,
  input: RollTableUpdateInput,
): Promise<RollTable> {
  const data = rollTableUpdateSchema.parse(input);
  await db.transaction(async (tx) => {
    const [existing] = await tx
      .select({ id: rollTables.id })
      .from(rollTables)
      .where(and(eq(rollTables.id, tableId), eq(rollTables.worldId, worldId)))
      // Two saves at once would otherwise interleave their row replacements.
      .for('update');
    if (!existing) throw notFound('Table');
    const { rows, ...fields } = data;
    await tx
      .update(rollTables)
      // `updatedAt` only moves on its own when a column changes, and a rows-only save has none.
      .set({ ...fields, updatedAt: new Date() })
      .where(eq(rollTables.id, tableId));
    if (rows) {
      await tx.delete(rollTableRows).where(eq(rollTableRows.tableId, tableId));
      if (rows.length) await tx.insert(rollTableRows).values(rowValues(tableId, rows));
    }
  });
  return getTable(db, worldId, tableId, 'gm');
}

export async function deleteTable(db: DbOrTx, worldId: string, tableId: string): Promise<void> {
  const deleted = await db
    .delete(rollTables)
    .where(and(eq(rollTables.id, tableId), eq(rollTables.worldId, worldId)))
    .returning({ id: rollTables.id });
  if (deleted.length === 0) throw notFound('Table');
}

/** Every table with its rows, for exports. */
export async function listAllTables(db: DbOrTx, worldId: string): Promise<RollTable[]> {
  const tables = await db
    .select()
    .from(rollTables)
    .where(eq(rollTables.worldId, worldId))
    .orderBy(asc(sql`lower(${rollTables.name})`));
  const rows = await db
    .select({
      tableId: rollTableRows.tableId,
      id: rollTableRows.id,
      weight: rollTableRows.weight,
      text: rollTableRows.text,
    })
    .from(rollTableRows)
    .innerJoin(rollTables, eq(rollTables.id, rollTableRows.tableId))
    .where(eq(rollTables.worldId, worldId))
    .orderBy(asc(rollTableRows.sortOrder));
  return tables.map((table) => {
    const mine = rows.filter((row) => row.tableId === table.id);
    return {
      ...toSummary(table, mine.length),
      rows: mine.map(({ id, weight, text }) => ({ id, weight, text })),
      createdAt: table.createdAt.toISOString(),
    };
  });
}

// ---- Rolling and the log -----------------------------------------------------------------------

const rand = (maxExclusive: number) => randomInt(maxExclusive);

async function record(
  db: DbOrTx,
  worldId: string,
  userId: string,
  entry: {
    kind: 'dice' | 'table';
    label: string;
    summary: string;
    detail: unknown;
    visibility: 'gm' | 'player';
  },
): Promise<RollLogEntry> {
  const [row] = await db
    .insert(rolls)
    .values({ worldId, userId, ...entry })
    .returning();
  // Keep the newest rolls only; the log is a table-side aid, not a record to keep forever.
  const keep = db
    .select({ id: rolls.id })
    .from(rolls)
    .where(eq(rolls.worldId, worldId))
    .orderBy(desc(rolls.createdAt), desc(rolls.id))
    .limit(ROLL_LOG_LIMIT);
  await db.delete(rolls).where(and(eq(rolls.worldId, worldId), notInArray(rolls.id, keep)));
  const [who] = await db
    .select({ id: user.id, name: user.name })
    .from(user)
    .where(eq(user.id, userId));
  return toLogEntry(row!, who ?? null);
}

type RollRow = typeof rolls.$inferSelect;
const toLogEntry = (row: RollRow, who: { id: string; name: string } | null): RollLogEntry =>
  ({
    id: row.id,
    kind: row.kind,
    visibility: row.visibility as 'gm' | 'player',
    label: row.label,
    summary: row.summary,
    detail: row.detail,
    rolledBy: who,
    createdAt: row.createdAt.toISOString(),
  }) as RollLogEntry;

export async function rollDiceExpression(
  db: DbOrTx,
  worldId: string,
  userId: string,
  input: DiceRollInput,
  // Only for a label the server built itself from something the roller can see.
  keepLabel = false,
): Promise<RollLogEntry> {
  const parsed = parseDice(input.expression);
  if (!parsed.ok) throw badRequest(parsed.error);
  const detail = rollTerms(parsed.terms, rand);
  detail.expression = input.expression.replace(/\s+/g, '').toLowerCase();
  const visibility = input.visibility ?? 'gm';
  // A label can name a GM-only creature, so only a roll kept to the GM carries one.
  const label =
    visibility === 'gm' || keepLabel
      ? (input.label ?? '')
          // eslint-disable-next-line no-control-regex
          .replace(/[\u0000-\u001f\u007f]+/g, ' ')
          .trim()
      : '';
  return record(db, worldId, userId, {
    kind: 'dice',
    label: label || detail.expression,
    summary: describeDiceRoll(detail),
    detail,
    visibility,
  });
}

/**
 * The tables of the world with their rows that an audience may use. The GM can use every table; a
 * player only the ones shared with them, so a table they cannot see is never rolled for them, not
 * even by a chain from one they can.
 */
async function loadRollable(db: DbOrTx, worldId: string, audience: Audience): Promise<TableLike[]> {
  const all = await db
    .select()
    .from(rollTables)
    .where(and(eq(rollTables.worldId, worldId), visibleTo(rollTables.visibility, audience)));
  const rows = await db
    .select({
      tableId: rollTableRows.tableId,
      weight: rollTableRows.weight,
      text: rollTableRows.text,
    })
    .from(rollTableRows)
    .innerJoin(rollTables, eq(rollTables.id, rollTableRows.tableId))
    .where(and(eq(rollTables.worldId, worldId), visibleTo(rollTables.visibility, audience)))
    .orderBy(asc(rollTableRows.tableId), asc(rollTableRows.sortOrder));
  const byTable = new Map<string, { weight: number; text: string }[]>();
  for (const row of rows) {
    const list = byTable.get(row.tableId) ?? [];
    list.push({ weight: row.weight, text: row.text });
    byTable.set(row.tableId, list);
  }
  return all.map((table) => ({
    id: table.id,
    name: table.name,
    rows: byTable.get(table.id) ?? [],
  }));
}

/** The questions a table asks before it is rolled, with their choices. */
export async function getTableQuestions(
  db: DbOrTx,
  worldId: string,
  tableId: string,
  audience: Audience = 'gm',
): Promise<TableQuestion[]> {
  const likes = await loadRollable(db, worldId, audience);
  const target = likes.find((table) => table.id === tableId);
  if (!target) throw notFound('Table');
  return collectQuestions(target, tableFinder(likes));
}

/** Whether any row reads the world's entries, so the entries are only loaded when needed. */
const READS_ENTRIES = /\{\{\s*(entry|name)\s*:/i;

export async function rollTableById(
  db: DbOrTx,
  worldId: string,
  userId: string,
  tableId: string,
  input: TableRollInput,
  /** Who is rolling. A player rolls only tables shared with them, and sees only what they can. */
  audience: Audience = 'gm',
): Promise<RollLogEntry> {
  const likes = await loadRollable(db, worldId, audience);
  const target = likes.find((table) => table.id === tableId);
  if (!target) throw notFound('Table');
  const isGm = audience === 'gm';
  // A try (the GM only) is read like a roll kept to the GM and is never written down.
  const test = isGm && input.test === true;
  const visibility = (test ? 'gm' : (input.visibility ?? (isGm ? 'gm' : 'player'))) as
    'gm' | 'player';
  // A roll shown to the players picks only among what the players can see, so nothing the GM
  // keeps to themselves can turn up in a result (or in the log) that players are shown. A roll
  // kept to the GM reads everything the GM can see. A player's own roll always reads as a player.
  const pool = likes.some((table) => table.rows.some((row) => READS_ENTRIES.test(row.text)))
    ? await loadEntryPool(db, worldId, isGm && visibility === 'gm' ? 'gm' : 'player')
    : undefined;
  const outcome = rollTable(target, rand, tableFinder(likes), [], {
    answers: input.answers ?? {},
    pool,
    neutralUnseen: !isGm,
  });
  if (!outcome.ok) throw badRequest(outcome.error);
  const entry = {
    kind: 'table' as const,
    label: target.name,
    summary: describeTableRoll(outcome.result),
    detail: outcome.result,
    visibility,
  };
  if (!test) return record(db, worldId, userId, entry);
  const [who] = await db
    .select({ id: user.id, name: user.name })
    .from(user)
    .where(eq(user.id, userId));
  return { id: randomUUID(), ...entry, rolledBy: who ?? null, createdAt: new Date().toISOString() };
}

/**
 * A player rolls dice from a stat block they can see. The roll is theirs in the log, labelled
 * with the entry's name (read here, not taken from the player) and what was rolled. A stat block
 * kept to the GM is not in what a player is sent, so it cannot be rolled from either.
 */
export async function rollFromStatBlock(
  db: DbOrTx,
  worldId: string,
  userId: string,
  entityId: string,
  input: { expression: string; what: string; visibility?: 'gm' | 'player' },
  audience: Audience,
): Promise<RollLogEntry> {
  const row = await getEntityRow(db, worldId, entityId, audience);
  const type = await getEntityTypeRow(db, worldId, row.typeId);
  // Read the stat block as the player's entry page does: fields that wait for a day go by the
  // world's today, and a GM-only stat block the GM showed on this entry counts (M100).
  const access = { today: await getToday(db, worldId), revealed: row.revealedFields };
  const values = fieldValuesFor(type.fieldSchema, row.fields, audience, access);
  const seen = [
    ...fieldSchemaFor(type.fieldSchema, audience, access),
    ...shownGmOnlyFields(type.fieldSchema, audience, row.revealedFields, access),
  ].some((field) => field.type === 'statBlock' && readAnyStatBlock(values[field.key]) !== null);
  if (!seen) throw notFound('Stat block');
  return rollDiceExpression(
    db,
    worldId,
    userId,
    {
      expression: input.expression,
      visibility: input.visibility ?? 'player',
      label: statBlockRollLabel(row.name, input.what),
    },
    true,
  );
}

/**
 * Makes a new entry from a table roll in the log: the result becomes the summary and, when it
 * holds more than a line or entries to link to, the body, where picked entries are real links.
 * The entry starts GM-only, like every new entry.
 */
export async function saveRollAsEntry(
  db: Db,
  worldId: string,
  userId: string,
  rollId: string,
  input: RollToEntryInput,
): Promise<Entity> {
  const [roll] = await db
    .select()
    .from(rolls)
    .where(and(eq(rolls.id, rollId), eq(rolls.worldId, worldId)));
  if (!roll || roll.kind !== 'table') throw notFound('Roll');
  const [world] = await db.select({ slug: worlds.slug }).from(worlds).where(eq(worlds.id, worldId));
  const detail = roll.detail as TableRollResult;
  const content = rollEntryContent(detail, (id) => `/w/${world!.slug}/e/${id}`);
  return createEntity(
    db,
    worldId,
    userId,
    entityCreateSchema.parse({
      typeId: input.typeId,
      name: input.name,
      summary: content.summary,
      body: content.body,
    }),
  );
}

/** The ready-made tables, and adding one. Tables it chains to that already exist are kept. */
export async function addTableExample(
  db: Db,
  worldId: string,
  userId: string,
  key: string,
): Promise<{ created: RollTableSummary[]; reused: string[] }> {
  const example = findTableExample(key);
  if (!example) throw notFound('Example');
  const existing = await db
    .select({ name: rollTables.name })
    .from(rollTables)
    .where(eq(rollTables.worldId, worldId));
  const have = new Set(existing.map((table) => table.name.toLowerCase()));
  const main = example.tables[0]!;
  if (have.has(main.name.toLowerCase())) {
    throw conflict(`You already have a table called “${main.name}”. Rename or delete it first.`);
  }
  const created: RollTableSummary[] = [];
  const reused: string[] = [];
  for (const table of example.tables) {
    if (table !== main && have.has(table.name.toLowerCase())) {
      reused.push(table.name);
      continue;
    }
    const made = await createTable(db, worldId, userId, {
      name: table.name,
      description: table.description,
      visibility: 'gm',
      rows: table.rows,
    });
    created.push({
      id: made.id,
      name: made.name,
      description: made.description,
      visibility: made.visibility,
      rowCount: made.rowCount,
      updatedAt: made.updatedAt,
    });
  }
  return { created, reused };
}

export async function listRolls(
  db: DbOrTx,
  worldId: string,
  audience: Audience,
  limit: number,
): Promise<RollLogEntry[]> {
  const rows = await db
    .select({ roll: rolls, who: { id: user.id, name: user.name } })
    .from(rolls)
    .leftJoin(user, eq(user.id, rolls.userId))
    .where(and(eq(rolls.worldId, worldId), visibleTo(rolls.visibility, audience)))
    .orderBy(desc(rolls.createdAt), desc(rolls.id))
    .limit(limit);
  return rows.map(({ roll, who }) => toLogEntry(roll, who?.id ? who : null));
}

export async function clearRolls(db: DbOrTx, worldId: string): Promise<void> {
  await db.delete(rolls).where(eq(rolls.worldId, worldId));
}
