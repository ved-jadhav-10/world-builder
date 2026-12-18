import { count, eq } from 'drizzle-orm';
import type { z } from 'zod';
import {
  freeName,
  GAME_SYSTEM_LABELS,
  matchFieldValues,
  MAX_ENTRY_TEMPLATES,
  type EntrySnapshot,
  type FieldDefinition,
  type libraryCopySchema,
  type LibraryCopyPlan,
  type LibraryCopyResult,
  type LibraryItem,
  type TemplateSnapshot,
} from '@atlas/shared';
import type { Db, DbOrTx } from '../../db/client';
import {
  entityTags,
  entityTypes,
  entryTemplates,
  rollTableRows,
  rollTables,
  tags,
} from '../../db/schema';
import { badRequest, conflict, forbidden } from '../../errors';
import { createEntity } from '../entities/service';
import { createEntityType, getEntityTypeRow } from '../entity-types/service';
import { getPackState } from '../system-pack/service';
import { getItem } from './service';

type TypeRow = typeof entityTypes.$inferSelect;

const DEFAULT_TAG_COLOR = '#64748b';

/** Who is copying into which world: a library member who is an owner or co-GM of the world. */
export interface CopyViewer {
  userId: string;
  worldId: string;
  audience: string;
  previewing: boolean;
}

function assertMayCopy(viewer: CopyViewer) {
  if (viewer.previewing) {
    throw forbidden('You are previewing the world as someone else. Switch back to make changes.');
  }
  // The route already asks for an owner or co-GM; this is the same rule where the work is done.
  if (viewer.audience !== 'gm') throw forbidden('Only the GM can copy things into the world');
}

const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

async function worldTypes(db: DbOrTx, worldId: string): Promise<TypeRow[]> {
  return db.select().from(entityTypes).where(eq(entityTypes.worldId, worldId));
}

/** The world's type for an item: the one with the same key, else the one with the same name. */
function matchType(types: TypeRow[], snapshot: EntrySnapshot | TemplateSnapshot): TypeRow | null {
  return (
    types.find((type) => type.key === snapshot.type.key) ??
    types.find((type) => sameName(type.name, snapshot.type.name)) ??
    null
  );
}

const labelOf = (fields: readonly FieldDefinition[], key: string) =>
  fields.find((field) => field.key === key)?.label ?? key;

/** What copying would ask and change, so the dialog can offer the right choices. */
export async function planCopy(
  db: DbOrTx,
  viewer: CopyViewer,
  libraryId: string,
  itemId: string,
): Promise<LibraryCopyPlan> {
  assertMayCopy(viewer);
  const item = await getItem(db, viewer.userId, libraryId, itemId);
  const snapshot = item.snapshot;
  const types = await worldTypes(db, viewer.worldId);
  const pack = await getPackState(db, viewer.worldId);
  const notes: string[] = [];
  const plan: LibraryCopyPlan = {
    kind: item.kind,
    name: item.name,
    itemType: null,
    matchTypeId: null,
    types: types
      .sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name))
      .map(({ id, key, name }) => ({ id, key, name })),
    canBringType: false,
    nameTaken: false,
    missingTables: [],
    gameSystem: snapshot.gameSystem,
    noPackNote: null,
    notes,
  };
  if (snapshot.kind === 'entry' || snapshot.kind === 'template') {
    plan.itemType = { key: snapshot.type.key, name: snapshot.type.name };
    plan.canBringType = true;
    const match = matchType(types, snapshot);
    plan.matchTypeId = match?.id ?? null;
    if (match) {
      const { leftOut } = matchFieldValues(match.fieldSchema, snapshot.fields);
      if (leftOut.length > 0) {
        notes.push(
          `${match.name} in this world has no matching field for ${leftOut
            .map((key) => labelOf(snapshot.type.fieldSchema, key))
            .join(', ')}, so those values would be left out`,
        );
      }
    }
  } else if (snapshot.kind === 'type') {
    plan.canBringType = true;
    plan.nameTaken = types.some((type) => sameName(type.name, snapshot.type.name));
  } else {
    const existing = await db
      .select({ name: rollTables.name })
      .from(rollTables)
      .where(eq(rollTables.worldId, viewer.worldId));
    plan.nameTaken = existing.some((row) => sameName(row.name, item.name));
    plan.missingTables = snapshot.chained.filter(
      (name) => !existing.some((row) => sameName(row.name, name)),
    );
    if (plan.missingTables.length > 0) {
      notes.push(
        `Its rows roll into ${plan.missingTables.map((n) => `“${n}”`).join(', ')}, which this world does not have yet`,
      );
    }
  }
  if (snapshot.gameSystem && pack.system === 'none') {
    plan.noPackNote = `This has a stat block for ${GAME_SYSTEM_LABELS[snapshot.gameSystem]}, and this world has no game system switched on. It is copied anyway; switch the game system on in the world’s settings to use it.`;
  }
  return plan;
}

