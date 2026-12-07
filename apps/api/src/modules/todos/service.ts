import { and, count, eq, isNull } from 'drizzle-orm';
import type { z } from 'zod';
import {
  MAX_TODOS,
  TODO_KEY_LIMIT,
  evenKeys,
  lastKey,
  moveKey,
  sortTodos,
  type Todo,
  type TodoMove,
  type TodoSort,
  type todoCreateSchema,
  type todoUpdateSchema,
} from '@atlas/shared';
import type { DbOrTx } from '../../db/client';
import { entities, todos } from '../../db/schema';
import { conflict, notFound } from '../../errors';

const columns = {
  todo: todos,
  entityId: entities.id,
  entityName: entities.name,
  entityTypeId: entities.typeId,
};

type Row = {
  todo: typeof todos.$inferSelect;
  entityId: string | null;
  entityName: string | null;
  entityTypeId: string | null;
};

function toTodo({ todo, entityId, entityName, entityTypeId }: Row): Todo {
  return {
    id: todo.id,
    title: todo.title,
    notes: todo.notes,
    done: todo.done,
    doneAt: todo.doneAt?.toISOString() ?? null,
    entity:
      entityId && entityName !== null && entityTypeId
        ? { id: entityId, name: entityName, typeId: entityTypeId }
        : null,
    dueOn: todo.dueOn,
    priority: todo.priority as Todo['priority'],
    sortKey: todo.sortKey,
    createdAt: todo.createdAt.toISOString(),
    updatedAt: todo.updatedAt.toISOString(),
  };
}

/** Todos joined to the entry they are about; an entry in the trash reads as no entry. */
function selectTodos(db: DbOrTx) {
  return db
    .select(columns)
    .from(todos)
    .leftJoin(entities, and(eq(entities.id, todos.entityId), isNull(entities.deletedAt)));
}

async function getRow(db: DbOrTx, worldId: string, id: string): Promise<Row> {
  const [row] = await selectTodos(db).where(and(eq(todos.id, id), eq(todos.worldId, worldId)));
  if (!row) throw notFound('To-do');
  return row;
}

/** Entries that are not in this world, or are in the trash, cannot be linked. */
async function checkEntity(db: DbOrTx, worldId: string, entityId: string | null) {
  if (!entityId) return;
  const [found] = await db
    .select({ id: entities.id })
    .from(entities)
    .where(
      and(eq(entities.id, entityId), eq(entities.worldId, worldId), isNull(entities.deletedAt)),
    );
  if (!found) throw notFound('Entry');
}

/**
 * Open tasks first, in the chosen order (the manual order by default, or by due date, or by
 * priority); finished ones after, the latest finished on top. Dates are plain calendar dates, so
 * the order is the same in every time zone.
 */
export async function listTodos(
  db: DbOrTx,
  worldId: string,
  sort: TodoSort = 'order',
): Promise<Todo[]> {
  const rows = await selectTodos(db).where(eq(todos.worldId, worldId));
  return sortTodos(rows.map(toTodo), sort);
}

/** The keys of every task in a world, for working out where a new or moved one goes. */
async function worldKeys(db: DbOrTx, worldId: string) {
  return db
    .select({ id: todos.id, sortKey: todos.sortKey })
    .from(todos)
    .where(eq(todos.worldId, worldId));
}

/** Gives every task in a world a fresh, evenly spaced key, keeping the current order. */
async function renumber(db: DbOrTx, worldId: string): Promise<void> {
  const rows = (await worldKeys(db, worldId)).sort((a, b) =>
    a.sortKey < b.sortKey ? -1 : a.sortKey > b.sortKey ? 1 : a.id < b.id ? -1 : 1,
  );
  const keys = evenKeys(rows.length);
  for (const [i, row] of rows.entries()) {
    await db.update(todos).set({ sortKey: keys[i]! }).where(eq(todos.id, row.id));
  }
}

