import { and, eq, isNull } from 'drizzle-orm';
import type { WikiPageLock } from '@atlas/shared';
import type { DbOrTx } from '../../db/client';
import { entities, wikiPagePasswords, type worlds } from '../../db/schema';
import { forbidden, notFound } from '../../errors';
import { checkWikiPassword, hashWikiPassword, signPagePass } from './service';

/*
 * A password on one page of the public wiki, for beta readers (see `wikiPagePasswords` in the
 * schema and `unlockedPages` in service.ts). The GM sets it from the entry; a reader gives it on
 * the wiki page and keeps a pass for that page. What a locked page keeps public (its name and
 * type) and what it hides is decided where the wiki builds each answer, in service.ts.
 */

type WorldRow = typeof worlds.$inferSelect;

async function liveEntry(db: DbOrTx, worldId: string, entityId: string) {
  const [row] = await db
    .select({ id: entities.id, visibility: entities.visibility })
    .from(entities)
    .where(
      and(eq(entities.id, entityId), eq(entities.worldId, worldId), isNull(entities.deletedAt)),
    );
  if (!row) throw notFound('Entry');
  return row;
}

export async function getPageLock(
  db: DbOrTx,
  worldId: string,
  entityId: string,
): Promise<WikiPageLock> {
  await liveEntry(db, worldId, entityId);
  const [row] = await db
    .select({ entityId: wikiPagePasswords.entityId })
    .from(wikiPagePasswords)
    .where(eq(wikiPagePasswords.entityId, entityId));
  return { hasPassword: Boolean(row) };
}

/** Sets, changes (an empty string removes) the password of one entry. Old passes die with the old hash. */
export async function setPageLock(
  db: DbOrTx,
  worldId: string,
  entityId: string,
  password: string,
): Promise<WikiPageLock> {
  await liveEntry(db, worldId, entityId);
  if (password === '') {
    await db.delete(wikiPagePasswords).where(eq(wikiPagePasswords.entityId, entityId));
    return { hasPassword: false };
  }
  const passwordHash = await hashWikiPassword(password);
  await db
    .insert(wikiPagePasswords)
    .values({ entityId, worldId, passwordHash })
    .onConflictDoUpdate({
      target: wikiPagePasswords.entityId,
      set: { passwordHash, updatedAt: new Date() },
    });
  return { hasPassword: true };
}

/**
 * A reader's try at a page's password. Returns the pass to keep, or null when there is nothing to
 * unlock (the entry has no password, or is not a public entry of this wiki, which answers the
 * same). A wrong password is refused.
 */
export async function unlockPage(
  db: DbOrTx,
  world: WorldRow,
  entityId: string,
  password: string,
): Promise<string | null> {
  const [lock] = await db
    .select({ hash: wikiPagePasswords.passwordHash, visibility: entities.visibility })
    .from(wikiPagePasswords)
    .innerJoin(entities, eq(entities.id, wikiPagePasswords.entityId))
    .where(
      and(
        eq(wikiPagePasswords.entityId, entityId),
        eq(wikiPagePasswords.worldId, world.id),
        eq(entities.visibility, 'public'),
        isNull(entities.deletedAt),
      ),
    );
  if (!lock) return null;
  if (!(await checkWikiPassword(password, lock.hash))) throw forbidden('That is not the password');
  return signPagePass(world, entityId, lock.hash);
}