/** Finds the tags by name (made when the world has none of that name) and puts them on the entry. */
async function attachTags(db: DbOrTx, worldId: string, entityId: string, names: string[]) {
  if (names.length === 0) return;
  const known = await db
    .select({ id: tags.id, name: tags.name })
    .from(tags)
    .where(eq(tags.worldId, worldId));
  for (const name of [...new Set(names.map((n) => n.trim()).filter(Boolean))]) {
    let tag = known.find((row) => sameName(row.name, name));
    if (!tag) {
      const [made] = await db
        .insert(tags)
        .values({ worldId, name: name.slice(0, 50), color: DEFAULT_TAG_COLOR })
        .onConflictDoNothing()
        .returning({ id: tags.id, name: tags.name });
      if (!made) continue;
      known.push(made);
      tag = made;
    }
    await db.insert(entityTags).values({ entityId, tagId: tag.id }).onConflictDoNothing();
  }
}

/** The type an entry or template goes into: the one asked for, one made from the item, or the match. */
async function resolveType(
  db: DbOrTx,
  worldId: string,
  snapshot: EntrySnapshot | TemplateSnapshot,
  input: z.output<typeof libraryCopySchema>,
): Promise<{ type: TypeRow; brought: boolean }> {
  if (input.typeId)
    return { type: await getEntityTypeRow(db, worldId, input.typeId), brought: false };
  if (input.bringType) {
    const types = await worldTypes(db, worldId);
    const made = await createEntityType(db, worldId, {
      name: freeName(
        snapshot.type.name,
        new Set(types.map((type) => type.name.trim().toLowerCase())),
        60,
      ),
      icon: snapshot.type.icon,
      color: snapshot.type.color,
      fieldSchema: snapshot.type.fieldSchema,
      startLabel: snapshot.type.startLabel,
      endLabel: snapshot.type.endLabel,
    });
    return { type: await getEntityTypeRow(db, worldId, made.id), brought: true };
  }
  const match = matchType(await worldTypes(db, worldId), snapshot);
  if (!match) {
    throw badRequest(
      `This world has no “${snapshot.type.name}” type. Pick a type, or bring this one along.`,
    );
  }
  return { type: match, brought: false };
}

/**
 * Copies a library item into a world as something new: new ids, nothing linked to where it came
 * from, kept to the GM (visibility "GM only") until the GM chooses otherwise. An entry's fields
 * are matched to the type by key and anything the type cannot hold is left out and named. One
 * transaction, so a failure leaves nothing behind (not even a type that was to be brought along).
 */
export async function copyIntoWorld(
  db: Db,
  viewer: CopyViewer,
  input: z.output<typeof libraryCopySchema>,
): Promise<LibraryCopyResult> {
  assertMayCopy(viewer);
  const item = await getItem(db, viewer.userId, input.libraryId, input.itemId);
  return db.transaction(async (tx) => copyItem(tx, viewer, item, input));
}

