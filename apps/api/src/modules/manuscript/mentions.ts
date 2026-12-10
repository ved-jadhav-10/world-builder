import { and, eq, ilike, inArray, isNull, or, type SQL } from 'drizzle-orm';
import { buildMentionMatcher, countMentions } from '@atlas/shared';
import type { DbOrTx } from '../../db/client';
import { entities, manuscriptNodes, sceneMentions } from '../../db/schema';

/**
 * The scenes that could be affected when these names (or aliases) come, go or change: those whose
 * text holds the first word of one of them, any case. A name that comes or goes can only change
 * what a scene mentions if the scene has its words in it, so the rest need not be read. Null when
 * no such shortcut is safe (a name that starts with punctuation or non-English letters), which
 * means every scene.
 */
function scenesTouching(terms: readonly string[]): SQL | null {
  const patterns: SQL[] = [];
  for (const term of terms) {
    const first = term.trim().match(/^[\p{L}\p{N}_]+/u)?.[0];
    if (!first || !/^[a-z0-9_]+$/i.test(first)) return null;
    patterns.push(ilike(manuscriptNodes.plainText, `%${first.replace(/_/g, '\\_')}%`));
  }
  return patterns.length ? (or(...patterns) ?? null) : null;
}

/**
 * Recomputes which entities each scene mentions. Pass scene IDs after a scene is saved;
 * omit them after an entity's names change (or it is trashed/restored) to rescan the world.
 * `aboutNames` (with no scene IDs) are the names that changed: only scenes that could contain one
 * of them are rescanned, so adding one entry to a big manuscript does not read all of it.
 */
export async function rebuildSceneMentions(
  db: DbOrTx,
  worldId: string,
  sceneIds?: string[],
  aboutNames?: readonly string[],
): Promise<void> {
  if (sceneIds && sceneIds.length === 0) return;

  const sources = await db
    .select({ id: entities.id, name: entities.name, aliases: entities.aliases })
    .from(entities)
    .where(and(eq(entities.worldId, worldId), isNull(entities.deletedAt)));
  const matcher = buildMentionMatcher(sources);

  const sceneFilter = [eq(manuscriptNodes.worldId, worldId), eq(manuscriptNodes.kind, 'scene')];
  if (sceneIds) sceneFilter.push(inArray(manuscriptNodes.id, sceneIds));
  else if (aboutNames) {
    const touching = scenesTouching(aboutNames);
    if (touching) sceneFilter.push(touching);
  }
  const scenes = await db
    .select({ id: manuscriptNodes.id, plainText: manuscriptNodes.plainText })
    .from(manuscriptNodes)
    .where(and(...sceneFilter));
  if (scenes.length === 0) return;

  const rows = scenes.flatMap((scene) =>
    [...countMentions(matcher, scene.plainText.split('\n'))].map(([entityId, count]) => ({
      sceneId: scene.id,
      entityId,
      count,
    })),
  );

  const run = async (tx: DbOrTx) => {
    await tx.delete(sceneMentions).where(
      inArray(
        sceneMentions.sceneId,
        scenes.map((s) => s.id),
      ),
    );
    if (rows.length) await tx.insert(sceneMentions).values(rows);
  };
  // Nested inside a caller's transaction this becomes a savepoint.
  await db.transaction(run);
}
