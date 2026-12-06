import { and, eq, isNull, ne } from 'drizzle-orm';
import type { AccountDeletionPreview } from '@atlas/shared';
import { db } from '../../db/client';
import { worldMembers, worlds } from '../../db/schema';
import { removeWorldMapFiles } from '../atlas/files';
import { removeWorldImageFiles } from '../gallery/files';
import { passWorldOn } from '../members/service';

/**
 * Deleting an account removes the worlds it holds (the database cascades the rows) and, with them,
 * every member's access to those worlds. A world that has another owner is kept instead: the
 * longest-standing other owner becomes its account owner. The uploaded files are not covered by
 * the database, so the ids are noted just before the delete and the files removed just after.
 */
const pendingRemoval = new Map<string, string[]>();

export async function noteWorldsToRemove(userId: string): Promise<void> {
  // Worlds in the trash are still the owner's, and go too.
  const held = await db.select({ id: worlds.id }).from(worlds).where(eq(worlds.ownerId, userId));
  const doomed: string[] = [];
  for (const world of held) {
    if (!(await passWorldOn(db, world.id, userId))) doomed.push(world.id);
  }
  pendingRemoval.set(userId, doomed);
}

export async function removeNotedWorldFiles(userId: string): Promise<void> {
  const worldIds = pendingRemoval.get(userId) ?? [];
  pendingRemoval.delete(userId);
  for (const worldId of worldIds) {
    await Promise.all([removeWorldMapFiles(worldId), removeWorldImageFiles(worldId)]);
  }
}

/** What deleting this account would do to the worlds it holds, for the warning on the account page. */
export async function previewAccountDeletion(userId: string): Promise<AccountDeletionPreview> {
  const held = await db
    .select({ id: worlds.id, name: worlds.name })
    .from(worlds)
    .where(and(eq(worlds.ownerId, userId), isNull(worlds.deletedAt)));
  const preview: AccountDeletionPreview = { deleted: [], kept: [] };
  for (const world of held) {
    const [other] = await db
      .select({ userId: worldMembers.userId })
      .from(worldMembers)
      .where(
        and(
          eq(worldMembers.worldId, world.id),
          eq(worldMembers.role, 'owner'),
          ne(worldMembers.userId, userId),
        ),
      )
      .limit(1);
    (other ? preview.kept : preview.deleted).push(world.name);
  }
  return preview;
}
