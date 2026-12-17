import { z } from 'zod';
import { fieldSchemaFor, fieldValuesFor, redactWareLinks, shownGmOnlyFields } from './fields';
import { canSee, PREVIEW_AUDIENCES, type Audience } from './audience';
import { isRevealedByDay } from './reveal-day';
import { boardForPlayers } from './boards';
import { bodyForAudience } from './conditional-blocks';
import type { VariableValues } from './conditions';
import type { WorldExport } from './types';

/** `?audience=` on the JSON and Markdown exports; left out means the GM's own full copy. */
export const audienceExportQuerySchema = z.object({
  audience: z.enum(PREVIEW_AUDIENCES).optional(),
});

/**
 * A copy of a world export holding only what an audience can see, so a GM can hand a player or a
 * beta reader their own version. The GM's export comes back unchanged.
 *
 * What goes: entries, maps, pictures, tables, handouts and progressions the audience may not
 * see; secret blocks inside the notes the audience may, and fields marked GM-only (their values
 * and their names); links to entries they may not see, and the link types only those links used;
 * "show only when" blocks, judged by `variables` (with none given every such block goes); the
 * map details of a fogged map (a player is only ever shown what the GM uncovered); GM notes on
 * map features; entries, spoiler blocks and fields that wait for an in-world date the world's
 * `today` has not reached (with no `today` they all stay out); GM-only fields come out too,
 * except those the GM showed to players on an entry, which stay for a player copy. The manuscript, plot boards, to-dos, templates, comments, faction scores and the party board are
 * the author's own workspace and are always left out.
 */
