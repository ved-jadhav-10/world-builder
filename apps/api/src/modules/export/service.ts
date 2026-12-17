import { and, asc, eq, inArray, isNull } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { redactWorldExport, type Audience, type WorldExport } from '@atlas/shared';
import type { DbOrTx } from '../../db/client';
import {
  entities,
  entityTags,
  entityTypes,
  relationships,
  relationshipTypes,
  tags,
  worlds,
} from '../../db/schema';
import { notFound } from '../../errors';
import { exportAtlas } from '../atlas/service';
import { getCurrencies, getSavedCalendar, getToday } from '../calendar/service';
import { listWorldImages } from '../gallery/service';
import { listAllHandouts } from '../handouts/service';
import { getSceneBodies, getSceneSoundtracks, listTree } from '../manuscript/service';
import { listAllComments } from '../comments/service';
import { exportBoard } from '../party-board/service';
import { listDiplomacy } from '../diplomacy/service';
import { listTemplates } from '../templates/service';
import { listTodos } from '../todos/service';
import { exportBoards } from '../boards/service';
import { listWorldProgressions } from '../progressions/service';
import { listAllBoards } from '../plot/service';
import { listAllTables } from '../tables/service';
import { loadVariableValues } from '../variables/service';

/**
 * Everything in a world as one JSON document. Trashed entities are left out. For an audience other
 * than the GM, only what that audience can see (see `redactWorldExport`); the GM's copy keeps
 * conditional blocks, labelled with their condition.
 */
export async function exportWorld(
  db: DbOrTx,
  worldId: string,
  audience: Audience = 'gm',
): Promise<WorldExport> {
  const data = await exportEverything(db, worldId);
  if (audience === 'gm') return data;
  // "Show only when" blocks are judged by the world's variables, which are never in the export;
  // what waits for an in-world date is judged by the world's "today".
  return redactWorldExport(
    data,
    audience,
    await loadVariableValues(db, worldId),
    await getToday(db, worldId),
  );
}

async function exportEverything(db: DbOrTx, worldId: string): Promise<WorldExport> {
  const [world] = await db.select().from(worlds).where(eq(worlds.id, worldId));
  if (!world) throw notFound('World');

  const [typeRows, relTypeRows, tagRows, entityRows] = await Promise.all([
    db
      .select()
      .from(entityTypes)
      .where(eq(entityTypes.worldId, worldId))
      .orderBy(asc(entityTypes.sortOrder)),
    db.select().from(relationshipTypes).where(eq(relationshipTypes.worldId, worldId)),
    db.select().from(tags).where(eq(tags.worldId, worldId)),
    db
      .select()
      .from(entities)
      .where(and(eq(entities.worldId, worldId), isNull(entities.deletedAt)))
      .orderBy(asc(entities.name)),
  ]);

  const entityIds = entityRows.map((e) => e.id);
  const source = alias(entities, 'source');
  const target = alias(entities, 'target');
  const [tagLinks, relationshipRows] = await Promise.all([
    entityIds.length
      ? db.select().from(entityTags).where(inArray(entityTags.entityId, entityIds))
      : Promise.resolve([]),
    db
      .select({ relationship: relationships })
      .from(relationships)
      .innerJoin(source, eq(source.id, relationships.sourceId))
      .innerJoin(target, eq(target.id, relationships.targetId))
      .where(
        and(
          eq(relationships.worldId, worldId),
          isNull(relationships.deletedAt),
          isNull(source.deletedAt),
          isNull(target.deletedAt),
        ),
      ),
  ]);

  const [
    manuscript,
    bodies,
    soundtracks,
    atlas,
    calendar,
    currencySet,
    progressionList,
    gallery,
    rollTableList,
    plotBoards,
    handoutList,
    todoList,
    boardList,
    templateList,
    commentList,
    diplomacyList,
    partyBoard,
  ] = await Promise.all([
    listTree(db, worldId),
    getSceneBodies(db, worldId),
    getSceneSoundtracks(db, worldId),
    exportAtlas(db, worldId),
    getSavedCalendar(db, worldId),
    getCurrencies(db, worldId, 'gm'),
    listWorldProgressions(db, worldId),
    listWorldImages(db, worldId),
    listAllTables(db, worldId),
    listAllBoards(db, worldId),
    listAllHandouts(db, worldId),
    listTodos(db, worldId),
    exportBoards(db, worldId),
    listTemplates(db, worldId),
    listAllComments(db, worldId),
    listDiplomacy(db, worldId),
    exportBoard(db, worldId),
  ]);

  const tagIdsByEntity = new Map<string, string[]>();
  for (const link of tagLinks) {
    tagIdsByEntity.set(link.entityId, [...(tagIdsByEntity.get(link.entityId) ?? []), link.tagId]);
  }

  return {
    format: 'atlas-ink.world',
    version: 1,
    exportedAt: new Date().toISOString(),
    world: {
      id: world.id,
      name: world.name,
      slug: world.slug,
      description: world.description,
      createdAt: world.createdAt.toISOString(),
    },
    entityTypes: typeRows.map((t) => ({
      id: t.id,
      key: t.key,
      name: t.name,
      icon: t.icon,
      color: t.color,
      fieldSchema: t.fieldSchema,
      isBuiltin: t.isBuiltin,
      sortOrder: t.sortOrder,
      startLabel: t.startLabel,
      endLabel: t.endLabel,
    })),
    relationshipTypes: relTypeRows.map((t) => ({
      id: t.id,
      key: t.key,
      label: t.label,
      inverseLabel: t.inverseLabel,
      isBuiltin: t.isBuiltin,
    })),
    tags: tagRows.map((t) => ({ id: t.id, name: t.name, color: t.color })),
    entities: entityRows.map((e) => ({
      id: e.id,
      typeId: e.typeId,
      name: e.name,
      aliases: e.aliases,
      summary: e.summary,
      visibility: e.visibility,
      scopeBookIds: e.scopeBookIds,
      fields: e.fields,
      body: e.body,
      startDay: e.startDay,
      endDay: e.endDay,
      revealNodeId: e.revealNodeId,
      revealDay: e.revealDay,
      revealedFields: e.revealedFields,
      tagIds: tagIdsByEntity.get(e.id) ?? [],
      createdAt: e.createdAt.toISOString(),
      updatedAt: e.updatedAt.toISOString(),
    })),
    relationships: relationshipRows.map(({ relationship: r }) => ({
      id: r.id,
      sourceId: r.sourceId,
      targetId: r.targetId,
      typeId: r.typeId,
      notes: r.notes,
      validFromDay: r.validFromDay,
      validToDay: r.validToDay,
    })),
    manuscript: manuscript.map((node) => ({
      ...node,
      body: bodies.get(node.id) ?? null,
      ...(soundtracks.has(node.id) ? { soundtrack: soundtracks.get(node.id) } : {}),
    })),
    atlas,
    calendar,
    currencies: currencySet.currencies,
    progressions: progressionList,
    gallery,
    rollTables: rollTableList,
    plotBoards,
    handouts: handoutList,
    todos: todoList,
    boards: boardList,
    entryTemplates: templateList,
    comments: commentList,
    diplomacy: diplomacyList,
    partyBoard,
  };
}
