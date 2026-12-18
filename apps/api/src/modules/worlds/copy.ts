import { randomUUID } from 'node:crypto';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import type { PgTable } from 'drizzle-orm/pg-core';
import {
  boardDocSchema,
  type BoardDoc,
  type ProgressionChanges,
  type World,
  type WorldCopyInput,
  type WorldCopyMode,
  type WorldCopyResult,
} from '@atlas/shared';
import type { Db, DbOrTx } from '../../db/client';
import {
  boards,
  calendars,
  diplomacyScores,
  entities,
  entityTags,
  entityTypes,
  entryTemplates,
  extraCalendars,
  handouts,
  images,
  manuscriptNodes,
  mapFeatures,
  mapLayers,
  maps,
  plotBeats,
  plotBoards,
  plotCards,
  plotThreads,
  progressions,
  relationships,
  relationshipTypes,
  rollTableRows,
  rollTables,
  sceneMentions,
  tags,
  todos,
  worldMembers,
  worldVariables,
  worlds,
} from '../../db/schema';
import { forbidden, notFound } from '../../errors';
import { removeWorldMapFiles, mapDir } from '../atlas/files';
import { imageDir, removeWorldImageFiles } from '../gallery/files';
import { copyTree, pathExists } from './copy-files';
import { IdMap, remapDoc, remapObject } from './remap';
import { toWorld, uniqueSlug } from './service';

/** The kind of entry whose rules are a world's "style guide" (see the style guide types in seed-definitions). */
const STYLE_GUIDE_TYPE_KEY = 'style_guide';
const CHUNK = 500;

/**
 * Only an owner may copy a world. A copy takes the GM-only half of it too (secrets, prep notes,
 * entries held back from players) and makes the person who copies its owner, so it is a way of
 * taking the whole world away, which is what ownership is for. A co-GM can already work in the world
 * but cannot take it; players, readers and commenters never see the GM's half at all.
 * Someone who is not in the world at all is told it does not exist.
 */
export async function assertCanCopy(db: DbOrTx, userId: string, sourceWorldId: string) {
  const [row] = await db
    .select({ world: worlds, role: worldMembers.role })
    .from(worlds)
    .innerJoin(
      worldMembers,
      and(eq(worldMembers.worldId, worlds.id), eq(worldMembers.userId, userId)),
    )
    .where(and(eq(worlds.id, sourceWorldId), isNull(worlds.deletedAt)));
  if (!row) throw notFound('World');
  if (row.role !== 'owner') throw forbidden('Only an owner of a world can copy it');
  return row.world;
}

async function insertRows(db: DbOrTx, table: PgTable, rows: Record<string, unknown>[]) {
  for (let i = 0; i < rows.length; i += CHUNK) {
    await db.insert(table).values(rows.slice(i, i + CHUNK));
  }
}

/** Every id the source world holds, so a pointer to something left behind is recognised as one. */
async function knowSourceIds(db: DbOrTx, worldId: string, ids: IdMap) {
  ids.know(worldId);
  const own = [
    entityTypes,
    entities,
    relationshipTypes,
    relationships,
    tags,
    manuscriptNodes,
    maps,
    mapLayers,
    mapFeatures,
    images,
    handouts,
    todos,
    rollTables,
    plotBoards,
    boards,
    progressions,
    diplomacyScores,
    entryTemplates,
  ] as const;
  for (const table of own) {
    for (const row of await db
      .select({ id: table.id })
      .from(table as typeof entities)
      .where(eq((table as typeof entities).worldId, worldId))) {
      ids.know(row.id);
    }
  }
  const boardIds = (
    await db.select({ id: plotBoards.id }).from(plotBoards).where(eq(plotBoards.worldId, worldId))
  ).map((r) => r.id);
  if (boardIds.length) {
    for (const t of [plotBeats, plotThreads, plotCards]) {
      for (const row of await db.select({ id: t.id }).from(t).where(inArray(t.boardId, boardIds))) {
        ids.know(row.id);
      }
    }
  }
  const tableIds = (
    await db.select({ id: rollTables.id }).from(rollTables).where(eq(rollTables.worldId, worldId))
  ).map((r) => r.id);
  if (tableIds.length) {
    for (const row of await db
      .select({ id: rollTableRows.id })
      .from(rollTableRows)
      .where(inArray(rollTableRows.tableId, tableIds))) {
      ids.know(row.id);
    }
  }
}

