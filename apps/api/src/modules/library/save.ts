import { and, eq, inArray, sql } from 'drizzle-orm';
import type { z } from 'zod';
import {
  buildEntrySnapshot,
  buildTableSnapshot,
  buildTemplateSnapshot,
  buildTypeSnapshot,
  SHARED_LIBRARY_NOTE,
  snapshotDetail,
  snapshotTypeName,
  type Audience,
  type BuiltSnapshot,
  type librarySaveSchema,
  type LibrarySaveResult,
  type Role,
  type SaveView,
} from '@atlas/shared';
import type { DbOrTx } from '../../db/client';
import { entityTags, entryTemplates, tags, worldMembers, worlds } from '../../db/schema';
import { forbidden, notFound } from '../../errors';
import { getToday } from '../calendar/service';
import { getEntityRow } from '../entities/service';
import { getEntityTypeRow } from '../entity-types/service';
import { getTable } from '../tables/service';
import { loadVariableValues } from '../variables/service';
import { getWritableAccess, insertItem, libraryPeopleIds } from './service';

/** Who is saving, and from which world, as the request knows them. */
export interface SaveViewer {
  userId: string;
  worldId: string;
  role: Role;
  /** Who is looking at the world: the GM, or a player or reader. */
  audience: Audience;
  /** A GM looking at the world as someone else. A preview changes nothing, so it cannot save. */
  previewing: boolean;
}

/** Every person in the library is an owner or co-GM of the world, so nothing in it is kept from them. */
async function everyoneIsGmOf(db: DbOrTx, worldId: string, userIds: string[]): Promise<boolean> {
  const gms = await db
    .select({ userId: worldMembers.userId })
    .from(worldMembers)
    .innerJoin(worlds, eq(worlds.id, worldMembers.worldId))
    .where(
      and(
        eq(worldMembers.worldId, worldId),
        inArray(worldMembers.userId, userIds),
        inArray(worldMembers.role, ['owner', 'editor']),
        sql`${worlds.deletedAt} is null`,
      ),
    );
  return new Set(gms.map((row) => row.userId)).size === new Set(userIds).size;
}

/**
 * Saves something of a world into a library the person can add to. The snapshot is made through
 * the audience of the person saving:
 *
 * - A player or reader gets only what they can see, cut exactly as the world's own pages and the
 *   audience exports cut it (see `buildEntrySnapshot`). What they cannot open does not exist.
 * - A GM saving into their personal library keeps everything.
 * - A GM saving into a shared library gets the player-safe copy (no secret blocks, no GM-only
 *   fields, no GM-only stat blocks, conditional text judged by the world's variables, nothing
 *   that waits for a day that has not come, no field the GM showed to players), unless every
 *   person in that library is an owner or co-GM of the world, who see the GM's side anyway.
 */
export async function saveToLibrary(
  db: DbOrTx,
  viewer: SaveViewer,
  input: z.output<typeof librarySaveSchema>,
): Promise<LibrarySaveResult> {
  if (viewer.previewing) {
    throw forbidden('You are previewing the world as someone else. Switch back to make changes.');
  }
  const { library } = await getWritableAccess(db, viewer.userId, input.libraryId);
  const shared = library.kind === 'shared';
  const isGm = viewer.audience === 'gm';

  // What the saver can open in the world, and what of it the library may keep.
  let keepAll = isGm;
  if (isGm && shared) {
    keepAll = await everyoneIsGmOf(db, viewer.worldId, await libraryPeopleIds(db, library));
  }
  const today = await getToday(db, viewer.worldId);
  const variables = keepAll ? null : await loadVariableValues(db, viewer.worldId);
  const view = (revealed: readonly string[] = []): SaveView => ({
    // A GM who may not keep the secrets saves what a player would see, with nothing of their own
    // showing; a player or reader keeps what their own audience can see.
    audience: keepAll ? 'gm' : isGm ? 'player' : viewer.audience,
    today,
    variables,
    revealed: isGm ? [] : revealed,
  });

  let built: BuiltSnapshot;
  let name: string;
  switch (input.kind) {
    case 'entry': {
      const entry = await getEntityRow(db, viewer.worldId, input.sourceId, viewer.audience);
      const type = await getEntityTypeRow(db, viewer.worldId, entry.typeId);
      const tagRows = await db
        .select({ name: tags.name })
        .from(entityTags)
        .innerJoin(tags, eq(tags.id, entityTags.tagId))
        .where(eq(entityTags.entityId, entry.id));
      built = buildEntrySnapshot(
        entry,
        type,
        tagRows.map((tag) => tag.name).sort((a, b) => a.localeCompare(b)),
        view(entry.revealedFields),
      );
      name = entry.name;
      break;
    }
    case 'table': {
      const table = await getTable(db, viewer.worldId, input.sourceId, viewer.audience);
      built = buildTableSnapshot(table, view());
      name = table.name;
      break;
    }
    case 'type': {
      const type = await getEntityTypeRow(db, viewer.worldId, input.sourceId);
      built = buildTypeSnapshot(type, view());
      name = type.name;
      break;
    }
    case 'template': {
      // Templates are copies of entries with the GM's secrets in them: the GM's own workspace.
      if (!isGm) throw forbidden('Only the GM can save a template');
      const [template] = await db
        .select()
        .from(entryTemplates)
        .where(
          and(eq(entryTemplates.id, input.sourceId), eq(entryTemplates.worldId, viewer.worldId)),
        );
      if (!template) throw notFound('Template');
      const type = await getEntityTypeRow(db, viewer.worldId, template.typeId);
      built = buildTemplateSnapshot(template, type, view());
      name = template.name;
      break;
    }
  }

  const [world] = await db
    .select({ name: worlds.name })
    .from(worlds)
    .where(eq(worlds.id, viewer.worldId));
  const item = await insertItem(db, {
    libraryId: library.id,
    kind: input.kind,
    name: (input.name ?? name).slice(0, 120),
    note: input.note ?? '',
    snapshot: built.snapshot,
    detail: snapshotDetail(built.snapshot),
    typeName: snapshotTypeName(built.snapshot),
    leftOut: built.leftOut,
    gmContent: built.gmContent,
    sourceWorldId: viewer.worldId,
    sourceWorldName: world?.name ?? '',
    addedBy: viewer.userId,
  });
  const notes = [...built.notes];
  if (isGm && shared && !keepAll) notes.unshift(SHARED_LIBRARY_NOTE);
  return { item, notes };
}
