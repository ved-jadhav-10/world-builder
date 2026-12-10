import { clearCompanionPrefs } from '@/lib/companion';
import { cachesToDrop, META_CACHE } from '@/lib/offline-keys';
import { forgetCachedUser, readOwner, writeOwner } from '@/lib/offline-session';
import { kvClear } from '@/lib/offline-kv';
import { allRoomDbs, deleteRoomDb } from '@/lib/offline-room';

/*
 * What this device keeps for one person (live documents, drafts, cached lists, map tiles) must not
 * outlive their being signed in, nor be seen by the next person. `clearOfflineData` removes it
 * all; it runs when someone signs out (or their account is deleted) and when a different person
 * is found signed in (`rememberUser`). The app's own files (the shell) hold nothing personal and
 * stay, so the app still opens.
 *
 * The service worker learns who is signed in from a small entry the page writes in a cache of its
 * own (META_CACHE), and names the tile cache after them (see sw/rules.ts).
 */

export const USER_ENTRY = '/__atlas/user';

async function deleteCaches(names: (all: string[]) => string[]) {
  if (typeof caches === 'undefined') return;
  try {
    for (const name of names(await caches.keys())) await caches.delete(name);
  } catch {
    // A browser that refuses caches has none to clear.
  }
}

/** Removes everything this device keeps for the signed-in person. */
export async function clearOfflineData(): Promise<void> {
  forgetCachedUser();
  writeOwner(null);
  // The character chosen for the table companion and which handouts were opened.
  clearCompanionPrefs();
  await Promise.all([
    kvClear(),
    allRoomDbs().then((rooms) => Promise.all(rooms.map(deleteRoomDb))),
    deleteCaches((all) => cachesToDrop(all, null)),
  ]);
}

/**
 * Called with the id of the person who is signed in (confirmed by the server). If it is a
 * different person from the last one on this device, the last one's data is cleared first. Then
 * the service worker is told who this is, and other people's tile caches are dropped.
 */
export async function rememberUser(userId: string): Promise<void> {
  const owner = readOwner();
  if (owner && owner !== userId) await clearOfflineData();
  writeOwner(userId);
  if (typeof caches === 'undefined') return;
  try {
    await deleteCaches((all) => cachesToDrop(all, userId).filter((name) => name !== META_CACHE));
    const meta = await caches.open(META_CACHE);
    await meta.put(USER_ENTRY, new Response(userId));
  } catch {
    // Without the entry the service worker keeps no tiles, which is safe.
  }
}