/** Parents before children, so a row never points at one that is not in the table yet. */
function parentsFirst<T extends { id: string; parentId: string | null }>(rows: T[]): T[] {
  const byId = new Map(rows.map((r) => [r.id, r]));
  const depth = (row: T): number => {
    let d = 0;
    for (let at = row; at.parentId && byId.has(at.parentId); at = byId.get(at.parentId)!) {
      if (++d > rows.length) break;
    }
    return d;
  };
  return rows
    .map((row) => ({ row, d: depth(row) }))
    .sort((a, b) => a.d - b.d)
    .map((x) => x.row);
}

/** A board with pointers into the new world; cards and pictures that were not copied are left off. */
function remapBoard(doc: BoardDoc, ids: IdMap): BoardDoc {
  const items: BoardDoc['items'] = [];
  for (const item of doc.items) {
    if (item.type === 'entry') {
      const entityId = ids.get(item.entityId);
      if (entityId) items.push({ ...item, entityId });
    } else if (item.type === 'image') {
      const imageId = ids.get(item.imageId);
      if (imageId) items.push({ ...item, imageId });
    } else if (item.type === 'drawing') {
      items.push(item);
    } else {
      // Text a person typed can hold an address inside the old world.
      items.push(remapObject(item, ids));
    }
  }
  const kept = new Set(items.map((item) => item.id));
  return boardDocSchema.parse({
    items,
    links: doc.links.filter((link) => kept.has(link.from) && kept.has(link.to)),
  });
}

function remapChanges(changes: ProgressionChanges, ids: IdMap): ProgressionChanges {
  const { relationships: linkChanges, ...rest } = changes;
  const out = remapObject(rest, ids) as ProgressionChanges;
  if (linkChanges) {
    const kept = linkChanges.flatMap((change) => {
      const relationshipId = ids.get(change.relationshipId);
      if (!relationshipId) return [];
      const typeId = change.typeId ? ids.get(change.typeId) : undefined;
      return [{ ...change, relationshipId, ...(typeId ? { typeId } : {}) }];
    });
    if (kept.length) out.relationships = kept;
  }
  return out;
}

export interface CopyOptions {
  /** Runs once everything is copied and before the commit; only tests use it, to make a copy fail. */
  beforeCommit?: () => Promise<void> | void;
}

/**
 * Makes a new world, owned by `userId`, out of one the same person owns.
 *
 * Always copied: the shape of the world (types and their fields, link kinds, calendars, tags, entry
 * templates, the world's variables, style guide entries, and the beats and storylines of plot boards). With "everything"
 * also the contents: entries, links, the manuscript, maps with their image and tile files, pictures,
 * changes over time, handouts, boards, rollable tables, to-dos, timelines and dates.
 *
 * Never copied, whatever the choice: members and invites, the trail of who joined or left,
 * comments (on boards too) and notifications, the party board (it is conversation, not world content), players'
 * journals, Discord webhooks, saved history of entries, boards and
 * scenes, session scheduling (polls, answers, confirmed times and reminder choices: they are plans
 * for one group's real calendar, and a copy starts a fresh group), the roll log, each person's own GM screen, saved filters, writing goals and sprints, where
 * each reader has got to in the wiki, the wiki's reader counts, followers and their notices, the
 * checker's dismissed findings (their keys name entries), the public wiki settings (the copy starts
 * with the wiki off, no password, off the discover page and closed to search engines, and with no
 * passwords on single pages), the trash, and anything marked as the sample.
 *
 * Every id is new, and every pointer inside the copied rows is moved onto the new ids; a pointer to
 * something that was not copied is dropped. The rows go in one transaction and the files are
 * copied before it commits; if anything fails the transaction rolls back and the new world's
 * folders are removed, so there is never half a world.
 */
