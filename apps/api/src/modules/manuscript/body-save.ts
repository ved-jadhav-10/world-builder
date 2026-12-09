import type { RichTextDoc, Scene } from '@atlas/shared';
import type { DbOrTx } from '../../db/client';
import { afterEdit, beforeEdit } from '../revisions/service';
import { recordWords, sceneWordCount } from '../writing/service';
import { saveSceneBody } from './service';

/**
 * Saves the text of a scene for a person, the whole way: the earlier text is kept as a version
 * first, the day's word count is updated, and the new text becomes (or joins) a version made by
 * that person. The scene page's save and the live editing server (modules/collab) both use this,
 * so a scene is stored the same way whichever way it was written.
 */
export async function saveSceneBodyAs(
  db: DbOrTx,
  worldId: string,
  sceneId: string,
  userId: string,
  body: RichTextDoc | null,
  onWordCountError: (error: unknown) => void,
): Promise<Scene> {
  const subject = { kind: 'scene', id: sceneId } as const;
  await beforeEdit(db, worldId, subject);
  const words = await sceneWordCount(db, worldId, sceneId);
  const saved = await saveSceneBody(db, worldId, sceneId, body);
  // Counting the day's words must never get in the way of saving the text.
  await recordWords(db, worldId, userId, saved.wordCount - words).catch(onWordCountError);
  await afterEdit(db, worldId, subject, userId);
  return saved;
}
