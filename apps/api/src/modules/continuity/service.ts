import { and, eq, inArray, isNotNull, isNull } from 'drizzle-orm';
import {
  checkContinuity,
  yearLength,
  type ContinuityEntity,
  type ContinuityFinding,
  type ContinuityMap,
  type ContinuityMapFeature,
  type ContinuityReport,
} from '@atlas/shared';
import type { DbOrTx } from '../../db/client';
import {
  continuityDismissals,
  entities,
  entityTypes,
  manuscriptNodes,
  mapFeatures,
  maps,
  relationships,
  relationshipTypes,
  sceneMentions,
} from '../../db/schema';
import { getCalendar } from '../calendar/service';

/** Characters are the ones whose impossible dates are errors; places and things only get a note. */
const PERSON_TYPE_KEY = 'character';
/** A person is tied to their species by this link, from the person to the species entry. */
const SPECIES_LINK_KEY = 'of_species';
/** A species' lifespan is read from whichever of its fields is labelled this, any case. */
const LIFESPAN_LABEL = 'lifespan';
/** The kinds of map feature that mark a place, as opposed to a label or a road. */
const PLACE_FEATURE_KINDS = ['pin', 'region'] as const;

/**
 * Runs the continuity rules over a world. It reads everything, including what is hidden from
 * players, because it is the author's tool: the route that serves it is for the GM's view only.
 */