export async function copyWorld(
  db: Db,
  userId: string,
  input: WorldCopyInput & { mode: WorldCopyMode },
  options: CopyOptions = {},
): Promise<WorldCopyResult> {
  const source = await assertCanCopy(db, userId, input.sourceWorldId);
  const all = input.mode === 'everything';
  const newWorldId = randomUUID();
  const skipped = { maps: 0, images: 0 };
  try {
    const world = await db.transaction(async (tx): Promise<World> => {
      const ids = new IdMap();
      await knowSourceIds(tx, source.id, ids);
      const mine = (oldId: string | null | undefined) => ids.get(oldId) ?? null;

      const [created] = await tx
        .insert(worlds)
        .values({
          id: newWorldId,
          ownerId: userId,
          name: input.name,
          slug: await uniqueSlug(tx, input.name),
          description: input.description || source.description,
          currentDay: all ? source.currentDay : null,
        })
        .returning();
      if (!created) throw new Error('World insert returned no row');
      ids.moveSlug(source.slug, created.slug);
      await tx.insert(worldMembers).values({ worldId: newWorldId, userId, role: 'owner' });

      // ---- The shape of the world ----
      // Chapters get their new ids first: a field can be held back until a chapter (reader wiki).
      const nodeRows = all
        ? await tx.select().from(manuscriptNodes).where(eq(manuscriptNodes.worldId, source.id))
        : [];
      for (const n of nodeRows) ids.assign(n.id);
      const types = await tx.select().from(entityTypes).where(eq(entityTypes.worldId, source.id));
      await insertRows(
        tx,
        entityTypes,
        types.map((t) => ({
          ...t,
          id: ids.assign(t.id),
          worldId: newWorldId,
          fieldSchema: t.fieldSchema.map(({ revealChapterId, revealDay, ...field }) => {
            // A chapter that was not copied leaves the field with no chapter to wait for. A day a
            // field waits for goes with the world's "today", so only a full copy keeps it.
            const chapterId = ids.get(revealChapterId);
            return {
              ...field,
              ...(chapterId ? { revealChapterId: chapterId } : {}),
              ...(all && revealDay !== undefined ? { revealDay } : {}),
            };
          }),
        })),
      );
      const linkKinds = await tx
        .select()
        .from(relationshipTypes)
        .where(eq(relationshipTypes.worldId, source.id));
      await insertRows(
        tx,
        relationshipTypes,
        linkKinds.map((t) => ({ ...t, id: ids.assign(t.id), worldId: newWorldId })),
      );
      const tagRows = await tx.select().from(tags).where(eq(tags.worldId, source.id));
      await insertRows(
        tx,
        tags,
        tagRows.map((t) => ({ ...t, id: ids.assign(t.id), worldId: newWorldId })),
      );
      const [calendar] = await tx.select().from(calendars).where(eq(calendars.worldId, source.id));
      if (calendar) {
        await tx.insert(calendars).values({ ...calendar, id: randomUUID(), worldId: newWorldId });
      }
      const extra = await tx
        .select()
        .from(extraCalendars)
        .where(eq(extraCalendars.worldId, source.id));
      await insertRows(
        tx,
        extraCalendars,
        extra.map((c) => ({ ...c, id: randomUUID(), worldId: newWorldId })),
      );
      // Variables are part of the shape: articles that were copied read them. Nothing in a
      // variable points at another row, so there is nothing to move onto new ids.
      const variableRows = await tx
        .select()
        .from(worldVariables)
        .where(eq(worldVariables.worldId, source.id));
      await insertRows(
        tx,
        worldVariables,
        variableRows.map((v) => ({ ...v, id: randomUUID(), worldId: newWorldId })),
      );

      // Every entry and scene gets its new id up front, so documents can point at any of them.
      const entryRows = (
        await tx
          .select()
          .from(entities)
          .where(and(eq(entities.worldId, source.id), isNull(entities.deletedAt)))
      ).filter(
        (e) => all || types.some((t) => t.id === e.typeId && t.key === STYLE_GUIDE_TYPE_KEY),
      );
      for (const e of entryRows) ids.assign(e.id);
      // Only maps that are finished and whose files are there can be copied.
      const allMaps = all ? await tx.select().from(maps).where(eq(maps.worldId, source.id)) : [];
      const mapRows = [];
      for (const m of allMaps) {
        if (m.status === 'ready' && (await pathExists(mapDir(source.id, m.id)))) mapRows.push(m);
      }
      skipped.maps = allMaps.length - mapRows.length;
      for (const m of mapRows) ids.assign(m.id);
      const tableRows = all
        ? await tx.select().from(rollTables).where(eq(rollTables.worldId, source.id))
        : [];
      for (const t of tableRows) ids.assign(t.id);

      await insertRows(
        tx,
        entryTemplates,
        (await tx.select().from(entryTemplates).where(eq(entryTemplates.worldId, source.id))).map(
          (t) => ({
            ...t,
            id: randomUUID(),
            worldId: newWorldId,
            typeId: ids.get(t.typeId)!,
            fields: remapObject(t.fields, ids),
            body: remapDoc(t.body, ids),
            createdBy: userId,
          }),
        ),
      );

      // Plot boards come as empty frames (beats and storylines) unless everything is copied.
      const plotRows = await tx.select().from(plotBoards).where(eq(plotBoards.worldId, source.id));
      for (const b of plotRows) ids.assign(b.id);
      await insertRows(
        tx,
        plotBoards,
        plotRows.map((b) => ({ ...b, id: ids.get(b.id)!, worldId: newWorldId })),
      );
      const plotIds = plotRows.map((b) => b.id);
      const beats = plotIds.length
        ? await tx.select().from(plotBeats).where(inArray(plotBeats.boardId, plotIds))
        : [];
      const threads = plotIds.length
        ? await tx.select().from(plotThreads).where(inArray(plotThreads.boardId, plotIds))
        : [];
      for (const r of [...beats, ...threads]) ids.assign(r.id);
      await insertRows(
        tx,
        plotBeats,
        beats.map((b) => ({ ...b, id: ids.get(b.id)!, boardId: ids.get(b.boardId)! })),
      );
      await insertRows(
        tx,
        plotThreads,
        threads.map((t) => ({ ...t, id: ids.get(t.id)!, boardId: ids.get(t.boardId)! })),
      );

      // ---- Entries (all of them, or only the style guide) ----
      await insertRows(
        tx,
        entities,
        entryRows.map(({ searchVector: _generated, gmSearchVector: _gmGenerated, ...e }) => ({
          ...e,
          id: ids.get(e.id)!,
          worldId: newWorldId,
          typeId: ids.get(e.typeId)!,
          fields: remapObject(e.fields, ids),
          body: remapDoc(e.body, ids),
          // Derived from the fields, which can hold the id of an entry a ware links to.
          searchText: remapObject(e.searchText, ids),
          gmSearchText: e.gmSearchText === null ? null : remapObject(e.gmSearchText, ids),
          scopeBookIds: e.scopeBookIds.flatMap((id) => ids.get(id) ?? []),
          // Set below, once the manuscript exists.
          revealNodeId: null,
          // The date an entry waits for and the GM-only fields shown to players come with a
          // full copy, which also keeps the world's "today"; a style-guide copy starts clean.
          revealDay: all ? e.revealDay : null,
          revealedFields: all ? e.revealedFields : [],
          createdBy: userId,
        })),
      );
      const copiedEntryIds = entryRows.map((e) => e.id);
      if (copiedEntryIds.length) {
        const tagLinks = await tx
          .select()
          .from(entityTags)
          .where(inArray(entityTags.entityId, copiedEntryIds));
        await insertRows(
          tx,
          entityTags,
          tagLinks.flatMap((l) => {
            const entityId = ids.get(l.entityId);
            const tagId = ids.get(l.tagId);
            return entityId && tagId ? [{ entityId, tagId }] : [];
          }),
        );
      }

      if (all) {
        // ---- Links ----
        const linkRows = await tx
          .select()
          .from(relationships)
          .where(and(eq(relationships.worldId, source.id), isNull(relationships.deletedAt)));
        const liveLinks = linkRows.filter(
          (l) => ids.get(l.sourceId) && ids.get(l.targetId) && ids.get(l.typeId),
        );
        for (const l of liveLinks) ids.assign(l.id);
        await insertRows(
          tx,
          relationships,
          liveLinks.map((l) => ({
            ...l,
            id: ids.get(l.id)!,
            worldId: newWorldId,
            sourceId: ids.get(l.sourceId)!,
            targetId: ids.get(l.targetId)!,
            typeId: ids.get(l.typeId)!,
          })),
        );

        // ---- The manuscript ----
        await insertRows(
          tx,
          manuscriptNodes,
          parentsFirst(nodeRows).map((n) => ({
            ...n,
            id: ids.get(n.id)!,
            worldId: newWorldId,
            parentId: mine(n.parentId),
            body: remapDoc(n.body, ids),
            povId: mine(n.povId),
            locationId: mine(n.locationId),
            soundtrack: remapObject(n.soundtrack, ids),
          })),
        );
        for (const e of entryRows.filter((row) => row.revealNodeId && ids.get(row.revealNodeId))) {
          await tx
            .update(entities)
            .set({ revealNodeId: ids.get(e.revealNodeId)! })
            .where(eq(entities.id, ids.get(e.id)!));
        }
        const mentions = nodeRows.length
          ? await tx
              .select()
              .from(sceneMentions)
              .where(
                inArray(
                  sceneMentions.sceneId,
                  nodeRows.map((n) => n.id),
                ),
              )
          : [];
        await insertRows(
          tx,
          sceneMentions,
          mentions.flatMap((m) => {
            const sceneId = ids.get(m.sceneId);
            const entityId = ids.get(m.entityId);
            return sceneId && entityId ? [{ ...m, sceneId, entityId }] : [];
          }),
        );

        // ---- Maps (rows now, files below) ----
        await insertRows(
          tx,
          maps,
          parentsFirst(mapRows).map((m) => ({
            ...m,
            id: ids.get(m.id)!,
            worldId: newWorldId,
            parentId: mine(m.parentId),
            entityId: mine(m.entityId),
            scale: remapObject(m.scale, ids),
          })),
        );
        const readyMapIds = mapRows.map((m) => m.id);
        const layers = readyMapIds.length
          ? await tx.select().from(mapLayers).where(inArray(mapLayers.mapId, readyMapIds))
          : [];
        for (const l of layers) ids.assign(l.id);
        await insertRows(
          tx,
          mapLayers,
          layers.map((l) => ({
            ...l,
            id: ids.get(l.id)!,
            worldId: newWorldId,
            mapId: ids.get(l.mapId)!,
          })),
        );
        const features = readyMapIds.length
          ? await tx.select().from(mapFeatures).where(inArray(mapFeatures.mapId, readyMapIds))
          : [];
        for (const f of features) ids.assign(f.id);
        await insertRows(
          tx,
          mapFeatures,
          features.map((f) => ({
            ...f,
            id: ids.get(f.id)!,
            worldId: newWorldId,
            mapId: ids.get(f.mapId)!,
            layerId: mine(f.layerId),
            entityId: mine(f.entityId),
            linkMapId: mine(f.linkMapId),
          })),
        );

        // ---- Changes over time ----
        const changeRows = await tx
          .select()
          .from(progressions)
          .where(eq(progressions.worldId, source.id));
        await insertRows(
          tx,
          progressions,
          changeRows.flatMap((p) => {
            const entityId = ids.get(p.entityId);
            if (!entityId) return [];
            return [
              {
                ...p,
                id: randomUUID(),
                worldId: newWorldId,
                entityId,
                sceneId: mine(p.sceneId),
                changes: remapChanges(p.changes, ids),
              },
            ];
          }),
        );

        // ---- Pictures (rows now, files below) ----
        const pictures = [];
        for (const img of await tx.select().from(images).where(eq(images.worldId, source.id))) {
          if (img.entityId && !ids.get(img.entityId)) continue; // the entry's picture, entry not copied
          if (!(await pathExists(imageDir(source.id, img.id)))) {
            skipped.images++;
            continue;
          }
          pictures.push(img);
          ids.assign(img.id);
        }
        await insertRows(
          tx,
          images,
          pictures.map((img) => ({
            ...img,
            id: ids.get(img.id)!,
            worldId: newWorldId,
            entityId: mine(img.entityId),
            sceneId: mine(img.sceneId),
            createdBy: userId,
          })),
        );

        // ---- Tables ----
        await insertRows(
          tx,
          rollTables,
          tableRows.map((t) => ({
            ...t,
            id: ids.get(t.id)!,
            worldId: newWorldId,
            createdBy: userId,
          })),
        );
        const rowsOfTables = tableRows.length
          ? await tx
              .select()
              .from(rollTableRows)
              .where(
                inArray(
                  rollTableRows.tableId,
                  tableRows.map((t) => t.id),
                ),
              )
          : [];
        await insertRows(
          tx,
          rollTableRows,
          rowsOfTables.map((r) => ({ ...r, id: randomUUID(), tableId: ids.get(r.tableId)! })),
        );

        // ---- Handouts (the picture of a handout is kept under the handout's own id) ----
        const handoutRows = await tx.select().from(handouts).where(eq(handouts.worldId, source.id));
        const handoutsToCopy = [];
        for (const h of handoutRows) {
          const hasPicture = h.imageWidth !== null || h.imageVersion > 0;
          const pictureThere = hasPicture && (await pathExists(imageDir(source.id, h.id)));
          if (hasPicture && !pictureThere) skipped.images++;
          handoutsToCopy.push({ h, pictureThere });
          ids.assign(h.id);
        }
        await insertRows(
          tx,
          handouts,
          handoutsToCopy.map(({ h, pictureThere }) => ({
            ...h,
            id: ids.get(h.id)!,
            worldId: newWorldId,
            entityId: mine(h.entityId),
            sceneId: mine(h.sceneId),
            mapFeatureId: mine(h.mapFeatureId),
            revealedBy: null,
            createdBy: userId,
            ...(pictureThere ? {} : { imageWidth: null, imageHeight: null, imageVersion: 0 }),
          })),
        );

        // ---- To-dos: working notes about the world, with no assignee, so they come along ----
        await insertRows(
          tx,
          todos,
          (await tx.select().from(todos).where(eq(todos.worldId, source.id))).map((t) => ({
            ...t,
            id: randomUUID(),
            worldId: newWorldId,
            entityId: mine(t.entityId),
            createdBy: userId,
          })),
        );

        // ---- Boards, plot cards, how entries stand with each other ----
        await insertRows(
          tx,
          boards,
          (await tx.select().from(boards).where(eq(boards.worldId, source.id))).map((b) => ({
            ...b,
            id: randomUUID(),
            worldId: newWorldId,
            doc: remapBoard(b.doc, ids),
            version: 0,
            createdBy: userId,
          })),
        );
        const cards = plotIds.length
          ? await tx.select().from(plotCards).where(inArray(plotCards.boardId, plotIds))
          : [];
        await insertRows(
          tx,
          plotCards,
          cards.map((c) => ({
            ...c,
            id: randomUUID(),
            boardId: ids.get(c.boardId)!,
            beatId: ids.get(c.beatId)!,
            threadId: ids.get(c.threadId)!,
            sceneId: mine(c.sceneId),
          })),
        );
        const scores = await tx
          .select()
          .from(diplomacyScores)
          .where(eq(diplomacyScores.worldId, source.id));
        await insertRows(
          tx,
          diplomacyScores,
          scores.flatMap((s) => {
            const a = ids.get(s.lowId);
            const b = ids.get(s.highId);
            if (!a || !b) return [];
            // A pair is stored with the smaller id first, and the new ids sort differently.
            const [lowId, highId] = a < b ? [a, b] : [b, a];
            return [{ ...s, id: randomUUID(), worldId: newWorldId, lowId, highId }];
          }),
        );

        // ---- Files, last, so a failed row never leaves files behind for nothing ----
        for (const m of mapRows) {
          await copyTree(mapDir(source.id, m.id), mapDir(newWorldId, ids.get(m.id)!));
        }
        for (const img of pictures) {
          await copyTree(imageDir(source.id, img.id), imageDir(newWorldId, ids.get(img.id)!));
        }
        for (const { h, pictureThere } of handoutsToCopy) {
          if (pictureThere) {
            await copyTree(imageDir(source.id, h.id), imageDir(newWorldId, ids.get(h.id)!));
          }
        }
      }

      await options.beforeCommit?.();
      return toWorld(created, 'owner');
    });
    return { world, skipped };
  } catch (error) {
    // The transaction has rolled back; take away any files it had already put in place.
    await Promise.all([removeWorldMapFiles(newWorldId), removeWorldImageFiles(newWorldId)]);
    throw error;
  }
}
