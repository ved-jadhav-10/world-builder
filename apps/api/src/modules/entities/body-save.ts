import type { Entity, RichTextDoc } from '@atlas/shared';
import type { DbOrTx } from '../../db/client';
import { afterEdit, beforeEdit } from '../revisions/service';
import { updateEntity } from './service';

/**
 * Saves the article of an entry for a person, with the same history steps as any edit of an
 * entry: the earlier text is kept first, and the new one becomes (or joins) a version by that
 * person. Used by the live editing server (modules/collab); the entry page's save goes through
 * the entry's own PATCH route, which does the same steps for every field.
 */
export async function saveEntityBodyAs(
  db: DbOrTx,
  worldId: string,
  entityId: string,
  userId: string,
  body: RichTextDoc | null,
): Promise<Entity> {
  const subject = { kind: 'entity', id: entityId } as const;
  await beforeEdit(db, worldId, subject);
  const updated = await updateEntity(db, worldId, entityId, { body });
  await afterEdit(db, worldId, subject, userId);
  return updated;
}