export function redactWorldExport(
  data: WorldExport,
  audience: Audience,
  variables: VariableValues | null = null,
  today: number | null = null,
): WorldExport {
  if (audience === 'gm') return data;

  const schemaByType = new Map(data.entityTypes.map((type) => [type.id, type.fieldSchema]));
  const visible = data.entities.filter(
    (entity) => canSee(audience, entity.visibility) && isRevealedByDay(entity.revealDay, today),
  );
  const revealedOf = new Map(visible.map((entity) => [entity.id, entity.revealedFields ?? []]));
  const visibleIds = new Set(visible.map((entity) => entity.id));
  const entities = visible.map((entity) => {
    const fieldSchema = schemaByType.get(entity.typeId) ?? [];
    const { revealDay: _day, revealedFields: _shown, ...rest } = entity;
    return {
      ...rest,
      body: bodyForAudience(entity.body, variables, today),
      // A ware linked to an entry this audience cannot see keeps its name but loses the link.
      fields: redactWareLinks(
        fieldSchema,
        fieldValuesFor(fieldSchema, entity.fields, audience, {
          today,
          revealed: revealedOf.get(entity.id),
        }),
        (id) => visibleIds.has(id),
      ),
      // The spoiler gate names a chapter of the manuscript, which is not in this copy.
      revealNodeId: null,
    };
  });
  const entityIds = new Set(entities.map((entity) => entity.id));
  const usedTagIds = new Set(entities.flatMap((entity) => entity.tagIds));
  const relationships = data.relationships.filter(
    (link) => entityIds.has(link.sourceId) && entityIds.has(link.targetId),
  );
  // A link type's names are only kept if a link that survives uses it, so a custom type used
  // only on links to hidden entries does not give those links away.
  const usedLinkTypeIds = new Set(relationships.map((link) => link.typeId));

  const maps = data.atlas.maps
    .filter((map) => canSee(audience, map.visibility))
    .map((map) =>
      map.entityId && !entityIds.has(map.entityId) ? { ...map, entityId: null, entity: null } : map,
    );
  // A fogged map keeps its name and picture details but none of what is drawn on it. A pin, line,
  // area or journey tied to an entry this audience cannot see (GM-only, held back by a date or in
  // the trash) is dropped whole, as in the app, since its label would give the entry away.
  const openMapIds = new Set(maps.filter((map) => !map.fogEnabled).map((map) => map.id));
  const features = data.atlas.features
    .filter(
      (feature) =>
        openMapIds.has(feature.mapId) &&
        canSee(audience, feature.visibility) &&
        // Revealed areas are the GM's fog tool; the app never lists them to anyone else.
        feature.kind !== 'reveal' &&
        (feature.entityId === null || entityIds.has(feature.entityId)),
    )
    .map((feature) => ({ ...feature, gmNotes: '' }));

  return {
    ...data,
    entityTypes: data.entityTypes.map((type) => ({
      ...type,
      // A GM-only field shown on one entry keeps its definition in the copy (its value is there).
      fieldSchema: [
        ...fieldSchemaFor(type.fieldSchema, audience, { today }),
        ...shownGmOnlyFields(
          type.fieldSchema,
          audience,
          [
            ...new Set(
              data.entities
                .filter((e) => e.typeId === type.id && revealedOf.has(e.id))
                .flatMap((e) => e.revealedFields ?? []),
            ),
          ],
          { today },
        ),
      ],
    })),
    tags: data.tags.filter((tag) => usedTagIds.has(tag.id)),
    entities,
    relationshipTypes: data.relationshipTypes.filter((type) => usedLinkTypeIds.has(type.id)),
    relationships,
    manuscript: [],
    atlas: {
      // The count a map shows is of what is left on it, not of the pins the GM kept back.
      maps: maps.map((map) => ({
        ...map,
        featureCount: features.filter((feature) => feature.mapId === map.id).length,
      })),
      features,
      layers: data.atlas.layers.filter((layer) => openMapIds.has(layer.mapId)),
    },
    progressions: data.progressions
      .filter((item) => entityIds.has(item.entityId) && canSee(audience, item.visibility))
      .map((item) => {
        const fields = item.changes.fields;
        const entityTypeId = entities.find((e) => e.id === item.entityId)?.typeId;
        if (!fields || !entityTypeId) return item;
        const kept = fieldValuesFor(schemaByType.get(entityTypeId) ?? [], fields, audience, {
          today,
          revealed: revealedOf.get(item.entityId),
        });
        return { ...item, changes: { ...item.changes, fields: kept } };
      }),
    gallery: data.gallery.filter(
      (image) =>
        canSee(audience, image.visibility) &&
        (image.entityId === null || entityIds.has(image.entityId)),
    ),
    // Currencies are not secret as such (like calendars), but one marked hidden stays with the GM.
    ...(data.currencies ? { currencies: data.currencies.filter((c) => !c.hidden) } : {}),
    rollTables: data.rollTables.filter((table) => canSee(audience, table.visibility)),
    plotBoards: [],
    // A handout keeps only the ties to things this copy still holds; the manuscript is not in it.
    handouts: data.handouts
      .filter((handout) => canSee(audience, handout.visibility))
      .map((handout) => ({
        ...handout,
        entity: handout.entity && entityIds.has(handout.entity.id) ? handout.entity : null,
        scene: null,
        pin: handout.pin && features.some((f) => f.id === handout.pin?.id) ? handout.pin : null,
      })),
    todos: [],
    // Players get the boards shown to them, as they would see them in the app.
    boards:
      audience === 'player'
        ? data.boards
            .filter((board) => board.shared)
            .map((board) => ({
              ...board,
              doc: boardForPlayers(
                board.doc,
                entityIds,
                new Set(
                  data.gallery
                    .filter(
                      (image) =>
                        canSee(audience, image.visibility) &&
                        (image.entityId === null || entityIds.has(image.entityId)),
                    )
                    .map((image) => image.id),
                ),
              ),
            }))
        : [],
    entryTemplates: [],
    comments: [],
    diplomacy: [],
    // The party board is the table's own conversation, not world content: no audience copy has it.
    partyBoard: [],
  };
}
