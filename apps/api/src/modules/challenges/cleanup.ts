import { eq } from 'drizzle-orm';
import type { DbOrTx } from '../../db/client';
import { challengeAnswers, challengeParticipants, featuredWorlds } from '../../db/schema';

/**
 * Called when a world is deleted: its place in writing challenges and on the Featured row goes
 * with it (its answers and its taking part). Kept apart from the rest of the challenges code so
 * the world module can use it without pulling in the wiki.
 */
export async function dropWorldFromChallenges(db: DbOrTx, worldId: string): Promise<void> {
  await db.delete(challengeAnswers).where(eq(challengeAnswers.worldId, worldId));
  await db.delete(challengeParticipants).where(eq(challengeParticipants.worldId, worldId));
  await db.delete(featuredWorlds).where(eq(featuredWorlds.worldId, worldId));
}