export async function getContinuityReport(db: DbOrTx, worldId: string): Promise<ContinuityReport> {
  // Everything the rules need is read at once, one query per table, however big the world.
  const [
    types,
    entityRows,
    sceneRows,
    mentionRows,
    linkRows,
    dismissals,
    calendar,
    mapRows,
    featureRows,
    speciesRows,
  ] = await Promise.all([
    db
      .select({ id: entityTypes.id, key: entityTypes.key, fieldSchema: entityTypes.fieldSchema })
      .from(entityTypes)
      .where(eq(entityTypes.worldId, worldId)),
    db
      .select({
        id: entities.id,
        name: entities.name,
        typeId: entities.typeId,
        startDay: entities.startDay,
        endDay: entities.endDay,
      })
      .from(entities)
      .where(and(eq(entities.worldId, worldId), isNull(entities.deletedAt))),
    db
      .select({
        id: manuscriptNodes.id,
        title: manuscriptNodes.title,
        povId: manuscriptNodes.povId,
        locationId: manuscriptNodes.locationId,
        day: manuscriptNodes.inWorldDay,
      })
      .from(manuscriptNodes)
      .where(and(eq(manuscriptNodes.worldId, worldId), eq(manuscriptNodes.kind, 'scene'))),
    db
      .select({ sceneId: sceneMentions.sceneId, entityId: sceneMentions.entityId })
      .from(sceneMentions)
      .innerJoin(manuscriptNodes, eq(manuscriptNodes.id, sceneMentions.sceneId))
      .where(eq(manuscriptNodes.worldId, worldId)),
    db
      .select({
        id: relationships.id,
        sourceId: relationships.sourceId,
        targetId: relationships.targetId,
        type: relationshipTypes.key,
        label: relationshipTypes.label,
        fromDay: relationships.validFromDay,
        toDay: relationships.validToDay,
      })
      .from(relationships)
      .innerJoin(relationshipTypes, eq(relationshipTypes.id, relationships.typeId))
      .where(and(eq(relationships.worldId, worldId), isNull(relationships.deletedAt))),
    db
      .select({ key: continuityDismissals.key })
      .from(continuityDismissals)
      .where(eq(continuityDismissals.worldId, worldId)),
    getCalendar(db, worldId),
    // Only maps with a scale can say how far apart two places are.
    db
      .select({
        id: maps.id,
        name: maps.name,
        width: maps.width,
        height: maps.height,
        scale: maps.scale,
      })
      .from(maps)
      .where(and(eq(maps.worldId, worldId), isNotNull(maps.scale))),
    db
      .select({
        mapId: mapFeatures.mapId,
        entityId: mapFeatures.entityId,
        kind: mapFeatures.kind,
        points: mapFeatures.points,
        fromDay: mapFeatures.validFromDay,
        toDay: mapFeatures.validToDay,
      })
      .from(mapFeatures)
      .where(
        and(
          eq(mapFeatures.worldId, worldId),
          isNotNull(mapFeatures.entityId),
          inArray(mapFeatures.kind, [...PLACE_FEATURE_KINDS]),
        ),
      ),
    // The entries people are "of species" to, with their fields (for the lifespan).
    db
      .select({ id: entities.id, typeId: entities.typeId, fields: entities.fields })
      .from(entities)
      .where(
        and(
          eq(entities.worldId, worldId),
          isNull(entities.deletedAt),
          inArray(
            entities.id,
            db
              .select({ id: relationships.targetId })
              .from(relationships)
              .innerJoin(relationshipTypes, eq(relationshipTypes.id, relationships.typeId))
              .where(
                and(
                  eq(relationships.worldId, worldId),
                  isNull(relationships.deletedAt),
                  eq(relationshipTypes.key, SPECIES_LINK_KEY),
                ),
              ),
          ),
        ),
      ),
  ]);

  const personTypes = new Set(types.filter((t) => t.key === PERSON_TYPE_KEY).map((t) => t.id));
  const checkable: ContinuityEntity[] = entityRows.map((e) => ({
    id: e.id,
    name: e.name,
    kind: personTypes.has(e.typeId) ? 'person' : 'other',
    startDay: e.startDay,
    endDay: e.endDay,
  }));

  // A species' lifespan: the value of its type's field labelled "Lifespan", if it has one.
  const lifespanKey = new Map<string, string>();
  for (const t of types) {
    const field = t.fieldSchema.find((f) => f.label.trim().toLowerCase() === LIFESPAN_LABEL);
    if (field) lifespanKey.set(t.id, field.key);
  }
  const lifespans = speciesRows.flatMap((e) => {
    const key = lifespanKey.get(e.typeId);
    return key ? [{ entityId: e.id, value: e.fields[key] }] : [];
  });
  const continuityMaps: ContinuityMap[] = mapRows;
  const features: ContinuityMapFeature[] = featureRows.flatMap((f) =>
    f.entityId ? [{ ...f, entityId: f.entityId }] : [],
  );

  const all = checkContinuity({
    entities: checkable,
    scenes: sceneRows,
    mentions: mentionRows,
    links: linkRows,
    daysPerYear: yearLength(calendar.definition, 0),
    maps: continuityMaps,
    mapFeatures: features,
    lifespans,
  });
  const dismissedKeys = new Set(dismissals.map((d) => d.key));
  const findings: ContinuityFinding[] = [];
  const dismissed: ContinuityFinding[] = [];
  for (const finding of all) (dismissedKeys.has(finding.key) ? dismissed : findings).push(finding);

  // Names for just what the findings mention.
  const entityIds = new Set<string>();
  const sceneIds = new Set<string>();
  const linkIds = new Set<string>();
  for (const f of all) {
    f.entityIds.forEach((id) => entityIds.add(id));
    f.sceneIds.forEach((id) => sceneIds.add(id));
    f.linkIds.forEach((id) => linkIds.add(id));
  }
  return {
    findings,
    dismissed,
    entities: entityRows
      .filter((e) => entityIds.has(e.id))
      .map(({ id, name, typeId }) => ({ id, name, typeId })),
    scenes: sceneRows.filter((s) => sceneIds.has(s.id)).map(({ id, title }) => ({ id, title })),
    linkLabels: Object.fromEntries(
      linkRows.filter((l) => linkIds.has(l.id)).map((l) => [l.id, l.label]),
    ),
    checked: { entries: entityRows.length, scenes: sceneRows.length, links: linkRows.length },
  };
}

export async function dismissFinding(
  db: DbOrTx,
  worldId: string,
  userId: string,
  key: string,
): Promise<void> {
  await db
    .insert(continuityDismissals)
    .values({ worldId, key, dismissedBy: userId })
    .onConflictDoNothing();
}

export async function restoreFinding(db: DbOrTx, worldId: string, key: string): Promise<void> {
  await db
    .delete(continuityDismissals)
    .where(and(eq(continuityDismissals.worldId, worldId), eq(continuityDismissals.key, key)));
}