export async function createTodo(
  db: DbOrTx,
  worldId: string,
  userId: string,
  input: z.output<typeof todoCreateSchema>,
): Promise<Todo> {
  await checkEntity(db, worldId, input.entityId);
  const [{ total } = { total: 0 }] = await db
    .select({ total: count() })
    .from(todos)
    .where(eq(todos.worldId, worldId));
  if (total >= MAX_TODOS) {
    throw conflict(`A world holds up to ${MAX_TODOS} to-dos. Clear some finished ones first.`);
  }
  // A new task goes to the end of the manual order.
  let keys = await worldKeys(db, worldId);
  let sortKey = lastKey(keys);
  if (sortKey.length > TODO_KEY_LIMIT) {
    await renumber(db, worldId);
    keys = await worldKeys(db, worldId);
    sortKey = lastKey(keys);
  }
  const [row] = await db
    .insert(todos)
    .values({
      worldId,
      title: input.title,
      notes: input.notes,
      entityId: input.entityId,
      dueOn: input.dueOn,
      priority: input.priority,
      sortKey,
      createdBy: userId,
    })
    .returning();
  return getRow(db, worldId, row!.id).then(toTodo);
}

export async function updateTodo(
  db: DbOrTx,
  worldId: string,
  id: string,
  input: z.output<typeof todoUpdateSchema>,
): Promise<Todo> {
  const { todo } = await getRow(db, worldId, id);
  const set: Partial<typeof todos.$inferInsert> = {};
  if (input.title !== undefined) set.title = input.title;
  if (input.notes !== undefined) set.notes = input.notes;
  if (input.entityId !== undefined) {
    await checkEntity(db, worldId, input.entityId);
    set.entityId = input.entityId;
  }
  if (input.dueOn !== undefined) set.dueOn = input.dueOn;
  if (input.priority !== undefined) set.priority = input.priority;
  // Ticking an already finished task keeps its original finish time.
  if (input.done !== undefined && input.done !== todo.done) {
    set.done = input.done;
    set.doneAt = input.done ? new Date() : null;
  }
  if (Object.keys(set).length > 0) {
    await db
      .update(todos)
      .set(set)
      .where(and(eq(todos.id, id), eq(todos.worldId, worldId)));
  }
  return toTodo(await getRow(db, worldId, id));
}

/**
 * Puts a task right after or before another one by giving it a new key between its new
 * neighbours; no other task changes. The client only names a neighbour, so it cannot make the
 * keys invalid. When the keys around the spot leave no room, or have grown long, the whole list
 * is renumbered first.
 */
export async function moveTodo(
  db: DbOrTx,
  worldId: string,
  id: string,
  move: TodoMove,
): Promise<Todo> {
  await getRow(db, worldId, id);
  const anchorId = move.afterId ?? move.beforeId;
  if (anchorId) await getRow(db, worldId, anchorId);
  let key = moveKey(await worldKeys(db, worldId), id, move);
  if (key === 'crowded' || (key && key.length > TODO_KEY_LIMIT)) {
    await renumber(db, worldId);
    key = moveKey(await worldKeys(db, worldId), id, move);
  }
  if (key === null || key === 'missing' || key === 'crowded') throw notFound('To-do');
  await db
    .update(todos)
    .set({ sortKey: key })
    .where(and(eq(todos.id, id), eq(todos.worldId, worldId)));
  return toTodo(await getRow(db, worldId, id));
}

export async function deleteTodo(db: DbOrTx, worldId: string, id: string): Promise<void> {
  await getRow(db, worldId, id);
  await db.delete(todos).where(and(eq(todos.id, id), eq(todos.worldId, worldId)));
}

/** Removes every finished task; returns how many went. */
export async function clearDoneTodos(db: DbOrTx, worldId: string): Promise<number> {
  const removed = await db
    .delete(todos)
    .where(and(eq(todos.worldId, worldId), eq(todos.done, true)))
    .returning({ id: todos.id });
  return removed.length;
}
