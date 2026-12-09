import { and, eq, isNull } from 'drizzle-orm';
import { audienceForRole, hasRole, type RichTextDoc } from '@atlas/shared';
import { db } from '../../db/client';
import { entities, manuscriptNodes, worldMembers, worlds } from '../../db/schema';
import type { DocTarget } from './doc-names';

/**
 * The reads behind live editing: where a scene or an entry is, what its text is now, and who may
 * change it. The rule for who may is the one the REST saves already use (a member who can edit,
 * `requireRole('editor')`, which is the owner and co-GMs, in their own view and not a preview),
 * looked up fresh each time so a change of role or membership is seen at once.
 */

export interface TargetRow {
  worldId: string;
  body: RichTextDoc | null;
}

/** The world and the saved text of a scene or a live (not trashed) entry, or null if it is gone. */
export async function readTarget(target: DocTarget): Promise<TargetRow | null> {
  if (target.kind === 'scene') {
    const [row] = await db
      .select({ worldId: manuscriptNodes.worldId, body: manuscriptNodes.body })
      .from(manuscriptNodes)
      .innerJoin(worlds, eq(worlds.id, manuscriptNodes.worldId))
      .where(
        and(
          eq(manuscriptNodes.id, target.id),
          eq(manuscriptNodes.kind, 'scene'),
          isNull(worlds.deletedAt),
        ),
      );
    return row ?? null;
  }
  const [row] = await db
    .select({ worldId: entities.worldId, body: entities.body })
    .from(entities)
    .innerJoin(worlds, eq(worlds.id, entities.worldId))
    .where(and(eq(entities.id, target.id), isNull(entities.deletedAt), isNull(worlds.deletedAt)));
  return row ?? null;
}

/** Whether this person may edit things in the world right now. */
export async function mayEditWorld(userId: string, worldId: string): Promise<boolean> {
  const [member] = await db
    .select({ role: worldMembers.role })
    .from(worldMembers)
    .innerJoin(worlds, eq(worlds.id, worldMembers.worldId))
    .where(
      and(
        eq(worldMembers.worldId, worldId),
        eq(worldMembers.userId, userId),
        isNull(worlds.deletedAt),
      ),
    );
  // Editors see everything in the world, hidden entries included, so seeing the body is implied.
  return Boolean(member && hasRole(member.role, 'editor') && audienceForRole(member.role) === 'gm');
}

/** The world of the scene or entry if this person may edit its text, otherwise null. */
export async function editableWorld(userId: string, target: DocTarget): Promise<string | null> {
  const row = await readTarget(target);
  if (!row) return null;
  return (await mayEditWorld(userId, row.worldId)) ? row.worldId : null;
}
