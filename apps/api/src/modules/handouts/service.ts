import { readFile } from 'node:fs/promises';
import { and, desc, eq, inArray, isNull, sql, type SQL } from 'drizzle-orm';
import type { z } from 'zod';
import {
  isRevealed,
  type Audience,
  type Handout,
  type HandoutEntityTie,
  type HandoutListQuery,
  type HandoutPinTie,
  type HandoutSceneTie,
  type handoutCreateSchema,
  type handoutUpdateSchema,
} from '@atlas/shared';
import type { DbOrTx } from '../../db/client';
import { entities, handouts, manuscriptNodes, mapFeatures, maps } from '../../db/schema';
import { HttpError, notFound } from '../../errors';
import { visibleTo } from '../../lib/visibility';
import { listFeatures } from '../atlas/service';
import { getEntityRow } from '../entities/service';
import { fullPath, removeImageFiles, thumbPath } from '../gallery/files';
import { storeImage } from '../gallery/processing';

type Row = typeof handouts.$inferSelect;

/** What a handout's ties point at, as far as one audience may see it. */
interface Ties {
  entities: Map<string, HandoutEntityTie>;
  scenes: Map<string, HandoutSceneTie>;
  pins: Map<string, HandoutPinTie>;
}

/**
 * Looks up what the given handouts are tied to. A tie the audience cannot see is simply left
 * out, so the handout reads as untied and nothing hidden is named: an entry that is trashed or
 * not shared with them, a map or pin they cannot see (fog included), and any scene, since the
 * manuscript is the author's own.
 */
async function resolveTies(
  db: DbOrTx,
  worldId: string,
  rows: Row[],
  audience: Audience,
): Promise<Ties> {
  const ids = (pick: (row: Row) => string | null) => [
    ...new Set(rows.map(pick).filter((id): id is string => id !== null)),
  ];
  const entityIds = ids((row) => row.entityId);
  const sceneIds = audience === 'gm' ? ids((row) => row.sceneId) : [];
  const pinIds = ids((row) => row.mapFeatureId);

  const [entityRows, sceneRows, pinRows] = await Promise.all([
    entityIds.length
      ? db
          .select({ id: entities.id, name: entities.name, typeId: entities.typeId })
          .from(entities)
          .where(
            and(
              eq(entities.worldId, worldId),
              inArray(entities.id, entityIds),
              isNull(entities.deletedAt),
              visibleTo(entities.visibility, audience),
            ),
          )
      : [],
    sceneIds.length
      ? db
          .select({ id: manuscriptNodes.id, title: manuscriptNodes.title })
          .from(manuscriptNodes)
          .where(
            and(
              eq(manuscriptNodes.worldId, worldId),
              eq(manuscriptNodes.kind, 'scene'),
              inArray(manuscriptNodes.id, sceneIds),
            ),
          )
      : [],
    pinIds.length
      ? db
          .select({
            id: mapFeatures.id,
            mapId: mapFeatures.mapId,
            mapName: maps.name,
            label: mapFeatures.label,
          })
          .from(mapFeatures)
          .innerJoin(maps, eq(maps.id, mapFeatures.mapId))
          .where(and(eq(mapFeatures.worldId, worldId), inArray(mapFeatures.id, pinIds)))
      : [],
  ]);

  // Everyone but the GM sees a pin only if the atlas would show it to them: the map is open,
  // the pin is shared, its linked entry is visible and it is not under fog.
  let pins = pinRows;
  if (audience !== 'gm' && pins.length > 0) {
    const shown = new Set<string>();
    for (const mapId of new Set(pins.map((pin) => pin.mapId))) {
      try {
        for (const feature of await listFeatures(db, worldId, mapId, audience)) {
          shown.add(feature.id);
        }
      } catch (error) {
        if (!(error instanceof HttpError)) throw error;
      }
    }
    pins = pins.filter((pin) => shown.has(pin.id));
  }

  return {
    entities: new Map(entityRows.map((row) => [row.id, row])),
    scenes: new Map(sceneRows.map((row) => [row.id, row])),
    pins: new Map(pins.map((pin) => [pin.id, pin])),
  };
}