async function copyItem(
  db: DbOrTx,
  viewer: CopyViewer,
  item: LibraryItem,
  input: z.output<typeof libraryCopySchema>,
): Promise<LibraryCopyResult> {
  const { worldId, userId } = viewer;
  const snapshot = item.snapshot;
  const notes: string[] = [];
  const pack = snapshot.gameSystem ? await getPackState(db, worldId) : null;
  if (snapshot.gameSystem && pack?.system === 'none') {
    notes.push(
      `This has a stat block for ${GAME_SYSTEM_LABELS[snapshot.gameSystem]}, and this world has no game system switched on. Switch it on in the world’s settings to use it.`,
    );
  }

  switch (snapshot.kind) {
    case 'entry': {
      const { type, brought } = await resolveType(db, worldId, snapshot, input);
      const matched = matchFieldValues(type.fieldSchema, snapshot.fields);
      if (brought) notes.push(`Made the “${type.name}” type`);
      if (matched.leftOut.length > 0) {
        notes.push(
          `Left out, because ${type.name} has no matching field: ${matched.leftOut
            .map((key) => labelOf(snapshot.type.fieldSchema, key))
            .join(', ')}`,
        );
      }
      const entry = await createEntity(db, worldId, userId, {
        typeId: type.id,
        name: item.name,
        aliases: snapshot.aliases,
        summary: snapshot.summary,
        fields: matched.values,
        body: snapshot.body,
        // Nothing copied in is shown to anyone but the GM until the GM says so.
        visibility: 'gm',
        startDay: null,
        endDay: null,
        scopeBookIds: [],
        revealNodeId: null,
        revealDay: null,
      });
      await attachTags(db, worldId, entry.id, snapshot.tags);
      return { kind: 'entry', id: entry.id, name: entry.name, path: `/e/${entry.id}`, notes };
    }

    case 'template': {
      const [{ n } = { n: 0 }] = await db
        .select({ n: count() })
        .from(entryTemplates)
        .where(eq(entryTemplates.worldId, worldId));
      if (n >= MAX_ENTRY_TEMPLATES) {
        throw conflict(`A world keeps up to ${MAX_ENTRY_TEMPLATES} templates. Delete one first.`);
      }
      const { type, brought } = await resolveType(db, worldId, snapshot, input);
      const matched = matchFieldValues(type.fieldSchema, snapshot.fields);
      if (brought) notes.push(`Made the “${type.name}” type`);
      if (matched.leftOut.length > 0) {
        notes.push(
          `Left out, because ${type.name} has no matching field: ${matched.leftOut
            .map((key) => labelOf(snapshot.type.fieldSchema, key))
            .join(', ')}`,
        );
      }
      const [row] = await db
        .insert(entryTemplates)
        .values({
          worldId,
          typeId: type.id,
          name: item.name.slice(0, 80),
          summary: snapshot.summary,
          fields: matched.values,
          body: snapshot.body,
          visibility: 'gm',
          createdBy: userId,
        })
        .returning({ id: entryTemplates.id, name: entryTemplates.name });
      return {
        kind: 'template',
        id: row!.id,
        name: row!.name,
        path: `/codex/${type.key}`,
        notes,
      };
    }

    case 'table': {
      const existing = await db
        .select({ name: rollTables.name })
        .from(rollTables)
        .where(eq(rollTables.worldId, worldId));
      const taken = new Set(existing.map((row) => row.name.trim().toLowerCase()));
      const name = freeName(item.name, taken, 120);
      if (name !== item.name)
        notes.push(`Named “${name}”, because the world has a table called “${item.name}”`);
      const [table] = await db
        .insert(rollTables)
        .values({
          worldId,
          name,
          description: snapshot.description,
          visibility: 'gm',
          createdBy: userId,
        })
        .returning({ id: rollTables.id });
      if (snapshot.rows.length > 0) {
        await db.insert(rollTableRows).values(
          snapshot.rows.map((row, index) => ({
            tableId: table!.id,
            sortOrder: index,
            weight: row.weight,
            text: row.text,
          })),
        );
      }
      const missing = snapshot.chained.filter((chained) => !taken.has(chained.toLowerCase()));
      if (missing.length > 0) {
        notes.push(
          `Its rows roll into ${missing.map((n) => `“${n}”`).join(', ')}, which this world does not have yet`,
        );
      }
      return { kind: 'table', id: table!.id, name, path: `/tables/${table!.id}`, notes };
    }

    case 'type': {
      const types = await worldTypes(db, worldId);
      const name = freeName(
        snapshot.type.name,
        new Set(types.map((type) => type.name.trim().toLowerCase())),
        60,
      );
      if (name !== snapshot.type.name) {
        notes.push(`Named “${name}”, because the world has a type called “${snapshot.type.name}”`);
      }
      const made = await createEntityType(db, worldId, {
        name,
        icon: snapshot.type.icon,
        color: snapshot.type.color,
        fieldSchema: snapshot.type.fieldSchema,
        startLabel: snapshot.type.startLabel,
        endLabel: snapshot.type.endLabel,
      });
      return { kind: 'type', id: made.id, name: made.name, path: `/codex/${made.key}`, notes };
    }
  }
}
