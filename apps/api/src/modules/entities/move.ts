import { and, eq, inArray } from 'drizzle-orm';
import type { z } from 'zod';
import {
  appendLeftOutNote,
  deriveSearchText,
  exposedFieldKeys,
  hasFieldValue,
  searchHiddenFieldKeys,
  mappingProblem,
  remapChangedFields,
  remapFieldValues,
  typeMoveNotices,
  type EntityMoveFieldReport,
  type EntityMoveResult,
  type entityMoveSchema,
  type ProgressionChanges,
} from '@atlas/shared';
import type { DbOrTx } from '../../db/client';
import { entities, progressions } from '../../db/schema';
import { badRequest, notFound } from '../../errors';
import { noteVisibleChange } from '../../lib/activity-scope';
import { getEntityTypeRow } from '../entity-types/service';
import { keepAfterMove, keepBeforeMove } from '../revisions/service';

/**
 * Moves entries to another type, all or nothing (the caller runs it in a transaction). The old
 * type's fields are carried over by the mapping; whatever is left out is optionally written at the
 * end of the article, GM-only values in a secret block. Relationships, tags, pictures, map pins and
 * comments point at the entry, not its type, so they stay as they are (relationship types do not
 * limit which types they join, so no link can become invalid). With `dryRun` nothing is
 * written, and the report says what would happen.
 */
export async function moveEntities(
  db: DbOrTx,
  worldId: string,
  userId: string,
  input: z.output<typeof entityMoveSchema>,
): Promise<EntityMoveResult> {
  const ids = [...new Set(input.ids.map((id) => id.toLowerCase()))];
  const rows = await db
    .select()
    .from(entities)
    .where(and(eq(entities.worldId, worldId), inArray(entities.id, ids)));
  // Another world's entry looks just like a missing one.
  if (rows.length !== ids.length) throw notFound('Entity');
  const trashed = rows.find((row) => row.deletedAt !== null);
  if (trashed) throw badRequest(`“${trashed.name}” is in the Trash. Restore it before moving it.`);

  const sourceTypeIds = [...new Set(rows.map((row) => row.typeId))];
  if (sourceTypeIds.length > 1) throw badRequest('Pick entries of one type to move them together');
  const source = await getEntityTypeRow(db, worldId, sourceTypeIds[0]!);
  const target = await getEntityTypeRow(db, worldId, input.targetTypeId);
  if (source.id === target.id) throw badRequest('They are already of that type');

  const problem = mappingProblem(source.fieldSchema, target.fieldSchema, input.mapping);
  if (problem) throw badRequest(problem);
  const unconfirmed = exposedFieldKeys(source.fieldSchema, target.fieldSchema, input.mapping)
    .filter((key) => !input.revealGmOnly.includes(key))
    .map((key) => source.fieldSchema.find((field) => field.key === key)!.label);
  if (unconfirmed.length > 0) {
    throw badRequest(
      `${unconfirmed.map((label) => `“${label}”`).join(', ')} ${
        unconfirmed.length === 1 ? 'is' : 'are'
      } GM only or held back until a chapter, and ${unconfirmed.length === 1 ? 'is' : 'are'} going into a field that shows ${
        unconfirmed.length === 1 ? 'it' : 'them'
      } more widely or sooner. Confirm that, or leave ${
        unconfirmed.length === 1 ? 'it' : 'them'
      } out.`,
    );
  }

  const filled = new Map<string, number>();
  const lost = new Map<string, number>();
  let notes = 0;
  const plan = rows.map((row) => {
    const { fields, leftOut } = remapFieldValues({
      source: source.fieldSchema,
      target: target.fieldSchema,
      mapping: input.mapping,
      values: row.fields,
      revealGmOnly: input.revealGmOnly,
    });
    for (const field of source.fieldSchema) {
      if (hasFieldValue(row.fields[field.key])) {
        filled.set(field.key, (filled.get(field.key) ?? 0) + 1);
      }
    }
    for (const item of new Set(leftOut.map((l) => l.key)))
      lost.set(item, (lost.get(item) ?? 0) + 1);
    const body = input.keepLeftOut ? appendLeftOutNote(row.body, leftOut, source.name) : row.body;
    if (body !== row.body) notes += 1;
    return { row, fields, body, leftOut };
  });

  // Field changes in the story's progressions follow the same mapping.
  const progressionRows = await db
    .select()
    .from(progressions)
    .where(
      and(
        eq(progressions.worldId, worldId),
        inArray(
          progressions.entityId,
          rows.map((row) => row.id),
        ),
      ),
    );
  let droppedChanges = 0;
  const progressionUpdates = progressionRows.flatMap((progression) => {
    const changes: ProgressionChanges = progression.changes;
    if (!changes.fields) return [];
    const { fields, dropped } = remapChangedFields({
      source: source.fieldSchema,
      target: target.fieldSchema,
      mapping: input.mapping,
      changes: changes.fields,
      revealGmOnly: input.revealGmOnly,
    });
    droppedChanges += dropped;
    const { fields: _old, ...rest } = changes;
    return [
      { id: progression.id, changes: Object.keys(fields).length ? { ...rest, fields } : rest },
    ];
  });

  const fieldReport: EntityMoveFieldReport[] = source.fieldSchema.flatMap((field) => {
    const count = filled.get(field.key) ?? 0;
    if (count === 0) return [];
    return [
      {
        key: field.key,
        label: field.label,
        type: field.type,
        gmOnly: Boolean(field.gmOnly),
        filled: count,
        mappedTo: input.mapping[field.key] ?? null,
        leftOut: lost.get(field.key) ?? 0,
      },
    ];
  });

  const warnings = typeMoveNotices(source.key, target.key);
  if (droppedChanges > 0) {
    warnings.push(
      `${droppedChanges} ${droppedChanges === 1 ? 'change' : 'changes'} to fields that were left out will be removed from timeline progressions.`,
    );
  }

  const result: EntityMoveResult = {
    dryRun: input.dryRun,
    moved: rows.length,
    sourceTypeId: source.id,
    fields: fieldReport,
    notes,
    warnings,
  };
  if (input.dryRun) return result;
  // A new type shows in the feed of whoever sees these entries.
  noteVisibleChange(...rows.map((row) => row.visibility));

  const hidden = searchHiddenFieldKeys(target.fieldSchema);
  for (const { row } of plan) await keepBeforeMove(db, worldId, row.id, userId, target.name);
  for (const { row, fields, body } of plan) {
    await db
      .update(entities)
      .set({
        typeId: target.id,
        fields,
        body,
        // The new type's fields are not the old ones: nothing shown to players carries over.
        revealedFields: [],
        searchText: deriveSearchText(
          { name: row.name, aliases: row.aliases, summary: row.summary, body, fields },
          hidden,
        ),
      })
      .where(eq(entities.id, row.id));
  }
  for (const update of progressionUpdates) {
    await db
      .update(progressions)
      .set({ changes: update.changes })
      .where(eq(progressions.id, update.id));
  }
  for (const { row } of plan) await keepAfterMove(db, worldId, row.id, userId, target.name);
  return result;
}