function toHandout(row: Row, ties: Ties): Handout {
  return {
    id: row.id,
    title: row.title,
    body: row.body,
    visibility: row.visibility,
    revealedAt: row.revealedAt?.toISOString() ?? null,
    hasImage: row.imageWidth !== null,
    imageWidth: row.imageWidth,
    imageHeight: row.imageHeight,
    imageVersion: row.imageVersion,
    entity: (row.entityId && ties.entities.get(row.entityId)) || null,
    scene: (row.sceneId && ties.scenes.get(row.sceneId)) || null,
    pin: (row.mapFeatureId && ties.pins.get(row.mapFeatureId)) || null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

async function getRow(
  db: DbOrTx,
  worldId: string,
  id: string,
  audience: Audience = 'gm',
): Promise<Row> {
  const [row] = await db
    .select()
    .from(handouts)
    .where(
      and(
        eq(handouts.id, id),
        eq(handouts.worldId, worldId),
        visibleTo(handouts.visibility, audience),
      ),
    );
  if (!row) throw notFound('Handout');
  return row;
}

/** Turns rows into what one audience is told, with each tie they cannot see left out. */
async function present(
  db: DbOrTx,
  worldId: string,
  rows: Row[],
  audience: Audience,
): Promise<Handout[]> {
  const ties = await resolveTies(db, worldId, rows, audience);
  return rows.map((row) => toHandout(row, ties));
}

/**
 * The handouts an audience can see, the most recently revealed (or made) first. With a filter,
 * only those tied to that entry, scene or pin; and a tie the audience cannot see counts as no
 * tie, so asking about something hidden finds nothing.
 */
export async function listHandouts(
  db: DbOrTx,
  worldId: string,
  audience: Audience = 'gm',
  filter: HandoutListQuery = {},
): Promise<Handout[]> {
  const where: (SQL | undefined)[] = [
    eq(handouts.worldId, worldId),
    visibleTo(handouts.visibility, audience),
  ];
  if (filter.entityId) where.push(eq(handouts.entityId, filter.entityId));
  if (filter.sceneId) where.push(eq(handouts.sceneId, filter.sceneId));
  if (filter.mapFeatureId) where.push(eq(handouts.mapFeatureId, filter.mapFeatureId));
  const rows = await db
    .select()
    .from(handouts)
    .where(and(...where))
    .orderBy(desc(sql`coalesce(${handouts.revealedAt}, ${handouts.createdAt})`), desc(handouts.id));
  const shown = await present(db, worldId, rows, audience);
  return shown.filter(
    (handout) =>
      (!filter.entityId || handout.entity) &&
      (!filter.sceneId || handout.scene) &&
      (!filter.mapFeatureId || handout.pin),
  );
}

export async function getHandout(
  db: DbOrTx,
  worldId: string,
  id: string,
  audience: Audience = 'gm',
): Promise<Handout> {
  return (await present(db, worldId, [await getRow(db, worldId, id, audience)], audience))[0]!;
}

/** The ties a handout is saved with must exist in this world, so an ID from elsewhere is refused. */
async function assertTies(
  db: DbOrTx,
  worldId: string,
  ties: { entityId?: string | null; sceneId?: string | null; mapFeatureId?: string | null },
) {
  if (ties.entityId) await getEntityRow(db, worldId, ties.entityId);
  if (ties.sceneId) {
    const [scene] = await db
      .select({ id: manuscriptNodes.id })
      .from(manuscriptNodes)
      .where(
        and(
          eq(manuscriptNodes.id, ties.sceneId),
          eq(manuscriptNodes.worldId, worldId),
          eq(manuscriptNodes.kind, 'scene'),
        ),
      );
    if (!scene) throw notFound('Scene');
  }
  if (ties.mapFeatureId) {
    const [pin] = await db
      .select({ id: mapFeatures.id })
      .from(mapFeatures)
      .where(and(eq(mapFeatures.id, ties.mapFeatureId), eq(mapFeatures.worldId, worldId)));
    if (!pin) throw notFound('Map item');
  }
}

export async function createHandout(
  db: DbOrTx,
  worldId: string,
  userId: string,
  input: z.output<typeof handoutCreateSchema>,
): Promise<Handout> {
  await assertTies(db, worldId, input);
  const [row] = await db
    .insert(handouts)
    .values({
      worldId,
      title: input.title,
      body: input.body,
      visibility: input.visibility,
      revealedAt: isRevealed(input.visibility) ? new Date() : null,
      revealedBy: isRevealed(input.visibility) ? userId : null,
      entityId: input.entityId,
      sceneId: input.sceneId,
      mapFeatureId: input.mapFeatureId,
      createdBy: userId,
    })
    .returning();
  return (await present(db, worldId, [row!], 'gm'))[0]!;
}

export async function updateHandout(
  db: DbOrTx,
  worldId: string,
  id: string,
  input: z.output<typeof handoutUpdateSchema>,
  userId: string,
): Promise<Handout> {
  const existing = await getRow(db, worldId, id);
  await assertTies(db, worldId, input);
  const set: Partial<typeof handouts.$inferInsert> = {};
  if (input.title !== undefined) set.title = input.title;
  if (input.body !== undefined) set.body = input.body;
  if (input.entityId !== undefined) set.entityId = input.entityId;
  if (input.sceneId !== undefined) set.sceneId = input.sceneId;
  if (input.mapFeatureId !== undefined) set.mapFeatureId = input.mapFeatureId;
  if (input.visibility !== undefined) {
    set.visibility = input.visibility;
    if (!isRevealed(input.visibility)) {
      set.revealedAt = null;
      set.revealedBy = null;
    } else if (!existing.revealedAt || !isRevealed(existing.visibility)) {
      // Showing it again after hiding it counts as a new reveal, so players are told again.
      set.revealedAt = new Date();
      set.revealedBy = userId;
    }
  }
  if (Object.keys(set).length === 0) return (await present(db, worldId, [existing], 'gm'))[0]!;
  const [row] = await db.update(handouts).set(set).where(eq(handouts.id, id)).returning();
  return (await present(db, worldId, [row!], 'gm'))[0]!;
}

export async function deleteHandout(db: DbOrTx, worldId: string, id: string): Promise<void> {
  const existing = await getRow(db, worldId, id);
  await db.delete(handouts).where(eq(handouts.id, existing.id));
  await removeImageFiles(worldId, existing.id);
}

/** Stores (or replaces) the handout's picture; the picture is checked and re-encoded as WebP. */
export async function setHandoutImage(
  db: DbOrTx,
  worldId: string,
  id: string,
  sourcePath: string,
): Promise<Handout> {
  const existing = await getRow(db, worldId, id);
  const stored = await storeImage(sourcePath, worldId, existing.id);
  const [row] = await db
    .update(handouts)
    .set({
      imageWidth: stored.width,
      imageHeight: stored.height,
      imageVersion: sql`${handouts.imageVersion} + 1`,
    })
    .where(eq(handouts.id, existing.id))
    .returning();
  return (await present(db, worldId, [row!], 'gm'))[0]!;
}

export async function removeHandoutImage(
  db: DbOrTx,
  worldId: string,
  id: string,
): Promise<Handout> {
  const existing = await getRow(db, worldId, id);
  await removeImageFiles(worldId, existing.id);
  const [row] = await db
    .update(handouts)
    .set({
      imageWidth: null,
      imageHeight: null,
      imageVersion: sql`${handouts.imageVersion} + 1`,
    })
    .where(eq(handouts.id, existing.id))
    .returning();
  return (await present(db, worldId, [row!], 'gm'))[0]!;
}

export async function readHandoutImage(
  db: DbOrTx,
  worldId: string,
  id: string,
  which: 'full' | 'thumb',
  audience: Audience,
): Promise<Buffer> {
  const row = await getRow(db, worldId, id, audience);
  if (row.imageWidth === null) throw notFound('Picture');
  try {
    return await readFile(which === 'full' ? fullPath(worldId, id) : thumbPath(worldId, id));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw notFound('Picture');
    throw error;
  }
}

/** Every handout, for the world export. */
export async function listAllHandouts(db: DbOrTx, worldId: string): Promise<Handout[]> {
  return listHandouts(db, worldId, 'gm');
}
